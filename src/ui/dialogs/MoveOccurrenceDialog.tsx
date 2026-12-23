// The Move Occurrence dialog (occurrenceMove.ts has its fields and call): a live preview of the move, and OK.

import { useEffect } from "react";
import { Input } from "../components/ui/index.js";
import { designNow, useStore } from "../store";
import { Frame, useApply } from "./Dialogs";
import { moveOccurrenceCall, type MoveOccurrenceState } from "./occurrenceMove";

export function MoveOccurrenceDialog({ d }: { d: MoveOccurrenceState }) {
  const s = useStore.getState();
  const call = moveOccurrenceCall(d);
  const design = useStore((x) => designNow(x.snapshot?.state));
  useEffect(() => {
    s.requestPreview(typeof call === "string" ? null : call);
    s.setDialogError(null);
  }, [d.occurrence, d.space, d.x, d.y, d.z, d.axis, d.angle, d.grounded, d.path?.join("/"), design]);
  const apply = async () => {
    if (typeof call === "string" || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const r = await s.mutate(call, `move ${d.name}`);
    if (r.ok && useStore.getState().dialogGen === gen) s.openDialog(null);
  };
  const ok = useApply(call, () => void apply());
  const patch = (p: Partial<MoveOccurrenceState>) => s.patchDialog(p as never);
  const field = (label: string, key: "x" | "y" | "z" | "angle", title: string, autoFocus = false) => (
    <>
      <span className="lbl">{label}</span>
      <Input unstyled numeric type="text" autoFocus={autoFocus} value={d[key]} title={title} onChange={(e) => patch({ [key]: e.target.value })} onFocus={(e) => e.target.select()} />
    </>
  );
  return (
    <Frame title={`MOVE ${d.name}`} ok={ok}>
      <span className="lbl">Space</span>
      <select value={d.space} title="the axes the move is read in: the parent component's, or the world's" onChange={(e) => patch({ space: e.target.value as "local" | "world" })}>
        <option value="local">Parent</option>
        <option value="world">World</option>
      </select>
      {field("X Distance", "x", "mm along x", true)}
      {field("Y Distance", "y", "mm along y")}
      {field("Z Distance", "z", "mm along z")}
      <span className="lbl">Axis</span>
      <select value={d.axis} title="the axis the turn is about: through the placement's origin (Parent) or the world's origin (World)" onChange={(e) => patch({ axis: e.target.value as "X" | "Y" | "Z" })}>
        <option value="X">X</option>
        <option value="Y">Y</option>
        <option value="Z">Z</option>
      </select>
      {field("Angle", "angle", "degrees about the axis")}
      {d.grounded && <span className="lbl" style={{ gridColumn: "1 / -1", color: "var(--text_dim)" }}>Grounded: it moves and stays grounded</span>}
    </Frame>
  );
}
