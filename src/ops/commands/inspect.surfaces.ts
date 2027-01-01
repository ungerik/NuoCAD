// inspect.surface_types, inspect.colored_components, inspect.overhang, inspect.control_net and inspect.curvature_comb
// (upstream crates/engine/src/cmd/inspect.rs, surface_analysis.rs, control_net.rs and sketch_inspect.rs, and
// crates/feature-fabrication/src/overhang.rs, at ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under
// MIT; see NOTICE and ATTRIBUTION.md).
//
// Upstream colours the model and draws into the window until the analysis is turned off. Here each is a read that answers in
// numbers and references. With `paint` it also answers what a picture draws of it, which screenshot's `analysis` asks for by
// itself: the colours are that picture's alone, and nothing is turned on or off in the design.

import { add, cross, dist3, dot, len3, scale, sub, unit } from "../../geom/vec3.js";
import { IDENTITY_FRAME } from "../../geom/frame.js";
import { placeFrame } from "../../geom/placement.js";
import { isMeshBody } from "../../kernel/meshbody.js";
import { piecePoint } from "../../kernel/spacePath.js";
import type { SpacePiece, Vec3 } from "../../kernel/types.js";
import { MAX_ID_CHARS, ROOT_COMPONENT } from "../../log/document.js";
import { controlNet } from "../agent/controlNet.js";
import { hue, paintResult, type PaintRow } from "../agent/paint.js";
import { skinsAsked } from "../agent/skin.js";
import { directionOf, type Direction } from "../agent/views.js";
import { TARGET_WORDS, targetSchema } from "../agent/looked.js";
import { range } from "../bounds/claims.js";
import { exactly, jDot, vFixed, type Iv } from "../bounds/interval.js";
import { boxJets, surfaceOver } from "../bounds/surface.js";
import { trimOf } from "../bounds/trim.js";
import { bendAt, endsOf, joinsOf, type CurveEnd } from "../curveBends.js";
import { edgeRows, findEntity, measured, plain, surfaceWord, SURFACE_WORDS, worldOf, type SurfaceWord } from "../entities.js";
import { badParams, fail, ok, unresolvedReference } from "../errors.js";
import { componentNameOf, componentWorld } from "../occurrences.js";
import { defineCommand, sketchesOnPath, sketchOf } from "../registry.js";
import { array, flag, integer, nullable, number, object, oneOf, optional, point3, string, text, tuple, union } from "../schema.js";
import { pathCurves } from "../spacePath.js";
import { MAX_WORLD_NAME } from "./inspect.compare.js";
import { ref } from "./model.js";

const DEG = 180 / Math.PI;
const bodyName = (what: string) => text(MAX_WORLD_NAME, what);
const bodies = optional(array(bodyName("a body"), { min: 1, max: 1000 }, "only these bodies, by name; default all"));
const byIndex = object({ body: bodyName("the body it is on"), index: integer("its place in the body's order") });
const named = (kind: "face" | "edge") => union([ref, byIndex], `a reference {step, role} as model.${kind}s gives it, or {body, index}`, `a ${kind}`);
const paint = optional(flag("also answer what a picture draws of it, in `paint`; screenshot's `analysis` asks for it by itself"));
const faceHead = { body: string("its body"), index: integer("its place in the body's order of faces"), face: nullable(ref, "its reference; null: no name leads to it alone") };
const leftOut = array(object({ body: string(), why: string() }), {}, "bodies that were not looked at");

/* -------------------------------------------- inspect.surface_types, .colored_components ------------------------------------------- */

export const inspectSurfaceTypes = defineCommand({
  id: "inspect.surface_types",
  effects: "read-only",
  summary: "The faces of the design sorted by what surface each is held as (plane, cylinder, cone, sphere, torus, spline): how many, how much area, which ones, and a colour for each sort.",
  params: object({ bodies, types: optional(array(oneOf(SURFACE_WORDS), { min: 1, max: SURFACE_WORDS.length }, "list the faces of these sorts alone; the counts stay whole")), paint }),
  result: object({
    revision: integer("the design's revision"),
    faces: integer("all faces looked at"),
    types: array(object({ type: oneOf(SURFACE_WORDS), color: string("its colour in a picture"), count: integer(), area_mm2: number(), faces: optional(array(object(faceHead), {}, "which ones; left out for a sort `types` does not ask for")) }), {}, "the sorts there are, the most faces first"),
    left_out: leftOut,
    paint: paintResult,
  }),
  supported: ["every exact body, an imported one too: a cylinder that came in as a spline is told as a spline, and so cannot be picked as a hole"],
  rejected: ["a mesh body: it has no exact faces"],
  read: (p, doc) => measured("inspect.surface_types", () => {
    const world = worldOf(doc), asked = skinsAsked(doc, world, "inspect.surface_types", p);
    if ("error" in asked) return fail(asked.error);
    const rows = asked.skins.flatMap((s) => s.faces.map((f) => ({ type: surfaceWord(f.form.kind), area: f.form.area, body: s.name, index: f.index, face: f.ref })));
    const groups = new Map<SurfaceWord, typeof rows>();
    for (const r of rows) (groups.get(r.type) ?? groups.set(r.type, []).get(r.type)!).push(r);
    const types = [...groups].map(([type, list]) => ({ type, color: hue(SURFACE_WORDS.indexOf(type)), count: list.length, area_mm2: list.reduce((n, r) => n + r.area, 0), list })).sort((a, b) => b.count - a.count || (a.type < b.type ? -1 : 1));
    return ok({
      revision: doc.revision,
      faces: rows.length,
      types: types.map(({ list, ...t }) => ({ ...t, ...(!p.types || p.types.includes(t.type) ? { faces: list.map(({ body, index, face }) => ({ body, index, face })) } : {}) })),
      left_out: [...asked.left],
      ...(p.paint ? { paint: types.map((t) => ({ color: t.color, means: t.type, faces: t.list.map(({ body, index }) => ({ body, index })) })) } : {}),
    });
  }),
});

export const inspectColoredComponents = defineCommand({
  id: "inspect.colored_components",
  effects: "read-only",
  summary: "A colour for each component, with the bodies it has in the design, to tell the parts of an assembly apart in a picture; no appearance changes.",
  params: object({ components: optional(array(text(MAX_ID_CHARS, "a component by id or name"), { min: 1, max: 1000 }, "only these; default every component that has a body")), paint }),
  result: object({
    revision: integer("the design's revision"),
    components: array(object({ component: string("its id; \"root\" for the design itself"), name: string(), color: string("its colour in a picture"), bodies: array(string(), {}, "its bodies at every place it stands in, by world name") })),
    paint: paintResult,
  }),
  supported: ["every placement of a component in its one colour; the colour stays as long as the order of the components does"],
  read: (p, doc) => measured("inspect.colored_components", () => {
    const world = worldOf(doc), order = [ROOT_COMPONENT, ...doc.state.components.keys()].filter((c, i, all) => all.indexOf(c) === i);
    const asked = p.components?.map((c) => order.find((id) => id === c) ?? order.find((id) => componentNameOf(doc.state, id) === c) ?? { c });
    const wrong = asked?.findIndex((c) => typeof c === "object") ?? -1;
    if (wrong >= 0) return fail({ ...badParams("inspect.colored_components", `/components/${wrong}`, `a component of the design (component.list): ${order.map((c) => componentNameOf(doc.state, c)).slice(0, 20).join(", ")}`, p.components![wrong]) });
    const rows = order.flatMap((component, k) => {
      const own = [...world.bodies.values()].filter((b) => b.component === component).map((b) => b.name);
      return own.length && (!asked || asked.includes(component)) ? [{ component, name: componentNameOf(doc.state, component), color: hue(k), bodies: own }] : [];
    });
    return ok({ revision: doc.revision, components: rows, ...(p.paint ? { paint: rows.map((r) => ({ color: r.color, means: r.name, bodies: r.bodies })) } : {}) });
  }),
});

/* ---------------------------------------------------------- inspect.overhang --------------------------------------------------------- */

const ON_PLATE = 1e-4, ROUNDING = 1e-9, WORK = 20_000;
/** How finely curved faces are cut into triangles for their area, as a share of the part's size. */
const FINE = 2e-4;
const OVER = "#d55e00", SOUND = "#7d8a97", PLATE = "#56b4e9";

export const inspectOverhang = defineCommand({
  id: "inspect.overhang",
  effects: "read-only",
  summary: "What of a part needs support when it is printed standing as asked: every face that hangs over by more than the angle, how much of it, how steep, where, and how high above the plate.",
  params: object({
    bodies,
    direction: optional(union([point3("a vector in the world"), targetSchema], `a vector [x, y, z] or ${TARGET_WORDS}`, "up from the build plate; default [0, 0, 1]")),
    angle: optional(number("how far from upright a face may lean over without support, 0 to 90 degrees: 0 is a wall, 90 a ceiling; default 45")),
    angle_tolerance: optional(number("degrees added to the angle, 0 to 90; default 0")),
    each_on_plate: optional(flag("true: every body stands on a plate of its own, as bodies printed one by one do; default: one plate under the lowest point of all")),
    paint,
  }),
  result: object({
    revision: integer("the design's revision"),
    direction: point3("up, of length 1"),
    limit_deg: number("the angle with its tolerance"),
    passes: nullable(flag(), "true: no face hangs over more than that, by bounds over every face; false: some do; null: none was found, but not every face could be bounded"),
    total_area_mm2: number("of what hangs over"),
    steepest: nullable(object({ deg: number(), at: point3(), body: string(), index: integer() })),
    lowest: nullable(object({ height_mm: number("above the plate"), at: point3() }), "the lowest place that hangs over"),
    plates: array(object({ body: nullable(string(), "null: all bodies'"), level_mm: number("where the plate lies along the direction") })),
    faces: array(object({
      ...faceHead,
      surface: nullable(oneOf(SURFACE_WORDS), "null: triangles of a mesh body"),
      area_mm2: number("of the part of it that hangs over"),
      share: number("that over the whole face's area, 0 to 1"),
      steepest_deg: number(),
      at: point3("where it is steepest"),
      lowest_mm: number("the lowest height above the plate of what hangs over"),
      exact: flag("whether the area is the face's own (a flat face) or worked out over small triangles"),
    }), {}, "the faces that hang over, the largest area first"),
    on_plate: array(object({ body: string(), index: integer() }), {}, "faces that lie on the plate, which need no support"),
    unproven: array(object({ body: string(), index: integer(), up_to_deg: nullable(number(), "the steepest it can be; null: nothing is known") }), {}, "faces where no overhang was found and none could be ruled out"),
    method: string("how the numbers come about"),
    paint: paintResult,
  }),
  supported: ["exact bodies, bounded over every flat, round and spline face", "mesh bodies, triangle by triangle", "any build direction: compare the total of a few before printing"],
  rejected: ["bridges between two walls and supports that other faces get in the way of: only each face's own lean is measured", "upstream's shading that stays on in the view: take a screenshot with `analysis`"],
  check: (p) => {
    const range = (k: "angle" | "angle_tolerance") => (p[k] !== undefined && !(p[k]! >= 0 && p[k]! <= 90) ? badParams("inspect.overhang", `/${k}`, "0 to 90 degrees", p[k]) : null);
    return range("angle") ?? range("angle_tolerance");
  },
  read: (p, doc) => measured("inspect.overhang", () => {
    const ID = "inspect.overhang", world = worldOf(doc), rp = doc.replayer;
    const way = directionOf(doc, world, ID, (p.direction ?? [0, 0, 1]) as Direction, "/direction");
    if ("error" in way) return fail(way.error);
    const asked = skinsAsked(doc, world, ID, p);
    // A mesh body is measured too, by its triangles: asked by name it is no mistake here.
    const names = p.bodies ? [...new Set(p.bodies)] : [...world.bodies.keys()], lost = names.findIndex((n) => !world.bodies.has(n));
    if (lost >= 0) return fail({ ...unresolvedReference(names[lost], names[lost]!, [...world.bodies.keys()], "bodies"), context: { pointer: `/bodies/${lost}` } });
    const skins = new Map("error" in asked ? names.filter((n) => !isMeshBody(world.bodies.get(n)!.body)).flatMap((n) => { const s = skinsAsked(doc, world, ID, { bodies: [n] }); return "error" in s ? [] : s.skins; }).map((s) => [s.name, s] as const) : asked.skins.map((s) => [s.name, s] as const));
    const up = unit(way.way), limit = Math.min(90, (p.angle ?? 45) + (p.angle_tolerance ?? 0)), over = Math.sin(limit / DEG) + ROUNDING;
    const lean = (down: number) => Math.asin(Math.max(-1, Math.min(1, down))) * DEG;
    const drawn = names.map((name) => {
      const b = world.bodies.get(name)!, box = rp.measurePlaced(b.own, b.world).bbox, size = dist3(box.min, box.max);
      const mesh = rp.drawnMesh(b.body, Math.max(1e-3, Math.min(0.05, FINE * size))), P = mesh.positions;
      const at = (i: number): Vec3 => [P[3 * i]!, P[3 * i + 1]!, P[3 * i + 2]!];
      let low = Infinity;
      for (let i = 0; i < P.length / 3; i++) low = Math.min(low, dot(at(i), up));
      return { name, mesh, at, low, exact: skins.get(name) };
    });
    const floor = Math.min(...drawn.map((d) => d.low));
    type Row = { body: string; index: number; face: { step: string; role: string } | null; surface: SurfaceWord | null; area_mm2: number; share: number; steepest_deg: number; at: Vec3; lowest_mm: number; exact: boolean };
    const lowestAt = new Map<Row, Vec3>();
    const faces: Row[] = [], plate: { body: string; index: number }[] = [], unproven: { body: string; index: number; up_to_deg: number | null }[] = [];
    let work = 4 * WORK;
    for (const { name, mesh, at, low, exact } of drawn) {
      const ground = p.each_on_plate ? low : floor;
      mesh.faces.forEach((f, index) => {
        const row = exact?.faces.find((x) => x.index === index);
        if (exact && !row) return;
        let area = 0, whole = 0, steep = -1, where: Vec3 | null = null, lowest = Infinity, under: Vec3 | null = null;
        for (let i = f.start; i < f.start + f.count; i += 3) {
          const v = [0, 1, 2].map((j) => mesh.indices[i + j]!), q = v.map(at) as [Vec3, Vec3, Vec3], n = cross(sub(q[1], q[0]), sub(q[2], q[0])), a = len3(n) / 2;
          if (!(a > 0)) continue;
          whole += a;
          // A curved face's own normals at the corners, a mesh's the triangle's.
          const lie = -dot(scale(n, 1 / (2 * a)), up), down = exact ? v.map((j) => -(mesh.normals[3 * j]! * up[0] + mesh.normals[3 * j + 1]! * up[1] + mesh.normals[3 * j + 2]! * up[2])) : [lie, lie, lie];
          // A round face touches the plate along a line, whatever the triangles say.
          if ((!exact || row!.form.kind === "plane") && q.every((x) => dot(x, up) - ground <= ON_PLATE) && lie > 1 - 1e-9) continue;
          // The part of the triangle that leans over the limit, the lean taken to change evenly over it.
          const d = down.map((x) => x - over), cut: Vec3[] = [];
          for (let j = 0; j < 3; j++) {
            const k = (j + 1) % 3;
            if (d[j]! > 0) cut.push(q[j]!);
            if (d[j]! > 0 !== d[k]! > 0) cut.push(add(q[j]!, sub(q[k]!, q[j]!), d[j]! / (d[j]! - d[k]!)));
          }
          for (let j = 2; j < cut.length; j++) area += len3(cross(sub(cut[j - 1]!, cut[0]!), sub(cut[j]!, cut[0]!))) / 2;
          for (const c of cut) { const h = dot(c, up) - ground; if (h < lowest) (lowest = h), (under = c); }
          down.forEach((x, j) => { if (x > steep) (steep = x), (where = q[j]!); });
        }
        const flat = row?.form.kind === "plane", lies = flat && dot(row.form.normal, up) < -1 + 1e-9 && whole > 0 && steep < 0;
        if (lies || (!exact && whole > 0 && steep < 0)) return void plate.push({ body: name, index });
        if (area > 0 && where && steep > over) {
          const full = flat ? row!.form.area : whole;
          faces.push({ body: name, index, face: row?.ref ?? null, surface: row ? surfaceWord(row.form.kind) : null, area_mm2: flat ? full : area * (row ? row.form.area / whole : 1), share: flat ? 1 : area / whole, steepest_deg: lean(steep), at: plain(where), lowest_mm: lowest, exact: Boolean(flat) });
          if (under) lowestAt.set(faces.at(-1)!, plain(under));
          return;
        }
        if (!exact || flat || work <= 0) { if (exact && !flat) unproven.push({ body: name, index, up_to_deg: null }); return; }
        const net = rp.ask({ op: "faceNets", body: world.bodies.get(name)!.body, faces: [index] })[0]!;
        const bound = range(net, 1e-4, Math.min(WORK, work), (x) => jDot(x.n, vFixed(scale(up, -1), 2)));
        work -= bound?.work ?? 0;
        if (!bound || bound.max[1] > over + 1e-4) unproven.push({ body: name, index, up_to_deg: bound ? lean(bound.max[1]) : null });
      });
    }
    faces.sort((a, b) => b.area_mm2 - a.area_mm2 || (a.body < b.body ? -1 : a.body > b.body ? 1 : a.index - b.index));
    const top = faces.reduce<Row | null>((a, f) => (!a || f.steepest_deg > a.steepest_deg ? f : a), null), bottom = faces.reduce<Row | null>((a, f) => (!a || f.lowest_mm < a.lowest_mm ? f : a), null);
    const seen = new Set([...faces, ...plate].map((f) => `${f.index} ${f.body}`));
    const rest = drawn.flatMap(({ name, mesh }) => mesh.faces.flatMap((_, index) => (seen.has(`${index} ${name}`) ? [] : [{ body: name, index }])));
    return ok({
      revision: doc.revision,
      direction: plain(up),
      limit_deg: limit,
      passes: faces.length ? false : unproven.length ? null : true,
      total_area_mm2: faces.reduce((n, f) => n + f.area_mm2, 0),
      steepest: top && { deg: top.steepest_deg, at: top.at, body: top.body, index: top.index },
      lowest: bottom && { height_mm: bottom.lowest_mm, at: lowestAt.get(bottom) ?? bottom.at },
      plates: p.each_on_plate ? drawn.map((d) => ({ body: d.name, level_mm: d.low })) : drawn.length ? [{ body: null, level_mm: floor }] : [],
      faces,
      on_plate: plate,
      unproven,
      method: "flat faces by their own area and lean; curved faces over triangles that follow them closely, the part over the limit cut out of each; a face is ruled out by bounds over its whole extent",
      ...(p.paint ? { paint: [{ color: OVER, means: `leans over more than ${limit}°, all or part of it`, faces: faces.map(({ body, index }) => ({ body, index })) }, { color: PLATE, means: "on the plate", faces: plate }, { color: SOUND, means: "stands without support", faces: rest }].filter((x) => x.faces.length) } : {}),
    });
  }),
});

/* --------------------------------------------------------- inspect.control_net ------------------------------------------------------- */

const MAX_NET = 4000;

export const inspectControlNet = defineCommand({
  id: "inspect.control_net",
  effects: "read-only",
  summary: "The control points of spline faces in rows, with degrees, knots and weights: where a free surface is dense, uneven or kinked, and what its neighbours have to match.",
  params: object({ faces: array(named("face"), { min: 1, max: 100 }, "the faces"), body: optional(bodyName("the body they are on, where a reference is on several")), paint }),
  result: object({
    revision: integer("the design's revision"),
    nets: array(object({
      ...faceHead,
      count: object({ u: integer(), v: integer() }),
      degree: object({ u: integer(), v: integer() }),
      rational: flag("its points have weights"),
      knots: object({ u: array(number(), {}, "each as often as it counts"), v: array(number()) }),
      points: array(array(point3()), {}, "the control points in the design's space, a row along v for each place along u"),
      weights: optional(array(array(number()))),
      stored: nullable(object({ u: integer(), v: integer() }), "how many control points the kernel keeps for the whole surface, which a trimmed face may use a part of"),
      longest_leg_mm: number("the longest step between neighbours"),
      shortest_leg_mm: number(),
    })),
    paint: paintResult,
  }),
  supported: ["every spline face: the net over the knot spans the face uses, without knots that do nothing"],
  rejected: ["a flat or round face, which has no net: inspect.face_kernel_info gives its sizes", `more than ${MAX_NET} points in one call`],
  read: (p, doc) => measured("inspect.control_net", () => {
    const ID = "inspect.control_net", world = worldOf(doc), nets = [], drawn: { lines: Vec3[][]; points: Vec3[] } = { lines: [], points: [] };
    let total = 0;
    for (const [k, f] of p.faces.entries()) {
      const at = findEntity(doc, world, ID, "face", f, `/faces/${k}`, "index" in f ? undefined : p.body);
      if ("error" in at) return fail(at.error);
      const body = world.bodies.get(at.body)!.body;
      if (isMeshBody(body)) return fail(badParams(ID, `/faces/${k}`, `a face of an exact body: ${at.body} is a mesh`, f));
      const row = skinsAsked(doc, world, ID, { faces: [{ body: at.body, index: at.index }] });
      if ("error" in row) return fail(row.error);
      const face = row.skins[0]!.faces[0]!, kind = surfaceWord(face.form.kind), net = controlNet(doc.replayer.ask({ op: "faceNets", body, faces: [at.index] })[0]!);
      if (!net) return fail(badParams(ID, `/faces/${k}`, kind === "spline" || kind === "other" ? "a spline face the kernel gives in exact patches: this one is swept, turned or offset from something else, so it has no net of its own" : `a spline face: this one is a ${kind} (inspect.face_kernel_info gives its sizes)`, f));
      const count = { u: net.points.length, v: net.points[0]!.length };
      if ((total += count.u * count.v) > MAX_NET) return fail(badParams(ID, "/faces", `faces with at most ${MAX_NET} control points together`, p.faces.length));
      const lines = [...net.points, ...net.points[0]!.map((_, j) => net.points.map((r) => r[j]!))], legs = lines.flatMap((l) => l.slice(1).map((x, i) => dist3(x, l[i]!)));
      nets.push({ body: at.body, index: at.index, face: face.ref, count, degree: { u: net.degree[0], v: net.degree[1] }, rational: net.weights !== null, knots: { u: [...net.knots[0]], v: [...net.knots[1]] }, points: net.points.map((r) => r.map(plain)), ...(net.weights ? { weights: net.weights.map((r) => [...r]) } : {}), stored: face.form.net ? { u: face.form.net.poles[0]!, v: face.form.net.poles[1]! } : null, longest_leg_mm: Math.max(...legs), shortest_leg_mm: Math.min(...legs) });
      drawn.lines.push(...lines.map((l) => [...l]));
      drawn.points.push(...net.points.flat());
    }
    return ok({ revision: doc.revision, nets, ...(p.paint ? { paint: [{ color: "#f0e442", means: "control points and the lines that join neighbours", lines: drawn.lines, points: drawn.points }] as PaintRow[] } : {}) });
  }),
});

/* ------------------------------------------------------- inspect.curvature_comb ------------------------------------------------------ */

const COMB = ["#56b4e9", "#e69f00", "#00b48c", "#cc79a7"];
interface Tooth { readonly at: Vec3; readonly bend: Vec3; /** How much it bends, with a side on a flat curve and on a face. */ readonly k: number }
interface Row { readonly item: "curve" | "edge" | "face"; readonly name: string; readonly head: Record<string, unknown>; readonly teeth: readonly Tooth[]; readonly ends: readonly CurveEnd[] }

/** `n` places along a chain of pieces, each piece with its share by length, its ends among them. */
function along(pieces: readonly SpacePiece[], n: number): Tooth[] {
  const long = pieces.map((p) => { let sum = 0; for (let k = 1; k <= 16; k++) sum += dist3(piecePoint(p, k / 16), piecePoint(p, (k - 1) / 16)); return sum; }), all = long.reduce((a, b) => a + b, 0);
  let side: Vec3 | null = null;
  return Array.from({ length: n }, (_, i) => {
    let s = (all * i) / (n - 1), k = 0;
    while (k < pieces.length - 1 && s > long[k]!) s -= long[k++]!;
    const p = pieces[k]!, t = Math.min(1, long[k]! > 0 ? s / long[k]! : 0), bend = bendAt(p, t), size = len3(bend);
    if (!side && size > 1e-9) side = bend;
    return { at: plain(piecePoint(p, t)), bend, k: size < 1e-9 ? 0 : side && dot(bend, side) < 0 ? -size : size };
  });
}

export const inspectCurvatureComb = defineCommand({
  id: "inspect.curvature_comb",
  effects: "read-only",
  summary: "How the bend runs along sketch curves, edges and lines over a face, place by place: curvature, radius, where it turns over, how often it swells, and the jumps where curves meet; for judging fairness.",
  params: object({
    curves: optional(array(text(MAX_ID_CHARS), { min: 1, max: 200 }, "curves of a sketch, by id, flat or in space")),
    sketch: optional(text(MAX_ID_CHARS, "with `curves`: their sketch, by step id or name; default the open sketch")),
    edges: optional(array(named("edge"), { min: 1, max: 200 }, "edges of bodies")),
    faces: optional(array(named("face"), { min: 1, max: 50 }, "faces: along lines of constant u and of constant v")),
    body: optional(bodyName("the body of the edges and faces, where a reference is on several")),
    count: optional(integer("lines each way over a face, 1 to 20; default 4")),
    density: optional(integer("places along each curve, 3 to 2000; default 40")),
    scale: optional(number("how long a tooth is drawn for a bend of 1/mm, in mm²; default so that the longest is a fifth of all that is looked at")),
    places: optional(flag("false: leave the places out and answer the sums alone; default true")),
    paint,
  }),
  result: object({
    revision: integer("the design's revision"),
    combs: array(object({
      item: oneOf(["curve", "edge", "face"]),
      name: string("the curve's id, or the body with the edge's or face's index"),
      body: optional(string()),
      index: optional(integer()),
      ref: optional(nullable(ref)),
      line: optional(string("of a face: u or v, and which one")),
      max_curvature_per_mm: number("the strongest bend at a place looked at"),
      min_radius_mm: nullable(number(), "1 over it; null: it runs straight"),
      at: nullable(point3(), "where that is"),
      turns_over: integer("how often the bend goes to the other side"),
      swells: integer("how often the strength of the bend rises and falls again: 0 or 1 on a fair curve"),
      places: optional(array(tuple([point3("mm"), number("curvature, 1/mm, the other side negative")]), {}, "[place, curvature], evenly along it")),
    })),
    scale: number("the length of a drawn tooth for a bend of 1/mm"),
    joins: array(object({ items: tuple([integer(), integer()], "the two, as indices into `combs`"), at: point3(), angle_deg: number("0: tangent"), curvature_jump_per_mm: number("0 as well: the bend runs on") })),
    paint: paintResult,
  }),
  supported: ["the curves' own derivatives, never a drawn line", "flat and round faces, and spline faces the kernel gives in exact patches"],
  rejected: ["a mesh body", "upstream's `add` and `clear`: a read keeps nothing shown"],
  check: (p) => {
    const ID = "inspect.curvature_comb", size = (k: "count" | "density", lo: number, hi: number) => (p[k] !== undefined && !(p[k]! >= lo && p[k]! <= hi) ? badParams(ID, `/${k}`, `${lo} to ${hi}`, p[k]) : null);
    if (!p.curves && !p.edges && !p.faces) return badParams(ID, "/", "`curves`, `edges` or `faces`", p);
    if (p.sketch !== undefined && !p.curves) return badParams(ID, "/sketch", "only with `curves`", p.sketch);
    return size("count", 1, 20) ?? size("density", 3, 2000) ?? (p.scale !== undefined && !(p.scale > 0) ? badParams(ID, "/scale", "above 0", p.scale) : null);
  },
  read: (p, doc) => measured("inspect.curvature_comb", () => {
    const ID = "inspect.curvature_comb", world = worldOf(doc), rp = doc.replayer, n = p.density ?? 40, rows: Row[] = [];
    if (p.curves) {
      const id = sketchOf(doc, p.sketch);
      if (!id) return fail({ ...unresolvedReference(p.sketch ?? null, p.sketch ?? "", sketchesOnPath(doc).map((s) => s.name ?? s.id), "sketches") });
      const s = doc.state.sketches.get(id)!, at = componentWorld(doc.state.occurrences, s.component ?? ROOT_COMPONENT);
      for (const [k, c] of p.curves.entries()) {
        const read = pathCurves(s.model, placeFrame(at, s.frame), placeFrame(at, IDENTITY_FRAME), [c]);
        if (typeof read === "string") return fail(badParams(ID, `/curves/${k}`, `a curve of the sketch: ${read}`, c));
        rows.push({ item: "curve", name: c, head: {}, teeth: along(read[0]!.pieces, n), ends: endsOf(read[0]!.pieces) });
      }
    }
    for (const [k, e] of (p.edges ?? []).entries()) {
      const at = findEntity(doc, world, ID, "edge", e, `/edges/${k}`, "index" in e ? undefined : p.body);
      if ("error" in at) return fail(at.error);
      const body = world.bodies.get(at.body)!.body, row = edgeRows(doc, world, at.body).find((r) => r.index === at.index)!, pieces = rp.ask({ op: "edgePieces", body, at: row.shape.mid });
      if (!pieces?.length) return fail(badParams(ID, `/edges/${k}`, "an edge whose curve the kernel gives exactly", e));
      rows.push({ item: "edge", name: `${at.body} ${at.index}`, head: { body: at.body, index: at.index, ref: row.ref }, teeth: along(pieces, n), ends: endsOf(pieces) });
    }
    for (const [k, f] of (p.faces ?? []).entries()) {
      const skin = skinsAsked(doc, world, ID, { faces: [f], ...("index" in f || p.body === undefined ? {} : { bodies: [p.body] }) });
      if ("error" in skin) return fail({ ...skin.error, context: { ...skin.error.context, pointer: `/faces/${k}` } });
      const s = skin.skins[0]!, row = s.faces[0]!, net = rp.ask({ op: "faceNets", body: s.body.body, faces: [row.index] })[0]!, face = surfaceOver(net), inside = trimOf(net);
      if (!face || !inside) return fail(badParams(ID, `/faces/${k}`, "a flat or round face, or a spline face the kernel gives in exact patches", f));
      const count = p.count ?? 4, middle = (v: Iv) => (v[0] + v[1]) / 2, [du, dv] = net.domain;
      for (const dir of [0, 1] as const) for (let c = 0; c < count; c++) {
        const held = dir === 0 ? dv : du, run = dir === 0 ? du : dv, fixed = held[0] + ((held[1] - held[0]) * (c + 0.5)) / count, teeth: Tooth[] = [];
        for (let i = 0; i < n; i++) {
          // A hair inside the ends, which lie on the border.
          const t = run[0] + (run[1] - run[0]) * Math.min(1 - 1e-9, Math.max(1e-9, i / (n - 1))), box = (dir === 0 ? [exactly(t), exactly(fixed)] : [exactly(fixed), exactly(t)]) as [Iv, Iv];
          if (inside(box) === "out") continue;
          const at = face.at(...(boxJets(box) as [never, never])), d = (j: typeof at.s) => j.map((x) => middle(x.d[dir]!)) as unknown as Vec3, sd = d(at.s), nd = d(at.n), normal = at.n.map((x) => middle(x.v)) as unknown as Vec3, speed = dot(sd, sd);
          if (!(speed > 0) || ![...sd, ...nd].every(Number.isFinite)) continue;
          // How the face bends along the line, positive where it is hollow seen from outside.
          const bend = -dot(nd, sd) / speed;
          teeth.push({ at: plain(at.s.map((x) => middle(x.v)) as unknown as Vec3), bend: scale(normal, bend), k: Math.abs(bend) < 1e-9 ? 0 : bend });
        }
        if (teeth.length > 1) rows.push({ item: "face", name: `${s.name} ${row.index}`, head: { body: s.name, index: row.index, ref: row.ref, line: `${dir === 0 ? "u" : "v"}${c + 1}` }, teeth, ends: [] });
      }
    }
    const spots = rows.flatMap((r) => r.teeth.map((t) => t.at)), size = spots.length ? dist3([0, 1, 2].map((k) => Math.min(...spots.map((q) => q[k]!))) as unknown as Vec3, [0, 1, 2].map((k) => Math.max(...spots.map((q) => q[k]!))) as unknown as Vec3) : 0;
    const most = Math.max(0, ...rows.flatMap((r) => r.teeth.map((t) => Math.abs(t.k)))), drawn = p.scale ?? (most > 0 ? size / 5 / most : 1);
    const combs = rows.map((r) => {
      const top = r.teeth.reduce((a, t) => (Math.abs(t.k) > Math.abs(a.k) ? t : a)), strong = r.teeth.map((t) => Math.abs(t.k)), slack = 1e-4 * Math.max(...strong, 1e-9);
      let over = 0, last = 0, swells = 0, low = Infinity, rising = false, high = 0;
      for (const t of r.teeth) { const s = Math.sign(t.k); if (s && last && s !== last) over++; if (s) last = s; }
      for (const s of strong) {
        if (!rising) { low = Math.min(low, s); if (s > low + slack) (rising = true), (high = s); } else { high = Math.max(high, s); if (s < high - slack) swells++, (rising = false), (low = s); }
      }
      return {
        item: r.item,
        name: r.name,
        ...r.head,
        max_curvature_per_mm: Math.abs(top.k),
        min_radius_mm: top.k === 0 ? null : 1 / Math.abs(top.k),
        at: top.k === 0 ? null : top.at,
        turns_over: over,
        swells,
        ...(p.places === false ? {} : { places: r.teeth.map((t) => [t.at, t.k] as [Vec3, number]) }),
      };
    });
    const joins = rows.flatMap((a, i) => rows.slice(i + 1).flatMap((b, k) => joinsOf(a.ends, b.ends).map((j) => ({ items: [i, i + 1 + k] as [number, number], ...j }))));
    const tip = (t: Tooth) => add(t.at, t.bend, -drawn);
    return ok({
      revision: doc.revision,
      combs: combs as never,
      scale: drawn,
      joins,
      ...(p.paint ? { paint: rows.map((r, k) => ({ color: COMB[k % COMB.length]!, means: `bend of ${r.name}${r.head["line"] ? ` along ${String(r.head["line"])}` : ""}`, lines: [...r.teeth.map((t) => [t.at, tip(t)]), r.teeth.map(tip)] })) } : {}),
    });
  }),
});
