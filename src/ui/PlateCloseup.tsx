import { useEffect } from "react";
import type { PlateSession, PlateFace } from "../plates/PlateSession";
import { PlateViewer, usePlateSnapshot } from "../plates/PlateViewer";

interface CloseupProps {
  session: PlateSession;
  initial: { face: PlateFace; edition?: "R1" | "R2"; docId?: string; target?: string };
  onClose: () => void;
}

const FACE_LABEL: Record<string, string> = { front: "正面", back: "背面", audit: "合成大图" };

/**
 * Full-screen nameplate close-up for the main kiosk. The session is shared
 * with the ?case=4 workbench and with window.__pumpTest.plate.
 */
export function PlateCloseup({ session, initial, onClose }: CloseupProps) {
  const snap = usePlateSnapshot(session);
  const doc = snap.doc;
  const latestNav = snap.navigations[snap.navigations.length - 1];
  const currentClear = snap.lastClear && latestNav && snap.lastClear.navId === latestNav.id
    ? snap.lastClear
    : null;
  const activeTarget = doc?.targets.find((t) => t.id === snap.activeTargetId);
  const isAudit = doc?.kind === "audit";
  const face = snap.face as PlateFace;

  useEffect(() => {
    void session.open(initial);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        session.close();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // The initial navigation is deliberately run once per mounted close-up.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleClose = () => {
    session.close();
    onClose();
  };

  return (
    <div className="plate-overlay" role="dialog" aria-modal="true" aria-label="铭牌特写">
      <div className="plate-dialog">
        <header className="plate-head">
          <div className="plate-head-title">
            <p className="eyebrow">检修讲解台 · 铭牌特写</p>
            <h2 data-testid="plate-title">{doc?.title ?? "正在打开铭牌"}</h2>
          </div>
          <div className="plate-identity" data-testid="plate-identity" aria-live="polite">
            <span className="pi-item"><em>当前部件</em><b>{doc?.component ?? "叶轮护罩铭牌"}</b></span>
            <span className="pi-item"><em>视角面</em><b data-testid="plate-face-label">{FACE_LABEL[snap.face] ?? snap.face}</b></span>
            <span className="pi-item"><em>图版</em><b data-testid="plate-edition-label">{snap.edition}</b></span>
            <span className="pi-item pi-code"><em>编号</em><b data-testid="plate-code">{doc?.code ?? "—"}</b></span>
          </div>
          <button type="button" className="plate-close-btn" data-testid="plate-close" onClick={handleClose}>
            返回整机 <span aria-hidden>✕</span>
          </button>
        </header>

        <div className="plate-toolbar">
          <div className="plate-group" role="group" aria-label="随视角切换正面或背面">
            <button type="button" data-testid="plate-face-front"
              className={face === "front" && !isAudit ? "is-active" : ""}
              aria-pressed={face === "front" && !isAudit}
              onClick={() => session.setFace("front")}>转到正面</button>
            <button type="button" data-testid="plate-face-back"
              className={face === "back" && !isAudit ? "is-active" : ""}
              aria-pressed={face === "back" && !isAudit}
              onClick={() => session.setFace("back")}>转到背面</button>
          </div>
          <div className="plate-group" role="group" aria-label="图版切换">
            <button type="button" data-testid="plate-edition-R1"
              className={snap.edition === "R1" && !isAudit ? "is-active" : ""}
              aria-pressed={snap.edition === "R1" && !isAudit}
              onClick={() => session.setEdition("R1")}>R1 原版</button>
            <button type="button" data-testid="plate-edition-R2"
              className={snap.edition === "R2" && !isAudit ? "is-active" : ""}
              aria-pressed={snap.edition === "R2" && !isAudit}
              onClick={() => session.setEdition("R2")}>R2 换版</button>
            <button type="button" data-testid="plate-doc-audit"
              className={isAudit ? "is-active" : ""}
              aria-pressed={isAudit}
              onClick={() => session.openAudit("code-last")}>合成验收大图</button>
          </div>
          <div className="plate-group" role="group" aria-label="沿铭牌定位">
            {isAudit ? (
              <>
                <button type="button" data-testid="plate-target-code-last"
                  className={snap.activeTargetId === "code-last" ? "is-active" : ""}
                  onClick={() => session.focusTarget("code-last")}>左端 · 编号末位</button>
                <button type="button" data-testid="plate-target-service-mark"
                  className={snap.activeTargetId === "service-mark" ? "is-active" : ""}
                  onClick={() => session.focusTarget("service-mark")}>右端 · 检修标记</button>
                <button type="button" data-testid="plate-fit" onClick={() => session.fit()}>整图适配</button>
              </>
            ) : (
              <>
                <button type="button" data-testid="plate-target-code-last"
                  className={snap.activeTargetId === "code-last" ? "is-active" : ""}
                  onClick={() => session.focusTarget("code-last")}>核对末位字符</button>
                <button type="button" data-testid="plate-fit" onClick={() => session.fit()}>整牌看清</button>
              </>
            )}
            <button type="button" data-testid="plate-zoom-in" aria-label="放大" onClick={() => session.zoomButton(1.35)}>＋</button>
            <button type="button" data-testid="plate-zoom-out" aria-label="缩小" onClick={() => session.zoomButton(1 / 1.35)}>－</button>
          </div>
        </div>

        <div className="plate-stage" data-testid="plate-stage">
          <PlateViewer session={session} />
          {snap.phase === "loading" && (
            <div className="plate-loading" data-testid="plate-loading">
              <span className="spinner" />正在读取当前视角图版的精细图…
            </div>
          )}
          <div className={`plate-clear-chip ${currentClear ? "is-clear" : ""}`} data-testid="plate-clear-chip" aria-live="polite">
            {currentClear
              ? <>✓ 已读清 <b>{currentClear.docKey}</b> · 变清 {(currentClear.waitMs ?? 0).toFixed(0)} ms · 读清时已收 {(currentClear.bytesAtClear / 1024).toFixed(1)} KiB</>
              : "等待当前图版精细图变清…"}
          </div>
          {activeTarget && (
            <div className="plate-target-tag" data-testid="plate-target-tag">
              定位：{activeTarget.label}（应读 {activeTarget.expect}）
            </div>
          )}
        </div>

        <footer className="plate-foot">
          <div className="plate-fetch-log" data-testid="plate-fetch-log" aria-label="本次取得的图像">
            {snap.requests.filter((r) => r.kind !== "catalog").slice(-10).reverse().map((r) => (
              <span key={r.id} className={`plate-fetch-item is-${r.status}`} title={r.url}>
                {r.kind === "preview" ? "整图预览" : "高清瓦片"}
                {" "}{(r.bytes / 1024).toFixed(1)} KiB
                {r.status === "ok" ? ` · ${Math.max(0, (r.finishedAt ?? 0) - r.startedAt).toFixed(0)} ms` : r.status === "error" ? " · 失败" : " · 读取中"}
              </span>
            ))}
            {snap.requests.filter((r) => r.kind !== "catalog").length === 0 && (
              <span className="plate-fetch-empty">尚未取得铭牌图像（未打开特写时不会请求高精图）</span>
            )}
          </div>
          <div className="plate-totals" data-testid="plate-totals">
            累计图像 <b>{(snap.totals.bytes / 1024).toFixed(1)} KiB</b> · 实际网络请求 {snap.totals.networkRequests} · 内存缓存 {snap.cacheSize} 张
          </div>
        </footer>
      </div>
    </div>
  );
}
