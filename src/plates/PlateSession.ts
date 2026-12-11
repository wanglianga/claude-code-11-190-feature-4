// PlateSession: the view-corresponding nameplate close-up engine.
//
// Invariants (the acceptance hinges on these):
//  * No plate pixel is fetched until open() runs. The catalog metadata is
//    loaded lazily on first open as well.
//  * Every fetched image is content-addressed by URL and held in an in-memory
//    bitmap cache; returning to an end that was already read issues ZERO new
//    network requests.
//  * The visible frame is drawn pull-style from the CURRENT document plus the
//    tiles intersecting the current view. Async tile completion only fills the
//    cache; it can never push an old side/edition onto the frame. A generation
//    token additionally invalidates pending clear measurements after every
//    navigation, so a late tile from a superseded plate cannot be reported as
//    the current plate's clear read.
//  * Clear timing is stamped on the first frame in which every tile required
//    by the navigation target is resident and painted.

import {
  plateUrl,
  tilesIntersecting,
  type PlateCatalog,
  type PlateDocument,
  type PlateRect,
  type PlateTarget,
  type PlateTile,
} from "./plateCatalog";

export type PlateFace = "front" | "back";
export type PlateEditionKey = "R1" | "R2";

export interface PlateRequestRecord {
  id: number;
  docKey: string;
  url: string;
  kind: "catalog" | "preview" | "tile";
  bytes: number;
  startedAt: number;
  finishedAt?: number;
  status: "loading" | "ok" | "error";
  fromCache: boolean;
}

export interface PlateClearRecord {
  id: number;
  navId: number;
  docKey: string;
  targetId: string | null;
  intent: string;
  startedAt: number;
  clearAt?: number;
  waitMs?: number;
  bytesAtClear: number;
  tileUrls: string[];
  cancelled?: boolean;
}

export interface PlateNavRecord {
  id: number;
  at: number;
  action: string;
  fromDoc?: string;
  toDoc: string;
  face: string;
  edition: string;
  target?: string | null;
}

export interface PlateReturnRecord {
  at: number;
  angle: number;
  face: PlateFace;
  docKey: string;
}

export interface PlateDocInfo {
  id: string;
  kind: string;
  component: string;
  partId: number;
  side: string;
  edition: string;
  title: string;
  code: string;
  lastGlyph: string;
  width: number;
  height: number;
  fullClearBytes: number;
  targetCount: number;
  tileCount: number;
  targets: PlateTarget[];
}

export interface PlateSnapshot {
  version: number;
  open: boolean;
  attached: boolean;
  docKey: string;
  face: string;
  edition: string;
  doc: PlateDocInfo | null;
  view: { scale: number; ox: number; oy: number; fitScale: number; cssW: number; cssH: number };
  generation: number;
  phase: "idle" | "loading" | "ready" | "error";
  requests: PlateRequestRecord[];
  clears: PlateClearRecord[];
  navigations: PlateNavRecord[];
  returns: PlateReturnRecord[];
  /** Number of distinct image assets currently held in the in-memory cache. */
  cacheSize: number;
  totals: { bytes: number; byDoc: Record<string, number>; networkRequests: number };
  lastClear: PlateClearRecord | null;
  lastDraw: { docKey: string; generation: number; tileUrls: string[]; at: number } | null;
  activeTargetId: string | null;
  catalogLoaded: boolean;
  error?: string;
}

interface TileEntry {
  url: string;
  bytes: number;
  status: "loading" | "ok" | "error";
  bitmap?: ImageBitmap;
  promise?: Promise<void>;
}

interface ViewTransform {
  scale: number;
  ox: number;
  oy: number;
}

interface ViewTween {
  from: ViewTransform;
  to: ViewTransform;
  start: number;
  duration: number;
}

interface PendingClear {
  navId: number;
  gen: number;
  docKey: string;
  targetId: string | null;
  intent: string;
  startedAt: number;
  requiredUrls: string[];
  /** Animated pan/zoom is still travelling; the target is only readable once it settles. */
  waitTween: boolean;
}

interface SessionHooks {
  /** Read the turntable angle (radians) for the return-orientation record. */
  angleProvider?: () => number;
  /** Ask the 3D desk to turn to the given plate face. */
  onFaceChange?: (face: PlateFace) => void;
}

const TAU = Math.PI * 2;
const MAX_SCALE = 6;
const EASE = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export class PlateSession {
  private catalog: PlateCatalog | undefined;
  private catalogError: string | undefined;
  private listeners = new Set<() => void>();
  private version = 0;

  private canvas: HTMLCanvasElement | undefined;
  private ctx: CanvasRenderingContext2D | undefined;
  private resizeObserver: ResizeObserver | undefined;
  private raf = 0;
  private loopRunning = false;
  private cssW = 0;
  private cssH = 0;

  isOpen = false;
  /** Desired face/edition persists while the close-up is closed. */
  face: PlateFace = "front";
  edition: PlateEditionKey = "R1";
  private docKey = "sample-front-R1";
  private doc: PlateDocument | undefined;

  private view: ViewTransform = { scale: 1, ox: 0, oy: 0 };
  private fitScaleValue = 1;
  private tween: ViewTween | undefined;
  private activeTargetId: string | null = null;

  private gen = 0;
  private navSeq = 0;
  private clearSeq = 0;
  private nextRequestId = 1;
  private pendingClear: PendingClear | undefined;
  private lastDraw: PlateSnapshot["lastDraw"] = null;

  private tileCache = new Map<string, TileEntry>();
  private requests: PlateRequestRecord[] = [];
  private clears: PlateClearRecord[] = [];
  private navigations: PlateNavRecord[] = [];
  private returns: PlateReturnRecord[] = [];

  constructor(private hooks: SessionHooks = {}) {}

  // ---- React/store plumbing ----------------------------------------------

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getVersion = (): number => this.version;

  private emit() {
    this.version += 1;
    for (const fn of this.listeners) fn();
  }

  snapshot(): PlateSnapshot {
    const byDoc: Record<string, number> = {};
    let bytes = 0;
    let networkRequests = 0;
    for (const r of this.requests) {
      if (r.status !== "ok") continue;
      bytes += r.bytes;
      byDoc[r.docKey] = (byDoc[r.docKey] ?? 0) + r.bytes;
      if (!r.fromCache) networkRequests += 1;
    }
    const doc = this.doc;
    return {
      version: this.version,
      open: this.isOpen,
      attached: !!this.canvas,
      docKey: this.docKey,
      // While a document is open the identity follows the document itself (the
      // synthetic audit plate is its own side/edition); before the first open
      // it follows the visitor's selected face/edition for the next opening.
      face: doc ? doc.side : this.face,
      edition: doc ? doc.edition : this.edition,
      doc: doc
        ? {
            id: doc.id, kind: doc.kind, component: doc.component, partId: doc.partId,
            side: doc.side, edition: doc.edition, title: doc.title, code: doc.code,
            lastGlyph: doc.lastGlyph, width: doc.width, height: doc.height,
            fullClearBytes: doc.fullClearBytes, targetCount: doc.targets.length,
            tileCount: doc.tiles.length, targets: doc.targets.map((t) => ({ ...t, rect: { ...t.rect } })),
          }
        : null,
      view: { scale: this.view.scale, ox: this.view.ox, oy: this.view.oy, fitScale: this.fitScaleValue, cssW: this.cssW, cssH: this.cssH },
      generation: this.gen,
      phase: this.catalogError ? "error" : this.requests.some((r) => r.status === "loading") ? "loading" : this.isOpen ? "ready" : "idle",
      requests: this.requests.map((r) => ({ ...r })),
      clears: this.clears.map((c) => ({ ...c })),
      navigations: this.navigations.map((n) => ({ ...n })),
      returns: this.returns.map((r) => ({ ...r })),
      cacheSize: [...this.tileCache.values()].filter((e) => e.status === "ok").length,
      totals: { bytes, byDoc, networkRequests },
      lastClear: this.clears[this.clears.length - 1] ? { ...this.clears[this.clears.length - 1] } : null,
      lastDraw: this.lastDraw ? { ...this.lastDraw, tileUrls: [...this.lastDraw.tileUrls] } : null,
      activeTargetId: this.activeTargetId,
      catalogLoaded: !!this.catalog,
      error: this.catalogError,
    };
  }

  /** Resolve a clear record produced after this call (for precise waits). */
  waitForClear(filter: { docKey?: string; targetId?: string | null }, timeoutMs = 5000): Promise<PlateClearRecord | null> {
    const sinceId = this.clearSeq + 1;
    const matches = (c: PlateClearRecord) =>
      c.id >= sinceId && !c.cancelled &&
      (!filter.docKey || c.docKey === filter.docKey) &&
      (filter.targetId === undefined || c.targetId === filter.targetId);
    const check = (): PlateClearRecord | null => this.clears.find(matches) ?? null;
    const hit = check();
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const listener = () => {
        const rec = check();
        if (rec) {
          clearTimeout(timer);
          this.listeners.delete(listener);
          resolve(rec);
        }
      };
      timer = setTimeout(() => {
        this.listeners.delete(listener);
        resolve(check());
      }, timeoutMs);
      this.listeners.add(listener);
    });
  }

  // ---- catalog + navigation ----------------------------------------------

  /**
   * Warm the tiny plate catalog (metadata + tile descriptors only — never any
   * image pixels) once the desk boots, so the first close-up does not pay an
   * extra round trip before transferring the plate image.
   */
  prewarmCatalog() {
    void this.ensureCatalog().catch(() => { /* the first open will retry */ });
  }

  private async ensureCatalog(): Promise<PlateCatalog> {
    if (this.catalog) return this.catalog;
    const url = plateUrl("plates/plates.json");
    const rec: PlateRequestRecord = {
      id: this.nextRequestId++, docKey: "_catalog", url,
      kind: "catalog", bytes: 0, startedAt: performance.now(), status: "loading", fromCache: false,
    };
    this.requests.push(rec);
    this.emit();
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) throw new Error(`铭牌目录读取失败 ${response.status}`);
      const text = await response.text();
      const catalog = JSON.parse(text) as PlateCatalog;
      this.catalog = catalog;
      rec.bytes = new TextEncoder().encode(text).length;
      rec.finishedAt = performance.now();
      rec.status = "ok";
      this.catalogError = undefined;
      this.emit();
      return catalog;
    } catch (error) {
      rec.finishedAt = performance.now();
      rec.status = "error";
      this.catalogError = error instanceof Error ? error.message : String(error);
      this.emit();
      throw error;
    }
  }

  private docForKey(key: string): PlateDocument | undefined {
    return this.catalog?.documents.find((d) => d.id === key);
  }

  private sampleDoc(face: PlateFace, edition: PlateEditionKey): PlateDocument | undefined {
    return this.catalog?.documents.find((d) => d.side === face && d.edition === edition);
  }

  /**
   * Open the close-up. Defaults to the current face/edition sample plate.
   * `docId` opens any catalog document (e.g. the synthetic audit plate);
   * `target` frames a named target immediately.
   */
  async open(options: { face?: PlateFace; edition?: PlateEditionKey; docId?: string; target?: string } = {}): Promise<void> {
    const actionStarted = performance.now();
    this.isOpen = true;
    if (options.face) {
      this.face = options.face;
      this.hooks.onFaceChange?.(this.face);
    }
    if (options.edition) this.edition = options.edition;
    let catalog: PlateCatalog;
    try {
      catalog = await this.ensureCatalog();
    } catch {
      this.emit();
      return;
    }
    if (!this.isOpen) return; // closed while catalog was in flight
    const doc = options.docId
      ? catalog.documents.find((d) => d.id === options.docId)
      : this.sampleDoc(this.face, this.edition);
    if (!doc) return;
    // Opening frames the target/fit view immediately: the measured "time to
    // read" is then dominated by image transfer, not an opening pan.
    this.navigate(doc.id, options.target ?? null, "open", { animate: false, startedAt: actionStarted });
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.gen += 1; // invalidate any pending clear for the closing session
    if (this.pendingClear) {
      this.pendingClear = undefined;
    }
    const angle = this.hooks.angleProvider?.() ?? 0;
    const norm = ((angle % TAU) + TAU) % TAU;
    const face: PlateFace = Math.cos(norm) >= 0 ? "front" : "back";
    this.returns.push({ at: performance.now(), angle, face, docKey: this.docKey });
    if (this.returns.length > 50) this.returns.shift();
    this.tween = undefined;
    this.emit();
  }

  /** Switch the plate face (also turns the 3D machine via the hook). */
  setFace(face: PlateFace) {
    if (this.face === face && this.isOpen && this.doc?.side === face) {
      this.hooks.onFaceChange?.(face);
      return;
    }
    this.face = face;
    this.hooks.onFaceChange?.(face);
    if (!this.isOpen || !this.catalog) { this.emit(); return; }
    const doc = this.sampleDoc(face, this.edition);
    if (doc) this.navigate(doc.id, null, "face");
  }

  /** Switch revision R1 <-> R2 on the current sample face. */
  setEdition(edition: PlateEditionKey) {
    if (this.edition === edition && this.isOpen && this.doc?.edition === edition) return;
    this.edition = edition;
    if (!this.isOpen || !this.catalog) { this.emit(); return; }
    if (this.doc?.kind === "sample") {
      const doc = this.sampleDoc(this.face, edition);
      if (doc) this.navigate(doc.id, null, "edition");
    } else {
      // From the audit document, an edition choice returns to the sample set.
      const doc = this.sampleDoc(this.face, edition);
      if (doc) this.navigate(doc.id, null, "edition");
    }
  }

  /** Open the synthetic dense audit plate and frame one of its end targets. */
  openAudit(target: "code-last" | "service-mark" = "code-last") {
    const actionStarted = performance.now();
    this.isOpen = true;
    void this.ensureCatalog().then((catalog) => {
      if (!this.isOpen) return;
      const doc = catalog.documents.find((d) => d.id === "audit-dense");
      if (doc) this.navigate(doc.id, target, "audit-open", { animate: false, startedAt: actionStarted });
    });
  }

  /** Frame a named target of the current document (smooth pan/zoom). */
  focusTarget(targetId: string, animate = true) {
    if (!this.doc) return;
    const target = this.doc.targets.find((t) => t.id === targetId);
    if (!target) return;
    this.navigate(this.doc.id, targetId, "focus", { animate, sameDoc: true });
  }

  /** Fit the whole document into the stage and measure the re-clear. */
  fit(animate = true) {
    if (!this.doc) return;
    this.gen += 1;
    const navId = ++this.navSeq;
    this.activeTargetId = null;
    this.navigations.push({
      id: navId, at: performance.now(), action: "fit",
      fromDoc: this.docKey, toDoc: this.docKey,
      face: this.doc.side, edition: this.doc.edition, target: null,
    });
    const to = this.fitTransform();
    const sameView = Math.abs(this.view.scale - to.scale) < 1e-4 &&
      Math.abs(this.view.ox - to.ox) < 0.5 && Math.abs(this.view.oy - to.oy) < 0.5;
    const doAnimate = animate && !!this.canvas && !sameView;
    if (doAnimate) this.startTween(to, 420);
    else { this.view = to; this.tween = undefined; }
    this.fitScaleValue = this.fitTransform().scale;
    this.armClear(this.doc, null, "fit", navId, performance.now(), doAnimate);
    this.syncVisibleTiles();
    this.emit();
  }

  private navigate(docKey: string, targetId: string | null, intent: string,
    opts: { animate?: boolean; sameDoc?: boolean; startedAt?: number } = {}) {
    const doc = this.docForKey(docKey);
    if (!doc) return;
    this.gen += 1;
    const navId = ++this.navSeq;
    const fromDoc = this.docKey;
    this.docKey = docKey;
    this.doc = doc;
    this.activeTargetId = targetId;
    this.navigations.push({
      id: navId, at: performance.now(), action: intent,
      fromDoc, toDoc: docKey,
      face: doc.side, edition: doc.edition, target: targetId,
    });
    if (this.navigations.length > 100) this.navigations.shift();

    // Initial view for the navigation. Switching between the four sample
    // plates (identical 544x164 geometry) lands on the same fit transform, so
    // skip the tween there: the image swap is instant and clear timing is not
    // held back by a redundant animation.
    const target = targetId ? doc.targets.find((t) => t.id === targetId) : undefined;
    const to = targetId ? (target ? this.targetTransform(target.rect) : this.fitTransform()) : this.fitTransform();
    const sameView = Math.abs(this.view.scale - to.scale) < 1e-4 &&
      Math.abs(this.view.ox - to.ox) < 0.5 && Math.abs(this.view.oy - to.oy) < 0.5;
    const animate = opts.animate !== false && !!this.canvas && !sameView;
    if (animate) this.startTween(to, targetId ? 460 : 420);
    else { this.view = to; this.tween = undefined; }
    this.fitScaleValue = this.fitTransform().scale;
    this.armClear(doc, targetId, intent, navId, opts.startedAt ?? performance.now(), animate);
    this.syncVisibleTiles();
    this.emit();
  }

  /** Arm the "first clear" measurement for the navigation's required tiles. */
  private armClear(doc: PlateDocument, targetId: string | null, intent: string, navId: number, startedAt: number, waitTween = false) {
    let required: PlateTile[];
    if (targetId) {
      const target = doc.targets.find((t) => t.id === targetId)!;
      required = tilesIntersecting(doc, target.rect);
    } else {
      // Whole-plate navigation: the fitted view shows every tile.
      required = [...doc.tiles];
    }
    this.pendingClear = {
      navId, gen: this.gen, docKey: doc.id, targetId, intent,
      startedAt, requiredUrls: required.map((t) => t.url), waitTween,
    };
  }

  // ---- view geometry ------------------------------------------------------

  private stageSize(): { w: number; h: number } {
    return { w: this.cssW || 900, h: this.cssH || 520 };
  }

  private fitTransform(): ViewTransform {
    if (!this.doc) return { scale: 1, ox: 0, oy: 0 };
    const { w, h } = this.stageSize();
    const scale = Math.min(w / this.doc.width, h / this.doc.height);
    return {
      scale,
      ox: (w - this.doc.width * scale) / 2,
      oy: (h - this.doc.height * scale) / 2,
    };
  }

  /** Transform that frames a target rect with comfortable margin. */
  private targetTransform(rect: PlateRect): ViewTransform {
    const { w, h } = this.stageSize();
    const fit = this.fitTransform().scale;
    // Frame the target neighborhood: scale so the rect fills ~62% of the
    // smaller stage axis, but never below fit and never above native*3.
    const wanted = Math.min((w * 0.62) / rect.w, (h * 0.62) / rect.h);
    const scale = Math.max(fit, Math.min(wanted, this.doc ? Math.max(3, this.doc.width / 512) : 3));
    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    return { scale, ox: w / 2 - cx * scale, oy: h / 2 - cy * scale };
  }

  private startTween(to: ViewTransform, duration: number) {
    this.tween = { from: { ...this.view }, to, start: performance.now(), duration };
  }

  /** Drag pan in CSS pixel deltas. */
  panBy(dx: number, dy: number) {
    if (!this.doc) return;
    this.tween = undefined;
    this.view.ox += dx;
    this.view.oy += dy;
    this.clampView();
  }

  zoomAt(cssX: number, cssY: number, factor: number) {
    if (!this.doc) return;
    this.tween = undefined;
    const before = this.view.scale;
    const fit = this.fitTransform().scale;
    const next = Math.max(fit * 0.9, Math.min(MAX_SCALE, before * factor));
    if (next === before) return;
    const ix = (cssX - this.view.ox) / before;
    const iy = (cssY - this.view.oy) / before;
    this.view.scale = next;
    this.view.ox = cssX - ix * next;
    this.view.oy = cssY - iy * next;
    this.clampView();
    this.syncVisibleTiles();
  }

  zoomButton(factor: number) {
    const { w, h } = this.stageSize();
    this.zoomAt(w / 2, h / 2, factor);
    this.emit();
  }

  private clampView() {
    if (!this.doc) return;
    const { w, h } = this.stageSize();
    const s = this.view.scale;
    const imgW = this.doc.width * s;
    const imgH = this.doc.height * s;
    if (imgW <= w) this.view.ox = (w - imgW) / 2;
    else this.view.ox = Math.min(0, Math.max(w - imgW, this.view.ox));
    if (imgH <= h) this.view.oy = (h - imgH) / 2;
    else this.view.oy = Math.min(0, Math.max(h - imgH, this.view.oy));
  }

  // ---- canvas lifecycle + render loop ------------------------------------

  attachCanvas(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: false }) ?? undefined;
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      this.cssW = Math.max(1, rect.width);
      this.cssH = Math.max(1, rect.height);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const bw = Math.round(this.cssW * dpr);
      const bh = Math.round(this.cssH * dpr);
      if (canvas.width !== bw || canvas.height !== bh) {
        canvas.width = bw;
        canvas.height = bh;
      }
      if (this.doc) {
        this.fitScaleValue = this.fitTransform().scale;
        this.clampView();
      }
    };
    resize();
    this.resizeObserver = new ResizeObserver(resize);
    this.resizeObserver.observe(canvas);
    if (!this.loopRunning) {
      this.loopRunning = true;
      const tick = (now: number) => {
        if (!this.loopRunning) return;
        this.advanceTween(now);
        this.syncVisibleTiles();
        this.draw();
        this.checkClear();
        this.raf = requestAnimationFrame(tick);
      };
      this.raf = requestAnimationFrame(tick);
    }
    this.emit();
  }

  detachCanvas() {
    this.loopRunning = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    this.canvas = undefined;
    this.ctx = undefined;
    this.tween = undefined;
    this.emit();
  }

  private advanceTween(now: number) {
    const tw = this.tween;
    if (!tw) return;
    const t = Math.min(1, (now - tw.start) / tw.duration);
    const e = EASE(t);
    this.view = {
      scale: tw.from.scale + (tw.to.scale - tw.from.scale) * e,
      ox: tw.from.ox + (tw.to.ox - tw.from.ox) * e,
      oy: tw.from.oy + (tw.to.oy - tw.from.oy) * e,
    };
    if (t >= 1) this.tween = undefined;
  }

  // ---- tile loading / cache ---------------------------------------------

  private entryFor(url: string): TileEntry {
    let entry = this.tileCache.get(url);
    if (!entry) {
      entry = { url, bytes: 0, status: "loading" };
      this.tileCache.set(url, entry);
    }
    return entry;
  }

  /**
   * Start loading an asset unless it is already resident or in flight.
   * Cache hits are intentionally silent here: the render loop calls this every
   * frame, and revisit accounting is derived from the request log / network
   * observer rather than from per-frame cache checks.
   */
  private ensureAsset(ref: { url: string; docKey: string; kind: PlateRequestRecord["kind"] }) {
    const entry = this.entryFor(ref.url);
    if (entry.status === "ok") return;
    if (entry.status === "loading" && entry.promise) return;
    const record: PlateRequestRecord = {
      id: this.nextRequestId++, docKey: ref.docKey, url: plateUrl(ref.url),
      kind: ref.kind, bytes: 0, startedAt: performance.now(), status: "loading", fromCache: false,
    };
    this.requests.push(record);
    if (this.requests.length > 300) this.requests.shift();
    entry.promise = (async () => {
      try {
        const response = await fetch(plateUrl(ref.url), { cache: "no-store" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const buffer = await response.arrayBuffer();
        const bitmap = await createImageBitmap(new Blob([buffer]));
        entry.bytes = buffer.byteLength;
        entry.bitmap = bitmap;
        entry.status = "ok";
        record.bytes = buffer.byteLength;
        record.finishedAt = performance.now();
        record.status = "ok";
      } catch (error) {
        entry.status = "error";
        record.finishedAt = performance.now();
        record.status = "error";
        void error;
      } finally {
        this.emit();
      }
    })();
  }

  /** Load the preview + every tile intersecting the current viewport. */
  private syncVisibleTiles() {
    const doc = this.doc;
    if (!doc || !this.isOpen) return;
    if (doc.preview) this.ensureAsset({ url: doc.preview.url, docKey: doc.id, kind: "preview" });
    const { w, h } = this.stageSize();
    const s = this.view.scale;
    // Image-space rectangle currently on screen.
    const vx0 = -this.view.ox / s;
    const vy0 = -this.view.oy / s;
    const vx1 = (w - this.view.ox) / s;
    const vy1 = (h - this.view.oy) / s;
    for (const tile of doc.tiles) {
      const visible = tile.x < vx1 && tile.x + tile.w > vx0 &&
        tile.y < vy1 && tile.y + tile.h > vy0;
      if (visible) this.ensureAsset({ url: tile.url, docKey: doc.id, kind: "tile" });
    }
    // Always keep the pending-clear required set resident even if a tween
    // momentarily frames slightly outside the viewport intersection test.
    if (this.pendingClear && this.pendingClear.gen === this.gen) {
      for (const url of this.pendingClear.requiredUrls) {
        if (doc.tiles.some((t) => t.url === url)) {
          this.ensureAsset({ url, docKey: doc.id, kind: "tile" });
        }
      }
    }
  }

  // ---- drawing ------------------------------------------------------------

  private draw() {
    const canvas = this.canvas;
    const ctx = this.ctx;
    const doc = this.doc;
    if (!canvas || !ctx || !doc || !this.isOpen) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Stage backdrop.
    const bg = ctx.createLinearGradient(0, 0, 0, this.cssH);
    bg.addColorStop(0, "#0c1a22");
    bg.addColorStop(1, "#07121a");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, this.cssW, this.cssH);

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.setTransform(dpr * this.view.scale, 0, 0, dpr * this.view.scale,
      dpr * this.view.ox, dpr * this.view.oy);

    const drawn: string[] = [];
    // Low-res whole-plate underlay first (instant layout + colour identity).
    if (doc.preview) {
      const entry = this.tileCache.get(doc.preview.url);
      if (entry?.bitmap) {
        ctx.drawImage(entry.bitmap, 0, 0, doc.width, doc.height);
        drawn.push(doc.preview.url);
      }
    }
    // Full-resolution tiles.
    for (const tile of doc.tiles) {
      const entry = this.tileCache.get(tile.url);
      if (entry?.bitmap) {
        ctx.drawImage(entry.bitmap, tile.x, tile.y, tile.w, tile.h);
        drawn.push(tile.url);
      }
    }

    // Focus brackets around the active target (screen-space line width).
    if (this.activeTargetId) {
      const target = doc.targets.find((t) => t.id === this.activeTargetId);
      if (target) {
        const r = target.rect;
        const lw = Math.max(1.5, 2.5 / this.view.scale);
        const len = Math.min(r.w, r.h) * 0.22;
        ctx.strokeStyle = "rgba(255, 200, 106, 0.95)";
        ctx.lineWidth = lw;
        ctx.beginPath();
        const corners: Array<[number, number, number, number]> = [
          [r.x, r.y, 1, 1], [r.x + r.w, r.y, -1, 1],
          [r.x, r.y + r.h, 1, -1], [r.x + r.w, r.y + r.h, -1, -1],
        ];
        for (const [cx, cy, sx, sy] of corners) {
          ctx.moveTo(cx + sx * len, cy);
          ctx.lineTo(cx, cy);
          ctx.lineTo(cx, cy + sy * len);
        }
        ctx.stroke();
      }
    }

    this.lastDraw = { docKey: doc.id, generation: this.gen, tileUrls: drawn, at: performance.now() };
  }

  // ---- clear measurement --------------------------------------------------

  private checkClear() {
    const pending = this.pendingClear;
    if (!pending) return;
    if (pending.gen !== this.gen || pending.docKey !== this.docKey) {
      this.pendingClear = undefined;
      return;
    }
    const allResident = pending.requiredUrls.every((url) => {
      const e = this.tileCache.get(url);
      return e?.status === "ok" && !!e.bitmap;
    });
    if (!allResident) return;
    // Animated travel must finish before the endpoint is actually readable.
    if (pending.waitTween && this.tween) return;
    // The latest frame must already have painted the required tiles.
    const painted = pending.requiredUrls.every((url) => this.lastDraw?.tileUrls.includes(url));
    if (!painted) return;
    const clearAt = performance.now();
    const bytesAtClear = this.requests.reduce((sum, r) =>
      r.docKey === pending.docKey && r.status === "ok" && (r.finishedAt ?? Infinity) <= clearAt
        ? sum + r.bytes : sum, 0);
    const rec: PlateClearRecord = {
      id: ++this.clearSeq, navId: pending.navId, docKey: pending.docKey,
      targetId: pending.targetId, intent: pending.intent,
      startedAt: pending.startedAt, clearAt, waitMs: clearAt - pending.startedAt,
      bytesAtClear, tileUrls: [...pending.requiredUrls],
    };
    this.clears.push(rec);
    if (this.clears.length > 100) this.clears.shift();
    this.pendingClear = undefined;
    this.emit();
  }

  dispose() {
    this.detachCanvas();
    this.listeners.clear();
  }
}
