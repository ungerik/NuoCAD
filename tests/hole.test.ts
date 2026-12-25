// Tests for solid.hole (K4 of docs/plans/2026-11-18-extensions-mesh-assemblies.md):
// simple, drilled, counterbore, countersink, ISO 273 clearance + screw-head recess, cosmetic tapped holes,
// sketch-point placement, To Object, from_position, cylindrical entry face, face roles and downstream ops,
// typed refusals, amend, undo/redo and cold replay.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { clearanceDiameter, clearanceSizes, screwHeadDimensions } from "../src/ops/hole.js";
import { checkTappedClass, parseTappedThread, tapDrillRange } from "../src/ops/threads.js";
import { box, kernel, meta, must, refused, solver } from "./support.js";

function plate(ops: PilotCadOps, w: number, d: number, h: number, name = "Plate") {
  return box(ops, { p1: [w, d], distance: h, name });
}

function measureBody(ops: PilotCadOps, name = "Plate") {
  const m = must(ops.inspect.measure({ body: name }));
  return m.bodies[0]!.measures;
}

describe("solid.hole: oracle and analytic geometry", () => {
  // Value: protects=upstream oracle case 55-tapped-hole-cosmetic (40x30x15 block, M8x1.25 6H blind depth 12, 118 deg tip):
  // volume, area, COM, face count and cosmetic thread record; fails_when=tap drill diameter, drill-point cone, or cosmetic
  // thread metadata drifts from upstream; why_new=55's recipe uses solid.thread in upstream while NuoCAD models cosmetic
  // tapped holes through solid.hole; seam=PilotCadOps.solid.hole -> Replayer.hole -> GeometryKernel.boolean; no_claim=modeled threads.
  it("matches upstream oracle 55-tapped-hole-cosmetic to 1e-4 and records cosmetic thread metadata", () => {
    const ops = new PilotCadOps(kernel, solver);
    plate(ops, 40, 30, 15, "Block");
    const r = must(
      ops.solid.hole(
        {
          position: [20, 15, 15],
          thread: "M8",
          thread_class: "6H",
          depth: 12,
          tip_angle: 118,
        },
        meta(ops, "M8x1.25 6H blind tapped hole"),
      ),
    );
    expect(r.evaluation.status).toBe("ok");
    expect(r.changed_bodies).toEqual(["Block"]);

    const m = measureBody(ops, "Block");
    // Upstream tests/oracle/55-tapped-hole-cosmetic/expected.json analytic values:
    expect(m.volume_mm3).toBeCloseTo(17539.467413298902, 3);
    expect(m.area_mm2).toBeCloseTo(4762.405554138465, 3);
    expect(m.center_of_mass![0]).toBeCloseTo(20, 4);
    expect(m.center_of_mass![1]).toBeCloseTo(15, 4);
    expect(m.center_of_mass![2]).toBeCloseTo(7.469794810863136, 4);
    expect(m.faces).toBe(8);

    // Cosmetic thread metadata recorded on both result and state, never modelled into geometry.
    expect(r.threads).toHaveLength(1);
    expect(r.threads![0]).toMatchObject({
      step: r.feature,
      body: "Block",
      designation: "M8-6H",
      size: "M8",
      series: "iso_metric_coarse",
      major_diameter: 8,
      pitch: 1.25,
      drill_diameter: 6.8,
      internal: true,
      axis_point: [20, 15, 15],
      axis: [0, 0, -1],
      start: 0,
      end: 12,
      class: "6H",
      hand: "right",
    });
    expect(ops.getState().threads).toEqual(r.threads);
  });

  // Value: protects=simple through-all, blind flat, blind drilled (118 deg), counterbore and countersink (+ head_clearance)
  // volumes match exact analytic formulas; fails_when=holeToolSection radii, depths, or cone angles drift; why_new=covers
  // head_clearance and flat blind bottom beyond oracle 18; seam=holeToolSection + Replayer.hole; no_claim=far seats.
  it("matches exact analytic volumes for simple, drilled, counterbore and countersink with head clearance", () => {
    const ops = new PilotCadOps(kernel, solver);
    plate(ops, 100, 40, 20, "Plate");
    const v0 = 100 * 40 * 20;

    // 1. Simple blind flat hole: d=10, depth=12 (tip_angle: 180 -> flat bottom).
    must(ops.solid.hole({ position: [15, 20, 20], diameter: 10, depth: 12, tip_angle: 180 }, meta(ops, "flat blind")));
    const v1 = Math.PI * 5 * 5 * 12;
    expect(measureBody(ops, "Plate").volume_mm3).toBeCloseTo(v0 - v1, 3);

    // 2. Countersink with cylindrical head_clearance=2, cs_diameter=16, cs_angle=90, bore d=8, through all.
    must(
      ops.solid.hole(
        { position: [45, 20, 20], diameter: 8, type: "countersink", cs_diameter: 16, cs_angle: 90, head_clearance: 2 },
        meta(ops, "csink with head clearance"),
      ),
    );
    // Cone height = (8 - 4) / tan(45°) = 4 mm; cylinder above cone = 2 mm; bore below cone = 20 - 2 - 4 = 14 mm.
    const vClear = Math.PI * 8 * 8 * 2;
    const vCone = (Math.PI * 4 / 3) * (8 * 8 + 8 * 4 + 4 * 4);
    const vBore = Math.PI * 4 * 4 * 14;
    expect(measureBody(ops, "Plate").volume_mm3).toBeCloseTo(v0 - v1 - (vClear + vCone + vBore), 3);

    // 3. Through-all counterbore: d=6, cb_diameter=12, cb_depth=5.
    must(
      ops.solid.hole(
        { position: [75, 20, 20], diameter: 6, type: "counterbore", cb_diameter: 12, cb_depth: 5 },
        meta(ops, "cbore through"),
      ),
    );
    const vCb = Math.PI * 6 * 6 * 5 + Math.PI * 3 * 3 * 15;
    expect(measureBody(ops, "Plate").volume_mm3).toBeCloseTo(v0 - v1 - (vClear + vCone + vBore) - vCb, 3);
  });

  // Value: protects=To Object (flat face, vertex, point) and depth == plate thickness exiting cleanly through the far face
  // without leaving a film or cone; fails_when=coplanar bottom cap leaves a closed film or drill tip past exit face;
  // why_new=exercises upstream #17873 exit-face handling; seam=Replayer.hole; no_claim=slanted To faces.
  it("supports To Object (face, vertex, point) and clean exit when depth equals plate thickness", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = plate(ops, 60, 40, 20, "Plate");

    // To bottom face (depth = 20, exact plate thickness) with tip_angle 118 -> cleanly exits as through-hole!
    must(
      ops.solid.hole(
        { position: [15, 20, 20], diameter: 10, to: { face: { step: extrude.feature, role: "bottom" } }, tip_angle: 118 },
        meta(ops, "hole to bottom face"),
      ),
    );
    const vThrough = Math.PI * 5 * 5 * 20;
    const m1 = measureBody(ops, "Plate");
    expect(m1.volume_mm3).toBeCloseTo(60 * 40 * 20 - vThrough, 3);
    expect(m1.faces).toBe(7); // 6 box faces + 1 cylindrical bore (no bottom cap or tip cone)

    // To explicit point at z = 8 (depth = 12).
    must(
      ops.solid.hole(
        { position: [45, 20, 20], diameter: 8, to: { point: [45, 20, 8] } },
        meta(ops, "hole to z=8 point"),
      ),
    );
    const vBlind = Math.PI * 4 * 4 * 12;
    expect(measureBody(ops, "Plate").volume_mm3).toBeCloseTo(60 * 40 * 20 - vThrough - vBlind, 3);
  });

  // Value: protects=from_position drills from a free 3D point off the body along direction and refuses points already on a face;
  // fails_when=from_position requires an entry face or silently allows a face point; why_new=upstream hole contract;
  // seam=PilotCadOps.solid.hole + Replayer.hole; no_claim=none.
  it("drills with from_position off a body and refuses from_position on a face", () => {
    const ops = new PilotCadOps(kernel, solver);
    plate(ops, 40, 40, 10, "Plate");

    // Point at z=15 (5 mm above top face z=10), direction -Z, depth 10 -> drills 5 mm into the plate (z=10 down to z=5).
    must(
      ops.solid.hole(
        { position: [20, 20, 15], from_position: true, direction: [0, 0, -1], diameter: 8, depth: 10 },
        meta(ops, "drill from z=15"),
      ),
    );
    const vCut = Math.PI * 4 * 4 * 5;
    expect(measureBody(ops, "Plate").volume_mm3).toBeCloseTo(40 * 40 * 10 - vCut, 3);

    // Point already on top face z=10 must be refused with from_position: true.
    const bad = ops.solid.hole(
      { position: [10, 10, 10], from_position: true, direction: [0, 0, -1], diameter: 6, depth: 5 },
      meta(ops, "on face with from_position"),
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.what).toMatch(/already on a face/i);
  });

  // Value: protects=radial hole placed on a cylindrical outer wall infers inward radial direction and rises above the curved surface;
  // fails_when=findHoleEntryFace fails on cylinder or run-on leaves a curved lip over the mouth; why_new=curved entry face;
  // seam=Replayer.findHoleEntryFace + holeRevolveFrame; no_claim=angled holes on cones/spheres.
  it("drills a radial through-hole on a cylindrical wall", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "cyl sketch")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 15 }, meta(ops, "R15 circle")));
    must(ops.sketch.finish({}, meta(ops, "finish")));
    must(ops.solid.extrude({ distance: 30, name: "Shaft" }, meta(ops, "extrude shaft")));

    const before = measureBody(ops, "Shaft").volume_mm3!;
    // Point on outer wall at (15, 0, 15): automatic inward direction (-1, 0, 0) through the whole shaft.
    must(ops.solid.hole({ position: [15, 0, 15], diameter: 6 }, meta(ops, "radial cross-hole")));
    const after = measureBody(ops, "Shaft").volume_mm3!;
    // Volume of intersection of cylinder R=15 and perpendicular cylinder r=3:
    // ~ pi * r^2 * (2*R) minus slight cap curvature (< 2% of cylinder volume).
    const removed = before - after;
    expect(removed).toBeGreaterThan(Math.PI * 9 * 29.5);
    expect(removed).toBeLessThan(Math.PI * 9 * 30.0);
  });
});

describe("solid.hole: ISO 273 clearance and screw heads", () => {
  // Value: protects=ISO 273 clearance table (including 48d0772cae additions) and ISO 4762/7380-1/10642 head tables;
  // fails_when=a clearance size or screw-head recess diameter/depth diverges from upstream; why_new=mating-hole contract for parts;
  // seam=src/ops/hole.ts + PilotCadOps.solid.hole; no_claim=custom non-ISO screws.
  it("covers all 30 ISO 273 sizes including 48d0772cae additions and fit aliases", () => {
    expect(clearanceSizes().length).toBe(30);
    // Spot-check original and 48d0772cae sizes:
    expect(clearanceDiameter("M3", "normal")).toBe(3.4);
    expect(clearanceDiameter("M3.5", "normal")).toBe(3.9);
    expect(clearanceDiameter("M4.5", "close")).toBe(4.8);
    expect(clearanceDiameter("M5", "close")).toBe(5.3);
    expect(clearanceDiameter("M5", "normal")).toBe(5.5);
    expect(clearanceDiameter("M5", "loose")).toBe(5.8);
    // Older aliases fine/medium/coarse map to close/normal/loose:
    expect(clearanceDiameter("M8", "fine")).toBe(8.4);
    expect(clearanceDiameter("M8", "medium")).toBe(9.0);
    expect(clearanceDiameter("M8", "coarse")).toBe(10.0);
    expect(clearanceDiameter("M18", "normal")).toBe(20.0);
    expect(clearanceDiameter("M52", "loose")).toBe(62.0);
    expect(clearanceDiameter("M64", "normal")).toBe(70.0);

    // Screw head dimensions (ISO 4762, ISO 7380-1, ISO 10642):
    expect(screwHeadDimensions("ISO 4762", "M5")).toMatchObject({ ok: true, standard: "ISO 4762", dk: 8.5, k: 5.0, kind: "counterbore" });
    expect(screwHeadDimensions("ISO 7380-1", "M5")).toMatchObject({ ok: true, standard: "ISO 7380-1", dk: 9.5, k: 2.75, kind: "counterbore" });
    expect(screwHeadDimensions("ISO 10642", "M5")).toMatchObject({ ok: true, standard: "ISO 10642", dk: 11.2, kind: "countersink" });
  });

  it("drills ISO 273 clearance holes with ISO 4762 counterbore and ISO 10642 countersink", () => {
    const ops = new PilotCadOps(kernel, solver);
    plate(ops, 80, 40, 20, "Plate");
    const v0 = 80 * 40 * 20;

    // M5 normal clearance (5.5 mm) + ISO 4762 socket head (dk=8.5, k=5.0) + default head_gap=0.5 -> cb_diameter=9.5, cb_depth=5.5.
    must(
      ops.solid.hole(
        { position: [20, 20, 20], clearance: "M5", head: "ISO 4762" },
        meta(ops, "M5 SHCS clearance counterbore"),
      ),
    );
    const vShcs = Math.PI * (9.5 / 2) ** 2 * 5.5 + Math.PI * (5.5 / 2) ** 2 * (20 - 5.5);
    expect(measureBody(ops, "Plate").volume_mm3).toBeCloseTo(v0 - vShcs, 3);

    // M5 close clearance (5.3 mm) + ISO 10642 countersunk (dk=11.2) + head_gap=0.2 -> cs_diameter=11.6, cs_angle=90.
    must(
      ops.solid.hole(
        { position: [55, 20, 20], clearance: "M5", fit: "close", head: "countersunk_socket_screw", head_gap: 0.2 },
        meta(ops, "M5 CSK clearance countersink"),
      ),
    );
    const rTop = 11.6 / 2;
    const rBore = 5.3 / 2;
    const hCone = rTop - rBore; // tan(45°) = 1
    const vCsk = (Math.PI * hCone / 3) * (rTop * rTop + rTop * rBore + rBore * rBore) + Math.PI * rBore * rBore * (20 - hCone);
    expect(measureBody(ops, "Plate").volume_mm3).toBeCloseTo(v0 - vShcs - vCsk, 3);
  });
});

describe("solid.hole: tapped holes and thread tables", () => {
  // Value: protects=ISO 2306 metric coarse/fine + off-list, UNC/UNF, G/Rp tap drills, ISO 965-1 drill limits, and what modeled:true refuses;
  // fails_when=tap drill sizes, or class validation breaks; why_new=tapped hole contract;
  // seam=src/ops/threads.ts + PilotCadOps.solid.hole; no_claim=modeled threads.
  it("resolves metric coarse/fine, UNC/UNF and pipe tap drills and enforces class drill limits", () => {
    const req = (s: string) => {
      const r = parseTappedThread(s);
      if (!r.ok) throw new Error(r.error);
      return r.thread;
    };
    expect(req("M3")).toMatchObject({ family: "iso_metric", series: "iso_metric_coarse", majorDiameter: 3, pitch: 0.5, tapDrill: 2.5 });
    expect(req("M10x1.25")).toMatchObject({ family: "iso_metric", series: "iso_metric_fine", majorDiameter: 10, pitch: 1.25, tapDrill: 8.8 });
    expect(req("M11x1")).toMatchObject({ family: "iso_metric", series: "iso_metric_fine", majorDiameter: 11, pitch: 1, tapDrill: 10 });
    expect(req("1/4-20 UNC")).toMatchObject({ series: "unc", tapDrill: 5.1054 });
    expect(req("1/4-20")).toMatchObject({ series: "unc", tapDrill: 5.1054 });
    expect(req("#10-32 UNF")).toMatchObject({ series: "unf", tapDrill: 4.0386 });
    expect(req("10-32")).toMatchObject({ series: "unf", tapDrill: 4.0386 });
    expect(req("G 1/4")).toMatchObject({ series: "bspp_g", tapDrill: 11.8 });
    expect(req("Rp 1/2")).toMatchObject({ series: "bspt_r", tapDrill: 18.5 });

    const range = tapDrillRange(req("M8"), "6H")!;
    expect(range[0]).toBeCloseTo(6.647, 3);
    expect(range[1]).toBeCloseTo(6.912, 3);

    const ops = new PilotCadOps(kernel, solver);
    plate(ops, 60, 40, 20, "Block");

    // Left-hand UNC partial-depth tapped hole: 1/4-20 UNC LH 2B, thread_depth=10, blind depth=15.
    const r = must(
      ops.solid.hole(
        { position: [20, 20, 20], thread: "1/4-20 UNC", thread_class: "2B", hand: "left", thread_depth: 10, depth: 15 },
        meta(ops, "1/4-20 LH tapped"),
      ),
    );
    expect(r.threads).toHaveLength(1);
    expect(r.threads![0]).toMatchObject({
      designation: "1/4-20 UNC-2B-LH",
      series: "unc",
      drill_diameter: 5.1054,
      hand: "left",
      class: "2B",
      start: 0,
      end: 10,
    });

    // Custom drill diameter within M8 6H limits (6.7 mm) is accepted.
    const okCustom = must(
      ops.solid.hole(
        { position: [40, 20, 20], thread: "M8", thread_class: "6H", diameter: 6.7, depth: 12 },
        meta(ops, "M8 with custom 6.7 drill"),
      ),
    );
    expect(okCustom.threads![0]!.drill_diameter).toBe(6.7);

    // Custom drill diameter outside M8 6H limits (7.5 mm) is refused.
    const badCustom = ops.solid.hole(
      { position: [50, 20, 20], thread: "M8", thread_class: "6H", diameter: 7.5, depth: 12 },
      meta(ops, "M8 with oversize drill"),
    );
    expect(badCustom.ok).toBe(false);
    if (!badCustom.ok) expect(badCustom.error.code).toBe("BadParams");

    // A modelled thread has no class, and needs a thread (tests/thread.test.ts cuts them).
    for (const [p, why] of [[{ thread: "M8", thread_class: "6H" }, /absent with modeled: true/], [{ diameter: 8 }, /`modeled` needs `thread`/]] as const) {
      const r = ops.solid.hole({ position: [50, 20, 20], modeled: true, depth: 12, ...p }, meta(ops, "no such modelled thread"));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.what).toMatch(why);
    }
  });
});

describe("solid.hole: sketch placement, face roles and downstream features", () => {
  // Value: protects=sketch-point hole placement defaults (standalone points + circle centres, not line endpoints),
  // face-sketch default targeting (leaving sibling body uncut), flip, single, and point-prefixed face roles;
  // fails_when=sketchHolePoints picks line endpoints, cuts sibling bodies, or drops point:<id>: roles;
  // why_new=multi-point holes and face-sketch targeting; seam=sketchHolePoints + Replayer.hole; no_claim=none.
  it("drills default sketch points on a face-sketch body only and assigns point-prefixed face roles", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude: plateStep } = plate(ops, 60, 40, 10, "Plate");

    // Second sibling body stacked right below the plate (z = -10..0).
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "lower sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [60, 40] }, meta(ops, "lower rect")));
    must(ops.sketch.finish({}, meta(ops, "finish lower")));
    must(ops.solid.extrude({ distance: 10, direction: "negative", name: "Base" }, meta(ops, "extrude base")));
    const baseVolBefore = measureBody(ops, "Base").volume_mm3!;

    // Sketch on top face of Plate: a line (whose endpoints must NOT become holes), two standalone points, and a circle.
    const sk = must(ops.sketch.create({ plane: { face: { step: plateStep.feature, role: "top" } }, name: "MountPts" }, meta(ops, "face sketch")));
    must(ops.sketch.line({ points: [[5, 5], [55, 5]], construction: true }, meta(ops, "guide line")));
    const p1 = must(ops.sketch.point({ point: [15, 20] }, meta(ops, "pt 1"))).created!.points[0]!;
    const p2 = must(ops.sketch.point({ point: [45, 20] }, meta(ops, "pt 2"))).created!.points[0]!;
    must(ops.sketch.circleCenter({ center: [30, 20], radius: 4 }, meta(ops, "circle")));
    must(ops.sketch.finish({}, meta(ops, "finish mount sketch")));

    // Omit `points` and `targets`: should drill at p1, p2 and the circle centre (3 holes), cutting Plate ONLY (not Base).
    const hole = must(ops.solid.hole({ sketch: sk.feature, diameter: 6 }, meta(ops, "3 mount holes")));
    expect(hole.changed_bodies).toEqual(["Plate"]);
    expect(measureBody(ops, "Base").volume_mm3).toBeCloseTo(baseVolBefore, 4);
    expect(measureBody(ops, "Plate").volume_mm3).toBeCloseTo(60 * 40 * 10 - 3 * Math.PI * 9 * 10, 3);

    // Every bore face carries a point:<id>:bore role qualified by maker and step.
    const boreRoles = hole.faces!.map((f) => f.role).filter((r) => r.endsWith(":bore"));
    expect(boreRoles).toHaveLength(3);
    expect(boreRoles.some((r) => r.includes(`point:${p1}:bore`))).toBe(true);
    expect(boreRoles.some((r) => r.includes(`point:${p2}:bore`))).toBe(true);

    // With explicit targets: ["Plate", "Base"] and direction (since p1 was already drilled through Plate), cuts both bodies!
    const both = must(
      ops.solid.hole(
        { sketch: "MountPts", points: [p1], single: true, direction: [0, 0, -1], diameter: 8, targets: ["Plate", "Base"] },
        meta(ops, "drill both"),
      ),
    );
    expect([...both.changed_bodies].sort()).toEqual(["Base", "Plate"]);
    expect(measureBody(ops, "Base").volume_mm3).toBeCloseTo(baseVolBefore - Math.PI * 16 * 10, 3);
  });

  // Value: protects=hole faces and edges carry stable roles usable by downstream solid.fillet and sketch.create;
  // fails_when=solid.hole is missing from NAMED_STEPS or boolean drops hole face roles; why_new=single-boolean role contract;
  // seam=GeometryKernel.boolean + NAMED_STEPS + solid.fillet + sketch.create; no_claim=none.
  it("supports downstream sketch on counterbore floor and fillet on hole rim edge", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = plate(ops, 50, 50, 20, "Block");

    const hole = must(
      ops.solid.hole(
        { position: [25, 25, 20], diameter: 8, type: "counterbore", cb_diameter: 18, cb_depth: 6 },
        meta(ops, "counterbore hole"),
      ),
    );
    const floorFace = hole.faces!.find((f) => f.role === `${extrude.feature}:${hole.feature}:cbore:floor`);
    expect(floorFace).toBeDefined();
    expect(hole.faces!.some((f) => f.role === `${extrude.feature}:${hole.feature}:cbore`)).toBe(true);
    expect(hole.faces!.some((f) => f.role === `${extrude.feature}:${hole.feature}:bore`)).toBe(true);

    // Downstream sketch on the counterbore floor (at z = 14).
    const onFloor = must(
      ops.sketch.create({ plane: { face: { step: hole.feature, role: floorFace!.role } } }, meta(ops, "sketch on cbore floor")),
    );
    expect(ops.sketches().find((s) => s.stepId === onFloor.feature)!.frame.origin[2]).toBeCloseTo(14, 6);
    must(ops.sketch.finish({}, meta(ops, "finish floor sketch")));

    // Downstream fillet on the top rim edge of the counterbore (where top face meets cbore face).
    const rimEdge = hole.edges!.find((e) => e.role.includes("top") && e.role.includes("cbore"));
    expect(rimEdge).toBeDefined();
    const filleted = must(
      ops.solid.fillet({ edges: [{ step: hole.feature, role: rimEdge!.role }], radius: 1 }, meta(ops, "fillet cbore rim")),
    );
    expect(filleted.evaluation.status).toBe("ok");
  });
});

describe("solid.hole: refusals, amend, undo/redo and cold replay", () => {
  // Value: protects=typed refusals for unknown keys, unported keys, bad geometry;
  // fails_when=invalid params land in the log or produce wrong error code; why_new=typed contract;
  // seam=PilotCadOps.solid.hole + paramsError + Replayer.hole; no_claim=none.
  it("refuses unknown keys, unported keys, off-face points and invalid dimensions with zero side effects", () => {
    const ops = new PilotCadOps(kernel, solver);
    plate(ops, 40, 40, 10, "Plate");
    const rev = ops.revision;

    // Unknown key (typo)
    const typo = ops.execute("solid.hole", { position: [20, 20, 10], diameter: 6, dpeth: 5 }, meta(ops, "typo"));
    expect(typo.ok).toBe(false);
    if (!typo.ok) expect(typo.error.code).toBe("BadParams");

    // Unported key
    const far = ops.execute("solid.hole", { position: [20, 20, 10], diameter: 6, far: { type: "counterbore" } }, meta(ops, "far"));
    expect(far.ok).toBe(false);
    if (!far.ok) expect(far.error.what).toMatch(/not ported/i);

    // Off-face position without from_position
    const off = ops.solid.hole({ position: [20, 20, 25], diameter: 6 }, meta(ops, "off face"));
    expect(off.ok).toBe(false);

    // Counterbore narrower than bore
    const narrowCb = ops.solid.hole({ position: [20, 20, 10], diameter: 10, type: "counterbore", cb_diameter: 8, cb_depth: 3 }, meta(ops, "narrow cb"));
    expect(narrowCb.ok).toBe(false);

    // Each limit is told apart, with the values (upstream a_refused_hole_names_the_value_at_fault, #34992).
    const what = (params: Record<string, unknown>) => refused(ops.execute("solid.hole", { position: [20, 20, 10], diameter: 6, ...params }, meta(ops, "refused")), "BadParams").what;
    expect(what({ type: "counterbore", cb_diameter: 4, cb_depth: 3, depth: 5 })).toContain("the counterbore must be wider than the hole: its 4 mm diameter is not wider than the hole's 6 mm");
    expect(what({ type: "counterbore", cb_diameter: 11, cb_depth: 7, depth: 5 })).toContain("the counterbore must be shallower than the hole's 5 mm depth: its 7 mm depth reaches the end of it");
    expect(what({ type: "counterbore", cb_diameter: 11, cb_depth: 7, to: [20, 20, 5] })).toContain("the counterbore must be shallower than the hole's 5 mm depth: its 7 mm depth reaches the end of it");
    expect(what({ type: "countersink", cs_diameter: 3 })).toContain("the countersink must be at least as wide as the hole: its 3 mm diameter is narrower than the hole's 6 mm");

    // Nothing polluted the log!
    expect(ops.revision).toBe(rev);
  });

  // Upstream through_all_counterbore_and_countersink_head_clearance_past_exit_build_the_wide_hole and #32267 (#33664): a
  // recess as deep as the plate leaves a hole of its own width, a countersink as wide as the hole the plain hole. A floor
  // left under a counterbore, however thin, stays (#38537).
  it("builds plain holes where the recess is as deep as the part or as wide as the hole", () => {
    const left = (size: number, params: Record<string, unknown>) => {
      const ops = new PilotCadOps(kernel, solver);
      plate(ops, 4 * size, 4 * size, size, "Plate");
      const r = must(ops.execute("solid.hole", { position: [2 * size, 2 * size, size], diameter: 0.6 * size, ...params }, meta(ops, "a hole")));
      expect(r.evaluation.status).toBe("ok");
      return { cut: (16 * size ** 3 - measureBody(ops, "Plate").volume_mm3!) / size ** 3, roles: r.faces!.map((f) => f.role.split(":").slice(2).join(":")).filter((x) => /^(bore|floor|cbore|csink)/.test(x)) };
    };
    for (const size of [0.5, 10, 400]) {
      const wide = Math.PI * 0.36, narrow = Math.PI * 0.09;
      const cb = (cb_depth: number) => left(size, { type: "counterbore", cb_diameter: 1.2 * size, cb_depth });
      for (const at of [cb(size), cb(1.2 * size)]) {
        expect(at.cut).toBeCloseTo(wide, 6);
        expect(at.roles).toEqual(["cbore"]);
      }
      const thin = 0.001;
      const floor = cb(size - thin);
      expect(Math.abs(floor.cut - (wide - ((wide - narrow) * thin) / size))).toBeLessThan(1e-8);
      expect(floor.roles).toContain("cbore:floor");
      expect(left(size, { type: "countersink", cs_diameter: 1.2 * size, head_clearance: size }).cut).toBeCloseTo(wide, 6);
      expect(left(size, { type: "countersink", cs_diameter: 0.6 * size, head_clearance: 0.1 * size }).cut).toBeCloseTo(narrow, 6);
    }
  });

  // Value: protects=strict typed contract across every sizing key on a valid plate (upstream schema/hole.rs 057d00a805):
  // wrong types, unknown enums, zero/negative lengths, and out-of-range angles return BadParams with zero side effects;
  // fails_when=a hostile value crashes, silently coerces, or commits corrupt geometry/threads; why_new=code-review fix;
  // seam=PilotCadOps.solid.hole -> paramsError -> resolveHoleSizing; no_claim=none.
  it("refuses hostile types, invalid enums, and non-positive lengths on every sizing key without crashing or committing", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = plate(ops, 40, 40, 15, "Plate");
    const rev = ops.revision;

    const badCalls: Record<string, unknown>[] = [
      { position: [20, 20, 15], diameter: 6, type: "bogus" },
      { position: [20, 20, 15], diameter: 6, type: 123 },
      { position: [20, 20, 15], thread: "M6", hand: "bogus", depth: 8 },
      { position: [20, 20, 15], diameter: 6, hand: "right" },
      { position: [20, 20, 15], thread: "M6", modeled: "yes", depth: 8 },
      { position: [20, 20, 15], diameter: 0 },
      { position: [20, 20, 15], diameter: -5 },
      { position: [20, 20, 15], clearance: "M5", diameter: "bad" },
      { position: [20, 20, 15], diameter: 6, type: "counterbore", cb_diameter: 12, cb_depth: -2 },
      { position: [20, 20, 15], diameter: 6, type: "counterbore", cb_diameter: 12, cb_depth: 0 },
      { position: [20, 20, 15], diameter: 6, type: "countersink", cs_diameter: 12, head_clearance: -3 },
      { position: [20, 20, 15], thread: "M6", depth: 10, thread_depth: -4 },
      { position: [20, 20, 15], thread: "M6", depth: 10, thread_depth: 0 },
      { position: [20, 20, 15], diameter: 6, depth: 8, tip_angle: 0.05 },
      { position: [20, 20, 15], diameter: 6, type: "countersink", cs_diameter: 12, cs_angle: 0.05 },
      { position: [20, 20, 15], diameter: 6, thread: "   " },
      { position: [20, 20, 15], clearance: "M5", fit: 123 },
      { position: [20, 20, 15], clearance: "M5", head: 123 },
      { position: [20, 20, 15], thread: "M6", series: 123, depth: 8 },
      { position: [20, 20, 15], thread: "M6", thread_class: 123, depth: 8 },
    ];
    for (const p of badCalls) {
      const r = ops.execute("solid.hole", p, meta(ops, `hostile ${JSON.stringify(p)}`));
      expect(r.ok, `expected refusal for ${JSON.stringify(p)}`).toBe(false);
      if (!r.ok) {
        expect(r.error.code).toBe("BadParams");
        expect(r.error.sideEffects).toBe("none");
      }
    }
    expect(ops.revision).toBe(rev);

    // single: true without explicit points works on a 1-point sketch, and refuses a 2-point sketch.
    const sk1 = must(ops.sketch.create({ plane: { face: { step: extrude.feature, role: "top" } } }, meta(ops, "1-pt sketch")));
    must(ops.sketch.point({ point: [10, 10] }, meta(ops, "only pt")));
    must(ops.sketch.finish({}, meta(ops, "finish 1-pt")));
    const singleOk = must(ops.solid.hole({ sketch: sk1.feature, single: true, diameter: 4 }, meta(ops, "single on 1-pt sketch")));
    expect(singleOk.evaluation.status).toBe("ok");

    // Self-reference on amend `to` is refused.
    const selfTo = ops.amend(singleOk.feature, { to: { face: { step: singleOk.feature, role: `${extrude.feature}:${singleOk.feature}:bore` } } }, meta(ops, "self to"));
    expect(selfTo.ok).toBe(false);

    // BSPT (R, Rp, Rc) catalogue name and ASME B1.1 1/4-20 UNC 2B exact drill range (4.9784..5.2578 mm).
    const quarter = parseTappedThread("1/4-20 UNC");
    if (!quarter.ok) throw new Error(quarter.error);
    const uRange = tapDrillRange(quarter.thread, "2B");
    expect(uRange[0]).toBeCloseTo(4.9784, 4);
    expect(uRange[1]).toBeCloseTo(5.2578, 4);

    // Deep tapped countersink (recess > depth) warns and never records an inverted start > end thread.
    const deepCs = must(
      ops.solid.hole(
        { position: [30, 30, 15], thread: "M6", type: "countersink", cs_diameter: 16, depth: 3 },
        meta(ops, "shallow tapped countersink"),
      ),
    );
    expect(deepCs.threads ?? []).toHaveLength(0);
    expect(deepCs.warnings.some((w) => /no cylindrical wall to thread/i.test(w))).toBe(true);

    // BSPT (R, Rp, Rc) series name accepted.
    const pipeHole = must(
      ops.solid.hole(
        { position: [10, 30, 15], thread: "Rp 1/8", series: "BSPT (R, Rp, Rc)", depth: 8, thread_depth: 12 },
        meta(ops, "Rp 1/8 with series and excess thread_depth"),
      ),
    );
    expect(pipeHole.threads).toHaveLength(1);
    expect(pipeHole.threads![0]!.end).toBeCloseTo(8, 4);
    expect(pipeHole.warnings.some((w) => /thread_depth exceeds/i.test(w))).toBe(true);
  });

  // Value: protects=amend, undo/redo, body rename tracking on cosmetic threads, and cold replay via PilotCadOps.fromEntries;
  // fails_when=amend drops thread info, rename breaks thread body name, or cold replay produces different volume/threads;
  // why_new=log durability for solid.hole; seam=PilotCadOps.amend + fromEntries + Replayer.hole; no_claim=none.
  it("supports amend, body rename tracking on threads, undo/redo and cold replay", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = plate(ops, 40, 40, 15, "Plate");
    const hole = must(ops.solid.hole({ position: [20, 20, 15], thread: "M6", thread_class: "6H", depth: 10 }, meta(ops, "M6 tapped hole")));
    expect(ops.getState().threads).toHaveLength(1);
    expect(ops.getState().threads![0]!.designation).toBe("M6-6H");

    // Rename the body -> cosmetic thread tracks the new body name!
    must(ops.amend(extrude.feature, { name: "Flange" }, meta(ops, "rename body to Flange")));
    expect(ops.getState().threads![0]!.body).toBe("Flange");

    // Amend hole from M6 to M10 -> diameter changes from 5.0 to 8.5 mm and thread updates!
    must(ops.amend(hole.feature, { thread: "M10" }, meta(ops, "change to M10")));
    expect(ops.getState().threads![0]!.designation).toBe("M10-6H");
    expect(ops.getState().threads![0]!.drill_diameter).toBe(8.5);
    const volM10 = measureBody(ops, "Flange").volume_mm3!;
    expect(volM10).toBeCloseTo(40 * 40 * 15 - Math.PI * (8.5 / 2) ** 2 * 10, 3);

    // Undo brings back M6, redo restores M10.
    must(ops.undo(meta(ops, "undo to M6")));
    expect(ops.getState().threads![0]!.designation).toBe("M6-6H");
    must(ops.redo(meta(ops, "redo to M10")));
    expect(ops.getState().threads![0]!.designation).toBe("M10-6H");

    // Cold replay from raw log entries matches identically.
    const cold = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(measureBody(cold, "Flange").volume_mm3).toBeCloseTo(volM10, 6);
    expect(cold.getState().threads).toEqual(ops.getState().threads);
  });

  // Value: protects=thread parser, series check, tolerance class, tap-drill lower bound, and cross-field sizing refusals
  // across threads.ts and hole.ts; fails_when=external classes (6g/2A), embedded classes (M8-6H), external pipe R,
  // undersize tap drills, or mismatched head/type combinations slip past validation; why_new=covers refusal & class
  // branches in threads.ts and resolveHoleSizing; seam=PilotCadOps.solid.hole -> resolveHoleSizing -> threads.ts;
  // no_claim=none.
  it("refuses invalid thread spellings, classes, undersize drills, series mismatches and cross-field sizing errors", () => {
    // Thread parsing refusals (embedded class, external pipe R, missing coarse pitch, wrong UNC/UNF hint).
    expect(parseTappedThread("M8-6H")).toMatchObject({ ok: false, error: expect.stringMatching(/thread_class/) });
    expect(parseTappedThread("1/4-20 UNC-2B")).toMatchObject({ ok: false, error: expect.stringMatching(/thread_class/) });
    expect(parseTappedThread("R 1/4")).toMatchObject({ ok: false, error: expect.stringMatching(/external thread/) });
    expect(parseTappedThread("M28")).toMatchObject({ ok: false, error: expect.stringMatching(/no coarse ISO pitch/) });
    expect(parseTappedThread("1/4-20 UNF")).toMatchObject({ ok: false, error: expect.stringMatching(/1\/4-20 UNC/) });

    // Tolerance class rules: compound metric, external hints (6g / 2A), Unified 1B < 1/4 in, pipe refusal, 6G & 3B ranges.
    const m8 = parseTappedThread("M8");
    const n10 = parseTappedThread("#10-24 UNC");
    const pipeG = parseTappedThread("G 1/4");
    if (!m8.ok || !n10.ok || !pipeG.ok) throw new Error("expected valid threads");
    expect(checkTappedClass(m8.thread, "5H6H")).toBeNull();
    expect(checkTappedClass(m8.thread, "6H6H")).toMatch(/ISO 965-1/);
    expect(checkTappedClass(m8.thread, "6g")).toMatch(/external thread/);
    expect(checkTappedClass(n10.thread, "2A")).toMatch(/external thread/);
    expect(checkTappedClass(n10.thread, "1B")).toMatch(/2B or 3B/);
    expect(checkTappedClass(pipeG.thread, "6H")).toMatch(/no tolerance class/);
    const m8_6G = tapDrillRange(m8.thread, "6G");
    const m8_6H = tapDrillRange(m8.thread, "6H");
    expect(m8_6G[0]).toBeGreaterThan(m8_6H[0]); // G position adds positive fundamental deviation EI
    const n10_3B = tapDrillRange(n10.thread, "3B");
    expect(n10_3B[1]).toBeGreaterThan(n10_3B[0]);

    const ops = new PilotCadOps(kernel, solver);
    plate(ops, 40, 40, 15, "Plate");
    const rev = ops.revision;

    // Cross-field & domain refusals through PilotCadOps.solid.hole (zero side effects).
    expect(refused(ops.solid.hole({ position: [20, 20, 15], thread: "M8", series: "unc", depth: 8 }, meta(ops, "series mismatch")), "BadParams").what).toMatch(/not UNC/);
    expect(refused(ops.solid.hole({ position: [20, 20, 15], thread: "M8", thread_class: "6H", diameter: 6.0, depth: 8 }, meta(ops, "undersize drill")), "BadParams").what).toMatch(/smaller than the thread's minor diameter/);
    expect(refused(ops.solid.hole({ position: [20, 20, 15], diameter: 6, head: "ISO 4762" }, meta(ops, "head without clearance")), "BadParams").what).toMatch(/needs `clearance`/);
    expect(refused(ops.solid.hole({ position: [20, 20, 15], clearance: "M5", head_gap: 0.5 }, meta(ops, "head_gap without head")), "BadParams").what).toMatch(/needs `head`/);
    expect(refused(ops.solid.hole({ position: [20, 20, 15], clearance: "M5", head: "ISO 4762", head_gap: 10 }, meta(ops, "head_gap too big")), "BadParams").what).toMatch(/head_gap/);
    expect(refused(ops.solid.hole({ position: [20, 20, 15], clearance: "M5", head: "ISO 4762", type: "countersink" }, meta(ops, "head type mismatch")), "BadParams").what).toMatch(/counterbore/);
    expect(refused(ops.solid.hole({ position: [20, 20, 15], diameter: 6, type: "simple", cb_diameter: 12, cb_depth: 3 }, meta(ops, "cb on simple")), "BadParams").what).toMatch(/counterbore/);
    expect(refused(ops.solid.hole({ position: [20, 20, 15], diameter: 6, type: "simple", cs_diameter: 12 }, meta(ops, "cs on simple")), "BadParams").what).toMatch(/countersink/);
    expect(refused(ops.solid.hole({ position: [20, 20, 15], diameter: 6, type: "counterbore", cb_diameter: 12, cb_depth: 3, head_clearance: 1 }, meta(ops, "head_clearance on cbore")), "BadParams").what).toMatch(/countersink/);
    expect(ops.revision).toBe(rev);
  });

  // Value: protects=type:"drilled" default 118 deg cone, truncated countersink cone with drill tip (holeToolSection
  // zConeEnd <= bottom + hasTip), and oblique/slanted planar entry rise; fails_when=drilled omits default tip, truncated
  // tipped countersink drops its cone/tip geometry, or oblique entry leaves a hanging lip; why_new=covers remaining
  // holeToolSection and run-on rise branches; seam=holeToolSection + Replayer.hole; no_claim=none.
  it("builds default drilled 118 deg tip, truncated tipped countersink, and oblique planar entry cleanly", () => {
    const ops = new PilotCadOps(kernel, solver);
    plate(ops, 100, 40, 20, "Plate");
    const v0 = 100 * 40 * 20;

    // 1. type: "drilled" without tip_angle -> defaults to 118 deg cone.
    must(ops.solid.hole({ position: [15, 20, 20], diameter: 8, type: "drilled", depth: 10 }, meta(ops, "drilled default 118")));
    const r1 = 4;
    const tipH1 = r1 / Math.tan((118 * Math.PI) / 360);
    const vDrilled = Math.PI * r1 * r1 * 10 + (Math.PI * r1 * r1 * tipH1) / 3;
    expect(measureBody(ops, "Plate").volume_mm3).toBeCloseTo(v0 - vDrilled, 3);

    // 2. Shallow countersink (depth=2 < coneH=(8-2)/tan(45)=6) WITH tip_angle=118 -> truncated frustum (rTop=8 -> rEnd=6) + tip cone (r=2).
    must(
      ops.solid.hole(
        { position: [45, 20, 20], diameter: 4, type: "countersink", cs_diameter: 16, cs_angle: 90, depth: 2, tip_angle: 118 },
        meta(ops, "truncated tipped csink"),
      ),
    );
    const rTop = 8;
    const rEnd = 6; // 8 - 2 * tan(45°)
    const rBore = 2;
    const tipH2 = rBore / Math.tan((118 * Math.PI) / 360);
    const vTrunc = (Math.PI * 2 / 3) * (rTop * rTop + rTop * rEnd + rEnd * rEnd) + (Math.PI * rBore * rBore * tipH2) / 3;
    expect(measureBody(ops, "Plate").volume_mm3).toBeCloseTo(v0 - vDrilled - vTrunc, 3);

    // 3. Oblique/slanted through-hole at 30 deg from -Z on top face: length through 20 mm plate is 20 / cos(30°).
    const ang = Math.PI / 6;
    must(
      ops.solid.hole(
        { position: [75, 20, 20], direction: [Math.sin(ang), 0, -Math.cos(ang)], diameter: 6 },
        meta(ops, "oblique 30 deg through hole"),
      ),
    );
    const vOblique = Math.PI * 3 * 3 * (20 / Math.cos(ang));
    expect(measureBody(ops, "Plate").volume_mm3).toBeCloseTo(v0 - vDrilled - vTrunc - vOblique, 2);
  });

  // Value: protects=To Object with {vertex}, raw [x,y,z] resolution, stacked-body entersNext guard (#17873), parallel
  // to-face refusal, and conflict rebind via ops.resolve on solid.hole to:{face}; fails_when=vertex target is ignored,
  // blind hole at interface leaks into lower body, or resolve cannot rebind a hole's lost To face; why_new=covers
  // holeTo, entersNext, and cadops resolve branches for solid.hole; seam=PilotCadOps.solid.hole/resolve + Replayer.hole;
  // no_claim=none.
  it("supports To Object vertex/array, stacked-body interface guard, parallel-face refusal and resolve rebind", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude: plateExt } = plate(ops, 60, 40, 10, "Plate");

    // Stacked Base body directly beneath Plate (z = -10..0).
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "base sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [60, 40] }, meta(ops, "base rect")));
    must(ops.sketch.finish({}, meta(ops, "finish base")));
    must(ops.solid.extrude({ distance: 10, direction: "negative", name: "Base" }, meta(ops, "extrude base")));
    const baseVol = measureBody(ops, "Base").volume_mm3!;

    // 1. Blind hole depth 10 with BOTH Plate & Base targeted stops at z=0 interface without extending into Base (entersNext guard).
    must(
      ops.solid.hole(
        { position: [15, 20, 10], diameter: 6, depth: 10, targets: ["Plate", "Base"] },
        meta(ops, "stop at stacked interface"),
      ),
    );
    expect(measureBody(ops, "Base").volume_mm3).toBeCloseTo(baseVol, 4);
    expect(measureBody(ops, "Plate").volume_mm3).toBeCloseTo(60 * 40 * 10 - Math.PI * 9 * 10, 3);

    // 2. To Object using raw [x,y,z] corner of StopA (z = 4): resolves to { vertex } and stops at z=4 (depth = 6 mm).
    const stopA = box(ops, { p0: [80, 0], p1: [90, 10], distance: 4, name: "StopA" }).extrude;
    const stopB = box(ops, { p0: [100, 0], p1: [110, 10], distance: 7, name: "StopB" }).extrude;
    const vertHole = must(
      ops.solid.hole(
        { position: [30, 20, 10], direction: [0, 0, -1], diameter: 6, to: [80, 0, 4], targets: ["Plate"] },
        meta(ops, "hole to vertex z=4"),
      ),
    );
    const vertEntry = ops.entries().map((e) => e.entry).find((e) => e.kind === "op" && e.stepId === vertHole.feature);
    expect(vertEntry?.kind === "op" && Object.keys(vertEntry.params["to"] as object)).toEqual(["vertex"]);
    expect(measureBody(ops, "Plate").volume_mm3).toBeCloseTo(60 * 40 * 10 - Math.PI * 9 * 10 - Math.PI * 9 * 6, 3);

    // 3. Parallel To face (side wall of StopA) is refused cleanly.
    const sideFace = stopA.faces!.find((f) => f.role.startsWith("side:"))!;
    expect(
      refused(
        ops.solid.hole(
          { position: [45, 20, 10], diameter: 6, to: { face: { step: stopA.feature, role: sideFace.role } }, targets: ["Plate"] },
          meta(ops, "parallel to face"),
        ),
        "BadParams",
      ).what,
    ).toMatch(/parallel to the hole axis/);

    // 4. To face conflict + ops.resolve rebind from StopA:top (z=4 -> depth 6) to StopB:top (z=7 -> depth 3).
    const bound = must(
      ops.solid.hole(
        { position: [45, 20, 10], diameter: 6, to: { face: { step: stopA.feature, role: "top" } }, targets: ["Plate"] },
        meta(ops, "hole to StopA top"),
      ),
    );
    const volBeforeDrop = measureBody(ops, "Plate").volume_mm3!;
    expect(volBeforeDrop).toBeCloseTo(60 * 40 * 10 - Math.PI * 9 * (10 + 6 + 6), 3);

    must(ops.retract(stopA.feature, meta(ops, "retract StopA")));
    const c = ops.getState().conflicts.find((x) => x.ownerStep === bound.feature)!;
    expect(c).toBeDefined();
    must(ops.resolve(c.conflictKey, { rebind: { step: stopB.feature, role: "top" } }, meta(ops, "rebind hole to StopB top")));
    // Also retract the vertex hole or rebind it to StopB so Plate volume reflects the rebound face hole cleanly:
    const cVert = ops.getState().conflicts.find((x) => x.ownerStep !== bound.feature);
    if (cVert) must(ops.resolve(cVert.conflictKey, { retract: true }, meta(ops, "retract vertex hole")));
    expect(ops.getState().conflicts).toHaveLength(0);
    expect(measureBody(ops, "Plate").volume_mm3).toBeCloseTo(60 * 40 * 10 - Math.PI * 9 * (10 + 3), 3);
    void plateExt;
  });

  // Value: protects=sketchHolePoints exclusions (arc ends/centre, spline points, construction-rect diagonal midpoint,
  // circular pattern centre), sketchHoleDir +normal auto-direction, flip:true no-material warning, and deleted sketch-point
  // skip warning; fails_when=non-hole sketch reference points get drilled, underside sketch drills into air, or deleted
  // points crash instead of warning; why_new=covers sketchHolePoints & sketchHoleDir branches; seam=hole.ts + replay.ts;
  // no_claim=none.
  it("excludes reference sketch points, auto-directs underside sketches, warns on flip-into-air and gone points", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = plate(ops, 80, 60, 10, "Plate");

    // 1. Face sketch on top face with: 1 standalone point, 1 circle, 1 arc (3 points: center + start + end, all excluded),
    // 1 spline (control points excluded), 1 construction center-rectangle (corners + diagonal midpoint excluded), and a
    // circular pattern of the standalone point (pattern center excluded).
    const sk = must(ops.sketch.create({ plane: { face: { step: extrude.feature, role: "top" } }, name: "RefSketch" }, meta(ops, "ref sketch")));
    const pt = must(ops.sketch.point({ point: [20, 30] }, meta(ops, "hole pt"))).created!.points[0]!;
    must(ops.sketch.circleCenter({ center: [60, 30], radius: 3 }, meta(ops, "hole circle")));
    must(ops.sketch.arcCenterPoint({ center: [40, 15], start: [45, 15], end: [40, 20] }, meta(ops, "ref arc")));
    must(ops.sketch.splineFitPoint({ points: [[10, 50], [20, 55], [30, 50]] }, meta(ops, "ref spline")));
    must(ops.sketch.rectangleCenter({ center: [40, 45], corner: [48, 50], construction: true }, meta(ops, "construction center rect")));
    const patCenter = must(ops.sketch.point({ point: [20, 20] }, meta(ops, "pattern center"))).created!.points[0]!;
    must(ops.execute("sketch.pattern.circular", { entities: [pt], center: patCenter, count: 2, angle: 180 }, meta(ops, "2-pt circular pattern")));
    must(ops.sketch.finish({}, meta(ops, "finish ref sketch")));

    // Expected hole sites: pt, its 1 circular copy, and the circle centre = 3 holes total (NOT arc, spline, rect midpoint, or pattern center).
    const hRef = must(ops.solid.hole({ sketch: sk.feature, diameter: 4 }, meta(ops, "drill filtered sketch points")));
    const bores = hRef.faces!.filter((f) => f.role.endsWith(":bore"));
    expect(bores).toHaveLength(3);
    expect(measureBody(ops, "Plate").volume_mm3).toBeCloseTo(80 * 60 * 10 - 3 * Math.PI * 4 * 10, 3);

    // 2. Sketch on XY plane (bottom of Plate, normal +Z -> material is on +normal side): auto-direction drills +Z into Plate.
    const skBot = must(ops.sketch.create({ plane: "XY", name: "BottomPts" }, meta(ops, "bottom sketch")));
    const bp1 = must(ops.sketch.point({ point: [40, 30] }, meta(ops, "bottom pt 1"))).created!.points[0]!;
    const bp2 = must(ops.sketch.point({ point: [50, 30] }, meta(ops, "bottom pt 2"))).created!.points[0]!;
    must(ops.sketch.finish({}, meta(ops, "finish bottom sketch")));

    const up = must(ops.solid.hole({ sketch: skBot.feature, points: [bp1, bp2], diameter: 4, depth: 5 }, meta(ops, "drill up from XY")));
    expect(measureBody(ops, "Plate").volume_mm3).toBeCloseTo(80 * 60 * 10 - 3 * Math.PI * 4 * 10 - 2 * Math.PI * 4 * 5, 3);

    // 3. Flipping the bottom-sketch hole points it into air (-Z) -> succeeds with no-material warning and preserves volume.
    const volBeforeFlip = measureBody(ops, "Plate").volume_mm3!;
    const flipped = must(ops.solid.hole({ sketch: skBot.feature, points: [bp1], flip: true, diameter: 4, depth: 5 }, meta(ops, "flip into air")));
    expect(flipped.warnings.some((w) => /removes no material/i.test(w))).toBe(true);
    expect(measureBody(ops, "Plate").volume_mm3).toBeCloseTo(volBeforeFlip, 4);

    // 4. Retracting bp2 in BottomPts leaves bp1 alive: replay skips the gone point with a warning on `up`.
    const bp2Step = ops.entries().find((e) => e.entry.kind === "op" && e.entry.command === "sketch.point" && JSON.stringify(e.entry.params["point"]) === "[50,30]")!.entry;
    if (bp2Step.kind !== "op") throw new Error("expected op");
    must(ops.retract(bp2Step.stepId, meta(ops, "delete bp2")));
    const upStep = ops.getState().steps.find((s) => s.stepId === up.feature)!;
    expect(upStep.status).toBe("ok");
    expect(upStep.warning).toMatch(/no longer exist in the sketch/);
  });

  // Value: protects=no thread in State.threads outlives its hole when its body is consumed by a boolean, and one whose hole
  // is in the joined body goes to that body (upstream's model.threads keeps it); fails_when=a stale thread stays after a
  // cut used its body up, or a join loses the thread of a hole that is still there; why_new=covers ReplayState.threads
  // filtering in replay.ts; seam=Replayer.replay + solid.combine; no_claim=none.
  it("drops a consumed body's cosmetic threads from state, or gives them to the body its hole is in now", () => {
    const combined = (operation: "join" | "cut") => {
      const ops = new PilotCadOps(kernel, solver);
      plate(ops, 40, 40, 15, "Plate");
      box(ops, { p0: [30, 0], p1: [70, 40], distance: 15, name: "Host" });
      must(ops.solid.hole({ position: [20, 20, 15], thread: "M8", thread_class: "6H", depth: 10, targets: ["Plate"] }, meta(ops, "tapped hole")));
      expect(ops.getState().threads!.map((t) => t.body)).toEqual(["Plate"]);
      must(ops.execute("solid.combine", { target: "Host", tools: ["Plate"], operation, keep_tools: false }, meta(ops, "consume Plate")));
      expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Host"]);
      return (ops.getState().threads ?? []).map((t) => t.body);
    };
    expect(combined("cut")).toEqual([]);
    expect(combined("join")).toEqual(["Host"]);
  });

  // Value: protects=Pass-1 review fixes for exit gap clamping, large-plate blind depth preservation, outward/internal
  // run-on guards, single face-sketch targeting, offset sketch snapping, #9088 lateral exclusion, thread clipping/pruning,
  // narrow cbore:floor annulus role, sketch retraction failure status, inferred To Object associativity, and tiny drill refusal;
  // fails_when=any of these geometry/replay/contract regressions reappear; why_new=direct regression tests for review findings;
  // seam=none; no_claim=interactive WebGL raycasts.
  it("guards adjacent gaps, large-plate blind depths, outward/internal run-on, single targeting, offset sketches, threads, narrow annuli and To associativity", () => {
    // 1. Finite-depth exit cleanup does not gouge an adjacent body across a 0.2 mm gap, and a 9.9 mm blind hole in a
    //    1500 x 100 x 10 mm plate stays blind (does not turn into a through-hole under diagonal-scaled tolerance).
    {
      const ops = new PilotCadOps(kernel, solver);
      box(ops, { plane: "XY", p0: [0, 0], p1: [40, 40], distance: 10, name: "Top" });
      box(ops, { plane: { origin: [0, 0, -10.2], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, p0: [0, 0], p1: [40, 40], distance: 10, name: "Bottom" });
      const bottomBefore = measureBody(ops, "Bottom").volume_mm3!;
      must(ops.solid.hole({ position: [20, 20, 10], diameter: 6, depth: 10 }, meta(ops, "through Top only")));
      expect(measureBody(ops, "Bottom").volume_mm3).toBeCloseTo(bottomBefore, 6);
      expect(measureBody(ops, "Top").volume_mm3).toBeCloseTo(40 * 40 * 10 - Math.PI * 9 * 10, 3);

      const wide = new PilotCadOps(kernel, solver);
      plate(wide, 1500, 100, 10, "Long");
      must(wide.solid.hole({ position: [750, 50, 10], diameter: 6, depth: 9.9 }, meta(wide, "9.9 blind in long plate")));
      expect(measureBody(wide, "Long").volume_mm3).toBeCloseTo(1500 * 100 * 10 - Math.PI * 9 * 9.9, 2);
    }

    // 2. Outward-facing flip on a fresh plate removes 0 mm3 (no run-on crater) and internal sketch cuts exact depth.
    {
      const ops = new PilotCadOps(kernel, solver);
      const { extrude } = plate(ops, 40, 40, 10, "Plate");
      const sk = must(ops.sketch.create({ plane: { face: { step: extrude.feature, role: "top" } } }, meta(ops, "top sk")));
      must(ops.sketch.point({ point: [20, 20] }, meta(ops, "p")));
      must(ops.sketch.finish({}, meta(ops, "fin")));
      const vol0 = measureBody(ops, "Plate").volume_mm3!;
      const out = must(ops.solid.hole({ sketch: sk.feature, flip: true, diameter: 6, depth: 5 }, meta(ops, "flipped fresh")));
      expect(out.warnings.some((w) => /removes no material/i.test(w))).toBe(true);
      expect(measureBody(ops, "Plate").volume_mm3).toBeCloseTo(vol0, 6);

      // Internal sketch at z = 6 drilling down 2 mm removes exact pi * r^2 * 2 (no 0.5 mm upward run-on).
      const inner = new PilotCadOps(kernel, solver);
      plate(inner, 40, 40, 10, "Plate");
      const isk = must(inner.sketch.create({ plane: { origin: [0, 0, 6], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(inner, "inner sk")));
      must(inner.sketch.point({ point: [20, 20] }, meta(inner, "ip")));
      must(inner.sketch.finish({}, meta(inner, "ifin")));
      must(inner.solid.hole({ sketch: isk.feature, diameter: 6, depth: 2 }, meta(inner, "internal 2mm")));
      expect(measureBody(inner, "Plate").volume_mm3).toBeCloseTo(40 * 40 * 10 - Math.PI * 9 * 2, 3);
    }

    // 3. single:true on a face sketch targets only the host face body; offset sketch snaps to entry face; laterally
    //    separated tall body stays out of a counterbore as deep as the plate.
    {
      const ops = new PilotCadOps(kernel, solver);
      box(ops, { plane: "XY", p0: [0, 0], p1: [40, 40], distance: 10, name: "Lower" });
      const upper = box(ops, { plane: { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, p0: [0, 0], p1: [40, 40], distance: 10, name: "Upper" });
      const sk = must(ops.sketch.create({ plane: { face: { step: upper.extrude.feature, role: "top" } } }, meta(ops, "upper sk")));
      must(ops.sketch.point({ point: [20, 20] }, meta(ops, "p1")));
      must(ops.sketch.finish({}, meta(ops, "fin")));
      const lowerVol = measureBody(ops, "Lower").volume_mm3!;
      must(ops.solid.hole({ sketch: sk.feature, single: true, diameter: 6 }, meta(ops, "single on upper")));
      expect(measureBody(ops, "Lower").volume_mm3).toBeCloseTo(lowerVol, 6);
      expect(measureBody(ops, "Upper").volume_mm3).toBeCloseTo(40 * 40 * 10 - Math.PI * 9 * 10, 3);

      // Offset sketch 5 mm above plate requesting 7 mm depth cuts a full 7 mm into the plate.
      const off = new PilotCadOps(kernel, solver);
      plate(off, 40, 40, 10, "Plate");
      const osk = must(off.sketch.create({ plane: { origin: [0, 0, 15], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(off, "offset sk")));
      must(off.sketch.point({ point: [20, 20] }, meta(off, "op")));
      must(off.sketch.finish({}, meta(off, "ofin")));
      must(off.solid.hole({ sketch: osk.feature, diameter: 6, depth: 7 }, meta(off, "offset 7mm")));
      expect(measureBody(off, "Plate").volume_mm3).toBeCloseTo(40 * 40 * 10 - Math.PI * 9 * 7, 3);

      // A counterbore through the 10 mm plate beside a tall separated body leaves a hole of its own width.
      const tall = new PilotCadOps(kernel, solver);
      plate(tall, 40, 40, 10, "Plate");
      box(tall, { plane: "XY", p0: [100, 0], p1: [120, 40], distance: 50, name: "Tower" });
      must(tall.solid.hole({ position: [20, 20, 10], diameter: 6, type: "counterbore", cb_diameter: 12, cb_depth: 12 }, meta(tall, "a cb through")));
      expect(measureBody(tall, "Plate").volume_mm3).toBeCloseTo(40 * 40 * 10 - Math.PI * 36 * 10, 3);
      expect(measureBody(tall, "Tower").volume_mm3).toBeCloseTo(20 * 40 * 50, 3);
    }

    // 4. Thread bounds clamp to plate thickness, omit air-only thread_depth, and prune stale threads when overwritten;
    //    narrow counterbore floor (6.0 vs 6.4 mm) retains exact cbore:floor role.
    {
      const ops = new PilotCadOps(kernel, solver);
      plate(ops, 40, 40, 10, "Plate");
      const over = must(ops.solid.hole({ position: [10, 20, 10], thread: "M6", depth: 15 }, meta(ops, "over-deep M6")));
      expect(over.threads).toHaveLength(1);
      expect(over.threads![0]!.start).toBeCloseTo(0, 6);
      expect(over.threads![0]!.end).toBeCloseTo(10, 6);

      // Enlarging the M6 bore with a 10 mm plain bore removes the threaded cylindrical wall -> pruned from State.threads.
      must(ops.solid.hole({ position: [10, 20, 10], from_position: true, direction: [0, 0, -1], diameter: 10 }, meta(ops, "enlarge bore")));
      expect(ops.getState().threads ?? []).toHaveLength(0);

      // from_position 5 mm above plate with thread_depth: 3 ends in air -> no thread recorded.
      const air = must(ops.solid.hole({ position: [30, 20, 15], from_position: true, direction: [0, 0, -1], thread: "M6", depth: 10, thread_depth: 3 }, meta(ops, "air thread")));
      expect(air.threads ?? []).toHaveLength(0);

      // Narrow counterbore floor annulus (6.0 mm bore, 6.4 mm cbore) keeps cbore:floor role.
      const narrow = must(ops.solid.hole({ position: [20, 10, 10], diameter: 6, type: "counterbore", cb_diameter: 6.4, cb_depth: 2, depth: 8 }, meta(ops, "narrow cb")));
      expect(narrow.faces!.some((f) => f.role.endsWith(":cbore:floor"))).toBe(true);
    }

    // 5. Retracting a hole's sketch fails the hole (not retracted); inferred To Object binds to {face} associatively;
    //    tiny custom metric thread M0.0005x0.0004 refuses with BadParams.
    {
      const ops = new PilotCadOps(kernel, solver);
      const { extrude } = plate(ops, 40, 40, 10, "Plate");
      const sk = must(ops.sketch.create({ plane: { face: { step: extrude.feature, role: "top" } } }, meta(ops, "sk")));
      must(ops.sketch.point({ point: [20, 20] }, meta(ops, "p")));
      must(ops.sketch.finish({}, meta(ops, "fin")));
      const h = must(ops.solid.hole({ sketch: sk.feature, diameter: 6 }, meta(ops, "h")));
      must(ops.retract(sk.feature, meta(ops, "delete sketch")));
      expect(ops.getState().steps.find((s) => s.stepId === h.feature)!.status).toBe("failed");

      const toOps = new PilotCadOps(kernel, solver);
      const { extrude: plateStep } = plate(toOps, 40, 40, 10, "Plate");
      const toHole = must(toOps.solid.hole({ position: [20, 20, 10], diameter: 6, to: [20, 20, 0] }, meta(toOps, "to bottom")));
      const entry = toOps.entries().find((e) => e.entry.kind === "op" && e.entry.stepId === toHole.feature)!.entry;
      expect(entry.kind === "op" && entry.params["to"]).toEqual({ face: { step: plateStep.feature, role: "bottom" } });

      refused(toOps.solid.hole({ position: [10, 10, 10], thread: "M0.0005x0.0004", depth: 5 }, meta(toOps, "tiny thread")), "BadParams");
    }
  });

  // Value: protects=Pass-2 review fixes for cylindrical offset-sketch snapping, oblique exit gap clamping, tiny-gap tip
  // suppression, diagonal #9088 tower exclusion, 1500 mm offset-sketch & To-Object precision, oblique thread span
  // bounds, partial-depth coaxial thread pruning, single-sketch vertical-wall To inference, and amend pre-step To binding;
  // fails_when=any of these Pass-2 edge cases regress; why_new=direct regression tests for Pass-2 findings;
  // seam=none; no_claim=interactive WebGL raycasts.
  it("handles cylindrical offset snapping, oblique gaps, tiny-gap tip suppression, diagonal #9088, oblique/partial threads and amend To binding", () => {
    // 1. Offset sketch snaps cleanly onto a cylindrical wall (near root, not overwritten by far root).
    {
      const ops = new PilotCadOps(kernel, solver);
      const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "cyl sk")));
      must(ops.sketch.circleCenter({ sketch: sk.feature, center: [20, 0], radius: 10 }, meta(ops, "c")));
      must(ops.sketch.finish({ sketch: sk.feature }, meta(ops, "fin")));
      must(ops.solid.extrude({ sketch: sk.feature, distance: 20, name: "Cyl" }, meta(ops, "cyl")));
      const vol0 = measureBody(ops, "Cyl").volume_mm3!;
      const osk = must(ops.sketch.create({ plane: { origin: [0, 0, 0], x_dir: [0, 1, 0], y_dir: [0, 0, 1] } }, meta(ops, "yz")));
      must(ops.sketch.point({ point: [0, 10] }, meta(ops, "pt")));
      must(ops.sketch.finish({}, meta(ops, "ofin")));
      must(ops.solid.hole({ sketch: osk.feature, diameter: 4, depth: 3 }, meta(ops, "cyl offset hole")));
      expect(measureBody(ops, "Cyl").volume_mm3!).toBeLessThan(vol0 - 30);
    }

    // 2. Oblique exit across a 0.3 mm gap leaves the lower plate untouched; tiny 0.00015 mm gap suppresses drill tip;
    //    a counterbore through the plate leaves the diagonally separated tower (5, 5 -> dist 7.07 > r=6) alone.
    {
      const ops = new PilotCadOps(kernel, solver);
      box(ops, { plane: "XY", p0: [0, 0], p1: [60, 60], distance: 10, name: "Top" });
      box(ops, { plane: { origin: [0, 0, -10.3], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, p0: [0, 0], p1: [60, 60], distance: 10, name: "Bottom" });
      const bVol = measureBody(ops, "Bottom").volume_mm3!;
      const ang = (10 * Math.PI) / 180;
      must(ops.solid.hole({ position: [30, 30, 10], direction: [Math.sin(ang), 0, -Math.cos(ang)], diameter: 2, depth: 10 / Math.cos(ang) }, meta(ops, "oblique exit")));
      expect(measureBody(ops, "Bottom").volume_mm3!).toBeCloseTo(bVol, 5);

      const tinyGap = new PilotCadOps(kernel, solver);
      box(tinyGap, { plane: "XY", p0: [0, 0], p1: [40, 40], distance: 10, name: "Top" });
      box(tinyGap, { plane: { origin: [0, 0, -10.00015], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, p0: [0, 0], p1: [40, 40], distance: 10, name: "Next" });
      const nextVol = measureBody(tinyGap, "Next").volume_mm3!;
      must(tinyGap.solid.hole({ position: [20, 20, 10], diameter: 6, depth: 10, tip_angle: 118 }, meta(tinyGap, "tiny gap drilled")));
      expect(measureBody(tinyGap, "Next").volume_mm3!).toBeCloseTo(nextVol, 5);

      const diag = new PilotCadOps(kernel, solver);
      plate(diag, 40, 40, 10, "Plate");
      box(diag, { plane: "XY", p0: [45, 45], p1: [65, 65], distance: 50, name: "DiagTower" });
      expect(diag.solid.hole({ position: [40 - 0.001, 40 - 0.001, 10], diameter: 6, type: "counterbore", cb_diameter: 12, cb_depth: 12 }, meta(diag, "diag tower")).ok).toBe(true);
      expect(measureBody(diag, "DiagTower").volume_mm3).toBeCloseTo(20 * 20 * 50, 3);
    }

    // 3. Large 1500 mm plate: offset sketch 0.1 mm above plate snaps to exact 5 mm depth; raw `to` 0.1 mm above bottom
    //    stays `{ point }` and leaves a 0.1 mm floor instead of snapping to the bottom face.
    {
      const ops = new PilotCadOps(kernel, solver);
      plate(ops, 1500, 100, 10, "Big");
      const osk = must(ops.sketch.create({ plane: { origin: [0, 0, 10.1], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "0.1 above")));
      must(ops.sketch.point({ point: [200, 50] }, meta(ops, "p")));
      must(ops.sketch.finish({}, meta(ops, "fin")));
      const v0 = measureBody(ops, "Big").volume_mm3!;
      must(ops.solid.hole({ sketch: osk.feature, diameter: 6, depth: 5 }, meta(ops, "5mm exact")));
      expect(v0 - measureBody(ops, "Big").volume_mm3!).toBeCloseTo(Math.PI * 9 * 5, 2);

      const v1 = measureBody(ops, "Big").volume_mm3!;
      const hTo = must(ops.solid.hole({ position: [750, 50, 10], diameter: 6, to: [750, 50, 0.1] }, meta(ops, "to 0.1 above bottom")));
      const entry = ops.entries().find((e) => e.entry.kind === "op" && e.entry.stepId === hTo.feature)!.entry;
      expect(entry.kind === "op" && entry.params["to"]).toEqual({ point: [750, 50, 0.1] });
      expect(v1 - measureBody(ops, "Big").volume_mm3!).toBeCloseTo(Math.PI * 9 * 9.9, 2);
    }

    // 4. Oblique M6 tapped through-hole clamps ThreadInfo.end to actual bore span (~11.55–13 mm, not 48.66 mm bbox);
    //    partial 3 mm tapped zone overwritten by a 5 mm deep 10 mm bore prunes the stale thread even while the deeper M6 bore remains.
    {
      const ops = new PilotCadOps(kernel, solver);
      plate(ops, 100, 40, 10, "Plate");
      const ang = Math.PI / 6;
      const obl = must(ops.solid.hole({ position: [50, 20, 10], direction: [Math.sin(ang), 0, -Math.cos(ang)], thread: "M6" }, meta(ops, "oblique M6")));
      expect(obl.threads).toHaveLength(1);
      expect(obl.threads![0]!.end).toBeLessThan(14);
      expect(obl.threads![0]!.end).toBeGreaterThan(11);

      const part = new PilotCadOps(kernel, solver);
      plate(part, 40, 40, 10, "Plate");
      must(part.solid.hole({ position: [20, 20, 10], thread: "M6", thread_depth: 3 }, meta(part, "partial M6")));
      expect(part.getState().threads).toHaveLength(1);
      must(part.solid.hole({ position: [20, 20, 10], from_position: true, direction: [0, 0, -1], diameter: 10, depth: 5 }, meta(part, "clear top 5mm")));
      expect(part.getState().threads ?? []).toHaveLength(0);
    }

    // 5. Amending a point hole's raw `to` coordinate resolves against pre-step geometry associatively to `{face}`.
    {
      const ops = new PilotCadOps(kernel, solver);
      const { extrude: plateStep } = plate(ops, 40, 40, 10, "Plate");
      const h = must(ops.solid.hole({ position: [20, 20, 10], diameter: 6, depth: 5 }, meta(ops, "blind")));
      must(ops.amend(h.feature, { depth: null, to: [20, 20, 0] }, meta(ops, "amend to bottom")));
      const amended = ops.entries().find((e) => e.entry.kind === "amend" && e.entry.stepId === h.feature)!.entry;
      expect(amended.kind === "amend" && amended.params["to"]).toEqual({ face: { step: plateStep.feature, role: "bottom" } });
    }
  });
});
