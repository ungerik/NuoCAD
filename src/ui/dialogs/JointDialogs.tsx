// The Joint, Rigid Group, Drive Joint and Capture Position dialogs (joint.ts has their fields and calls).

import { useEffect } from "react";
import type { JointKind } from "../../ops/joints/solve";
import type { OpCall } from "../../runtime/protocol";
import { occurrenceAt, placeLabel } from "../../view/places";
import { Input } from "../components/ui/index.js";
import { KIND_NAMES, KIND_TIPS, valueFields } from "../joints";
import { designNow, useStore } from "../store";
import { Chip, Frame, useApply } from "./Dialogs";
import { captureCall, driveCall, freeJointName, JOINT_TYPES, jointCall, moverOf, rigidGroupCall, withMoves, withType, type CapturePositionState, type DriveJointState, type JointDialogState, type JointSidePick, type RigidGroupState } from "./joint";

/** A live preview of `call`, and OK that lands it and closes the dialog. `say`: a call's missing part shown as an error. */
function useCall(call: OpCall | string, intent: string, say = false) {
  const s = useStore.getState(), design = useStore((x) => designNow(x.snapshot?.state));
  useEffect(() => {
    s.requestPreview(typeof call === "string" ? null : call);
    s.setDialogError(typeof call === "string" && say ? call : null);
  }, [JSON.stringify(call), design, say]);
  return useApply(call, () => void (async () => {
    if (typeof call === "string" || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen, r = await s.mutate(call, intent);
    if (r.ok && useStore.getState().dialogGen === gen) s.openDialog(null);
  })());
}
const wide = { gridColumn: "1 / -1" } as const;

export function JointDialog({ d }: { d: JointDialogState }) {
  const s = useStore.getState(), snap = useStore((x) => x.snapshot)!, call = jointCall(d, snap), ok = useCall(call, d.editing === undefined ? `a ${KIND_NAMES[d.type].toLowerCase()} joint` : `edit ${d.name}`, d.a !== null && d.b !== null && !d.active);
  const patch = (p: Partial<JointDialogState>) => s.patchDialog(p as never), mover = moverOf(d, snap);
  const side = (key: "a" | "b", label: string) => {
    const pick: JointSidePick | null = d[key];
    return (
      <>
        <span className="lbl">{label}</span>
        <Chip text={pick?.label ?? "Select"} filled={pick !== null} active={d.active === key} title="click a face, an edge, or a construction plane, axis or point in the view: the joint stands there and follows it" onActivate={() => patch({ active: d.active === key && d.a && d.b ? null : key })} onClear={() => patch({ [key]: null, active: key })} />
      </>
    );
  };
  const partName = (key: "a" | "b") => (d[key]?.path.length ? placeLabel(d[key]!.path, snap) : "the design");
  const flat = d.moves === "none" || mover === null;
  return (
    <Frame title={d.editing === undefined ? "JOINT" : "EDIT JOINT"} ok={ok}>
      {side("a", "Component 1")}
      {side("b", "Component 2")}
      <span className="lbl">Type</span>
      <select value={d.type} title={KIND_TIPS[d.type]} onChange={(e) => patch(withType(d, e.target.value as JointKind))}>
        {JOINT_TYPES.map((k) => <option key={k} value={k} title={KIND_TIPS[k]}>{KIND_NAMES[k]}</option>)}
      </select>
      {d.a && d.b && (
        <>
          <span className="lbl">Moves</span>
          <select value={d.moves ?? mover ?? "none"} title="the part that goes to the other; a grounded part stays" onChange={(e) => patch(withMoves(d, e.target.value as "a" | "b" | "none"))}>
            <option value="a">{partName("a")}</option>
            <option value="b">{partName("b")}</option>
            <option value="none">Neither: join them where they are</option>
          </select>
          <span className="lbl">Flip</span>
          <input type="checkbox" aria-label="Flip" disabled={flat} checked={d.flip && !flat} title={flat ? "only a part that is moved can be turned over" : "the other way round"} onChange={(e) => patch({ flip: e.target.checked })} style={{ justifySelf: "start" }} />
        </>
      )}
      {valueFields(d.type).map((f, k) => {
        const limit = d.limits[k] ?? ["", ""], set = (i: 0 | 1, t: string) => patch({ limits: valueFields(d.type).map((_, n) => { const l = d.limits[n] ?? ["", ""]; return n !== k ? l : i ? [l[0], t] : [t, l[1]]; }) });
        return (
          <div key={f.label} style={{ display: "contents" }}>
            <span className="lbl">{f.label}</span>
            <Input unstyled numeric type="text" aria-label={f.label} value={d.values[k] ?? "0"} title={f.unit === "deg" ? "degrees; 0 is where the two sides meet" : "mm; 0 is where the two sides meet"} onChange={(e) => patch({ values: valueFields(d.type).map((_, n) => (n === k ? e.target.value : (d.values[n] ?? "0"))) })} onFocus={(e) => e.target.select()} />
            <span className="lbl">Limits</span>
            <span className="joint-limits">
              <Input unstyled numeric type="text" aria-label={`${f.label} from`} placeholder="from" value={limit[0]} title="how far back it goes; empty: no end" onChange={(e) => set(0, e.target.value)} />
              <Input unstyled numeric type="text" aria-label={`${f.label} to`} placeholder="to" value={limit[1]} title="how far it goes; empty: no end" onChange={(e) => set(1, e.target.value)} />
            </span>
          </div>
        );
      })}
      <span className="lbl">Name</span>
      <Input unstyled type="text" aria-label="Name" value={d.name} placeholder={freeJointName(d.type, snap)} onChange={(e) => patch({ name: e.target.value })} />
      <span className="hint" style={wide}>{d.a && d.b && !d.active ? `${KIND_NAMES[d.type]}: ${KIND_TIPS[d.type]}` : call as string}</span>
    </Frame>
  );
}

export function RigidGroupDialog({ d }: { d: RigidGroupState }) {
  const s = useStore.getState(), snap = useStore((x) => x.snapshot)!, call = rigidGroupCall(d), ok = useCall(call, "hold parts together");
  return (
    <Frame title="RIGID GROUP" ok={ok}>
      <span className="lbl">Components</span>
      <Chip text={d.parts.length ? d.parts.map((p) => occurrenceAt(p, snap)?.name ?? placeLabel(p, snap)).join(", ") : "Select"} filled={d.parts.length > 0} active title="click the parts in the view or the browser: they keep their places to each other and move as one; click one again to leave it out" onClear={() => s.patchDialog({ parts: [] } as never)} />
      <span className="hint" style={wide}>{typeof call === "string" ? call : "They move as one until they are released"}</span>
    </Frame>
  );
}

export function DriveJointDialog({ d }: { d: DriveJointState }) {
  const s = useStore.getState(), call = driveCall(d), ok = useCall(call, `drive ${d.name}`, d.values.some((v, k) => v !== d.had[k]));
  const set = (k: number, v: string) => s.patchDialog({ values: d.values.map((x, n) => (n === k ? v : x)) } as never);
  return (
    <Frame title={`DRIVE ${d.name}`} ok={ok}>
      {valueFields(d.type).map((f, k) => {
        const [from, to] = d.limits[k] ?? [null, null], lo = from ?? (f.unit === "deg" ? (to === null ? -180 : to - 360) : null), hi = to ?? (f.unit === "deg" ? (from === null ? 180 : from + 360) : null), now = Number(d.values[k]);
        return (
          <div key={f.label} style={{ display: "contents" }}>
            <span className="lbl">{f.label}</span>
            <Input unstyled numeric type="text" autoFocus={k === 0} aria-label={f.label} value={d.values[k]!} title={`${f.unit === "deg" ? "degrees" : "mm"}${from !== null || to !== null ? `, from ${from ?? "…"} to ${to ?? "…"}` : ""}`} onChange={(e) => set(k, e.target.value)} onFocus={(e) => e.target.select()} />
            {lo !== null && hi !== null && <input type="range" style={wide} aria-label={`${f.label} slider`} min={lo} max={hi} step={(hi - lo) / 360} value={Number.isFinite(now) ? now : 0} onChange={(e) => set(k, `${Number(Number(e.target.value).toFixed(3))}`)} />}
          </div>
        );
      })}
    </Frame>
  );
}

export function CapturePositionDialog({ d }: { d: CapturePositionState }) {
  const s = useStore.getState(), snap = useStore((x) => x.snapshot)!, call = captureCall(d, snap), ok = useCall(call, `capture the position ${d.name}`, d.name.trim() !== ""), replaces = typeof call !== "string" && (call as { params: { replace?: boolean } }).params.replace;
  return (
    <Frame title="CAPTURE POSITION" ok={ok}>
      <span className="lbl">Name</span>
      <Input unstyled type="text" autoFocus aria-label="Name" value={d.name} onChange={(e) => s.patchDialog({ name: e.target.value } as never)} onFocus={(e) => e.target.select()} />
      <span className="hint" style={wide}>{replaces ? `in place of the position ${d.name.trim()} kept before` : "keeps where the parts stand now, to come back to"}</span>
    </Frame>
  );
}
