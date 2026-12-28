// One converter per kind of solidcraft feature (docs/plans/2026-12-28-solidcraft-files.md): each reads the feature's
// fields, as upstream's crates/doc/src/document.rs at 0b976da3 names them, and runs the NuoCAD commands that build the
// same. What a command cannot do throws LeftOut with the reason, and the feature is reported as left out.

import { IDENTITY_MAT, isIdentityMat, mulMat, rotationMat, translationMat } from "../geom/placement.js";
import type { Vec3 } from "../geom/types.js";
import { builtDesign, type OpResult, type ProfileView } from "../ops/cadops.js";
import { LeftOut, matrixOf, unique, type Context, type Expression } from "./context.js";
import { isObject, meshOfBlob, objects, plyOf, strings, text, type Json } from "./file.js";
import type { PickRef } from "./picks.js";

type Params = Record<string, unknown>;
type Converter = (c: Context, x: Json) => void;

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const present = (v: unknown): boolean => v !== undefined && v !== null;
/** Refuses a feature that sets one of `keys`, each with what it does. */
function without(x: Json, keys: Readonly<Record<string, string>>): void {
  for (const [key, what] of Object.entries(keys)) {
    const v = x[key];
    if (present(v) && v !== false && !(Array.isArray(v) && v.every((e) => e === null || e === "g0"))) throw new LeftOut(`NuoCAD has no ${what} yet`);
  }
}

// Extrusions.

/** An extent as solid.extrude takes it. */
function extentOf(c: Context, e: Json, surface = false): Params {
  const direction = text(e["direction"]) ?? "positive", symmetric = direction === "symmetric";
  const perSide = (text(e["convention"]) ?? "legacy_per_side") === "legacy_per_side";
  const tapers: Params = { ...(present(e["taper"]) ? { taper: c.expr(e["taper"]) } : {}), ...(present(e["taper2"]) ? { taper2: c.expr(e["taper2"]) } : {}) };
  if (present(e["from"])) throw new LeftOut("NuoCAD cannot start an extrude at an object yet");
  if (present(e["to2"])) throw new LeftOut("NuoCAD cannot run both sides of an extrude to an object yet");
  const all = e["through_all"] === true, all2 = e["through_all2"] === true;
  if (symmetric) {
    if (all) return { extent: "symmetric", through_all: true, ...tapers };
    return { extent: "symmetric", distance: c.times(e["distance"], perSide ? 2 : 1), ...tapers };
  }
  // Before format 28 a two-sided extrude ran its first side along the normal whatever it said.
  let way = present(e["distance2"]) && c.file.format < 28 ? "positive" : direction;
  if (present(e["to"]) && !surface) {
    const offset = present(e["to_offset"]) ? { to_offset: c.expr(e["to_offset"]) } : {};
    return { to: target(c, e["to"], e["to_ref"]), ...offset, ...tapers };
  }
  let distance: Expression = all ? 0 : c.expr(e["distance"]);
  if (!all && c.num(distance) < 0) {
    distance = c.negated(e["distance"]);
    way = way === "negative" ? "positive" : "negative";
  }
  const second: Params = all2 ? { through_all2: true } : present(e["distance2"]) ? { distance2: c.expr(e["distance2"]) } : {};
  const start = present(e["start_offset"]) ? c.expr(e["start_offset"]) : 0;
  if (start !== 0 && (all || Object.keys(second).length || surface)) throw new LeftOut("NuoCAD cannot start this extrude at an offset yet");
  // From s to s + d is s + d one way and −s the other.
  if (start !== 0) return { distance: c.sum(start, distance), distance2: c.negated(start), direction: way, ...tapers };
  return { ...(all ? { through_all: true } : { distance }), ...second, direction: way, ...tapers };
}

/** What an extrude, a hole or a turn stops at: the reference where there is one, else the face at the point. */
function target(c: Context, at: unknown, ref: unknown): unknown {
  if (isObject(ref)) {
    if (ref["type"] === "construct_point") return { point: builtDesign(c.ops).points.get(c.stepOf(ref["feature"]))?.at ?? at };
    if (ref["type"] === "vertex") return { vertex: c.vertex(ref["at"] ?? at) };
  }
  try {
    return { face: c.face(at, isObject(ref) ? ref["name"] : undefined) };
  } catch (e) {
    if (!(e instanceof LeftOut)) throw e;
    return { point: at };
  }
}

const extrude: Converter = (c, x) => {
  without(x, { thin: "thin extrude" });
  const sketch = c.sketch(x["sketch"]), extent = extentOf(c, isObject(x["extent"]) ? x["extent"] : {});
  const operation = c.operation();
  const params = { sketch: sketch.step, ...extent, ...operation, ...(operation["operation"] === "join" && !("targets" in operation) && !("target_features" in operation) ? { all_bodies_touched: true } : {}) };
  const names = c.bodyNames;
  const picked = c.profiles(x["profiles"], x["sketch"]);
  if (operation["operation"] === "new" && (names.length > 1 || c.file.format < 40)) {
    // Upstream makes a body of each region that stands apart, in the order of their first curves.
    const apart = regionsApart(c, sketch.step, picked["profiles"]);
    if (apart.length > 1) {
      apart.forEach((profiles, i) => c.make("solid.extrude", { ...params, profiles }, [names[i]]));
      return;
    }
  }
  c.make("solid.extrude", { ...params, ...picked }, names);
};

/** The profiles a pick takes, in groups that share no side: regions that only touch at a corner stand apart. */
function regionsApart(c: Context, step: string, picked: unknown): unknown[][] {
  const view = c.ops.sketches().find((s) => s.stepId === step);
  if (!view) return [];
  let chosen = view.profiles.filter((p) => (picked === undefined ? p.material : true));
  if (Array.isArray(picked)) {
    chosen = picked.flatMap((k: unknown) => {
      if (typeof k === "number") return view.profiles.slice(k, k + 1);
      const want = isObject(k) ? strings(k["curves"]) : [];
      return want.length ? view.profiles.filter((p) => p.curves.length === want.length && want.every((w) => p.curves.includes(w))) : [];
    });
    if (chosen.length !== picked.length) return [];
  }
  if (chosen.length < 2) return [];
  let groups: number[][] = [];
  chosen.forEach((p, i) => {
    const mine = groups.filter((g) => g.some((k) => shareASide(p, chosen[k]!)));
    groups = [...groups.filter((g) => !mine.includes(g)), [...mine.flat(), i]];
  });
  const least = (g: readonly number[]) => g.flatMap((i) => [...chosen[i]!.curves]).sort()[0]!;
  return groups.sort((a, b) => (least(a) < least(b) ? -1 : least(a) > least(b) ? 1 : a[0]! - b[0]!)).map((g) => g.map((i) => chosen[i]!.pick));
}

/** Whether a side of one region runs along a side of the other: its middle lies on it. */
function shareASide(a: ProfileView, b: ProfileView): boolean {
  const sides = (p: ProfileView) => [p.outer, ...p.holes].flatMap((loop) => loop.map((q, i) => [q, loop[(i + 1) % loop.length]!] as const));
  const of = sides(b);
  return sides(a).some(([p, q]) => {
    const m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] as const;
    return of.some(([r, s]) => {
      const dx = s[0] - r[0], dy = s[1] - r[1], n = dx * dx + dy * dy;
      const t = n > 0 ? ((m[0] - r[0]) * dx + (m[1] - r[1]) * dy) / n : -1;
      return t >= 0 && t <= 1 && Math.hypot(m[0] - r[0] - t * dx, m[1] - r[1] - t * dy) < 1e-6;
    });
  });
}

const revolve: Converter = (c, x) => {
  const sketch = c.sketch(x["sketch"]), axis = c.axis(x["axis"], x["sketch"]);
  if (present(x["to"])) {
    c.make("solid.revolve", { sketch: sketch.step, ...c.profiles(x["profiles"], x["sketch"]), axis, to: target(c, x["to"], x["to_ref"]), ...c.operation() });
    return;
  }
  let angle = c.fixed(x["angle"], "angle");
  // Before `convention` a turn ran right-handed about the axis; NuoCAD's runs toward the sketch's normal.
  if (text(x["convention"]) !== "sketch_normal" && Math.abs(angle) < 360 && x["symmetric"] !== true) angle *= legacySense(c, x);
  const second = present(x["angle2"]) ? { angle2: c.fixed(x["angle2"], "second angle") } : {};
  c.make("solid.revolve", { sketch: sketch.step, ...c.profiles(x["profiles"], x["sketch"]), axis, angle, ...second, ...(x["symmetric"] === true ? { direction: "symmetric" } : {}), ...c.operation() });
};

/** 1 where a right-handed turn about the axis starts toward the sketch's normal, else −1. */
function legacySense(c: Context, x: Json): number {
  const made = c.sketch(x["sketch"]), model = builtDesign(c.ops).sketches.get(made.step)!.model, f = made.frame;
  const at = (id: string) => model.points.find((p) => p.id === id)?.pos ?? [0, 0];
  const ref = isObject(x["axis"]) ? x["axis"] : {};
  let origin: readonly number[] = [0, 0], dir: readonly number[] = [1, 0];
  if (ref["type"] === "sketch_axis") dir = String(ref["axis"]).toLowerCase() === "y" ? [0, 1] : [1, 0];
  else if (ref["type"] === "sketch_line") {
    const line = model.curves.find((k) => k.id === c.sketchId(x["sketch"], ref["curve"]));
    if (line?.type !== "line") return 1;
    origin = at(line.start);
    dir = [at(line.end)[0]! - origin[0]!, at(line.end)[1]! - origin[1]!];
  } else {
    const world: Vec3 = ref["type"] === "world" ? ({ X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] } as Record<string, Vec3>)[String(ref["axis"]).toUpperCase()]! : ref["type"] === "line" ? c.numbers(ref["dir"]) : f.xDir;
    const dot = (a: Vec3) => a[0] * world[0] + a[1] * world[1] + a[2] * world[2];
    dir = [dot(f.xDir), dot(f.yDir)];
  }
  // The side of the axis most of the drawing is on: turning from there, axis × outward is the way it sets off.
  const side = model.points.reduce((sum, p) => sum + dir[0]! * (p.pos[1] - origin[1]!) - dir[1]! * (p.pos[0] - origin[0]!), 0);
  return side < 0 ? -1 : 1;
}

// Basic solids.

const box: Converter = (c, x) => {
  const sizes = ["length", "width", "height"].map((k) => c.expr(x[k]));
  const corner = c.point(x["corner"] ?? [0, 0, 0]), centred = x["centred"] === true;
  // Upstream takes a negative size as the other way from the corner.
  sizes.forEach((s, i) => {
    if (c.num(s) >= 0) return;
    sizes[i] = c.negated(s);
    if (!centred) corner[i] = c.sum(corner[i], s);
  });
  const turn = present(x["turn"]) ? matrixOf(x["turn"]) : null;
  const operation = c.operation();
  const size = { length: sizes[0], width: sizes[1], height: sizes[2] };
  if (present(x["turn"]) && !(turn && isIdentityMat(turn, 1e-12))) {
    if (!turn || operation["operation"] !== "new") throw new LeftOut("NuoCAD cannot place a turned box in another body yet");
    const at = c.numbers(x["corner"]), about = mulMat(mulMat(translationMat(at), turn), translationMat([-at[0], -at[1], -at[2]]));
    const r = c.make("solid.box", { ...size, [centred ? "center" : "corner"]: corner, ...operation });
    c.run("solid.move", { bodies: r.created_bodies, matrix: c.motionToWorld(about) });
    return;
  }
  c.make("solid.box", { ...size, [centred ? "center" : "corner"]: corner, ...operation });
};

const cylinder: Converter = (c, x) => {
  let height = c.expr(x["height"]);
  let axis = c.point(x["axis"] ?? [0, 0, 1]);
  if (c.num(height) < 0) {
    height = c.negated(height);
    axis = axis.map((a) => c.negated(a));
  }
  c.make("solid.cylinder", { base: c.point(x["base"] ?? [0, 0, 0]), axis, radius: c.expr(x["radius"]), height, ...c.operation() });
};

const sphere: Converter = (c, x) => void c.make("solid.sphere", { center: c.point(x["center"] ?? [0, 0, 0]), radius: c.expr(x["radius"]), ...c.operation() });

const torus: Converter = (c, x) => void c.make("solid.torus", { center: c.point(x["center"] ?? [0, 0, 0]), major: c.expr(x["major"]), minor: c.expr(x["minor"]), ...c.operation() });

const coil: Converter = (c, x) => {
  without(x, { axis_ref: "coil about a picked axis", sizing: "coil sized another way" });
  const own = present(x["sketch"]) ? { sketch: c.sketch(x["sketch"]).step, ...c.profiles(x["profiles"], x["sketch"]) } : { diameter: c.expr(x["diameter"]), section_size: c.expr(x["section_size"]), section: text(x["section"]) ?? "circular", section_position: ({ "-1": "inside", "1": "outside" } as Record<string, string>)[String(x["position"])] ?? "center" };
  if ("profiles" in own && own.profiles === "all") delete own.profiles;
  c.make("solid.coil", {
    base: c.numbers(x["base"] ?? [0, 0, 0]), axis: c.numbers(x["axis"] ?? [0, 0, 1]), ...(x["reversed"] === true ? { reversed: true } : {}), ...own,
    pitch: c.expr(x["pitch"]), revolutions: c.expr(x["turns"]), ...(present(x["start_angle"]) ? { start_angle: c.expr(x["start_angle"]) } : {}),
    ...(x["clockwise"] === true ? { clockwise: true } : {}), ...(x["end_cut"] === "square" ? { end_cut: "square" } : {}), ...c.operation(),
  });
};

// Edges and faces of a body.

/** The edges a round or bevel is on, per body: NuoCAD's commands take one body each. */
function edgesByBody(c: Context, x: Json): { readonly refs: PickRef[]; readonly indices: number[] }[] {
  const names = list(x["edge_names"]), groups = new Map<string, { refs: PickRef[]; indices: number[] }>();
  const add = (ref: PickRef, i: number) => {
    const body = [...builtDesign(c.ops).bodies.values()].find((b) => b.step === ref.step && b.body)?.maker ?? ref.step;
    const g = groups.get(body) ?? { refs: [], indices: [] };
    if (!g.refs.some((r) => r.step === ref.step && r.role === ref.role)) {
      g.refs.push(ref);
      g.indices.push(i);
    }
    groups.set(body, g);
  };
  list(x["edges"]).forEach((at, i) => add(c.edge(at, names[i], x["body"]), i));
  for (const [i, at] of list(x["faces"]).entries()) {
    const face = c.face(at, list(x["face_names"])[i], x["body"]);
    const body = c.ops.displayBodies().find((b) => b.topology?.faces.some((f) => b.step === face.step && f.role === face.role));
    const index = body?.topology?.faces.find((f) => f.role === face.role)?.index;
    if (!body || index === undefined) continue;
    const roles = c.picks.edgesOf(body);
    c.kernel.edgeTopology(body.body).edges.forEach((e, k) => {
      if (e.faces.includes(index) && roles[k]) add({ step: body.step, role: roles[k] }, -1);
    });
  }
  return [...groups.values()];
}

const fillet: Converter = (c, x) => {
  const style = isObject(x["style"]) ? (text(x["style"]["type"]) ?? "constant") : (text(x["style"]) ?? "constant");
  if (style === "full_round") {
    c.run("solid.fillet", { type: "full_round", faces: c.faces() });
    return;
  }
  if (style !== "constant") throw new LeftOut(`NuoCAD has no ${style.replaceAll("_", " ")} fillet yet`);
  if (list(x["setbacks"]).length) c.note("its corner setbacks are left out");
  if (x["tangent_chain"] === false) c.note("it also rounds the edges that run smoothly on from the ones picked");
  if (x["fit"] === "reduce") c.note("solidcraft makes this round smaller where it does not fit, NuoCAD keeps its radius");
  const each = list(x["edge_radii"]);
  for (const g of edgesByBody(c, x)) {
    const byRadius = new Map<Expression, PickRef[]>();
    g.refs.forEach((ref, k) => {
      const own = each[g.indices[k]!], r = present(own) && own !== "" ? c.expr(own) : c.expr(x["radius"]);
      byRadius.set(r, [...(byRadius.get(r) ?? []), ref]);
    });
    if (byRadius.size === 1) c.run("solid.fillet", { edges: g.refs, radius: [...byRadius.keys()][0] });
    else perSize(c, x, [...byRadius.keys()].map((radius) => ({ radius })), "solid.fillet", (k) => (present(each[k]) && each[k] !== "" ? c.expr(each[k]) : c.expr(x["radius"])));
  }
};

/** Rounds with a radius per edge: one step per radius, each finding its edges on the body as the one before left it. */
function perSize(c: Context, x: Json, sizes: readonly { readonly radius: Expression }[], command: string, sizeOf: (i: number) => Expression): void {
  for (const { radius } of sizes) {
    const edges = unique(list(x["edges"]).flatMap((at, i) => (sizeOf(i) === radius ? [c.edge(at, list(x["edge_names"])[i], x["body"])] : [])));
    if (edges.length) c.run(command, { edges, radius });
  }
}

const chamfer: Converter = (c, x) => {
  if (x["tangent_chain"] === false) c.note("it also bevels the edges that run smoothly on from the ones picked");
  const corner = text(x["corner"]);
  for (const g of edgesByBody(c, x)) {
    c.run("solid.chamfer", {
      edges: g.refs, distance: c.expr(x["distance"]), ...(present(x["distance2"]) ? { distance2: c.expr(x["distance2"]) } : {}), ...(present(x["angle"]) ? { angle: c.expr(x["angle"]) } : {}),
      ...(x["flip"] === true ? { flip: true } : {}), ...(corner === "chamfer" ? { corner } : {}),
    });
  }
};

const shell: Converter = (c, x) => {
  const faces = c.faces(), direction = text(x["direction"]);
  c.run("solid.shell", { ...(faces.length ? { faces } : { body: c.body(x["body"]) }), thickness: c.expr(x["thickness"]), ...(direction && direction !== "inside" ? { direction } : {}), ...(x["tangent_chain"] === true ? { tangent_chain: true } : {}) });
};

const hole: Converter = (c, x) => {
  without(x, { hardware: "hole with hardware", far: "hole with a second seat", clearance: "hole sized by a clearance class", ease_out: "thread run-out" });
  const shape = isObject(x["hole"]) ? x["hole"] : {}, type = text(shape["type"]) ?? "simple";
  const params: Params = { diameter: c.expr(x["diameter"]), type };
  for (const key of ["tip_angle", "cb_diameter", "cb_depth", "cs_diameter", "cs_angle", "head_clearance"]) if (present(shape[key])) params[key] = c.expr(shape[key]);
  if (present(x["to"])) params["to"] = target(c, x["to"], x["to_ref"]);
  else if (present(x["depth"])) params["depth"] = c.expr(x["depth"]);
  if (text(x["thread"])) {
    params["thread"] = x["thread"];
    if (present(x["thread_depth"])) params["thread_depth"] = c.expr(x["thread_depth"]);
    if (x["hand"] === "left") params["hand"] = "left";
    if (x["modeled"] === true) params["modeled"] = true;
    else if (text(x["thread_class"])) params["thread_class"] = x["thread_class"];
  }
  const points = isObject(x["points"]) ? x["points"] : null;
  if (points) {
    const ids = strings(points["ids"]);
    Object.assign(params, { sketch: c.sketch(points["sketch"]).step, ...(ids.length ? { points: ids.map((p) => c.sketchId(points["sketch"], p)) } : {}), ...(points["flip"] === true ? { flip: true } : {}), ...(points["single"] === true ? { single: true } : {}) });
  } else {
    const at = present(x["at"]) ? list(x["at"]).map((v) => c.fixed(v, "place")) : c.numbers(x["position"]);
    params["position"] = at;
    if (present(x["direction"])) params["direction"] = c.numbers(x["direction"]);
    if (x["from_position"] === true) params["from_position"] = true;
  }
  const only = strings(x["participants"]);
  if (only.length && only[0] !== "*") params["targets"] = c.bodies(only);
  c.run("solid.hole", params);
};

const thread: Converter = (c, x) => {
  without(x, { up_to: "thread up to an object", ease_out: "thread run-out", chamfer_angle: "thread with a chamfer", clearance: "thread with a clearance", additional_faces: "thread on several faces" });
  const face = c.face(x["face"], list(x["face_names"])[0]);
  c.run("solid.thread", {
    face, ...(text(x["designation"]) ? { designation: x["designation"] } : {}), ...(present(x["length"]) ? { length: c.expr(x["length"]) } : {}), ...(present(x["offset"]) ? { offset: c.expr(x["offset"]) } : {}),
    ...(present(x["from"]) ? { from: x["from"] } : {}), ...(x["hand"] === "left" ? { hand: "left" } : {}), ...(typeof x["starts"] === "number" && x["starts"] > 1 ? { starts: x["starts"] } : {}),
    ...(x["modeled"] === true ? { modeled: true } : text(x["class"]) ? { class: x["class"] } : {}), ...(x["to_bottom"] === true ? { to_bottom: true } : {}),
  });
};

const emboss: Converter = (c, x) => {
  const face = isObject(x["face"]) ? { face: c.face(x["face"]["at"], list(x["face_names"])[0], x["face"]["body"]) } : {};
  const targets = strings(x["targets"]);
  c.run("solid.emboss", {
    sketch: c.sketch(x["sketch"]).step, ...c.profiles(x["profiles"], x["sketch"]), depth: c.fixed(x["depth"], "depth"), mode: x["deboss"] === true ? "deboss" : "emboss", ...face,
    ...(targets.length && !("face" in face) ? { targets: c.bodies(targets) } : {}),
    ...(present(x["offset_x"]) ? { offset_x: c.fixed(x["offset_x"], "offset") } : {}), ...(present(x["offset_y"]) ? { offset_y: c.fixed(x["offset_y"], "offset") } : {}), ...(present(x["angle"]) ? { angle: c.fixed(x["angle"], "angle") } : {}),
  });
};

const rib: Converter = (c, x) => {
  const web = x["web"] === true;
  c.make(web ? "solid.web" : "solid.rib", {
    sketch: c.sketch(x["sketch"]).step, curves: strings(x["curves"]).map((k) => c.sketchId(x["sketch"], k)), thickness: c.expr(x["thickness"]), ...(present(x["depth"]) ? { depth: c.expr(x["depth"]) } : {}),
    ...(x["normal"] === true ? { direction: "normal" } : {}), ...(x["flip"] === true ? { flip: true } : {}), ...(x["symmetric"] === true ? { symmetric: true } : {}), ...(x["extend"] === true ? { extend: true } : {}),
    ...(present(x["draft"]) ? { draft: c.expr(x["draft"]) } : {}), ...(present(x["pull"]) ? { pull: x["pull"] } : {}), operation: x["new_body"] === true ? "new" : "join", ...(x["whole_curves"] === true ? { whole_curves: true } : {}),
  });
};

// Sections along a path.

const NO_GUIDES = { rails: "loft or sweep with guide rails", centerline: "loft with a centre line", connectors: "loft with connectors", leave: "loft with end directions", continuity: "loft with smooth ends" };

const loft: Converter = (c, x) => {
  without(x, NO_GUIDES);
  const sections = objects(x["sections"]).map((s) => {
    const sketch = c.sketch(s["sketch"]).step;
    if (present(s["point"])) return { sketch, point: c.sketchId(s["sketch"], s["point"]) };
    const profiles = c.profiles(s["profiles"], s["sketch"]);
    return { sketch, ...(profiles["profiles"] === "all" ? {} : profiles) };
  });
  c.make("solid.loft", { sections, ...c.operation() });
};

/** A path of sketch curves; NuoCAD's sweeps take no edges of a body yet. */
function pathOf(c: Context, x: Json): { path_sketch: string; path: unknown[] } {
  if (list(x["path_edges"]).length) throw new LeftOut("NuoCAD cannot run along the edges of a body yet");
  const own = x["path_sketch"];
  return { path_sketch: c.sketch(own).step, path: list(x["path"]).map((p) => (isObject(p) ? { sketch: c.sketch(p["sketch"]).step, curve: c.sketchId(p["sketch"], p["curve"]) } : c.sketchId(own, p))) };
}

const orientationOf = (x: Json): Params => {
  const o = x["orientation"];
  return isObject(o) && present(o["direction"]) ? { orientation: { direction: o["direction"] } } : o === "parallel" ? { orientation: "parallel" } : {};
};
const isOne = (c: Context, v: unknown) => !present(v) || c.num(v) === 1;

const sweep: Converter = (c, x) => {
  without(x, NO_GUIDES);
  if (!isOne(c, x["scale"])) throw new LeftOut("NuoCAD has no sweep that scales its profile yet");
  c.make("solid.sweep", { sketch: c.sketch(x["sketch"]).step, ...c.profiles(x["profiles"], x["sketch"]), ...pathOf(c, x), ...orientationOf(x), ...(present(x["twist"]) && c.num(x["twist"]) !== 0 ? { twist: c.expr(x["twist"]) } : {}), ...c.operation() });
};

const pipe: Converter = (c, x) => void c.make("solid.pipe", { ...pathOf(c, x), diameter: c.fixed(x["diameter"], "diameter"), ...(present(x["wall"]) ? { wall: c.fixed(x["wall"], "wall") } : {}), ...c.operation() });

// Whole bodies.

const combine: Converter = (c, x) => {
  without(x, { offset: "combine with an offset" });
  const tools = strings(x["tools"]), features = list(x["tool_features"]);
  c.run("solid.combine", { target: c.body(x["target"]), ...(tools.length ? { tools: c.bodies(tools) } : {}), ...(features.length ? { tool_features: c.stepsOf(features) } : {}), operation: text(x["operation"]) ?? "join", ...(x["keep_tools"] === true ? { keep_tools: true } : {}) });
};

const remove: Converter = (c, x) => {
  const features = list(x["body_features"]);
  c.run("solid.remove", { ...(strings(x["bodies"]).length ? { bodies: c.bodies(x["bodies"]) } : {}), ...(features.length ? { body_features: c.stepsOf(features) } : {}) });
};

const move: Converter = (c, x) => {
  const names = strings(x["bodies"]), features = list(x["body_features"]);
  const which = { ...(names.length ? { bodies: c.bodies(names) } : {}), ...(features.length ? { body_features: c.stepsOf(features) } : {}) };
  const translate = list(x["translate"]).length ? c.point(x["translate"]) : [0, 0, 0], turns = present(x["angle"]) && c.num(x["angle"]) !== 0;
  const axis = present(x["rotate_axis"]) ? c.numbers(x["rotate_axis"]) : ([0, 0, 1] as Vec3);
  const copy = x["copy"] === true ? { copy: true } : {};
  let motion: Params;
  if (c.placed) {
    // The component stands turned or moved in the design, and NuoCAD moves along the world's axes.
    const t = c.numbers(x["translate"] ?? [0, 0, 0]), origin = present(x["origin"]) ? c.numbers(x["origin"]) : ([0, 0, 0] as Vec3);
    const turn = turns ? rotationMat(axis, (c.num(x["angle"]) * Math.PI) / 180, origin) : IDENTITY_MAT;
    if (!turn) throw new LeftOut("its axis has no direction");
    motion = { matrix: c.motionToWorld(mulMat(translationMat(t), turn)) };
    if ([...translate, ...(turns ? [c.expr(x["angle"])] : [])].some((e) => typeof e === "string")) c.note("its distances are numbers, no longer expressions");
  } else motion = { translate, ...(turns ? { axis, angle: c.expr(x["angle"]), ...(present(x["origin"]) ? { origin: c.point(x["origin"]) } : {}) } : {}) };
  if (!("copy" in copy)) {
    c.run("solid.move", { ...which, ...motion });
    return;
  }
  const made = c.bodyNames;
  if (which.bodies?.length === 1) c.make("solid.move", { ...which, ...motion, ...copy }, made);
  else c.madeBodies(c.run("solid.move", { ...which, ...motion, ...copy }), made);
};

const mirror: Converter = (c, x) => {
  if (list(x["features"]).length) throw new LeftOut("NuoCAD mirrors bodies, not features, yet");
  const bodies = c.bodies(x["bodies"]), names = c.bodyNames, combined = x["combine"] === true;
  const params = { bodies, plane: c.plane(x["plane"]), ...(combined ? { combine: true } : {}) };
  if (combined) c.run("solid.mirror", params);
  else c.make("solid.mirror", params, bodies.length === 1 ? names : names.map(() => undefined));
  if (!combined && bodies.length > 1) renameAsMade(c, names);
};

/** Takes the upstream names down for bodies a step made in their order, where the step could not be told them. */
function renameAsMade(c: Context, names: readonly (string | undefined)[]): void {
  const step = c.steps.get(Number(c.current["id"]))?.at(-1);
  const made = [...builtDesign(c.ops).bodies.values()].filter((b) => b.step === step).map((b) => b.maker);
  names.forEach((n, i) => {
    if (n !== undefined && made[i] !== undefined) c.makers.set(n, made[i]);
  });
}

const pattern: Converter = (c, x) => {
  const p = isObject(x["pattern"]) ? x["pattern"] : {};
  if (list(x["components"]).length || list(x["occurrences"]).length) throw new LeftOut("NuoCAD has no pattern of components yet");
  if (p["type"] === "path") throw new LeftOut("NuoCAD has no pattern along a path yet");
  const skip = list(p["skip"]).length ? { skip: p["skip"] } : {};
  const keys = (names: readonly string[]) => Object.fromEntries(names.filter((k) => present(p[k])).map((k) => [k, p[k]]));
  const how: Params =
    p["type"] === "circular"
      ? { axis: { origin: c.toWorld(c.numbers(p["origin"] ?? [0, 0, 0])), dir: c.dirToWorld(c.numbers(p["axis"] ?? [0, 0, 1])) }, count: c.expr(p["count"]), ...(present(p["angle"]) ? { angle: c.expr(p["angle"]) } : {}), ...keys(["alignment", "reversed"]), ...skip }
      : {
          ...[1, 2].reduce<Params>((o, n) => {
            if (!present(p[`dir${n}`])) return o;
            o[`dir${n}`] = c.dirToWorld(c.numbers(p[`dir${n}`]));
            for (const k of [`count${n}`, `spacing${n}`, `extent${n}`]) if (present(p[k])) o[k] = c.expr(p[k]);
            if (list(p[`spacing_list${n}`]).length) o[`spacing_list${n}`] = list(p[`spacing_list${n}`]).map((v) => c.expr(v));
            return Object.assign(o, keys([`distance${n}`, `copy_at_end${n}`]));
          }, {}),
          ...keys(["alignment", "alignment2", "reversed", "reversed2"]),
          ...skip,
        };
  const command = p["type"] === "circular" ? "solid.pattern.circular" : "solid.pattern.rectangular";
  const features = list(x["features"]), faces = list(x["faces"]), bodies = strings(x["bodies"]);
  if (features.length) {
    const params = { features: features.map((f) => c.stepOf(f)), ...how }, names = c.bodyNames;
    // Upstream names the copies' bodies alone, NuoCAD every copy of every feature.
    const makes = features.map((f) => c.features.find((g) => g["id"] === c.featureId(f))?.["operation"] === "new_body"), each = names.length / Math.max(1, makes.filter(Boolean).length);
    const named = names.length && Number.isInteger(each) && !list(p["skip"]).length ? makes.flatMap((m, i) => Array.from({ length: each }, (_, k) => (m ? (names[makes.slice(0, i).filter(Boolean).length * each + k] ?? "") : ""))) : [];
    const r = named.length ? c.attempt(command, { ...params, body_names: named }) : "";
    c.madeBodies(typeof r === "string" ? c.run(command, params) : r);
    if (x["join"] === true) c.note("the copies' bodies are not joined where they touch: NuoCAD joins copies of bodies only");
  }
  if (faces.length) c.run(command, { faces: c.faces(faces, x["face_names"], x["faces_body"]), ...how });
  if (bodies.length) {
    const names = c.bodyNames;
    c.madeBodies(c.run(command, { bodies: c.bodies(bodies), ...how, ...(x["join"] === true ? { join: true } : names.length ? { body_names: names.map((n) => n ?? "") } : {}) }));
  }
};

const split: Converter = (c, x) => {
  const params: Params = { body: c.body(x["body"]) };
  const tool = isObject(x["tool"]) ? x["tool"] : null;
  if (present(x["plane_trim"])) throw new LeftOut("NuoCAD cannot split along part of a plane yet");
  if (present(x["sketch"])) {
    params["sketch"] = c.sketch(x["sketch"]).step;
    const curves = strings(x["curves"]).map((k) => c.sketchId(x["sketch"], k));
    if (text(x["line"])) params["line"] = c.sketchId(x["sketch"], x["line"]);
    else if (curves.length) params["curves"] = curves;
    if (x["extend"] === true) params["extend"] = true;
  } else if (tool) {
    if (x["tool_sheet"] === "body") params["tool"] = { body: c.body(tool["body"]) };
    else {
      params["tool"] = c.face(tool["point"], list(x["face_names"])[0], tool["body"]);
      if (x["tool_plane"] === true) params["tool_plane"] = true;
      if (x["tool_sheet"] === "faces") params["tool_sheet"] = "faces";
      if (list(x["tool_faces"]).length) params["tool_faces"] = list(x["tool_faces"]).map((p) => c.face(p, undefined, tool["body"]));
    }
    if (strings(x["tool_bodies"]).length) params["tool_bodies"] = c.bodies(x["tool_bodies"]);
  } else params["plane"] = c.plane(x["plane"]);
  if (present(x["keep_name_at"])) params["keep_name_at"] = x["keep_name_at"];
  const names = c.bodyNames;
  let r: OpResult | string = names.length ? c.attempt("solid.split_body", { ...params, body_names: names.map((n) => n ?? "") }) : "name";
  // Another number of pieces than upstream had, or a name that is taken.
  if (typeof r === "string") r = c.run("solid.split_body", params);
  c.madeBodies(r, names);
};

const bodyTransfer: Converter = (c, x) => {
  // NuoCAD keeps the bodies where they are in the design, as upstream's own transform does.
  c.run("component.move_bodies", { bodies: c.bodies(x["bodies"]), component: c.componentOf(x["to"]) });
};

const thicken: Converter = (c, x) => {
  const names = c.bodyNames;
  c.bodies(x["bodies"]).forEach((body, i) => c.make("surface.thicken", { bodies: [body], thickness: c.expr(x["thickness"]), ...(x["symmetric"] === true ? { symmetric: true } : {}), ...c.operation() }, [names[i]]));
};

// Files a design brought in.

const importStep: Converter = (c, x) => {
  const name = text(x["step_blob"]), inline = text(x["step"]);
  const bytes = inline ? new TextEncoder().encode(inline) : name ? c.file.blob(name) : { what: "it names no file" };
  if ("what" in bytes) throw new LeftOut(bytes.what);
  if (!bytes.length) throw new LeftOut("it holds solidcraft's own shape records, which only solidcraft reads");
  const asset = c.asset(bytes);
  const names = c.bodyNames, skipped = new Set(list(x["skip"]));
  const count = typeof x["body_index"] === "number" ? 1 : Math.max(names.length, objects(x["components"]).reduce((n, k) => Math.max(n, ...list(k["bodies"]).map((b) => Number(b) + 1)), 0), 1);
  let failed: string | null = null, made = 0;
  for (let i = 0; i < count; i++) {
    if (skipped.has(i)) continue;
    const solid = typeof x["body_index"] === "number" ? x["body_index"] + 1 : i + 1;
    try {
      c.make("file.import_body", { path: asset, solid }, [names[i]]);
      made++;
    } catch (e) {
      if (!(e instanceof LeftOut)) throw e;
      failed = e.message;
    }
  }
  if (!made) throw new LeftOut(failed ?? "its file holds no body");
  if (failed !== null) c.note(`only ${made} of its ${count} bodies could be read (${failed})`);
};

const importMesh: Converter = (c, x) => {
  const names = c.bodyNames;
  objects(x["meshes"]).forEach((m, i) => {
    const bytes = text(m["mesh_blob"]) ? c.file.blob(text(m["mesh_blob"])!) : null;
    if (bytes && "what" in bytes) throw new LeftOut(bytes.what);
    const mesh = bytes ? meshOfBlob(bytes) : { positions: list(m["positions"]).flat() as number[], triangles: list(m["triangles"]).flat() as number[] };
    if (!mesh?.positions.length) throw new LeftOut("its mesh cannot be read");
    c.make("file.import_mesh", { path: c.asset(plyOf(mesh.positions, mesh.triangles)), mesh: 1, units: "mm", gap: 0 }, [names[i] ?? text(m["name"])]);
  });
};

const meshConvert: Converter = (c, x) => {
  const method = text(x["method"]);
  if (method && method !== "standard") throw new LeftOut(`NuoCAD has no ${method} conversion of a mesh yet`);
  if (x["repair"] === true) c.note("the mesh is converted without repairing it first");
  c.run("mesh.convert", { body: c.body(x["body"]), ...(present(x["tolerance"]) ? { tolerance: c.num(x["tolerance"]) } : {}) });
};

// Construction geometry.

const named = (c: Context, command: string, params: Params): void => {
  const name = text(c.current["name"]);
  // A name NuoCAD refuses (`Top`, or one that is taken) is given up, not the plane.
  if (name === undefined || typeof c.attempt(command, { ...params, name }) === "string") c.run(command, params);
};

const constructionPlane: Converter = (c, x) => {
  let p = isObject(x["plane"]) ? x["plane"] : {}, reverse = {};
  if (p["type"] === "flipped" && p["about_y"] !== true && isObject(p["base"])) {
    p = p["base"];
    reverse = { reverse: true };
  }
  const base = (ref: unknown): unknown => {
    const plane = c.plane(ref);
    if (typeof plane === "string" || "face" in plane) return plane;
    throw new LeftOut("NuoCAD has no plane to measure it from");
  };
  const g = (v: unknown) => c.geometry(v);
  switch (p["type"]) {
    case "offset": named(c, "construct.plane.offset", { base: base(p["base"]), offset: c.expr(p["distance"]), ...(isObject(p["base"]) && p["base"]["centred"] === false ? { centred: false } : {}), ...reverse }); return;
    case "through_point": named(c, "construct.plane.offset", { base: base(p["base"]), through: g(p["point"]), ...reverse }); return;
    case "at_angle": {
      const axis = present(p["line"]) ? g(p["line"]) : { origin: c.numbers(p["axis_origin"]), dir: c.numbers(p["axis_dir"]) };
      named(c, "construct.plane.at_angle", { ...(p["auto_base"] === true ? {} : { base: base(p["base"]) }), axis: "axis" in axis ? axis["axis"] : axis, angle: c.expr(p["angle"]), ...(p["direction_only"] === true ? { direction_only: true } : {}), ...(present(p["pivot"]) ? { pivot: g(p["pivot"]) } : {}), ...(p["through_axis"] === true ? { through_axis: true } : {}), ...reverse });
      return;
    }
    case "midplane": named(c, "construct.plane.midplane", { a: planeGeometry(c, p["a"]), b: planeGeometry(c, p["b"]), ...reverse }); return;
    case "two_edges": named(c, "construct.plane.two_edges", { a: g(p["a"]), b: g(p["b"]), ...reverse }); return;
    case "axis_point": named(c, "construct.plane.axis_point", { axis: g(p["axis"]), point: g(p["point"]), ...reverse }); return;
    case "three_points": named(c, "construct.plane.three_points", { a: g(p["a"]), b: g(p["b"]), c: g(p["c"]), ...reverse }); return;
    case "along_path": named(c, "construct.plane.along_path", { path: g(p["path"]), t: c.expr(p["t"]), ...(p["chain"] === true ? { chain: true } : {}), ...(p["lie_along"] === true ? { orientation: "along" } : {}), ...reverse }); return;
    case "perpendicular": named(c, "construct.plane.perpendicular", { plane: planeGeometry(c, p["plane"]), line: g(p["line"]), ...reverse }); return;
    case "square_to_line": named(c, "construct.plane.square_to_line", { line: g(p["line"]), point: g(p["point"]), ...reverse }); return;
    case "tangent":
      named(c, "construct.plane.tangent", { face: g(p["face"]), at: p["at"], ...(present(p["reference"]) ? { reference: planeGeometry(c, p["reference"]) } : {}), ...(present(p["angle"]) ? { angle: c.expr(p["angle"]) } : {}), ...(present(p["point"]) ? { point: g(p["point"]) } : {}), ...reverse });
      return;
  }
  throw new LeftOut(`NuoCAD cannot place a construction plane of the kind ${JSON.stringify(p["type"])}`);
};

/** A plane where upstream's reference may be a plane itself or a reference to one. */
const planeGeometry = (c: Context, v: unknown): Params => (isObject(v) && ["origin", "custom", "offset", "construction", "datum", "flipped"].includes(String(v["type"])) ? c.geometry({ type: "plane", plane: v }) : c.geometry(v));

const constructionAxis: Converter = (c, x) => {
  const d = isObject(x["def"]) ? x["def"] : {}, reverse = x["reverse"] === true ? { reverse: true } : {};
  switch (d["type"]) {
    case "through_face": named(c, "construct.axis.through_cylinder", { face: c.geometry(d["face"]), ...reverse }); return;
    case "normal_to_face": named(c, "construct.axis.normal_to_face", { face: planeGeometry(c, d["face"]), point: c.geometry(d["point"]), ...reverse }); return;
    case "two_planes": named(c, "construct.axis.two_planes", { a: planeGeometry(c, d["a"]), b: planeGeometry(c, d["b"]), ...reverse }); return;
    case "two_points": named(c, "construct.axis.two_points", { a: c.geometry(d["a"]), b: c.geometry(d["b"]), ...reverse }); return;
    case "edge": named(c, "construct.axis.edge", { edge: c.geometry(d["edge"]), ...reverse }); return;
  }
  throw new LeftOut(`NuoCAD cannot place a construction axis of the kind ${JSON.stringify(d["type"])}`);
};

const constructionPoint: Converter = (c, x) => {
  const d = isObject(x["def"]) ? x["def"] : {}, g = (v: unknown) => c.geometry(v);
  switch (d["type"]) {
    case "at": named(c, "construct.point.vertex", { point: g(d["point"]) }); return;
    case "two_edges": named(c, "construct.point.two_edges", { a: g(d["a"]), b: g(d["b"]) }); return;
    case "three_planes": named(c, "construct.point.three_planes", { a: planeGeometry(c, d["a"]), b: planeGeometry(c, d["b"]), c: planeGeometry(c, d["c"]) }); return;
    case "center": named(c, "construct.point.center", { of: g(d["of"]) }); return;
    case "edge_and_plane": named(c, "construct.point.edge_plane", { edge: g(d["edge"]), plane: planeGeometry(c, d["plane"]), ...(d["other_side"] === true ? { other_side: true } : {}) }); return;
    case "along_path": named(c, "construct.point.along_path", { path: g(d["path"]), t: c.expr(d["t"]), ...(d["chain"] === true ? { chain: true } : {}) }); return;
    case "average": named(c, "construct.point.average", { points: list(d["points"]).map(g) }); return;
  }
  throw new LeftOut(`NuoCAD cannot place a construction point of the kind ${JSON.stringify(d["type"])}`);
};

// Surfaces.

/** The curves or profiles a surface is made from. */
function drawnOf(c: Context, x: Json): Params {
  const curves = strings(x["curves"]).map((k) => c.sketchId(x["sketch"], k));
  return { sketch: c.sketch(x["sketch"]).step, ...(curves.length ? { curves } : c.profiles(x["profiles"], x["sketch"])) };
}
const staysSurface = (x: Json): Params => (x["stays_surface"] === true ? { stays_surface: true } : { stays_surface: false });

const surfaceExtrude: Converter = (c, x) => {
  const { taper, taper2, distance2, through_all, ...extent } = extentOf(c, isObject(x["extent"]) ? x["extent"] : {}, true);
  if ([taper, taper2, distance2, through_all].some(present)) throw new LeftOut("NuoCAD extrudes a surface by one distance only yet");
  c.make("surface.extrude", { ...drawnOf(c, x), ...extent });
};
const surfaceRevolve: Converter = (c, x) => {
  c.make("surface.revolve", { ...drawnOf(c, x), axis: c.axis(x["axis"], x["sketch"]), angle: c.fixed(x["angle"], "angle"), ...(present(x["angle2"]) ? { angle2: c.fixed(x["angle2"], "second angle") } : {}), ...(x["symmetric"] === true ? { symmetric: true } : {}), ...(typeof x["faced"] === "boolean" ? { faced: x["faced"] } : {}), ...staysSurface(x) });
};
const surfaceSweep: Converter = (c, x) => {
  without(x, { ...NO_GUIDES, twist: "surface sweep with a twist" });
  const path = pathOf(c, x);
  c.make("surface.sweep", { ...drawnOf(c, x), ...path, ...orientationOf(x), ...(isOne(c, x["scale"]) ? {} : { scale: c.fixed(x["scale"], "scale") }), ...staysSurface(x) });
};
const surfaceLoft: Converter = (c, x) => {
  without(x, NO_GUIDES);
  const sections = objects(x["sections"]).map((s) => {
    if (list(s["edges"]).length) throw new LeftOut("NuoCAD cannot loft from the edges of a body yet");
    const { profiles, ...rest } = drawnOf(c, s);
    return { ...rest, ...(profiles !== undefined && profiles !== "all" ? { profiles } : {}) };
  });
  c.make("surface.loft", { sections, ...(typeof x["faced"] === "boolean" ? { faced: x["faced"] } : {}), ...staysSurface(x) });
};
const surfaceOffset: Converter = (c, x) => void c.make("surface.offset", { faces: c.faces(), distance: c.fixed(x["distance"], "distance"), ...(x["chain"] === true ? { chain: true } : {}), ...staysSurface(x) });

const surfaceTrim: Converter = (c, x) => {
  const tool = isObject(x["tool"]) ? x["tool"] : null, curves = isObject(x["curves"]) ? x["curves"] : null;
  const keep = [x["keep"], ...list(x["keep_more"])];
  const params: Params = { body: c.body(x["body"]), keep: keep.length === 1 ? keep[0] : keep };
  if (text(x["with"])) {
    const other = list(x["keep_with"]);
    Object.assign(params, { with: c.body(x["with"]), ...(other.length ? { keep_with: other.length === 1 ? other[0] : other } : {}), ...(x["stitch"] === true ? { stitch: true } : {}) });
  } else if (curves) {
    const ids = strings(curves["curves"]).map((k) => c.sketchId(curves["sketch"], k));
    params["curves"] = { sketch: c.sketch(curves["sketch"]).step, ...(ids.length ? { curves: ids } : {}), ...(present(curves["direction"]) ? { direction: curves["direction"] } : {}) };
  } else if (text(x["tool_body"])) params["tool"] = { body: c.body(x["tool_body"]) };
  else if (tool) params["tool"] = c.face(tool["point"], list(x["face_names"])[0], tool["body"]);
  else params["plane"] = freePlane(c, x["plane"]);
  c.run("surface.trim", params);
};
/** A plane for the commands that take an origin plane or a point and a normal only. */
function freePlane(c: Context, ref: unknown): unknown {
  const plane = c.plane(ref), f = c.frameOf(ref);
  if (plane === "XY" || plane === "XZ" || plane === "YZ") return plane;
  if (!f) throw new LeftOut("NuoCAD cannot place its plane");
  return { origin: f.origin, normal: f.normal };
}

const surfaceExtend: Converter = (c, x) => {
  const edges = unique(list(x["edges"]).map((p, i) => c.edge(p, list(x["edge_names"])[i], x["body"]))), to = x["up_to"], mode = text(x["mode"]);
  const params: Params = { edges, ...(mode && mode !== "natural" ? { mode } : {}), ...(present(x["angle"]) ? { angle: c.fixed(x["angle"], "angle") } : {}), ...(x["neighbours"] === true ? { neighbours: true } : {}), ...staysSurface(x) };
  if (to === "bounds") params["up_to"] = "bounds";
  else if (isObject(to) && text(to["body"])) params["up_to"] = { body: c.body(to["body"]) };
  else if (isObject(to) && isObject(to["face"])) params["up_to"] = c.face(to["face"]["point"], undefined, to["face"]["body"]);
  else if (isObject(to) && isObject(to["plane"])) params["up_to"] = freePlane(c, to["plane"]);
  else if (present(to)) throw new LeftOut("NuoCAD cannot extend a surface up to that yet");
  else params["distance"] = c.fixed(x["distance"], "distance");
  c.run("surface.extend", params);
};

const stitch: Converter = (c, x) => {
  const features = list(x["body_features"]), names = c.bodyNames;
  const params = { ...(strings(x["bodies"]).length ? { bodies: c.bodies(x["bodies"]) } : {}), ...(features.length ? { body_features: c.stepsOf(features) } : {}), ...(present(x["tolerance"]) ? { tolerance: c.fixed(x["tolerance"], "tolerance") } : {}), ...(x["allow_open"] === true ? { allow_open: true } : {}), ...(x["stays_surface"] === true ? { stays_surface: true } : {}) };
  if (names[0] === undefined) c.run("surface.stitch", params);
  else c.make("surface.stitch", params, names);
};

const patch: Converter = (c, x) => {
  if (list(x["profiles_3d"]).length || list(x["loops_3d"]).length) throw new LeftOut("NuoCAD cannot patch a loop of 3D curves yet");
  const edges = list(x["edges"]);
  if (!edges.length) {
    c.make("surface.patch", { sketch: c.sketch(x["sketch"]).step, ...c.profiles(x["profiles"], x["sketch"]) });
    return;
  }
  const continuity = isObject(x["continuity"]) ? x["continuity"]["all"] : x["continuity"];
  const points = list(x["points"]);
  c.make("surface.patch", { edges: unique(edges.map((p, i) => c.edge(p, list(x["edge_names"])[i], x["body"]))), ...(typeof continuity === "string" ? { continuity } : {}), ...(points.length ? { points } : {}), ...(typeof x["crown"] === "number" && x["crown"] !== 0 ? { crown: x["crown"] } : {}) });
};

const unstitch: Converter = (c, x) => {
  const faces = list(x["faces"]);
  if (list(x["edges"]).length) throw new LeftOut("NuoCAD cannot unstitch along edges yet");
  c.make("surface.unstitch", { body: c.body(x["body"]), ...(faces.length ? { faces: c.faces() } : {}) });
};
const reverseNormal: Converter = (c, x) => void c.run("surface.reverse_normal", { body: c.body(x["body"]), ...(list(x["faces"]).length ? { faces: c.faces() } : {}) });

const surfaceBoundary: Converter = (c, x) => {
  const orders = strings(x["orders"]);
  c.make("surface.boundary", { sketch: c.sketch(x["sketch"]).step, curves: strings(x["curves"]).map((k) => c.sketchId(x["sketch"], k)), ...(orders.length ? { continuity: orders } : {}), ...(typeof x["crown"] === "number" && x["crown"] !== 0 ? { crown: x["crown"] } : {}), ...(typeof x["samples"] === "number" ? { samples: x["samples"] } : {}) });
};

const sideOf = (c: Context, v: unknown) => (isObject(v) ? { body: c.body(v["body"]), point: v["point"] } : (() => { throw new LeftOut("a side of it is missing"); })());
const surfaceRound = (command: string, sizes: readonly string[]): Converter => (c, x) => {
  const trim = text(x["trim"]);
  const params: Params = { a: sideOf(c, x["a"]), b: sideOf(c, x["b"]), ...(trim ? { trim } : {}), ...(x["flip"] === true ? { flip: true } : {}) };
  for (const k of sizes) if (present(x[k])) params[k] = c.fixed(x[k], k);
  if (trim === "none") c.make(command, params);
  else c.run(command, params);
};

const surfaceBlend: Converter = (c, x) => {
  const side = (v: unknown) => (isObject(v) ? unique(list(v["edges"]).map((p) => c.edge(p, undefined, v["body"]))) : []);
  if (list(x["bulge"]).some((b) => b !== 0)) throw new LeftOut("NuoCAD has no blend with a bulge yet");
  c.make("surface.blend", { from: side(x["from"]), to: side(x["to"]), ...(list(x["continuity"]).length ? { continuity: x["continuity"] } : {}), ...(list(x["seam"]).length ? { seam: x["seam"] } : {}), ...(x["stitch"] === true ? { stitch: true } : {}) });
};

const surfaceRuled: Converter = (c, x) => {
  const edges = unique(list(x["edges"]).map((p, i) => c.edge(p, list(x["edge_names"])[i], x["body"]))), mode = text(x["mode"]);
  c.make("surface.ruled", { edges, distance: c.fixed(x["distance"], "distance"), ...(mode ? { mode } : {}), ...(present(x["angle"]) ? { angle: c.fixed(x["angle"], "angle") } : {}), ...(present(x["direction"]) ? { direction: x["direction"] } : {}), ...(present(x["face"]) ? { face: c.face(x["face"], list(x["face_names"])[0], x["body"]) } : {}), ...(x["flip"] === true ? { flip: true } : {}), ...staysSurface(x) });
};

const surfaceMatch: Converter = (c, x) => {
  c.run("surface.match", { body: c.body(x["body"]), ...(list(x["faces"]).length ? { faces: c.faces() } : {}), target: c.body(x["target"]), edges: unique(list(x["edges"]).map((p, i) => c.edge(p, list(x["edge_names"])[i], x["target"]))) });
};

/** The kinds that can leave a body in separate pieces. */
const SEPARATING = new Set(["extrude", "revolve", "box", "cylinder", "sphere", "torus", "coil", "loft", "sweep", "pipe", "shell", "combine", "hole", "emboss", "pattern"]);

/** Splits a body the feature cut into pieces, which NuoCAD keeps as one, by planes between them. What a
 *  Combine joins stays one body upstream too. */
export function separatePieces(c: Context, x: Json): void {
  const type = String(x["type"]), op = x["operation"];
  if (!SEPARATING.has(type)) return;
  const splits = type !== "combine" || op !== "join";
  const step = c.steps.get(Number(x["id"]))?.at(-1), names = c.bodyNames.filter((n) => n !== undefined && !c.makers.has(n));
  for (const [body, b] of [...builtDesign(c.ops).bodies]) {
    if (b.step !== step || b.component !== c.component || c.kernel.openEdges(b.body) !== 0) continue;
    const now = c.kernel.lumps(b.body).length;
    const more = now > (c.pieces.get(b.maker) ?? 1);
    if (more && splits) separate(c, body, names);
    else c.pieces.set(b.maker, now);
  }
}

/** The most pieces a body is split into. */
const MAX_PIECES = 100;

function separate(c: Context, body: string, names: (string | undefined)[], depth = 0, root?: string): void {
  const held = builtDesign(c.ops).bodies.get(body);
  const lumps = held && c.kernel.openEdges(held.body) === 0 ? c.kernel.lumps(held.body) : [];
  if (!held || lumps.length < 2) return;
  // The side the plane's normal points to keeps the name. Upstream has the second piece along the axis first, then the
  // first one, then the others in order.
  const gap = depth < MAX_PIECES ? gapBetween(lumps.map((l) => c.kernel.measure(l).bbox), depth === 0 ? 1 : -1) : null;
  const upstream = root ?? [...c.makers].find(([, maker]) => maker === held.maker)?.[0] ?? body;
  const next = names.shift() ?? Array.from({ length: MAX_PIECES }, (_, i) => `${upstream} (${i + 1})`).find((n) => !c.makers.has(n));
  const r = gap ? c.attempt("solid.split_body", { body, plane: gap, ...(next !== undefined ? { body_names: [next] } : {}) }) : "";
  if (typeof r === "string") {
    c.note(`the body ${JSON.stringify(upstream)} is in ${lumps.length} pieces, which solidcraft keeps as bodies of their own and NuoCAD as one`);
    return;
  }
  c.madeBodies(r, [next]);
  for (const name of [body, ...r.created_bodies]) separate(c, name, names, depth + 1, upstream);
}

/** A plane along two of the axes, its normal towards `side` of the third, in the first gap between the boxes. */
function gapBetween(boxes: readonly { readonly min: Vec3; readonly max: Vec3 }[], side: 1 | -1): Params | null {
  for (const k of [0, 1, 2] as const) {
    const sorted = [...boxes].sort((a, b) => a.min[k] - b.min[k]);
    let end = -Infinity;
    for (const b of sorted) {
      if (end !== -Infinity && b.min[k] - end > 1e-4) {
        const at = (b.min[k] + end) / 2;
        return { origin: [0, 1, 2].map((i) => (i === k ? at : 0)), normal: [0, 1, 2].map((i) => (i === k ? side : 0)) };
      }
      end = Math.max(end, b.max[k]);
    }
  }
  return null;
}

/** Every kind of feature the converter knows; a sketch is ./convert.ts's. */
export const CONVERTERS: Readonly<Record<string, Converter>> = {
  extrude, revolve, box, cylinder, sphere, torus, coil, fillet, chamfer, shell, hole, thread, emboss, rib, loft, sweep, pipe, combine, remove, move, mirror, pattern, split, thicken, stitch, patch, unstitch,
  body_transfer: bodyTransfer, import: importStep, mesh_import: importMesh, mesh_convert: meshConvert,
  construction_plane: constructionPlane, construction_axis: constructionAxis, construction_point: constructionPoint,
  surface_extrude: surfaceExtrude, surface_revolve: surfaceRevolve, surface_sweep: surfaceSweep, surface_loft: surfaceLoft, surface_offset: surfaceOffset, surface_trim: surfaceTrim, surface_extend: surfaceExtend,
  surface_boundary: surfaceBoundary, surface_blend: surfaceBlend, surface_ruled: surfaceRuled, surface_match: surfaceMatch, reverse_normal: reverseNormal,
  surface_fillet: surfaceRound("surface.fillet", ["radius"]), surface_chamfer: surfaceRound("surface.chamfer", ["distance", "distance2", "angle"]),
};
