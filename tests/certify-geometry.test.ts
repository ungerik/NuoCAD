// document.certify_geometry (docs/plans/2027-01-01-agent-command-interfaces.md): what blends, patches and offsets promise,
// proven, disproven or left open over the whole of each shape, never from samples alone.

import { beforeAll, describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

type Reply = OpResult & Record<string, any>;
const ID = "document.certify_geometry";
const fresh = () => new DesignOps(kernel, solver);
const run = (ops: DesignOps, command: string, params: Record<string, unknown>) => must(ops.execute(command, params, meta(ops, command))) as Reply;
const read = (ops: DesignOps, command: string, params: Record<string, unknown> = {}) => must(ops.read(command, params)) as any;
const certify = (ops: DesignOps, params: Record<string, unknown> = {}) => read(ops, ID, params);
const no = (ops: DesignOps, params: Record<string, unknown>, code = "BadParams") => refused(ops.read(ID, params), code as never);
const edges = (ops: DesignOps, body: string) => read(ops, "model.edges", { body }).edges as any[];
const faces = (ops: DesignOps, body: string) => read(ops, "model.faces", { body }).faces as any[];
const asIs = (ops: DesignOps) => JSON.stringify([ops.entries(), ops.revision, ops.getState()]);
const kinds = (r: any) => r.claims.map((c: any) => c.kind);

/** Two cylinders across each other, Ø20 and Ø12, with 1 mm round where they meet: a blend no formula describes. */
function tee() {
  const ops = fresh();
  run(ops, "solid.cylinder", { diameter: 20, height: 60, base: [0, 0, -30], name: "Tee" });
  run(ops, "solid.cylinder", { diameter: 12, height: 30, base: [0, 0, 0], axis: [1, 0, 0], operation: "join", targets: ["Tee"] });
  const where = edges(ops, "Tee").filter((e) => Math.hypot(e.mid[0], e.mid[1]) < 10.001 && Math.abs(e.mid[2]) < 7 && e.mid[0] > 1);
  const round = run(ops, "solid.fillet", { edges: where.map((e) => e.edge), radius: 1 }).feature!;
  return { ops, round };
}
function block(shell?: Record<string, unknown>) {
  const ops = fresh();
  run(ops, "solid.box", { corner: [0, 0, 0], length: 40, width: 30, height: 20, name: "Block" });
  const up = edges(ops, "Block").filter((e) => Math.abs(e.mid[2] - 10) < 1e-6);
  const round = run(ops, "solid.fillet", { edges: up.map((e) => e.edge), radius: 5 }).feature!;
  const lid = faces(ops, "Block").find((f) => f.plane_normal?.[2] === 1).face;
  const hollow = shell ? run(ops, "solid.shell", { body: "Block", faces: [lid], thickness: 2, ...shell }).feature! : null;
  return { ops, round, hollow };
}

describe("document.certify_geometry", () => {
  let made: ReturnType<typeof tee>;
  beforeAll(() => { made = tee(); });

  it("proves a free blend: its radius, and that it closes and runs smoothly into both sides", () => {
    const { ops, round } = made, before = asIs(ops), r = certify(ops);
    expect(r).toMatchObject({ all_proven: true, total: { disproven: 0, sampled: 0, indeterminate: 0 }, tolerance_mm: 0.01, tolerance_deg: 0.5, not_covered: [], not_shown: 0 });
    expect(r.by_feature).toMatchObject([{ feature: round, command: "solid.fillet", proven: r.total.proven }]);
    expect(new Set(kinds(r))).toEqual(new Set(["blend_radius", "seam_gap", "seam_tangency"]));
    for (const c of r.claims) {
      expect(c).toMatchObject({ outcome: "proven", feature: round, certain_share: 1, open: [] });
      expect(c.off_at_most).toBeLessThanOrEqual(c.tolerance);
      expect(c.off_at_least).toBeLessThanOrEqual(c.off_at_most);
      expect(c.unit).toBe(c.kind === "seam_tangency" ? "deg" : "mm");
    }
    expect(r.claims.some((c: any) => c.kind === "blend_radius" && c.method === "bounds" && c.work > 1)).toBe(true);
    expect(asIs(ops)).toBe(before);
    expect(certify(reopened(ops))).toEqual(r);
  });

  it("disproves a radius that the blend does not have, with a place, and leaves open what the work did not reach", () => {
    const { ops, round } = made, blend = certify(ops).claims.find((c: any) => c.kind === "blend_radius" && c.method === "bounds").faces[0].face;
    expect(blend.step).toBe(round);
    const says = (radius: number, more = {}) => certify(ops, { claims: [{ kind: "blend", face: blend, radius }], ...more }).claims[0];
    for (const radius of [0.9, 1.1]) {
      const c = says(radius);
      expect(c).toMatchObject({ outcome: "disproven", feature: null, nominal: radius });
      expectClose(c.off_at_least, 0.1, 0.02);
      expect(c.at).toHaveLength(3);
    }
    // 5 µm beside the truth is within a tolerance of 10 µm, and proven to be.
    expect(says(1.005)).toMatchObject({ outcome: "proven" });
    const short = says(1, { work: 100 });
    expect(short).toMatchObject({ outcome: "indeterminate" });
    expect(short.certain_share).toBeLessThan(1);
    expect(short.open.length).toBeGreaterThan(0);
    expect(short.off_at_most === null || short.off_at_most > short.tolerance).toBe(true);
    expect(certify(ops, { claims: [{ kind: "blend", face: blend, radius: 1 }], work: 100 }).all_proven).toBeNull();
  });

  it("proves a wall's thickness and the blends of a shell, by form, and lists the open ones alone", () => {
    const { ops, round, hollow } = block({}), r = certify(ops);
    expect(r).toMatchObject({ all_proven: true, not_covered: [] });
    expect(r.by_feature.map((f: any) => f.feature)).toEqual(expect.arrayContaining([round, hollow]));
    const walls = r.claims.filter((c: any) => c.kind === "offset");
    expect(walls.length).toBeGreaterThanOrEqual(9);
    for (const w of walls) { expect(w.feature).toBe(hollow); expect(Math.abs(w.nominal)).toBe(2); expect(w.method).toBe("closed_form"); }
    expect(certify(ops, { show: "open" })).toMatchObject({ claims: [], not_shown: r.claims.length, all_proven: true });
    const only = certify(ops, { features: [hollow] });
    expect(new Set(only.claims.map((c: any) => c.feature))).toEqual(new Set([hollow]));
    // A wall of 2 is no wall of 2.05.
    const [a, b] = walls[0].faces.map((f: any) => f.face);
    expect(certify(ops, { claims: [{ kind: "offset", face: a, from: b, distance: walls[0].nominal }] }).claims[0].outcome).toBe("proven");
    const wrong = certify(ops, { claims: [{ kind: "offset", face: a, from: b, distance: walls[0].nominal * 1.025 }] });
    expect(wrong).toMatchObject({ all_proven: false, claims: [{ outcome: "disproven" }] });
    expectClose(wrong.claims[0].off_at_least, 0.05, 1e-9);
  });

  it("says what it does not cover of a shell to the outside", () => {
    const r = certify(block({ direction: "outside" }).ops);
    expect(r.total.disproven).toBe(0);
    expect(r.not_covered.length).toBeGreaterThan(0);
    for (const x of r.not_covered) expect(x.why.length).toBeGreaterThan(10);
    expect(r.all_proven).toBeNull();
  });

  it("disproves that a sharp edge runs on smoothly, though it closes", () => {
    const ops = fresh();
    run(ops, "solid.box", { corner: [0, 0, 0], length: 10, width: 10, height: 10, name: "Box" });
    const edge = edges(ops, "Box")[0].edge, r = certify(ops, { claims: [{ kind: "seam", edge }] });
    expect(r).toMatchObject({ all_proven: false, claims: [{ kind: "seam_gap", outcome: "proven" }, { kind: "seam_tangency", outcome: "disproven", unit: "deg" }] });
    expectClose(r.claims[1].off_at_least, 90, 1e-6);
    expect(kinds(certify(ops, { claims: [{ kind: "seam", edge, tangent: false }] }))).toEqual(["seam_gap"]);
    // A design that promises nothing has nothing proven, and that is no certificate.
    expect(certify(ops)).toMatchObject({ all_proven: null, claims: [], total: { proven: 0 } });
    expect(certify(fresh()).all_proven).toBeNull();
  });

  it("only samples a surface without an exact form, and never calls that proven", () => {
    const ops = fresh();
    run(ops, "sketch.create", { plane: "XZ", name: "Half" });
    const wave = run(ops, "sketch.spline.fit_point", { points: [[10, 0], [13, 8], [9, 16], [12, 24]] }).created!.curves[0];
    run(ops, "sketch.finish", {});
    run(ops, "surface.revolve", { curves: [wave], axis: "Z", angle: 360, name: "Vase" });
    const skin = faces(ops, "Vase")[0].face;
    run(ops, "surface.offset", { faces: [skin], distance: 1, name: "Skin" });
    const r = certify(ops), c = r.claims.find((x: any) => x.kind === "offset");
    expect(c.outcome).toBe("sampled");
    expect(c).toMatchObject({ method: "samples", off_at_most: null, certain_share: 0 });
    expect(c.why).toMatch(/form|places/);
    expect(r.all_proven).toBeNull();
    // Samples can disprove, though.
    const [f, g] = c.faces.map((x: any) => x.face);
    expect(certify(ops, { claims: [{ kind: "offset", face: f, from: g, distance: c.nominal * 1.5 }] }).claims[0]).toMatchObject({ outcome: "disproven", method: "samples" });
  });

  it("checks a patch and an offset sheet against what they were made from", () => {
    const ops = fresh();
    run(ops, "solid.cone", { diameter: 20, top_diameter: 12, height: 15, base: [0, 0, 0], name: "Cone" });
    const side = faces(ops, "Cone").find((f) => f.surface_type === "cone").face;
    const sheet = run(ops, "surface.offset", { faces: [side], distance: 1, name: "Skin" }).feature!;
    const open = edges(ops, "Skin").filter((e) => e.curve === "circle");
    const fill = run(ops, "surface.patch", { edges: [open[0].edge], name: "Cap" }).feature!;
    const r = certify(ops);
    expect(r.total).toMatchObject({ disproven: 0, indeterminate: 0 });
    expect(r.claims.filter((c: any) => c.feature === sheet).map((c: any) => [c.kind, c.outcome])).toEqual([["offset", "proven"]]);
    expect(r.claims.filter((c: any) => c.feature === fill).map((c: any) => [c.kind, c.outcome])).toEqual([["seam_gap", "proven"]]);
  });

  it("disproves an offset between faces that do not lie over each other, unless the surface past their edges is meant", () => {
    const ops = fresh();
    run(ops, "solid.box", { corner: [0, 0, 0], length: 10, width: 10, height: 10, name: "A" });
    run(ops, "solid.box", { corner: [100, 0, 1], length: 10, width: 10, height: 10, name: "B" });
    run(ops, "solid.box", { corner: [0, 0, 11], length: 10, width: 10, height: 2, name: "C" });
    const top = (body: string, z: number) => faces(ops, body).find((f) => f.plane_normal?.[2] === z).face, up = (body: string) => top(body, 1);
    const claim = (face: unknown, more = {}) => certify(ops, { claims: [{ kind: "offset", face, from: up("A"), distance: 1, ...more }] });
    const r = claim(up("B"));
    expect(r).toMatchObject({ all_proven: false, claims: [{ outcome: "disproven", method: "samples", facing: { looked: expect.any(Number) } }] });
    expect(r.claims[0].facing.past_edges).toBe(r.claims[0].facing.looked);
    expect(r.claims[0].off_at_least).toBeGreaterThan(80);
    expect(r.claims[0].why).toContain("past_edges");
    expect(claim(up("B"), { past_edges: true })).toMatchObject({ all_proven: true, claims: [{ outcome: "proven", method: "closed_form" }] });
    // Right above it, looking the other way.
    expect(claim(top("C", -1))).toMatchObject({ all_proven: true, claims: [{ outcome: "proven", facing: { past_edges: 0 } }] });
  });

  it("tells a strip that reaches past the other face, and calls sampled what it only looked at", () => {
    const ops = fresh();
    run(ops, "solid.box", { corner: [0, 0, 0], length: 10, width: 10, height: 10, name: "A" });
    run(ops, "solid.box", { corner: [0.25, 0, 1], length: 10, width: 10, height: 10, name: "B" });
    run(ops, "solid.cylinder", { diameter: 8, height: 1, base: [5, 5, 30], name: "Round" });
    run(ops, "solid.cylinder", { diameter: 12, height: 10, base: [5, 5, 40], name: "Wide" });
    const up = (body: string, z = 1) => faces(ops, body).find((f) => f.plane_normal?.[2] === z).face;
    const claim = (face: unknown, from: unknown, distance: number, more = {}) => certify(ops, { tolerance_mm: 0.0001, claims: [{ kind: "offset", face, from, distance, ...more }] });
    const r = claim(up("B"), up("A"), 1);
    expect(r).toMatchObject({ all_proven: false, claims: [{ outcome: "disproven" }] });
    expect(r.claims[0].facing.past_edges).toBeGreaterThan(0);
    // A disc within a square is over it for sure; one over a larger disc is only looked at.
    expect(claim(up("Round"), up("A"), 21)).toMatchObject({ all_proven: true, claims: [{ outcome: "proven", facing: { past_edges: 0 } }] });
    const disc = claim(up("Round"), up("Wide"), -19);
    expect(disc).toMatchObject({ all_proven: null, claims: [{ outcome: "sampled", why: expect.stringContaining("past_edges: true"), facing: { past_edges: 0 } }] });
    expect(disc.claims[0]).toMatchObject({ method: "samples", certain_share: 0 });
    expect(disc.claims[0].off_at_most ?? null).toBeNull();
    expect(claim(up("Round"), up("Wide"), -19, { past_edges: true })).toMatchObject({ all_proven: true });
    // Past a corner by more than past either side: no proof, whatever the tolerance.
    const at = (k: number) => 5 + 5 + 0.042 * (k ? Math.sin(Math.PI / 8) : Math.cos(Math.PI / 8));
    run(ops, "solid.cylinder", { diameter: 0.118, height: 1, base: [at(0), at(1), 9], name: "Dot" });
    run(ops, "solid.box", { corner: [0.08, 0, 0.08], length: 10, width: 10, height: 10, name: "Aside" });
    const aside = certify(ops, { tolerance_mm: 0.1, claims: [{ kind: "offset", face: up("Aside"), from: up("A"), distance: 0 }] }).claims[0];
    expect(aside).toMatchObject({ outcome: "disproven", off_at_least: expect.closeTo(0.08 * Math.SQRT2, 6) });
    // A tolerance below rounding asks for no less.
    run(ops, "solid.box", { corner: [-5, -5, 100], length: 10, width: 10, height: 10, name: "Turned" });
    run(ops, "solid.move", { bodies: ["Turned"], axis: [0, 0, 1], angle: 22.5 });
    run(ops, "solid.cylinder", { diameter: 10.0000000016, height: 1, base: [0, 0, 109], name: "Hair" });
    expect(certify(ops, { tolerance_mm: 1e-10, claims: [{ kind: "offset", face: up("Hair"), from: up("Turned"), distance: 0 }] }).all_proven).not.toBe(true);
    run(ops, "solid.box", { corner: [8e-11, 0, 8e-11], length: 10, width: 10, height: 10, name: "Close" });
    expect(certify(ops, { tolerance_mm: 1e-10, claims: [{ kind: "offset", face: up("Close"), from: up("A"), distance: 0 }] }).all_proven).not.toBe(true);
    // The kernel tells the nearest place only so exactly: that disproves nothing.
    run(ops, "solid.cylinder", { diameter: 10, height: 10, base: [60, 0, 0], name: "Under" });
    run(ops, "solid.cylinder", { diameter: 9.99999984, height: 10, base: [60, 0, 8e-8], name: "Over" });
    expect(certify(ops, { tolerance_mm: 1e-7, claims: [{ kind: "offset", face: up("Over"), from: up("Under"), distance: 0 }] }).claims[0].outcome).toBe("sampled");
    // Nearer than the tolerance, out and aside together, whichever side of the face by a hair.
    for (const [name, z] of [["Level", 0], ["Lower", -1e-9]] as const) {
      run(ops, "solid.box", { corner: [200.08, 0, z], length: 10, width: 10, height: 10, name });
      run(ops, "solid.box", { corner: [200, 0, 0], length: 10, width: 10, height: 10, name: `${name} base` });
      expect(certify(ops, { tolerance_mm: 0.1, claims: [{ kind: "offset", face: up(name), from: up(`${name} base`), distance: 0.05 }] }).claims[0].outcome).toBe("sampled");
    }
    const told = (face: string, from: string, distance: number, tolerance_mm: number) => certify(ops, { tolerance_mm, claims: [{ kind: "offset", face: up(face), from: up(from), distance }] }).claims[0];
    // What reaches past the other face by less than the tolerance is part of the bound.
    run(ops, "solid.box", { corner: [300, 0, 0], length: 10, width: 10, height: 10, name: "Left" });
    run(ops, "solid.box", { corner: [300 + 8e-10, 8e-8, 0], length: 10, width: 9.99999984, height: 10, name: "Right" });
    const bound = told("Right", "Left", 0, 1e-8);
    if (bound.outcome === "proven") expect(bound.off_at_most).toBeGreaterThanOrEqual(7.9e-10);
    // The kernel may name the rim where the nearest place lies a little within it.
    run(ops, "solid.cylinder", { diameter: 10, height: 10, base: [360, 0, 0], name: "Low disc" });
    run(ops, "solid.cylinder", { diameter: 9.998, height: 10, base: [360, 0, 10.0009], name: "High disc" });
    expect(told("High disc", "Low disc", 10, 0.0011).outcome).toBe("sampled");
    // Far from the origin the digits run out.
    run(ops, "solid.box", { corner: [-500000, -10, 500], length: 1000000, width: 20, height: 10, name: "Long" });
    run(ops, "solid.move", { bodies: ["Long"], axis: [0, 0, 1], angle: 45 });
    run(ops, "solid.cylinder", { diameter: 2, height: 10, base: [6.36396103069, -6.36396103069, 500], name: "Beside" });
    expect(told("Beside", "Long", 0, 1e-12).outcome).not.toBe("proven");
    // Round faces that reach past one another's ends.
    for (const [name, x, d, high] of [["Core", 420, 20, 10], ["Snug", 420, 19.998, 10.08], ["Coat", 420, 40.16, 10.08]] as const) run(ops, "solid.cylinder", { diameter: d, height: high, base: [x, 0, 0], name });
    const wall = (body: string) => faces(ops, body).find((f) => f.surface_type === "cylinder").face, round = (face: string, distance: number) => certify(ops, { tolerance_mm: 0.1, claims: [{ kind: "offset", face: wall(face), from: wall("Core"), distance }] }).claims[0];
    expect(round("Snug", 0.05).outcome).toBe("sampled");
    const coat = round("Coat", 10);
    expect(coat.outcome).toBe("disproven");
    expect(coat.off_at_least).toBeGreaterThan(0.1);
    expect(coat.off_at_least).toBeLessThanOrEqual(Math.hypot(0.08, 0.08) + 1e-9);
    run(ops, "solid.cylinder", { diameter: 2020, height: 10, base: [420, 0, 0.025], name: "Far coat" });
    expect(certify(ops, { tolerance_mm: 0.01, claims: [{ kind: "offset", face: wall("Far coat"), from: wall("Core"), distance: 1000 }] }).claims[0]).toMatchObject({ outcome: "sampled", why: expect.stringMatching(/each to 0\.2\d* mm sideways/) });
    const dot = certify(ops, { tolerance_mm: 0.1, claims: [{ kind: "offset", face: up("Dot"), from: up("A"), distance: 0 }] });
    expect(dot.all_proven).not.toBe(true);
    expect(dot.claims[0].outcome).not.toBe("proven");
  });

  it("counts no way aside as an error of a claim that goes past the edges, on a surface of no exact form either", () => {
    const ops = fresh();
    run(ops, "sketch.create", { plane: "XZ", name: "Wall" });
    const wall = (run(ops, "sketch.spline.fit_point", { points: [[10, 0], [10, 8], [10, 16]] }) as any).created.curves[0];
    run(ops, "sketch.finish", {});
    run(ops, "surface.revolve", { curves: [wall], axis: "Z", angle: 360, name: "Tube" });
    run(ops, "solid.cylinder", { diameter: 22.14, height: 10, base: [0, 0, -16.09], name: "Sleeve" });
    const side = faces(ops, "Sleeve").find((f) => f.surface_type === "cylinder").face, tube = faces(ops, "Tube")[0]!.face;
    for (const distance of [1, -1]) {
      const c = certify(ops, { tolerance_mm: 0.1, claims: [{ kind: "offset", face: side, from: tube, distance, past_edges: true }] }).claims[0];
      if (c.outcome !== "disproven") { expect(c.off_at_least).toBeCloseTo(0.07, 2); return; }
    }
    throw new Error("disproven both ways round");
  });

  it("is not led astray through the axis of a round face, or beside its seam", () => {
    const ops = fresh(), tube = (radius: number, name: string) => {
      run(ops, "sketch.create", { plane: "XZ", name: `${name} wall` });
      const wall = (run(ops, "sketch.spline.fit_point", { points: [[radius, 0], [radius, 8], [radius, 16]] }) as any).created.curves[0];
      run(ops, "sketch.finish", {});
      run(ops, "surface.revolve", { curves: [wall], axis: "Z", angle: 360, name });
      return faces(ops, name)[0]!.face;
    };
    const wide = tube(10, "Wide tube"), thin = tube(0.5, "Thin tube");
    run(ops, "solid.cylinder", { diameter: 10, height: 10, base: [0, 0, -13], name: "Inside" });
    run(ops, "solid.cylinder", { diameter: 201, height: 10, base: [0, 0, -13], name: "Outside" });
    run(ops, "solid.move", { bodies: ["Outside"], axis: [0, 0, 1], angle: 0.03 });
    const side = (body: string) => faces(ops, body).find((f) => f.surface_type === "cylinder").face;
    const ask = (face: string, from: unknown, distance: number, tolerance_mm: number) => certify(ops, { tolerance_mm, claims: [{ kind: "offset", face: side(face), from, distance, past_edges: true }] }).claims[0];
    for (const distance of [15, -15]) expect(ask("Inside", wide, distance, 0.01).outcome).toBe("disproven");
    run(ops, "solid.cylinder", { diameter: 22, height: 10, base: [0, 0, -13], name: "Next" });
    for (const distance of [21, -21]) expect(ask("Next", wide, distance, 0.001).outcome).toBe("disproven");
    // Near the tip of a cone the face bends most sharply, which no place over it shows.
    run(ops, "solid.cone", { diameter: 20, top_diameter: 0.1, height: 15, base: [300, 0, 0], name: "Needle" });
    const mantle = faces(ops, "Needle").find((f) => f.surface_type === "cone").face;
    run(ops, "surface.offset", { faces: [mantle], distance: 100, name: "Sheet" });
    run(ops, "solid.move", { bodies: ["Sheet"], axis: [0, 0, 1], angle: 0.1, origin: [300, 0, 0] });
    const sheet = certify(ops, { claims: [{ kind: "offset", face: faces(ops, "Sheet")[0]!.face, from: mantle, distance: 100 }] }).claims[0];
    expect(sheet.outcome).not.toBe("disproven");
    // Over a true tip too.
    const lean = Math.atan(10 / 15), more = 5 * Math.cos(lean);
    run(ops, "solid.cone", { diameter: 20, top_diameter: 0, height: 15, base: [500, 0, 0], name: "Tip" });
    run(ops, "solid.cone", { diameter: 2 * (10 + more), top_diameter: 2 * more, height: 15, base: [500, 0, 5 * Math.sin(lean)], name: "Hat" });
    const tip = (body: string) => faces(ops, body).find((f) => f.surface_type === "cone").face;
    expect(certify(ops, { claims: [{ kind: "offset", face: tip("Hat"), from: tip("Tip"), distance: 5 }] }).claims[0].outcome).not.toBe("disproven");
    run(ops, "sketch.create", { plane: "XZ", name: "Half" });
    const half = (run(ops, "sketch.spline.fit_point", { points: [[10, 0], [5.01, 7.5], [0.02, 15]] }) as any).created.curves[0];
    run(ops, "sketch.finish", {});
    run(ops, "surface.revolve", { curves: [half], axis: "Z", angle: 180, name: "Half cone" });
    const from = faces(ops, "Half cone")[0]!.face;
    run(ops, "surface.offset", { faces: [from], distance: 150, name: "Half sheet" });
    run(ops, "solid.move", { bodies: ["Half sheet"], axis: [0, 0, 1], origin: [0, 0, 0], angle: 0.26 });
    expect(certify(ops, { tolerance_mm: 0.001, claims: [{ kind: "offset", face: faces(ops, "Half sheet")[0]!.face, from, distance: 150, past_edges: true }] }).claims[0].outcome).not.toBe("disproven");
    expect([100, -100].map((d) => ask("Outside", thin, d, 0.001).outcome)).toContain("sampled");
  });

  it("bounds the far side of two cylinders that stand a hair apart", () => {
    const ops = fresh(), by = 8e-10;
    run(ops, "solid.cylinder", { diameter: 20, height: 10, base: [0, 0, 0], name: "Base" });
    run(ops, "solid.cylinder", { diameter: 22, height: 10, base: [by, 0, 0], name: "Test" });
    const side = (body: string) => faces(ops, body).find((f) => f.surface_type === "cylinder").face;
    const c = certify(ops, { tolerance_mm: 1e-9, claims: [{ kind: "offset", face: side("Test"), from: side("Base"), distance: 1 + by, past_edges: true }] }).claims[0];
    expect(c.outcome).not.toBe("proven");
    if (c.off_at_most !== null && c.off_at_most !== undefined) expect(c.off_at_most).toBeGreaterThanOrEqual(1.6e-9 - 1e-12);
  });

  it("does not lose the way between two axes where they are far along each other", () => {
    const ops = fresh();
    run(ops, "solid.cylinder", { diameter: 20, height: 500020, base: [0, 0, 0], name: "Base" });
    run(ops, "solid.cylinder", { diameter: 22, height: 10, base: [0.001, 0, 500000], name: "Test" });
    const side = (body: string) => faces(ops, body).find((f) => f.surface_type === "cylinder").face;
    const claim = (tolerance_mm: number) => certify(ops, { tolerance_mm, claims: [{ kind: "offset", face: side("Test"), from: side("Base"), distance: 1, past_edges: true }] }).claims[0];
    expect(claim(0.00095).outcome).toBe("disproven");
    expect(claim(0.00095).off_at_least).toBeGreaterThan(0.00095);
    expect(claim(0.0011)).toMatchObject({ outcome: "proven" });
    expect(claim(0.0011).off_at_most).toBeGreaterThanOrEqual(0.001);
  });

  it("holds blends and walls to sizes given as text and by parameters, and says so where a size is no number", () => {
    const ops = fresh();
    run(ops, "parameters.add", { name: "wall", expression: "2 mm" });
    run(ops, "solid.box", { corner: [0, 0, 0], length: 40, width: 30, height: 20, name: "Block" });
    const up = edges(ops, "Block").filter((e) => Math.abs(e.mid[2] - 10) < 1e-6);
    const round = run(ops, "solid.fillet", { edges: up.map((e) => e.edge), radius: "wall * 2 + 1" }).feature!;
    const hollow = run(ops, "solid.shell", { body: "Block", faces: [faces(ops, "Block").find((f) => f.plane_normal?.[2] === 1).face], thickness: "wall" }).feature!;
    const r = certify(ops);
    expect(r).toMatchObject({ all_proven: true, not_covered: [] });
    expect(r.claims.filter((c: any) => c.kind === "blend_radius" && c.feature === round).map((c: any) => c.nominal)).toEqual([5, 5, 5, 5]);
    expect(r.claims.filter((c: any) => c.kind === "offset" && c.feature === hollow).every((c: any) => c.nominal === -2)).toBe(true);
  });

  it("refuses what it can't mean", () => {
    const { ops } = block(), [f] = faces(ops, "Block"), e = edges(ops, "Block")[0].edge;
    for (const p of [{ tolerance_mm: 0 }, { tolerance_deg: -1 }, { work: 0 }, { claims: [] }, { claims: [{ kind: "blend", face: f.face, radius: 0 }] }, { claims: [{ kind: "offset", face: f.face, distance: 1 }] }, { claims: [{ kind: "nothing" }] }, { show: "some" }, { claims: [{ kind: "seam", edge: e, with: e }] }]) no(ops, p);
    no(ops, { features: ["nope"] }, ops.read(ID, { features: ["nope"] }).ok ? "" : (ops.read(ID, { features: ["nope"] }) as any).error.code);
    no(ops, { bodies: ["Nope"] }, "UnresolvedReference");
  });
});
