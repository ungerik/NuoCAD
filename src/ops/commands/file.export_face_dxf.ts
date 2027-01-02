// file.export_face_dxf (upstream crates/engine/src/cmd/face_dxf.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR
// Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): the outline and holes of one flat face as a 2D drawing at
// 1:1, without a sketch made for it.
//
// Where NuoCAD differs:
// - The face is named by its reference {step, role} or its place in the body's order too, not only by a point on it.
// - The core writes no files: the drawing comes back as text, and a host's `file` tool takes `path` (exportPath.ts).
// - The edges come from the kernel's exact curves, not from a sketch's projection: a flat face's edges lie in its plane,
//   so each is written as it is. Refused while a step does not build or a requirement is not met, as every export is.

import { dist3, dot, unit } from "../../geom/vec3.js";
import { toLocal } from "../../geom/frame.js";
import { piecePoint } from "../../kernel/spacePath.js";
import type { Body, Frame, Vec2, Vec3 } from "../../kernel/types.js";
import { drawingDxf, DxfRangeError, type DxfShape } from "../../sketch/dxf.js";
import { exactBody, faceRefsOf, findEntity, measured, plain, worldOf } from "../entities.js";
import { badParams, disabled, fail, ok } from "../errors.js";
import { exportGate } from "../exportGate.js";
import { EXPORT_PATH, pathRefused } from "../exportPath.js";
import { defineCommand, type ReadContext } from "../registry.js";
import { unmetRow } from "../requirement-params.js";
import { array, flag, integer, nullable, object, optional, point3, string, text, tuple, number, union } from "../schema.js";
import { faceFrame } from "../sketchplane.js";
import { MAX_WORLD_NAME } from "./inspect.compare.js";
import { ref } from "./model.js";

const ID = "file.export_face_dxf";

type Asks = Pick<ReadContext["replayer"], "ask">;

/** An edge that is no line, circle or arc, in the drawing's frame: an ellipse as one, any other as a spline with the same
 *  poles, knots and weights the kernel has it in. */
function freeEdge(rp: Asks, body: Body, mid: Vec3, f: Frame, oval: { readonly center: Vec3; readonly major: number; readonly minor: number } | null): DxfShape | null {
  const pieces = rp.ask({ op: "edgePieces", body, at: mid });
  const curves = (pieces ?? []).flatMap((p) => (p.kind === "bezier" ? [p] : []));
  if (!curves.length || curves.length !== pieces!.length) return null;
  const points = curves.map((c) => c.points.map((p) => toLocal(f, p)));
  const closed = Math.hypot(points[0]![0]![0] - points.at(-1)!.at(-1)![0], points[0]![0]![1] - points.at(-1)!.at(-1)![1]) <= 1e-7;
  if (oval) {
    const at = ellipseThrough(toLocal(f, oval.center), oval.major, oval.minor, curves.flatMap((c) => Array.from({ length: 9 }, (_, i) => toLocal(f, piecePoint(c, i / 8)))), closed);
    if (at) return at;
  }
  const degree = points[0]!.length - 1;
  if (points.some((p) => p.length !== degree + 1)) return null;
  // The pieces end to end: each joint a knot as many times as the degree, its pole once. Each piece's weights are scaled so
  // that a joint's pole has one weight, which changes no curve.
  const ctrl: Vec2[] = [points[0]![0]!], weights: number[] = [curves[0]!.weights?.[0] ?? 1], knots: number[] = Array<number>(degree + 1).fill(0);
  curves.forEach((c, k) => {
    const w = c.weights ?? points[k]!.map(() => 1), by = weights.at(-1)! / w[0]!;
    for (let i = 1; i <= degree; i++) ctrl.push(points[k]![i]!), weights.push(w[i]! * by);
    for (let i = 0; i < degree + (k === curves.length - 1 ? 1 : 0); i++) knots.push(k + 1);
  });
  const rational = weights.some((w) => Math.abs(w - weights[0]!) > 1e-12 * Math.abs(weights[0]!));
  return { kind: "spline", degree, ctrl, knots, ...(rational ? { weights } : {}), closed };
}

/** The ellipse with half axes `a` ≥ `b` about `c` that runs through `pts` in order, or null where they do not tell how it
 *  lies or it misses them. */
function ellipseThrough(c: Vec2, a: number, b: number, pts: readonly Vec2[], closed: boolean): DxfShape | null {
  if (!(b > 0) || a - b <= 1e-9 * a) return null;
  // r² = a²b² / (b² + (a² − b²) sin²(φ − θ)), so cos 2(φ − θ) is known at each point, linear in cos 2θ and sin 2θ.
  let cc = 0, cs = 0, ss = 0, cv = 0, sv = 0;
  for (const p of pts) {
    const x = p[0] - c[0], y = p[1] - c[1], r2 = x * x + y * y, sin2 = (a * a * b * b / r2 - b * b) / (a * a - b * b), v = 1 - 2 * sin2;
    const C = (x * x - y * y) / r2, S = (2 * x * y) / r2;
    cc += C * C, cs += C * S, ss += S * S, cv += C * v, sv += S * v;
  }
  const det = cc * ss - cs * cs;
  if (Math.abs(det) <= 1e-9 * cc * ss) return null;
  const turn = Math.atan2((cc * sv - cs * cv) / det, (ss * cv - cs * sv) / det) / 2, u: Vec2 = [Math.cos(turn), Math.sin(turn)];
  const param = (p: Vec2) => { const x = p[0] - c[0], y = p[1] - c[1]; return Math.atan2((-x * u[1] + y * u[0]) / b, (x * u[0] + y * u[1]) / a); };
  const on = (p: Vec2) => { const t = param(p), x = a * Math.cos(t), y = b * Math.sin(t); return Math.hypot(c[0] + x * u[0] - y * u[1] - p[0], c[1] + x * u[1] + y * u[0] - p[1]); };
  if (pts.some((p) => !(on(p) <= 1e-6 * Math.max(1, a)))) return null;
  const major: Vec2 = [a * u[0], a * u[1]], ratio = b / a, full = 2 * Math.PI, ahead = (d: number) => ((d % full) + full) % full;
  if (closed) return { kind: "ellipse", c, major, ratio, t0: 0, t1: full };
  // An ELLIPSE runs counter-clockwise: one that runs the other way is written from its end.
  const first = param(pts[0]!), last = param(pts.at(-1)!), ccw = ahead(param(pts[1]!) - first) < Math.PI;
  const t0 = ccw ? first : last;
  return { kind: "ellipse", c, major, ratio, t0: ahead(t0), t1: ahead(t0) + ahead((ccw ? last : first) - t0) };
}

/** The edges of the flat face `face` of `body` in the frame `f` of its plane; a string says which cannot be drawn. */
function faceShapes(rp: Asks, body: Body, face: number, f: Frame): DxfShape[] | string {
  const uses = new Map<number, number>();
  for (const k of rp.ask({ op: "edgeTopology", body }).faces[face]!.loops.flat()) uses.set(k, (uses.get(k) ?? 0) + 1);
  const shapes = new Map(rp.ask({ op: "edgeShapes", body }).map((e) => [e.index, e]));
  const out: DxfShape[] = [];
  for (const [k, n] of uses) {
    const e = shapes.get(k);
    // An edge the face stands on both sides of is no border of it.
    if (!e || n > 1) continue;
    const c = rp.ask({ op: "edgeCurve", body, at: e.mid });
    if (c?.kind === "line") out.push({ kind: "line", a: toLocal(f, c.a), b: toLocal(f, c.b) });
    else if (c?.kind === "circle") out.push({ kind: "circle", c: toLocal(f, c.center), r: c.r });
    else if (c?.kind === "arc") {
      const o = toLocal(f, c.center), turned = dot(c.normal, f.normal) < 0;
      const angle = (p: Vec3) => { const q = toLocal(f, p); return (Math.atan2(q[1] - o[1], q[0] - o[0]) * 180) / Math.PI; };
      const [from, to] = turned ? [c.b, c.a] : [c.a, c.b];
      out.push({ kind: "arc", c: o, r: dist3(c.a, c.center), a0: angle(from), a1: angle(to) });
    } else {
      const free = freeEdge(rp, body, e.mid, f, e.kind === "ellipse" && e.axis && e.radius !== null && e.minor !== null ? { center: e.axis.origin, major: e.radius, minor: e.minor } : null);
      if (!free) return `its edge ${k}, a ${e.kind}, has no exact curve to write`;
      out.push(free);
    }
  }
  return out;
}

export const fileExportFaceDxf = defineCommand({
  id: ID,
  effects: "read-only",
  summary: "One flat face's outline and holes as a DXF drawing at 1:1 in millimetres, seen from outside the body, for a laser, water jet or router: no sketch needed.",
  params: object({
    body: optional(text(MAX_WORLD_NAME, "the body, by name; needed with `point`, and with `face` where several bodies have a face of that name")),
    point: optional(point3("a point inside the flat face, mm (model.faces gives one for each)")),
    face: optional(union([ref, object({ body: text(MAX_WORLD_NAME), index: integer() })], "a reference {step, role} as model.faces gives it, or {body, index}", "the flat face, instead of `point`")),
    path: optional(nullable(text(1000, EXPORT_PATH))),
    proceed: optional(nullable(flag("true: export although a requirement fails, conflicts or is unknown (ask the user first)"))),
  }),
  result: object({
    dxf: string("the DXF file's text (AutoCAD 2000)"),
    entities: integer("how many entities it holds"),
    body: string("the body"),
    face: nullable(ref, "the face drawn, by reference; null: no name leads to it alone"),
    face_index: integer("its place in the body's order of faces"),
    holes: integer("how many of its borders are holes"),
    size: tuple([number(), number()], "how wide and high the drawing is, mm (a spline counted by its poles)"),
    plane: object({ origin: point3("the drawing's 0,0 in the design: the model's origin seen square to the face"), x: point3("its x axis"), y: point3("its y axis") }),
    requirements_unmet: optional(array(unmetRow, {}, "with proceed: the requirements the file went out with unmet")),
  }),
  supported: ["body with point, as upstream; face by reference or index (NuoCAD's)", "lines, circles, arcs and ellipses as themselves, any other curve as the spline the kernel has", "further places of a component's body, by world name", "path through the `file` tool of a host that writes files (nuocad-mcp): a .dxf file inside its directory"],
  rejected: ["a curved face (a sheet metal part's flat pattern is not ported)", "a surface body's face, which has no outside", "a mesh body's face: it has no exact faces"],
  check: (p) => {
    if ((p.point === undefined) === (p.face === undefined)) return badParams(ID, p.point === undefined ? "/point" : "/face", "`point` or `face`, one of the two", p.face);
    return p.point !== undefined && p.body === undefined ? badParams(ID, "/body", "the body the point is on", undefined) : null;
  },
  read: (p, doc) => {
    if (typeof p.path === "string") return fail(pathRefused(ID, p.path));
    const gate = exportGate(ID, doc, p.proceed === true);
    if (!gate.ok) return gate;
    return measured(ID, () => {
      const world = worldOf(doc), rp = doc.replayer;
      if (!world.bodies.size) return fail(disabled(ID, "the design has no body to export", "solid.extrude"));
      let name = p.body ?? "", index: number;
      if (p.body !== undefined) {
        const on = exactBody(ID, world, p.body);
        if ("error" in on) return fail(on.error);
      }
      if (p.face) {
        const at = findEntity(doc, world, ID, "face", p.face, "/face", p.body);
        if ("error" in at) return fail(at.error);
        ({ body: name, index } = at);
      }
      const b = exactBody(ID, world, name);
      if ("error" in b) return fail(b.error);
      const size = rp.ask({ op: "measure", body: b.body });
      if (!size.closed) return fail(badParams(ID, p.body === undefined ? "/face" : "/body", "a solid body: a surface body's face has no outside to be seen from", name));
      if (p.point) {
        // The second reach takes a point given in rounded numbers (upstream face_at).
        const reach = dist3(size.bbox.max, size.bbox.min), at = p.point;
        const found = [1e-6, 1e-4].map((k) => rp.ask({ op: "facesAt", body: b.body, at, within: reach * k + 1e-9 })).find((l) => l.length) ?? [];
        if (found.length !== 1) return fail(badParams(ID, "/point", found.length ? "a point inside one face: this one is on an edge that several faces share" : `a point on a face of ${name} (model.faces gives one for each)`, p.point));
        index = found[0]!;
      }
      const inside = rp.ask({ op: "faceInside", body: b.body, face: index! }), flat = inside && rp.ask({ op: "faceGeometry", body: b.body, at: inside });
      if (!flat?.plane) return fail(badParams(ID, p.point ? "/point" : "/face", "a flat face: only a flat face can be exported as a DXF", p.point ?? p.face));
      // The plane's origin is not exact where the face was found by a point near it: the plane through a point on the face.
      const normal = unit(flat.plane.normal), f = faceFrame(flat.plane.origin, normal);
      const shapes = faceShapes(rp, b.body, index!, f);
      if (typeof shapes === "string") return fail(badParams(ID, p.point ? "/point" : "/face", `a face whose edges can be drawn: ${shapes}`, p.point ?? p.face));
      if (!shapes.length) return fail(badParams(ID, p.point ? "/point" : "/face", "a face with edges", p.point ?? p.face));
      let made: ReturnType<typeof drawingDxf>;
      try {
        made = drawingDxf(shapes);
      } catch (e) {
        if (e instanceof DxfRangeError) return fail(badParams(ID, p.point ? "/point" : "/face", `a face that fits a DXF file (${e.message})`, p.point ?? p.face));
        throw e;
      }
      return ok({
        dxf: made.dxf,
        entities: made.entities,
        body: name,
        face: faceRefsOf(rp, world, name, [index!])[0]!,
        face_index: index!,
        holes: flat.loops.length - 1,
        size: [made.extent[1][0] - made.extent[0][0], made.extent[1][1] - made.extent[0][1]] as [number, number],
        plane: { origin: plain(f.origin), x: plain(f.xDir), y: plain(f.yDir) },
        ...gate.value,
      });
    });
  },
});
