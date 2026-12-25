// The Rib and Web dialogs, ported from solidcraft crates/ui-egui/src/tool_definitions.rs (Kind::Rib) at
// 0b976da3bc2406ccde5b057f049805e1a13a8ab6: the same fields in the same order for both, by `command`.

import { useStore } from "../store";
import { Chip, Frame, useSolidApply } from "./Dialogs";
import { CheckRow, SelectRow, TextRow } from "./HelixDialogs";
import { ribCall, type RibDialogState } from "./ribCalls";

export function RibDialog({ d }: { d: RibDialogState }) {
  const s = useStore.getState();
  const patch = (p: Partial<RibDialogState>) => s.patchDialog(p);
  const name = d.command === "solid.web" ? "web" : "rib";
  const ok = useSolidApply(d, ribCall(d), `${name} ${d.thickness}`);
  return (
    <Frame title={`${d.editing ? "EDIT " : ""}${name.toUpperCase()}`} ok={ok}>
      <span className="lbl">Curves</span>
      <Chip
        text={d.path.length ? `${d.path.length} selected` : "Select"}
        filled={d.path.length > 0}
        active
        title={name === "web" ? "click the curves of one sketch the walls stand along (click again to remove)" : "click the open curve, or the chain of curves, of one sketch that the rib's edge follows (click again to remove)"}
        onClear={() => patch({ path: [] })}
      />
      <SelectRow label="Direction" value={d.normal ? "normal" : "in_plane"} options={[["in_plane", "In plane"], ["normal", "Normal"]]} set={(v) => patch({ normal: v === "normal" })} />
      <TextRow label="Thickness" value={d.thickness} set={(thickness) => patch({ thickness })} focus />
      <TextRow label="Depth" value={d.depth} placeholder="to the next face" set={(depth) => patch({ depth })} />
      <SelectRow label="Operation" value={d.newBody ? "new" : "join"} options={[["join", "Join"], ["new", "New Body"]]} set={(v) => patch({ newBody: v === "new" })} />
      <TextRow label="Draft angle" value={d.draft} placeholder="none" set={(draft) => patch({ draft })} />
      <TextRow label="Pull direction" value={d.pull} placeholder="Auto, X, Y, Z, [x, y, z]" disabled={!d.draft.trim()} set={(pull) => patch({ pull })} />
      <CheckRow label="Flip" checked={d.flip} set={(flip) => patch({ flip })} />
      <CheckRow label="Symmetric" checked={d.symmetric} set={(symmetric) => patch({ symmetric })} />
      {!d.normal && <CheckRow label="Extend ends" checked={d.extend} set={(extend) => patch({ extend })} />}
    </Frame>
  );
}
