// inspect.classify_points, inspect.face_kernel_info, inspect.continuity, inspect.minimum_radius and inspect.thickness
// (upstream crates/engine/src/cmd/inspect.rs, sketch_inspect.rs and surface_analysis.rs with their schemas at
// ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): what the
// exact faces of the finished bodies are, how they meet, how tightly they bend and how much material lies behind them.
//
// Where NuoCAD differs:
// - A face or edge is named by its reference {step, role}, or by its body and index as model.faces and model.edges list
//   them; upstream also takes points, which model.select finds here. What upstream reads of the shown bodies only is read
//   of every body: an agent sees no view.
// - These are reads: what upstream leaves drawn in the view (the seams of a continuity analysis, the colours of a thickness
//   analysis, with `clear`, `add` and `focus`) is not kept.
// - inspect.thickness measures at places spread over each face (`samples`), where upstream takes the points its drawing
//   happens to have, and lists how many; neither proves that no thinner place lies between them, and the reply says so.

import { add, dist3, dot, scale, sub } from "../../geom/vec3.js";
import { IDENTITY_FRAME } from "../../geom/frame.js";
import { placeFrame } from "../../geom/placement.js";
import { piecePoint } from "../../kernel/spacePath.js";
import { isMeshBody } from "../../kernel/meshbody.js";
import { KernelFailure, type Body, type Vec3 } from "../../kernel/types.js";
import { MAX_ID_CHARS, ROOT_COMPONENT } from "../../log/document.js";
import { endsOf, joinsOf, tightestOn, type CurveEnd, type Tight } from "../curveBends.js";
import { curveWord, CURVE_WORDS, edgeRows, exactBody, faceRefsOf, faceRows, featureOfStep, findEntity, measured, plain, surfaceWord, SURFACE_WORDS, worldOf, type Named, type World } from "../entities.js";
import { badParams, fail, ok, unresolvedReference } from "../errors.js";
import { componentWorld } from "../occurrences.js";
import { defineCommand, sketchesOnPath, sketchOf, type ReadContext } from "../registry.js";
import { array, flag, integer, nullable, number, object, oneOf, optional, point3, string, text, tuple, union, type Infer } from "../schema.js";
import { pathCurves } from "../spacePath.js";
import { between } from "./inspect.clearance.js";
import { MAX_WORLD_NAME } from "./inspect.compare.js";
import { ref, sizesOf, faceShape } from "./model.js";

const bodyName = (what: string) => text(MAX_WORLD_NAME, what);
const byIndex = object({ body: bodyName("the body it is on"), index: integer("its place in the body's order") });
const named = (kind: "face" | "edge", what: string) => union([ref, byIndex], `a reference {step, role} as model.${kind}s gives it, or {body, index}`, what);

/* -------------------------------------------------- inspect.classify_points ------------------------------------------------- */

/** How near a point on the skin lies to the faces that hold it (mm): a corner's own reach. */
const ON_SKIN = 2e-5;

export const inspectClassifyPoints = defineCommand({
  id: "inspect.classify_points",
  effects: "read-only",
  summary: "Whether each of 1 to 256 points lies inside a body's material, outside it or on its skin, and on the skin which face is there and which way it looks: checks that material is where it should be.",
  params: object({
    body: bodyName("an exact body, by name (a further place of a component's body by its world name)"),
    points: array(point3("[x, y, z] in the design's space, mm"), { min: 1, max: 256 }, "the points"),
    face: optional(named("face", "on an edge or a corner, the face to name and to take the normal of, where the point lies on it; default the first in the body's order")),
  }),
  result: object({
    body: string("the body looked at"),
    results: array(object({ class: oneOf(["inside", "outside", "on"], "on: on the skin, as near as the body is exact"), face: optional(nullable(ref, "on: the face there; null: no name leads to it alone")), face_index: optional(integer("its place in the body's order of faces")), normal: optional(nullable(point3(), "on: that face's direction out of the material there, unit long; null where it has none (a cone's tip)")) }), {}, "one entry a point, in order"),
  }),
  supported: ["points on edges and corners, with `face` to choose whose normal counts", "open surface bodies: every point off them is outside"],
  rejected: ["a mesh body: it has no exact faces"],
  read: (p, doc) => measured("inspect.classify_points", () => {
    const ID = "inspect.classify_points", world = worldOf(doc), b = exactBody(ID, world, p.body);
    if ("error" in b) return fail(b.error);
    const chosen = p.face && findEntity(doc, world, ID, "face", p.face, "/face", p.body);
    if (chosen && "error" in chosen) return fail(chosen.error);
    if (chosen && chosen.body !== p.body) return fail(badParams(ID, "/face", `a face of ${p.body}`, p.face));
    const rp = doc.replayer, places = rp.ask({ op: "where", body: b.body, points: p.points });
    // Right beside a wall wound about an axis `where` can take a point for outside that is inside: the distance to the skin
    // has the side right there.
    const off = p.points.filter((_, k) => places[k] !== "on"), solid = places.includes("in") || rp.ask({ op: "measure", body: b.body }).closed;
    const deep = new Map(solid && off.length ? rp.signedDistances(b.body, off).map((d, k) => [off[k]!, d.distance < 0] as const) : []);
    return ok({
      body: p.body,
      results: p.points.map((at, k) => {
        if (places[k] !== "on") return { class: deep.get(at) ? ("inside" as const) : ("outside" as const) };
        const all = [...rp.ask({ op: "facesAt", body: b.body, at, within: ON_SKIN })].sort((x, y) => x - y);
        const face = chosen && all.includes(chosen.index) ? chosen.index : (all[0] ?? rp.signedDistances(b.body, [at])[0]!.face), normal = rp.ask({ op: "faceNormal", body: b.body, face, at });
        return { class: "on" as const, face: faceRefsOf(rp, world, p.body, [face])[0]!, face_index: face, normal: normal && plain(normal) };
      }),
    });
  }),
});

/* ------------------------------------------------- inspect.face_kernel_info ------------------------------------------------- */

const feature = object({ id: string("its step id"), name: string("its name in the timeline") });
const KINDS = ["plane", "cylinder", "cone", "sphere", "torus", "bezier", "spline", "revolution", "extrusion", "offset", "other"] as const;

export const inspectFaceKernelInfo = defineCommand({
  id: "inspect.face_kernel_info",
  effects: "read-only",
  summary: "How the kernel holds one face: what surface it is with its exact sizes, its spline net, the range it takes up, its borders and tolerance, and what made it; for finding out why an operation on it fails.",
  params: object({ body: bodyName("the body, by name"), face: union([integer("its index, as model.faces counts"), ref], "a face's index or reference {step, role}", "the face: its index as model.faces counts, or its reference") }),
  result: object({
    body: string("the body"),
    face: integer("its index"),
    ref: nullable(ref, "the reference a command takes; null: no name leads to it alone"),
    kind: oneOf(KINDS, "the surface the kernel stores"),
    surface_type: oneOf(SURFACE_WORDS, "the same in model.faces' words"),
    nurbs_form: flag("it is stored as a spline net"),
    net: optional(object({ degree: tuple([integer(), integer()]), points: tuple([integer(), integer()], "its control points along u and v"), knots: tuple([integer(), integer()], "its distinct knots"), rational: flag("its points have weights"), periodic: flag("it closes on itself along u or v") }, "a spline's net, along u and v")),
    forward: flag("the surface's own normal points out of the material"),
    loops: integer("its borders: 1 and one a hole"),
    edges: integer("the edges round it"),
    seam_edges: integer("edges where it meets itself, as a whole cylinder does"),
    vertices: integer("its corners"),
    edge_curves: array(object({ curve: oneOf(CURVE_WORDS, "what its edges run along"), count: integer() }), {}, "its edges by curve"),
    domain: tuple([tuple([number(), number()]), tuple([number(), number()])], "the range of its surface's u and v that it takes up; angles in radians, lengths in mm"),
    tolerance: number("how exactly it is held, mm"),
    area: number("mm²"),
    ...faceShape,
    made_by: nullable(feature, "the feature that made it; null for a face without a name"),
    body_built_by: feature,
  }),
  supported: ["every face of an exact body, an imported one too"],
  rejected: ["a mesh body: it has no exact faces", "the time a feature took to build, which upstream gives: NuoCAD keeps none"],
  read: (p, doc) => measured("inspect.face_kernel_info", () => {
    const ID = "inspect.face_kernel_info", world = worldOf(doc), b = exactBody(ID, world, p.body);
    if ("error" in b) return fail(b.error);
    const at = findEntity(doc, world, ID, "face", typeof p.face === "number" ? { body: p.body, index: p.face } : p.face, typeof p.face === "number" ? "" : "/face", p.body);
    if ("error" in at) return fail(at.error);
    const row = faceRows(doc, world, p.body)[at.index]!, f = row.form, name = featureOfStep(doc), n = f.net, pair = <T>(x: readonly T[]) => [x[0]!, x[1]!] as [T, T];
    const curves = new Map<(typeof CURVE_WORDS)[number], number>();
    for (const c of f.curves) curves.set(curveWord(c.kind), (curves.get(curveWord(c.kind)) ?? 0) + c.count);
    return ok({
      body: p.body,
      face: at.index,
      ref: row.ref,
      kind: f.kind,
      surface_type: surfaceWord(f.kind),
      nurbs_form: n !== null,
      ...(n ? { net: { degree: pair(n.degree), points: pair(n.poles), knots: pair(n.knots), rational: n.rational, periodic: n.periodic } } : {}),
      forward: !f.reversed,
      loops: f.loops,
      edges: f.edges,
      seam_edges: f.seams,
      vertices: f.vertices,
      edge_curves: [...curves].map(([curve, count]) => ({ curve, count })),
      domain: [pair(f.domain[0]), pair(f.domain[1])] as [[number, number], [number, number]],
      tolerance: f.tolerance,
      area: f.area,
      ...sizesOf(f),
      made_by: row.madeBy === null ? null : name(row.madeBy),
      body_built_by: name(b.step),
    });
  }),
});

/* ---------------------------------------------------- inspect.continuity ---------------------------------------------------- */

const ORDERS = ["g0", "g1", "g2", "g3", "g4"] as const;
const VERDICTS = ["smooth", "curvature_jump", "sharp", "gap"] as const;
const metric = (what: string) => nullable(object({ value: number(), at: point3("where it is worst"), edge_fraction: number("how far along the edge, 0 to 1") }), `${what}, where it is worst; null where no place along the edge gives one`);
const TOLERANCES = { gap_mm: 1e-3, angle_deg: 1, curvature_per_mm: 0.01, curvature_change_per_mm2: 1e-3, curvature_change_rate_per_mm3: 1e-4 };
const tolerance = (what: string, unset: number) => optional(between(0, 1e9, `${what}; default ${unset}`));

const continuityParams = object({
  body: optional(bodyName("one body, by name; default every exact body")),
  edges: optional(array(named("edge", "an edge"), { min: 1, max: 1000 }, "only these edges; default every edge")),
  samples: optional(between(3, 257, "how many places along each edge, its ends included, a whole number from 3 to 257; default 33")),
  gap_tolerance_mm: tolerance("a gap up to this still meets (G0), mm", TOLERANCES.gap_mm),
  angle_tolerance_deg: tolerance("an angle between the normals up to this is still tangent (G1), degrees", TOLERANCES.angle_deg),
  curvature_tolerance_per_mm: tolerance("a jump of the bend up to this is still even (G2), 1/mm", TOLERANCES.curvature_per_mm),
  curvature_change_tolerance_per_mm2: tolerance("a jump of how fast the bend changes across the edge up to this is G3, 1/mm²", TOLERANCES.curvature_change_per_mm2),
  curvature_change_rate_tolerance_per_mm3: tolerance("a jump of how fast that changes up to this is G4, 1/mm³", TOLERANCES.curvature_change_rate_per_mm3),
});
const continuityResult = object({
  evaluation: optional(string("the id view.status_details keeps this answer under for the rest of the session; absent on a copy")),
  samples: integer("places along each edge"),
  tolerances: object({ gap_mm: number(), angle_deg: number(), curvature_per_mm: number(), curvature_change_per_mm2: number(), curvature_change_rate_per_mm3: number() }, "those used"),
  bodies: array(
    object({
      body: string("its name"),
      edges: array(
        object({
          index: integer("its place in the body's order of edges"),
          edge: nullable(ref, "the reference a command takes; null: no name leads to it"),
          length_mm: number(),
          samples: integer("places measured"),
          gap_mm: metric("how far the faces lie apart"),
          normal_angle_deg: metric("the angle between their normals: 0 tangent, 90 at a box's edge"),
          curvature_jump_per_mm: metric("how much the bend across the edge differs: 1/radius where a round meets a flat face"),
          curvature_change_jump_per_mm2: metric("how much the change of that bend differs"),
          curvature_change_rate_jump_per_mm3: metric("how much the rate of that change differs"),
          order: nullable(oneOf(ORDERS), "the highest continuity every place meets within the tolerances; null: the faces do not even meet"),
          verdict: oneOf(VERDICTS, "smooth: G2 or better"),
        }),
        {},
        "edges between two faces",
      ),
      skipped: integer("edges that do not lie between two faces: a surface's own seam, an open border"),
    }),
    {},
    "one entry a body",
  ),
  summary: object({ edges: integer("measured"), smooth: integer(), curvature_jump: integer(), sharp: integer(), gap: integer(), skipped: integer(), orders: object({ g0: integer(), g1: integer(), g2: integer(), g3: integer(), g4: integer() }, "edges by the highest order they meet"), worst: nullable(oneOf(VERDICTS), "null: no edge was measured") }, "over all of them"),
  sampling: string("what the measure can miss"),
});

export type ContinuityResult = Infer<typeof continuityResult>;

/** Bodies and, of each, the edges a call names (all when it names none), by index. */
function edgesAsked(doc: ReadContext, world: World, id: string, p: { body?: string; edges?: readonly Named[] }) {
  const out = new Map<string, number[] | null>();
  if (p.body !== undefined) {
    const b = exactBody(id, world, p.body);
    if ("error" in b) return b;
  }
  if (!p.edges) {
    for (const b of p.body === undefined ? world.bodies.values() : [world.bodies.get(p.body)!]) if (!isMeshBody(b.body)) out.set(b.name, null);
    return out;
  }
  for (const [k, e] of p.edges.entries()) {
    const at = findEntity(doc, world, id, "edge", e, `/edges/${k}`, "index" in e ? undefined : p.body);
    if ("error" in at) return at;
    const list = out.get(at.body) ?? out.set(at.body, []).get(at.body)!;
    if (!list.includes(at.index)) list.push(at.index);
  }
  return out;
}

export const inspectContinuity = defineCommand({
  id: "inspect.continuity",
  effects: "read-only",
  summary: "How smoothly the two faces of each edge go on into each other: gap, angle, jump of the bend and of its change, with the order (G0 to G4) that holds along the whole edge.",
  params: continuityParams,
  result: continuityResult,
  supported: ["every edge between two faces, from the faces' exact derivatives", "a tolerance for each order"],
  rejected: ["mesh bodies: they are left out", "`add` and `clear`, which are about upstream's view"],
  check: (p) => (p.samples === undefined || Number.isInteger(p.samples) ? null : badParams("inspect.continuity", "/samples", "a whole number from 3 to 257", p.samples)),
  read: (p, doc) => measured("inspect.continuity", () => {
    const ID = "inspect.continuity", world = worldOf(doc), asked = edgesAsked(doc, world, ID, p), samples = p.samples ?? 33;
    if ("error" in asked) return fail(asked.error);
    const t = { gap_mm: p.gap_tolerance_mm ?? TOLERANCES.gap_mm, angle_deg: p.angle_tolerance_deg ?? TOLERANCES.angle_deg, curvature_per_mm: p.curvature_tolerance_per_mm ?? TOLERANCES.curvature_per_mm, curvature_change_per_mm2: p.curvature_change_tolerance_per_mm2 ?? TOLERANCES.curvature_change_per_mm2, curvature_change_rate_per_mm3: p.curvature_change_rate_tolerance_per_mm3 ?? TOLERANCES.curvature_change_rate_per_mm3 };
    const limits = Object.values(t), orders = { g0: 0, g1: 0, g2: 0, g3: 0, g4: 0 }, verdicts = { smooth: 0, curvature_jump: 0, sharp: 0, gap: 0 };
    let skipped = 0;
    const bodies = [...asked].map(([name, only]) => {
      const rows = edgeRows(doc, world, name).filter((e) => !only || only.includes(e.index)), body = world.bodies.get(name)!.body;
      const seams = rows.length ? doc.replayer.ask({ op: "seams", body, edges: rows.map((e) => e.shape.mid), samples }) : [];
      const edges = rows.flatMap((row, k) => {
        const s = seams[k];
        if (!s || !s.stations.length) return [];
        const apart = (two: readonly [number, number] | null) => (two ? Math.abs(two[0] - two[1]) : null);
        const worst = [(x: (typeof s.stations)[number]) => x.gap, (x: (typeof s.stations)[number]) => x.angle, (x: (typeof s.stations)[number]) => apart(x.bends), (x: (typeof s.stations)[number]) => apart(x.changes), (x: (typeof s.stations)[number]) => apart(x.rates)].map((read) => {
          let top: { value: number; at: Vec3; edge_fraction: number } | null = null;
          for (const x of s.stations) { const value = read(x); if (value !== null && value > (top?.value ?? -1)) top = { value, at: x.at, edge_fraction: x.share }; }
          return top;
        });
        const met = worst.findIndex((w, i) => w === null || w.value > limits[i]!), reached = (met < 0 ? ORDERS.length : met) - 1;
        const order = reached < 0 ? null : ORDERS[reached]!, verdict = order === null ? "gap" : reached === 0 ? "sharp" : reached === 1 ? "curvature_jump" : "smooth";
        if (order) orders[order]++;
        verdicts[verdict]++;
        return [{ index: row.index, edge: row.ref, length_mm: s.length, samples: s.stations.length, gap_mm: worst[0]!, normal_angle_deg: worst[1]!, curvature_jump_per_mm: worst[2]!, curvature_change_jump_per_mm2: worst[3]!, curvature_change_rate_jump_per_mm3: worst[4]!, order, verdict: verdict as (typeof VERDICTS)[number] }];
      });
      skipped += rows.length - edges.length;
      return { body: name, edges, skipped: rows.length - edges.length };
    });
    return ok({
      samples,
      tolerances: t,
      bodies,
      summary: { edges: bodies.reduce((n, b) => n + b.edges.length, 0), ...verdicts, skipped, orders, worst: [...VERDICTS].reverse().find((v) => verdicts[v] > 0) ?? null },
      sampling: `measured at ${samples} places along each edge: a worse place between two of them is not ruled out`,
    });
  }),
});

/* -------------------------------------------------- inspect.minimum_radius -------------------------------------------------- */

const radiusParams = object({
  curves: optional(array(text(MAX_ID_CHARS), { min: 1, max: 1000 }, "curves of a sketch, by id, flat or in space")),
  sketch: optional(text(MAX_ID_CHARS, "with `curves`: their sketch, by step id or name; default the open sketch")),
  edges: optional(array(named("edge", "an edge"), { min: 1, max: 1000 }, "edges of bodies")),
  faces: optional(array(named("face", "a face"), { min: 1, max: 1000 }, "faces of bodies")),
  body: optional(bodyName("the body whose edges or faces are meant; without a list, all its faces")),
});
const place = { min_radius: nullable(number(), "the smallest radius, mm; null: it does not bend"), at: nullable(point3(), "where that is") };
const radiusResult = object({
  items: array(object({ item: string("what was measured: curve, edge or face"), curve: optional(string("its id")), body: optional(string("its body")), index: optional(integer("its place in the body's order")), ref: optional(nullable(ref, "the reference a command takes")), ...place, note: optional(string("why it could not be measured")) }), {}, "in the order asked for: curves, edges, faces"),
  ...place,
  unmeasured: integer("items that could not be measured and are left out of min_radius"),
  joins: array(object({ items: tuple([integer(), integer()], "the two, as indices into `items`"), at: point3("where they meet"), angle_deg: number("how far the second turns from the first running on: 0 tangent, 90 square"), curvature_jump_per_mm: number("the difference of how they bend there: 0 at a tangent join is G2") }), {}, "where two of the curves and edges meet end to end, within 0.001 mm; the first 1000"),
});

export const inspectMinimumRadius = defineCommand({
  id: "inspect.minimum_radius",
  effects: "read-only",
  summary: "The smallest radius of sketch curves, edges or faces and where it is, which says what tool, hose or offset still fits; and how the curves and edges join where they meet.",
  params: radiusParams,
  result: radiusResult,
  supported: ["flat and 3D sketch curves, edges, faces; every face of every body when nothing is named", "joins: the angle and the jump of the bend where two curves or edges meet"],
  rejected: ["mesh bodies: they have no exact faces to read a radius from"],
  check: (p) => (p.sketch !== undefined && !p.curves ? badParams("inspect.minimum_radius", "/sketch", "only with `curves`", p.sketch) : null),
  read: (p, doc) => measured("inspect.minimum_radius", () => {
    const ID = "inspect.minimum_radius", world = worldOf(doc), rp = doc.replayer;
    type Item = { item: string; curve?: string; body?: string; index?: number; ref?: { step: string; role: string } | null; tight: Tight | null; note?: string; ends?: CurveEnd[] };
    const items: Item[] = [];
    if (p.body !== undefined) {
      const b = exactBody(ID, world, p.body);
      if ("error" in b) return fail(b.error);
    }
    if (p.curves) {
      const id = sketchOf(doc, p.sketch);
      if (!id) return fail({ ...unresolvedReference(p.sketch ?? null, p.sketch ?? "", sketchesOnPath(doc).map((s) => s.name ?? s.id), "sketches") });
      const s = doc.state.sketches.get(id)!, at = componentWorld(doc.state.occurrences, s.component ?? ROOT_COMPONENT);
      for (const [k, c] of p.curves.entries()) {
        const read = pathCurves(s.model, placeFrame(at, s.frame), placeFrame(at, IDENTITY_FRAME), [c]);
        if (typeof read === "string") return fail(badParams(ID, `/curves/${k}`, `a curve of the sketch: ${read}`, c));
        items.push({ item: "curve", curve: c, tight: tightestOn(read[0]!.pieces), ends: endsOf(read[0]!.pieces) });
      }
    }
    // Each one's radius by itself where a whole list fails, so one bad face does not hide the others.
    const tightest = (body: Body, faces: readonly number[], edges: readonly Vec3[]) => rp.ask({ op: "tightest", body, faces, edges });
    const each = <T>(list: readonly T[], all: (x: readonly T[]) => readonly (Tight | null)[]): { tight: Tight | null; note?: string }[] => {
      try {
        return all(list).map((tight) => ({ tight }));
      } catch (e) {
        if (!(e instanceof KernelFailure)) throw e;
        return list.length === 1 ? [{ tight: null, note: `the kernel could not measure it: ${e.detail}` }] : list.flatMap((x) => each([x], all));
      }
    };
    if (p.edges) {
      for (const [k, e] of p.edges.entries()) {
        const at = findEntity(doc, world, ID, "edge", e, `/edges/${k}`, "index" in e ? undefined : p.body);
        if ("error" in at) return fail(at.error);
        const body = world.bodies.get(at.body)!.body, row = edgeRows(doc, world, at.body).find((r) => r.index === at.index)!;
        items.push({ item: "edge", body: at.body, index: at.index, ref: row.ref, ...each([row.shape.mid], (m) => tightest(body, [], m).edges)[0]!, ends: endsOf(rp.ask({ op: "edgePieces", body, at: row.shape.mid }) ?? []) });
      }
    }
    const faces = new Map<string, number[]>();
    if (p.faces) {
      for (const [k, f] of p.faces.entries()) {
        const at = findEntity(doc, world, ID, "face", f, `/faces/${k}`, "index" in f ? undefined : p.body);
        if ("error" in at) return fail(at.error);
        (faces.get(at.body) ?? faces.set(at.body, []).get(at.body)!).push(at.index);
      }
    } else if (!items.length) {
      for (const b of p.body === undefined ? world.bodies.values() : [world.bodies.get(p.body)!]) if (!isMeshBody(b.body)) faces.set(b.name, rp.ask({ op: "faceForms", body: b.body }).map((_, k) => k));
    }
    for (const [body, list] of faces) {
      const refs = faceRefsOf(rp, world, body, list), read = each(list, (x) => tightest(world.bodies.get(body)!.body, x, []).faces);
      list.forEach((index, k) => items.push({ item: "face", body, index, ref: refs[k]!, ...read[k]! }));
    }
    const least = items.reduce<Tight | null>((a, x) => (x.tight && (!a || x.tight.radius < a.radius) ? x.tight : a), null);
    const same = (a: Item, b: Item) => a.item === b.item && a.curve === b.curve && a.body === b.body && a.index === b.index;
    const joins = items.flatMap((a, i) => (a.ends ? items.slice(i + 1).flatMap((b, k) => (b.ends && !same(a, b) ? joinsOf(a.ends!, b.ends).map((j) => ({ items: [i, i + 1 + k] as [number, number], ...j })) : [])) : [])).slice(0, 1000);
    return ok({
      items: items.map(({ tight, ends: _, ...x }) => ({ ...x, min_radius: tight?.radius ?? null, at: tight?.at ?? null })),
      min_radius: least?.radius ?? null,
      at: least?.at ?? null,
      unmeasured: items.filter((x) => x.note !== undefined).length,
      joins,
    });
  }),
});

/* ----------------------------------------------------- inspect.thickness ----------------------------------------------------- */

const MAX_THICKNESS = 1e6, DEFAULT_MIN = 1, DEFAULT_SAMPLES = 10;
/** The most places one call measures, over all its bodies. */
const MAX_PLACES = 20_000;
/** An edge that turns outward by more than this is a sharp one (upstream's), in degrees. */
const SHARP = 5;
const BALL_ROUNDS = 32;
/** A ball touches the skin when it comes this near (share of its radius, and mm). */
const TOUCHES = 1e-7;

const spot = { thickness: number("mm"), point: point3("on the skin"), face: integer("the face it is on, by index"), ref: nullable(ref, "that face's reference"), center: optional(point3("the ball's middle, with method ball")) };
const thicknessParams = object({
  bodies: optional(array(bodyName("a body"), { min: 1, max: 1000 }, "only these bodies, by name; default every solid body")),
  min: optional(number(`the thinnest wall wanted, mm, above 0; default ${DEFAULT_MIN}`)),
  max: optional(number("the thickest wall wanted, mm, above min; default none")),
  method: optional(oneOf(["ray", "ball"], "ray: straight in from the skin to the other side; ball: the largest ball that touches there and fits inside, which finds thick spots at junctions; default ray")),
  edge_margin: optional(number("leaves out places nearer than this to a sharp outer edge, where a wall always thins to nothing, mm; default 0")),
  places: optional(integer("how many thin places to list a body, 1 to 256: the thinnest of each face that has any; default none")),
  samples: optional(integer(`how many places across each face, each way, 2 to 64; default ${DEFAULT_SAMPLES}`)),
});
const thicknessResult = object({
  complete: flag("every place of every body was measured; false: below_min 0 is no pass"),
  incomplete: array(string(), {}, "what was not measured, and why"),
  method: oneOf(["ray", "ball"], "as measured"),
  bodies: array(
    object({
      body: string("its name"),
      measured: integer("places measured"),
      unmeasured: integer("places that gave no thickness"),
      near_edge: integer("places left out by edge_margin"),
      skipped: optional(string("why nothing was measured on it")),
      thinnest: nullable(object(spot), "null: nothing was measured"),
      thickest: nullable(object(spot), "null: nothing was measured"),
      below_min: nullable(integer(), "places thinner than min; null: nothing was measured"),
      above_max: optional(nullable(integer(), "with max: places thicker than it")),
      thin_places: optional(array(object({ ...spot, points: integer("how many thin places the face has") }), {}, "with places: the thinnest of each face that has some under min, thinnest first")),
    }),
    {},
    "one entry a body",
  ),
  thinnest: nullable(object({ body: string(), ...spot }), "over all bodies"),
  thickest: nullable(object({ body: string(), ...spot }), "over all bodies"),
  sampling: string("what the measure can miss"),
});

type Place = { readonly at: Vec3; readonly normal: Vec3; readonly face: number };
type Spot = { thickness: number; point: Vec3; face: number; center?: Vec3 };

/** How thick the material is behind each place, straight in. */
function byRay(doc: ReadContext, body: Body, places: readonly Place[]): (Spot | null)[] {
  return doc.replayer.ask({ op: "rays", body, rays: places.map((x) => ({ from: x.at, way: scale(x.normal, -1) })), least: 1e-6 }).map((hit, k) => hit && { thickness: hit.distance, point: places[k]!.at, face: places[k]!.face });
}

/** The ball that touches the skin at each place and fits inside: shrunk until nothing of the skin lies in it. */
function byBall(doc: ReadContext, body: Body, places: readonly Place[]): (Spot | null)[] {
  const { min, max } = doc.replayer.measure(body).bbox, widest = dist3(min, max);
  const radius = places.map(() => widest), done: (Spot | null)[] = places.map(() => null);
  let open = places.map((_, k) => k);
  for (let round = 0; round < BALL_ROUNDS && open.length; round++) {
    const centres = open.map((k) => add(places[k]!.at, places[k]!.normal, -radius[k]!)), near = doc.replayer.signedDistances(body, centres);
    open = open.filter((k, i) => {
      const { at, normal, face } = places[k]!, r = radius[k]!, { distance, closest } = near[i]!;
      if (Math.abs(distance) >= r * (1 - TOUCHES) - TOUCHES) {
        // Still as wide as the body: it touches nothing but its own place.
        if (distance < 0) done[k] = { thickness: 2 * r, point: at, face, center: centres[i]! };
        return false;
      }
      const to = sub(at, closest), inward = dot(to, normal);
      if (!(inward > 0)) return false;
      radius[k] = Math.min(r, dot(to, to) / (2 * inward));
      return radius[k]! > TOUCHES;
    });
  }
  return done;
}

const toSegment = (p: Vec3, a: Vec3, b: Vec3): number => {
  const d = sub(b, a), l = dot(d, d);
  return dist3(p, add(a, d, l > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), d) / l)) : 0));
};

/** The sharp edges of a body that turn outward, as runs of points. */
function sharpEdges(doc: ReadContext, body: Body): Vec3[][] {
  const rp = doc.replayer, edges = rp.ask({ op: "edgeShapes", body }).filter((e) => new Set(e.faces).size === 2);
  const turned = edges.flatMap((e) => {
    const [a, b] = [e.faces[0]!, e.faces[1]!].map((face) => rp.ask({ op: "faceNormal", body, face, at: e.mid })) as [Vec3 | null, Vec3 | null];
    return a && b && dot(a, b) < Math.cos((SHARP * Math.PI) / 180) ? [{ e, past: add(e.mid, sub(a, b), Math.min(1e-3, e.length * 1e-3)) }] : [];
  });
  const places = turned.length ? rp.ask({ op: "where", body, points: turned.map((x) => x.past) }) : [];
  return turned.filter((_, k) => places[k] === "out").map(({ e }) => (rp.ask({ op: "edgePieces", body, at: e.mid }) ?? []).flatMap((p) => (p.kind === "line" ? [p.from, p.to] : Array.from({ length: 65 }, (_, k) => piecePoint(p, k / 64)))));
}

export const inspectThickness = defineCommand({
  id: "inspect.thickness",
  effects: "read-only",
  summary: "How thick the material is behind each body's faces, by rays or by the largest ball inside: where it is thinnest and thickest, and how many places are under a wanted wall.",
  params: thicknessParams,
  result: thicknessResult,
  supported: ["ray and ball, measured on the exact faces at places spread over each face", "min, max, edge_margin, and the thin places of each face"],
  rejected: ["a proof that no wall is thinner: the places are samples, `samples` sets how close", "mesh bodies and open surfaces: listed as skipped", "`focus` and `clear`, which are about upstream's view"],
  check: (p) => {
    const no = (key: string, what: string, got: unknown) => badParams("inspect.thickness", `/${key}`, what, got), min = p.min ?? DEFAULT_MIN;
    if (!(min > 0 && min < MAX_THICKNESS)) return no("min", `mm above 0 and below ${MAX_THICKNESS}`, p.min);
    if (p.max !== undefined && !(p.max > min && p.max < MAX_THICKNESS)) return no("max", `mm above min (${min}) and below ${MAX_THICKNESS}`, p.max);
    if (p.edge_margin !== undefined && !(p.edge_margin >= 0 && p.edge_margin < MAX_THICKNESS)) return no("edge_margin", `mm from 0 to ${MAX_THICKNESS}`, p.edge_margin);
    if (p.places !== undefined && !(p.places >= 1 && p.places <= 256)) return no("places", "1 to 256", p.places);
    return p.samples === undefined || (p.samples >= 2 && p.samples <= 64) ? null : no("samples", "2 to 64", p.samples);
  },
  read: (p, doc) => measured("inspect.thickness", () => {
    const world = worldOf(doc), min = p.min ?? DEFAULT_MIN, method = p.method ?? "ray", across = p.samples ?? DEFAULT_SAMPLES, margin = p.edge_margin ?? 0;
    for (const [k, n] of (p.bodies ?? []).entries()) if (!world.bodies.has(n)) return fail({ ...unresolvedReference(n, n, [...world.bodies.keys()], "bodies"), context: { pointer: `/bodies/${k}`, ref: n, candidates: [...world.bodies.keys()] } });
    const incomplete: string[] = [];
    let left = MAX_PLACES;
    const bodies = [...new Set(p.bodies ?? world.bodies.keys())].map((name) => {
      const { body } = world.bodies.get(name)!, none = { body: name, measured: 0, unmeasured: 0, near_edge: 0, thinnest: null, thickest: null, below_min: null, ...(p.max === undefined ? {} : { above_max: null }) };
      const skip = (why: string) => { incomplete.push(`nothing was measured on ${name}: ${why}`); return { ...none, skipped: why }; };
      if (isMeshBody(body)) return skip("a mesh body has no exact faces");
      if (!doc.replayer.measure(body).closed) return skip("an open surface has no inside");
      let places: Place[];
      try {
        places = doc.replayer.ask({ op: "sampleFaces", body, faces: "all", across }).flatMap((list, face) => list.map((x) => ({ at: x.at, normal: x.normal, face })));
      } catch (e) {
        if (!(e instanceof KernelFailure)) throw e;
        return skip(`the kernel could not read its faces: ${e.detail}`);
      }
      const all = places.length;
      if (margin > 0) {
        const edges = sharpEdges(doc, body);
        places = places.filter((x) => !edges.some((run) => run.some((a, k) => k + 1 < run.length && toSegment(x.at, a, run[k + 1]!) < margin)));
      }
      const nearEdge = all - places.length, over = Math.max(0, places.length - left);
      // Past the limit every n-th place is taken, so each face keeps some.
      const taken = over ? places.filter((_, k) => Math.floor(((k + 1) * left) / places.length) > Math.floor((k * left) / places.length)) : places;
      left -= taken.length;
      const read = taken.length ? (method === "ray" ? byRay : byBall)(doc, body, taken) : [], found = read.flatMap((x) => x ?? []), unmeasured = places.length - found.length;
      if (over) incomplete.push(`${over} of ${places.length} places were not measured on ${name}: one call measures ${MAX_PLACES}; name fewer bodies or take fewer samples`);
      if (read.length > found.length) incomplete.push(`${read.length - found.length} of ${read.length} places gave no thickness on ${name}`);
      if (!found.length) return { ...none, unmeasured, near_edge: nearEdge };
      const refs = new Map<number, { step: string; role: string } | null>();
      const told = (s: Spot) => { if (!refs.has(s.face)) refs.set(s.face, faceRefsOf(doc.replayer, world, name, [s.face])[0]!); return { ...s, ref: refs.get(s.face)! }; };
      const extreme = (sign: 1 | -1) => told(found.reduce((a, b) => (sign * b.thickness < sign * a.thickness ? b : a)));
      const thin = found.filter((x) => x.thickness < min), byFace = new Map<number, { s: Spot; points: number }>();
      for (const s of thin) { const f = byFace.get(s.face); byFace.set(s.face, { s: f && f.s.thickness <= s.thickness ? f.s : s, points: (f?.points ?? 0) + 1 }); }
      return {
        body: name,
        measured: found.length,
        unmeasured,
        near_edge: nearEdge,
        thinnest: extreme(1),
        thickest: extreme(-1),
        below_min: thin.length,
        ...(p.max === undefined ? {} : { above_max: found.filter((x) => x.thickness > p.max!).length }),
        ...(p.places === undefined ? {} : { thin_places: [...byFace.values()].sort((a, b) => a.s.thickness - b.s.thickness || a.s.face - b.s.face).slice(0, p.places).map(({ s, points }) => ({ ...told(s), points })) }),
      };
    });
    const over = (key: "thinnest" | "thickest", sign: 1 | -1) => bodies.reduce<(Spot & { body: string; ref: { step: string; role: string } | null }) | null>((a, b) => { const s = b[key]; return s && (!a || sign * s.thickness < sign * a.thickness) ? { body: b.body, ...s } : a; }, null);
    return ok({
      complete: incomplete.length === 0,
      incomplete,
      method,
      bodies,
      thinnest: over("thinnest", 1),
      thickest: over("thickest", -1),
      sampling: `measured at up to ${across} × ${across} places across each face: a thinner spot between them is not ruled out`,
    });
  }),
});
