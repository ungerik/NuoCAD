// The sketch views a UI runtime draws and the reads build on (moved unchanged out of cadops.ts, so a read in
// src/ops/commands/ builds a SketchView without importing cadops.ts at run time).

import type { Vec2 } from "../kernel/types.js";
import { ROOT_COMPONENT } from "../log/document.js";
import { defaultMaterial, loopPolyline, namingPicks, outerCurves, type Profile, type ProfilePick, type ProfileResult, type RegionOutline } from "../sketch/profiles.js";
import type { SketchModel } from "../sketch/model.js";
import type { SketchView, WireView } from "./cadops.js";
import type { Frame } from "../geom/types.js";
import type { SketchWire } from "../sketch/wire.js";
import type { Replayer, ReplayState } from "./replay.js";
import { frameDir, framePoint } from "../geom/frame.js";
import type { WireExact } from "../sketch/wireGeom.js";
import type { Vec3 } from "../geom/types.js";
import { componentFrame } from "./components.js";
import { WALL_COMMANDS } from "./rib.js";

/** The feature commands whose sketch is consumed (hidden from the view and not offered as a default profile). */
export const CONSUMING_SKETCH_COMMANDS: ReadonlySet<string> = new Set(["solid.extrude", "solid.emboss", "solid.engrave", "solid.sweep", "solid.coil", ...WALL_COMMANDS]);

/** The sketch step ids consumed by any active feature step. */
export function consumedSketches(steps: readonly { readonly command: string; readonly retracted?: boolean; readonly params: Readonly<Record<string, unknown>> }[]): Set<string> {
  // A coil of a section given by numbers has no sketch.
  return new Set(steps.filter((s) => CONSUMING_SKETCH_COMMANDS.has(s.command) && !s.retracted && typeof s.params["sketch"] === "string").map((s) => s.params["sketch"] as string));
}

/** The sketches as the UI draws them; a preview (or a tool's dry run) leaves out what the open sketch determines. */
/** What a sketch view shows of its profiles beside their curves (polylines, the picks naming each, the default rule's
 *  regions), kept per profile result: the replayer caches that by the sketch's hash, so a sketch that did not change
 *  costs nothing on the next snapshot or preview. */
const profileViews = new WeakMap<ProfileResult, { shapes: RegionOutline[]; picks: ProfilePick[]; material: ReadonlySet<Profile> | null }>();
export function profileViewParts(found: ProfileResult, model: SketchModel): { shapes: RegionOutline[]; picks: ProfilePick[]; material: ReadonlySet<Profile> | null } {
  let parts = profileViews.get(found);
  if (!parts) {
    const shapes = found.profiles.map((p) => ({ outer: loopPolyline(p.outer), holes: p.holes.map(loopPolyline), area: p.area }));
    // `found` is cached by the sketch's hash, so it stands for one model's content.
    parts = { shapes, picks: namingPicks(found.profiles, shapes), material: defaultMaterial(model, found) };
    profileViews.set(found, parts);
  }
  return parts;
}

export function sketchesOf(state: ReplayState, replayer: Replayer, withDetermined = true): SketchView[] {
  return [...state.sketches.values()].map((s) => {
    const found = replayer.profiles(s);
    const { shapes, picks, material } = profileViewParts(found, s.model);
    const determined = withDetermined && s.stepId === state.openSketch ? replayer.determined(s.model) : null;
    // A text is drawn here, not projected: its letters show as curves that stand fixed, without a mark for each place
    // their outline runs through.
    const texts = new Set((s.model.links ?? []).filter((l) => l.kind === "text").map((l) => l.id)), written = (x: { readonly link?: string }) => x.link !== undefined && texts.has(x.link);
    return {
      stepId: s.stepId,
      frame: structuredClone(s.frame),
      ...(s.component !== ROOT_COMPONENT ? { component: s.component } : {}),
      points: s.model.points.map((p) => ({ id: p.id, pos: [p.pos[0], p.pos[1]] as Vec2, fixed: p.fixed, ...(written(p) ? { text: true as const } : p.link !== undefined ? { link: p.link } : {}) })),
      curves: structuredClone(s.model.curves).map((c) => {
        if (!written(c)) return c;
        const { link: _text, ...drawn } = c;
        void _text;
        return drawn as typeof c;
      }),
      constraints: structuredClone(s.model.constraints),
      ...(s.model.links?.length ? { links: structuredClone(s.model.links) } : {}),
      ...(s.model.patterns?.length ? { patterns: structuredClone(s.model.patterns) } : {}),
      ...(s.model.groups?.length ? { groups: structuredClone(s.model.groups) } : {}),
      ...(s.model.offsets?.length ? { offsets: structuredClone(s.model.offsets) } : {}),
      // The 3D curves in world coordinates: their own are the sketch's component's.
      ...(s.model.wires?.length ? { wires: s.model.wires.map((w) => worldWire(w, s.component === ROOT_COMPONENT ? null : componentFrame(state.components, s.component))) } : {}),
      ...(s.model.wireConstraints?.length ? { wireConstraints: structuredClone(s.model.wireConstraints) } : {}),
      ...(s.model.view ? { options: { ...s.model.view } } : {}),
      closed: s.closed,
      finished: s.finished,
      report: structuredClone(s.report),
      ...(determined ? { determined: { points: [...determined.points], curves: [...determined.curves] } } : {}),
      profiles: found.profiles.map((p, i) => ({ ...shapes[i]!, curves: outerCurves(p), pick: picks[i]!, material: !material || material.has(p) })),
      ...(found.error ? { profileError: found.error } : {}),
    };
  });
}

/** A wire as a view draws it: its polyline and fit points in world coordinates (`frame` its component's placement). */
function worldWire(w: SketchWire, frame: Frame | null): WireView {
  const at = (q: Vec3): Vec3 => (frame ? framePoint(frame, q) : [q[0], q[1], q[2]]);
  const turn = (v: Vec3): Vec3 => (frame ? frameDir(frame, v) : [v[0], v[1], v[2]]);
  const exact = w.exact?.map((e): WireExact => (e.type === "circle" ? { ...e, origin: at(e.origin), x: turn(e.x), y: turn(e.y), interval: [e.interval[0], e.interval[1]] } : { ...e, points: e.points.map(at), ...(e.weights ? { weights: [...e.weights] } : {}) }));
  return { id: w.id, pts: w.pts.map(at), fit: w.fit.map(at), ...(w.arc ? { arc: true } : {}), ...(w.control ? { control: w.control.degree } : {}), ...(exact ? { exact } : {}), ...(w.link !== undefined ? { link: w.link } : {}) };
}
