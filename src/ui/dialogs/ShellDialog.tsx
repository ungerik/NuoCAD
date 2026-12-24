// Shell dialog, ported from solidcraft crates/ui-egui/src/dialogs.rs (Kind::Shell) at b01cd951: Faces/Body, Thickness,
// Direction and Tangent Chain, with live preview.

import { Input } from "../components/ui/index.js";
import { useStore } from "../store";
import { Chip, Frame, useSolidApply } from "./Dialogs";
import { SHELL_DIRECTIONS, shellCall, type ShellDialogState } from "./shellCalls";

export function ShellDialog({ d }: { d: ShellDialogState }) {
  const s = useStore.getState();
  const ok = useSolidApply(d, shellCall(d), `shell ${d.thickness}`);
  return (
    <Frame title={d.editing ? "EDIT SHELL" : "SHELL"} ok={ok}>
      <span className="lbl">Faces/Body</span>
      <Chip
        text={d.faces.length ? `${d.faces.length} selected` : (d.body ?? "Select")}
        filled={d.faces.length > 0 || d.body !== null}
        active
        title="click the faces to open in the viewport (click again to remove), or a body in the browser to hollow it with no opening"
        onClear={() => s.patchDialog({ faces: [], body: null })}
      />
      <span className="lbl">Thickness</span>
      <Input unstyled numeric type="text" aria-label="Thickness" autoFocus value={d.thickness} onChange={(e) => s.patchDialog({ thickness: e.target.value })} onFocus={(e) => e.target.select()} />
      <span className="lbl">Direction</span>
      <select aria-label="Direction" title="where the walls grow from the body's faces" value={d.direction} onChange={(e) => s.patchDialog({ direction: e.target.value as ShellDialogState["direction"] })}>
        {Object.entries(SHELL_DIRECTIONS).map(([direction, label]) => (
          <option key={direction} value={direction}>
            {label}
          </option>
        ))}
      </select>
      <span className="lbl">Tangent Chain</span>
      <input type="checkbox" aria-label="Tangent Chain" title="also open the faces that run smoothly on from a picked one" checked={d.tangentChain} onChange={(e) => s.patchDialog({ tangentChain: e.target.checked })} style={{ justifySelf: "start" }} />
    </Frame>
  );
}
