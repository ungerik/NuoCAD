// The hostile-params pattern (porting guide §10; solidcraft crates/engine/src/tests.rs hostile_values and
// hostile_params_never_panic, at 578451de9388ba33580966cf0a486fdaa17e9eee): every command whose overlay entry has a
// paramsSchema, every key the schema names, every hostile value, sent as `{key: value}` and as the bare value on a
// session with a body, an open sketch and a rectangle. The answer is a result, never a throw and never Internal; a
// refusal commits nothing. As upstream, a call may also land (`{}` closes the sketch); it is undone before the next.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { DesignOps, type Meta } from "../src/ops/cadops.js";
import type { ErrorCode, Result } from "../src/ops/errors.js";
import { agentCall } from "./agent-call.js";
import { SKETCH_EDIT_KEYS } from "../src/ops/sketchops.js";
import { box, kernel, must, solver } from "./support.js";
import { sha256Bytes } from "../src/util/sha256.js";
import { shapes } from "./image-fixtures.js";
import { OWN_BY_ID } from "../src/ops/own-commands.js";
import { REGISTRY } from "../src/ops/commands/index.js";
import { toJsonSchema } from "../src/ops/schema.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
interface Entry { effects: string; paramsSchema: { properties?: Record<string, unknown> } | null }
const OVERLAY = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/cad-catalogue.overlay.json"), "utf8")) as { entries: Record<string, Entry> };

/** Upstream's hostile values (tests.rs:992-1025): the guide's six and what upstream added since. */
const HOSTILE: readonly unknown[] = [
  null, true, -1, 0, 1e308, -1e308, "", "nope", "1/0", "((((((((((1", "w = 20", "w =", "= 20", "mm = 5", "w = w", "w == 1/0",
  "a = = 3", "é = 1e308 * 10", `${"n".repeat(5000)} = 1`, [], [1e308, -1e308], [0, 0, 0], [[0, 0], [0, 0]], ["origin", "origin"],
  {}, { x: 1 }, [{ point: [0, 0] }], [{ body: "Body1", index: 999999 }],
];

const TYPED: readonly ErrorCode[] = ["UnknownCommand", "Disabled", "BadParams", "Conflict", "UnresolvedReference", "KernelFailed", "EvaluationFailed"];

let n = 0;
const meta = (ops: DesignOps, intent: string): Meta => ({ intent, expected_revision: ops.getState().revision, operationId: `hostile-${++n}` });

/** The design a hostile call starts from: a 40 × 30 × 20 body, an open sketch on XY (named, so sketch.redefine can
 *  name it) and a rectangle in it. */
function start(): DesignOps {
  const ops = new DesignOps(kernel, solver);
  box(ops);
  must(ops.sketch.create({ plane: "XY", name: "Hostile" }, meta(ops, "a sketch")));
  must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [5, 5] }, meta(ops, "a rectangle")));
  return ops;
}

/** What a later call depends on: the steps on the path, the open sketch and the bodies. */
const design = (ops: DesignOps) => {
  const s = ops.getState();
  return JSON.stringify({ steps: s.steps.map((x) => x.stepId), active: s.activeSketch, bodies: s.bodies.map((b) => b.name) });
};

/** One call, as an agent sends it (agent-call.ts): through execute, a read through the method execute names. */
const call = (ops: DesignOps, id: string, params: unknown): Result<unknown> => agentCall(ops, id, params, meta(ops, `hostile ${id}`));

/** A 40 × 20 PNG's header (the canvas seeds' image) and the asset name its bytes get. */
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 40, 0, 0, 0, 20, 8, 6, 0, 0, 0, 0, 0, 0, 0]);
const PIC = `assets/${sha256Bytes(PNG)}.png`;

/** The design the deeper calls start from: the rectangle's sketch with a free line, a circle held at R2 by a dimension,
 *  an arc, two free lines meeting at an end (for the curvature constraint), and last the YZ plane's trace projected as
 *  construction geometry (link j1, for sketch.break_link; last, so no other seed's ids move). */
function richer(): { ops: DesignOps; dimension: string } {
  const ops = start();
  must(ops.sketch.line({ points: [[10, 10], [20, 20]] }, meta(ops, "a free line, l5")));
  must(ops.sketch.circleCenter({ center: [30, 30], radius: 2 }, meta(ops, "a circle, c1")));
  must(ops.sketch.arcThreePoint({ start: [40, 10], end: [50, 10], through: [45, 13] }, meta(ops, "an arc, a1")));
  must(ops.sketch.line({ points: [[120, 0], [130, 0], [138, 6]] }, meta(ops, "two free lines meeting at an end, l6 and l7")));
  const d = must(ops.sketch.dimension({ entities: ["c1"], type: "radius", value: 2 }, meta(ops, "R2")));
  must(ops.sketch.project({ refs: [{ plane: "YZ" }], construction: true }, meta(ops, "the YZ trace, link j1")));
  // A canvas, Pic, on the open sketch's plane, away from its outlines (plan scans P3).
  must(ops.addAsset(PNG));
  must(ops.canvas.insert({ path: PIC, plane: "XY", center: [100, 100], width: 20, name: "Pic" }, meta(ops, "a reference image, Pic")));
  // 3D Sketch on, so the 3D drawing commands' seeds land (it changes nothing the planar commands read).
  must(ops.sketch.options({ sketch_3d: true }, meta(ops, "3D Sketch on")));
  // For the edits that want more than these: two lines in a row, a spline, and a circle as large as c1.
  const row = must(ops.sketch.line({ points: [[200, 0], [210, 0], [220, 0]], connect: false }, meta(ops, "two lines in a row"))).created!.curves;
  const spline = must(ops.sketch.splineFitPoint({ points: [[200, 20], [210, 25], [220, 20]] }, meta(ops, "a spline"))).created!.curves[0]!;
  const circle = must(ops.sketch.circleCenter({ center: [200, 50], radius: 2 }, meta(ops, "another circle"))).created!.curves[0]!;
  must(ops.sketch.constraintEqual({ a: "c1", b: circle }, meta(ops, "as large as c1")));
  expect([...row, spline]).toEqual(["l9", "l10", "s1"]);
  // A group, grp1, of a line of its own.
  const lone = must(ops.sketch.line({ points: [[200, 80], [210, 80]], connect: false }, meta(ops, "a line to group"))).created!.curves;
  must(ops.execute("sketch.group.make", { curves: lone }, meta(ops, "a group, grp1")));
  // A 3D line, w1, for the 3D constraints.
  expect(must(ops.sketch.line3d({ points: [[0, 0, 60], [20, 3, 60]] }, meta(ops, "a 3D line"))).created!.wires).toEqual(["w1"]);
  return { ops, dimension: d.created!.dimensions[0]! };
}

/** A call of each sketch command that lands on `richer`'s design: the deeper calls swap one key at a time for a hostile
 *  value, so the value reaches the command's own checks instead of the first missing key's. */
const SEEDS: Readonly<Record<string, (dimension: string) => Record<string, unknown>>> = {
  "sketch.rectangle.two_point": () => ({ p0: [60, 60], p1: [70, 70] }),
  "sketch.rectangle.center": () => ({ center: [80, 80], corner: [82, 83] }),
  "sketch.rectangle.three_point": () => ({ p0: [10, 40], p1: [20, 40], p2: [20, 45] }),
  "sketch.rectangle.rounded": () => ({ p0: [60, 0], p1: [70, 8], radius: 1 }),
  "sketch.line": () => ({ points: [[10, 50], [20, 50]] }),
  "sketch.line.midpoint": () => ({ mid: [30, 50], end: [33, 50] }),
  "sketch.circle.center": () => ({ center: [40, 60], radius: 3 }),
  "sketch.circle.two_point": () => ({ p0: [50, 60], p1: [54, 60] }),
  "sketch.circle.three_point": () => ({ p0: [60, 50], p1: [64, 50], p2: [62, 52] }),
  "sketch.arc.three_point": () => ({ start: [10, 70], end: [20, 70], through: [15, 73] }),
  "sketch.arc.center_point": () => ({ center: [30, 70], start: [33, 70], sweep: 90 }),
  "sketch.arc.tangent": () => ({ start: "l5.end", end: [25, 15] }),
  "sketch.polygon.inscribed": () => ({ center: [70, 30], radius: 3, sides: 6 }),
  "sketch.polygon.circumscribed": () => ({ center: [80, 30], radius: 3, sides: 5 }),
  "sketch.polygon.edge": () => ({ p0: [90, 0], p1: [93, 0], sides: 5 }),
  "sketch.slot.center_to_center": () => ({ p0: [0, 90], p1: [10, 90], width: 2 }),
  "sketch.slot.overall": () => ({ p0: [0, 100], p1: [10, 100], width: 2 }),
  "sketch.slot.center_point": () => ({ center: [30, 100], end: [35, 100], width: 2 }),
  "sketch.point": () => ({ point: [7, 7] }),
  "sketch.point3d": () => ({ point: [7, 7, 7] }),
  "sketch.line3d": () => ({ points: [[0, 0, 5], [10, 0, 5], [10, 10, 15]] }),
  "sketch.arc3d": () => ({ start: [10, 0, 5], through: [7, 7, 5], end: [0, 10, 5] }),
  "sketch.spline3d": () => ({ points: [[0, 20, 5], [10, 25, 10], [20, 20, 15]] }),
  "sketch.spline3d.control_point": () => ({ points: [[0, 30, 5], [10, 35, 10], [20, 30, 15], [30, 35, 20]] }),
  "sketch.options": () => ({ grid: false }),
  "sketch.constraint.horizontal_vertical": () => ({ line: "l5", mode: "horizontal" }),
  "sketch.constraint.coincident": () => ({ a: "l5.end", b: "c1" }),
  "sketch.constraint.tangent": () => ({ a: "l5", b: "c1" }),
  "sketch.constraint.equal": () => ({ a: "l5", b: "l1" }),
  "sketch.constraint.parallel": () => ({ a: "l5", b: "l2" }),
  "sketch.constraint.perpendicular": () => ({ a: "l5", b: "l1" }),
  "sketch.constraint.concentric": () => ({ a: "c1", b: "a1" }),
  "sketch.constraint.collinear": () => ({ a: "l5", b: "l1" }),
  "sketch.constraint.midpoint": () => ({ point: "c1.center", line: "l5" }),
  "sketch.constraint.fix": () => ({ entity: "l5.start" }),
  "sketch.constraint.symmetry": () => ({ a: "a1.start", b: "a1.end", line: "l2" }),
  "sketch.dimension": () => ({ entities: ["l5"], value: 12 }),
  "sketch.construction": () => ({ curves: ["l5"] }),
  "sketch.toggle_driven": (dimension) => ({ constraint: dimension }),
  "sketch.toggle_diameter": (dimension) => ({ constraint: dimension, diameter: true }),
  "sketch.loose_ends.tie": () => ({ within: 0.5 }),
  "sketch.auto_constrain_from_datum": () => ({ datum: "l5.start", include: ["direction", "sizes"] }),
  "sketch.spline.handles": () => ({ curve: "s1", set: [{ point: "s1.start", direction: 20, strength: 1.5 }] }),
  "sketch.group.open": () => ({ group: "grp1", edits: [{ command: "sketch.point", params: { point: [1, 2] } }, { command: "sketch.delete", params: { entities: ["$0.created.points.0"] } }], broken: "drop" }),
  "sketch.delete": () => ({ entities: ["l5"] }),
  "sketch.drag": () => ({ entity: "l5.end", to: [22, 24] }),
  "sketch.trim": () => ({ curve: "l5", at: [15, 15] }),
  "sketch.trim.path": () => ({ points: [[14, 16], [16, 14]] }),
  "sketch.break": () => ({ curve: "l2", at: [5, 5] }),
  "sketch.extend": () => ({ curve: "l5", at: [20, 20] }),
  "sketch.fillet": () => ({ point: "p3", radius: 1 }),
  "sketch.chamfer.equal_distance": () => ({ point: "p3", distance: 1 }),
  "sketch.chamfer.two_distance": () => ({ point: "p3", distance: 1, distance2: 0.5 }),
  "sketch.chamfer.distance_angle": () => ({ point: "p3", distance: 1, angle: 30 }),
  "sketch.mirror": () => ({ entities: ["l5"], line: "l1" }),
  "sketch.move": () => ({ entities: ["l5"], translate: [1, 1] }),
  "sketch.export_dxf": () => ({ units: "in", layers: "roles", join: true }),
  "sketch.ellipse": () => ({ center: [100, 60], major: [106, 60], minor_radius: 2 }),
  "sketch.spline.fit_point": () => ({ points: [[100, 70], [104, 74], [108, 70]] }),
  "sketch.spline.control_point": () => ({ points: [[100, 80], [104, 84], [108, 80], [112, 84]] }),
  "sketch.constraint.curvature": () => ({ a: "l6", b: "l7" }),
  "sketch.offset": () => ({ curves: ["l5"], distance: 2 }),
  "sketch.pattern.rectangular": () => ({ entities: ["c1"], count: 2, spacing: 10 }),
  "sketch.pattern.circular": () => ({ entities: ["c1"], center: [30, 40], count: 3 }),
  // Reference geometry (package 4): references that need no step id, so they land on any design.
  "sketch.project": () => ({ refs: ["origin"] }),
  "sketch.intersect": () => ({ refs: ["Z"] }),
  "sketch.include_3d": () => ({ refs: ["X"] }),
  "sketch.break_link": () => ({ link: "j1" }),
  "sketch.merge_lines": () => ({ curves: ["l9", "l10"] }),
  "sketch.move_points": () => ({ moves: [{ point: "l5.end", to: [22, 24] }], tolerance: 0.1 }),
  "sketch.detach_point": () => ({ curve: "l7", point: "l7.start", distance: 1 }),
  "sketch.unlink_curve_group": () => ({ curve: "c1", kind: "equal" }),
  "sketch.spline.reverse": () => ({ curve: "s1" }),
  "sketch.spline.fit_tolerance": () => ({ points: [[0, 120], [5, 122], [10, 120]], tolerance: 0.01 }),
  "sketch.blend_curve": () => ({ a: "l5.end", b: "l6.start", continuity: "g1" }),
  "sketch.construction_line": () => ({ mode: "angle", at: [60, 20], angle: 30, length: 10 }),
  "sketch.dimension_tolerance": (dimension) => ({ dimension, tolerance: { plus: 0.1, minus: 0.05 }, count: 2 }),
  "sketch.conic": () => ({ start: [100, 90], end: [110, 90], apex: [105, 96], rho: 0.4 }),
  "sketch.equation_curve": () => ({ x: "20 * cos(t)", y: "5 * sin(t)", start: 0, end: 90, tolerance: 0.1, coordinates: "cartesian", variable_unit: "number" }),
  "sketch.point.divide": () => ({ curve: "l5", segments: 3 }),
  "sketch.group.make": () => ({ curves: ["l5", "a1"], scale: "free", name: "Two" }),
  "sketch.group.ungroup": () => ({ group: "grp1" }),
  "sketch.group.edit": () => ({ group: "grp1", name: "Two", scale: "free", add: ["l5"] }),
  "sketch.line_type": () => ({ curves: ["l5"], type: "infinite" }),
  "sketch.circle.tangent": () => ({ curves: ["l5", "l9"], radius: 4, near: [100, 5] }),
  "sketch.text": () => ({ text: "A8", at: [300, 100], height: 4, align: "center", letter_spacing: 1 }),
  "sketch.slot.arc": () => ({ center: [300, 0], start: [310, 0], sweep: 90, width: 2 }),
  "sketch.rectangle.edge_center": () => ({ anchor: [300, 50], corner: [305, 60], direction: [1, 0] }),
  "sketch.spline.edit": () => ({ curve: "s1", insert: [{ at: [205, 24] }] }),
  "sketch.paste": () => ({ entities: ["l5", "c1"], at: [400, 0], values: "numbers" }),
  "sketch.transform": () => ({ entities: ["l5"], factor: 1.5, angle: 10, center: [0, 0], translate: [1, 1] }),
  "sketch.constraint.along_axis": () => ({ line: "w1", axis: "x" }),
  "sketch.constraint.on_plane": () => ({ point: "w1.end", plane: "xy" }),
  "sketch.freeze_link": () => ({ link: "j1" }),
  "sketch.remove_link": () => ({ link: "j1" }),
  "sketch.redefine": () => ({ sketch: "Hostile", plane: "XZ" }),
  // Package 5 (#23); sketch.inspect and sketch.solve are reads (agent-call.ts).
  "sketch.constraint.polygon": () => ({ lines: ["l1", "l2", "l3", "l4"] }),
  "sketch.auto_constrain": () => ({}),
  "sketch.insert_geometry": () => ({ points: [{ at: [0, 0] }] }),
  "sketch.inspect": () => ({}),
  "sketch.solve": () => ({}),
  // A shape with its typed dimensions in one step (upstream's id; NuoCAD built it before the id came into scope, 2026-12-04).
  "sketch.draw.dimensioned": () => ({ command: "sketch.line", params: { points: [[10, 120], [20, 120]] }, dimensions: { length: 10 } }),
  // Plan scans to sketches, P1 (docs/plans/2026-12-13-plan-scans.md): a drawing's text in, and a read of its box.
  "sketch.insert_svg": () => ({ text: '<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="10mm" viewBox="0 0 20 10"><rect width="20" height="10"/><circle cx="5" cy="5" r="2"/></svg>', at: [200, 200] }),
  "sketch.insert_dxf": () => ({ text: "0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n0\n20\n0\n11\n20\n21\n0\n0\nCIRCLE\n10\n5\n20\n5\n40\n2\n0\nENDSEC\n0\nEOF\n", at: [200, 200] }),
  "sketch.drawing_bounds": () => ({ text: '<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="10mm" viewBox="0 0 20 10"><rect width="20" height="10"/></svg>', fit: true }),
  // Plan scans P3: canvases, on the canvas Pic and its image asset.
  "canvas.insert": () => ({ path: PIC, plane: "XY", center: [150, 150], width: 20, angle: 10, opacity: 0.4, frame: "auto" }),
  "canvas.edit": () => ({ canvas: "Pic", opacity: 0.8, center: [101, 101], width: 25 }),
  "canvas.frame_sketch": () => ({ canvas: "Pic" }),
  "canvas.calibrate": () => ({ canvas: "Pic", a: [100, 100], b: [110, 100], distance: 20 }),
  "canvas.straighten": () => ({ canvas: "Pic", a: [100, 100], b: [110, 101], angle: 0 }),
  "canvas.delete": () => ({ canvas: "Pic" }),
  // Plan scans P4: Delete with the canvas selected, the lists upstream's app sends with it (delete.rs selection_params).
  "selection.delete": () => ({ canvases: ["Pic"], items: [], occurrences: [], joints: [], all_bodies: false, preserve_projection_link: true }),
  // Design properties (upstream #1015): a text property, and a key that is not there (removing it changes nothing).
  "document.metadata.set": () => ({ key: "author", value: "Jane Doe" }),
  "document.metadata.remove": () => ({ keys: ["author", "com.acme.tool"] }),
};

/** Implemented sketch commands without an authored schema: NuoCAD's own (no upstream id, so no catalogue entry), or an
 *  upstream id whose entry has no paramsSchema yet. They take the same hostile calls, with the keys the command itself takes. */
const OWN = Object.entries(SKETCH_EDIT_KEYS).filter(([id]) => !OVERLAY.entries[id]?.paramsSchema).map(([id, keys]) => ({ id, keys: [...keys] as string[] }));
/** Every command the hostile calls go to: each with an authored schema, and the implemented sketch commands without one. */
const withSchema = [
  ...Object.entries(OVERLAY.entries).filter(([, e]) => e.paramsSchema !== null).map(([id, e]) => ({ id, keys: Object.keys(e.paramsSchema!.properties ?? {}) })),
  ...OWN,
];

describe("hostile params", () => {
  // Value: protects=each seed lands, so the deeper calls below reach the commands' own checks; fails_when=a command's
  // params change and its seed no longer lands (the deeper calls would then test a refusal of the seed); why_new=the
  // single-key calls are each refused at the first missing key; seam=none; no_claim=what the seeds draw.
  it("every seed lands on the richer design, and fits its schema", () => {
    // A seed's command is implemented here, or at least named by the catalogue (a mistyped id fails either way).
    const implemented = new Set(new DesignOps(kernel, solver).listCommands().map((c) => c.id));
    expect(Object.keys(SEEDS).filter((id) => !OVERLAY.entries[id] && !OWN.some((o) => o.id === id))).toEqual([]);
    const refused = Object.entries(SEEDS).filter(([id]) => implemented.has(id)).flatMap(([id, seed]) => {
      const { ops, dimension } = richer();
      const r = call(ops, id, seed(dimension));
      return r.ok ? [] : [`${id}: ${r.error.code}: ${r.error.what}`];
    });
    expect(refused).toEqual([]);
    // A seed lands, so its command's schema must take it too.
    const ajv = new Ajv2020({ strict: false });
    const misfits = Object.entries(SEEDS).flatMap(([id, seed]) => {
      const schema = OVERLAY.entries[id]?.paramsSchema;
      if (!schema) return [];
      const v = ajv.compile(schema);
      return v(seed("k9")) ? [] : [`${id}: ${ajv.errorsText(v.errors)}`];
    });
    expect(misfits).toEqual([]);
  });

  it("covers every command with an authored schema, and the implemented sketch commands without one", () => {
    expect(withSchema.length).toBeGreaterThan(0);
    // Every implemented sketch command has a schema, or takes the hostile calls with its own keys.
    expect(Object.keys(SKETCH_EDIT_KEYS).filter((id) => !OVERLAY.entries[id]?.paramsSchema && !OWN.some((o) => o.id === id))).toEqual([]);
    expect(withSchema.map((c) => c.id)).toContain("sketch.draw.dimensioned");
  });

  for (const { id, keys } of withSchema) {
    it(`${id}: every key and the bare value, every hostile value: a typed result`, () => {
      const problems = sendAll(id, start, (send) => {
        for (const v of HOSTILE) {
          for (const k of keys) send({ [k]: v });
          send(v);
        }
      });
      expect(problems).toEqual([]);
    });
  }

  // Value: protects=a hostile value that reaches a command's own checks (every other key valid) is refused as a typed
  // error and commits nothing, or lands and undoes; fails_when=a check throws past the RangeError the edit turns into
  // BadParams (a NaN or a 1e308 reaching the solver or the kernel, a list read as a point), or a refusal leaves a step
  // behind; why_new=upstream's single-key calls stop at the first missing key; seam=none; no_claim=what a landed
  // hostile call draws.
  for (const { id, keys } of withSchema.filter((c) => SEEDS[c.id])) {
    it(`${id}: a landing call with one key hostile at a time: a typed result`, () => {
      let dimension = "";
      const fresh = () => {
        const r = richer();
        dimension = r.dimension;
        return r.ops;
      };
      const problems = sendAll(id, fresh, (send) => {
        for (const v of HOSTILE) for (const k of keys) send({ ...SEEDS[id]!(dimension), [k]: v });
      });
      expect(problems).toEqual([]);
    });
  }
});

// The 3D curves a sketch takes from the design name steps of it, so these start from a block, a bar and a drawn line.
describe("hostile params: curves and links from faces, bodies and sketches", () => {
  let ids = { block: "", bar: "", drawn: "", open: "", linked: "", link: "", upright: "", cut: "" };
  const fresh = (): DesignOps => {
    const ops = new DesignOps(kernel, solver), run = (id: string, p: Record<string, unknown>) => must(ops.execute(id as never, p as never, meta(ops, id)));
    const block = box(ops, { name: "Block" }).extrude.feature!, bar = run("solid.cylinder", { diameter: 10, height: 30, base: [80, 0, 0], operation: "new" }).feature!;
    const drawn = run("sketch.create", { plane: "XY", name: "Drawn" }).feature!;
    run("sketch.line", { points: [[5, 5], [30, 8]], connect: false });
    run("sketch.finish", {});
    const linked = run("sketch.create", { plane: "XY", name: "Linked" }).feature!;
    run("sketch.project", { refs: [{ face: { step: block, role: "top" } }] });
    run("sketch.finish", {});
    const link = (must(ops.read("sketch.references", { sketch: linked })) as unknown as { references: { link: string }[] }).references[0]!.link;
    const cut = run("sketch.create", { plane: { origin: [0, 0, 7], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "Cut" }).feature!;
    run("sketch.finish", {});
    const open = run("sketch.create", { plane: "XY", name: "Curves" }).feature!;
    run("sketch.point", { point: [3, 4] });
    const upright = (must(ops.read("model.edges", { body: "Block" })) as unknown as { edges: { edge: { step: string; role: string }; direction?: number[]; mid: number[] }[] }).edges.find((e) => e.mid[2] === 10)!.edge.role;
    ids = { block, bar, drawn, open, linked, link, upright, cut };
    return ops;
  };
  const line = () => ({ sketch: ids.drawn, curve: "l1" }), top = () => ({ step: ids.block, role: "top" });
  const seeds: Record<string, () => Record<string, unknown>[]> = {
    "sketch.helix": () => [
      { face: { step: ids.bar, role: "side" }, input: "turns", turns: 3, start: { angle: 20 }, end: { angle: 40 }, direction: "counterclockwise", sketch: ids.open },
      { face: { step: ids.bar, role: "side" }, input: "turns_and_pitch", turns: 3, pitch: 4, start: { point: [85, 0, 2] } },
    ],
    "sketch.intersection_curve": () => [{ a: { body: { step: ids.block } }, b: line(), sketch: ids.open }, { a: { face: top() }, b: line() }],
    "sketch.project_to_surface": () => [{ curves: [line()], face: top(), direction: "sketch", flip: false, past_edge: true, sketch: ids.open }, { curves: [line()], faces: [top()], direction: "face_normal" }],
    "sketch.constraint.pierce": () => [{ point: "p1", curve: { edge: { step: ids.block, role: ids.upright } }, crossing: 1, sketch: ids.open }, { point: "p1", curve: { edge: { step: ids.block, role: ids.upright } }, near: [0, 0] }],
    "sketch.repair_link": () => [{ link: ids.link, ref: { face: { step: ids.block, role: "bottom" } }, sketch: ids.linked }],
    "sketch.fit_curves_to_section": () => [{ body: { step: ids.block }, tolerance: 0.01, curves: "auto", near: [[0, 0]], construction: false, sketch: ids.cut }, { body: { step: ids.bar }, sketch: ids.cut }],
    "sketch.replace": () => [{ sketch: ids.open, from: ids.drawn, match: "place", breaking: "refuse" }, { sketch: ids.open, from: "Drawn", match: "none", map: [{ id: "p1", from: "l1.start" }] }],
    "sketch.update_references": () => [{ sketch: ids.linked, reproject: true }, {}],
  };
  /** The commands that fill the sketch on the bodies' middle, which has to be the open one. */
  const inCut = new Set(["sketch.fit_curves_to_section"]);
  for (const [id, seed] of Object.entries(seeds)) {
    it(`${id}: a landing call with one key hostile at a time: a typed result`, () => {
      const standing = (): DesignOps => {
        const ops = fresh();
        if (!inCut.has(id)) return ops;
        for (const [command, p] of [["sketch.finish", {}], ["sketch.edit", { sketch: ids.cut }]] as const) must(ops.execute(command, p, meta(ops, command)));
        return ops;
      };
      standing();
      for (let k = 0; k < seed().length; k++) {
        const ops = standing(), r = call(ops, id, seed()[k]!);
        expect(r.ok ? null : r.error.what).toBeNull();
      }
      const keys = Object.keys(OVERLAY.entries[id]!.paramsSchema!.properties ?? {});
      const problems = sendAll(id, standing, (send) => {
        for (let k = 0; k < seed().length; k++) for (const v of HOSTILE) for (const key of keys) send({ ...seed()[k]!, [key]: v });
        if (id === "sketch.project_to_surface") for (const v of HOSTILE) send({ ...seed()[0]!, curves: [line(), v] });
        if (id === "sketch.constraint.pierce") for (const v of HOSTILE) for (const curve of [{ sketch: v, curve: "l1" }, { ...line(), curve: v }, { ...line(), path: v }, { edge: v }]) send({ point: "p1", curve });
        if (id === "sketch.fit_curves_to_section") for (const v of HOSTILE) for (const more of [{ body: { step: v } }, { body: { step: ids.block, path: v } }, { near: [v] }, { near: [[0, v]] }]) send({ ...seed()[0]!, ...more });
        if (id === "sketch.replace") for (const v of HOSTILE) for (const more of [{ map: [v] }, { map: [{ id: v, from: "l1" }] }, { map: [{ id: "p1", from: v }] }, { values: [v] }, { values: [{ dimension: v, length: 5 }] }, { values: [{ dimension: "d1", length: v }] }]) send({ ...seed()[1]!, ...more });
        if (id === "sketch.helix") for (const v of HOSTILE) for (const key of ["angle", "point"]) send({ ...seed()[0]!, start: { [key]: v } });
      });
      expect(problems).toEqual([]);
    });
  }
});

describe("hostile params: canvas.to_sketch on a picture it traces (plan scans P5)", () => {
  // Value: protects=a hostile value reaching the tracer's own checks (the other keys valid, no sketch open, a picture
  // with shapes) is a typed refusal or a trace that undoes; fails_when=a point list, a tolerance or a name past the
  // params' checks throws in the tracer or the sketch it fills; why_new=richer()'s open sketch refuses every trace before
  // its params are read; seam=cadops.ts traceCanvas; no_claim=what a landed trace draws.
  const traced = (): DesignOps => {
    const ops = new DesignOps(kernel, solver);
    const path = must(ops.addAsset(shapes())).asset;
    must(ops.canvas.insert({ path, plane: "XY", center: [10, 5], width: 100, name: "Pic" }, meta(ops, "a drawing to trace")));
    return ops;
  };
  const seed = { canvas: "Pic", at: [[-2.5, 5], [40, 5]], tolerance: 10, name: "Traced" };
  it("the seeds land", () => {
    const r = call(traced(), "canvas.to_sketch", seed);
    expect(r.ok ? null : r.error.what).toBeNull();
    const regions = call(traced(), "canvas.to_sketch", { canvas: "Pic", regions: [{ at: [-2.5, 5], tolerance: 0 }, { at: [40, 5], tolerance: 20 }], keep_small_contours: true, resolution: 256 });
    expect(regions.ok ? null : regions.error.what).toBeNull();
  });
  it("canvas.to_sketch: a landing call with one key hostile at a time: a typed result", () => {
    const keys = Object.keys(OVERLAY.entries["canvas.to_sketch"]!.paramsSchema!.properties ?? {});
    expect(keys.sort()).toEqual(["at", "canvas", "keep_small_contours", "name", "regions", "resolution", "tolerance"]);
    // `regions` (0d753a90) with its own seed, since it refuses `at` and `tolerance` beside it.
    const regionSeed = { canvas: "Pic", regions: [{ at: [-2.5, 5], tolerance: 0 }, { at: [40, 5], tolerance: 20 }], keep_small_contours: true, resolution: 256, name: "Traced" };
    const problems = sendAll("canvas.to_sketch", traced, (send) => {
      for (const v of HOSTILE) for (const k of keys) send({ ...seed, [k]: v });
      for (const v of HOSTILE) for (const k of ["canvas", "regions", "keep_small_contours", "resolution", "name"]) send({ ...regionSeed, [k]: v });
      for (const v of HOSTILE) for (const k of ["at", "tolerance"]) send({ ...regionSeed, regions: [{ at: [-2.5, 5], tolerance: 0, [k]: v }] });
      // Points at the image's edges and corners, and the regions upstream's test feeds (hostile_region_params_never_panic).
      for (const at of [[-40, -20], [60, 30], [60, -20], [-40, 30], [-40.000001, 0], [1e-320, -1e-320], [-40, 30.5]]) send({ at, tolerance: 0 });
      for (const tolerance of [0, 1e-300, 99.999, 100]) send({ at: [-2.5, 5], tolerance });
    });
    expect(problems).toEqual([]);
  });
});

// The open sketch of richer() refuses a construction plane before its params are read, so these start from a block, a
// finished sketch and a plane, and one good call per way of placing the plane has one key hostile at a time.
describe("hostile params: construction planes on a block", () => {
  let ids = { block: "", sketch: "", plane: "" };
  const planed = (): DesignOps => {
    const ops = new DesignOps(kernel, solver);
    const { sketch, extrude } = box(ops, { p1: [40, 30], distance: 10, name: "Block" });
    const plane = must(ops.execute("construct.plane.offset", { base: "XY", offset: 30, name: "Shelf" }, meta(ops, "a plane")));
    ids = { block: extrude.feature, sketch: sketch.feature, plane: plane.feature };
    return ops;
  };
  const top = () => ({ face: { step: ids.block, role: "top" } });
  const edge = () => ({ edge: { step: ids.block, role: "side:l1|top" } });
  const seeds: Record<string, () => Record<string, unknown>[]> = {
    "construct.plane.offset": () => [{ base: top(), offset: 5, centred: false, reverse: true, name: "New" }, { base: "Shelf", through: { sketch: ids.sketch, point: "l2.start" } }, { base: { sketch: ids.sketch }, offset: 0 }],
    "construct.plane.at_angle": () => [
      { base: top(), axis: edge(), angle: 30, through_axis: true, reverse: true, name: "New" },
      { base: ids.plane, axis: { origin: [0, 0, 5], dir: [0, 1, 1] }, angle: 30, direction_only: true, pivot: { sketch: ids.sketch, point: "l2.start" } },
      { axis: { sketch: ids.sketch, curve: "l1" }, angle: 30 },
    ],
  };
  for (const [id, of] of Object.entries(seeds)) {
    it(`${id}: the seeds land and fit its schema`, () => {
      planed();
      const v = new Ajv2020({ strict: false }).compile(OVERLAY.entries[id]!.paramsSchema!);
      of().forEach((_, i) => {
        const r = call(planed(), id, of()[i]);
        expect(r.ok ? null : r.error.what).toBeNull();
        expect(v(of()[i]) ? null : v.errors).toBeNull();
      });
    });
    it(`${id}: a landing call with one key hostile at a time: a typed result`, () => {
      const keys = Object.keys(OVERLAY.entries[id]!.paramsSchema!.properties ?? {});
      const problems = sendAll(id, planed, (send) => {
        of().forEach((_, i) => {
          for (const v of HOSTILE) for (const k of keys) send({ ...of()[i], [k]: v });
        });
        // Hostile values inside the references, where a wrong face, a zero direction or a far point would reach the geometry.
        for (const v of HOSTILE) for (const k of ["face", "sketch", "edge", "vertex"]) send({ ...of()[0], base: { [k]: v } });
        if (id === "construct.plane.at_angle") for (const v of HOSTILE) for (const k of ["origin", "dir"]) send({ ...of()[1], axis: { origin: [0, 0, 5], dir: [0, 1, 1], [k]: v } });
      });
      expect(problems).toEqual([]);
    });
  }
});

describe("hostile params: solid.emboss on a box with a finished sketch on its top (plan scans P8)", () => {
  // Value: protects=a hostile value reaching the emboss's own checks (the other keys valid, no sketch open, a body and a
  // face) is a typed refusal or an emboss that undoes; fails_when=an offset, an angle, a face or a depth past the params'
  // checks throws in the placement, the slab or the kernel; why_new=richer()'s open sketch refuses every solid command
  // before its params are read; seam=cadops.ts emboss, replay.ts emboss; no_claim=what a landed emboss builds.
  let ids = { sketch: "", block: "" };
  const embossed = (): DesignOps => {
    const ops = new DesignOps(kernel, solver);
    const block = box(ops, { p1: [40, 30], distance: 10, name: "Block" }).extrude;
    const sketch = must(ops.sketch.create({ plane: { face: { step: block.feature, role: "top" } } }, meta(ops, "the logo's sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [5, 5], p1: [15, 15] }, meta(ops, "the logo")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    ids = { sketch: sketch.feature, block: block.feature };
    return ops;
  };
  const seed = () => ({ sketch: ids.sketch, profiles: "all", depth: 1, mode: "emboss", targets: ["Block"], face: { step: ids.block, role: "top" }, offset_x: 1, offset_y: 2, angle: 10 });
  it("the seed lands, and fits its schema", () => {
    const ops = embossed();
    const r = call(ops, "solid.emboss", seed());
    expect(r.ok ? null : r.error.what).toBeNull();
    const ajv = new Ajv2020({ strict: false });
    const v = ajv.compile(OVERLAY.entries["solid.emboss"]!.paramsSchema!);
    expect(v(seed()) ? null : ajv.errorsText(v.errors)).toBeNull();
  });
  it("solid.emboss: a landing call with one key hostile at a time: a typed result", () => {
    const keys = Object.keys(OVERLAY.entries["solid.emboss"]!.paramsSchema!.properties ?? {});
    expect(keys.sort()).toEqual(["angle", "depth", "face", "mode", "offset_x", "offset_y", "profiles", "sketch", "target_features", "targets"]);
    const problems = sendAll("solid.emboss", embossed, (send) => {
      for (const v of HOSTILE) for (const k of keys) send({ ...seed(), [k]: v });
      // Extremes that pass the params' checks: the largest offsets and angle, a depth past the body, a face by index.
      for (const extra of [{ offset_x: 1e6, offset_y: -1e6 }, { angle: 3600 }, { angle: -3600 }, { depth: 1e6 }, { depth: 1e-3 }, { face: { step: ids.block, index: 0 } }, { face: { step: ids.block, index: 999999 } }, { mode: "deboss", depth: 50 }]) send({ ...seed(), ...extra });
    });
    expect(problems).toEqual([]);
  });
});

describe("hostile params: solid.engrave on a box with a finished sketch on its top (plan scans P9)", () => {
  // Value: protects=a hostile value reaching the engrave's own checks (the other keys valid, no sketch open, a body and a
  // face) is a typed refusal or an engrave that undoes, its schema NuoCAD's own (src/ops/own-commands.ts: no overlay entry);
  // fails_when=a tool's number, a curve id, a face or a target past the params' checks throws in the tool's section, the
  // sweep or the kernel; why_new=new command (NuoCAD's own, so the overlay loop above does not reach it); seam=cadops.ts
  // engrave, replay.ts engrave; no_claim=what a landed engrave cuts.
  let ids = { sketch: "", block: "" };
  const engraved = (): DesignOps => {
    const ops = new DesignOps(kernel, solver);
    const block = box(ops, { p1: [40, 30], distance: 10, name: "Block" }).extrude;
    const sketch = must(ops.sketch.create({ plane: { face: { step: block.feature, role: "top" } } }, meta(ops, "the groove's sketch")));
    must(ops.sketch.line({ points: [[5, 15], [35, 15]] }, meta(ops, "the groove")));
    must(ops.sketch.arcThreePoint({ start: [10, 5], end: [30, 5], through: [20, 9] }, meta(ops, "a bow")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    ids = { sketch: sketch.feature, block: block.feature };
    return ops;
  };
  const schema = OWN_BY_ID.get("solid.engrave")!.paramsSchema as { properties: Record<string, unknown> };
  const seed = () => ({ sketch: ids.sketch, curves: ["l1", "a1"], tool: { shape: "v", angle: 60, depth: 1, tip_diameter: 0.2 }, targets: ["Block"], face: { step: ids.block, role: "top" } });
  it("the seed lands, and fits its schema", () => {
    const ops = engraved();
    const r = call(ops, "solid.engrave", seed());
    expect(r.ok ? null : r.error.what).toBeNull();
    const ajv = new Ajv2020({ strict: false });
    const v = ajv.compile(schema);
    expect(v(seed()) ? null : ajv.errorsText(v.errors)).toBeNull();
  });
  it("solid.engrave: every key and the bare value, and a landing call with one key hostile at a time: a typed result", () => {
    const keys = Object.keys(schema.properties);
    expect(keys.sort()).toEqual(["curves", "face", "sketch", "targets", "tool"]);
    const tools = [{ shape: "v", angle: 60, depth: 1 }, { shape: "ball", diameter: 2, depth: 1 }, { shape: "flat", diameter: 2, depth: 1 }];
    const problems = sendAll("solid.engrave", engraved, (send) => {
      for (const v of HOSTILE) {
        for (const k of keys) send({ [k]: v });
        send(v);
        for (const k of keys) send({ ...seed(), [k]: v });
        // Each tool's keys, one at a time.
        for (const t of tools) for (const k of [...Object.keys(t), "tip_diameter", "radius"]) send({ ...seed(), tool: { ...t, [k]: v } });
      }
      // Extremes that pass the params' checks: a tool deeper than the body, the widest and narrowest V, the smallest
      // tool, a huge ball (wider than the bow bends), a face by index, a tip wider than the groove's depth gives.
      for (const tool of [{ shape: "flat", diameter: 2, depth: 1e6 }, { shape: "v", angle: 170, depth: 1 }, { shape: "v", angle: 10, depth: 9 }, { shape: "v", angle: 90, depth: 1e-3 }, { shape: "ball", diameter: 1e6, depth: 1 }, { shape: "v", angle: 90, depth: 1, tip_diameter: 1e6 }]) send({ ...seed(), tool });
      for (const face of [{ step: ids.block, index: 0 }, { step: ids.block, index: 999999 }, { step: ids.block, role: "side:l1" }]) send({ ...seed(), face });
    });
    expect(problems).toEqual([]);
  });
});

describe("hostile params: sketch.sweep (extensions plan L6, NuoCAD's own read)", () => {
  // Value: protects=a hostile value reaching sketch.sweep's own checks (the other keys valid, a sketch with a driving
  // dimension) is a typed refusal or a clean read that commits nothing; fails_when=a huge/tiny step, bad dimension id,
  // bad point name or non-finite from/to throws or mutates the sketch; why_new=new own registry read (not in the
  // upstream overlay loop above); seam=DesignOps.read, sketch.sweep; no_claim=kinematic accuracy (sketch-sweep.test.ts).
  const schema = toJsonSchema(REGISTRY.get("sketch.sweep")!.params) as { properties: Record<string, unknown> };
  let dim = "";
  const sweepable = (): DesignOps => {
    const r = richer();
    dim = r.dimension;
    return r.ops;
  };
  const seed = () => ({ sketch: "Hostile", dimension: dim, from: 2, to: 4, steps: 4, refine: 0.01, points: ["c1.center"] });
  it("the seed lands, and fits its schema", () => {
    const ops = sweepable();
    const r = call(ops, "sketch.sweep", seed());
    expect(r.ok ? null : r.error.what).toBeNull();
    const ajv = new Ajv2020({ strict: false });
    const v = ajv.compile(schema);
    expect(v(seed()) ? null : ajv.errorsText(v.errors)).toBeNull();
  });
  it("sketch.sweep: every key and the bare value, and a landing call with one key hostile at a time: a typed result", () => {
    const keys = Object.keys(schema.properties);
    expect(keys.sort()).toEqual(["dimension", "from", "points", "refine", "sketch", "step", "steps", "to"]);
    const problems = sendAll("sketch.sweep", sweepable, (send) => {
      for (const v of HOSTILE) {
        for (const k of keys) send({ [k]: v });
        send(v);
        for (const k of keys) send({ ...seed(), [k]: v });
      }
      // Extremes that pass the schema: tiny step (too many samples), both step and steps, negative length, reversed range.
      for (const extra of [{ step: 1e-9, steps: undefined }, { step: 0.5, steps: 4 }, { from: -1, to: 2 }, { from: 4, to: 2 }, { from: 2, to: 2 }, { points: ["no_such_point"] }]) {
        send({ ...seed(), ...extra });
      }
    });
    expect(problems).toEqual([]);
  });
});

describe("hostile params: component.apply_link_update (extensions plan A3a, NuoCAD's own command)", () => {
  // Value: protects=a hostile value reaching component.apply_link_update's own checks (a valid linked STEP import in the
  // design) is a typed refusal or a clean update that undoes; fails_when=a bad step id, unknown asset path, malformed
  // link record or out-of-range body_index throws or commits a partial refusal; why_new=new own registry command (not in
  // the upstream overlay loop above); seam=DesignOps.execute, component.apply_link_update; no_claim=face matching.
  const schema = toJsonSchema(REGISTRY.get("component.apply_link_update")!.params) as { properties: Record<string, unknown> };
  const STEP_A = new TextEncoder().encode("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n");
  const STEP_B = new TextEncoder().encode("ISO-10303-21;\nHEADER;\n/* v2 */\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n");
  const stepBox = (w: number): Uint8Array => {
    const tmp = new DesignOps(kernel, solver);
    box(tmp, { p0: [0, 0], p1: [w, 10] });
    return new TextEncoder().encode(must(tmp.file.exportStep({ name: "Part" })).data);
  };
  let bytesA: Uint8Array | null = null;
  let bytesB: Uint8Array | null = null;
  let stepId = "";
  let assetB = "";
  const linked = (): DesignOps => {
    bytesA ??= stepBox(10);
    bytesB ??= stepBox(12);
    const ops = new DesignOps(kernel, solver);
    const a = must(ops.addAsset(bytesA)).asset;
    assetB = must(ops.addAsset(bytesB)).asset;
    const ins = must(ops.execute("file.insert_step", { path: a, name: "Part", link: { file: "part.step" } }, meta(ops, "insert linked STEP")));
    stepId = ins.feature!;
    return ops;
  };
  const seed = () => ({ updates: [{ step: stepId, path: assetB, link: { file: "part.step" } }] });
  it("the seed lands, and fits its schema", () => {
    const ops = linked();
    const r = call(ops, "component.apply_link_update", seed());
    expect(r.ok ? null : r.error.what).toBeNull();
    const ajv = new Ajv2020({ strict: false });
    const v = ajv.compile(schema);
    expect(v(seed()) ? null : ajv.errorsText(v.errors)).toBeNull();
  });
  it("component.apply_link_update: every key, item key and bare value, every hostile value: a typed result", () => {
    const keys = Object.keys(schema.properties);
    expect(keys).toEqual(["updates", "keep_units"]);
    const itemKeys = ["step", "path", "link", "body_index"];
    const problems = sendAll("component.apply_link_update", linked, (send) => {
      for (const v of HOSTILE) {
        send({ updates: v });
        send({ ...seed(), keep_units: v });
        send(v);
        for (const k of itemKeys) send({ updates: [{ ...seed().updates[0], [k]: v }] });
        for (const k of ["file", "relative", "handle"]) send({ updates: [{ ...seed().updates[0], link: { file: "part.step", [k]: v } }] });
      }
      // Valid schema extremes: empty updates, duplicate step, non-STEP/missing assets, out-of-range body_index.
      for (const extra of [
        { updates: [] },
        { updates: [seed().updates[0], seed().updates[0]] },
        { updates: [{ step: stepId, path: `assets/${sha256Bytes(STEP_A)}.step` }] },
        { updates: [{ step: stepId, path: `assets/${sha256Bytes(STEP_B)}.step`, body_index: 999 }] },
        { updates: [{ ...seed().updates[0], body_index: 5 }] },
      ]) {
        send(extra);
      }
    });
    expect(problems).toEqual([]);
  });
});

/** Sends each call of `calls` to a session from `fresh` and lists what is not a typed result: a throw, Internal, an
 *  unknown code, or a refusal that committed. A call that lands is undone (or the session started again). */
function sendAll(id: string, fresh: () => DesignOps, calls: (send: (params: unknown) => void) => void): string[] {
  let ops = fresh();
  const before = design(ops);
  const problems: string[] = [];
  calls((params) => {
    const label = `${id} ${JSON.stringify(params)?.slice(0, 120)}`;
    const revision = ops.getState().revision;
    let r: Result<unknown>;
    try {
      r = call(ops, id, params);
    } catch (e) {
      problems.push(`${label}: threw ${(e as Error).message}`);
      ops = fresh();
      return;
    }
    if (!r.ok) {
      if (!TYPED.includes(r.error.code)) problems.push(`${label}: ${r.error.code}: ${r.error.what}`);
      if (r.error.sideEffects !== "none" || ops.getState().revision !== revision) problems.push(`${label}: a refusal committed (${r.error.sideEffects})`);
      return;
    }
    // It landed: undo it, or start again where undo cannot reach the same design.
    if (ops.getState().revision !== revision && (!ops.undo(meta(ops, "undo the hostile call")).ok || design(ops) !== before)) ops = fresh();
  });
  return problems;
}
