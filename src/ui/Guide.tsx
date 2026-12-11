import { useEffect, useState } from "react";
import type { Exhibit, ViewSnapshot } from "../core/controller";

interface Props {
  exhibit: Exhibit | undefined;
  view: ViewSnapshot;
  busy: boolean;
  onStep(step: 0 | 1 | 2): void;
  onSelectPump(id: "A" | "B"): void;
  onNudge(delta: number): void;
  onFace(face: "front" | "back"): void;
  onOpenPlate(): void;
  showPlateEntry?: boolean;
}

const STEPS = [
  { step: 0 as const, key: "closed", short: "整机" },
  { step: 1 as const, key: "open", short: "拆开护罩" },
  { step: 2 as const, key: "study", short: "查看叶轮" },
];

export function Guide({ exhibit, view, busy, onStep, onSelectPump, onNudge, onFace, onOpenPlate, showPlateEntry = true }: Props) {
  const [modelEcho, setModelEcho] = useState<string>();


  useEffect(() => {
    if (view.displayed.model) {
      const same = exhibit && exhibit.id === view.displayed.model;
      setModelEcho(same ? `${exhibit!.id} 型：${exhibit!.description.handle} · ${exhibit!.description.bolts} · ${exhibit!.description.plate}` : undefined);
    }
  }, [exhibit, view.displayed.model, view.displayed.step, view.displayed.partNames]);

  if (!exhibit) return <div className="guide placeholder" />;
  const step = view.displayed.step;
  const plateFace: "front" | "back" = Math.cos(view.angle) >= 0 ? "front" : "back";

  return (
    <section className="guide">
      <nav className="pumps" aria-label="选择水泵">
        {(["A", "B"] as const).map((id) => {
          const target = id;
          const active = view.displayed.model === id;
          return (
            <button
              key={id}
              type="button"
              className={`pump-pick ${active ? "is-active" : ""}`}
              aria-pressed={active}
              data-testid={`pump-${id}`}
              onClick={() => onSelectPump(target)}
            >
              <span className="pump-letter">{id}</span>
              <span className="pump-meta">
                <b>{id} 型水泵</b>
                <small>{modelEcho && active ? modelEcho : `${id} 型 · 先读说明`}</small>
              </span>
            </button>
          );
        })}
      </nav>

      <nav className="steps" aria-label="检修步骤">
        {STEPS.map(({ step: s, short }) => (
          <button
            key={s}
            type="button"
            className={`step-btn ${step === s ? "is-active" : ""}`}
            aria-pressed={step === s}
            data-testid={`step-${s}`}
            disabled={busy && step !== s}
            onClick={() => onStep(s)}
          >
            <span className="step-index">{s + 1}</span>
            {short}
          </button>
        ))}
      </nav>

      <div className="turn-row">
        <button type="button" className="rotate" data-testid="nudge-left" aria-label="向左转"
          onClick={() => onNudge(-Math.PI / 6)}>⟲</button>
        <div className="hint" data-testid="hint">
          <b>{step < 3 ? exhibit.steps[step].hint : ""}</b>
          <small>拖动模型旋转 · 方向键或两侧按钮微调</small>
        </div>
        <button type="button" className="rotate" data-testid="nudge-right" aria-label="向右转"
          onClick={() => onNudge(Math.PI / 6)}>⟳</button>
      </div>

      <div className="face-row" role="group" aria-label="铭牌视角">
        <button type="button" className={`face-btn ${plateFace === "front" ? "is-active" : ""}`}
          data-testid="face-front" aria-pressed={plateFace === "front"}
          onClick={() => onFace("front")}>转到正面</button>
        <button type="button" className={`face-btn ${plateFace === "back" ? "is-active" : ""}`}
          data-testid="face-back" aria-pressed={plateFace === "back"}
          onClick={() => onFace("back")}>转到背面</button>
        {showPlateEntry && (
          <button type="button" className="plate-entry-btn" data-testid="plate-open"
            onClick={onOpenPlate}>
            🔍 铭牌特写 · 当前{plateFace === "front" ? "正面" : "背面"}
          </button>
        )}
      </div>
    </section>
  );
}
