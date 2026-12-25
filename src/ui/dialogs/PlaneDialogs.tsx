// OFFSET PLANE and PLANE AT ANGLE (ui-egui dialogs.rs Kind::OffsetPlane and Kind::AnglePlane at b01cd951): the inputs, the
// distance or angle, and the plane previewed in the view as it would be. What the fields send is in planes.ts, what a click
// picks in viewport/planePick.ts.

import { useEffect } from "react";
import { Button, Input } from "../components/ui/index.js";
import { designNow, useStore, type Dialog } from "../store";
import type { OpCall } from "../../runtime/protocol";
import { Chip, Frame, useApply } from "./Dialogs";
import { anglePlaneCall, offsetPlaneCall, putPick, type AnglePlaneState, type OffsetPlaneState, type PlaneDialogState, type PlanePick } from "./planes";

/** Previews the dialog's call and lands it on OK. */
function usePlaneApply(d: PlaneDialogState, call: OpCall | string, intent: string) {
  const s = useStore.getState();
  const design = useStore((x) => designNow(x.snapshot?.state));
  useEffect(() => {
    s.requestPreview(typeof call === "string" ? null : call);
    // What is left to pick is said by the chips; a field that does not read is said here.
    s.setDialogError(typeof call === "string" && (d.base || (d.kind === "anglePlane" && d.axis)) ? call : null);
  }, [JSON.stringify(call), design]);
  const apply = async () => {
    if (typeof call === "string" || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const r = await s.mutate(call, intent);
    if (r.ok && r.result.evaluation.status !== "failed" && useStore.getState().dialogGen === gen) s.openDialog(null);
  };
  return useApply(call, () => void apply());
}

/** One of the dialog's inputs: a chip that takes the next click while it is active. */
function PickRow({ d, input, label, pick, title }: { d: PlaneDialogState; input: PlaneDialogState["active"]; label: string; pick: PlanePick | null; title: string }) {
  const s = useStore.getState();
  return (
    <>
      <span className="lbl">{label}</span>
      <Chip
        text={pick?.label ?? "Select"}
        filled={pick !== null}
        active={d.active === input}
        title={title}
        onActivate={() => s.patchDialog({ active: input } as Partial<Dialog>)}
        onClear={() => s.patchDialog({ [input]: null, active: input } as Partial<Dialog>)}
      />
    </>
  );
}

/** Buttons for the origin's planes or axes, which the view may not show. */
export function OriginButtons({ names, what, pick }: { names: readonly string[]; what: string; pick: (name: string) => void }) {
  return (
    <div className="full" style={{ display: "flex", gap: 6 }}>
      {names.map((n) => (
        <Button key={n} variant="unstyled" size="unstyled" className="btn" style={{ minWidth: 40 }} title={`the origin's ${n} ${what}`} onClick={() => pick(n)}>
          {n}
        </Button>
      ))}
    </div>
  );
}

/** Reverse normal: the plane as it is seen from its other side. */
function ReverseRow({ d }: { d: PlaneDialogState }) {
  return (
    <>
      <span className="lbl">Reverse normal</span>
      <input type="checkbox" aria-label="Reverse normal" checked={d.reverse === true} title="the plane faces the other way, in the same place" style={{ justifySelf: "start" }} onChange={(e) => useStore.getState().patchDialog({ reverse: e.target.checked } as Partial<Dialog>)} />
    </>
  );
}

const PLANE_TIP = "click a plane or a flat face in the viewport, or a plane in the browser";

export function OffsetPlaneDialog({ d }: { d: OffsetPlaneState }) {
  const s = useStore.getState();
  const at = d.through ? `through ${d.through.label}` : `at ${d.distance}`;
  const ok = usePlaneApply(d, offsetPlaneCall(d), `${d.editing ? "edit the plane: " : "a plane "}${at} from ${d.base?.label ?? "a plane"}`);
  return (
    <Frame title={d.editing ? "EDIT OFFSET PLANE" : "OFFSET PLANE"} ok={ok}>
      <PickRow d={d} input="base" label="Plane" pick={d.base} title={`${PLANE_TIP}, or a sketch in the browser for the plane it is on`} />
      {d.active === "base" && <OriginButtons names={["XY", "XZ", "YZ"]} what="plane" pick={(n) => s.patchDialog(putPick(d, { ref: n, label: `${n} plane` }))} />}
      <PickRow d={d} input="through" label="Through point" pick={d.through} title="optional: click a corner of a body or a point of a sketch; the plane then goes through it" />
      {!d.through && (
        <>
          <span className="lbl">Distance</span>
          <Input unstyled numeric type="text" autoFocus aria-label="Distance" title="along the plane's normal; negative to the other side" value={d.distance} onChange={(e) => s.patchDialog({ distance: e.target.value })} onFocus={(e) => e.target.select()} />
        </>
      )}
      <ReverseRow d={d} />
    </Frame>
  );
}

export function AnglePlaneDialog({ d }: { d: AnglePlaneState }) {
  const s = useStore.getState();
  const from = d.base ? ` from ${d.base.label}` : "";
  const ok = usePlaneApply(d, anglePlaneCall(d), `${d.editing ? "edit the plane: " : "a plane "}at ${d.angle}${from} about ${d.axis?.label ?? "an axis"}`);
  return (
    <Frame title={d.editing ? "EDIT PLANE AT ANGLE" : "PLANE AT ANGLE"} ok={ok}>
      <PickRow d={d} input="base" label="Plane" pick={d.base} title={`${PLANE_TIP}; it may stay empty: an axis, a straight edge or a sketch line alone places the plane`} />
      {d.active === "base" && <OriginButtons names={["XY", "XZ", "YZ"]} what="plane" pick={(n) => s.patchDialog(putPick(d, { ref: n, label: `${n} plane` }))} />}
      <PickRow d={d} input="axis" label="Axis" pick={d.axis} title="click a straight or circular edge, a round face or a line of a sketch in the viewport, or an axis of the origin in the browser" />
      {d.active === "axis" && <OriginButtons names={["X", "Y", "Z"]} what="axis" pick={(n) => s.patchDialog(putPick(d, { ref: n, label: `${n} axis` }))} />}
      <span className="lbl">Angle</span>
      <Input unstyled numeric type="text" autoFocus aria-label="Angle" title="about the axis, by the right-hand rule" value={d.angle} onChange={(e) => s.patchDialog({ angle: e.target.value })} onFocus={(e) => e.target.select()} />
      <span className="lbl">Use axis direction only</span>
      <input type="checkbox" aria-label="Use axis direction only" checked={d.directionOnly} title="project the axis onto the plane and turn about a point of the plane" style={{ justifySelf: "start" }} onChange={(e) => s.patchDialog({ directionOnly: e.target.checked, ...(d.active === "pivot" ? { active: "axis" } : {}) })} />
      {d.directionOnly && <PickRow d={d} input="pivot" label="Pivot" pick={d.pivot} title="optional: click a corner of a body or a point of a sketch to turn about; the plane's origin when empty" />}
      {d.base && !d.directionOnly && (
        <>
          <span className="lbl">Through the axis</span>
          <input type="checkbox" aria-label="Through the axis" checked={d.throughAxis} title="move the plane onto the axis before it turns" style={{ justifySelf: "start" }} onChange={(e) => s.patchDialog({ throughAxis: e.target.checked })} />
        </>
      )}
      <ReverseRow d={d} />
    </Frame>
  );
}
