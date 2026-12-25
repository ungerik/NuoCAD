// RECTANGULAR PATTERN and CIRCULAR PATTERN, ported from ui-egui sketch_modify_ui.rs (rows, alignment, pattern_hint) and
// ui-kit fields.rs (count_row with Up/Down, #18585): selection inputs for the entities and the directions or the centre (a
// click on an input makes it the one viewport clicks fill), the quantities with step buttons, the spacings or the total
// angle, Flip and Center per direction, a live preview of the call, and OK. An edit (the pattern's glyph double-clicked, or
// Edit Pattern) opens with the pattern's settings and sends the same command with its id.

import { useEffect } from "react";
import { Button, Input as UiInput } from "../components/ui/index.js";
import { Icon } from "../icons/Icon";
import { designNow, useStore } from "../store";
import { Frame, useApply } from "./Dialogs";
import { patternCall, quantityLimit, stepCount, type PatternDialogState } from "./pattern";
import { MAX_PATTERN_INSTANCES } from "../../sketch/pattern";

export function Input({ text, active, filled, onActivate, onClear, title }: { text: string; active: boolean; filled: boolean; onActivate: () => void; onClear?: () => void; title: string }) {
  return (
    <div
      className={`chip ${filled ? "filled" : ""} ${active ? "active" : ""}`}
      role="button"
      tabIndex={0}
      aria-pressed={active}
      title={title}
      onClick={onActivate}
      onKeyDown={(e) => {
        if (e.key !== " ") return; // Enter applies the dialog (dialogKeyAction); Space makes this the active input
        e.preventDefault();
        onActivate();
      }}
    >
      <span>↖ {text}</span>
      {filled && onClear && (
        <button className="x" aria-label={`clear ${title}`} onClick={(e) => (e.stopPropagation(), onClear())}>
          ×
        </button>
      )}
    </div>
  );
}

/** A quantity: Up and Down step it while it has focus, as do its ▲▼ buttons, within `min`…`max`. */
export function Quantity({ label, value, min, max, onChange, autoFocus }: { label: string; value: string; min: number; max: number; onChange: (v: string) => void; autoFocus?: boolean }) {
  const step = (delta: 1 | -1) => {
    const next = stepCount(value, delta, min, max);
    if (next !== null) onChange(next);
  };
  return (
    <>
      <span className="lbl">{label}</span>
      <span style={{ display: "flex", gap: 2, alignItems: "center" }}>
        <UiInput unstyled
          numeric
          type="text"
          aria-label={label}
          value={value}
          autoFocus={autoFocus}
          style={{ width: 100 }}
          onChange={(e) => onChange(e.target.value)}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
            e.preventDefault();
            step(e.key === "ArrowUp" ? 1 : -1);
          }}
        />
        <span style={{ display: "flex", flexDirection: "column" }}>
          <Button variant="unstyled" size="unstyled" className="step" title={`one more (Up)`} tabIndex={-1} onClick={() => step(1)}>▲</Button>
          <Button variant="unstyled" size="unstyled" className="step" title={`one less (Down)`} tabIndex={-1} onClick={() => step(-1)}>▼</Button>
        </span>
      </span>
    </>
  );
}

export function Alignment({ label, flip, centered, onFlip, onCenter }: { label: string; flip: boolean; centered: boolean; onFlip: () => void; onCenter: () => void }) {
  const toggle = (on: boolean, icon: string, title: string, run: () => void) => (
    <Button variant="unstyled" size="unstyled" className={`btn icon-toggle ${on ? "on" : ""}`} aria-pressed={on} title={title} onClick={run}>
      <Icon id={icon} size={18} />
    </Button>
  );
  return (
    <>
      <span className="lbl">{label}</span>
      <span style={{ display: "flex", gap: 4 }}>
        {toggle(flip, "pattern_flip", "Flip direction", onFlip)}
        {toggle(centered, "pattern_center", "Center: copies on both sides of the original", onCenter)}
      </span>
    </>
  );
}

export function Section({ title }: { title: string }) {
  return <span className="lbl full" style={{ fontWeight: 600, marginTop: 2 }}>{title}</span>;
}

export function PatternDialog({ d }: { d: PatternDialogState }) {
  const s = useStore.getState();
  const call = patternCall(d);
  const design = useStore((x) => designNow(x.snapshot?.state));
  useEffect(() => {
    s.requestPreview(typeof call === "string" ? null : call);
    s.setDialogError(typeof call === "string" && d.entities.length ? call : null);
  }, [JSON.stringify(call), design]);
  const circular = d.command === "sketch.pattern.circular";
  const what = circular ? "circular pattern" : "rectangular pattern";
  const apply = async () => {
    if (typeof call === "string" || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const n = circular ? d.count : `${d.count} × ${d.count2}`;
    const r = await s.mutate(call, d.editing ? `edit the ${what}: ${n}` : `a ${what} of ${d.entities.length} ${d.entities.length === 1 ? "entity" : "entities"}, ${n}`);
    if (r.ok && r.result.evaluation.status !== "failed" && useStore.getState().dialogGen === gen) {
      s.openDialog(null);
      s.select(null);
    }
  };
  const ok = useApply(call, () => void apply());
  const patch = (p: Partial<PatternDialogState>) => s.patchDialog(p as never);
  const lineText = (id: string | null, none: string) => (id ?? none);
  return (
    <Frame title={`${d.editing ? "EDIT " : ""}${circular ? "CIRCULAR" : "RECTANGULAR"} PATTERN`} ok={ok}>
      <span className="lbl">Entities</span>
      <Input
        text={d.entities.length ? `${d.entities.length} selected` : "Select"}
        filled={d.entities.length > 0}
        active={d.input === 0}
        title="click sketch curves and points to copy (click again to remove)"
        onActivate={() => patch({ input: 0 })}
        onClear={() => patch({ entities: [], input: 0 })}
      />
      {circular ? (
        <>
          <span className="lbl">Center</span>
          <Input text={lineText(d.center, "Select")} filled={d.center !== null} active={d.input === 1} title="click the sketch point the copies turn about" onActivate={() => patch({ input: 1 })} onClear={() => patch({ center: null, input: 1 })} />
          <Quantity label="Quantity" value={d.count} min={2} max={MAX_PATTERN_INSTANCES} onChange={(v) => patch({ count: v })} autoFocus />
          <span className="lbl">Total angle</span>
          <UiInput unstyled numeric type="text" aria-label="Total angle" value={d.angle} onChange={(e) => patch({ angle: e.target.value })} onFocus={(e) => e.target.select()} />
          <Alignment label="Alignment" flip={d.flip} centered={d.centered} onFlip={() => patch({ flip: !d.flip })} onCenter={() => patch({ centered: !d.centered })} />
        </>
      ) : (
        <>
          <span className="lbl">Direction</span>
          <Input text={lineText(d.direction, "Sketch X")} filled={d.direction !== null} active={d.input === 1} title="click a sketch line the copies follow (none: the sketch's x axis)" onActivate={() => patch({ input: 1 })} onClear={() => patch({ direction: null, input: 1 })} />
          <span className="lbl">Direction 2</span>
          <Input text={lineText(d.direction2, "Square to it")} filled={d.direction2 !== null} active={d.input === 2} title="click a sketch line for the second direction (none: square to the first)" onActivate={() => patch({ input: 2 })} onClear={() => patch({ direction2: null, input: 2 })} />
          <Section title="Direction 1" />
          <Quantity label="Quantity" value={d.count} min={1} max={quantityLimit(d.count2)} onChange={(v) => patch({ count: v })} autoFocus />
          <span className="lbl">Spacing</span>
          <UiInput unstyled numeric type="text" aria-label="Spacing" value={d.spacing} onChange={(e) => patch({ spacing: e.target.value })} onFocus={(e) => e.target.select()} />
          <Alignment label="Alignment" flip={d.flip} centered={d.centered} onFlip={() => patch({ flip: !d.flip })} onCenter={() => patch({ centered: !d.centered })} />
          <Section title="Direction 2" />
          <Quantity label="Quantity 2" value={d.count2} min={1} max={quantityLimit(d.count)} onChange={(v) => patch({ count2: v })} />
          <span className="lbl">Spacing 2</span>
          <UiInput unstyled numeric type="text" aria-label="Spacing 2" value={d.spacing2} onChange={(e) => patch({ spacing2: e.target.value })} onFocus={(e) => e.target.select()} />
          <Alignment label="Alignment 2" flip={d.flip2} centered={d.centered2} onFlip={() => patch({ flip2: !d.flip2 })} onCenter={() => patch({ centered2: !d.centered2 })} />
        </>
      )}
      <span className="full" style={{ color: "var(--text_dim)", fontSize: 12, whiteSpace: "normal", maxWidth: 260 }}>
        Quantities count the original. Center spreads the copies to both sides; Flip turns the direction, and with Center picks the side of the extra copy when the total is even.
      </span>
    </Frame>
  );
}
