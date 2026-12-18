// MOVE/COPY SKETCH ENTITIES, ported from ui-egui sketch_modify_ui.rs (rows and commands of Mod::Move) and the
// selection inputs of dialogs.rs at solidcraft b01cd951: Entities, Center, From and To (a click on an input makes it
// the one viewport clicks fill), X Distance, Y Distance, Angle and Create Copy, a live preview of the call, and OK. The
// rules are in sketchMove.ts.

import { useEffect } from "react";
import { activeSketch } from "../sketch/tools";
import { useStore } from "../store";
import { Frame, useApply } from "./Dialogs";
import { Input } from "./PatternDialog";
import { moveCall, type SketchMoveDialogState } from "./sketchMove";

export function SketchMoveDialog({ d }: { d: SketchMoveDialogState }) {
  const s = useStore.getState();
  // The committed sketch: the preview draws the entities where the move takes them.
  useStore((x) => x.snapshot);
  const sk = activeSketch();
  const call = sk ? moveCall(d, sk) : "Move: no sketch is being edited";
  const revision = useStore((x) => x.snapshot?.state.revision);
  useEffect(() => {
    s.requestPreview(typeof call === "string" ? null : call);
    s.setDialogError(typeof call === "string" && d.entities.length ? call : null);
  }, [JSON.stringify(call), revision]);
  const apply = async () => {
    if (typeof call === "string" || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const n = d.entities.length;
    const r = await s.mutate(call, `${d.copy ? "copy" : "move"} ${n} ${n === 1 ? "entity" : "entities"}`);
    if (r.ok && r.result.evaluation.status !== "failed" && useStore.getState().dialogGen === gen) {
      s.openDialog(null);
      s.select(null);
    }
  };
  const ok = useApply(call, () => void apply());
  const patch = (p: Partial<SketchMoveDialogState>) => s.patchDialog(p as never);
  const point = (id: string | null) => id ?? "Select";
  const center = d.center && "point" in d.center ? d.center.point : d.center ? "Anchor" : "Middle";
  const field = (label: string, key: "x" | "y" | "angle", title: string) => (
    <>
      <span className="lbl">{label}</span>
      <input type="text" aria-label={label} title={title} value={d[key]} onChange={(e) => patch({ [key]: e.target.value })} onFocus={(e) => e.target.select()} />
    </>
  );
  return (
    <Frame title="MOVE/COPY" ok={ok}>
      <span className="lbl">Entities</span>
      <Input
        text={d.entities.length ? `${d.entities.length} selected` : "Select"}
        filled={d.entities.length > 0}
        active={d.input === 0}
        title="click sketch curves and points to move (click again to remove)"
        onActivate={() => patch({ input: 0 })}
        onClear={() => patch({ entities: [], input: 0 })}
      />
      <span className="lbl">Center</span>
      <Input text={center} filled={d.center !== null} active={d.input === 1} title="click the sketch point the entities turn about (none: the middle of the entities)" onActivate={() => patch({ input: 1 })} onClear={() => patch({ center: null, input: 1 })} />
      <span className="lbl">From</span>
      <Input text={point(d.from)} filled={d.from !== null} active={d.input === 2} title="click the sketch point to move from; with To picked, X and Y Distance take the move between them" onActivate={() => patch({ input: 2 })} onClear={() => patch({ from: null, input: 2 })} />
      <span className="lbl">To</span>
      <Input text={point(d.to)} filled={d.to !== null} active={d.input === 3} title="click the sketch point to move to" onActivate={() => patch({ input: 3 })} onClear={() => patch({ to: null, input: 3 })} />
      {field("X Distance", "x", "how far along the sketch's x the entities move")}
      {field("Y Distance", "y", "how far along the sketch's y the entities move")}
      {field("Angle", "angle", "degrees the entities turn about the Center, counter-clockwise, before they move")}
      <span className="lbl">Create Copy</span>
      <input type="checkbox" aria-label="Create Copy" checked={d.copy} onChange={(e) => patch({ copy: e.target.checked })} style={{ justifySelf: "start" }} title="add moved copies and leave the entities where they are" />
    </Frame>
  );
}
