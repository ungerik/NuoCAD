// A fillet's or chamfer's edge cut in more pieces by an edit (upstream naming_history_tests.rs, #37729 at ca999a7d): the
// blend stays on the piece that was picked, and where that can't be told the edge is asked for again; it never goes to
// another piece. Plates, slots and volumes are upstream's; NuoCAD has no roll back, so one sketch holds the slots.
// Called through PilotCadOps as an agent calls it.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { edgeKey, edgeMeant, edgePlace, movedPlaces, type EdgeMate } from "../src/ops/edgePlaces.js";
import { rotationMat } from "../src/geom/placement.js";
import type { Entry } from "../src/log/document.js";
import type { Vec3 } from "../src/kernel/types.js";
import { kernel, meta, must, reopened, solver } from "./support.js";

type Ops = PilotCadOps;
const run = (ops: Ops, id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
const step = (ops: Ops, id: string) => ops.getState().steps.find((s) => s.stepId === id)!;
const total = (ops: Ops) => ops.getState().bodies.reduce((v, b) => v + (b.measures.volume_mm3 ?? NaN), 0);
/** What each blend of size 2 takes off per mm of edge. */
const BLENDS = [["solid.chamfer", { distance: 2 }, 2], ["solid.fillet", { radius: 2 }, 4 * (1 - Math.PI / 4)]] as const;
const SHARP = 12_000 - 360;

/** A plate 40 x 30 x 10 with a slot 3 mm deep and 4 wide across it, `at` mm from its end (the parameter `at`). */
function plate(ops: Ops = new PilotCadOps(kernel, solver), at = 18) {
  run(ops, "solid.box", { length: 40, width: 30, height: 10, corner: [0, 0, 0], name: "Plate" });
  run(ops, "parameters.add", { name: "at", expression: `${at} mm` });
  const sketch = run(ops, "sketch.create", { plane: { origin: [0, 0, 7], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }).feature;
  const slot = run(ops, "sketch.rectangle.two_point", { p0: [at, -5], p1: [at + 4, 35] }).created!.curves, [line] = slot;
  run(ops, "sketch.dimension", { entities: ["origin", `${line}.start`], type: "distance_x", value: "at" });
  run(ops, "sketch.dimension", { entities: ["origin", `${line}.end`], type: "distance_x", value: "at + 4 mm" });
  run(ops, "sketch.finish", {});
  return { ops, sketch, slot, cut: run(ops, "solid.extrude", { sketch, distance: 5, operation: "cut" }).feature! };
}
/** More slots, 2 mm wide, in the same sketch. */
function slots(ops: Ops, ...xs: number[]) {
  run(ops, "sketch.edit", { sketch: ops.getState().steps.find((x) => x.command === "sketch.create")!.stepId });
  for (const x of xs) run(ops, "sketch.rectangle.two_point", { p0: [x, -5], p1: [x + 2, 35] });
  run(ops, "sketch.finish", {});
}
/** The edge of `on` that has its middle at `mid`. */
function edgeAt(ops: Ops, on: string, mid: Vec3) {
  const e = step(ops, on).topology!.edges.find((x) => Math.hypot(...x.midpoint.map((c, i) => c - mid[i]!)) < 1e-3);
  if (!e) throw new Error(`no edge at ${mid.join()}: ${step(ops, on).topology!.edges.map((x) => `${x.role} ${x.midpoint.join()}`).join("\n")}`);
  return e;
}
const pick = (ops: Ops, on: string, mid: Vec3) => ({ step: on, role: edgeAt(ops, on, mid).role });
/** The blend is there and the design has the volume, now and when it is opened again. */
function expectVolume(ops: Ops, blend: string, volume: number) {
  for (const o of [ops, reopened(ops)]) {
    expect(step(o, blend).status, step(o, blend).error).toBe("ok");
    expect(Math.abs(total(o) - volume), `${total(o)}`).toBeLessThan(1e-3);
  }
}
const decidedOf = (ops: Ops, id: string) => ops.entries().map((x) => x.entry).filter((x): x is Extract<Entry, { kind: "op" | "amend" }> => (x.kind === "op" || x.kind === "amend") && x.stepId === id).at(-1)!.decided;
/** The design as it was saved before blends recorded where their edges lie. */
const unmarked = (ops: Ops) =>
  PilotCadOps.fromEntries(kernel, solver, ops.entries().map(({ entry: x }) => {
    if (x.kind !== "op" || !x.decided) return x;
    const { edge_places: _places, ...decided } = x.decided;
    void _places;
    return { ...x, decided };
  }) as Entry[]);

describe.each(BLENDS)("%s of an edge an edit cuts in pieces", (command, size, perMm) => {
  const blend = (ops: Ops, cut: string, mid: Vec3 = [31, 30, 10]) => run(ops, command, { edges: [pick(ops, cut, mid)], ...size }).feature!;

  it("stays right of its slot when a second one comes on the left", () => {
    const { ops, cut } = plate(), b = blend(ops, cut);
    expectVolume(ops, b, SHARP - 18 * perMm);
    slots(ops, 6);
    expectVolume(ops, b, SHARP - 180 - 18 * perMm);
    // Its name went to the piece in the middle: the step says which it means, and so does the edit dialog's list.
    const now = pick(ops, cut, [31, 30, 10]);
    expect(step(ops, b).edges).toEqual([now]);
    expect(ops.foldedSteps().find((s) => s.stepId === b)!.picks).toEqual([now]);
    // An edit of its size keeps the edge.
    const key = Object.keys(size)[0]!;
    must(ops.amend(b, { [key]: 1 }, meta(ops, "smaller")));
    expectVolume(ops, b, SHARP - 180 - (18 * perMm) / 4);
  });

  it("stays on the piece at the picked point when its side is split, and asks when the slot moves past it", () => {
    const { ops, cut } = plate(), b = blend(ops, cut);
    slots(ops, 36);
    expectVolume(ops, b, SHARP - 180 - 14 * perMm);
    run(ops, "parameters.change", { name: "at", expression: "30 mm" });
    for (const o of [ops, reopened(ops)]) {
      expect(step(o, b)).toMatchObject({ status: "conflict", error: expect.stringContaining("may be another edge than the one picked") });
      expect(total(o)).toBeCloseTo(SHARP - 180, 6);
    }
    // Answered with a piece, it is that piece's, also when another slot numbers the pieces anew.
    const { conflictKey } = step(ops, b).conflict!;
    must(ops.resolve(conflictKey, { rebind: pick(ops, cut, [15, 30, 10]) }, meta(ops, "the long one")));
    expectVolume(ops, b, SHARP - 180 - 30 * perMm);
    run(ops, "parameters.change", { name: "at", expression: "20 mm" });
    expectVolume(ops, b, SHARP - 180 - 20 * perMm);
  });

  it("stays on a middle piece that later slots leave on its side", () => {
    const { ops, cut } = plate(), b = blend(ops, cut);
    slots(ops, 25, 35);
    expectVolume(ops, b, SHARP - 360 - 8 * perMm);
  });

  it("follows an edge that was whole to the piece at its middle", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { cut } = plate(ops, 1);
    const b = blend(ops, cut, [22.5, 30, 10]);
    slots(ops, 10);
    expectVolume(ops, b, SHARP - 180 - 28 * perMm);
  });

  it("asks when the piece that was picked is cut away whole", () => {
    const { ops, cut } = plate(), b = blend(ops, cut);
    run(ops, "sketch.edit", { sketch: ops.getState().steps.find((x) => x.command === "sketch.create")!.stepId });
    run(ops, "sketch.rectangle.two_point", { p0: [21, -5], p1: [42, 35] });
    run(ops, "sketch.finish", {});
    for (const o of [ops, reopened(ops)]) {
      expect(step(o, b)).toMatchObject({ status: "conflict", error: expect.stringContaining("may be another edge than the one picked") });
      expect(total(o)).toBeCloseTo(12_000 - 22 * 90, 6);
    }
  });

  it("asks when its slot moves over it to the end, and the other piece grows to its middle", () => {
    const { ops, cut } = plate(), b = blend(ops, cut);
    run(ops, "parameters.change", { name: "at", expression: "36 mm" });
    expect(step(ops, b).status).toBe("conflict");
  });

  it("leaves a design saved without the record as it was", () => {
    const { ops, cut } = plate(), b = blend(ops, cut), old = unmarked(ops);
    expect(decidedOf(old, b)?.["edge_places"]).toBeUndefined();
    slots(old, 6);
    expectVolume(old, b, SHARP - 180 - 10 * perMm);
    expect(step(old, b).edges).toBeUndefined();
  });
});

/** An amend of a blend whose first pick's name has gone to another piece. */
describe("an amend that names a blend's edges", () => {
  /** A fillet right of its slot, then a second slot on the left: `was` is the name picked, which the middle piece has now. */
  const moved = () => {
    const { ops, cut } = plate(), was = pick(ops, cut, [31, 30, 10]), b = run(ops, "solid.fillet", { edges: [was], radius: 2 }).feature!;
    slots(ops, 6);
    expect(pick(ops, cut, [13, 30, 10])).toEqual(was);
    return { ops, cut, was, now: pick(ops, cut, [31, 30, 10]), b };
  };
  const off = (mm: number) => SHARP - 180 - mm * BLENDS[1][2];

  it("keeps the recorded edge for its old name and says so, and takes the other with current_names", () => {
    const { ops, was, b } = moved();
    const kept = must(ops.amend(b, { edges: [was], radius: 2 }, meta(ops, "the same edge")));
    expect(kept.warnings).toEqual([expect.stringMatching(/^\/params\/edges: .* is the edge step .* recorded, now called .*; another edge has the name .* now/)]);
    expectVolume(ops, b, off(18));
    const taken = must(ops.amend(b, { edges: [was] }, meta(ops, "the middle one"), { current_names: true }));
    expect(taken.warnings).toEqual([]);
    expectVolume(ops, b, off(10));
    // It is the middle piece's from now on.
    run(ops, "parameters.change", { name: "at", expression: "20 mm" });
    expectVolume(ops, b, off(12));
  });

  it("keeps its edge under the name it has now, as the dialog sends it, and takes the middle one beside it", () => {
    const { ops, now, b } = moved();
    must(ops.amend(b, { edges: [now], radius: 1 }, meta(ops, "smaller"), { current_names: true }));
    expectVolume(ops, b, SHARP - 180 - (18 * BLENDS[1][2]) / 4);
    for (const options of [{}, { current_names: true }]) {
      const m = moved();
      must(m.ops.amend(m.b, { edges: [m.now, m.was] }, meta(m.ops, "both"), options));
      expectVolume(m.ops, m.b, off(28));
    }
  });

  it("takes two picks an edit has merged into one edge as that edge, sent back as shown beside another", () => {
    for (const options of [{}, { current_names: true }]) {
      const { ops, sketch, slot, cut } = plate();
      const b = run(ops, "solid.fillet", { edges: [pick(ops, cut, [9, 30, 10]), pick(ops, cut, [31, 30, 10])], radius: 2 }).feature!;
      // The slot ends before the picked side now, which is whole again.
      run(ops, "sketch.edit", { sketch });
      run(ops, "sketch.delete", { entities: slot });
      run(ops, "sketch.rectangle.two_point", { p0: [18, -5], p1: [22, 25] });
      run(ops, "sketch.finish", {});
      const whole = pick(ops, cut, [20, 30, 10]), sharp = 12_000 - 4 * 25 * 3;
      expect(ops.foldedSteps().find((s) => s.stepId === b)!.picks).toEqual([whole, whole]);
      expectVolume(ops, b, sharp - 40 * BLENDS[1][2]);
      const more = pick(ops, cut, [9, 0, 10]);
      must(ops.amend(b, { edges: [whole, whole, more] }, meta(ops, "one more"), options));
      expectVolume(ops, b, sharp - 58 * BLENDS[1][2]);
      // An edge the caller lists twice itself is still refused.
      expect(ops.amend(b, { edges: [whole, more, more] }, meta(ops, "twice"), options)).toMatchObject({ ok: false, error: { what: expect.stringContaining("each edge once") } });
    }
  });

  it("answers the question which edge it was, and an older answer holds no more", () => {
    const { ops, cut } = plate(), was = pick(ops, cut, [31, 30, 10]), b = run(ops, "solid.fillet", { edges: [was], radius: 2 }).feature!;
    slots(ops, 36);
    run(ops, "parameters.change", { name: "at", expression: "30 mm" });
    const named = step(ops, cut).topology!.edges.find((e) => e.role === was.role)!.midpoint[0], mm = named < 20 ? 30 : 2;
    const { conflictKey } = step(ops, b).conflict!, others = [15, 35, 39].filter((x) => Math.abs(x - named) > 1e-3);
    must(ops.resolve(conflictKey, { rebind: pick(ops, cut, [others[0]!, 30, 10]) }, meta(ops, "another one")));
    const answered = others[0] === 15 ? 30 : 2;
    expectVolume(ops, b, off(answered));
    // The name alone still means the answer; as names are now, it is the edge that has it.
    must(ops.amend(b, { edges: [was] }, meta(ops, "as answered")));
    expectVolume(ops, b, off(answered));
    must(ops.amend(b, { edges: [was] }, meta(ops, "that name"), { current_names: true }));
    expectVolume(ops, b, off(mm));
  });

  it("answers it by the name alone", () => {
    const { ops, cut } = plate(), was = pick(ops, cut, [31, 30, 10]), b = run(ops, "solid.fillet", { edges: [was], radius: 2 }).feature!;
    slots(ops, 36);
    run(ops, "parameters.change", { name: "at", expression: "30 mm" });
    expect(step(ops, b).status).toBe("conflict");
    const mm = step(ops, cut).topology!.edges.find((e) => e.role === was.role)!.midpoint[0] < 20 ? 30 : 2;
    must(ops.amend(b, { edges: [was] }, meta(ops, "the one of that name")));
    expectVolume(ops, b, off(mm));
  });

  it("keeps the picks the step does not ask about where they are, by either way to read the names", () => {
    for (const how of [{}, { current_names: true }]) {
      const { ops, sketch, cut } = plate(), back = pick(ops, cut, [31, 30, 10]), front = pick(ops, cut, [31, 0, 10]);
      const b = run(ops, "solid.fillet", { edges: [back, front], radius: 1 }).feature!, per = 1 - Math.PI / 4;
      // A slot on the left gives the front edge another number; the back edge is cut away whole.
      run(ops, "sketch.edit", { sketch });
      run(ops, "sketch.rectangle.two_point", { p0: [6, -5], p1: [8, 35] });
      run(ops, "sketch.rectangle.two_point", { p0: [21, 20], p1: [45, 35] });
      run(ops, "sketch.finish", {});
      expect(step(ops, b).status).toBe("conflict");
      const shown = (o: Ops) => {
        const { picks, params } = o.foldedSteps().find((s) => s.stepId === b)!;
        return (picks ?? params["edges"]) as { step: string; role: string }[];
      };
      expect(shown(ops)).toEqual([back, pick(ops, cut, [31, 0, 10])]);
      // The question is answered with the edge on the left: the front one is given as recorded, or as it is shown.
      const left = pick(ops, cut, [3, 30, 10]), sharp = total(ops);
      const r = must(ops.amend(b, { edges: [left, "current_names" in how ? shown(ops)[1]! : front] }, meta(ops, "the left one"), how));
      expectVolume(ops, b, sharp - per * (6 + 18));
      expect(r.warnings.join("\n")).toMatch("current_names" in how ? /^$/ : /is the edge step \S+ recorded, now called/);
      // The list as it is shown: only the edge it asked about is the one that has the name now, and the answer says so.
      run(ops, "edit.undo", {});
      const as = must(ops.amend(b, { edges: shown(ops), radius: 1 }, meta(ops, "as shown"), { current_names: true }));
      expect(as.warnings).toEqual([expect.stringMatching(/could not tell which edge .* takes the edge that has that name now/)]);
      expect(step(ops, cut).topology!.edges.find((e) => e.role === shown(ops)[1]!.role)!.midpoint).toEqual([31, 0, 10]);
    }
  });

  it("leaves the record of the picks it does not ask about as it was, so a later cut finds the same piece", () => {
    const [byAmend, byAnswer] = [true, false].map((amend) => {
      const { ops, sketch, cut } = plate(), back = pick(ops, cut, [31, 30, 10]), front = pick(ops, cut, [31, 0, 10]);
      const b = run(ops, "solid.fillet", { edges: [back, front], radius: 1 }).feature!;
      const cuts = (...boxes: number[][]) => {
        run(ops, "sketch.edit", { sketch });
        for (const [x0, y0, x1, y1] of boxes) run(ops, "sketch.rectangle.two_point", { p0: [x0, y0], p1: [x1, y1] });
        run(ops, "sketch.finish", {});
      };
      cuts([6, -5, 8, 35], [34, -5, 36, 5], [21, 20, 45, 35]);
      const left = pick(ops, cut, [3, 30, 10]);
      if (amend) must(ops.amend(b, { edges: [left, front] }, meta(ops, "the left one")));
      else must(ops.resolve(step(ops, b).conflict!.conflictKey, { rebind: left }, meta(ops, "the left one")));
      cuts([29, -5, 30, 5]);
      expect(step(ops, b).status, step(ops, b).error).toBe("ok");
      return total(ops);
    });
    expect(byAmend).toBeCloseTo(byAnswer!, 6);
  });

  it("counts a kept pick and the edge asked about once where they are one, in either order", () => {
    for (const turned of [false, true]) {
      const { ops, cut } = plate(), picks = [pick(ops, cut, [31, 30, 10]), pick(ops, cut, [9, 30, 10])];
      if (turned) picks.reverse();
      const b = run(ops, "solid.fillet", { edges: picks, radius: 1 }).feature!;
      run(ops, "parameters.change", { name: "at", expression: "0 mm" });
      expect(step(ops, b).status).toBe("conflict");
      const sharp = total(ops), r = must(ops.amend(b, { edges: [...picks, pick(ops, cut, [22, 0, 10])] }, meta(ops, "the front too")));
      expect(r.warnings.join("\n")).toContain("could not tell which edge");
      expect((ops.foldedSteps().find((s) => s.stepId === b)!.params["edges"] as unknown[]).length).toBe(2);
      expectVolume(ops, b, sharp - (1 - Math.PI / 4) * 72);
    }
  });

  it("counts two picks an edit has merged once by their recorded names too, beside another", () => {
    const { ops, cut, slot, sketch } = plate(), picks = [pick(ops, cut, [9, 30, 10]), pick(ops, cut, [31, 30, 10])], b = run(ops, "solid.fillet", { edges: picks, radius: 1 }).feature!;
    // The slot ends before the back edge, which is whole again.
    run(ops, "sketch.edit", { sketch });
    run(ops, "sketch.delete", { entities: slot });
    run(ops, "sketch.rectangle.two_point", { p0: [18, -5], p1: [22, 25] });
    run(ops, "sketch.finish", {});
    expect(step(ops, b).status, step(ops, b).error).toBe("ok");
    const before = total(ops);
    must(ops.amend(b, { edges: [...picks, pick(ops, cut, [31, 0, 10])] }, meta(ops, "the front too")));
    expectVolume(ops, b, before - (1 - Math.PI / 4) * 18);
  });

  it("says so where the edge asked about is sent as it is shown: an index pick, and one answered before", () => {
    for (const index of [true, false]) {
      const { ops, cut } = plate(), e = edgeAt(ops, cut, [31, 30, 10]);
      const b = run(ops, "solid.fillet", { edges: [index ? { step: cut, index: e.index } : { step: cut, role: e.role }], radius: 1 }).feature!;
      slots(ops, 36);
      run(ops, "parameters.change", { name: "at", expression: "30 mm" });
      if (!index) {
        // Answered with the left piece, which is cut away then: the answer is what the step asks about now.
        must(ops.resolve(step(ops, b).conflict!.conflictKey, { rebind: pick(ops, cut, [15, 30, 10]) }, meta(ops, "the left one")));
        run(ops, "sketch.edit", { sketch: ops.getState().steps.find((x) => x.command === "sketch.create")!.stepId });
        run(ops, "sketch.rectangle.two_point", { p0: [-5, 20], p1: [31, 35] });
        run(ops, "sketch.finish", {});
      }
      expect(step(ops, b).status).toBe("conflict");
      const { picks, params } = ops.foldedSteps().find((s) => s.stepId === b)!;
      const r = must(ops.amend(b, { edges: picks ?? params["edges"], radius: 1 }, meta(ops, "as shown"), { current_names: true }));
      // The answer was cut away and no edge has its name now: the step asks still.
      expect(step(ops, b).status).toBe(index ? "ok" : "conflict");
      expect(r.warnings, `${index}`).toEqual(index ? [expect.stringContaining("could not tell which edge")] : []);
    }
  });

  it.each(["fillet", "chamfer"])("knows its edges by their names now while a %s of size 0 is not built", (kind) => {
    const { ops, cut } = plate(), size = kind === "fillet" ? "radius" : "distance", perMm = kind === "fillet" ? 1 - Math.PI / 4 : 0.5;
    run(ops, "parameters.add", { name: "r", expression: "2 mm" });
    const b = run(ops, `solid.${kind}`, { edges: [pick(ops, cut, [31, 30, 10])], [size]: "r" }).feature!;
    slots(ops, 6);
    run(ops, "parameters.change", { name: "r", expression: "0 mm" });
    expect(step(ops, b).status).toBe("failed");
    const right = pick(ops, cut, [31, 30, 10]), middle = pick(ops, cut, [13, 30, 10]), front = pick(ops, cut, [31, 0, 10]), sharp = total(ops);
    expect(ops.foldedSteps().find((s) => s.stepId === b)!.picks).toEqual([right]);
    for (const [edges, mm] of [[[middle, front], 28], [[right, middle], 28], [[middle], 10], [[right], 18]] as const) {
      const r = must(ops.amend(b, { edges, [size]: 1 }, meta(ops, "as they are now"), { current_names: true }));
      expect(r.warnings).toEqual([]);
      expectVolume(ops, b, sharp - perMm * mm);
      run(ops, "edit.undo", {});
    }
  });

  it("asks for an edge that went while the blend was not built, however the list is sent back", () => {
    const { ops, sketch, cut } = plate(), was = pick(ops, cut, [31, 30, 10]);
    run(ops, "parameters.add", { name: "r", expression: "2 mm" });
    const b = run(ops, "solid.fillet", { edges: [was], radius: "r" }).feature!;
    run(ops, "parameters.change", { name: "r", expression: "0 mm" });
    // The picked piece is cut away whole, and another has its name.
    run(ops, "sketch.edit", { sketch });
    run(ops, "sketch.rectangle.two_point", { p0: [6, -5], p1: [8, 35] });
    run(ops, "sketch.rectangle.two_point", { p0: [21, 20], p1: [45, 35] });
    run(ops, "sketch.finish", {});
    expect(edgeAt(ops, cut, [13, 30, 10]).role).toBe(was.role);
    const { picks, params } = ops.foldedSteps().find((s) => s.stepId === b)!, shown = (picks ?? params["edges"]) as unknown[];
    for (const how of [{}, { current_names: true }]) for (const more of [[], [pick(ops, cut, [31, 0, 10])]]) {
      must(ops.amend(b, { edges: [...shown, ...more], radius: 1 }, meta(ops, "a size it can have"), how));
      expect(step(ops, b).status).toBe("conflict");
      run(ops, "edit.undo", {});
    }
  });

  it("takes an index pick that is lost, sent by the name it is shown with, as the one recorded", () => {
    const { ops, sketch, cut } = plate();
    run(ops, "parameters.add", { name: "r", expression: "2 mm" });
    const b = run(ops, "solid.fillet", { edges: [{ step: cut, index: edgeAt(ops, cut, [31, 30, 10]).index }], radius: "r" }).feature!;
    run(ops, "parameters.change", { name: "r", expression: "0 mm" });
    run(ops, "sketch.edit", { sketch });
    run(ops, "sketch.rectangle.two_point", { p0: [6, -5], p1: [8, 35] });
    run(ops, "sketch.rectangle.two_point", { p0: [21, 20], p1: [45, 35] });
    run(ops, "sketch.finish", {});
    for (const how of [{}, { current_names: true }]) {
      must(ops.amend(b, { edges: ops.foldedSteps().find((s) => s.stepId === b)!.picks, radius: 1 }, meta(ops, "as shown"), how));
      expect(step(ops, b).status).toBe("conflict");
      run(ops, "edit.undo", {});
    }
  });

  // An agent that changes the size sends the edges as it read them.
  it("keeps where its edges were picked when they are sent back as they are shown, a pick by index and merged picks too", () => {
    for (const byIndex of [false, true]) {
      const at = (ops: Ops, cut: string, x: number, y: number) => (byIndex ? { step: cut, index: edgeAt(ops, cut, [x, y, 10]).index } : pick(ops, cut, [x, y, 10]));
      const shown = (ops: Ops, b: string) => ops.foldedSteps().find((s) => s.stepId === b)!.picks;
      // The piece right of the slot, while the slot is at the plate's end and that edge is one.
      const one = plate(undefined, 28), a = run(one.ops, "solid.fillet", { edges: [at(one.ops, one.cut, 36, 0)], radius: 1 }).feature!;
      run(one.ops, "parameters.change", { name: "at", expression: "0 mm" });
      must(one.ops.amend(a, { edges: shown(one.ops, a), radius: 2 }, meta(one.ops, "a size")));
      run(one.ops, "parameters.change", { name: "at", expression: "28 mm" });
      expectVolume(one.ops, a, SHARP - 8 * BLENDS[1][2]);
      // Both pieces, while the slot ends before that side.
      const { ops, sketch, slot, cut } = plate(), b = run(ops, "solid.fillet", { edges: [at(ops, cut, 9, 30), at(ops, cut, 31, 30)], radius: 1 }).feature!;
      const reslot = (entities: readonly string[], p0: number[], p1: number[]) => {
        run(ops, "sketch.edit", { sketch });
        run(ops, "sketch.delete", { entities });
        const { curves } = run(ops, "sketch.rectangle.two_point", { p0, p1 }).created!;
        run(ops, "sketch.finish", {});
        return curves;
      };
      const short = reslot(slot, [18, -5], [22, 25]);
      expect(shown(ops, b)).toEqual([pick(ops, cut, [20, 30, 10]), pick(ops, cut, [20, 30, 10])]);
      must(ops.amend(b, { edges: shown(ops, b), radius: 2 }, meta(ops, "a size")));
      reslot(short, [14, -5], [18, 35]);
      expectVolume(ops, b, SHARP - 36 * BLENDS[1][2]);
    }
  });

  it("records where the edge of an older blend lies once it is picked by its name instead of its index", () => {
    const { ops, cut } = plate(), { index, role } = edgeAt(ops, cut, [31, 30, 10]);
    const b = run(ops, "solid.fillet", { edges: [{ step: cut, index }], radius: 1 }).feature!, old = unmarked(ops);
    must(old.amend(b, { edges: [{ step: cut, role }] }, meta(old, "by its name")));
    slots(old, 6);
    expectVolume(old, b, SHARP - 180 - (1 - Math.PI / 4) * 18);
  });

  it("keeps index picks that are shown as one edge while the blend is not built, sent back as they are shown", () => {
    const { ops, cut } = plate(), at = (mid: Vec3) => ({ step: cut, index: edgeAt(ops, cut, mid).index });
    run(ops, "parameters.add", { name: "r", expression: "1 mm" });
    const refs = [at([9, 0, 10]), at([31, 0, 10])], b = run(ops, "solid.fillet", { edges: refs, radius: "r" }).feature!;
    run(ops, "parameters.change", { name: "r", expression: "0 mm" });
    run(ops, "parameters.change", { name: "at", expression: "0 mm" });
    const shown = ops.foldedSteps().find((s) => s.stepId === b)!.picks as { step: string; role: string }[], front = edgeAt(ops, cut, [22, 0, 10]).role;
    expect(shown.map((r) => r.role)).toEqual([front, front]);
    // With another edge the lost one can't be kept apart: the result names the edge that is taken.
    for (const edges of [refs, shown]) {
      const r = must(ops.amend(b, { edges: [...edges, pick(ops, cut, [22, 30, 10])], radius: 1 }, meta(ops, "and the back")));
      expect(r.warnings).toEqual([expect.stringContaining("could not tell which edge")]);
      if (edges === refs) expect(r.warnings[0]).toContain(`takes the edge that has the name ${front} now`);
      run(ops, "edit.undo", {});
    }
    must(ops.amend(b, { edges: shown, radius: 1 }, meta(ops, "a size")));
    run(ops, "parameters.change", { name: "at", expression: "18 mm" });
    expectVolume(ops, b, SHARP - (1 - Math.PI / 4) * 36);
  });

  it("says so where a lost pick can't be told from another by its name, while the blend is not built", () => {
    const { ops, cut } = plate(), picks = [pick(ops, cut, [9, 30, 10]), pick(ops, cut, [31, 30, 10])];
    run(ops, "parameters.add", { name: "r", expression: "1 mm" });
    const b = run(ops, "solid.fillet", { edges: picks, radius: "r" }).feature!;
    run(ops, "parameters.change", { name: "r", expression: "0 mm" });
    run(ops, "parameters.change", { name: "at", expression: "0 mm" });
    const shown = ops.foldedSteps().find((s) => s.stepId === b)!.picks!, front = pick(ops, cut, [22, 0, 10]);
    for (const [edges, how] of [[[...picks, front], {}], [[...shown, front], { current_names: true }]] as const) {
      const r = must(ops.amend(b, { edges, radius: 1 }, meta(ops, "and the front"), how));
      expect(r.warnings).toEqual([expect.stringContaining("could not tell which edge")]);
      run(ops, "edit.undo", {});
    }
    // The size alone leaves the question open.
    must(ops.amend(b, { edges: shown, radius: 1 }, meta(ops, "a size"), { current_names: true }));
    expect(step(ops, b).status).toBe("conflict");
  });

  it("knows its edges by their names now whatever keeps it from being built, its body being gone too", () => {
    const { ops, cut } = plate();
    run(ops, "solid.box", { length: 5, width: 5, height: 5, corner: [100, 0, 0], name: "Tool" });
    const gone = run(ops, "solid.remove", { bodies: ["Tool"] }).feature!, b = run(ops, "solid.fillet", { edges: [pick(ops, cut, [31, 30, 10])], radius: 1 }).feature!;
    slots(ops, 6);
    must(ops.amend(gone, { bodies: ["Plate"] }, meta(ops, "the plate instead")));
    expect(step(ops, b).status).toBe("failed");
    expect(ops.foldedSteps().find((s) => s.stepId === b)!.picks).toEqual([pick(ops, cut, [31, 30, 10])]);
    must(ops.amend(b, { edges: [pick(ops, cut, [13, 30, 10])] }, meta(ops, "the middle"), { current_names: true }));
    must(ops.amend(gone, { bodies: ["Tool"] }, meta(ops, "the tool again")));
    expectVolume(ops, b, 12_000 - 360 - 180 - (1 - Math.PI / 4) * 10);
  });

  it("holds an older answer against none of the picks it reads by their names now", () => {
    const { ops, cut } = plate();
    run(ops, "parameters.add", { name: "r", expression: "1 mm" });
    const b = run(ops, "solid.fillet", { edges: [pick(ops, cut, [9, 30, 10]), pick(ops, cut, [31, 30, 10])], radius: "r" }).feature!;
    run(ops, "parameters.change", { name: "at", expression: "0 mm" });
    must(ops.resolve(step(ops, b).conflict!.conflictKey, { rebind: pick(ops, cut, [22, 0, 10]) }, meta(ops, "the front edge")));
    run(ops, "parameters.change", { name: "r", expression: "0 mm" });
    const shown = ops.foldedSteps().find((s) => s.stepId === b)!.picks!, sharp = total(ops);
    must(ops.amend(b, { edges: [...shown, pick(ops, cut, [20, 0, 0])], radius: 1 }, meta(ops, "and the bottom"), { current_names: true }));
    expectVolume(ops, b, sharp - (1 - Math.PI / 4) * (36 + 36 + 40));
  });

  it("refuses one pick sent twice, and says of a kept one what it is though the edge asked about is shown by its name", () => {
    const { ops, cut } = plate(), first = edgeAt(ops, cut, [31, 30, 10]), b = run(ops, "solid.fillet", { edges: [{ step: cut, index: first.index }], radius: 2 }).feature!;
    const twice = ops.amend(b, { edges: [{ step: cut, index: first.index }, { step: cut, index: first.index }], radius: 1 }, meta(ops, "twice"));
    expect(twice).toMatchObject({ ok: false, error: { code: "BadParams" } });
    must(ops.retract(b, meta(ops, "again")));
    const kept = pick(ops, cut, [31, 30, 10]), c = run(ops, "solid.fillet", { edges: [kept], radius: 1 }).feature!;
    slots(ops, 6);
    must(ops.amend(c, { edges: [kept, { step: cut, index: edgeAt(ops, cut, [13, 30, 10]).index }] }, meta(ops, "the middle too")));
    slots(ops, 12);
    expect(step(ops, c).status).toBe("conflict");
    const sharp = total(ops), r = must(ops.amend(c, { edges: [kept] }, meta(ops, "that one alone")));
    expect(r.warnings).toEqual([expect.stringContaining("recorded, now called")]);
    expectVolume(ops, c, sharp - (1 - Math.PI / 4) * 18);
  });

  it("reads the recorded list sent back as recorded, though one of its names is another pick's now", () => {
    const { ops, cut } = plate(new PilotCadOps(kernel, solver), 18);
    slots(ops, 10);
    const picks = [pick(ops, cut, [15, 30, 10]), pick(ops, cut, [31, 30, 10])], b = run(ops, "solid.fillet", { edges: picks, radius: 1 }).feature!;
    slots(ops, 4);
    const before = total(ops);
    expect(ops.foldedSteps().find((s) => s.stepId === b)!.picks).toContainEqual(picks[1]);
    const r = must(ops.amend(b, { edges: picks, radius: 1 }, meta(ops, "the same")));
    expectVolume(ops, b, before);
    expect(r.warnings.length).toBeGreaterThan(0);
  });

  it("keeps an answer given after an amend by current names when a parameter is renamed", () => {
    const { ops, cut } = plate(), was = pick(ops, cut, [31, 30, 10]);
    run(ops, "parameters.add", { name: "r", expression: "2 mm" });
    const b = run(ops, "solid.fillet", { edges: [was], radius: "r" }).feature!;
    slots(ops, 6);
    must(ops.amend(b, { edges: [pick(ops, cut, [13, 30, 10])] }, meta(ops, "the middle"), { current_names: true }));
    run(ops, "sketch.edit", { sketch: ops.getState().steps.find((x) => x.command === "sketch.create")!.stepId });
    run(ops, "sketch.rectangle.two_point", { p0: [7, -5], p1: [19, 35] });
    run(ops, "sketch.finish", {});
    must(ops.resolve(step(ops, b).conflict!.conflictKey, { rebind: pick(ops, cut, [31, 30, 10]) }, meta(ops, "the right one")));
    const answered = total(ops);
    run(ops, "parameters.rename", { name: "r", new_name: "round_size" });
    expectVolume(ops, b, answered);
  });

  it("reads the names as recorded again after an amend that broke off", () => {
    const { ops, cut } = plate(), was = pick(ops, cut, [31, 30, 10]), b = run(ops, "solid.fillet", { edges: [was], radius: 2 }).feature!;
    slots(ops, 6);
    const replayer = (ops as unknown as { replayer: { edgePlaceOf: unknown } }).replayer, real = replayer.edgePlaceOf;
    replayer.edgePlaceOf = () => { throw new Error("the kernel stopped"); };
    expect(() => ops.amend(b, { edges: [was] }, meta(ops, "now"), { current_names: true })).toThrow("the kernel stopped");
    replayer.edgePlaceOf = real;
    must(ops.amend(b, { edges: [was] }, meta(ops, "as recorded")));
    expectVolume(ops, b, SHARP - 180 - BLENDS[1][2] * 18);
  });

  it("records how an edge of an older design lies when the list is sent anew", () => {
    const { ops, cut } = plate(), first = pick(ops, cut, [31, 30, 10]), b = run(ops, "solid.fillet", { edges: [first], radius: 2 }).feature!;
    const old = unmarked(ops);
    must(old.amend(b, { edges: [first, pick(old, cut, [31, 0, 10])] }, meta(old, "the other side too")));
    slots(old, 6);
    expectVolume(old, b, off(36));
  });
});

describe("the record of a picked edge", () => {
  it("is kept by an edit that adds an edge, which is recorded as it lies then", () => {
    const { ops, cut } = plate(), first = pick(ops, cut, [31, 30, 10]);
    const b = run(ops, "solid.fillet", { edges: [first], radius: 2 }).feature!, was = decidedOf(ops, b)!["edge_places"] as unknown[];
    must(ops.amend(b, { edges: [first, pick(ops, cut, [31, 0, 10])] }, meta(ops, "the other side too")));
    const places = decidedOf(ops, b)!["edge_places"] as unknown[];
    expect(places).toHaveLength(2);
    expect(places[0]).toEqual(was[0]);
    slots(ops, 6);
    expectVolume(ops, b, SHARP - 180 - 2 * 18 * BLENDS[1][2]);
  });

  it("goes with an index pick, and with the fillet into a pasted copy", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = run(ops, "component.create", { name: "Part" }).component as string;
    const { cut } = plate(ops);
    const b = run(ops, "solid.fillet", { edges: [{ step: cut, index: edgeAt(ops, cut, [31, 30, 10]).index }], radius: 2 }).feature!;
    slots(ops, 6);
    const one = SHARP - 180 - 18 * BLENDS[1][2];
    expectVolume(ops, b, one);
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.paste_new", { component: part });
    const copy = ops.getState().steps.filter((s) => s.command === "solid.fillet").at(-1)!;
    expect(copy.stepId).not.toBe(b);
    expectVolume(ops, copy.stepId, 2 * one);
  });

  it("tells two edges that end at the same faces by how they lie", () => {
    const ops = new PilotCadOps(kernel, solver);
    run(ops, "parameters.add", { name: "r", expression: "10 mm" });
    run(ops, "solid.cylinder", { base: [0, 0, 0], diameter: "2 * r", height: 20, name: "Rod" });
    const sketch = run(ops, "sketch.create", { plane: { origin: [0, 0, 15], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }).feature;
    run(ops, "sketch.rectangle.two_point", { p0: [2, -40], p1: [4, 40] });
    run(ops, "sketch.finish", {});
    const cut = run(ops, "solid.extrude", { sketch, distance: 5, operation: "cut" }).feature!;
    const far = pick(ops, cut, [2, Math.sqrt(96), 17.5]), near = pick(ops, cut, [2, -Math.sqrt(96), 17.5]);
    expect(edgeKey(far.role)).toBe(edgeKey(near.role));
    const b = run(ops, "solid.chamfer", { edges: [far], distance: 0.5 }).feature!;
    expect((decidedOf(ops, b)!["edge_places"] as { way?: number[] }[])[0]!.way).toEqual([0, -1, 0]);
    run(ops, "parameters.change", { name: "r", expression: "12 mm" });
    expect(step(ops, b).status, step(ops, b).error).toBe("ok");
    const left = step(ops, b).topology!.edges.map((e) => e.midpoint).filter((m) => Math.abs(m[0] - 2) < 1e-6 && Math.abs(m[2] - 17.5) < 1e-6 && Math.abs(Math.abs(m[1]) - Math.sqrt(140)) < 1e-6);
    expect(left.map((m) => Math.sign(m[1]))).toEqual([-1]);
  });
});

describe("edgeMeant", () => {
  const X = [1, 0, 0], Y = [0, 1, 0];
  const row = (xs: number[], axes: number[][] = [X, Y]): EdgeMate[] => xs.map((x) => ({ mid: [x, 0, 0] as Vec3, ends: new Set(["wall"]), axes: () => axes }));
  const never = () => false;

  it("finds an edge of a row by its place in it, while the count and the faces stay", () => {
    const place = edgePlace("a|b#2", row([0, 10, 20]), 1);
    expect(edgeMeant(place, row([5, 15, 25]), never)).toBe(1);
    expect(edgeMeant(place, row([5, 15]), never)).toBeNull();
    expect(edgeMeant(place, row([5, 15, 25], [X, [0, -1, 0]]), never)).toBeNull();
  });

  it("asks where the point and the place in the row name two edges", () => {
    const place = edgePlace("a|b#2", row([0, 10, 20]), 1);
    expect(edgeMeant(place, row([10, 20, 30]), (k) => k === 0)).toBeNull();
    expect(edgeMeant(place, row([0, 10, 20]), (k) => k === 1)).toBe(1);
    expect(edgeMeant(place, row([10, 20]), (k) => k === 0)).toBe(0);
  });

  it("goes with a body placed elsewhere", () => {
    const place = edgePlace("a|b#2", row([0, 10, 20]), 0);
    const [moved, none] = movedPlaces([place, null], rotationMat([0, 0, 1], Math.PI / 2)!) as [typeof place, null];
    expect(none).toBeNull();
    expect(moved.way).toEqual([0, 1, 0]);
    expect(moved.axes).toEqual([[0, 1, 0], [-1, 0, 0]]);
  });
});
