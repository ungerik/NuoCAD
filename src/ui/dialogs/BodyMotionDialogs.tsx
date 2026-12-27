// The Move/Copy and Mirror dialogs (bodyMotion.ts has their fields and calls): bodies picked in the view or the browser, a
// live preview, and OK.

import { useEffect, useRef } from "react";
import type { OpCall } from "../../runtime/protocol";
import { Input } from "../components/ui/index.js";
import { designNow, previewKey, useStore } from "../store";
import { keptAxisName, mirrorBodiesCall, mirrorOkNote, moveBodiesCall, operationOpen, withOperation, type MirrorBodiesState, type MoveBodiesState } from "./bodyMotion";
import { Chip, Frame, useApply } from "./Dialogs";
import { fieldBodies } from "./stepPicks";

/** The preview, the line that says what is missing (once bodies are picked), and what OK runs: the call previewed, or
 *  `decided` of it (null: this OK applies nothing). */
function useMotionCall(call: OpCall | string, picked: boolean, intent: string, decided: (previewed: OpCall) => OpCall | null = (c) => c): ReturnType<typeof useApply> {
  const s = useStore.getState();
  const design = useStore((x) => designNow(x.snapshot?.state));
  useEffect(() => {
    s.requestPreview(typeof call === "string" ? null : call);
    s.setDialogError(typeof call === "string" && picked ? call : null);
  }, [JSON.stringify(call), design]);
  const apply = async () => {
    if (typeof call === "string" || useStore.getState().busy) return;
    const run = decided(call);
    if (!run) return;
    const gen = useStore.getState().dialogGen;
    const r = await s.mutate(run, intent);
    if (r.ok && r.result.evaluation.status !== "failed" && useStore.getState().dialogGen === gen) s.openDialog(null);
  };
  return useApply(call, () => void apply());
}

function BodiesChip({ d, title }: { d: MoveBodiesState | MirrorBodiesState; title: string }) {
  const s = useStore.getState();
  const features = d.kind === "moveBodies" ? d.features : undefined;
  return (
    <>
      <span className="lbl">Bodies</span>
      <Chip text={fieldBodies(d.bodies, features) || "Select"} filled={d.bodies.length > 0 || Boolean(features?.length)} active={d.active === "bodies"} title={title} onClear={() => s.patchDialog({ bodies: [], ...(features ? { features: [] } : {}), active: "bodies" })} onActivate={() => s.patchDialog({ active: "bodies" })} />
    </>
  );
}

export function MoveBodiesDialog({ d }: { d: MoveBodiesState }) {
  const s = useStore.getState();
  const ok = useMotionCall(moveBodiesCall(d), d.bodies.length > 0 || Boolean(d.features?.length), `${d.editing ? "edit the " : ""}${d.copy ? "copy" : "move"}${d.editing ? " of" : ""} ${fieldBodies(d.bodies, d.features)}`);
  const field = (label: string, key: "x" | "y" | "z" | "angle", title: string, autoFocus = false) => (
    <>
      <span className="lbl">{label}</span>
      <Input unstyled numeric type="text" autoFocus={autoFocus} value={d[key]} title={title} onChange={(e) => s.patchDialog({ [key]: e.target.value })} onFocus={(e) => e.target.select()} />
    </>
  );
  return (
    <Frame title={d.editing ? "EDIT MOVE/COPY" : "MOVE/COPY"} ok={ok}>
      <BodiesChip d={d} title="the bodies to move: click them in the viewport or the browser, or a step in the timeline for every body it has (click again to remove)" />
      {field("X Distance", "x", "along the design's X axis", true)}
      {field("Y Distance", "y", "along the design's Y axis")}
      {field("Z Distance", "z", "along the design's Z axis")}
      {field("Angle", "angle", "the turn about the axis below, before the distances; positive is counter-clockwise seen against the axis")}
      <span className="lbl">Axis</span>
      <select value={d.axis} title="the design's axis the turn is about; with an axis line picked, which way round the turn goes" onChange={(e) => s.patchDialog({ axis: e.target.value as MoveBodiesState["axis"] })}>
        <option value="X">X</option>
        <option value="Y">Y</option>
        <option value="Z">Z</option>
        {(d.keptAxis || d.axis === "kept") && <option value="kept">{keptAxisName(d.keptAxis)}</option>}
      </select>
      <span className="lbl">Axis Line</span>
      <Chip
        text={d.about ? d.about.label : d.origin ? "Through a point" : "Origin"}
        filled={d.about !== null}
        active={d.active === "about"}
        title="where the turn's axis runs (optional): click a straight edge, a circular edge or a round face in the viewport. Left empty, it runs through the origin of the body's component."
        onClear={() => s.patchDialog({ about: null, active: "bodies" })}
        onActivate={() => s.patchDialog({ active: "about" })}
      />
      <span className="lbl">Create Copy</span>
      <input type="checkbox" checked={d.copy} disabled={d.editing !== undefined} title={d.editing ? "a move stays a move and a copy a copy: make a new one instead" : "leave the bodies where they are and move copies of them"} onChange={(e) => s.patchDialog({ copy: e.target.checked })} style={{ justifySelf: "start" }} />
    </Frame>
  );
}

export function MirrorBodiesDialog({ d }: { d: MirrorBodiesState }) {
  const s = useStore.getState();
  // The operation starts from where the image lands, once for each pick of bodies and plane. An OK pressed before the
  // preview has said it is set by the same answer: when that is not what the Operation row shows, the window stays open
  // showing it, and the next OK applies it (upstream #34434).
  const open = operationOpen(d);
  const call = mirrorBodiesCall(open ? { ...d, combine: false } : d);
  const meets = useStore((x) => (typeof call !== "string" && x.previewFor === previewKey(call, designNow(x.snapshot?.state)) ? x.preview?.snapshot.mirrorMeets : undefined));
  const ok = useMotionCall(call, d.bodies.length > 0, `${d.editing ? "edit the mirror of" : "mirror"} ${d.bodies.join(", ")}`, (c) => {
    if (!open || meets === undefined) return c;
    const set = withOperation(d, meets), run = mirrorBodiesCall(set);
    if (typeof run === "string") return c;
    if (meets === d.combine) return run;
    s.patchDialog({ combine: meets, decidedFor: set.decidedFor!, setByOk: set.decidedFor! });
    return null;
  });
  useEffect(() => {
    if (open && meets !== undefined) s.patchDialog({ combine: meets, decidedFor: withOperation(d, meets).decidedFor! });
  }, [open, meets]);
  const note = mirrorOkNote(d);
  const noteRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (note) noteRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [note]);
  const origin = d.plane ? (["XY", "XZ", "YZ"].find((p) => p === d.plane!.value) ?? "picked") : "";
  return (
    <Frame title={d.editing ? "EDIT MIRROR" : "MIRROR"} ok={ok}>
      <BodiesChip d={d} title="the bodies to mirror: click them in the viewport or the browser (click again to remove)" />
      <span className="lbl">Mirror Plane</span>
      <Chip
        text={d.plane ? d.plane.label : "Select"}
        filled={d.plane !== null}
        active={d.active === "plane"}
        title="click a flat face or a construction plane in the viewport or the browser, or choose an origin plane below"
        onClear={() => s.patchDialog({ plane: null, active: "plane" })}
        onActivate={() => s.patchDialog({ active: "plane" })}
      />
      <span className="lbl">Origin Plane</span>
      <select value={origin} title="a plane through the active component's origin" onChange={(e) => s.patchDialog({ plane: { value: e.target.value, label: e.target.value } })}>
        <option value="" disabled>Select</option>
        {origin === "picked" && <option value="picked" disabled>None</option>}
        <option value="XY">XY</option>
        <option value="XZ">XZ</option>
        <option value="YZ">YZ</option>
      </select>
      <span className="lbl">Operation</span>
      <select value={d.combine ? "join" : "new"} disabled={d.editing !== undefined} title={d.editing ? "a mirror keeps its operation: make a new one instead" : "Join: each image becomes part of its own body. New Body: each is a body of its own. Set to Join when an image touches its body, until you choose"} onChange={(e) => s.patchDialog({ ...withOperation(d, e.target.value === "join"), setByOk: null })}>
        <option value="new">New Body</option>
        <option value="join">Join</option>
      </select>
      {note && <span ref={noteRef} className="hint full" role="status">{note}</span>}
    </Frame>
  );
}
