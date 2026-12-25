// Adapted from solidcraft apps/solidcraft-cli/src/recipe.rs and apps/solidcraft-cli/src/oracle.rs at
// 578451de9388ba33580966cf0a486fdaa17e9eee (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// The oracle-case recipe translator (porting guide §10): upstream's rules for turning a case's recipe.json into
// commands (recipe.rs:8-163 and to_script at 286-312), then the commands run through PilotCadOps.execute as an agent
// would, and the measured totals compared with expected.json as upstream's oracle runner does (oracle.rs:140-170).
//
// Two stages, kept apart so the upstream rules stay recognisable: `toScript` writes upstream's own script (command ids
// and params as upstream's CLI sends them), and `runScript` sends each step to NuoCAD, after `adapt` rewrites what
// NuoCAD names differently. Every rewrite in `adapt` is a known gap, listed in DIALECT with who closes it.

import type { Meta, OpResult, PilotCadOps } from "../../src/ops/cadops.js";
import type { Measures } from "../../src/kernel/types.js";

type Json = unknown;
type Obj = Record<string, Json>;

/** One command of upstream's script. */
export interface Step {
  readonly command: string;
  readonly params: Obj;
}

/** A recipe the translator cannot express: a feature op or a sketch entity its rules do not cover (upstream's
 *  `Err("recipe: … is not supported yet")`). */
export class RecipeUnsupported extends Error {}

const obj = (v: Json): Obj => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: Json): Json[] => (Array.isArray(v) ? v : []);

/** recipe.rs plane_param: an origin plane by name when the recipe's frame is that plane's, else the frame. */
function planeParam(pl: Obj): Json {
  const r = typeof pl["ref"] === "string" ? pl["ref"].toUpperCase() : "";
  const origin = pl["origin"];
  const originZero = !Array.isArray(origin) || origin.every((x) => Math.abs(Number(x) || 0) < 1e-12);
  const std: Record<string, [number[], number[]]> = { XY: [[1, 0, 0], [0, 1, 0]], XZ: [[1, 0, 0], [0, 0, -1]], YZ: [[0, 1, 0], [0, 0, 1]] };
  const axesMatch = (k: string, want: number[]) => Array.isArray(pl[k]) && (pl[k] as Json[]).every((x, i) => Math.abs(Number(x) - want[i]!) < 1e-9);
  const s = std[r];
  if (s && originZero && axesMatch("x_dir", s[0]) && axesMatch("y_dir", s[1])) return r;
  return { origin: origin ?? [0, 0, 0], x_dir: pl["x_dir"], y_dir: pl["y_dir"] };
}

/** recipe.rs parg: the shared point's reference if any, else its coordinates. */
function parg(p: Json): Json {
  if (p === undefined) return null;
  const o = obj(p);
  if (typeof o["ref"] === "string") return o["ref"];
  if (o["at"] !== undefined) return o["at"];
  return p;
}

/** recipe.rs constraint_cmd: a recipe constraint `{type, refs}` as a constraint command. */
function constraintStep(c: Obj): Step {
  const ty = String(c["type"] ?? "").toLowerCase();
  const r = arr(c["refs"]);
  const at = (i: number): Json => r[i] ?? null;
  const isPoint = (v: Json) => typeof v === "string" && (v.includes(".") || v === "origin" || v.startsWith("p"));
  const step = (command: string, params: Obj): Step => ({ command, params });
  switch (ty) {
    case "horizontal":
    case "vertical":
      return r.length >= 2 ? step("sketch.constraint.horizontal_vertical", { points: [at(0), at(1)], mode: ty }) : step("sketch.constraint.horizontal_vertical", { line: at(0), mode: ty });
    case "horizontal_points": return step("sketch.constraint.horizontal_vertical", { points: [at(0), at(1)], mode: "horizontal" });
    case "vertical_points": return step("sketch.constraint.horizontal_vertical", { points: [at(0), at(1)], mode: "vertical" });
    case "coincident":
    case "point_on_curve": // the point goes first
      return isPoint(at(0)) ? step("sketch.constraint.coincident", { a: at(0), b: at(1) }) : step("sketch.constraint.coincident", { a: at(1), b: at(0) });
    case "midpoint":
      return isPoint(at(0)) ? step("sketch.constraint.midpoint", { point: at(0), line: at(1) }) : step("sketch.constraint.midpoint", { point: at(1), line: at(0) });
    case "symmetric":
    case "symmetry": return step("sketch.constraint.symmetry", { a: at(0), b: at(1), line: at(2) });
    case "fix": return step("sketch.constraint.fix", { entity: at(0), fixed: true });
    case "tangent":
    case "equal":
    case "parallel":
    case "perpendicular":
    case "concentric":
    case "collinear": return step(`sketch.constraint.${ty}`, { a: at(0), b: at(1) });
    default: throw new RecipeUnsupported(`recipe: constraint \`${ty}\` is not supported yet`);
  }
}

/** recipe.rs sketch_cmds: sketch.create, one command per entity, the constraints, the dimensions, sketch.finish. */
function sketchSteps(f: Obj, out: Step[]): void {
  const p: Obj = { plane: planeParam(obj(f["plane"])) };
  if (f["name"] !== undefined) p["name"] = f["name"];
  out.push({ command: "sketch.create", params: p });
  for (const e of arr(f["entities"]).map(obj)) {
    const id = e["id"] ?? null;
    const construction = e["construction"] ?? false;
    switch (e["type"]) {
      case "line": out.push({ command: "sketch.line", params: { points: [parg(e["start"]), parg(e["end"])], ids: [id], construction } }); break;
      case "circle": out.push({ command: "sketch.circle.center", params: { center: parg(e["center"]), radius: e["radius"], id, construction } }); break;
      case "arc_three_point": out.push({ command: "sketch.arc.three_point", params: { start: parg(e["start"]), end: parg(e["end"]), through: e["mid"] ?? e["through"], id } }); break;
      case "arc_center_start_sweep": out.push({ command: "sketch.arc.center_point", params: { center: parg(e["center"]), start: parg(e["start"]), sweep: e["sweep_deg"] ?? e["sweep"], id } }); break;
      case "arc":
        out.push(e["center"] !== undefined
          ? { command: "sketch.arc.center_point", params: { center: parg(e["center"]), start: parg(e["start"]), end: parg(e["end"]), id } }
          : { command: "sketch.arc.three_point", params: { start: parg(e["start"]), end: parg(e["end"]), through: parg(e["through"] ?? e["mid"]), id } });
        break;
      case "point": out.push({ command: "sketch.point", params: { point: parg(e["at"] !== undefined ? { at: e["at"] } : e), id } }); break;
      case undefined: throw new RecipeUnsupported("recipe: sketch entity without type");
      default: throw new RecipeUnsupported(`recipe: sketch entity type \`${String(e["type"])}\` is not supported yet`);
    }
  }
  for (const c of arr(f["constraints"]).map(obj)) out.push(constraintStep(c));
  for (const d of arr(f["dimensions"]).map(obj)) {
    const p: Obj = { entities: d["refs"] ?? d["entities"], type: d["type"], value: d["value"] };
    for (const k of ["orientation", "text_at"]) if (d[k] !== undefined) p[k] = d[k];
    out.push({ command: "sketch.dimension", params: p });
  }
  out.push({ command: "sketch.finish", params: {} });
}

/** recipe.rs profiles_of / profile_sketch. */
const profilesOf = (f: Obj): Json => f["profiles"] ?? (f["profile"] !== undefined ? [f["profile"]] : "all");
const profileSketch = (f: Obj): Json => obj(arr(profilesOf(f))[0])["sketch"] ?? f["sketch"] ?? null;

/** recipe.rs extent: the extent keys of an extrude. */
function extent(f: Obj, p: Obj): void {
  const e = obj(f["extent"]);
  const ty = typeof e["type"] === "string" ? e["type"] : "distance";
  const dist = e["distance"] ?? f["distance"] ?? null;
  if (ty === "symmetric") {
    p["direction"] = "symmetric";
    p["distance"] = e["is_full_length"] === true ? dist : `(${typeof dist === "string" ? dist : JSON.stringify(dist)}) * 2`;
  } else if (ty === "two_sides") {
    p["distance"] = e["side1"] ?? null;
    p["distance2"] = e["side2_opposite"] ?? e["side2"] ?? null;
  } else if (ty === "through_all") {
    p["through_all"] = true;
    p["direction"] = e["direction"] ?? "positive";
  } else {
    p["distance"] = dist;
    p["direction"] = e["direction"] ?? "positive";
  }
  if (e["taper_deg"] !== undefined) p["taper"] = e["taper_deg"];
}

/** recipe.rs edge_points: each picked edge's point on it. */
const edgePoints = (f: Obj): Json[] => arr(f["edges"]).map((e) => obj(e)["point"] ?? obj(e)["mid"] ?? e);

/** recipe.rs to_script, for the ops NuoCAD's cases use: parameters, sketches, extrudes and combines. Any other feature op
 *  is RecipeUnsupported here (upstream knows thirty; they are ported with the solid cases of milestone 2). */
export function toScript(recipe: Json): Step[] {
  const r = obj(recipe);
  const out: Step[] = [];
  for (const p of arr(r["parameters"]).map(obj)) out.push({ command: "parameters.change", params: { name: p["name"], expression: p["expression"] ?? p["value"], unit: p["unit"] ?? "mm" } });
  if (!Array.isArray(r["features"])) throw new RecipeUnsupported("recipe: missing `features`");
  for (const f of r["features"].map(obj)) {
    switch (f["op"]) {
      case "sketch": sketchSteps(f, out); break;
      case "extrude": {
        const p: Obj = { sketch: profileSketch(f), profiles: profilesOf(f), operation: f["operation"] ?? "new", name: f["name"] ?? null, body_names: f["result_bodies"] ?? [] };
        if (f["thin"] !== undefined) throw new RecipeUnsupported("recipe: thin extrude (solid.extrude thin) is not in the sketch translator");
        extent(f, p);
        out.push({ command: "solid.extrude", params: p });
        break;
      }
      case "combine":
        out.push({ command: "solid.combine", params: { target: f["target_body"] ?? f["target"] ?? null, tools: f["tool_bodies"] ?? f["tools"] ?? null, operation: f["operation"] ?? "new", keep_tools: f["keep_tools"] ?? false, name: f["name"] ?? null } });
        break;
      case "fillet": {
        const other = ["radius2", "start", "mid", "smooth", "fit", "radii", "knots"].find((k) => f[k] !== undefined);
        if ((f["type"] !== undefined && f["type"] !== "constant_radius") || other) throw new RecipeUnsupported(`recipe: a fillet other than a constant radius (${other ?? String(f["type"])}) is not in the translator yet`);
        out.push({ command: "solid.fillet", params: { edges: edgePoints(f), radius: f["radius"] ?? null, name: f["name"] ?? null } });
        break;
      }
      case "chamfer": {
        // `tangent_chain` is left out, as recipe.rs leaves it out: the cases that give it have sharp edges only.
        const other = ["distance2", "angle", "flip"].find((k) => f[k] !== undefined);
        if (other) throw new RecipeUnsupported(`recipe: a chamfer with \`${other}\` is not in the translator yet`);
        out.push({ command: "solid.chamfer", params: { edges: edgePoints(f), distance: f["distance"] ?? null, name: f["name"] ?? null } });
        break;
      }
      case "shell": {
        const other = f["tangent_chain"] === true ? "tangent_chain" : Number(f["outside_thickness"] ?? 0) !== 0 ? "outside_thickness" : null;
        // recipe.rs leaves both out without a word.
        if (other) throw new RecipeUnsupported(`recipe: a shell with \`${other}\` is not in the translator yet`);
        out.push({ command: "solid.shell", params: { faces: arr(f["faces_removed"]).map((x) => obj(x)["point"] ?? null), thickness: f["inside_thickness"] ?? null, name: f["name"] ?? null } });
        break;
      }
      case "construction_plane":
        if (f["method"] !== "offset") {
          // Any other method by the plane the recipe says it comes to.
          if (!Array.isArray(f["result_normal"])) throw new RecipeUnsupported(`recipe: construction plane method \`${String(f["method"])}\` without result_normal`);
          out.push({ command: "construct.plane.offset", params: { base: { origin: f["result_origin"] ?? [0, 0, 0], normal: f["result_normal"] }, offset: 0, name: f["name"] ?? null } });
          break;
        }
        out.push({ command: "construct.plane.offset", params: { base: f["base"] ?? null, offset: f["offset"] ?? null, name: f["name"] ?? null } });
        break;
      case "split_body":
        out.push({ command: "solid.split_body", params: { body: f["body"] ?? null, plane: f["tool"] ?? null, name: f["name"] ?? null } });
        break;
      case "hole": {
        const fc = obj(f["face"]);
        const n = Array.isArray(fc["plane_normal_outward"]) ? fc["plane_normal_outward"] : Array.isArray(fc["normal_at_point_on_face"]) ? fc["normal_at_point_on_face"] : null;
        let dir: number[] | null = n ? n.map((x) => { const v = Number(x) || 0; return v === 0 ? 0 : -v; }) : null;
        const v3 = (v: Json): [number, number, number] | null =>
          Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number") ? [v[0] as number, v[1] as number, v[2] as number] : null;
        if (fc["type"] === "cylinder") {
          const o = v3(fc["axis_origin"]), ax = v3(fc["axis"]), pos = v3(f["position"]);
          if (o && ax && pos) {
            const d = [pos[0] - o[0], pos[1] - o[1], pos[2] - o[2]];
            const t = d[0]! * ax[0] + d[1]! * ax[1] + d[2]! * ax[2];
            const rv = [d[0]! - t * ax[0], d[1]! - t * ax[1], d[2]! - t * ax[2]];
            const l = Math.hypot(rv[0]!, rv[1]!, rv[2]!);
            if (l > 1e-9) dir = [-rv[0]! / l, -rv[1]! / l, -rv[2]! / l];
          }
        }
        const ty = typeof f["hole_type"] === "string" ? f["hole_type"] : "simple";
        let p: Obj = { position: f["position"] ?? null, diameter: f["diameter"] ?? null, type: ty, name: f["name"] ?? null };
        if (typeof f["positions_from"] === "string") {
          const w = f["positions_from"].split(/\s+/);
          const si = w.indexOf("sketch"), pi = w.indexOf("points");
          if (si >= 0 && pi >= 0 && w[si + 1] && w[pi + 1]) {
            const range = w[pi + 1]!;
            let ids: string[];
            if (range.includes("..")) {
              const [a, b] = range.split("..", 2) as [string, string];
              const pre = a.replace(/\d+$/, "");
              const lo = Number(a.slice(pre.length)) || 1;
              const hi = Number(b.startsWith(pre) ? b.slice(pre.length) : b) || 0;
              ids = [];
              for (let k = lo; k <= hi; k++) ids.push(`${pre}${k}`);
            } else {
              ids = range.split(",");
            }
            p = { sketch: w[si + 1]!, points: ids, diameter: f["diameter"] ?? null, type: ty, name: f["name"] ?? null };
          }
        }
        if (dir) p["direction"] = dir;
        if (f["extent"] !== "through_all") {
          if (f["depth"] !== undefined) p["depth"] = f["depth"];
          if (f["tip_angle"] !== undefined) p["tip_angle"] = f["tip_angle"];
        }
        for (const [k, src] of [["cb_diameter", "counterbore_diameter"], ["cb_depth", "counterbore_depth"], ["cs_diameter", "countersink_diameter"], ["cs_angle", "countersink_angle"]] as const) {
          if (f[src] !== undefined) p[k] = f[src];
        }
        out.push({ command: "solid.hole", params: p });
        break;
      }
      case "fillet": {
        if (f["type"] !== undefined && f["type"] !== "constant_radius") throw new RecipeUnsupported(`recipe: a ${String(f["type"])} fillet is not in the sketch translator`);
        out.push({ command: "solid.fillet", params: { edges: arr(f["edges"]).map((e) => obj(e)["point"] ?? obj(e)["mid"] ?? e), radius: f["radius"] ?? null, name: f["name"] ?? null } });
        break;
      }
      case "mirror": {
        if (f["mirror_of"] !== "bodies") throw new RecipeUnsupported("recipe: a mirror of features is not in the sketch translator");
        const pl = obj(f["plane"]);
        const plane = pl["ref"] === "XY" || pl["ref"] === "XZ" || pl["ref"] === "YZ" ? pl["ref"] : { origin: pl["origin"] ?? [0, 0, 0], normal: pl["normal"] ?? null };
        out.push({ command: "solid.mirror", params: { bodies: f["bodies"] ?? null, combine: f["combine"] ?? false, plane, name: f["name"] ?? null } });
        break;
      }
      default: throw new RecipeUnsupported(`recipe: feature op \`${String(f["op"])}\` is not in the sketch translator yet`);
    }
  }
  return out;
}

/**
 * Where NuoCAD names an input differently from upstream, and who closes the gap. `adapt` applies each; a row goes when
 * its package lands the input upstream's script sends.
 */
export const DIALECT = [
  { what: "caller-chosen ids (sketch.line `ids`, the other drawing commands' `id`)", how: "dropped; the translator maps the recipe's ids to the ids NuoCAD mints (`created`)", owner: "nobody: NuoCAD mints its ids" },
  { what: "solid.extrude `operation`, `body_names` and a feature `name`", how: "`operation: new` dropped (the default), join/cut/intersect sent as they are; a new body's first body name as `name`, none for a join, cut or intersect (the body keeps its own)", owner: "nobody: NuoCAD steps carry no feature names" },
  { what: "solid.extrude `direction: symmetric`", how: "sent as `extent: symmetric`; `distance` is the whole length in both", owner: "nobody: NuoCAD's extent says it" },
  { what: "solid.combine `name` (a feature name)", how: "dropped", owner: "nobody: NuoCAD steps carry no feature names" },
  { what: "solid.hole `name` (a feature name)", how: "dropped", owner: "nobody: NuoCAD steps carry no feature names" },
  { what: "solid.mirror `name` (a feature name)", how: "dropped (NuoCAD's solid.mirror `name` is the new body's)", owner: "nobody: NuoCAD steps carry no feature names" },
  { what: "sketch.constraint.coincident of two points the sketch already ties (a line drawn from the origin is tied to it as it is drawn)", how: "skipped: upstream answers `existing` and adds nothing (CoincidentMade::Existing), NuoCAD refuses it", owner: "the sketch port, if NuoCAD takes upstream's `existing` answer" },
  { what: "solid.fillet and solid.chamfer `edges` as points, and their `name` (a feature name)", how: "each point becomes `{step, role}`: the edge of the newest body step whose middle it is; the name dropped", owner: "nobody: NuoCAD names geometry by reference, and steps carry no feature names" },
  { what: "construct.plane.offset from a plane given as `{origin, normal}`", how: "skipped; the split that names the plane takes the frame itself", owner: "nobody: NuoCAD measures a construction plane from geometry it can follow" },
  { what: "solid.split_body `name` (a feature name)", how: "dropped", owner: "nobody: NuoCAD steps carry no feature names" },
  { what: "solid.shell `faces` as points, and its `name` (a feature name)", how: "each point becomes `{step, role}`: the face of the newest body step whose plane at its centre it is on, the nearest where several are; the name dropped", owner: "nobody: NuoCAD names geometry by reference, and steps carry no feature names" },
  { what: "solid.extrude `profiles` as `{sketch, loops: [{outer, curves}]}`", how: "each profile picked by its outer loop's curves (`{curves}`); the inner loops are the holes it has anyway", owner: "nobody: NuoCAD's pick names the region" },
] as const;

/** The edges at the recipe's points, as references to the newest step that built or changed a body. */
function edgesAt(points: readonly Json[], ops: PilotCadOps): Obj[] {
  const step = ops.getState().steps.filter((s) => s.topology).at(-1);
  return points.map((pt) => {
    const p = arr(pt).map(Number);
    const edge = step?.topology!.edges.find((e) => Math.hypot(...e.midpoint.map((x, i) => x - p[i]!)) < 1e-3);
    if (!edge) throw new RecipeUnsupported(`recipe: no edge has its middle at ${JSON.stringify(pt)}`);
    return { step: step!.stepId, role: edge.role };
  });
}

/** The faces at the recipe's points, as references to the newest step that built or changed a body. */
function facesAt(points: readonly Json[], ops: PilotCadOps): Obj[] {
  const step = ops.getState().steps.filter((s) => s.topology).at(-1);
  return points.map((pt) => {
    const p = arr(pt).map(Number);
    const away = (f: { readonly center: readonly number[] }) => Math.hypot(...f.center.map((x, i) => x - p[i]!));
    const on = (step?.topology!.faces ?? []).filter((f) => f.normal && Math.abs(f.normal.reduce((sum, n, i) => sum + n * (p[i]! - f.center[i]!), 0)) < 1e-6);
    const face = on.sort((a, b) => away(a) - away(b))[0];
    if (!face) throw new RecipeUnsupported(`recipe: no face holds ${JSON.stringify(pt)}`);
    return { step: step!.stepId, role: face.role };
  });
}

/** The recipe's names (entity ids, sketch names) and what NuoCAD called them. */
interface Names {
  readonly entities: Map<string, string>;
  readonly sketches: Map<string, string>;
  /** Construction planes given by a frame, which NuoCAD has no step for. */
  readonly planes: Map<string, Json>;
}

/** A recipe reference (`l1`, `l1.end`, `origin`) in NuoCAD's ids. */
function ref(names: Names, v: Json): Json {
  if (typeof v !== "string") return v;
  const dot = v.indexOf(".");
  const head = dot < 0 ? v : v.slice(0, dot);
  const mapped = names.entities.get(head);
  return mapped === undefined ? v : mapped + (dot < 0 ? "" : v.slice(dot));
}

const refs = (names: Names, v: Json): Json => (Array.isArray(v) ? v.map((x) => ref(names, x)) : ref(names, v));

/** Upstream's step as NuoCAD takes it (DIALECT), and the recipe ids it names: the caller-chosen ids it will mint. */
function adapt(step: Step, names: Names, ops: PilotCadOps): { command: string; params: Obj; mints: string[] } {
  const p: Obj = { ...step.params };
  const mints: string[] = [];
  if (step.command.startsWith("sketch.") && step.command !== "sketch.create" && step.command !== "sketch.finish") {
    for (const k of ["ids", "id"] as const) {
      if (p[k] === undefined) continue;
      for (const x of k === "ids" ? arr(p[k]) : [p[k]]) if (typeof x === "string") mints.push(x);
      delete p[k];
    }
    if (p["construction"] === false) delete p["construction"]; // upstream's default, sent always by its translator
    for (const k of ["points", "center", "start", "end", "through", "point", "line", "a", "b", "entity", "entities", "curves"]) {
      if (p[k] !== undefined) p[k] = refs(names, p[k]);
    }
  }
  if (step.command === "solid.extrude") {
    const makes = p["operation"] === "new";
    if (makes) delete p["operation"];
    const bodies = arr(p["body_names"]);
    delete p["body_names"];
    if (p["direction"] === "symmetric") delete p["direction"], (p["extent"] = "symmetric");
    if (makes && bodies.length > 0) p["name"] = bodies[0];
    else delete p["name"];
    if (typeof p["sketch"] === "string") p["sketch"] = names.sketches.get(p["sketch"]) ?? p["sketch"];
    if (Array.isArray(p["profiles"])) {
      p["profiles"] = p["profiles"].map((pr) => {
        const outer = arr(obj(pr)["loops"]).map(obj).find((l) => l["outer"] !== false);
        return { curves: [...new Set(arr(outer?.["curves"]).map((c) => ref(names, c)))] };
      });
    }
  }
  if (step.command === "solid.combine" || step.command === "solid.mirror" || step.command === "solid.split_body") delete p["name"];
  if (step.command === "solid.fillet" || step.command === "solid.chamfer") {
    delete p["name"];
    p["edges"] = edgesAt(arr(p["edges"]), ops);
  }
  if (step.command === "solid.shell") {
    delete p["name"];
    p["faces"] = facesAt(arr(p["faces"]), ops);
  }
  if (step.command === "solid.split_body" && typeof p["plane"] === "string") p["plane"] = names.planes.get(p["plane"]) ?? p["plane"];
  if (step.command === "solid.hole") {
    delete p["name"];
    if (typeof p["sketch"] === "string") p["sketch"] = names.sketches.get(p["sketch"]) ?? p["sketch"];
    if (p["points"] !== undefined) p["points"] = refs(names, p["points"]);
  }
  return { command: step.command, params: p, mints };
}

/** A step NuoCAD refused or could not build, with the step that did it. */
export class StepFailed extends Error {
  constructor(readonly index: number, readonly step: Step, readonly code: string, message: string) {
    super(`step ${index} ${step.command} ${JSON.stringify(step.params)}: ${code}: ${message}`);
  }
}

/** The commands of a script NuoCAD does not list (ops.listCommands, as an agent learns them). */
export function missingCommands(ops: PilotCadOps, script: readonly Step[]): string[] {
  const have = new Set(ops.listCommands().map((c) => c.id));
  return [...new Set(script.map((s) => s.command).filter((c) => !have.has(c)))];
}

let operation = 0;
const metaOf = (ops: PilotCadOps, intent: string): Meta => ({ intent, expected_revision: ops.getState().revision, operationId: `oracle-${++operation}` });

/** Sends the script through ops.execute, step by step as an agent would, and returns each step's result. */
export function runScript(ops: PilotCadOps, script: readonly Step[]): OpResult[] {
  const names: Names = { entities: new Map(), sketches: new Map(), planes: new Map() };
  return script.flatMap((step, i) => {
    if (step.command === "construct.plane.offset" && typeof step.params["base"] === "object" && step.params["offset"] === 0) {
      names.planes.set(String(step.params["name"]), step.params["base"]);
      return [];
    }
    const { command, params, mints } = adapt(step, names, ops);
    const r = ops.execute(command, params, metaOf(ops, `recipe step ${i}: ${step.command}`));
    // Upstream answers a coincidence the sketch already holds with `existing` and adds nothing (DIALECT).
    if (!r.ok && command === "sketch.constraint.coincident" && r.error.code === "BadParams" && /are already coincident/.test(r.error.what)) return [];
    if (!r.ok) throw new StepFailed(i, step, r.error.code, r.error.what);
    const v = r.value;
    if (v.evaluation.status !== "ok") throw new StepFailed(i, step, `evaluation ${v.evaluation.status}`, v.evaluation.error?.what ?? v.evaluation.reason ?? "");
    if (command === "sketch.create" && typeof step.params["name"] === "string") names.sketches.set(step.params["name"], v.feature);
    // The ids a drawing command was given name the curves it made (a point command: the point), in order.
    const made = command === "sketch.point" ? v.created?.points ?? [] : v.created?.curves ?? [];
    mints.forEach((id, k) => { if (made[k] !== undefined) names.entities.set(id, made[k]!); });
    return [v];
  });
}

/** The measured totals oracle.rs compares: the bodies' counts and sums, the centre of mass weighted by volume. */
export interface Totals {
  readonly body_count: number;
  readonly volume_mm3: number;
  readonly area_mm2: number;
  readonly center_of_mass: readonly [number, number, number];
  readonly bbox: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
  readonly faces: number;
}

export function totals(bodies: readonly { measures: Measures }[]): Totals {
  const ms = bodies.map((b) => b.measures);
  const volume = ms.reduce((s, m) => s + (m.volume_mm3 ?? 0), 0);
  const com = [0, 1, 2].map((k) => ms.reduce((s, m) => s + (m.center_of_mass?.[k] ?? 0) * (m.volume_mm3 ?? 0), 0) / (volume || 1)) as [number, number, number];
  const min = [0, 1, 2].map((k) => Math.min(...ms.map((m) => m.bbox.min[k]!))) as [number, number, number];
  const max = [0, 1, 2].map((k) => Math.max(...ms.map((m) => m.bbox.max[k]!))) as [number, number, number];
  return { body_count: ms.length, volume_mm3: volume, area_mm2: ms.reduce((s, m) => s + m.area_mm2, 0), center_of_mass: com, bbox: { min, max }, faces: ms.reduce((s, m) => s + m.faces, 0) };
}

/** One check of oracle.rs: what was measured, what the case expects, and whether it is within tolerance. */
export interface Check {
  readonly check: string;
  readonly got: Json;
  readonly want: Json;
  readonly ok: boolean;
}

/** The guide's default relative tolerance (§10), tighter than upstream's REL_TOL 1e-3 (oracle.rs:14): the cases are
 *  analytic, and NuoCAD's kernel meets them to 1e-6. The absolute one scales with the box as upstream's ABS_FRAC does. */
export const REL_TOL = 1e-6;
export const ABS_FRAC = 1e-6;

/** oracle.rs compare_totals: the keys expected.json names (restricted by its `compare` list), within its tolerances. */
export function compareTotals(got: Totals, want: Json): Check[] {
  const w = obj(want);
  const only = Array.isArray(w["compare"]) ? (w["compare"] as Json[]).filter((x): x is string => typeof x === "string") : null;
  const wanted = (k: string) => w[k] !== undefined && w[k] !== null && (only === null || only.includes(k));
  const tol = obj(w["tolerance"]);
  const rel = typeof tol["rel"] === "number" ? tol["rel"] : REL_TOL;
  const wb = obj(w["bbox"]);
  const diag = (min: readonly Json[], max: readonly Json[]) => Math.hypot(...[0, 1, 2].map((k) => Number(max[k]) - Number(min[k])));
  const abs = typeof tol["abs_mm"] === "number" ? tol["abs_mm"] : ABS_FRAC * Math.max(1, Array.isArray(wb["min"]) && Array.isArray(wb["max"]) ? diag(wb["min"], wb["max"]) : diag(got.bbox.min, got.bbox.max));
  const checks: Check[] = [];
  const relCheck = (k: string, g: number) => {
    const e = Number(w[k]);
    checks.push({ check: k, got: g, want: e, ok: Number.isFinite(g) && Math.abs(g - e) <= rel * Math.max(1, Math.abs(e)) });
  };
  const vecCheck = (k: string, g: readonly number[], e: Json) => {
    const ev = arr(e).map(Number);
    checks.push({ check: k, got: g, want: ev, ok: ev.length === 3 && g.every((x, i) => Number.isFinite(x) && Math.abs(x - ev[i]!) <= abs) });
  };
  if (wanted("body_count")) checks.push({ check: "body_count", got: got.body_count, want: w["body_count"], ok: got.body_count === w["body_count"] });
  if (wanted("volume_mm3")) relCheck("volume_mm3", got.volume_mm3);
  if (wanted("area_mm2")) relCheck("area_mm2", got.area_mm2);
  if (wanted("center_of_mass")) vecCheck("center_of_mass", got.center_of_mass, w["center_of_mass"]);
  if (wanted("bbox")) {
    vecCheck("bbox.min", got.bbox.min, wb["min"]);
    vecCheck("bbox.max", got.bbox.max, wb["max"]);
  }
  if (wanted("faces")) checks.push({ check: "faces", got: got.faces, want: w["faces"], ok: got.faces === w["faces"] });
  return checks;
}
