// OFFSET PLANE and PLANE AT ANGLE (ui-egui dialogs.rs Kind::OffsetPlane and Kind::AnglePlane at b01cd951), and the dialogs
// of the other construction planes, the axes and the points (Kind::Construct and the rest, and dialogs_auto.rs's Plane,
// Axis and Point, at 0b976da3): the inputs, the values, and what they make previewed in the view as it would be. What the
// fields send is in planes.ts and datums.ts, what a click picks in planePicks.ts and viewport/planePick.ts.

import { useEffect } from "react";
import { isAutoCommand, methodLabel, type AutoCommand } from "../../ops/construct";
import { Button, Input } from "../components/ui/index.js";
import { designNow, useStore, type Dialog } from "../store";
import type { OpCall } from "../../runtime/protocol";
import { clearDatumPick, datumCall, datumInputs, datumIntent, datumTitle, datumValues, defaultAngle, DEFAULTS, picksOfDialog, putDatumPick, toolMethods, withMethod, type DatumDialogState, type DatumInput } from "./datums";
import { Chip, Frame, useApply } from "./Dialogs";
import { shapeOf } from "./planePicks";
import { anglePlaneCall, offsetPlaneCall, putPick, type AnglePlaneState, type MeasuredPlaneState, type OffsetPlaneState, type PlaneDialogState, type PlanePick } from "./planes";

/** Previews the dialog's call and lands it on OK. */
function usePlaneApply(d: PlaneDialogState, call: OpCall | string, intent: string) {
  const s = useStore.getState();
  const design = useStore((x) => designNow(x.snapshot?.state));
  // What is left to pick is said by the chips; a field that does not read is said below them.
  const started = d.kind === "offsetPlane" ? d.base : d.kind === "anglePlane" ? d.base || d.axis : !call.toString().startsWith("pick ") && picksOfDialog(d).length > 0;
  useEffect(() => {
    s.requestPreview(typeof call === "string" ? null : call);
    s.setDialogError(typeof call === "string" && started ? call : null);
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
function PickRow({ d, input, label, pick, title }: { d: MeasuredPlaneState; input: MeasuredPlaneState["active"]; label: string; pick: PlanePick | null; title: string }) {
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

/** A tick of the dialog. */
function TickRow({ label, on, title, set }: { label: string; on: boolean; title: string; set: (on: boolean) => Partial<Dialog> }) {
  return (
    <>
      <span className="lbl">{label}</span>
      <input type="checkbox" aria-label={label} checked={on} title={title} style={{ justifySelf: "start" }} onChange={(e) => useStore.getState().patchDialog(set(e.target.checked))} />
    </>
  );
}

/** Reverse normal: the plane as it is seen from its other side. */
const ReverseRow = ({ d }: { d: PlaneDialogState }) => <TickRow label="Reverse normal" on={d.reverse === true} title="the plane faces the other way, in the same place" set={(reverse) => ({ reverse }) as Partial<Dialog>} />;

const AUTOMATIC = "";

/** Plane, Axis and Point: how it is built, by itself from the picks or by a command chosen here, which keeps the picks. */
function TypeRow({ d, tool }: { d: PlaneDialogState; tool: AutoCommand }) {
  const command = d.kind === "datum" ? (isAutoCommand(d.command) ? AUTOMATIC : d.command) : d.kind === "offsetPlane" ? "construct.plane.offset" : "construct.plane.at_angle";
  return (
    <>
      <span className="lbl">Type</span>
      <select aria-label="Type" value={command} title="how it is built; Automatic follows from what is picked" onChange={(e) => useStore.setState({ dialog: withMethod(d, tool, e.target.value === AUTOMATIC ? null : e.target.value, shapeOf), dialogError: null })}>
        <option value={AUTOMATIC}>Automatic</option>
        {toolMethods(tool).map((id) => (
          <option key={id} value={id}>
            {methodLabel(id)}
          </option>
        ))}
      </select>
    </>
  );
}

const PLANE_TIP = "click a plane or a flat face in the viewport, or a plane in the browser";
const POINT_TIP = "click a corner of a body, a round edge (its centre), a construction point or a point of a sketch";

export function OffsetPlaneDialog({ d }: { d: OffsetPlaneState }) {
  const s = useStore.getState();
  const at = d.through ? `through ${d.through.label}` : `at ${d.distance}`;
  const ok = usePlaneApply(d, offsetPlaneCall(d), `${d.editing ? "edit the plane: " : "a plane "}${at} from ${d.base?.label ?? "a plane"}`);
  return (
    <Frame title={d.editing ? "EDIT OFFSET PLANE" : "OFFSET PLANE"} ok={ok}>
      {d.tool && <TypeRow d={d} tool={d.tool} />}
      <PickRow d={d} input="base" label="Plane" pick={d.base} title={`${PLANE_TIP}, or a sketch in the browser for the plane it is on`} />
      {d.active === "base" && <OriginButtons names={["XY", "XZ", "YZ"]} what="plane" pick={(n) => s.patchDialog(putPick(d, { ref: n, label: `${n} plane` }))} />}
      <PickRow d={d} input="through" label="Through point" pick={d.through} title={`optional: ${POINT_TIP}; the plane then goes through it`} />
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
      {d.tool && <TypeRow d={d} tool={d.tool} />}
      <PickRow d={d} input="base" label="Plane" pick={d.base} title={`${PLANE_TIP}; it may stay empty: an axis, a straight edge or a sketch line alone places the plane`} />
      {d.active === "base" && <OriginButtons names={["XY", "XZ", "YZ"]} what="plane" pick={(n) => s.patchDialog(putPick(d, { ref: n, label: `${n} plane` }))} />}
      <PickRow d={d} input="axis" label="Axis" pick={d.axis} title="click a straight or circular edge, a round face, a construction axis or a line of a sketch in the viewport, or an axis in the browser" />
      {d.active === "axis" && <OriginButtons names={["X", "Y", "Z"]} what="axis" pick={(n) => s.patchDialog(putPick(d, { ref: n, label: `${n} axis` }))} />}
      <span className="lbl">Angle</span>
      <Input unstyled numeric type="text" autoFocus aria-label="Angle" title="about the axis, by the right-hand rule" value={d.angle} onChange={(e) => s.patchDialog({ angle: e.target.value })} onFocus={(e) => e.target.select()} />
      <TickRow label="Use axis direction only" on={d.directionOnly} title="project the axis onto the plane and turn about a point of the plane" set={(directionOnly) => ({ directionOnly, ...(d.active === "pivot" ? { active: "axis" } : {}) }) as Partial<Dialog>} />
      {d.directionOnly && <PickRow d={d} input="pivot" label="Pivot" pick={d.pivot} title={`optional: ${POINT_TIP} to turn about; the plane's origin when empty`} />}
      {d.base && !d.directionOnly && <TickRow label="Through the axis" on={d.throughAxis} title="move the plane onto the axis before it turns" set={(throughAxis) => ({ throughAxis })} />}
      <ReverseRow d={d} />
    </Frame>
  );
}

// ---- the dialogs of datums.ts -------------------------------------------------------------------------------------------

const TIPS: Readonly<Record<DatumInput["need"], string>> = {
  plane: PLANE_TIP,
  face: "click a face or a plane in the viewport, or a plane in the browser",
  line: "click a straight or round edge, a round face, a construction axis or a line of a sketch in the viewport, or an axis in the browser",
  point: `${POINT_TIP}; a round edge or a ball gives its center`,
  centre: "click a round edge, a ball, a ring or a circle or arc of a sketch",
  path: "click an edge or a curve of a sketch",
  any: "click planes, faces, edges, corners, sketch curves or points, or construction geometry; up to three",
};

/** What an input takes that the view may not show: the origin's planes, axes and center. */
const ORIGIN: Readonly<Partial<Record<DatumInput["need"], readonly (readonly [string, PlanePick])[]>>> = (() => {
  const plane = ["XY", "XZ", "YZ"].map((n) => [n, { ref: { plane: n }, label: `${n} plane` }] as const);
  const axis = ["X", "Y", "Z"].map((n) => [n, { ref: { axis: n }, label: `${n} axis` }] as const);
  const point = [["O", { ref: { point: [0, 0, 0] }, label: "origin" }] as const];
  return { plane, face: plane, line: axis, point, any: [...plane, ...axis, ...point] };
})();

function DatumRow({ d, input }: { d: DatumDialogState; input: DatumInput }) {
  const s = useStore.getState();
  const picks = d.picks[input.key] ?? [], active = d.active === input.key, activate = () => s.patchDialog({ active: input.key } as Partial<Dialog>);
  // A plane touches a round face, which the origin has none of.
  const origin = d.command === "construct.plane.tangent" && input.key === "face" ? undefined : ORIGIN[input.need];
  const title = `${input.optional ? "optional: " : ""}${d.command === "construct.plane.tangent" && input.key === "face" ? "click a round or shaped face where the plane is to touch it" : TIPS[input.need]}`;
  return (
    <>
      <span className="lbl">{input.label}</span>
      <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
        {picks.map((p, i) => (
          <Chip key={`${i}-${JSON.stringify(p.ref)}`} text={p.label} filled active={active} title={title} onActivate={activate} onClear={() => s.patchDialog(clearDatumPick(d, input.key, i, shapeOf) as Partial<Dialog>)} />
        ))}
        {(!picks.length || (input.max > 1 && picks.length < input.max)) && <Chip text="Select" filled={false} active={active} title={title} onActivate={activate} />}
      </div>
      {active && origin && (
        <div className="full" style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
          {origin.map(([n, pick]) => (
            <Button key={n} variant="unstyled" size="unstyled" className="btn" style={{ minWidth: 28 }} title={`the origin's ${pick.label}`.replace("origin's origin", "design's origin")} onClick={() => s.patchDialog(putDatumPick(d, pick, shapeOf) as Partial<Dialog>)}>
              {n}
            </Button>
          ))}
        </div>
      )}
    </>
  );
}

function ValueRow({ d, label, field, value, title }: { d: DatumDialogState; label: string; field: "t" | "angle" | "distance"; value: string; title: string }) {
  return (
    <>
      <span className="lbl">{label}</span>
      <Input unstyled numeric type="text" aria-label={label} title={title} value={d[field] ?? value} onChange={(e) => useStore.getState().patchDialog({ [field]: e.target.value } as Partial<Dialog>)} onFocus={(e) => e.target.select()} />
    </>
  );
}

export function DatumDialog({ d }: { d: DatumDialogState }) {
  const s = useStore.getState();
  const auto = isAutoCommand(d.command);
  const ok = usePlaneApply(d, datumCall(d), datumIntent(d));
  // The command that took the picks, as the preview of these very picks answered: its values can then be given.
  const method = useStore((x) => (auto ? x.preview?.snapshot.result.method : undefined));
  const refused = useStore((x) => auto && x.previewError !== null);
  const picked = JSON.stringify(d.picks);
  useEffect(() => {
    if (auto && ok.current && method && method !== d.method) s.patchDialog({ method } as Partial<Dialog>);
  }, [auto, ok.current, method, d.method, picked]);
  // The command tried first does not take them: the picks alone decide.
  useEffect(() => {
    if (refused && d.method === "construct.plane.at_angle" && d.angle === undefined) s.patchDialog({ method: "" } as Partial<Dialog>);
  }, [refused, d.method]);
  const values = datumValues(d), title = datumTitle(d.command), made = d.command.split(".")[1]!;
  const note = !picksOfDialog(d).length ? "Pick what to build from: the method follows from your picks." : refused ? "Pick other references: no method builds from these." : d.method ? `${methodLabel(d.method)}. Chosen from your picks: pick another reference, or take one out, to change the method.` : null;
  return (
    <Frame title={d.editing ? `EDIT ${title}` : title} ok={ok}>
      {d.tool && <TypeRow d={d} tool={d.tool} />}
      {datumInputs(d.command).map((x) => (
        <DatumRow key={x.key} d={d} input={x} />
      ))}
      {values.includes("distance") && <ValueRow d={d} label="Distance" field="distance" value={DEFAULTS.distance} title="along the plane's normal; negative to the other side" />}
      {values.includes("t") && <ValueRow d={d} label="Position" field="t" value={DEFAULTS.t} title="how far along the path: 0 is its start, 1 its end" />}
      {values.includes("angle") && <ValueRow d={d} label="Angle" field="angle" value={defaultAngle(auto ? (d.method ?? "") : d.command)} title={d.command === "construct.plane.tangent" || d.method === "construct.plane.tangent" ? "about the face's axis, from the reference plane" : "about the axis, by the right-hand rule"} />}
      {values.includes("chain") && <TickRow label="Tangent chain" on={d.chain === true} title="the path goes on along the edges that continue it smoothly" set={(chain) => ({ chain })} />}
      {values.includes("along") && (
        <>
          <span className="lbl">Orientation</span>
          <select aria-label="Orientation" value={d.along ? "along" : "across"} onChange={(e) => s.patchDialog({ along: e.target.value === "along" } as Partial<Dialog>)}>
            <option value="across">Across the path</option>
            <option value="along">Along the path</option>
          </select>
        </>
      )}
      {values.includes("otherSide") && <TickRow label="Other crossing" on={d.otherSide === true} title="a circle or an arc can pass through the plane twice: the point at the second place" set={(otherSide) => ({ otherSide }) as Partial<Dialog>} />}
      {made === "plane" && <ReverseRow d={d} />}
      {made === "axis" && <TickRow label="Reverse direction" on={d.reverse === true} title="the axis points the other way" set={(reverse) => ({ reverse }) as Partial<Dialog>} />}
      {auto && note && <span className="hint full" role="status">{note}</span>}
    </Frame>
  );
}
