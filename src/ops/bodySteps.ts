// The commands that work finished bodies over, and make one from others: solid.offset_face, solid.transform_face,
// solid.replace_face, face.delete, solid.split_face, body.repair, solid.scale, solid.align, solid.bounding_solid,
// solid.boundary_fill, solid.solid_sweep and solid.vertex_chamfer (src/ops/commands/bodySteps.ts defines them; upstream
// crates/engine/src/cmd/features.rs, features_more.rs, solid_sweep.rs and browser.rs at
// ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// Each lands a step of its own. What such a step names is told by this table alone: the bodies, which its entry records by
// the step that made each (`decided`, under the key the call names them by), the faces, edges, corners and planes, which
// stand in its params by step and role, and its sketches. cadops.ts checks and records them by it, and replay.ts reads off
// it what the step waits for and which bodies it changes.

import { PLANE_ROLE, type EntityRef, type FoldedStep } from "../log/document.js";
import type { Vec3 } from "../kernel/types.js";
import { alignHowError, SIDE_WORDS } from "./align.js";
import { isEdgeRef } from "./edgeRefs.js";
import { parseMirrorPlane } from "./bodyMotion.js";
import { PLACE_MARK } from "./roles.js";
import { parseFaceRef } from "./sketchplane.js";

interface BodyStepKind {
  /** What the timeline calls it (upstream's feature kinds). */
  readonly label: string;
  /** The keys that name bodies, each a name or a list of them. */
  readonly bodies?: readonly string[];
  /** The keys that hold a face or a list of them, a plane, or a place picked on the model (`{vertex}`, `{edge}`, `{face}`
   *  or `{plane}`). */
  readonly faces?: readonly string[];
  readonly planes?: readonly string[];
  readonly picks?: readonly string[];
  /** The keys that hold a list of corners. */
  readonly corners?: readonly string[];
  /** Whether it makes a body of its own, which `name` names, or with an `operation` joins it to others, cuts it from them or
   *  keeps what they share with it (`targets`); else it changes the bodies it names, or whose faces it does. */
  readonly makes?: true;
}

export const BODY_STEPS: ReadonlyMap<string, BodyStepKind> = new Map<string, BodyStepKind>([
  ["solid.offset_face", { label: "OffsetFace", faces: ["faces"] }],
  ["solid.transform_face", { label: "TransformFace", faces: ["face"] }],
  ["solid.replace_face", { label: "ReplaceFace", faces: ["faces", "target_face"], planes: ["target"] }],
  ["face.delete", { label: "DeleteFace", faces: ["faces"] }],
  ["solid.split_face", { label: "SplitFace", faces: ["faces", "tool"], planes: ["plane"] }],
  ["body.repair", { label: "RepairBody", bodies: ["body"] }],
  ["solid.scale", { label: "Scale", bodies: ["bodies"], picks: ["about"] }],
  ["solid.align", { label: "Align", bodies: ["bodies"], picks: ["from", "to"] }],
  ["solid.bounding_solid", { label: "BoundingSolid", bodies: ["bodies"], makes: true }],
  ["solid.boundary_fill", { label: "BoundaryFill", bodies: ["tools"], planes: ["planes"], makes: true }],
  ["solid.vertex_chamfer", { label: "VertexChamfer", corners: ["vertices"] }],
  ["solid.solid_sweep", { label: "SolidSweep", bodies: ["tool"], makes: true }],
]);

/** One face, edge, corner or construction plane a step names, and the pointer to it in its params. */
export interface BodyStepRef {
  readonly path: string;
  readonly kind: "face" | "edge" | "vertex" | "plane";
  readonly ref: EntityRef;
}

type Params = Readonly<Record<string, unknown>>;

/** Every face, edge, corner and construction plane a step of BODY_STEPS names, in the order of its params' keys. */
export function bodyStepRefs(command: string, p: Params): BodyStepRef[] {
  const kind = BODY_STEPS.get(command), out: BodyStepRef[] = [];
  if (!kind) return out;
  const plane = (path: string, v: unknown) => {
    const read = parseMirrorPlane(v);
    if (read && "plane" in read) out.push({ path, kind: "plane", ref: read.plane });
    if (read && "face" in read) out.push({ path: `${path}/face`, kind: "face", ref: read.face });
  };
  const face = (path: string, v: unknown) => {
    const ref = parseFaceRef(v);
    if (ref) out.push({ path, kind: "face", ref });
  };
  for (const k of kind.faces ?? []) Array.isArray(p[k]) ? p[k].forEach((v, i) => face(`/${k}/${i}`, v)) : face(`/${k}`, p[k]);
  for (const k of kind.planes ?? []) {
    if (Array.isArray(p[k])) p[k].forEach((v, i) => plane(`/${k}/${i}`, v));
    else if (p[k] !== undefined) plane(`/${k}`, p[k]);
  }
  for (const k of kind.corners ?? []) if (Array.isArray(p[k])) p[k].forEach((v, i) => isEdgeRef(v) && out.push({ path: `/${k}/${i}`, kind: "vertex", ref: { ...v } }));
  for (const k of kind.picks ?? []) {
    const v = p[k] as Params | null | undefined;
    if (v === null || typeof v !== "object" || Array.isArray(v)) continue;
    if ("face" in v) face(`/${k}/face`, v["face"]);
    if ("plane" in v) plane(`/${k}/plane`, v["plane"]);
    for (const e of ["edge", "vertex"] as const) if (isEdgeRef(v[e])) out.push({ path: `/${k}/${e}`, kind: e, ref: { ...(v[e] as EntityRef) } });
  }
  return out;
}

/** `p` with what stands at `path` (BodyStepRef.path) replaced by `ref`: a construction plane by its step id, and a face that
 *  takes a plane's place as `{face}`. */
export function withBodyStepRef(p: Params, path: string, ref: EntityRef, was: BodyStepRef["kind"]): Record<string, unknown> {
  return withValueAt(p, path, ref.role === PLANE_ROLE ? ref.step : was === "plane" ? { face: ref } : ref);
}

/** `p` with `value` at a pointer. */
export function withValueAt(p: Params, path: string, value: unknown): Record<string, unknown> {
  const keys = path.split("/").slice(1);
  const put = (v: unknown, at: number): unknown => {
    if (at === keys.length) return value;
    if (Array.isArray(v)) return v.map((x, i) => (i === Number(keys[at]) ? put(x, at + 1) : x));
    return { ...(v as Params), [keys[at]!]: put((v as Params)[keys[at]!], at + 1) };
  };
  return put(p, 0) as Record<string, unknown>;
}

/** The bodies a step names, by key, each with its pointer. */
export function bodyStepBodies(command: string, p: Params): { readonly key: string; readonly path: string; readonly name: string }[] {
  const keys = [...(BODY_STEPS.get(command)?.bodies ?? []), ...(BODY_STEPS.get(command)?.makes ? ["targets"] : [])];
  return keys.flatMap((key) => {
    const v = p[key];
    return Array.isArray(v) ? v.map((name, i) => ({ key, path: `/${key}/${i}`, name: String(name) })) : typeof v === "string" ? [{ key, path: `/${key}`, name: v }] : [];
  });
}

/** The makers of the bodies a step's entry recorded, all keys together, or those under `key`. */
export function bodyStepMakers(step: Pick<FoldedStep, "command" | "decided">, key?: string): string[] {
  const keys = key === undefined ? [...(BODY_STEPS.get(step.command)?.bodies ?? []), "targets"] : [key];
  return keys.flatMap((k) => [step.decided?.[k]].flat()).filter((x): x is string => typeof x === "string");
}

/** The sketches a step names, each with its pointer: its own, its path's, and those of the places it picks. */
export function bodyStepSketches(command: string, p: Params): { readonly path: string; readonly id: string }[] {
  const own = ["sketch", "path_sketch"].map((k) => [`/${k}`, p[k]] as const);
  const picked = (BODY_STEPS.get(command)?.picks ?? []).map((k) => [`/${k}/sketch`, (p[k] as Params | null | undefined)?.["sketch"]] as const);
  return [...own, ...picked].flatMap(([path, id]) => (typeof id === "string" ? [{ path, id }] : []));
}

/** Whether a step makes a body of its own (a tool joined to others, cut from them or kept to what they share makes none). */
export const bodyStepMakes = (command: string, p: Params): boolean => BODY_STEPS.get(command)?.makes === true && (p["operation"] ?? "new") === "new";

/** How many bodies such a step makes of its own: one for each cell of a fill. */
export const bodyStepCount = (command: string, p: Params): number => (command === "solid.boundary_fill" && Array.isArray(p["cells"]) ? p["cells"].length : 1);

/** Who the bodies are that a step makes: itself, and `<step>~2` and on where there are several. */
export const bodyStepMade = (step: string, command: string, p: Params): string[] => (bodyStepMakes(command, p) ? Array.from({ length: bodyStepCount(command, p) }, (_, k) => (k ? `${step}${PLACE_MARK}${k + 1}` : step)) : []);

/** The names a step gives several bodies it makes (`body_names`; a fill's cells, a pattern's copies), those it leaves out apart. */
export const givenBodyNames = (p: Params): string[] => (Array.isArray(p["body_names"]) ? p["body_names"].filter((n): n is string => typeof n === "string" && n.trim() !== "") : []);

/** The most bodies and planes a fill takes together, and cells (upstream's). */
export const MAX_FILL_TOOLS = 64;
export const MAX_CELLS = 1000;

// ---- What a call may say ----

/** What is wrong with a step's params, by the checks across keys that need no document: [pointer, expected, got]. The replay
 *  asks again, as an expression may have come to another value since. */
export function bodyStepError(command: string, p: Params): [string, string, unknown] | null {
  const given = (...keys: string[]) => keys.filter((k) => p[k] !== undefined);
  const zero = (v: unknown) => Array.isArray(v) && Math.hypot(...(v as number[])) <= 1e-12;
  if (BODY_STEPS.get(command)?.makes && !bodyStepMakes(command, p)) {
    const extra = given("name", "body_names")[0];
    if (extra) return [`/${extra}`, `absent: a ${String(p["operation"])} makes no body to name`, p[extra]];
  } else if (p["targets"] !== undefined) return ["/targets", "absent for a new body (they are what a join, cut or intersect applies to)", p["targets"]];
  const targets = (p["targets"] as string[] | undefined) ?? [];
  switch (command) {
    case "solid.boundary_fill": {
      const planes = (p["planes"] as unknown[] | undefined) ?? [], tools = p["tools"] as string[], names = givenBodyNames(p), count = bodyStepCount(command, p);
      const bad = planes.findIndex((x) => !parseMirrorPlane(x));
      if (bad >= 0) return [`/planes/${bad}`, PLANE_WORDS, planes[bad]];
      if (tools.length + planes.length > MAX_FILL_TOOLS) return ["/planes", `at most ${MAX_FILL_TOOLS} tools and planes together`, planes.length];
      const used = p["remove_tools"] === true ? targets.findIndex((t) => tools.includes(t)) : -1;
      if (used >= 0) return [`/targets/${used}`, "no tool: remove_tools takes those away", targets[used]];
      if (Array.isArray(p["body_names"]) && p["body_names"].length > count) return ["/body_names", `at most one name for each of the ${count} cells`, p["body_names"].length];
      const twice = names.findIndex((n, i) => names.indexOf(n) !== i);
      return twice >= 0 ? ["/body_names", "each name once", names[twice]] : null;
    }
    case "solid.solid_sweep": {
      const motion = (p["motion"] as string | undefined) ?? "path";
      const own: Record<string, readonly string[]> = { path: ["path_sketch", "path"], slide: ["direction", "distance"], turn: ["angle"], screw: ["angle", "pitch"] };
      const may: Record<string, readonly string[]> = { ...own, turn: ["origin", "axis", "angle"], screw: ["origin", "axis", "angle", "pitch"] };
      const lacks = own[motion]!.find((k) => p[k] === undefined);
      if (lacks) return [`/${lacks}`, { path_sketch: "the sketch the path is in", path: "the curves of the path, in order", direction: "the way of the slide", distance: "how far it slides, mm", angle: "how far it turns, degrees", pitch: "how far it rises in one turn, mm" }[lacks]!, undefined];
      const extra = ["path_sketch", "path", "direction", "distance", "origin", "axis", "angle", "pitch"].find((k) => p[k] !== undefined && !may[motion]!.includes(k));
      if (extra) return [`/${extra}`, `absent with motion ${motion}`, p[extra]];
      if (targets.includes(p["tool"] as string)) return [`/targets/${targets.indexOf(p["tool"] as string)}`, "another body: this one is the tool, which stays as it is", p["tool"]];
      for (const k of ["direction", "axis"]) if (zero(p[k])) return [`/${k}`, "a direction that is not zero", p[k]];
      for (const k of ["distance", "angle", "pitch"]) if (p[k] !== undefined && Math.abs(p[k] as number) < 1e-6) return [`/${k}`, "a number that is not zero", p[k]];
      const most = motion === "turn" ? 360 : 360 * MAX_SWEEP_TURNS;
      // A whole turn worked out by an expression may be a hair past it.
      return p["angle"] !== undefined && Math.abs(p["angle"] as number) > most * (1 + 1e-12) ? ["/angle", motion === "turn" ? "a whole turn at most (360): the tool passes through nothing new after that" : `at most ${MAX_SWEEP_TURNS} turns (${most})`, p["angle"]] : null;
    }
    case "solid.transform_face":
      if (!given("translate", "angle").length) return ["/translate", "how the face moves: `translate`, `angle`, or both", undefined];
      if (given("axis", "origin").length && p["angle"] === undefined) return ["/angle", `degrees: \`${given("axis", "origin")[0]}\` says what the face turns about`, undefined];
      return zero(p["axis"]) ? ["/axis", "a direction that is not zero", p["axis"]] : null;
    case "solid.replace_face": {
      const to = given("target", "target_face");
      if (to.length !== 1) return [`/${to[1] ?? "target"}`, "one plane to put the faces on: `target`, a plane, or `target_face`, a flat face whose plane it is", to[1] ? p[to[1]] : undefined];
      return p["target"] !== undefined && !parseMirrorPlane(p["target"]) ? ["/target", PLANE_WORDS, p["target"]] : null;
    }
    case "solid.split_face": {
      const tools = given("plane", "tool", "sketch");
      if (tools.length !== 1) return [`/${tools[1] ?? "plane"}`, "one tool to split by: `plane`, `tool` (a face, its surface carried on past its edges) or `sketch` (its curves)", tools[1] ? p[tools[1]] : undefined];
      if (p["plane"] !== undefined && !parseMirrorPlane(p["plane"])) return ["/plane", PLANE_WORDS, p["plane"]];
      const extra = p["sketch"] === undefined ? given("loops", "wires", "direction")[0] : undefined;
      if (extra) return [`/${extra}`, "absent without `sketch`", p[extra]];
      if (p["loops"] === true && p["wires"] !== undefined) return ["/loops", "absent with `wires`: a 3D curve cuts on its own", true];
      return zero(p["direction"]) ? ["/direction", "a direction that is not zero", p["direction"]] : null;
    }
    case "solid.scale": {
      const by = given("factor", "factors", "size");
      if (by.length !== 1) return [`/${by[1] ?? "factor"}`, "one of `factor` (every direction alike), `factors` (x, y and z) and `size` (the lengths it comes to)", by[1] ? p[by[1]] : undefined];
      if (given("origin", "about").length > 1) return ["/about", "absent beside origin: one point stays where it is", p["about"]];
      const factors = p["factor"] !== undefined ? [p["factor"]] : p["factors"] !== undefined ? (p["factors"] as unknown[]) : [];
      const bad = factors.findIndex((f) => !(typeof f === "number" && f > MIN_FACTOR && f < MAX_FACTOR));
      if (bad >= 0) return [p["factor"] !== undefined ? "/factor" : `/factors/${bad}`, `a factor above ${MIN_FACTOR} and below ${MAX_FACTOR}`, factors[bad]];
      const size = p["size"] as (number | null)[] | undefined;
      if (size?.every((x) => x === null)) return ["/size", "a length for one direction at least", size];
      const flat = size?.findIndex((x) => x !== null && !(x > 0)) ?? -1;
      return flat >= 0 ? [`/size/${flat}`, "a length above 0, or null for a direction that keeps its size", size![flat]] : null;
    }
    case "solid.align":
      for (const k of ["from", "to"]) {
        const v = p[k], wrong = sideError(v);
        if (wrong !== null) return [`/${k}${wrong}`, wrong ? "a direction that is not zero" : SIDE_WORDS, v];
      }
      return alignHowError(p);
    case "solid.vertex_chamfer": {
      const short = given("distance", "distance2", "distance3").find((k) => !((p[k] as number) > 0));
      return short ? [`/${short}`, "a length above 0", p[short]] : null;
    }
    case "solid.bounding_solid":
      if (given("margin", "margins").length > 1) return ["/margins", "absent beside margin: one margin for every side, or one for each", p["margins"]];
      return null;
  }
  return null;
}

/** Where in an Align's side something is wrong; null for a sound one. */
export function sideError(v: unknown): string | null {
  if (v === "origin" || isVec3(v)) return null;
  if (v === null || typeof v !== "object" || Array.isArray(v)) return "";
  const o = v as Params, kinds = ["vertex", "edge", "face", "plane", "sketch", "frame"].filter((k) => o[k] !== undefined), kind = kinds[0];
  if (kinds.length !== 1 || (o["middle"] !== undefined && kind !== "face")) return "";
  if (kind === "sketch" ? (o["point"] === undefined) === (o["curve"] === undefined) : o["point"] !== undefined || o["curve"] !== undefined) return "";
  if (kind === "plane" && !parseMirrorPlane(o["plane"])) return "";
  const zero = (x: unknown) => isVec3(x) && Math.hypot(...x) <= 1e-12;
  if (zero(o["x"])) return "/x";
  const f = o["frame"] as Params | undefined;
  return f && zero(f["z"]) ? "/frame/z" : f && zero(f["x"]) ? "/frame/x" : null;
}

export const PLANE_WORDS = "XY, XZ, YZ, {origin, normal}, {origin, x_dir, y_dir}, a construction plane (its step id or name) or {face: {step, role}} (a flat face)";

/** Upstream's bound of a screw's turns (solid.solid_sweep; its kernel's own). */
export const MAX_SWEEP_TURNS = 100;

/** Upstream's bounds of a scale factor. */
export const MIN_FACTOR = 1e-9;
export const MAX_FACTOR = 1e6;

/** Upstream's default and bound of body.repair's `gap` (mm). */
export const DEFAULT_REPAIR_GAP = 0.2;
export const MAX_REPAIR_GAP = 1;

export const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x));
