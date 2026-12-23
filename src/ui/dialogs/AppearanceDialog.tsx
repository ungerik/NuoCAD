// The Appearance dialog (ui-egui dialogs_appearance.rs at b01cd9515700, the plain looks): Apply to (Bodies or Faces),
// the objects picked, a library look, its colour and opacity, Remove Override. The look shows on the picked objects as a
// preview while the dialog is open; OK lands one appearance.assign. Its logic is src/ui/appearanceDialog.ts.

import { useEffect } from "react";
import { Button, Input } from "../components/ui/index.js";
import { designNow, useStore } from "../store";
import { appearanceCall, appearanceIntent, chooseLook, libraryByCategory, parseOpacity, removeOverrideCall, removeOverrideIntent, unchanged, type AppearanceState } from "../appearanceDialog";
import { Chip, Frame, useApply } from "./Dialogs";

const CUSTOM = "";

export function AppearanceDialog({ d }: { d: AppearanceState }) {
  const s = useStore.getState();
  const call = appearanceCall(d);
  const design = useStore((x) => designNow(x.snapshot?.state));
  const picked = d.faces ? d.picks.length > 0 : d.bodies.length > 0;
  useEffect(() => {
    s.requestPreview(typeof call === "string" ? null : call);
    s.setDialogError(typeof call === "string" && picked ? call : null);
  }, [JSON.stringify(call), design]);
  const run = async (c: typeof call, intent: string) => {
    if (typeof c === "string" || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const r = await s.mutate(c, intent);
    if (r.ok && useStore.getState().dialogGen === gen) s.openDialog(null);
  };
  // OK on what the dialog opened on closes it: accepting a look shown is no assignment.
  const ok = useApply(call, () => (unchanged(d) ? s.openDialog(null) : void run(call, appearanceIntent(d))));
  const clear = removeOverrideCall(d);
  const opacity = parseOpacity(d.opacity);
  return (
    <Frame title="APPEARANCE" ok={ok}>
      <span className="lbl">Apply to</span>
      <select value={d.faces ? "faces" : "bodies"} onChange={(e) => s.patchDialog({ faces: e.target.value === "faces" })}>
        <option value="bodies">Bodies</option>
        <option value="faces">Faces</option>
      </select>
      <span className="lbl">{d.faces ? "Faces" : "Bodies"}</span>
      {d.faces ? (
        <Chip text={d.picks.length ? (d.picks.length === 1 ? d.picks[0]!.label : `${d.picks.length} faces`) : "Select"} filled={d.picks.length > 0} active title="click faces in the viewport (click again to remove)" onClear={() => s.patchDialog({ picks: [] })} />
      ) : (
        <Chip text={d.bodies.length ? d.bodies.join(", ") : "Select"} filled={d.bodies.length > 0} active title="click bodies in the viewport or the browser (click again to remove)" onClear={() => s.patchDialog({ bodies: [] })} />
      )}
      <span className="lbl">Appearance</span>
      <select value={d.look ?? CUSTOM} onChange={(e) => s.patchDialog(e.target.value === CUSTOM ? { look: null } : chooseLook(d, e.target.value))}>
        <option value={CUSTOM}>Custom</option>
        {libraryByCategory().map(([cat, looks]) => (
          <optgroup key={cat} label={cat}>
            {looks.map((l) => (
              <option key={l.name} value={l.name}>
                {l.name}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <span className="lbl">Color</span>
      <input type="color" aria-label="Color" value={/^#[0-9a-f]{6}$/i.test(d.color) ? d.color.toLowerCase() : "#000000"} onChange={(e) => s.patchDialog({ color: e.target.value, look: null })} style={{ justifySelf: "start" }} />
      <span className="lbl">Opacity</span>
      <Input unstyled numeric aria-label="Opacity" value={d.opacity} aria-invalid={opacity === null} onChange={(e) => s.patchDialog({ opacity: e.target.value, look: null })} title="1 is opaque; under 1 the faces are see-through" />
      <span className="lbl" />
      <Button variant="unstyled" size="unstyled" className="btn" disabled={typeof clear === "string"} title="give the objects picked back the look under theirs: their body's, their component's, or the default" onClick={() => void run(clear, removeOverrideIntent(d))} style={{ justifySelf: "start" }}>
        Remove Override
      </Button>
    </Frame>
  );
}
