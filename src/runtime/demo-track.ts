// A demo's session track, made from its script (docs/plans/2026-11-18-construction-replay.md, "Feature demos", D2): no
// one drew a demo, so what a replay shows beside the steps (the pointer at each click, the active tool, the dialog card
// and the caption) is generated when the demo is recorded, from the calls as the runtime received them and the sketch
// each one draws on. It records no camera, so the replay turns to each new feature as it does for any track without one.
//
// Per call, at the revision before it lands (the revision a person's events carry while they work towards that step):
// its caption (`say`), at each revision of a call that lands several log entries; one that lands none (Activate
// Component) is said with the next step's, or with the last step's when none follows; the tool, when it changes (a sketch
// command's own id, none outside a sketch); the dialog the step is made in (dialogOf; demos/README.md lists them), closed
// again once the step landed; a click at every point the call places, in model coordinates on the sketch's plane; and a
// click at every face, edge or body it picks in the model (picksOf), where a person would point at it.

import { toWorld } from "../geom/frame.js";
import { asModel, curvePolyline } from "../sketch/geom.js";
import type { DisplayTessellation } from "../kernel/types.js";
import type { SketchView } from "../ops/cadops.js";
import type { CanvasView } from "../ops/canvas.js";
import { isPlaneCommand } from "../ops/constructplane.js";
import { sketchHolePoints } from "../ops/hole.js";
import { parseFilletEdges } from "../ops/edgeRefs.js";
import { logIdOf, serializeTrack, TRACK_SCHEMA, type TrackHeader } from "../project/track-file.js";
import { mirrorBodiesFromParams, moveBodiesFromParams } from "../ui/dialogs/bodyMotion.js";
import { solidPatternFromParams } from "../ui/dialogs/solidPattern.js";
import { NO_SECTION, sameSection, type SectionState } from "../ops/section.js";
import { sectionDialogFromParams } from "../ui/section/dialog.js";
import { hasPatternDialog, patternFeatures } from "../ops/bodyPattern.js";
import { newCalibrateDialog, newEditCanvasDialog, newInsertCanvasDialog, newStraightenDialog, newTraceDialog } from "../ui/dialogs/canvas.js";
import { chamferFields, embossFields, engraveFields, extrudeDirection, extrudeExtentFields, fieldText, holeDialogFromParams } from "../ui/dialogs/calls.js";
import { openingInsert } from "../ui/dialogs/insertSvg.js";
import { coilDialogFromParams, threadDialogFromParams } from "../ui/dialogs/helixCalls.js";
import { ribDialogFromParams } from "../ui/dialogs/ribCalls.js";
import { primitiveDialogFromParams } from "../ui/dialogs/primitiveCalls.js";
import { isPrimitive } from "../ops/primitives.js";
import { shellDialogFromParams } from "../ui/dialogs/shellCalls.js";
import { splitBodyFromParams } from "../ui/dialogs/splitCalls.js";
import { stepName, stepPicks } from "../ui/dialogs/stepPicks.js";
import { editPlaneDialog } from "../ui/dialogs/planes.js";
import { autoDialogOf, editDatumDialog } from "../ui/dialogs/datums.js";
import { constructionRefs, isAutoCommand, isDatumCommand } from "../ops/construct.js";
import type { Dialog } from "../ui/store.js";
import type { TrackEvent } from "../ui/track.js";
import type { ProfilePick } from "../sketch/profiles.js";
import type { BodyView, OpCall, Snapshot } from "./protocol.js";

type V3 = [number, number, number];

/** A demo's step as recording sent it: the call with its `$n` references filled in, its caption, the log revision before
 *  it, the sketch it draws on (the one it names, else the open one; null outside a sketch), where it picks in the model
 *  (picksOf). */
export interface DemoStep {
  readonly call: OpCall;
  readonly say: string;
  readonly rev: number;
  readonly sketch: SketchView | null;
  readonly picks?: readonly V3[];
  /** The design before it. */
  readonly before?: Snapshot | null;
}

/** The id of a demo's generated track in its project (`sessions/demo.jsonl`). */
export const DEMO_TRACK_ID = "demo";

/** When a generated track says it started: the recording clock's start (record.ts recordingOptions). */
const STARTED = "2026-01-01T00:00:00.000Z";

/** Time between revisions in a generated track (ms): one second a step, as the recording clock reads. */
const STEP_MS = 1000;

/** The track a replay of the demo follows: its header names `log`, the log the steps wrote. `end`: the design they left. */
export function demoTrack(steps: readonly DemoStep[], log: string, end: Snapshot | null = null): string {
  const id = logIdOf(log);
  const events: TrackEvent[] = [];
  let tool: string | null = null;
  let dialogOpen = false;
  // The section on show, which no log entry holds: at the revision that has it.
  let section: SectionState = NO_SECTION;
  // What the calls since the last landed entry said: none of them has a revision of its own to show it at.
  let unsaid: string[] = [];
  const cut = (at: { rev: number; t: number }, snap: Snapshot | null | undefined) => {
    const now = snap?.state.section ?? NO_SECTION;
    if (sameSection(now, section)) return;
    section = now;
    events.push({ ...at, kind: "section", section: now.planes.length ? now : null });
  };
  for (const [i, s] of steps.entries()) {
    const at = { rev: s.rev, t: s.rev * STEP_MS };
    cut(at, s.before);
    // The dialog of the step before closes once it landed: at this revision, before this step's own events.
    if (dialogOpen) events.push({ ...at, kind: "dialog", dialog: null });
    dialogOpen = false;
    const landed = steps[i + 1]?.rev ?? id.revision;
    unsaid.push(s.say);
    const say = unsaid.join(" ");
    if (landed > s.rev) {
      events.push({ ...at, kind: "caption", text: say });
      unsaid = [];
    }
    const next = s.call.op === "sketch.edit" ? s.call.command : null;
    if (next !== tool) events.push({ ...at, kind: "tool", tool: (tool = next) });
    const dialog = dialogOf(s.call, s.before);
    if (dialog) {
      events.push({ ...at, kind: "dialog", dialog });
      dialogOpen = true;
    }
    if (s.call.op === "sketch.edit" && s.sketch) for (const p of clicksOf(s.call.command, s.call.params as Record<string, unknown>, s.sketch)) events.push({ ...at, kind: "click", at: toWorld(s.sketch.frame, p) });
    for (const p of s.picks ?? []) events.push({ ...at, kind: "click", at: p });
    for (let rev = s.rev + 1; rev < landed; rev++) events.push({ rev, t: rev * STEP_MS, kind: "caption", text: say });
  }
  const to = id.revision;
  // The last calls landed nothing: the last step shown says their captions too, after its own.
  const last = events.reduce((at, e, i) => (e.kind === "caption" ? i : at), -1), said = events[last];
  if (unsaid.length && said?.kind === "caption") events[last] = { ...said, text: [said.text, ...unsaid].join(" ") };
  cut({ rev: to, t: to * STEP_MS }, end);
  if (dialogOpen) events.push({ rev: to, t: to * STEP_MS, kind: "dialog", dialog: null });
  if (tool !== null) events.push({ rev: to, t: to * STEP_MS, kind: "tool", tool: null });
  const header: TrackHeader = { kind: "track", schema: TRACK_SCHEMA, id: DEMO_TRACK_ID, started: STARTED, log: { first: id.first ?? "", from: 0, to } };
  return serializeTrack(header, events);
}

/** The section on show at the end of a demo's track (demoTrack), for its picture; null: none. */
export function lastSection(track: string): SectionState | null {
  const events = track.split("\n").filter((l) => l.trim()).slice(1).map((l) => JSON.parse(l) as TrackEvent);
  return events.reduce<SectionState | null>((on, e) => (e.kind === "section" ? e.section : on), null);
}

/** The dialog a call is made in, with the values it sends, or null (a sketch command is a tool, not a dialog). `snap`: the
 *  design it is made in, which has the names of the steps it lists. */
export function dialogOf(call: OpCall, snap?: Snapshot | null): Dialog | null {
  switch (call.op) {
    case "sketch.create":
      return { kind: "createSketch" };
    case "solid.extrude": {
      const p = call.params;
      // Where it runs as Edit Extrude shows a step's (Through All, To Object, Two Sides, the tapers); the keys an edit
      // would send back (`held`) are no part of the card.
      const { held: _held, ...extent } = extrudeExtentFields(p as unknown as Record<string, unknown>);
      return {
        kind: "extrude",
        sketch: p.sketch ?? null,
        distance: fieldText(p.distance, "mm"),
        direction: extrudeDirection(p as unknown as Record<string, unknown>),
        reverse: p.direction === "negative",
        ...extent,
        ...regionsOf(p as unknown as Record<string, unknown>, snap),
        ...(p.operation ? { operation: p.operation } : {}),
        ...(p.targets ? { targets: p.targets } : {}),
        ...stepPicks(p as unknown as Record<string, unknown>, "target_features", snap),
      };
    }
    case "solid.fillet": {
      const p = call.params;
      if (p.type === "full_round") return { kind: "fillet", type: "full_round", edges: [], radius: "", faces: p.faces.map((ref, i) => ({ body: "", index: i, ref, label: `Face ${i + 1}` })) };
      if (!Array.isArray(p.edges)) return { kind: "fillet", edges: [], radius: `${p.radius} mm`, all: p.edges.all };
      return { kind: "fillet", edges: p.edges.map((ref, i) => ({ body: "", index: i, ref, label: `Edge ${i + 1}` })), radius: `${p.radius} mm` };
    }
    case "solid.combine": {
      const p = call.params;
      return { kind: "combine", target: p.target, tools: p.tools ?? [], ...stepPicks(p, "tool_features", snap), operation: p.operation ?? "join", keepTools: p.keep_tools ?? false, active: "tools" };
    }
    case "execute": {
      if (call.id === "solid.pipe" || call.id === "solid.sweep") return pathDialogOf(call.id, (call.params ?? {}) as Record<string, unknown>, snap);
      if (call.id === "solid.coil") return coilDialogFromParams(null, (call.params ?? {}) as Record<string, unknown>, undefined, undefined, snap);
      if (call.id === "solid.rib" || call.id === "solid.web") return ribDialogFromParams(call.id, null, (call.params ?? {}) as Record<string, unknown>);
      if (isPrimitive(call.id)) return primitiveDialogFromParams(call.id, null, (call.params ?? {}) as Record<string, unknown>, Array.isArray(call.params?.["targets"]) ? call.params["targets"].map(String) : undefined);
      if (call.id === "inspect.section") return sectionDialogFromParams((call.params ?? {}) as Record<string, unknown>, snap);
      if (call.id === "solid.thread") return threadDialogFromParams(null, (call.params ?? {}) as Record<string, unknown>);
      if (call.id === "solid.split_body") return splitBodyFromParams(null, (call.params ?? {}) as Record<string, unknown>);
      if (call.id === "solid.shell") return shellDialogFromParams(null, (call.params ?? {}) as Record<string, unknown>);
      if (call.id === "solid.move" || call.id === "solid.mirror") {
        const p = (call.params ?? {}) as Record<string, unknown>;
        const bodies = Array.isArray(p["bodies"]) ? p["bodies"].map(String) : [];
        const d = call.id === "solid.move" ? moveBodiesFromParams("", p, bodies, snap) : mirrorBodiesFromParams("", p, bodies, snap?.planes);
        if (typeof d === "string") return null;
        const { editing: _new, ...made } = d;
        void _new;
        return made;
      }
      if (hasPatternDialog(call.id)) return solidPatternFromParams(call.id, null, (call.params ?? {}) as Record<string, unknown>, Array.isArray(call.params?.["bodies"]) ? call.params["bodies"].map(String) : [], {}, (patternFeatures(call.params ?? {}) ?? []).map((step) => ({ step, label: stepName(snap, step) ?? step })), snap?.axes);
      if (isPlaneCommand(call.id)) {
        const { editing: _editing, ...card } = editPlaneDialog("", call.id, (call.params ?? {}) as Record<string, unknown>, null);
        return card as Dialog;
      }
      // Names are read from the design the call runs on.
      if (isDatumCommand(call.id)) return editDatumDialog(undefined, call.id, (call.params ?? {}) as Record<string, unknown>, snap ?? null);
      if (isAutoCommand(call.id)) return autoDialogOf(call.id, (call.params ?? {}) as Record<string, unknown>, snap ?? null);
      if (call.id === "solid.chamfer") {
        const p = (call.params ?? {}) as Record<string, unknown>;
        const picked = parseFilletEdges(p["edges"]);
        const edges = picked && !picked.all ? picked.refs.map((ref, i) => ({ body: "", index: i, ref, label: `Edge ${i + 1}` })) : [];
        return { kind: "chamfer", edges, ...chamferFields(p), ...(picked?.all ? { all: picked.refs[0]!.step } : {}) };
      }
      if (call.id === "solid.hole") {
        const { editing: _editing, ...card } = holeDialogFromParams("", (call.params ?? {}) as Record<string, unknown>);
        // The card names the sketch it drills at: its name, as its id says nothing to a person watching.
        return { ...card, sketch: card.sketch === null ? null : (stepName(snap, card.sketch) ?? card.sketch) };
      }
      if (call.id === "solid.emboss" || call.id === "solid.engrave") {
        const p = (call.params ?? {}) as Record<string, unknown>;
        const sketch = typeof p["sketch"] === "string" ? p["sketch"] : null;
        if (call.id === "solid.engrave") return { kind: "engrave", sketch, ...engraveFields(p) };
        return { kind: "emboss", sketch, ...regionsOf(p, snap), ...embossFields(p) };
      }
      if (call.id.startsWith("canvas.")) return canvasDialogOf(call.id, (call.params ?? {}) as Record<string, unknown>, snap);
      if (call.id === "requirement.clearance" || call.id.startsWith("assembly.intended_contact.")) return interferenceDialogOf(call.id, (call.params ?? {}) as Record<string, unknown>);
      if (call.id !== "sketch.redefine") return null;
      const p = (call.params ?? {}) as { sketch?: unknown; plane?: unknown; flip?: unknown };
      const flip = p.flip === "x" || p.flip === "y" ? p.flip : p.flip === false ? "plane" : "keep";
      return { kind: "redefine", sketch: String(p.sketch ?? ""), plane: p.plane ?? null, planeLabel: planeLabel(p.plane, flip), flip };
    }
    case "sketch.edit":
      return sketchDialogOf(call.command, call.params as Record<string, unknown>);
    default:
      return null;
  }
}

/** The regions of a card: the ones the call names, or without any those it takes by itself (every region but the holes,
 *  as the dialog has them picked: actions.ts defaultRegions). `all`: every region, or the design is not known. */
function regionsOf(p: Record<string, unknown>, snap: Snapshot | null | undefined): { profiles: readonly ProfilePick[]; all?: true } {
  // An index names a profile only against the sketch it was taken from: the card counts it, as it counts a pick.
  if (Array.isArray(p["profiles"])) return { profiles: p["profiles"].map((x) => (typeof x === "number" ? { curves: [] } : (x as ProfilePick))) };
  const sketch = p["profiles"] === undefined && snap ? sketchOf(snap, p["sketch"]) : null;
  return sketch ? { profiles: sketch.profiles.filter((q) => q.material).map((q) => q.pick) } : { profiles: [], all: true };
}

/** The Interference dialog as it stands when Make Requirement, or Mark or Unmark as Intended, is pressed in it; null for a
 *  requirement with a maximum, which the dialog does not make. */
function interferenceDialogOf(id: string, p: Record<string, unknown>): Dialog | null {
  if (p["max_mm"] !== undefined && p["max_mm"] !== null) return null;
  const text = (key: string) => (typeof p[key] === "string" ? p[key] : "");
  return {
    kind: "interference",
    bodies: [],
    // A pair that does not overlap is listed only within the clearance typed, which the call does not hold.
    clearance: id === "requirement.clearance" ? "" : "0",
    pair: `${text("a")} · ${text("b")}`,
    reason: text("reason"),
    minimum: id === "requirement.clearance" ? String(p["min_mm"]) : "",
    prose: text("prose"),
  };
}

/** The canvas a call names, by its step id or name (absent or null: the last one, as canvas.to_sketch takes it). */
function canvasNamed(snap: Snapshot | null | undefined, key: unknown): CanvasView | undefined {
  const all = snap?.state.canvases ?? [];
  return key === undefined || key === null ? all.at(-1) : (all.find((c) => c.id === key) ?? all.find((c) => c.name === key));
}

/** The points of its image a canvas.to_sketch traces: each region's, or `at`'s one or several. */
function tracedAt(p: Record<string, unknown>): [number, number][] {
  const at = Array.isArray(p["regions"]) ? p["regions"].map((r) => o2(r)["at"]) : isXY(p["at"]) ? [p["at"]] : Array.isArray(p["at"]) ? p["at"] : [];
  return at.filter(isXY).map((q) => [q[0], q[1]]);
}

/** A canvas command's card, with the values the call sends; null for one made without a dialog (Frame in Sketch, Delete). */
function canvasDialogOf(id: string, p: Record<string, unknown>, snap?: Snapshot | null): Dialog | null {
  if (id === "canvas.insert" || id === "canvas.decal") {
    const decal = id === "canvas.decal";
    const file = `${typeof p["name"] === "string" ? p["name"] : decal ? "Decal" : "Canvas"}${/\.\w+$/.exec(String(p["path"]))?.[0] ?? ""}`;
    return newInsertCanvasDialog(file, false, p["frame"] !== undefined && p["frame"] !== null && p["frame"] !== false, decal);
  }
  const v = canvasNamed(snap, p["canvas"]);
  if (!v) return null;
  const text = (q: unknown): [string, string] => (isXY(q) ? [String(q[0]), String(q[1])] : ["", ""]);
  switch (id) {
    case "canvas.edit": {
      const now = newEditCanvasDialog(v);
      const num = (key: string, was: string) => (typeof p[key] === "number" ? String(p[key]) : was);
      const flag = (key: string, was: boolean) => (typeof p[key] === "boolean" ? p[key] : was);
      return {
        ...now,
        ...(isXY(p["center"]) ? { x: String(p["center"][0]), y: String(p["center"][1]) } : {}),
        name: typeof p["name"] === "string" ? p["name"] : now.name,
        width: num("width", now.width),
        angle: num("angle", now.angle),
        opacity: num("opacity", now.opacity),
        flip: flag("flip", now.flip),
        visible: flag("visible", now.visible),
        locked: flag("locked", now.locked),
      };
    }
    case "canvas.calibrate":
      return { ...newCalibrateDialog(v), a: text(p["a"]), b: text(p["b"]), picked: 2, distance: `${String(p["distance"])} mm` };
    case "canvas.straighten": {
      const angle = typeof p["angle"] === "number" ? p["angle"] : 0;
      return { ...newStraightenDialog(v), a: text(p["a"]), b: text(p["b"]), picked: 2, direction: angle === 0 ? "horizontal" : angle === 90 ? "vertical" : "angle", angle: String(angle) };
    }
    case "canvas.to_sketch": {
      const card = newTraceDialog(v), points = tracedAt(p);
      const t = Array.isArray(p["regions"]) ? o2(p["regions"][0])["tolerance"] : p["tolerance"];
      return { ...card, points, tolerance: typeof t === "number" ? String(t) : card.tolerance, active: points.length ? points.length - 1 : null };
    }
    default:
      return null;
  }
}

/** The Pipe's or the Sweep's card, with the values the call sends as the dialog would show them. */
function pathDialogOf(id: "solid.pipe" | "solid.sweep", p: Record<string, unknown>, snap?: Snapshot | null): Dialog {
  const home = String(p["path_sketch"] ?? "");
  const entries: unknown[] = Array.isArray(p["path"]) ? p["path"] : typeof p["path"] === "string" ? [p["path"]] : [];
  const path = entries.map((e) => (typeof e === "string" ? { sketch: home, curve: e } : { sketch: String((e as Record<string, unknown>)["sketch"]), curve: String((e as Record<string, unknown>)["curve"]) }));
  const op = p["operation"];
  const operation: { operation?: "join" | "cut" | "intersect" } = op === "join" || op === "cut" || op === "intersect" ? { operation: op } : {};
  const targets = Array.isArray(p["targets"]) ? { targets: p["targets"].map(String) } : {};
  const features = stepPicks(p, "target_features", snap);
  if (id === "solid.pipe") {
    const wall = typeof p["wall"] === "number" ? p["wall"] : null;
    return { kind: "pipe", path, diameter: `${p["diameter"]} mm`, hollow: wall !== null, wall: wall === null ? "" : `${wall} mm`, ...operation, ...targets, ...features };
  }
  const o = p["orientation"];
  return {
    kind: "sweep",
    sketch: typeof p["sketch"] === "string" ? p["sketch"] : null,
    ...regionsOf(p, snap),
    path,
    orientation: o === "parallel" ? "parallel" : Array.isArray(o) ? "direction" : "perpendicular",
    ...(Array.isArray(o) && o.length === 3 ? { direction: [Number(o[0]), Number(o[1]), Number(o[2])] as [number, number, number] } : {}),
    ...(typeof p["twist"] === "number" ? { twist: `${p["twist"]} deg` } : typeof p["twist"] === "string" ? { twist: p["twist"] } : {}),
    ...operation,
    ...targets,
    ...features,
  };
}

/** The dialog a sketch command is made in (the modify commands that open one, sketch_modify_ui.rs, and Intersect), with
 *  the values the call sends as the dialog would show them; null for a command that is a drawing tool. */
function sketchDialogOf(command: string, p: Record<string, unknown>): Dialog | null {
  const mm = (v: unknown) => `${typeof v === "number" ? v : 0} mm`;
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const idOrNull = (v: unknown) => (typeof v === "string" ? v : null);
  switch (command) {
    case "sketch.insert_svg":
    case "sketch.insert_dxf": {
      const format = command === "sketch.insert_dxf" ? "dxf" : "svg";
      const at = isXY(p["at"]) ? p["at"] : [0, 0];
      const plane = planeLabel(p["plane"], "keep");
      return {
        ...openingInsert(`${typeof p["name"] === "string" ? p["name"] : "Drawing"}.${format}`),
        format,
        plane: null,
        planeLabel: plane,
        align: p["align"] === "center" ? "center" : "origin",
        x: String(at[0]),
        y: String(at[1]),
        scale: fieldText(p["scale"], "", "1").trim(),
        angle: fieldText(p["angle"], "", "0").trim(),
        simplify: fieldText(p["simplify"], "", "0").trim(),
      };
    }
    case "sketch.offset":
      return {
        kind: "offset",
        curves: ids(p["curves"]),
        mode: p["symmetric"] === true ? "symmetric" : typeof p["distance2"] === "number" ? "two" : "one",
        distance: mm(p["distance"]),
        distance2: mm(p["distance2"] ?? p["distance"]),
        flip: p["flip"] === true,
        chain: p["chain"] !== false,
      };
    case "sketch.pattern.rectangular":
    case "sketch.pattern.circular": {
      const circular = command === "sketch.pattern.circular";
      const num = (v: unknown, d: number) => String(typeof v === "number" ? v : d);
      return {
        kind: "sketchPattern",
        command,
        entities: ids(p["entities"]),
        direction: idOrNull(p["direction"]),
        direction2: idOrNull(p["direction2"]),
        center: idOrNull(p["center"]),
        input: 0,
        count: num(p["count"], circular ? 6 : 3),
        spacing: mm(p["spacing"] ?? 20),
        count2: num(p["count2"], 1),
        spacing2: mm(p["spacing2"] ?? 20),
        angle: `${typeof p["angle"] === "number" ? p["angle"] : 360} deg`,
        centered: p["alignment"] === "center",
        centered2: p["alignment2"] === "center",
        flip: p["reversed"] === true,
        flip2: p["reversed2"] === true,
      };
    }
    case "sketch.intersect": {
      const refs = Array.isArray(p["refs"]) ? p["refs"] : [];
      return { kind: "intersect", items: refs.map((ref) => ({ ref, label: refLabel(ref) })), bodies: refs.length > 0 && refs.every((r) => r !== null && typeof r === "object" && "body" in r), projectionLink: p["projection_link"] !== false };
    }
    default:
      return null;
  }
}

/** A model reference as a dialog's chip names it: the face's role, an edge, a body. */
function refLabel(ref: unknown): string {
  if (ref === null || typeof ref !== "object") return String(ref);
  const r = ref as { face?: { role?: string; index?: number }; edge?: { role?: string; index?: number }; body?: unknown };
  if (r.face) return `face ${r.face.role ?? r.face.index ?? "?"}`;
  if (r.edge) return `edge ${r.edge.role ?? r.edge.index ?? "?"}`;
  if (r.body) return "body";
  return "geometry";
}

/** The plane a Redefine Sketch Plane panel describes (Dialogs.tsx planeDescription): an origin plane, a face, or a plane
 *  given by its frame. */
function planeLabel(plane: unknown, flip: string): string | null {
  if (plane === null || plane === undefined) return null;
  const turned = flip === "x" || flip === "y" ? `, turned about ${flip}` : "";
  if (typeof plane === "string") return plane.length === 2 ? `${plane} plane${turned}` : `a construction plane${turned}`;
  if (typeof plane === "object" && "face" in plane) return `face ${(plane as { face: { role?: string } }).face.role ?? "?"}`;
  return `a fixed plane${turned}`;
}

/** Where a person points to pick what a call names in the model, as the design stood before it (`before`, with every
 *  mesh drawn so far): a face at its centre, an edge at its midpoint, a body at the middle of its bounds, and an
 *  extrude's region picked by a point at that point on its sketch. A Create Sketch or Redefine Sketch Plane on a face,
 *  Project and Intersect, an extrude's regions and target bodies, a fillet's edges, a combine's target and tools, a construction plane's base, axis and point. A
 *  reference no body answers is left out: the pointer does not go where nothing is drawn. */
export function picksOf(call: OpCall, before: Snapshot, meshes: ReadonlyMap<string, DisplayTessellation>): V3[] {
  const v3 = (v: readonly number[]): V3 => [v[0]!, v[1]!, v[2]!];
  const part = (kind: "faces" | "edges", ref: { step?: unknown; role?: unknown; index?: unknown }): V3 | null => {
    const want = typeof ref.role === "string" && typeof ref.step === "string" ? roleParts(ref.step, ref.role) : null;
    // Exactly the parts the reference names, else the same parts on a face a later step split (`top#2`).
    for (const loose of [false, true]) {
      for (const b of before.bodies) {
        const k = b[kind].findIndex((x) => {
          if (x.ref === null) return false;
          if (!want) return x.ref.step === ref.step && x.ref.index === ref.index;
          return x.ref.role !== undefined && sameParts(want, roleParts(x.ref.step, x.ref.role), loose);
        });
        const m = k >= 0 ? meshes.get(b.meshId) : undefined;
        const at = m ? (kind === "faces" ? m.faces[k]?.center : m.edges[k]?.midpoint) : undefined;
        if (at) return v3(at);
      }
    }
    return null;
  };
  const middle = (b: BodyView | undefined): V3 | null => {
    const m = b ? meshes.get(b.meshId) : undefined;
    if (!m || m.positions.length < 3) return null;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < m.positions.length; i++) {
      lo[i % 3] = Math.min(lo[i % 3]!, m.positions[i]!);
      hi[i % 3] = Math.max(hi[i % 3]!, m.positions[i]!);
    }
    return [0, 1, 2].map((i) => (lo[i]! + hi[i]!) / 2) as V3;
  };
  const at = (ref: unknown): V3 | null => {
    // A construction plane, by step id or name: the middle of the face it covers, else its origin.
    if (typeof ref === "string") {
      const axis = (before.axes ?? []).find((q) => q.id === ref || q.name === ref);
      if (axis) return v3(axis.origin);
      const plane = (before.planes ?? []).find((q) => q.id === ref) ?? (before.planes ?? []).find((q) => q.name === ref);
      if (!plane) return null;
      const [x0, y0, x1, y1] = plane.face ?? [0, 0, 0, 0];
      return v3(toWorld(plane.frame, [(x0 + x1) / 2, (y0 + y1) / 2]));
    }
    if (ref === null || typeof ref !== "object") return null;
    const r = ref as Record<string, unknown>;
    const o = (v: unknown) => (v !== null && typeof v === "object" ? (v as Record<string, unknown>) : {});
    if ("face" in r) return part("faces", o(r["face"]));
    if ("edge" in r) return part("edges", o(r["edge"]));
    if ("body" in r) return middle(bodyBuiltBy(before, o(r["body"])["step"]));
    // Construction geometry under its key: an axis and a plane at their points, a point where it is.
    if (typeof r["plane"] === "string" || typeof r["axis"] === "string") return at(r["plane"] ?? r["axis"]);
    if (typeof r["construct_point"] === "string") {
      const point = (before.points ?? []).find((q) => q.id === r["construct_point"] || q.name === r["construct_point"]);
      return point ? v3(point.at) : null;
    }
    if ("vertex" in r) {
      const want = o(r["vertex"]);
      const v = before.bodies.flatMap((b) => b.vertices ?? []).find((x) => x.ref?.step === want["step"] && x.ref?.role === want["role"]);
      return v ? v3(v.point) : null;
    }
    // A sketch's line or point, as a construction plane's axis or the point it goes through.
    if (typeof r["sketch"] === "string") {
      const sk = sketchOf(before, r["sketch"]);
      if (!sk) return null;
      if (typeof r["curve"] === "string") return curveMiddle(sk, r["curve"]);
      const pt = sk.points.find((q) => q.id === r["point"]);
      return pt ? v3(toWorld(sk.frame, [pt.pos[0], pt.pos[1]])) : null;
    }
    if ("step" in r) return part("edges", r); // a fillet names its edges bare
    return null;
  };
  const named = (name: unknown) => middle(before.bodies.find((b) => b.name === name));
  const out: (V3 | null)[] = [];
  const p = ("params" in call ? call.params ?? {} : {}) as Record<string, unknown>;
  switch (call.op) {
    case "sketch.create":
      out.push(at(p["plane"]));
      break;
    case "execute":
      if (call.id === "sketch.redefine") out.push(at(p["plane"]));
      // A construction plane's inputs, in the order its dialog asks for them.
      if (isPlaneCommand(call.id)) out.push(at(p["base"]), at(p["axis"]), at(p["through"]), at(p["pivot"]));
      if (isDatumCommand(call.id) || isAutoCommand(call.id)) for (const ref of constructionRefs(call.id, p)) out.push(at(ref));
      if (call.id === "solid.chamfer") for (const e of Array.isArray(p["edges"]) ? p["edges"] : []) out.push(at(e));
      // Thicken's surface body and its targets, picked in the model as Combine's bodies are.
      if (call.id === "surface.thicken") for (const b of [...(Array.isArray(p["bodies"]) ? p["bodies"] : []), ...(Array.isArray(p["targets"]) ? p["targets"] : [])]) out.push(named(b));
      // The round wall a thread runs on; the bodies a coil or a basic solid is applied to.
      if (call.id === "solid.thread") out.push(at({ face: p["face"] }));
      // Where a hole is drilled: its point on a face, or the points of its sketch.
      if (call.id === "solid.hole") {
        const q = p["position"], sk = typeof p["sketch"] === "string" ? sketchOf(before, p["sketch"]) : null;
        if (Array.isArray(q) && q.length === 3 && q.every((x) => typeof x === "number")) out.push(v3(q));
        const only = Array.isArray(p["points"]) ? p["points"] : null;
        const sites = only ?? (sk ? sketchHolePoints(asModel(sk)) : []);
        for (const pt of sk?.points ?? []) if (sites.includes(pt.id)) out.push(v3(toWorld(sk!.frame, [pt.pos[0], pt.pos[1]])));
      }
      // The regions an emboss raises and the curves an engrave follows, then the face they go on.
      if (call.id === "solid.emboss" || call.id === "solid.engrave") {
        const sk = sketchOf(before, p["sketch"]);
        for (const pick of Array.isArray(p["profiles"]) ? p["profiles"] : []) {
          const pt = o2(pick)["point"];
          if (sk && isXY(pt)) out.push(v3(toWorld(sk.frame, [pt[0], pt[1]])));
        }
        for (const c of Array.isArray(p["curves"]) ? p["curves"] : []) out.push(sk ? curveMiddle(sk, String(c)) : null);
        out.push(at({ face: p["face"] }));
      }
      if (call.id === "solid.remove") for (const b of Array.isArray(p["bodies"]) ? p["bodies"] : []) out.push(named(b));
      if (call.id === "mesh.convert") out.push(named(p["body"]));
      // The two bodies a requirement or an intended contact is about.
      if (call.id.startsWith("requirement.") || call.id.startsWith("assembly.intended_contact.")) for (const b of [p["a"], p["b"]]) if (b !== undefined) out.push(named(b));
      // Where a canvas or a decal is placed: the point clicked, else the face it goes on.
      if (call.id === "canvas.insert" || call.id === "canvas.decal") {
        const on = call.id === "canvas.decal" ? p["face"] : p["plane"];
        const spot = [p["at"], on, o2(on)["face"]].find((q): q is number[] => Array.isArray(q) && q.length === 3 && q.every((x) => typeof x === "number"));
        out.push(spot ? v3(spot) : at(on));
      }
      // The two points a canvas is calibrated or straightened by, and the regions traced on it.
      if (call.id === "canvas.calibrate" || call.id === "canvas.straighten" || call.id === "canvas.to_sketch") {
        const v = canvasNamed(before, p["canvas"]);
        const pts = call.id === "canvas.to_sketch" ? tracedAt(p) : [p["a"], p["b"]].filter(isXY);
        if (v) for (const q of pts) out.push(v3(toWorld(v.frame, q)));
      }
      // The body split, then the planes, faces, bodies or curves that cut it.
      if (call.id === "solid.split_body") {
        out.push(named(p["body"]));
        for (const plane of Array.isArray(p["trim_planes"]) ? p["trim_planes"] : [p["plane"]]) out.push(at(plane));
        const tool = o2(p["tool"]), sketch = sketchOf(before, p["sketch"]);
        out.push(typeof tool["body"] === "string" ? named(tool["body"]) : at({ face: p["tool"] }));
        for (const f of Array.isArray(p["tool_faces"]) ? p["tool_faces"] : []) out.push(at({ face: f }));
        for (const b of Array.isArray(p["tool_bodies"]) ? p["tool_bodies"] : []) out.push(named(b));
        if (sketch) for (const c of Array.isArray(p["curves"]) ? p["curves"] : [p["line"]]) out.push(curveMiddle(sketch, String(c)));
      }
      // The faces a shell opens, or the body it hollows without an opening.
      if (call.id === "solid.shell") for (const f of Array.isArray(p["faces"]) && p["faces"].length ? p["faces"].map((face) => at({ face })) : [named(p["body"])]) out.push(f);
      if (call.id === "solid.coil" || isPrimitive(call.id)) for (const t of Array.isArray(p["targets"]) ? p["targets"] : []) out.push(named(t));
      // The curves a rib or a web stands along, each at its middle.
      if (call.id === "solid.rib" || call.id === "solid.web") {
        const sk = sketchOf(before, p["sketch"]);
        for (const c of Array.isArray(p["curves"]) ? p["curves"] : []) out.push(sk ? curveMiddle(sk, String(c)) : null);
      }
      // A pipe's or a sweep's path curves, each at its middle, then its target bodies.
      if (call.id === "solid.pipe" || call.id === "solid.sweep") {
        const home = sketchOf(before, p["path_sketch"]);
        const entries: unknown[] = Array.isArray(p["path"]) ? p["path"] : typeof p["path"] === "string" ? [p["path"]] : [];
        for (const e of entries) {
          const sk = typeof e === "string" ? home : sketchOf(before, o2(e)["sketch"]);
          out.push(sk ? curveMiddle(sk, typeof e === "string" ? e : String(o2(e)["curve"])) : null);
        }
        for (const t of Array.isArray(p["targets"]) ? p["targets"] : []) out.push(named(t));
      }
      // A pattern's bodies or faces, then the edge or face its copies turn about.
      if (hasPatternDialog(call.id)) {
        for (const b of Array.isArray(p["bodies"]) ? p["bodies"] : []) out.push(named(b));
        for (const face of Array.isArray(p["faces"]) ? p["faces"] : []) out.push(at({ face }));
        out.push(at(p["axis"]));
      }
      // A move's or a mirror's bodies, then the edge or face it turns about or mirrors in.
      if (call.id === "solid.move" || call.id === "solid.mirror") {
        for (const b of Array.isArray(p["bodies"]) ? p["bodies"] : []) out.push(named(b));
        out.push(at(p["about"]), at(p["plane"]));
      }
      break;
    case "sketch.edit":
      if (call.command === "sketch.insert_svg" || call.command === "sketch.insert_dxf") out.push(at(p["plane"]));
      if (call.command === "sketch.project" || call.command === "sketch.intersect") for (const r of Array.isArray(p["refs"]) ? p["refs"] : []) out.push(at(r));
      break;
    case "solid.extrude": {
      const sketch = sketchOf(before, p["sketch"]);
      for (const pick of Array.isArray(p["profiles"]) ? p["profiles"] : []) {
        const pt = o2(pick)["point"];
        if (sketch && isXY(pt)) out.push(v3(toWorld(sketch.frame, [pt[0], pt[1]])));
      }
      for (const t of Array.isArray(p["targets"]) ? p["targets"] : []) out.push(named(t));
      break;
    }
    case "solid.fillet":
      for (const e of Array.isArray(p["edges"]) ? p["edges"] : []) out.push(at(e));
      for (const face of Array.isArray(p["faces"]) ? p["faces"] : []) out.push(at({ face }));
      break;
    case "solid.combine":
      out.push(named(p["target"]));
      for (const t of Array.isArray(p["tools"]) ? p["tools"] : []) out.push(named(t));
      break;
  }
  return out.filter((x): x is V3 => x !== null);
}

const v3of = (v: readonly number[]): V3 => [v[0]!, v[1]!, v[2]!];

/** The middle of a sketch's curve or 3D wire, in world coordinates. */
function curveMiddle(sk: SketchView, id: string): V3 | null {
  const w = (sk.wires ?? []).find((x) => x.id === id);
  if (w) return w.pts.length ? ([...w.pts[Math.floor(w.pts.length / 2)]!] as V3) : null;
  const c = sk.curves.find((x) => x.id === id);
  if (!c) return null;
  const pts = curvePolyline(sk, c);
  const mid = pts[Math.floor(pts.length / 2)];
  return mid ? v3of(toWorld(sk.frame, mid)) : null;
}

/** The body a step built, as it stands now: the body that step made, else the one a later step (a combine, a fillet)
 *  carried its faces or edges into, as the runtime follows a `{body: {step}}` reference by the body's name (projectedGeometry.ts). */
function bodyBuiltBy(before: Snapshot, step: unknown): BodyView | undefined {
  if (typeof step !== "string") return undefined;
  const from = (x: { ref: { step: string; role?: string } | null }) => x.ref !== null && (x.ref.step === step || (x.ref.role ?? "").split("|").some((r) => r.startsWith(`${step}:`)));
  return before.bodies.find((b) => b.step === step) ?? before.bodies.find((b) => b.faces.some(from) || b.edges.some(from));
}

/** A role's parts, each named with the step it comes from: an extrude's own edge `side:l1|side:l2` and the same edge as a
 *  later combine names it, `<extrude>:side:l1|<extrude>:side:l2`, give the same parts. */
function roleParts(step: string, role: string): string[] {
  return role.split("|").map((r) => (/^[0-9A-Z]{26}:/.test(r) ? r : `${step}:${r}`)).sort();
}

/** Whether two roles name the same parts; `loose` also takes a piece of a split face (`top#2`) for the face. */
function sameParts(a: readonly string[], b: readonly string[], loose: boolean): boolean {
  const norm = (x: string) => (loose ? x.replace(/#\d+$/, "") : x);
  return a.length === b.length && a.every((x, i) => norm(x) === norm(b[i]!));
}

const o2 = (v: unknown) => (v !== null && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** The sketch an extrude takes: the one it names (step id or name), else the last one made. */
function sketchOf(before: Snapshot, key: unknown): SketchView | null {
  const made = before.steps.filter((s) => s.command === "sketch.create");
  const id = key === undefined ? made.at(-1)?.stepId : (made.find((s) => s.stepId === key || s.params["name"] === key)?.stepId ?? key);
  return before.sketches.find((s) => s.stepId === id) ?? null;
}

/** The points a sketch command's parameters place, in sketch coordinates and in the order a person clicks them: every
 *  [x, y] and every point id of the sketch, through lists (a line's `points`) and nested parameters, in key order; then
 *  a click for a size typed beside them (a radius, a slot's width). */
export function clicksOf(command: string, params: Record<string, unknown>, sketch: SketchView): [number, number][] {
  const points = new Map(sketch.points.map((p) => [p.id, p.pos] as const));
  const out: [number, number][] = [];
  const pointOf = (v: unknown): [number, number] | null => {
    if (isXY(v)) return [v[0], v[1]];
    if (typeof v !== "string") return null;
    const p = points.get(v);
    if (p) return [p[0], p[1]];
    // A snapped point (sketchops.ts pointArg): "on:<curve>:x,y" and "x:<a>+<b>:x,y" say where, "mid:<line>" is the
    // middle of that line.
    const at = /^(?:on|x):[^:]+:(-?[\d.e+-]+),(-?[\d.e+-]+)$/.exec(v);
    if (at) {
      const xy: [number, number] = [Number(at[1]), Number(at[2])];
      return isXY(xy) ? xy : null;
    }
    if (v.startsWith("mid:")) {
      const line = sketch.curves.find((c) => c.id === v.slice(4) && c.type === "line") as { start: string; end: string } | undefined;
      const a = line && points.get(line.start), b = line && points.get(line.end);
      if (a && b) return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    }
    return null;
  };
  const walk = (o: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(o)) {
      if (k === "sketch") continue;
      const p = pointOf(v);
      if (p) {
        out.push(p);
        continue;
      }
      if (Array.isArray(v)) {
        for (const x of v) {
          const q = pointOf(x);
          if (q) out.push(q);
        }
      } else if (v !== null && typeof v === "object") walk(v as Record<string, unknown>);
    }
    // The click that sets a size typed beside the points: a radius on the circle (a polygon's at its first corner, 90°
    // unless `angle` says), a slot's width beside the middle of its two points.
    const c = pointOf(o["center"]);
    const r = typeof o["radius"] === "number" ? o["radius"] : typeof o["diameter"] === "number" ? o["diameter"] / 2 : null;
    if (c && r !== null) {
      const a = "sides" in o || "angle" in o || /polygon/.test(command) ? ((typeof o["angle"] === "number" ? o["angle"] : 90) * Math.PI) / 180 : 0;
      out.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
    }
    // An ellipse's minor radius typed beside its axes: on the minor axis, a quarter turn from the major axis's end.
    const major = pointOf(o["major"]);
    if (c && major && typeof o["minor_radius"] === "number") {
      const d = Math.hypot(major[0] - c[0], major[1] - c[1]) || 1;
      out.push([c[0] - ((major[1] - c[1]) / d) * o["minor_radius"], c[1] + ((major[0] - c[0]) / d) * o["minor_radius"]]);
    }
    // A slot's two arc centres: p0 and p1 (centre to centre), or the centre and one end mirrored (centre point).
    const end = pointOf(o["end"]);
    const p0 = pointOf(o["p0"]) ?? (c && end ? ([2 * c[0] - end[0], 2 * c[1] - end[1]] as [number, number]) : null), p1 = pointOf(o["p1"]) ?? end;
    if (p0 && p1 && typeof o["width"] === "number") {
      const d = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1;
      const h = o["width"] / 2;
      out.push([(p0[0] + p1[0]) / 2 - ((p1[1] - p0[1]) / d) * h, (p0[1] + p1[1]) / 2 + ((p1[0] - p0[0]) / d) * h]);
    }
  };
  walk(params);
  return out;
}

const isXY = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number" && Number.isFinite(x));
