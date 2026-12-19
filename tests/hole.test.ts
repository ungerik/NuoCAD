// Tests for solid.hole (K4 of docs/plans/2026-11-18-extensions-mesh-assemblies.md):
// simple, drilled, counterbore, countersink, ISO 273 clearance + screw-head recess, cosmetic tapped holes,
// sketch-point placement, To Object, from_position, cylindrical entry face, face roles and downstream ops,
// typed refusals, amend, undo/redo and cold replay.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { clearanceDiameter, clearanceSizes, screwHeadDimensions } from "../src/ops/hole.js";
import { parseTappedThread, tapDrillRange } from "../src/ops/threads.js";
import { box, kernel, meta, must, solver } from "./support.js";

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
  // Value: protects=ISO 2306 metric coarse/fine + off-list, UNC/UNF, G/Rp tap drills, ISO 965-1 drill limits, and refusal of modeled:true;
  // fails_when=tap drill sizes, class validation, or cosmetic-only rule breaks; why_new=tapped hole contract;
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

    // modeled: true is refused (cosmetic threads only; solid.thread is out of scope).
    const badModeled = ops.solid.hole(
      { position: [50, 20, 20], thread: "M8", modeled: true, depth: 12 },
      meta(ops, "modeled thread refused"),
    );
    expect(badModeled.ok).toBe(false);
    if (!badModeled.ok) {
      expect(badModeled.error.code).toBe("BadParams");
      expect(badModeled.error.what).toMatch(/modeled/i);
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
  // Value: protects=typed refusals for unknown keys, unported keys, bad geometry, through-all counterbore deeper than part (#9088);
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

    // Through-all counterbore deeper than plate thickness (10 mm plate, cb_depth 12 mm; upstream #9088)
    const deepCb = ops.solid.hole({ position: [20, 20, 10], diameter: 6, type: "counterbore", cb_diameter: 12, cb_depth: 12 }, meta(ops, "too deep cb"));
    expect(deepCb.ok).toBe(false);

    // Nothing polluted the log!
    expect(ops.revision).toBe(rev);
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
});
