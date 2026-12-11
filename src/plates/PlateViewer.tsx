import { useEffect, useState, useSyncExternalStore } from "react";
import type { PlateSession, PlateSnapshot } from "./PlateSession";

/** Subscribe a React component to a PlateSession's coarse version ticks. */
export function usePlateSnapshot(session: PlateSession): PlateSnapshot {
  useSyncExternalStore(session.subscribe, session.getVersion, session.getVersion);
  return session.snapshot();
}

interface ViewerProps {
  session: PlateSession;
  canvasId?: string;
  testId?: string;
  ariaLabel?: string;
}

/**
 * The tiled plate surface. The session owns the canvas + render loop; this
 * component only attaches it and translates pointer / wheel / keyboard input
 * into pan and zoom actions. All gestures are real visitor input.
 */
export function PlateViewer({ session, canvasId, testId = "plate-canvas", ariaLabel = "铭牌特写画面：可拖动平移、滚轮缩放" }: ViewerProps) {
  const [canvasEl, setCanvasEl] = useState<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!canvasEl) return;
    session.attachCanvas(canvasEl);

    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    const onDown = (event: PointerEvent) => {
      dragging = true;
      lastX = event.clientX;
      lastY = event.clientY;
      canvasEl.setPointerCapture?.(event.pointerId);
      canvasEl.style.cursor = "grabbing";
    };
    const onMove = (event: PointerEvent) => {
      if (!dragging) return;
      const dx = event.clientX - lastX;
      const dy = event.clientY - lastY;
      lastX = event.clientX;
      lastY = event.clientY;
      session.panBy(dx, dy);
    };
    const onUp = (event: PointerEvent) => {
      dragging = false;
      try { canvasEl.releasePointerCapture?.(event.pointerId); } catch { /* ignore */ }
      canvasEl.style.cursor = "grab";
    };
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = canvasEl.getBoundingClientRect();
      const factor = Math.exp(-event.deltaY * 0.0012);
      session.zoomAt(event.clientX - rect.left, event.clientY - rect.top, factor);
    };
    const onKey = (event: KeyboardEvent) => {
      const step = 48;
      if (event.key === "ArrowLeft") { event.preventDefault(); session.panBy(step, 0); }
      else if (event.key === "ArrowRight") { event.preventDefault(); session.panBy(-step, 0); }
      else if (event.key === "ArrowUp") { event.preventDefault(); session.panBy(0, step); }
      else if (event.key === "ArrowDown") { event.preventDefault(); session.panBy(0, -step); }
      else if (event.key === "+" || event.key === "=") session.zoomButton(1.3);
      else if (event.key === "-") session.zoomButton(1 / 1.3);
    };

    canvasEl.addEventListener("pointerdown", onDown);
    canvasEl.addEventListener("pointermove", onMove);
    canvasEl.addEventListener("pointerup", onUp);
    canvasEl.addEventListener("pointercancel", onUp);
    canvasEl.addEventListener("wheel", onWheel, { passive: false });
    canvasEl.addEventListener("keydown", onKey);
    return () => {
      canvasEl.removeEventListener("pointerdown", onDown);
      canvasEl.removeEventListener("pointermove", onMove);
      canvasEl.removeEventListener("pointerup", onUp);
      canvasEl.removeEventListener("pointercancel", onUp);
      canvasEl.removeEventListener("wheel", onWheel);
      canvasEl.removeEventListener("keydown", onKey);
      session.detachCanvas();
    };
  }, [canvasEl, session]);

  return (
    <canvas
      ref={setCanvasEl}
      id={canvasId}
      data-testid={testId}
      className="plate-canvas"
      role="img"
      aria-label={ariaLabel}
      tabIndex={0}
    />
  );
}
