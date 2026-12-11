import { useState } from "react";
import type { PlateSession } from "../plates/PlateSession";
import { PlateViewer, usePlateSnapshot } from "../plates/PlateViewer";

const FACE_TEXT: Record<string, string> = { front: "正面", back: "背面", audit: "合成大图" };

/**
 * The ?case=4 nameplate workbench: keeps the reproduction sample's control ids
 * and verb flow (转到正面 / 转到背面 / 放大铭牌 / 返回整机 / 切到新版铭牌),
 * but drives the tiled, race-safe PlateSession instead of the sample's
 * prefetch-and-assign <img> logic.
 */
export function PlateWorkbench({ session }: { session: PlateSession }) {
  const snap = usePlateSnapshot(session);
  const [zoomed, setZoomed] = useState(false);
  const latestNav = snap.navigations[snap.navigations.length - 1];
  const currentClear = snap.lastClear && latestNav && snap.lastClear.navId === latestNav.id
    ? snap.lastClear
    : null;
  const imageRequests = snap.requests.filter((r) => r.kind !== "catalog");

  return (
    <section className="plate-case" aria-label="铭牌检视（case=4）" data-testid="plate-case">
      <header className="plate-case-head">
        <h2>叶轮铭牌 · 随视角特写</h2>
        <p className="plate-case-status" data-testid="case-plate-status" aria-live="polite">
          {snap.doc
            ? <>当前部件：{snap.doc.component}　|　视角：{FACE_TEXT[snap.face] ?? snap.face}　|　图版：{snap.edition}　|　编号：<b data-testid="case-code">{snap.doc.code}</b></>
            : "铭牌目录准备中"}
          {currentClear && (
            <>　|　特写变清 <b data-testid="case-clear-wait">{(currentClear.waitMs ?? 0).toFixed(0)} ms</b></>
          )}
        </p>
      </header>

      <div className="plate-case-controls">
        <button type="button" id="front" data-testid="case-front"
          className={snap.face === "front" ? "is-active" : ""}
          onClick={() => session.setFace("front")}>转到正面</button>
        <button type="button" id="back" data-testid="case-back"
          className={snap.face === "back" ? "is-active" : ""}
          onClick={() => session.setFace("back")}>转到背面</button>
        <button type="button" id="zoom" data-testid="case-zoom" className="primary"
          onClick={() => {
            setZoomed(true);
            void session.open({ face: session.face as "front" | "back", edition: session.edition as "R1" | "R2" });
          }}>放大铭牌</button>
        <button type="button" id="zoom-out" data-testid="case-zoom-out"
          onClick={() => { session.close(); setZoomed(false); }}>返回整机</button>
        <button type="button" id="issue-2" data-testid="case-issue-2"
          aria-pressed={snap.edition === "R2"}
          className={snap.edition === "R2" ? "is-active warn" : ""}
          onClick={() => session.setEdition(snap.edition === "R2" ? "R1" : "R2")}>
          {snap.edition === "R2" ? "切回 R1 版铭牌" : "切到新版铭牌（R2）"}
        </button>
        <button type="button" data-testid="case-audit"
          className={snap.doc?.kind === "audit" ? "is-active" : ""}
          onClick={() => { setZoomed(true); session.openAudit("code-last"); }}>合成验收大图</button>
        <button type="button" data-testid="case-target-code-last"
          onClick={() => session.focusTarget("code-last")}>左端 · 编号末位</button>
        <button type="button" data-testid="case-target-service-mark"
          onClick={() => session.focusTarget("service-mark")}>右端 · 检修标记</button>
        <button type="button" data-testid="case-fit"
          onClick={() => session.fit()}>整图适配</button>
      </div>

      {zoomed && (
        <div className="plate-stage plate-case-stage" data-testid="case-stage">
          <PlateViewer session={session} canvasId="plate" testId="plate-canvas" />
          <div className={`plate-clear-chip ${currentClear ? "is-clear" : ""}`} data-testid="case-clear-chip">
            {currentClear
              ? <>✓ {currentClear.docKey} 已读清 · {(currentClear.waitMs ?? 0).toFixed(0)} ms · 已收 {(currentClear.bytesAtClear / 1024).toFixed(1)} KiB</>
              : "正在读取当前视角铭牌…"}
          </div>
        </div>
      )}

      <div className="plate-case-metrics" data-testid="case-metrics">
        <span>累计图像 <b>{(snap.totals.bytes / 1024).toFixed(1)} KiB</b></span>
        <span>网络请求 <b>{snap.totals.networkRequests}</b></span>
        <span>内存缓存 <b>{snap.cacheSize}</b> 张</span>
        <span>最近返回整机朝向：
          <b data-testid="case-return-angle">
            {snap.returns.length ? `${Math.round((snap.returns[snap.returns.length - 1].angle * 180) / Math.PI) % 360}°（${snap.returns[snap.returns.length - 1].face}）` : "—"}
          </b>
        </span>
      </div>
      <ul className="plate-case-log" data-testid="case-log">
        {imageRequests.slice(-12).reverse().map((r) => (
          <li key={r.id} className={`is-${r.status}`}>
            <code>{r.url.split("/").slice(-2).join("/")}</code>
            <span>{(r.bytes / 1024).toFixed(2)} KiB</span>
            <span>{r.status}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
