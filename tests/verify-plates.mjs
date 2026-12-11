#!/usr/bin/env node
/**
 * Nameplate close-up acceptance for the pump demonstration desk.
 *
 * Reproduces the task's protocol with a fresh Chromium session per scenario,
 * empty cache + 5 Mbps down / 100 ms RTT via CDP:
 *
 *   A. Literal mandated session on ?case=4: front far view -> rotate to back
 *      -> zoom -> correct back glyph readable within 1 s -> R2 edition ->
 *      front -> return to the machine with the front orientation.
 *   B. Only zoom the front face (main modal): the back high-res image is never
 *      transferred, edition switching stays identity-correct, return keeps
 *      orientation.
 *   C. Multiple rapid flips / the original stale-frame race (cold delayed
 *      R2-back): the painted frame always matches the current face+edition.
 *   D. Synthetic 4096x1024 dense plate with two end targets: single-point
 *      first-clear bytes <= half of the full clear image; tablet-width fit is
 *      unreadable; records the rendered target size.
 *   E. Same synthetic image, two-end ping-pong + real drag sweep: per-leg
 *      clear waits, requests on return visits (app cache), cumulative bytes.
 *
 * Writes docs/plate-verification.json and screenshots docs/shots/plate-*.png.
 * Run after `npm run build` and `node tools/serve.mjs --port 8765 --dir release`:
 *   node tests/verify-plates.mjs
 */
import { chromium } from "/opt/node-22/lib/node_modules/playwright/index.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const SHOTS = path.join(root, "docs", "shots");
fs.mkdirSync(SHOTS, { recursive: true });

const BASE = process.env.PLATE_URL ?? "http://127.0.0.1:8765/";
const KIB = 1024;
const checks = [];
const sessionRecords = [];
const screenshots = [];
let failures = 0;

function check(name, ok, detail) {
  checks.push({ name, ok: !!ok, detail: String(detail) });
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}  —  ${detail}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const basename = (u) => {
  try { return decodeURIComponent(u.split("?")[0].split("/").pop() || u); }
  catch { return u.split("/").pop(); }
};
const PLATE_IMG_RE = /\/plates\/.*\.(png|jpe?g)(\?.*)?$/i;
const plateImgEntries = (entries) => entries.filter((e) => PLATE_IMG_RE.test(e.url));
const sumBytes = (entries) => entries.reduce((n, e) => n + (e.bytes || 0), 0);

async function openSession(browser, { viewport = { width: 1280, height: 900 }, throttle = true } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e?.message || e)));
  const responses = [];
  const requests = [];
  page.on("response", (r) => {
    let bytes = Number(r.headers()["content-length"]);
    if (!Number.isFinite(bytes)) bytes = 0;
    responses.push({ url: r.url(), bytes, status: r.status(), type: r.request().resourceType() });
  });
  page.on("request", (r) => requests.push({ url: r.url(), type: r.resourceType(), method: r.method() }));
  let cdp = null;
  if (throttle) {
    cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 100,
      downloadThroughput: Math.round((5 * 1024 * 1024) / 8),
      uploadThroughput: Math.round((1 * 1024 * 1024) / 8),
      connectionType: "cellular3g",
    });
  }
  return { context, page, responses, requests, pageErrors, cdp };
}

async function gotoDesk(sess, casePath = "") {
  await sess.page.goto(BASE + casePath, { waitUntil: "commit" });
  await sess.page.waitForFunction(
    () => window.__pumpTest && window.__pumpTest.snapshot().displayed.bladeCount > 0,
    null, { timeout: 15000 },
  );
  await sess.page.waitForFunction(() => window.__pumpTest.plate.snapshot().catalogLoaded, null, { timeout: 8000 }).catch(() => {});
}

const plateSnap = (sess) => sess.page.evaluate(() => window.__pumpTest.plate.snapshot());
const angleNow = (sess) => sess.page.evaluate(() => window.__pumpTest.controller.snapshot().angle);

async function waitAngleNear(sess, target, tol = 0.1, timeout = 3500) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const a = await angleNow(sess);
    const norm = ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    const d = Math.min(Math.abs(norm - target), Math.abs(norm - target - Math.PI * 2), Math.abs(norm - target + Math.PI * 2));
    if (d <= tol) return { ok: true, angle: a, norm };
    await sleep(40);
  }
  return { ok: false, angle: await angleNow(sess) };
}

/** Poll for the clear record belonging to the latest navigation. */
async function waitClear(sess, docKey, targetId, timeout = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const s = await plateSnap(sess);
    const nav = s.navigations[s.navigations.length - 1];
    const c = s.lastClear;
    if (c && nav && c.navId === nav.id && c.docKey === docKey &&
      (targetId === undefined || c.targetId === targetId)) {
      return { rec: c, wallMs: Date.now() - t0, snap: s };
    }
    await sleep(40);
  }
  return null;
}

async function shot(sess, name, selector) {
  const file = path.join(SHOTS, name);
  try {
    // Scroll the target into view, then capture the viewport with the same
    // reliable path as tests/verify.mjs (element/clip screenshots can hang
    // under SwiftShader + continuous WebGL frames on a loaded CI host).
    if (selector) await sess.page.locator(selector).first().scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
    await sleep(250);
    await sess.page.screenshot({ path: file, timeout: 30000 });
    screenshots.push(name);
  } catch (e) {
    console.log("  screenshot skipped:", name, String(e.message).slice(0, 80));
  }
}

/**
 * Average field colour INSIDE the fitted plate rectangle, sampled from the
 * empty right-hand band (the sample numbers sit on the left). Uses the live
 * view transform so letterboxed stage backdrop is never sampled.
 */
async function plateBgColor(sess, selector) {
  return sess.page.$eval(selector, (el) => {
    const snap = window.__pumpTest.plate.snapshot();
    const doc = snap.doc;
    const v = snap.view;
    if (!doc) return null;
    const dpr = el.width / Math.max(1, el.clientWidth || el.width);
    const px = v.ox * dpr;
    const py = v.oy * dpr;
    const pw = doc.width * v.scale * dpr;
    const ph = doc.height * v.scale * dpr;
    const ctx = el.getContext("2d");
    const pts = [];
    for (const fx of [0.62, 0.72, 0.82, 0.92]) {
      for (const fy of [0.32, 0.5, 0.68]) {
        const x = Math.floor(px + pw * fx);
        const y = Math.floor(py + ph * fy);
        if (x < 0 || y < 0 || x >= el.width || y >= el.height) continue;
        const d = ctx.getImageData(x, y, 1, 1).data;
        if (d[0] + d[1] + d[2] < 300) pts.push([d[0], d[1], d[2]]);
      }
    }
    if (!pts.length) return null;
    const avg = pts.reduce((a, p) => [a[0] + p[0], a[1] + p[1], a[2] + p[2]], [0, 0, 0])
      .map((v2) => Math.round(v2 / pts.length));
    return { rgb: avg, samples: pts.length };
  });
}

async function viewCenterImageX(sess) {
  const s = await plateSnap(sess);
  return (s.view.cssW / 2 - s.view.ox) / s.view.scale;
}

/** Poll until the fit transform stops changing (tween + ResizeObserver settled). */
async function waitViewSettled(sess, { maxMs = 3000, wantScaleBelow } = {}) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < maxMs) {
    const s = await plateSnap(sess);
    const v = `${s.view.scale.toFixed(6)}|${s.view.ox.toFixed(2)}|${s.view.oy.toFixed(2)}`;
    if (last === v && (!wantScaleBelow || s.view.scale < wantScaleBelow)) return s;
    last = v;
    await sleep(100);
  }
  return plateSnap(sess);
}

/**
 * Repeated full-width pointer sweeps until the view centre reaches the target
 * end of the wide plate (each gesture is a real drag; panning accumulates and
 * the session clamps to the image bounds).
 */
async function sweepToEnd(sess, direction, targetX) {
  for (let i = 0; i < 10; i++) {
    if (direction === "right") await dragCanvas(sess, "#plate", 0.85, 0.15, 0.5, 14);
    else await dragCanvas(sess, "#plate", 0.15, 0.85, 0.5, 14);
    const cx = await viewCenterImageX(sess);
    if ((direction === "right" && cx > targetX) || (direction === "left" && cx < targetX)) return { gestures: i + 1, centerX: Math.round(cx) };
  }
  return { gestures: 10, centerX: Math.round(await viewCenterImageX(sess)) };
}

function classifyBg(bg) {
  if (!bg) return "unknown";
  const [r, g, b] = bg.rgb;
  if (r > g + 14 && r > b + 8 && r < 150) return "maroon-back";
  if (b >= r && g > r + 8 && b > 35) return "teal-front";
  return "other";
}

async function dragCanvas(sess, selector, x0Frac, x1Frac, yFrac = 0.52, steps = 16) {
  const box = await sess.page.locator(selector).boundingBox();
  if (!box) throw new Error(`no box for ${selector}`);
  const x0 = box.x + box.width * x0Frac;
  const y0 = box.y + box.height * yFrac;
  const x1 = box.x + box.width * x1Frac;
  await sess.page.mouse.move(x0, y0);
  await sess.page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    await sess.page.mouse.move(x0 + ((x1 - x0) * i) / steps, y0, { steps: 2 });
    await sleep(20);
  }
  await sess.page.mouse.up();
  await sleep(450);
}

function recordSession(name, sess, extra = {}) {
  sessionRecords.push({
    name,
    pageErrors: sess.pageErrors,
    plateImageResponses: plateImgEntries(sess.responses).map((e) => ({
      file: basename(e.url), url: e.url.replace(BASE, ""), bytes: e.bytes, status: e.status,
    })),
    plateImageRequests: sess.requests.filter((r) => PLATE_IMG_RE.test(r.url)).map((r) => basename(r.url)),
    ...extra,
  });
}

/* ============================ Scenario A ============================ */
async function scenarioA(browser) {
  console.log("\n== A: 5 Mbps 新会话 · 正面远看 → 背面放大 → 回正面 ==");
  const sess = await openSession(browser);
  const { page } = sess;
  try {
    await gotoDesk(sess, "?case=4");
    const bootAngle = await angleNow(sess);
    check("A0 启动后停在正面（angle≈0）", Math.abs(((bootAngle % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) < 0.05, `angle=${bootAngle.toFixed(3)}`);

    const preImages = plateImgEntries(sess.responses);
    const preSnap = await plateSnap(sess);
    check("A1 未打开特写时无铭牌高精图请求", preImages.length === 0 && preSnap.requests.filter((r) => r.kind !== "catalog").length === 0,
      `plate image responses=${preImages.length}, session image requests=${preSnap.requests.filter((r) => r.kind !== "catalog").length}（目录 ${preSnap.catalogLoaded ? "已预热元数据" : "未加载"}）`);
    await shot(sess, "plate-01-front-far.png");

    await page.click("#back");
    const backTurn = await waitAngleNear(sess, Math.PI, 0.09, 3500);
    check("A2 转到背面后朝向≈180°", backTurn.ok, `norm=${backTurn.norm?.toFixed?.(3) ?? "?"} angle=${backTurn.angle?.toFixed?.(3)}`);
    await sleep(250);
    await shot(sess, "plate-02-back-turned.png");

    const respMark = sess.responses.length;
    const reqMark = sess.requests.length;
    const clickAt = Date.now();
    await page.click("#zoom");
    const c1 = await waitClear(sess, "sample-back-R1", null, 10000);
    check("A3 放大后 1 秒内背面 R1 编号读清", !!c1 && c1.rec.waitMs <= 1000,
      c1 ? `clear wait=${Math.round(c1.rec.waitMs)} ms（轮询墙钟 ${c1.wallMs} ms）` : "超时未读清");
    const s1 = await plateSnap(sess);
    check("A4 读清的是当前背面 + R1 图版 + P71",
      c1 && s1.docKey === "sample-back-R1" && s1.doc.code === "P71" && s1.edition === "R1" && s1.face === "back" && /铭牌/.test(s1.doc.component),
      `${s1.docKey} · ${s1.doc.component} · ${s1.edition} · 编号 ${s1.doc?.code}`);
    const aImgs = plateImgEntries(sess.responses.slice(respMark));
    const aReqs = sess.requests.slice(reqMark).filter((r) => PLATE_IMG_RE.test(r.url));
    check("A5 本次只取得背面 R1 图像（无正面/他版完整图）",
      aImgs.length === 1 && basename(aImgs[0].url) === "R1-back.png" && aReqs.length === 1,
      `responses=[${aImgs.map((e) => `${basename(e.url)} ${e.bytes}B`).join(", ")}]`);
    await shot(sess, "plate-03-back-R1-clear.png", "#plate");

    await page.click("#issue-2");
    const c2 = await waitClear(sess, "sample-back-R2", null, 10000);
    check("A6 换版后背面 R2 末位字符读清（P79，≤1s）", !!c2 && c2.rec.waitMs <= 1000,
      c2 ? `wait=${Math.round(c2.rec.waitMs)} ms` : "超时");
    const s2 = await plateSnap(sess);
    check("A7 R2 背面字形身份正确（P79）", s2.docKey === "sample-back-R2" && s2.doc.code === "P79" && s2.doc.lastGlyph === "9",
      `${s2.docKey} code=${s2.doc?.code} last=${s2.doc?.lastGlyph}`);
    await sleep(300);
    await shot(sess, "plate-04-back-R2-P79.png", "#plate");

    await page.click("#front");
    const c3 = await waitClear(sess, "sample-front-R2", null, 10000);
    const frontAngle = await waitAngleNear(sess, 0, 0.12, 3500);
    check("A8 切到正面 R2 读清（P19）且整机转回 0°",
      !!c3 && c3.rec.waitMs <= 1000 && frontAngle.ok,
      c3 ? `front-R2 wait=${Math.round(c3.rec.waitMs)} ms, angleNorm=${frontAngle.norm?.toFixed(3)}` : `clear=${!!c3}, angle=${frontAngle.angle?.toFixed(3)}`);
    const s3 = await plateSnap(sess);
    check("A9 正面 R2 字形身份正确（P19）", s3.doc.code === "P19" && s3.doc.lastGlyph === "9", `${s3.docKey} code=${s3.doc?.code}`);
    await shot(sess, "plate-05-front-R2-P19.png", "#plate");

    await page.click("#zoom-out");
    await sleep(1000);
    const retAngle = await angleNow(sess);
    const rs = await plateSnap(sess);
    const ret = rs.returns[rs.returns.length - 1];
    const returnText = await page.locator("[data-testid=case-return-angle]").textContent().catch(() => "");
    const normRet = ((retAngle % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    check("A10 返回整机后朝向为正面 0°", Math.min(normRet, 2 * Math.PI - normRet) < 0.12 && ret?.face === "front",
      `angle=${retAngle.toFixed(3)} norm=${normRet.toFixed(3)} returnRecord=${JSON.stringify(ret && { face: ret.face, docKey: ret.docKey })} ui="${returnText.trim()}"`);
    await shot(sess, "plate-06-return-front.png");
    check("A11 会话无页面错误", sess.pageErrors.length === 0, sess.pageErrors.join(" | ") || "no pageerror");

    recordSession("A-literal-flow", sess, {
      clickToClearMs: { backR1: c1 ? c1.rec.waitMs : null, backR2: c2 ? c2.rec.waitMs : null, frontR2: c3 ? c3.rec.waitMs : null },
      returnOrientation: { angle: retAngle, face: ret?.face, ui: returnText.trim() },
      clickAtWall: clickAt,
    });
  } catch (e) {
    check("A 场景执行", false, String(e.stack || e));
    recordSession("A-literal-flow-ERROR", sess);
  } finally {
    await sess.context.close();
  }
}

/* ============================ Scenario B ============================ */
async function scenarioB(browser) {
  console.log("\n== B: 只放大正面（主弹窗）· 背面高精图零传输 ==");
  const sess = await openSession(browser);
  const { page } = sess;
  try {
    await gotoDesk(sess, "");
    const pre = plateImgEntries(sess.responses);
    check("B0 主界面未开特写时无铭牌图像", pre.length === 0, `${pre.length} image responses`);

    await page.click('[data-testid="plate-open"]');
    const c1 = await waitClear(sess, "sample-front-R1", null, 10000);
    const s1 = await plateSnap(sess);
    check("B1 主弹窗按当前正面打开 R1 并读清 P17（≤1s）",
      !!c1 && c1.rec.waitMs <= 1000 && s1.docKey === "sample-front-R1" && s1.doc.code === "P17" && s1.doc.partId === 7,
      c1 ? `wait=${Math.round(c1.rec.waitMs)} ms, ${s1.docKey}/${s1.doc?.code}/part${s1.doc?.partId}` : "timeout");
    await shot(sess, "plate-07-modal-front-R1-P17.png", "[data-testid=plate-stage]");

    await page.click('[data-testid="plate-edition-R2"]');
    const c2 = await waitClear(sess, "sample-front-R2", null, 10000);
    const s2 = await plateSnap(sess);
    check("B2 正面换 R2 读清 P19", !!c2 && s2.doc.code === "P19", c2 ? `wait=${Math.round(c2.rec.waitMs)} ms code=${s2.doc?.code}` : "timeout");

    const allImgs = plateImgEntries(sess.responses);
    const backImgs = allImgs.filter((e) => /-back\./i.test(basename(e.url)));
    const backReqs = sess.requests.filter((r) => PLATE_IMG_RE.test(r.url) && /-back\./i.test(r.url));
    const frontFiles = [...new Set(allImgs.map((e) => basename(e.url)))];
    check("B3 只看正面时另一面（背面）高精图零传输", backImgs.length === 0 && backReqs.length === 0,
      `back responses=${backImgs.length} (${sumBytes(backImgs)}B), back requests=${backReqs.length}; 已取得=[${frontFiles.join(", ")}]`);
    check("B4 正面取得的两版图像字节有计量", allImgs.some((e) => basename(e.url) === "R1-front.png") && allImgs.some((e) => basename(e.url) === "R2-front.png"),
      `${allImgs.map((e) => `${basename(e.url)}=${e.bytes}B`).join(", ")}`);

    await page.click('[data-testid="plate-close"]');
    await page.waitForSelector('[data-testid="plate-stage"]', { state: "detached", timeout: 5000 }).catch(() => {});
    await sleep(400);
    const rs = await plateSnap(sess);
    const ret = rs.returns[rs.returns.length - 1];
    const angle = await angleNow(sess);
    check("B5 返回整机且朝向保持正面", !!ret && ret.face === "front" && Math.abs(angle) < 0.2,
      `return=${JSON.stringify(ret && { face: ret.face, docKey: ret.docKey })} angle=${angle.toFixed(3)}`);
    check("B6 无页面错误", sess.pageErrors.length === 0, sess.pageErrors.join(" | ") || "ok");
    recordSession("B-front-only", sess, {
      firstClearMs: c1?.rec.waitMs ?? null, editionClearMs: c2?.rec.waitMs ?? null,
      backBytesTransferred: sumBytes(backImgs),
    });
  } catch (e) {
    check("B 场景执行", false, String(e.stack || e));
    recordSession("B-front-only-ERROR", sess);
  } finally {
    await sess.context.close();
  }
}

/* ============================ Scenario C ============================ */
async function scenarioC(browser) {
  console.log("\n== C: 多次翻面 + 冷启动旧图竞争（防旧图冒充） ==");
  const sess = await openSession(browser);
  const { page } = sess;
  try {
    await gotoDesk(sess, "?case=4");
    await page.click("#zoom");
    const c0 = await waitClear(sess, "sample-front-R1", null, 10000);
    check("C0 初始正面 R1 读清", !!c0, c0 ? `${Math.round(c0.rec.waitMs)} ms P17` : "timeout");
    await page.click("#issue-2");
    const c0b = await waitClear(sess, "sample-front-R2", null, 10000);
    check("C1 正面切 R2（P19）", !!c0b && (await plateSnap(sess)).doc.code === "P19", c0b ? `${Math.round(c0b.rec.waitMs)} ms` : "timeout");

    // Cold stale race: the delayed R2-back is in flight while we bounce front.
    await page.click("#back");
    await sleep(120);
    await page.click("#front");
    const cRace = await waitClear(sess, "sample-front-R2", null, 10000);
    await sleep(700);
    const sRace = await plateSnap(sess);
    const bgRace = await plateBgColor(sess, "#plate");
    const clsRace = classifyBg(bgRace);
    const backArrived = sess.requests.some((r) => /R2-back\.png/i.test(r.url));
    check("C2 竞争后最终画面仍是正面 R2（P19，未被迟到背面覆盖）",
      !!cRace && sRace.docKey === "sample-front-R2" && sRace.doc.code === "P19" &&
      sRace.lastDraw?.docKey === "sample-front-R2" && clsRace === "teal-front",
      `clear=${!!cRace} doc=${sRace.docKey} lastDraw=${sRace.lastDraw?.docKey} bg=${JSON.stringify(bgRace?.rgb)}(${clsRace}) R2-back arrived=${backArrived}`);
    await shot(sess, "plate-08-race-no-stale-front.png", "#plate");

    // Hammer: rapid face/edition alternation ending on the slow back-R2.
    const seq = [
      ["#back", 70], ["#front", 70], ["#back", 70], ["#issue-2", 70],
      ["#front", 70], ["#issue-2", 70], ["#back", 200],
    ];
    for (const [sel, ms] of seq) { await page.click(sel); await sleep(ms); }
    const cFinal = await waitClear(sess, "sample-back-R2", null, 12000);
    // Let every in-flight request settle.
    await page.waitForFunction(() => !window.__pumpTest.plate.snapshot().requests.some((r) => r.status === "loading"),
      null, { timeout: 8000 }).catch(() => {});
    await sleep(500);
    const sFinal = await plateSnap(sess);
    const bgFinal = await plateBgColor(sess, "#plate");
    const clsFinal = classifyBg(bgFinal);
    const pending = sFinal.requests.filter((r) => r.status === "loading").length;
    check("C3 快速连续翻面后身份=背面 R2（P79）且无挂起请求",
      !!cFinal && sFinal.docKey === "sample-back-R2" && sFinal.doc.code === "P79" &&
      sFinal.lastDraw?.docKey === "sample-back-R2" && pending === 0,
      `final=${sFinal.docKey}/${sFinal.doc?.code} lastDraw=${sFinal.lastDraw?.docKey} loading=${pending} clearWait=${cFinal ? Math.round(cFinal.rec.waitMs) : "null"}`);
    check("C4 实际画面底色为背面酒红（像素核对当前面）", clsFinal === "maroon-back",
      `center grid avg=${JSON.stringify(bgFinal?.rgb)} → ${clsFinal}`);
    await shot(sess, "plate-09-rapid-multi-flip-back-P79.png", "#plate");
    check("C5 竞争/连翻全程无页面错误", sess.pageErrors.length === 0, sess.pageErrors.join(" | ") || "ok");

    recordSession("C-rapid-race", sess, {
      raceFinal: { doc: sRace.docKey, bg: bgRace, class: clsRace, r2BackArrived: backArrived },
      hammerFinal: { doc: sFinal.docKey, code: sFinal.doc?.code, bg: bgFinal, class: clsFinal, clearMs: cFinal?.rec.waitMs ?? null },
    });
  } catch (e) {
    check("C 场景执行", false, String(e.stack || e));
    recordSession("C-rapid-race-ERROR", sess);
  } finally {
    await sess.context.close();
  }
}

/* ============================ Scenario D ============================ */
async function scenarioD(browser) {
  console.log("\n== D: 合成大图 · 单处查看字节预算 + 平板宽度不可读 ==");
  const sess = await openSession(browser, { viewport: { width: 1280, height: 900 } });
  const { page } = sess;
  const comparison = { single: null, pingpong: null };
  try {
    await gotoDesk(sess, "?case=4");
    const before = plateImgEntries(sess.responses).length;
    await page.click("[data-testid=case-audit]");
    const c = await waitClear(sess, "audit-dense", "code-last", 12000);
    const s = await plateSnap(sess);
    const doc = s.doc;
    const ratio = c ? c.rec.bytesAtClear / doc.fullClearBytes : Infinity;
    const tileCountAtClear = c ? c.rec.tileUrls.filter((u) => u.includes("/tile-")).length : 0;
    check("D1 合成大图左端编号末位首次读清", !!c && c.rec.targetId === "code-last",
      c ? `wait=${Math.round(c.rec.waitMs)} ms wall=${c.wallMs} required=[${c.rec.tileUrls.map(basename).join(",")}]` : "timeout");
    check("D2 单处首次读清图像 ≤ 该面完整清晰图的 1/2",
      !!c && c.rec.bytesAtClear <= doc.fullClearBytes * 0.5,
      c ? `已收 ${(c.rec.bytesAtClear / KIB).toFixed(1)} KiB / 完整清晰 ${(doc.fullClearBytes / KIB).toFixed(1)} KiB = ${(ratio * 100).toFixed(1)}%` : "no clear");
    check("D3 首次读清所需全清瓦片数 ≤ 总数一半（≤8/16）", tileCountAtClear <= 8, `required full tiles=${tileCountAtClear}（grid ${doc.tileCount}）`);
    check("D4 目标即左端编号末位（期望 7，瓦片 c0r0）",
      c?.rec.tileUrls.some((u) => u.endsWith("tile-c0-r0.jpg")) && doc.targets.find((t) => t.id === "code-last")?.expect === "7",
      `targets=${JSON.stringify(doc.targets.map((t) => [t.id, t.expect, t.rect]))}`);
    const dImgs = plateImgEntries(sess.responses.slice(before));
    check("D5 单处查看实际网络图像量与计量一致且远小于整面", sumBytes(dImgs) <= doc.fullClearBytes * 0.5,
      `network images so far=${dImgs.map((e) => `${basename(e.url)}=${(e.bytes / KIB).toFixed(1)}KiB`).join(" + ")} = ${(sumBytes(dImgs) / KIB).toFixed(1)} KiB`);
    await sleep(300);
    await shot(sess, "plate-10-audit-left-code-last-clear.png", "#plate");

    // Tablet-width fit: 1024x768 landscape, whole plate fitted.
    await page.setViewportSize({ width: 1024, height: 768 });
    await sleep(400);
    await page.click("[data-testid=case-fit]");
    // Wait for the fit tween/ResizeObserver to settle on the tablet layout.
    const fit1024 = await waitViewSettled(sess, { wantScaleBelow: 0.5 });
    const tLast = fit1024.doc.targets.find((t) => t.id === "code-last").rect;
    const tMark = fit1024.doc.targets.find((t) => t.id === "service-mark").rect;
    const fit = fit1024.view.scale;
    const sizes1024 = {
      width: 1024, fitScale: Number(fit.toFixed(4)), css: { w: fit1024.view.cssW, h: fit1024.view.cssH },
      codeLastScreenPx: { w: Math.round(tLast.w * fit), h: Math.round(tLast.h * fit) },
      serviceMarkScreenPx: { w: Math.round(tMark.w * fit), h: Math.round(tMark.h * fit) },
    };
    check("D6 平板宽 1024 整图适配后两个目标均小于可读尺寸（末位字形≈28px 级）",
      fit < 0.5 && sizes1024.codeLastScreenPx.h < 60 && sizes1024.serviceMarkScreenPx.h < 160,
      JSON.stringify(sizes1024));
    await shot(sess, "plate-11-audit-fit-tablet-1024.png", "#plate");

    // Narrower 768 portrait tablet width.
    await page.setViewportSize({ width: 768, height: 1024 });
    await sleep(400);
    await page.click("[data-testid=case-fit]");
    const fit768 = await waitViewSettled(sess, { wantScaleBelow: 0.5 });
    const fit2 = fit768.view.scale;
    const sizes768 = { width: 768, fitScale: Number(fit2.toFixed(4)), codeLastScreenH: Math.round(tLast.h * fit2), serviceMarkScreenH: Math.round(tMark.h * fit2) };
    check("D7 平板宽 768 整图适配后目标更小（密集小字不可读）", fit2 < 0.5 && sizes768.codeLastScreenH < 48, JSON.stringify(sizes768));
    await shot(sess, "plate-12-audit-fit-tablet-768.png", "#plate");

    comparison.single = {
      firstClearWaitMs: c?.rec.waitMs ?? null,
      wallMs: c?.wallMs ?? null,
      bytesAtClear: c?.rec.bytesAtClear ?? null,
      fullClearBytes: doc.fullClearBytes,
      ratioAtClear: Number(ratio.toFixed(4)),
      networkImageBytesByClearWindow: sumBytes(dImgs),
      requiredTiles: c?.rec.tileUrls.map(basename) ?? [],
      tabletFit: { w1024: sizes1024, w768: sizes768 },
    };
    recordSession("D-audit-single", sess, { budget: comparison.single });
    await sess.context.close();
  } catch (e) {
    check("D 场景执行", false, String(e.stack || e));
    recordSession("D-audit-single-ERROR", sess);
    await sess.context.close().catch(() => {});
  }
  return comparison;
}

/* ============================ Scenario E ============================ */
async function scenarioE(browser, comparison) {
  console.log("\n== E: 合成大图 · 两端来回查看（等待/回访请求/累计量）+ 真实拖动 ==");
  const sess = await openSession(browser);
  const { page } = sess;
  const legs = [];
  try {
    await gotoDesk(sess, "?case=4");
    await page.click("[data-testid=case-audit]");
    const l1 = await waitClear(sess, "audit-dense", "code-last", 12000);
    const s0 = await plateSnap(sess);
    legs.push({
      leg: "L1-left-first", target: "code-last",
      clearWaitMs: l1?.rec.waitMs ?? null, wallMs: l1?.wallMs ?? null,
      bytesAtClear: l1?.rec.bytesAtClear ?? null,
      newImageRequests: 0, newImageBytes: 0,
    });
    check("E0 首查左端读清", !!l1, l1 ? `${Math.round(l1.rec.waitMs)} ms` : "timeout");

    async function leg(name, target, testid) {
      const respMark = sess.responses.length;
      const reqMark = sess.requests.length;
      const snapBefore = await plateSnap(sess);
      const reqCountBefore = snapBefore.requests.length;
      await page.click(testid);
      const w = await waitClear(sess, "audit-dense", target, 12000);
      await sleep(350);
      const imgs = plateImgEntries(sess.responses.slice(respMark));
      const appNew = (await plateSnap(sess)).requests.slice(reqCountBefore).filter((r) => r.kind !== "catalog");
      const netNewReqs = sess.requests.slice(reqMark).filter((r) => PLATE_IMG_RE.test(r.url));
      const rec = {
        leg: name, target,
        clearWaitMs: w?.rec.waitMs ?? null, wallMs: w?.wallMs ?? null,
        bytesAtClear: w?.rec.bytesAtClear ?? null,
        newImageRequests: netNewReqs.length,
        newAppRequests: appNew.length,
        newImageBytes: sumBytes(imgs),
        newFiles: imgs.map((e) => `${basename(e.url)}:${e.bytes}`),
        appNewKeys: appNew.map((r) => `${r.docKey}/${basename(r.url)}:${r.status}`),
      };
      legs.push(rec);
      check(`E-${name} ${target} 读清并记录回访请求`, !!w,
        `wait=${rec.clearWaitMs != null ? Math.round(rec.clearWaitMs) : "null"} ms; 网络新请求=${rec.newImageRequests}; 应用新请求=${rec.newAppRequests}; 新增=${(rec.newImageBytes / KIB).toFixed(1)}KiB [${rec.newFiles.join(",") || "无"}]`);
      return rec;
    }

    const r1 = await leg("R1-right", "service-mark", "[data-testid=case-target-service-mark]");
    const l2 = await leg("L2-left-return", "code-last", "[data-testid=case-target-code-last]");
    const r2 = await leg("R2-right-return", "service-mark", "[data-testid=case-target-service-mark]");

    // Return visits must not re-fetch the endpoint's own full-res tile.
    const leftTileRefetched = l2.newFiles.some((f) => f.startsWith("tile-c0-r0")) || l2.appNewKeys.some((k) => k.includes("tile-c0-r0"));
    const rightTileRefetched = r2.newFiles.some((f) => f.startsWith("tile-c7-r1")) || r2.appNewKeys.some((k) => k.includes("tile-c7-r1"));
    check("E5 再次返回左端：末位瓦片走内存缓存、零重新下载", !leftTileRefetched,
      `L2 new files=[${l2.newFiles.join(",") || "无"}] app=[${l2.appNewKeys.join(",") || "无"}]`);
    check("E6 再次返回右端：检修标记瓦片走内存缓存、零重新下载", !rightTileRefetched,
      `R2 new files=[${r2.newFiles.join(",") || "无"}] app=[${r2.appNewKeys.join(",") || "无"}]`);

    // Real pointer drag along the same plate, repeated sweeps to actually reach
    // each end of the 4096 px image (all tiles are cached after the legs).
    const sweepRight = await sweepToEnd(sess, "right", 3300);
    await sleep(400);
    const dragRightSnap = await plateSnap(sess);
    await shot(sess, "plate-13-drag-to-right-mark.png", "#plate");
    const sweepLeft = await sweepToEnd(sess, "left", 800);
    await sleep(400);
    const dragLeftSnap = await plateSnap(sess);
    await shot(sess, "plate-14-drag-back-to-left-code.png", "#plate");
    const settled = dragLeftSnap.requests.every((r) => r.status !== "loading");
    check("E7 真实拖动沿同一面划到右端再划回：到达两端、无挂起、瓦片均已缓存",
      settled && sweepRight.centerX != null && sweepRight.centerX > 3300 &&
      sweepLeft.centerX != null && sweepLeft.centerX < 800 &&
      dragRightSnap.cacheSize >= 2 && dragLeftSnap.cacheSize >= 2,
      `right sweep=${JSON.stringify(sweepRight)}; left sweep=${JSON.stringify(sweepLeft)}; cache right=${dragRightSnap.cacheSize} left=${dragLeftSnap.cacheSize}; loading=${dragLeftSnap.requests.filter((r) => r.status === "loading").length}`);

    const finalSnap = await plateSnap(sess);
    const auditBytes = finalSnap.totals.byDoc["audit-dense"] ?? 0;
    const netAudit = plateImgEntries(sess.responses).filter((e) => e.url.includes("/audit/"));
    comparison.pingpong = {
      legs,
      dragSweeps: { right: sweepRight, left: sweepLeft },
      cumulativeAppBytes: finalSnap.totals.bytes,
      cumulativeAuditBytes: auditBytes,
      cumulativeNetworkImageBytes: sumBytes(netAudit),
      cumulativeNetworkImageRequests: netAudit.length,
      cacheSizeAtEnd: finalSnap.cacheSize,
      drag: {
        rightCacheSize: dragRightSnap.cacheSize,
        leftCacheSize: dragLeftSnap.cacheSize,
      },
    };
    check("E8 两端来回累计图像量已记录", auditBytes > 0,
      `audit 累计 ${(auditBytes / KIB).toFixed(1)} KiB / ${netAudit.length} 个响应；全会话 ${(finalSnap.totals.bytes / KIB).toFixed(1)} KiB`);
    check("E9 无页面错误", sess.pageErrors.length === 0, sess.pageErrors.join(" | ") || "ok");
    recordSession("E-audit-pingpong", sess, { pingpong: comparison.pingpong });
    await sess.context.close();
  } catch (e) {
    check("E 场景执行", false, String(e.stack || e));
    recordSession("E-audit-pingpong-ERROR", sess);
    await sess.context.close().catch(() => {});
  }
  return comparison;
}

/* ============================ main ============================ */
async function main() {
  const browser = await chromium.launch({
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-background-timer-throttling"],
  });
  let comparison = { single: null, pingpong: null };
  try {
    await scenarioA(browser);
    await scenarioB(browser);
    await scenarioC(browser);
    const d = await scenarioD(browser);
    comparison = d;
    const e = await scenarioE(browser, comparison);
    comparison = e;
  } catch (e) {
    console.error("FATAL", e);
    check("脚本主流程", false, String(e.stack || e));
  } finally {
    await browser.close();
  }

  const report = {
    task: "nameplate-view-closeup",
    generatedAt: new Date().toISOString(),
    baseUrl: BASE,
    conditions: {
      session: "fresh BrowserContext per scenario, cache disabled via CDP",
      network: "5 Mbps download / 1 Mbps upload / 100 ms RTT (CDP Network.emulateNetworkConditions)",
      browser: "Playwright bundled Chromium, SwiftShader",
      viewports: ["1280x900", "1024x768", "768x1024"],
    },
    summary: { total: checks.length, passed: checks.filter((c) => c.ok).length, failed: failures },
    checks,
    comparison,
    sessions: sessionRecords,
    screenshots,
  };
  fs.writeFileSync(path.join(root, "docs", "plate-verification.json"), JSON.stringify(report, null, 2));
  console.log(`\n${report.summary.passed}/${report.summary.total} plate checks passed`);
  console.log(`report -> docs/plate-verification.json; screenshots -> docs/shots/plate-*.png`);
  if (failures) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
