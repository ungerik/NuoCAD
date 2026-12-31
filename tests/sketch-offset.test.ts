// sketch.offset, ported from solidcraft's crates/engine/src/cmd/sketch_modify.rs (offset, offset_group, offset_side,
// chain, chain_side) and crates/sketch/src/offset.rs (refresh_offsets), called through PilotCadOps as an agent would.
// Expected values are upstream's, from crates/engine/src/cmd/sketch_modify_tests.rs at 578451de (test names cited).

import { describe, expect, it, vi } from "vitest";
import * as offsetModule from "../src/sketch/offset.js";
import { PilotCadOps, type OpResult, type SketchView } from "../src/ops/cadops.js";
import type { Vec2 } from "../src/kernel/types.js";
import { DocumentLog } from "../src/log/document.js";
import { Replayer } from "../src/ops/replay.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

// offsetValueEdit as it is, watched: an amend that reaches it is a value edit (cadops amendDecision), one that does not
// runs the step again.
vi.mock("../src/sketch/offset.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/sketch/offset.js")>();
  return { ...actual, offsetValueEdit: vi.fn(actual.offsetValueEdit) };
});

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

const view = (ops: PilotCadOps): SketchView => ops.sketches().at(-1)!;
const at = (v: SketchView, id: string): Vec2 => v.points.find((p) => p.id === id)!.pos;
const curveOf = (v: SketchView, id: string) => v.curves.find((c) => c.id === id)!;
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** The box round a set of curves' end points (a circle's whole extent). */
function bounds(v: SketchView, ids: readonly string[]): [Vec2, Vec2] {
  const pts: Vec2[] = ids.flatMap((id): Vec2[] => {
    const c = curveOf(v, id);
    if (c.type === "circle") {
      const ctr = at(v, c.center);
      return [[ctr[0] - c.r, ctr[1] - c.r], [ctr[0] + c.r, ctr[1] + c.r]];
    }
    if (c.type !== "line" && c.type !== "arc") throw new Error(`${id} is no line, arc or circle`);
    return [at(v, c.start), at(v, c.end)];
  });
  return [[Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1]))], [Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))]];
}

function expectBox(v: SketchView, ids: readonly string[], lo: Vec2, hi: Vec2, tol = 1e-6): void {
  const [a, b] = bounds(v, ids);
  expectClose([...a, ...b], [...lo, ...hi], tol);
}

/** Upstream assert_closed_offset: every corner of the copies shared by exactly two of them, all one loop. */
function expectClosedLoop(v: SketchView, ids: readonly string[]): void {
  const ends = ids.map((id) => {
    const c = curveOf(v, id);
    if (c.type !== "line" && c.type !== "arc") throw new Error(`${id} has no ends`);
    return [c.start, c.end] as const;
  });
  const use = new Map<string, number[]>();
  ends.forEach(([a, b], i) => {
    expect(a).not.toBe(b);
    for (const p of [a, b]) use.set(p, [...(use.get(p) ?? []), i]);
  });
  for (const [, edges] of use) expect(edges).toHaveLength(2);
  const seen = new Set<number>([0]), todo = [0];
  while (todo.length) for (const p of ends[todo.pop()!]!) for (const e of use.get(p)!) if (!seen.has(e)) seen.add(e), todo.push(e);
  expect(seen.size).toBe(ids.length);
}

const sides = (r: OpResult) => r.sides!;

describe("sketch.offset", () => {
  it("offsets lines drawn one by one as one closed shape (offset_of_lines_drawn_one_by_one_stays_a_closed_shape)", () => {
    const ops = open();
    for (const pts of [[[0, 0], [20, 0]], [[20, 0], [20, 10]], [[0, 10], [20, 10]], [[0, 0], [0, 10]]] as [number, number][][]) must(ops.sketch.line({ points: pts }, meta(ops, "a side")));
    const r = must(ops.sketch.offset({ curves: ["l1", "l2", "l3", "l4"], distance: 2 }, meta(ops, "2 mm in")));
    const made = r.created!.curves;
    expect(made).toHaveLength(4);
    const v = view(ops);
    // Every side 2 in: the bottom up, the top down, the sides in.
    expectBox(v, made, [2, 2], [18, 8]);
    expectClosedLoop(v, made);
    expect(v.report.status).toBe("ok");
  });

  it("puts the same distance on both sides of a chain (offset_symmetric_puts_the_same_distance_on_both_sides_of_a_chain)", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    const r = must(ops.sketch.offset({ curves: ["l1"], distance: 5, symmetric: true }, meta(ops, "5 mm each way")));
    expect(sides(r)).toHaveLength(2);
    expect(r.created!.curves).toHaveLength(8);
    const v = view(ops);
    const [a, b] = [sides(r)[0]!.curves, sides(r)[1]!.curves];
    // The chain's walk direction decides which side is first, so match on the sizes.
    const inner = bounds(v, a)[0][0] > 0 ? a : b, outer = inner === a ? b : a;
    expectBox(v, inner, [5, 5], [35, 25]);
    expectBox(v, outer, [-5, -5], [45, 35]);
    expect(sides(r)[0]!.distance).toBeCloseTo(-sides(r)[1]!.distance, 9);
    expect(Math.abs(sides(r)[0]!.distance)).toBeCloseTo(5, 9);
    // Each side has four parallels and its offset dimension.
    expect(r.created!.constraints.length + r.created!.dimensions.length).toBe(10);
    expect(v.constraints.filter((c) => c.kind.kind === "parallel")).toHaveLength(8);
    expect(v.constraints.filter((c) => c.kind.kind === "offset_distance")).toHaveLength(2);
  });

  it("takes an independent distance the other way (offset_two_sides_takes_an_independent_distance_the_other_way)", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    const r = must(ops.sketch.offset({ curves: ["l1"], distance: 5, distance2: 3, side: [20, 15] }, meta(ops, "5 in, 3 out")));
    expect(sides(r)).toHaveLength(2);
    expectBox(view(ops), sides(r)[0]!.curves, [5, 5], [35, 25]);
    expectBox(view(ops), sides(r)[1]!.curves, [-3, -3], [43, 33]);
  });

  it("offsets one curve to each side by the distance's sign (offset_two_sides_of_one_curve_follows_the_sign_of_the_distance)", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    const r = must(ops.sketch.offset({ curves: ["l1"], distance: -5, distance2: 3, chain: false }, meta(ops, "the bottom alone")));
    const v = view(ops);
    const [one, two] = [bounds(v, sides(r)[0]!.curves), bounds(v, sides(r)[1]!.curves)];
    expectClose([one[0][1], one[1][1], two[0][1], two[1][1]], [-5, -5, 3, 3]);
    expectClose([one[1][0] - one[0][0], two[1][0] - two[0][0]], [40, 40]);
  });

  it("offsets both sides of a circle concentrically, and refuses a side with no size (offset_both_sides_of_a_circle_are_concentric)", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
    const r = must(ops.sketch.offset({ curves: ["c1"], distance: 3, symmetric: true }, meta(ops, "both ways")));
    const v = view(ops);
    const made = r.created!.curves.map((id) => curveOf(v, id));
    expect(made.map((c) => (c.type === "circle" ? c.r : NaN))).toEqual([7, 13]);
    for (const c of made) expectClose(at(v, (c as { center: string }).center), [0, 0], 1e-9);
    const no = ops.sketch.offset({ curves: ["c1"], distance: 10, symmetric: true }, meta(ops, "too far in"));
    expect(no.ok).toBe(false);
  });

  it("refuses the combinations that would be guesswork (offset_refuses_the_combinations_that_would_be_guesswork)", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    const why = (p: Record<string, unknown>) => {
      const r = ops.sketch.offset({ curves: ["l1"], ...p } as never, meta(ops, "refused"));
      if (r.ok) throw new Error("not refused");
      return `${r.error.what} ${r.error.recovery}`;
    };
    expect(why({ distance: 5, symmetric: true, side: [20, 15] })).toContain("no side left to pick");
    expect(why({ distance: 5, symmetric: true, distance2: 3 })).toContain("`distance2` or `symmetric`");
    expect(why({ distance: 5, distance2: -3 })).toContain("positive");
    expect(why({ distance: 5, distance2: 0 })).toContain("positive");
    expect(why({ distance: 5, direction: "negative" })).toContain("direction");
    expect(why({ distance: 20, symmetric: true })).toContain("larger than the shape allows");
    expect(view(ops).curves).toHaveLength(4);
    const r = must(ops.sketch.offset({ curves: ["l1"], distance: 5, direction: "symmetric" }, meta(ops, "the extrude word")));
    expect(sides(r)).toHaveLength(2);
  });

  // Value: protects=`flip` puts the copy on the other side of the chain (the Offset dialog's Flip box), and `side` picks
  // one line's half-plane with `chain: false`; fails_when=offsetParams drops `flip`, or the one-line side test is
  // inverted; why_new=the dialog test checks only that Flip is sent, no op test sends it; seam=none;
  // no_claim=flip together with side (side wins; not a declared contract).
  it("flips the side with `flip`, and reads one line's side off its half-plane", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    const plain = must(ops.sketch.offset({ curves: ["l1"], distance: 2 }, meta(ops, "2 mm")));
    const flipped = must(ops.sketch.offset({ curves: ["l1"], distance: 2, flip: true }, meta(ops, "2 mm the other way")));
    expect(sides(flipped)[0]!.distance).toBeCloseTo(-sides(plain)[0]!.distance, 12);
    const v = view(ops);
    // The rectangle walks anticlockwise: its left is inside.
    expectBox(v, plain.created!.curves, [2, 2], [38, 28]);
    expectBox(v, flipped.created!.curves, [-2, -2], [42, 32]);
    for (const [side, y] of [[[20, -10], -2], [[20, 10], 2]] as const) {
      const r = must(ops.sketch.offset({ curves: ["l1"], distance: 2, side: [...side], chain: false }, meta(ops, "the bottom alone, toward a point")));
      expectBox(view(ops), r.created!.curves, [0, y], [40, y]);
    }
  });

  // Value: protects=a circle's Two Sides offset: the primary side by the distance's sign or `side`, the second by
  // `distance2` the other way, each side's signed distance (positive toward the centre); fails_when=the grow test or the
  // radii order of the distance2 branch is inverted, or distance2 is applied on the primary side; why_new=only the
  // symmetric circle offset is tested; seam=none; no_claim=none beyond protects.
  it("offsets a circle by `distance` one way and `distance2` the other (offset_two_sides of a circle)", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
    const cases: [Record<string, unknown>, number[], number[]][] = [
      [{ distance: 3, distance2: 2 }, [7, 12], [3, -2]],
      [{ distance: -3, distance2: 2 }, [13, 8], [-3, 2]],
      [{ distance: 3, distance2: 2, side: [20, 0] }, [13, 8], [-3, 2]],
    ];
    for (const [p, radii, distances] of cases) {
      const r = must(ops.sketch.offset({ curves: ["c1"], ...p } as never, meta(ops, "two sides")));
      const v = view(ops);
      expect(sides(r).map((s) => curveOf(v, s.curves[0]!)).map((c) => (c.type === "circle" ? c.r : NaN))).toEqual(radii);
      expect(sides(r).map((s) => s.distance)).toEqual(distances);
    }
    // The second side toward the centre still has to have a size.
    expect(ops.sketch.offset({ curves: ["c1"], distance: -3, distance2: 10 }, meta(ops, "too far in")).ok).toBe(false);
  });

  // Value: protects=a lone arc's copy: concentric, inside or outside by `side` or the sign, its ends on its source's
  // rays, and refused when the distance takes it to nothing; fails_when=the arc's inside/outside test or newPiece's
  // radius sign is inverted, or a collapsing arc is drawn; why_new=arcs are only offset inside chains; seam=none;
  // no_claim=arcs drawn clockwise (the sketch stores arcs anticlockwise).
  it("offsets a lone arc concentrically toward `side`, and refuses one it would shrink to nothing", () => {
    const ops = open();
    must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [10, 0], end: [0, 10] }, meta(ops, "a quarter")));
    const copy = (p: Record<string, unknown>) => {
      const r = must(ops.sketch.offset({ curves: ["a1"], ...p } as never, meta(ops, "an offset")));
      const v = view(ops), c = curveOf(v, r.created!.curves[0]!) as { type: string; center: string; start: string; end: string };
      expect(c.type).toBe("arc");
      expectClose(at(v, c.center), [0, 0], 1e-9);
      return [...at(v, c.start), ...at(v, c.end)];
    };
    expectClose(copy({ distance: 2, side: [1, 1] }), [8, 0, 0, 8], 1e-9);
    expectClose(copy({ distance: 2, side: [20, 20] }), [12, 0, 0, 12], 1e-9);
    // Walked anticlockwise, the arc's left is toward its centre.
    expectClose(copy({ distance: 2 }), [8, 0, 0, 8], 1e-9);
    expectClose(copy({ distance: -2 }), [12, 0, 0, 12], 1e-9);
    const n = view(ops).curves.length;
    const no = ops.sketch.offset({ curves: ["a1"], distance: 10, side: [1, 1] }, meta(ops, "to nothing"));
    expect(no.ok).toBe(false);
    if (!no.ok) expect(no.error.what).toContain("collapses an arc");
    expect(view(ops).curves).toHaveLength(n);
  });

  // Value: protects=with `chain`, a closed outline is walked among curves of its own kind only: a construction diagonal
  // meeting two corners neither breaks the rectangle's chain nor joins it, and the diagonal alone is a chain of its own;
  // fails_when=offsetGroup's construction filter on the pool goes (three curves at a corner end the walk: an open copy of
  // two sides); why_new=no test puts a construction curve on a chain's corner; seam=none; no_claim=a construction outline
  // with a drawn curve on its corner (the same filter, the other way).
  it("walks a chain among curves of its kind, past a construction diagonal at its corners", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    must(ops.sketch.line({ points: [[0, 0], [40, 30]], construction: true }, meta(ops, "a construction diagonal")));
    const r = must(ops.sketch.offset({ curves: ["l1"], distance: 2, side: [20, 15] }, meta(ops, "2 mm in")));
    expect(sides(r)).toHaveLength(1);
    expect(r.created!.curves).toHaveLength(4);
    expectClosedLoop(view(ops), r.created!.curves);
    expectBox(view(ops), r.created!.curves, [2, 2], [38, 28]);
    expect(view(ops).offsets![0]!.sources.map((s) => s.curve)).not.toContain("l5");
    const d = must(ops.sketch.offset({ curves: ["l5"], distance: 1 }, meta(ops, "the diagonal")));
    expect(d.created!.curves).toHaveLength(1);
    expect(view(ops).offsets![1]!.sources.map((s) => s.curve)).toEqual(["l5"]);
  });

  // Value: protects=one call over curves of separate shapes offsets each connected group once, as its own side with its
  // own dimension; curves of one chain picked twice give one side; a later group never walks the copies an earlier group
  // just made (the pool is frozen first); fails_when=applyOffset stops after the first group, offsets a chain once per
  // picked curve, or reads the pool after each group; why_new=every op test picks one shape; seam=none; no_claim=a group
  // of mixed circles and lines (a circle is its own group).
  it("offsets each connected group of the picked curves once, never walking another group's copies", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    must(ops.sketch.rectangleTwoPoint({ p0: [100, 0], p1: [120, 10] }, meta(ops, "a smaller one")));
    must(ops.sketch.circleCenter({ center: [200, 0], radius: 10 }, meta(ops, "a circle")));
    const r = must(ops.sketch.offset({ curves: ["l1", "l3", "l5", "c1"], distance: 2 }, meta(ops, "all three 2 in")));
    expect(sides(r).map((s) => s.curves.length)).toEqual([4, 4, 1]);
    expect(new Set(sides(r).map((s) => s.dimension)).size).toBe(3);
    const v = view(ops);
    expectBox(v, sides(r)[0]!.curves, [2, 2], [38, 28]);
    expectBox(v, sides(r)[1]!.curves, [102, 2], [118, 8]);
    expectBox(v, sides(r)[2]!.curves, [192, -8], [208, 8]);
    // Two open lines apart, the first's copy landing on the second's start: the second is offset alone.
    const apart = open();
    must(apart.sketch.line({ points: [[0, 0], [10, 0]] }, meta(apart, "a")));
    must(apart.sketch.line({ points: [[10, 2], [20, 2]] }, meta(apart, "b")));
    const two = must(apart.sketch.offset({ curves: ["l1", "l2"], distance: 2 }, meta(apart, "both up 2")));
    expect(sides(two).map((s) => s.curves.length)).toEqual([1, 1]);
    expectBox(view(apart), sides(two)[1]!.curves, [10, 4], [20, 4]);
  });

  // Value: protects=an unknown curve id is refused naming it, nothing made; a recorded offset a log carries that is no
  // association (names no curve, no sources, an infinite distance, a copy another offset owns, null) fails its step on
  // replay with placeOffsets' own refusal, not a raw TypeError, and is never placed; fails_when=applyOffset's id check
  // goes, or a placeOffsets shape, curve or ownership check goes; why_new=placeOffsets' refusals and the unknown-id
  // refusal are untested; seam=none (public entries(), DocumentLog, Replayer); no_claim=a document loader (none exists
  // yet; the log is rebuilt from entries as one would). Red at HEAD on the null row: placeOffsets reads `roles` first.
  it("refuses an unknown curve, and fails a replayed step whose recorded offset is no association", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    const no = ops.sketch.offset({ curves: ["l1", "l9"], distance: 2 }, meta(ops, "a curve that is not there"));
    expect(no.ok).toBe(false);
    if (!no.ok) expect(no.error.what).toContain("unknown curve `l9`");
    expect(view(ops).curves).toHaveLength(4);
    const first = must(ops.sketch.offset({ curves: ["l1"], distance: 2 }, meta(ops, "2 in")));
    const second = must(ops.sketch.offset({ curves: ["l1"], distance: 4 }, meta(ops, "4 in")));
    const replayWith = (edit: (o: Record<string, unknown>) => unknown) => {
      const log = new DocumentLog();
      for (const { entry } of ops.entries()) {
        const sk = entry.kind === "op" && entry.stepId === second.feature ? (entry.decided?.["sketch"] as { offsets: Record<string, unknown>[] }) : undefined;
        if (sk) sk.offsets = [edit(sk.offsets[0]!) as Record<string, unknown>];
        log.append(entry);
      }
      return new Replayer(kernel, solver).replay(log.fold()).steps.find((s) => s.stepId === second.feature)!;
    };
    expect(replayWith((o) => o).status).toBe("ok");
    const firstCopy = first.created!.curves[0]!;
    const cases: [(o: Record<string, unknown>) => unknown, string][] = [
      [(o) => ({ ...o, outputs: ["l99", ...(o["outputs"] as string[]).slice(1)] }), "names no curve \"l99\""],
      [(o) => ({ ...o, sources: [], outputs: [] }), "is not an offset association"],
      [(o) => ({ ...o, distance: Infinity }), "is not an offset association"],
      // Another step's copy is no curve of this step: refused before it could be claimed twice.
      [(o) => ({ ...o, outputs: [firstCopy, ...(o["outputs"] as string[]).slice(1)] }), "is not a curve its step made"],
      // A copy that is its own source, or a source curve passed off as a copy (codex review: a log written by hand must not
      // make refreshOffsets rewrite a curve the step does not own).
      [(o) => ({ ...o, outputs: [(o["sources"] as { curve: string }[])[0]!.curve, ...(o["outputs"] as string[]).slice(1)] }), "is not a curve its step made"],
      [(o) => ({ ...o, sources: (o["sources"] as { curve: string; forward: unknown }[]).map((x) => ({ ...x, forward: "yes" })) }), "is not an offset association"],
      // A null record is refused as the others are, not with a raw TypeError (placeOffsets reads `roles` before its null check).
      [() => null, "is not an offset association"],
    ];
    for (const [edit, why] of cases) {
      const step = replayWith(edit);
      expect(step.status).toBe("failed");
      expect(String(step.error)).toContain(why);
    }
  });
});

describe("an offset follows its source", () => {
  it("moves with its source and takes a new distance when its step is amended (offset_driver_edits_reopens_and_undoes_without_moving_sources)", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    const before = view(ops).points.map((p) => p.pos);
    const r = must(ops.sketch.offset({ curves: ["l1"], distance: 2, side: [20, -10] }, meta(ops, "2 mm out")));
    const made = r.created!.curves;
    const check = (d: number) => {
      const v = view(ops);
      expectBox(v, made, [-d, -d], [40 + d, 30 + d], 1e-7);
      v.points.slice(0, before.length).forEach((p, i) => expectClose(p.pos, before[i]!, 1e-7));
      expect(Math.abs(v.offsets![0]!.distance)).toBeCloseTo(d, 9);
      const dim = v.constraints.find((c) => c.kind.kind === "offset_distance")!;
      expect((dim.kind as { value: number }).value).toBeCloseTo(d, 9);
    };
    check(2);
    must(ops.amend(r.feature, { distance: 4 }, meta(ops, "4 mm out")));
    check(4);
    expect(view(ops).curves.slice(4).map((c) => c.id)).toEqual(made); // the amend keeps the copies' ids
    must(ops.undo(meta(ops, "back to 2")));
    check(2);
    must(ops.redo(meta(ops, "4 again")));
    check(4);
  });

  it("follows its source when a dimension moves the source", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    must(ops.sketch.constraintFix({ entity: "p1" }, meta(ops, "hold a corner")));
    const r = must(ops.sketch.offset({ curves: ["l1"], distance: 2, side: [20, -10] }, meta(ops, "2 mm out")));
    must(ops.sketch.dimension({ entities: ["l1"], type: "length", value: 50 }, meta(ops, "wider")));
    const v = view(ops);
    expect(v.report.status).toBe("ok");
    expectBox(v, r.created!.curves, [-2, -2], [52, 32], 1e-7);
  });

  // Value: protects=a source change the offset cannot follow (an inward copy deeper than the shape becomes) is refused,
  // naming the offset's dimension, with nothing moved; fails_when=solveFollowingSources stops naming the offset
  // dimension, or the refresh draws crossing copies; why_new=only moves the copy can follow are tested; seam=none;
  // no_claim=restorePositions itself (the refused op discards the model anyway); an amend of an earlier step the offset
  // cannot follow (replay path).
  it("refuses a source change its offset cannot follow, naming the offset's dimension", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    must(ops.sketch.constraintFix({ entity: "p1" }, meta(ops, "hold a corner")));
    const o = must(ops.sketch.offset({ curves: ["l1"], distance: 5, side: [20, 15] }, meta(ops, "5 mm in")));
    const before = JSON.stringify(view(ops).points);
    const r = ops.sketch.dimension({ entities: ["l2"], type: "length", value: 8 }, meta(ops, "lower than the wall"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.what).toContain(o.sides![0]!.dimension!);
    expect(JSON.stringify(view(ops).points)).toBe(before);
    expectBox(view(ops), o.created!.curves, [5, 5], [35, 25]);
    // A height the wall still fits in is taken, the copy following.
    must(ops.sketch.dimension({ entities: ["l2"], type: "length", value: 12 }, meta(ops, "just high enough")));
    expectBox(view(ops), o.created!.curves, [5, 5], [35, 7], 1e-7);
  });

  // Value: protects=an amend that is no value edit runs the offset again: a new sign puts the copy on the other side,
  // `distance2` added or removed adds or drops the second side, a flip turns it, and a Two Sides offset of equal sizes
  // amended to differ keeps each side's own size; fails_when=offsetValueEdit drops its sign, distance2 or equal-sizes
  // guard (the recorded copy keeps its side, or both sides take the new size); why_new=only same-sign value edits are
  // tested; seam=none; no_claim=the copies' ids on a re-run (adoptIds, not asserted).
  it("runs the offset again when an amend changes its side or its sides", () => {
    /** A rectangle's offset made with `params`, amended with `amend`: each side's signed distance and box, in order. */
    const amended = (params: Record<string, unknown>, amend: Record<string, unknown>) => {
      const ops = open();
      must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
      const r = must(ops.sketch.offset({ curves: ["l1"], ...params } as never, meta(ops, "an offset")));
      must(ops.amend(r.feature, amend, meta(ops, "amended")));
      const v = view(ops);
      return v.offsets!.flatMap((o) => [o.distance, ...bounds(v, o.outputs).flat()]);
    };
    // expectClose reads only as far as the actual list: the number of sides is checked first.
    const expectSides = (got: number[], want: number[]) => {
      expect(got).toHaveLength(want.length);
      expectClose(got, want, 1e-7);
    };
    // The rectangle walks anticlockwise: a positive distance is inside.
    expectSides(amended({ distance: 2 }, { distance: -2 }), [-2, -2, -2, 42, 32]);
    expectSides(amended({ distance: 2 }, { flip: true }), [-2, -2, -2, 42, 32]);
    expectSides(amended({ distance: -2 }, { distance2: 3 }), [-2, -2, -2, 42, 32, 3, 3, 3, 37, 27]);
    expectSides(amended({ distance: -2, distance2: 3 }, { distance2: null }), [-2, -2, -2, 42, 32]);
    // Two sides of one size: the amend cannot tell which recorded side `distance` was, so the step runs again.
    expectSides(amended({ distance: 2, distance2: 2 }, { distance: 3 }), [3, 3, 3, 37, 27, -2, -2, -2, 42, 32]);
  });
});

describe("the Offset dialog's call (sketch_modify_ui.rs Mod::Offset build)", () => {
  it("sends the curves and distance, Flip only off Symmetric, Chain only when off, and Two Sides' second distance's size", async () => {
    const { offsetCall } = await import("../src/ui/dialogs/calls.js");
    const d = { kind: "offset", curves: ["l1"], mode: "one", distance: "2 mm", distance2: "-3", flip: true, chain: false } as const;
    expect(offsetCall(d)).toEqual({ op: "sketch.edit", command: "sketch.offset", params: { curves: ["l1"], distance: 2, flip: true, chain: false } });
    expect(offsetCall({ ...d, mode: "symmetric" })).toEqual({ op: "sketch.edit", command: "sketch.offset", params: { curves: ["l1"], distance: 2, chain: false, symmetric: true } });
    expect(offsetCall({ ...d, mode: "two", flip: false, chain: true })).toEqual({ op: "sketch.edit", command: "sketch.offset", params: { curves: ["l1"], distance: 2, distance2: 3 } });
    // In Construction mode the call OK runs, which is the one previewed, makes construction copies (upstream #37265).
    expect(offsetCall(d, true)).toMatchObject({ params: { curves: ["l1"], distance: 2, construction: true } });
    expect(offsetCall({ ...d, curves: [] })).toBe("Select the curves to offset first");
    expect(offsetCall({ ...d, distance: "0" })).toBe("Distance must not be zero");
    expect(offsetCall({ ...d, distance: "d1" })).toContain("expressions are not ported");
  });
});

describe("chains with arcs and outlines the offset cannot take", () => {
  const radii = (v: SketchView, ids: readonly string[]) =>
    ids.flatMap((id) => {
      const c = curveOf(v, id);
      return c.type === "arc" ? [Math.hypot(at(v, c.start)[0] - at(v, c.center)[0], at(v, c.start)[1] - at(v, c.center)[1])] : [];
    });

  it("keeps a separately drawn fillet and chamfer one closed chain (offset_of_separately_drawn_fillet_and_chamfer_stays_closed)", () => {
    const ops = open();
    for (const pts of [[[0, 0], [20, 0]], [[20, 0], [20, 10]], [[0, 10], [20, 10]], [[0, 0], [0, 10]]] as [number, number][][]) must(ops.sketch.line({ points: pts }, meta(ops, "a side")));
    must(ops.sketch.fillet({ a: "l1", b: "l2", radius: 2 }, meta(ops, "a round corner")));
    must(ops.sketch.chamferEqualDistance({ a: "l3", b: "l4", distance: 1 }, meta(ops, "a cut corner")));
    const sources = view(ops).curves.map((c) => c.id);
    const r = must(ops.sketch.offset({ curves: sources, distance: 1 }, meta(ops, "1 mm")));
    expect(sides(r)).toHaveLength(1);
    expect(r.created!.curves).toHaveLength(6);
    expectClosedLoop(view(ops), r.created!.curves);
    const rs = radii(view(ops), r.created!.curves);
    expect(rs).toHaveLength(1);
    expect(rs[0]).toBeCloseTo(1, 6);
  });

  it("reads `side` off the whole outline, not a corner arc's circle (offset_side_of_a_chain_starting_with_a_fillet_arc_means_the_outline_not_the_arc_circle, #18606)", () => {
    const ops = open();
    const arc = (center: [number, number], start: [number, number], end: [number, number]) => must(ops.sketch.arcCenterPoint({ center, start, end }, meta(ops, "a corner")));
    const line = (a: [number, number], b: [number, number]) => must(ops.sketch.line({ points: [a, b] }, meta(ops, "a side")));
    arc([37, 3], [37, 0], [40, 3]), line([40, 3], [40, 27]);
    arc([37, 27], [40, 27], [37, 30]), line([37, 30], [3, 30]);
    arc([3, 27], [3, 30], [0, 27]), line([0, 27], [0, 3]);
    arc([3, 3], [0, 3], [3, 0]), line([3, 0], [37, 0]);
    const inward = must(ops.sketch.offset({ curves: ["a1"], distance: 2, side: [20, 15] }, meta(ops, "in")));
    expectBox(view(ops), inward.created!.curves, [2, 2], [38, 28]);
    const outward = must(ops.sketch.offset({ curves: ["a1"], distance: 2, side: [100, 100] }, meta(ops, "out")));
    expectBox(view(ops), outward.created!.curves, [-2, -2], [42, 32]);
  });

  it("reads `side` of an open chain off the piece nearest it (offset_side_of_an_open_chain_is_read_off_the_nearest_piece)", () => {
    const ops = open();
    must(ops.sketch.arcCenterPoint({ center: [5, 5], start: [0, 5], end: [5, 0] }, meta(ops, "a corner")));
    must(ops.sketch.line({ points: [[0, 20], [0, 5]] }, meta(ops, "up")));
    must(ops.sketch.line({ points: [[5, 0], [20, 0]] }, meta(ops, "along")));
    const inward = must(ops.sketch.offset({ curves: ["a1"], distance: 2, side: [11, 11] }, meta(ops, "in")));
    expectBox(view(ops), inward.created!.curves, [2, 2], [20, 20]);
    const outward = must(ops.sketch.offset({ curves: ["a1"], distance: 2, side: [-3, -3] }, meta(ops, "out")));
    expectBox(view(ops), outward.created!.curves, [-2, -2], [20, 20]);
  });

  it("refuses an outline the offset would loop over, and keeps a crossing outline's crossing offset (offset_refuses_an_outline_that_would_loop_over_itself)", () => {
    const ops = open();
    must(ops.sketch.arcThreePoint({ start: [-18.297, -25.082], end: [16.306, -24.151], through: [-1.25, -15.158] }, meta(ops, "a")));
    must(ops.sketch.arcThreePoint({ start: [16.306, -24.151], end: [12.319, -5.785], through: [21.544, -13.398] }, meta(ops, "b")));
    must(ops.sketch.line({ points: [[12.319, -5.785], [19.695, 22.256], [-2.01, 25.074], [-12.378, 20.824], [-24.959, -8.303]] }, meta(ops, "c")));
    must(ops.sketch.arcThreePoint({ start: [-24.959, -8.303], end: [-18.297, -25.082], through: [-19.508, -15.851] }, meta(ops, "d")));
    const n = view(ops).curves.length;
    const no = ops.sketch.offset({ curves: ["a1"], distance: 3.71, side: [0, 0] }, meta(ops, "too far"));
    expect(no.ok).toBe(false);
    if (!no.ok) expect(no.error.what).toContain("would cross");
    expect(view(ops).curves).toHaveLength(n);
    expect(must(ops.sketch.offset({ curves: ["a1"], distance: 1, side: [0, 0] }, meta(ops, "1 in"))).created!.curves).toHaveLength(7);
    const bow = open();
    must(bow.sketch.line({ points: [[0, 0], [20, 20], [20, 0], [0, 20]], closed: true }, meta(bow, "a bow tie")));
    expect(must(bow.sketch.offset({ curves: ["l1"], distance: 1, side: [10, -5] }, meta(bow, "1"))).created!.curves).toHaveLength(4);
    // A dumbbell whose neck is 2 high: inward by 1 its two sides land on one another; a little less is made.
    const dumbbell: [number, number][] = [[0, 0], [4, 0], [4, 1], [8, 1], [8, 0], [12, 0], [12, 4], [8, 4], [8, 3], [4, 3], [4, 4], [0, 4]];
    for (const [d, made] of [[1, false], [0.9, true]] as const) {
      const db = open();
      must(db.sketch.line({ points: dumbbell, closed: true }, meta(db, "a dumbbell")));
      expect(db.sketch.offset({ curves: ["l1"], distance: d, side: [2, 2] }, meta(db, "in")).ok).toBe(made);
    }
  });

  it("offsets a trimmed circle and its chord as one chain (offset_of_trimmed_circle_and_fillet_chains_coincident_ends, without the arc-line fillet NuoCAD's sketch fillet does not make yet)", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "c")));
    must(ops.sketch.line({ points: [[-20, 0], [20, 0]] }, meta(ops, "l")));
    must(ops.sketch.trim({ curve: "c1", at: [0, -10] }, meta(ops, "the lower half")));
    must(ops.sketch.trim({ curve: "l1", at: [-15, 0] }, meta(ops, "left")));
    must(ops.sketch.trim({ curve: "l1", at: [15, 0] }, meta(ops, "right")));
    const r = must(ops.sketch.offset({ curves: ["c1", "l1"], distance: -0.5 }, meta(ops, "out")));
    expect(sides(r)).toHaveLength(1);
    expect(r.created!.curves).toHaveLength(2);
    expectClosedLoop(view(ops), r.created!.curves);
    expect(radii(view(ops), r.created!.curves).map((x) => Number(x.toFixed(6)))).toEqual([10.5]);
    expectBox(view(ops), r.created!.curves.filter((id) => curveOf(view(ops), id).type === "line"), [-Math.sqrt(10.5 ** 2 - 0.25), -0.5], [Math.sqrt(10.5 ** 2 - 0.25), -0.5]);
  });
});

describe("an offset takes no freedom from its sources", () => {
  it("leaves its source lines free to turn (an_offset_leaves_its_source_lines_free_to_turn, #4464)", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[-2, 38.9], [36.7, 17.1], [-5, 0], [57.7, -17.7], [-7.6, -25.7], [-22, 21.3]], closed: true }, meta(ops, "a hexagon")));
    let angle = "";
    for (const pair of [["l6", "l1"], ["l1", "l2"], ["l2", "l3"], ["l4", "l5"]]) angle = must(ops.sketch.dimension({ entities: pair, type: "angle" }, meta(ops, "an angle"))).feature;
    const o = must(ops.sketch.offset({ curves: ["l1"], distance: 2, side: [5, 5] }, meta(ops, "2 mm in")));
    expect(o.evaluation.sketch?.dof).toBe(8);
    const outputs = o.created!.curves;
    const follows = () => {
      const v = view(ops);
      ["l1", "l2", "l3", "l4", "l5", "l6"].forEach((source, i) => {
        const s = curveOf(v, source) as { start: string; end: string }, c = curveOf(v, outputs[i]!) as { start: string; end: string };
        const a = at(v, s.start), b = at(v, s.end), p = at(v, c.start), q = at(v, c.end);
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]), u = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
        const off = (x: Vec2) => Math.abs(u[0]! * (x[1] - a[1]) - u[1]! * (x[0] - a[0]));
        expect(off(p)).toBeCloseTo(2, 7);
        expect(off(q)).toBeCloseTo(2, 7);
      });
    };
    follows();
    const h = must(ops.sketch.constraintHorizontalVertical({ line: "l4", mode: "horizontal" }, meta(ops, "level")));
    expect(h.evaluation.sketch?.dof).toBe(7);
    follows();
    must(ops.amend(angle, { value: 90 }, meta(ops, "square")));
    expect(view(ops).report.status).toBe("ok");
    follows();
  });

  it("lets an offset slot move with the dimension that places it (an_offset_slot_still_moves_with_the_dimension_that_places_it, #6569)", () => {
    const build = (offset: boolean) => {
      const ops = open();
      must(ops.sketch.line({ points: [[0, 20], [0, 10]], construction: true }, meta(ops, "a stem")));
      must(ops.sketch.constraintFix({ entity: "l1.start" }, meta(ops, "its top")));
      must(ops.sketch.constraintHorizontalVertical({ line: "l1", mode: "vertical" }, meta(ops, "upright")));
      const a = must(ops.sketch.dimension({ entities: ["l1"], value: 10 }, meta(ops, "a = 10"))).feature;
      const slot = must(ops.sketch.slotCenterToCenter({ p0: [0, 10], p1: [8, 10], width: 3 }, meta(ops, "a slot")));
      const dof = offset ? must(ops.sketch.offset({ curves: ["l2"], distance: 1, side: [4, 5] }, meta(ops, "1 out"))).evaluation.sketch?.dof : slot.evaluation.sketch?.dof;
      return { ops, a, dof };
    };
    const plain = build(false), off = build(true);
    expect(off.dof).toBe(plain.dof);
    for (const x of [plain, off]) must(x.ops.amend(x.a, { value: 8 }, meta(x.ops, "a = 8")));
    const pv = view(plain.ops), ov = view(off.ops);
    for (const p of pv.points) expectClose(at(ov, p.id), p.pos, 1e-7);
    const radius = (v: SketchView, id: string) => {
      const c = curveOf(v, id) as { center: string; start: string };
      return [at(v, c.center), Math.hypot(at(v, c.start)[0] - at(v, c.center)[0], at(v, c.start)[1] - at(v, c.center)[1])] as const;
    };
    const copies = ov.offsets![0]!;
    copies.sources.forEach((s, i) => {
      if (curveOf(ov, s.curve).type !== "arc") return;
      const [c, r] = radius(ov, s.curve), [oc, or] = radius(ov, copies.outputs[i]!);
      expectClose(oc, c, 1e-7);
      expect(or - r).toBeCloseTo(1, 7);
    });
  });

  it("holds an offset circle's radius from its source (an_offset_circle_takes_its_radius_from_the_source, #9264)", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: "origin", radius: 25 }, meta(ops, "a circle")));
    const d = must(ops.sketch.dimension({ entities: ["c1"], type: "diameter", value: 50 }, meta(ops, "d = 50")));
    expect(d.evaluation.sketch?.dof).toBe(0);
    const o = must(ops.sketch.offset({ curves: ["c1"], distance: 5, side: [40, 0] }, meta(ops, "5 out")));
    expect(o.evaluation.sketch?.dof).toBe(0);
    must(ops.amend(d.feature, { value: 60 }, meta(ops, "d = 60")));
    const c = curveOf(view(ops), o.created!.curves[0]!);
    expect(c.type === "circle" && c.r).toBeCloseTo(35, 9);
  });
});

describe("what other tools do with an offset", () => {
  /** A 40 × 30 rectangle at the origin and its copy 2 mm outside: l1…l4 and l5…l8. */
  function framed(dimensioned = false): { ops: PilotCadOps; offset: OpResult } {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    if (dimensioned) {
      must(ops.sketch.dimension({ entities: ["l1"], type: "length", value: 40 }, meta(ops, "40 wide")));
      must(ops.sketch.dimension({ entities: ["l2"], type: "length", value: 30 }, meta(ops, "30 high")));
    }
    const offset = must(ops.sketch.offset({ curves: ["l1", "l2", "l3", "l4"], distance: 2, side: [-5, -5] }, meta(ops, "2 mm out")));
    expect(offset.created!.curves).toEqual(["l5", "l6", "l7", "l8"]);
    return { ops, offset };
  }
  const why = (r: { ok: boolean; error?: { what: string } }) => (r.ok ? "" : r.error!.what);

  it("refuses Extend and Break on a copy, changing nothing (extend_and_break_refuse_an_offsets_ends_until_its_association_is_broken)", () => {
    const { ops } = framed();
    must(ops.sketch.line({ points: [[20, -10], [20, 10]] }, meta(ops, "a cutter")));
    const before = JSON.stringify(view(ops));
    expect(why(ops.sketch.extend({ curve: "l5", at: [42, -2] }, meta(ops, "longer")) as never)).toContain("offset");
    for (const p of [{ curve: "l5", at: [30, -2] }, { curve: "l5", points: [[20, -2]] }]) expect(why(ops.sketch.break(p as never, meta(ops, "split")) as never)).toContain("offset");
    expect(JSON.stringify(view(ops))).toBe(before);
  });

  it("releases an offset at a fillet's corners, keeping its distance driving (fillet_releases_an_offsets_corners_keeping_its_distance, #8903)", () => {
    const { ops, offset } = framed(true);
    const f = must(ops.sketch.fillet({ points: ["l5.start", "l5.end", "l6.end", "l7.end"], radius: 2 }, meta(ops, "round the copy")));
    expect(f.evaluation.sketch?.status).toBe("ok");
    const v = view(ops);
    expect(v.offsets ?? []).toHaveLength(0);
    const arcs = f.created!.curves.filter((id) => curveOf(v, id).type === "arc");
    expect(arcs).toHaveLength(4);
    // Each released line stays 2 mm outside its side, held by a point-line dimension where the offset's was.
    const dim = offset.sides![0]!.dimension!;
    expect(v.constraints.find((c) => c.id === dim)?.kind.kind).toBe("point_line_distance");
    const placed = (d: number) => {
      const w = view(ops);
      const ends = (id: string) => { const c = curveOf(w, id) as { start: string; end: string }; return [at(w, c.start), at(w, c.end)]; };
      for (const p of ends("l5")) expect(p[1]).toBeCloseTo(-d, 7);
      for (const p of ends("l6")) expect(p[0]).toBeCloseTo(40 + d, 7);
      for (const p of ends("l7")) expect(p[1]).toBeCloseTo(30 + d, 7);
      for (const p of ends("l8")) expect(p[0]).toBeCloseTo(-d, 7);
    };
    placed(2);
    must(ops.amend(offset.feature, { distance: 3 }, meta(ops, "3 mm out")));
    expect(view(ops).report.status).toBe("ok");
    placed(3);
    // A chamfer releases an offset the same way.
    const c = framed();
    const ch = must(c.ops.sketch.chamferEqualDistance({ point: "l6.end", distance: 1 }, meta(c.ops, "cut a copy corner")));
    expect(ch.evaluation.sketch?.status).toBe("ok");
    expect(view(c.ops).offsets ?? []).toHaveLength(0);
  });

  it("still refuses a fillet on a circle's offset (fillet_still_refuses_a_corner_on_a_circle_offset)", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
    const out = must(ops.sketch.offset({ curves: ["c1"], distance: 2, side: [20, 0] }, meta(ops, "2 out"))).created!.curves[0]!;
    const line = must(ops.sketch.line({ points: [[12, 0], [30, 0]] }, meta(ops, "a line"))).created!.curves[0]!;
    const before = JSON.stringify(view(ops));
    expect(why(ops.sketch.fillet({ a: line, b: out, radius: 2 }, meta(ops, "no")) as never)).toMatch(/offset|two lines/);
    expect(JSON.stringify(view(ops))).toBe(before);
    expect(view(ops).offsets).toHaveLength(1);
  });

  it("releases a copy before Trim cuts it, and a source's offsets when all lines (trim_cuts_a_piece_of_an_offset_copy_made_from_several_curves, #8074)", () => {
    const { ops } = framed(true);
    must(ops.sketch.line({ points: [[20, -10], [20, 10]] }, meta(ops, "a cutter")));
    must(ops.sketch.trim({ curve: "l5", at: [30, -2] }, meta(ops, "cut the copy")));
    const v = view(ops);
    expect(v.offsets ?? []).toHaveLength(0);
    expect(v.report.status).toBe("ok");
    const l5 = curveOf(v, "l5") as { start: string; end: string };
    expectClose([...at(v, l5.start), ...at(v, l5.end)], [-2, -2, 20, -2], 1e-7);
    // A source trimmed: its all-line offset is released, each copy kept at its distance.
    const s = framed(true);
    must(s.ops.sketch.line({ points: [[20, -10], [20, 10]] }, meta(s.ops, "a cutter")));
    must(s.ops.sketch.trim({ curve: "l1", at: [30, 0] }, meta(s.ops, "cut the source")));
    expect(view(s.ops).offsets ?? []).toHaveLength(0);
    expect(view(s.ops).report.status).toBe("ok");
    expectBox(view(s.ops), ["l5", "l6", "l7", "l8"], [-2, -2], [42, 32], 1e-7);
  });

  // Value: protects=upstream b5d931ff4 (#10391, trim_keeps_offset_distances_driving_after_trims_drag_and_reopen): a
  // released copy's distance to its source is a point-line dimension on the copy's start; trimming that end off moves
  // the dimension to the end the copy keeps (any point of a parallel line measures the same distance), so both copies
  // keep their distance through a trim of the source and of each copy, twice, in either order; fails_when=the trim
  // drops the dimension with the cut-off end (the copy is left free to drift off its source) or measures from a point
  // that is gone; why_new=the witnesses block in remove_piece is new upstream; seam=none; no_claim=upstream's
  // parameters.change and reopen steps (NuoCAD's released distance is no parameter).
  it("keeps both copies' distances driving through trims of the source and the copies (trim_keeps_offset_distances_driving_after_trims_drag_and_reopen)", () => {
    for (const order of [["l1", "l2", "l3"], ["l1", "l3", "l2"]]) {
      const ops = open();
      must(ops.sketch.line({ points: [[0, 0], [40, 40]], construction: true, connect: false, infer: false }, meta(ops, "the source")));
      const copies = must(ops.sketch.offset({ curves: ["l1"], distance: 2, symmetric: true, chain: false }, meta(ops, "2 both sides"))).created!.curves;
      expect(copies).toEqual(["l2", "l3"]);
      const verify = () => {
        const v = view(ops);
        expect(v.report.status).toBe("ok");
        const s = curveOf(v, "l1") as { start: string; end: string };
        const [a, b] = [at(v, s.start), at(v, s.end)];
        const len = dist(a, b), d: Vec2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
        for (const id of copies) {
          const c = curveOf(v, id) as { start: string; end: string };
          const sides = [c.start, c.end].map((p) => d[0] * (at(v, p)[1] - a[1]) - d[1] * (at(v, p)[0] - a[0]));
          expectClose(sides.map(Math.abs), [2, 2], 1e-6);
        }
        // Each copy keeps one driving distance to the source, on a point it still has.
        const dims = v.constraints.filter((k) => k.kind.kind === "point_line_distance" && k.kind.curve === "l1" && !k.driven);
        expect(dims).toHaveLength(2);
        for (const k of dims) {
          const p = (k.kind as { point: string }).point;
          expect(copies.some((id) => [(curveOf(v, id) as { start: string }).start, (curveOf(v, id) as { end: string }).end].includes(p))).toBe(true);
        }
      };
      for (const y of [20, 25]) {
        must(ops.sketch.line({ points: [[-20, y], [60, y]], connect: false, infer: false }, meta(ops, `a cutter at ${y}`)));
        for (const id of order) {
          const v = view(ops);
          const start = at(v, (curveOf(v, id) as { start: string }).start);
          must(ops.sketch.trim({ curve: id, at: [start[0] + 1, start[1] + 1] }, meta(ops, `cut ${id}'s start off`)));
          verify();
        }
      }
    }
  });

  it("keeps a circle's gap when Trim releases its offset (trim_cuts_a_circle_or_arc_with_an_offset_and_keeps_the_gap_driving)", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
    const o = must(ops.sketch.offset({ curves: ["c1"], distance: 3, side: [0, 0] }, meta(ops, "3 in")));
    must(ops.sketch.line({ points: [[-20, 0], [20, 0]] }, meta(ops, "a cutter")));
    must(ops.sketch.trim({ curve: o.created!.curves[0]!, at: [0, -7] }, meta(ops, "the lower half of the copy")));
    const v = view(ops);
    expect(v.offsets ?? []).toHaveLength(0);
    const gap = v.constraints.find((c) => c.kind.kind === "radius_gap")!;
    expect(gap.id).toBe(o.sides![0]!.dimension);
    expect((gap.kind as { value: number }).value).toBeCloseTo(3, 9);
    must(ops.amend(o.feature, { distance: 4 }, meta(ops, "4 in")));
    const w = view(ops);
    const arc = w.curves.find((c) => c.type === "arc")! as { center: string; start: string };
    expect(Math.hypot(...at(w, arc.start))).toBeCloseTo(6, 7);
  });

  // Value: protects=Trim of a slot's copy (lines and arcs, not a rounded convex outline) releases it into curves that
  // still follow: each arc concentric with its source and its radius gap dimensioned, each line at its point-line
  // distance, the first source's taking the offset dimension's id; an amend of the offset's distance then moves them all;
  // fails_when=releaseOffsets drops the Concentric or the radius gap of an arc (its own centre is fixed no longer and the
  // arc drifts), or the dimension's id is lost; why_new=only all-line and circle copies are released in tests; seam=none;
  // no_claim=a release by Fillet or Chamfer of a chain with arcs (the same releaseOffsets).
  it("releases a slot's copy before Trim cuts it, its arcs kept concentric at their gap (release_offsets with arcs)", () => {
    const ops = open();
    must(ops.sketch.slotCenterToCenter({ p0: [0, 0], p1: [20, 0], width: 6 }, meta(ops, "a slot")));
    const o = must(ops.sketch.offset({ curves: ["l1"], distance: 1, side: [10, 20] }, meta(ops, "1 out")));
    const pairs = view(ops).offsets![0]!.sources.map((s, i) => [s.curve, view(ops).offsets![0]!.outputs[i]!] as const);
    const copyArcs = pairs.filter(([s]) => curveOf(view(ops), s).type === "arc");
    expect(copyArcs).toHaveLength(2);
    const bottom = o.created!.curves.find((id) => {
      const c = curveOf(view(ops), id);
      return c.type === "line" && at(view(ops), c.start)[1] < 0;
    })!;
    must(ops.sketch.line({ points: [[10, -10], [10, -3.5]] }, meta(ops, "a cutter")));
    must(ops.sketch.trim({ curve: bottom, at: [15, -4] }, meta(ops, "cut the copy")));
    let v = view(ops);
    expect(v.offsets ?? []).toHaveLength(0);
    expect(v.report.status).toBe("ok");
    const kinds = v.constraints.map((c) => c.kind);
    for (const [s, out] of copyArcs) {
      expect(kinds.some((k) => k.kind === "concentric" && k.a === s && k.b === out)).toBe(true);
      expect(kinds.some((k) => k.kind === "radius_gap" && k.a === s && k.b === out && Math.abs(k.value - 1) < 1e-9)).toBe(true);
    }
    expect(kinds.filter((k) => k.kind === "point_line_distance")).toHaveLength(2);
    // The chain is walked from the picked l1, whose line takes the offset dimension's id.
    expect(pairs[0]![0]).toBe("l1");
    expect(v.constraints.find((c) => c.id === o.sides![0]!.dimension)?.kind.kind).toBe("point_line_distance");
    const placed = (d: number) => {
      v = view(ops);
      for (const [s, out] of copyArcs) {
        const src = curveOf(v, s) as { center: string; start: string }, c = curveOf(v, out) as { center: string; start: string };
        expectClose(at(v, c.center), at(v, src.center), 1e-7);
        expect(dist(at(v, c.start), at(v, c.center))).toBeCloseTo(3 + d, 7);
      }
    };
    placed(1);
    must(ops.amend(o.feature, { distance: 2 }, meta(ops, "2 out")));
    expect(view(ops).report.status).toBe("ok");
    placed(2);
  });

  it("releases the survivors when a copy's curve is deleted, and releases the offset when a source is (analytic_offset_partial_delete_releases_survivors_preserves_source_and_undo, e0c81dbd39)", () => {
    const { ops } = framed();
    must(ops.sketch.delete({ entities: ["l6"] }, meta(ops, "one copy side")));
    const v = view(ops);
    expect(v.offsets ?? []).toHaveLength(0);
    expect(v.constraints.some((c) => c.kind.kind === "offset_distance")).toBe(false);
    expect(v.points.filter((p) => p.fixed && p.id !== "origin")).toHaveLength(0);
    must(ops.undo(meta(ops, "back")));
    expect(view(ops).offsets).toHaveLength(1);
    must(ops.sketch.delete({ entities: ["l1"] }, meta(ops, "a source")));
    expect(view(ops).offsets ?? []).toHaveLength(0);
    expectBox(view(ops), ["l5", "l6", "l7", "l8"], [-2, -2], [42, 32], 1e-9);
    must(ops.undo(meta(ops, "back again")));
    must(ops.sketch.delete({ entities: ["l1", "l5", "l6", "l7", "l8"] }, meta(ops, "the side and the copy")));
    expect(view(ops).offsets ?? []).toHaveLength(0);
    // A source and the offset's dimension in one delete (a box select takes both): the release takes the dimension, and
    // naming it too is no error (upstream sketch_delete sorts the ids first; the adversarial review of the b01cd951 port).
    must(ops.undo(meta(ops, "back a third time")));
    const dim = view(ops).constraints.find((c) => c.kind.kind === "offset_distance")!.id;
    must(ops.sketch.delete({ entities: ["l1", dim] }, meta(ops, "a source and the dimension")));
    expect(view(ops).offsets ?? []).toHaveLength(0);
    expect(view(ops).constraints.some((c) => c.id === dim)).toBe(false);
    expectBox(view(ops), ["l5", "l6", "l7", "l8"], [-2, -2], [42, 32], 1e-9);
  });

  it("moves a copy with its sources only, refusing the copy alone (transform_in_place: a fixed point cannot move)", () => {
    const { ops } = framed();
    expect(why(ops.sketch.move({ entities: ["l5"], translate: [5, 0] }, meta(ops, "the copy alone")) as never)).toContain("follows its source");
    must(ops.sketch.move({ entities: ["l1", "l2", "l3", "l4"], translate: [5, 0] }, meta(ops, "the rectangle")));
    expectBox(view(ops), ["l5", "l6", "l7", "l8"], [3, -2], [47, 32], 1e-7);
    must(ops.sketch.move({ entities: ["l1", "l2", "l3", "l4", "l5", "l6", "l7", "l8"], translate: [-5, 0] }, meta(ops, "both back")));
    expectBox(view(ops), ["l5", "l6", "l7", "l8"], [-2, -2], [42, 32], 1e-7);
  });
});

// Value: protects=deleting a curve an offset follows (upstream e0c81dbd39, 88d156f2de) releases the offset and keeps its
// copies where they stood as plain curves, by curve and by a point of it, with undo and redo agreeing; fails_when=the
// delete refuses again (pruneOffsets' orphan check), the copies move or keep their fixed points, or a copy deleted with
// its source leaves its distance dimension behind; why_new=NuoCAD refused this delete until b01cd951; seam=PilotCadOps
// sketch.delete; no_claim=Trim of a whole source, which upstream still refuses ("offset source vanished").
describe("deleting a curve an offset follows (deleting_a_source_of_an_offset_keeps_the_copies_as_ordinary_curves)", () => {
  /** Every point of the copies and each round copy's radius, in order: where the copies stand. */
  const shape = (v: SketchView, made: readonly string[]): number[] =>
    made.flatMap((id) => {
      const c = curveOf(v, id);
      const pts = c.type === "circle" ? [c.center] : c.type === "arc" ? [c.center, c.start, c.end] : c.type === "line" ? [c.start, c.end] : [];
      return [...pts.flatMap((p) => at(v, p)), c.type === "circle" || c.type === "arc" ? (c as { r?: number }).r ?? dist(at(v, (c as { center: string }).center), at(v, (c as { start: string }).start)) : 0];
    });
  const cases: [string, (ops: PilotCadOps) => void, number, boolean][] = [
    ["a chain of lines", (ops) => must(ops.sketch.line({ points: [[0, 0], [20, 0], [20, 10], [0, 10]], closed: true }, meta(ops, "a closed chain"))), 4, false],
    ["a line", (ops) => must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a line"))), 1, false],
    ["a line by its end point", (ops) => must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a line"))), 1, true],
    ["a circle", (ops) => must(ops.sketch.circleCenter({ center: [0, 0], radius: 5 }, meta(ops, "a circle"))), 1, false],
    ["an arc", (ops) => must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [5, 0], end: [0, 5] }, meta(ops, "an arc"))), 1, false],
  ];
  for (const [name, draw, copies, byPoint] of cases) {
    it(`keeps the copies of ${name} as ordinary curves`, () => {
      const ops = open();
      draw(ops);
      const first = view(ops).curves[0]!;
      const made = must(ops.sketch.offset({ curves: [first.id], distance: 2 }, meta(ops, "2 mm"))).created!.curves;
      expect(made).toHaveLength(copies);
      const before = shape(view(ops), made);
      const target = byPoint && first.type === "line" ? first.start : first.id;
      must(ops.sketch.delete({ entities: [target] }, meta(ops, "the source")));
      const check = (tag: string) => {
        const v = view(ops);
        expect(v.curves.some((c) => c.id === first.id), tag).toBe(false);
        expect(v.offsets ?? [], tag).toHaveLength(0);
        expect(v.constraints.some((c) => c.kind.kind === "offset_distance"), tag).toBe(false);
        expect(v.points.filter((p) => p.fixed && p.id !== "origin"), tag).toHaveLength(0);
        expectClose(shape(v, made), before, 1e-9);
      };
      check("deleted");
      must(ops.undo(meta(ops, "back")));
      expect(view(ops).offsets).toHaveLength(1);
      must(ops.redo(meta(ops, "again")));
      check("redone");
    });
  }

  it("drops the dimension of a copy deleted with its source, and keeps another offset driven (deleting_a_source_and_its_offset_copy_together_leaves_other_offsets_driven)", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a line")));
    must(ops.sketch.circleCenter({ center: [40, 0], radius: 5 }, meta(ops, "a circle")));
    const [line, circle] = view(ops).curves.map((c) => c.id);
    const made = must(ops.sketch.offset({ curves: [line!], distance: 2 }, meta(ops, "the line's copy"))).created!.curves;
    must(ops.sketch.offset({ curves: [circle!], distance: 1 }, meta(ops, "the rim")));
    must(ops.sketch.delete({ entities: [line!, ...made] }, meta(ops, "the line and its copy")));
    const v = view(ops);
    expect(v.offsets).toHaveLength(1);
    expect(v.constraints.filter((c) => c.kind.kind === "offset_distance")).toHaveLength(1);
  });
});

describe("dragging an offset", () => {
  it("carries the copy with a dragged source, and refuses dragging the copy alone", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    const o = must(ops.sketch.offset({ curves: ["l1"], distance: 2, side: [-5, -5] }, meta(ops, "2 mm out")));
    must(ops.sketch.drag({ entity: "l2.end", from: [40, 30], to: [50, 35] }, meta(ops, "a corner out")));
    expectBox(view(ops), o.created!.curves, [-2, -2], [52, 37], 1e-7);
    const r = ops.sketch.drag({ entity: "l6", from: [52, 15], to: [60, 15] }, meta(ops, "the copy"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.what).toContain("follows its source");
  });
});

describe("a rounded convex outline's offset (offset_topology.rs)", () => {
  /** Upstream's rounded(r): a 76 × 66 outline with corners of radius r about (±37, ±32). */
  function rounded(r: number): { ops: PilotCadOps; rect: OpResult } {
    const ops = open();
    const rect = must(ops.sketch.rectangleRounded({ p0: [-37 - r, -32 - r], p1: [37 + r, 32 + r], radius: r }, meta(ops, "a rounded rectangle")));
    return { ops, rect };
  }
  const arcsOf = (v: SketchView, ids: readonly string[]) => ids.filter((id) => curveOf(v, id).type === "arc");

  it("retires corner arcs on a deep offset and brings them back under their ids (convex_extinction_material_ring_and_identity_resurrection)", () => {
    const { ops, rect } = rounded(1);
    const before = view(ops).points.filter((p) => rect.created!.points.includes(p.id)).map((p) => p.pos);
    const outer = must(ops.sketch.offset({ curves: [rect.created!.curves[0]!], distance: 0.2, side: [0, 0] }, meta(ops, "0.2 in")));
    const inner = must(ops.sketch.offset({ curves: [rect.created!.curves[0]!], distance: 1.4, side: [0, 0] }, meta(ops, "1.4 in")));
    expect(outer.created!.curves).toHaveLength(8);
    expect(inner.created!.curves).toHaveLength(4);
    let v = view(ops);
    expect(arcsOf(v, inner.created!.curves)).toHaveLength(0);
    // The sharp inner rectangle: 73.2 × 63.2 (upstream's 4626.24 mm²).
    expectBox(v, inner.created!.curves, [-36.6, -31.6], [36.6, 31.6], 1e-9);
    expectBox(v, outer.created!.curves, [-37.8, -32.8], [37.8, 32.8], 1e-9);
    v.points.filter((p) => rect.created!.points.includes(p.id)).forEach((p, i) => expectClose(p.pos, before[i]!, 1e-12));
    // The ring between them is one region with a hole, as upstream's material ring.
    expect(v.report.status).toBe("ok");
    const reserved = v.offsets![1]!.roles!.map((r) => r.output);
    expect(reserved).toHaveLength(8);
    // Shallower again: the arcs come back under the ids they had, radius 0.5.
    must(ops.amend(inner.feature, { distance: 0.5 }, meta(ops, "0.5 in")));
    v = view(ops);
    expect(v.offsets![1]!.outputs).toEqual(reserved);
    for (const id of arcsOf(v, reserved)) {
      const c = curveOf(v, id) as { center: string; start: string };
      expect(Math.hypot(at(v, c.start)[0] - at(v, c.center)[0], at(v, c.start)[1] - at(v, c.center)[1])).toBeCloseTo(0.5, 9);
    }
    // And deep again: retired, the same four lines.
    must(ops.amend(inner.feature, { distance: 1.4 }, meta(ops, "1.4 in again")));
    expect(view(ops).offsets![1]!.outputs).toEqual(inner.created!.curves);
    must(ops.undo(meta(ops, "back to 0.5")));
    expect(view(ops).offsets![1]!.outputs).toEqual(reserved);
  });

  // Value: protects=upstream offset_with_construction_makes_construction_curves_that_stay_after_a_distance_change
  // (ff0fabc675, #29333): `construction` makes every copy construction, on both sides, so it adds no profile, and they
  // stay so when the distance changes, a corner arc that comes back included; without it, and once an amend turns it off,
  // they are normal; fails_when=a rebuilt copy turns normal and closes a region of its own; why_new=solidcraft port at
  // 0b976da3; seam=none.
  it("makes construction copies that stay construction when the offset is rebuilt", () => {
    const { ops, rect } = rounded(1);
    const areas = () => view(ops).profiles.length;
    const made = () => view(ops).offsets!.flatMap((o) => o.outputs.map((id) => curveOf(view(ops), id).construction));
    const o = must(ops.sketch.offset({ curves: [rect.created!.curves[0]!], distance: 1.4, side: [0, 0], construction: true }, meta(ops, "a guide 1.4 in")));
    expect([made(), areas()]).toEqual([Array(4).fill(true), 1]);
    must(ops.amend(o.feature, { distance: 0.5 }, meta(ops, "0.5 in: the corners come back")));
    expect([made(), areas()]).toEqual([Array(8).fill(true), 1]);
    // The outline stays normal (its ninth curve is the rounded rectangle's own construction diagonal).
    expect(rect.created!.curves.slice(0, 8).some((id) => curveOf(view(ops), id).construction)).toBe(false);
    must(ops.amend(o.feature, { construction: false }, meta(ops, "drawn plain")));
    expect(made()).toEqual(Array(8).fill(false));
    expect(areas()).toBe(2);
    // Read back from the file, a corner arc still knows.
    must(ops.amend(o.feature, { construction: true, distance: 1.4 }, meta(ops, "a guide again")));
    const again = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => JSON.parse(JSON.stringify(e.entry))));
    must(again.amend(o.feature, { distance: 0.5 }, meta(again, "0.5 in")));
    expect(view(again).offsets!.flatMap((x) => x.outputs.map((id) => curveOf(view(again), id).construction))).toEqual(Array(8).fill(true));

    const both = open();
    must(both.sketch.rectangleTwoPoint({ p0: [-10, -10], p1: [10, 10] }, meta(both, "a square")));
    const two = must(both.sketch.offset({ curves: ["l1"], distance: 2, distance2: 3, construction: true }, meta(both, "both sides")));
    expect(two.created!.curves).toHaveLength(8);
    expect(two.created!.curves.every((id) => curveOf(view(both), id).construction)).toBe(true);
    expect(view(both).profiles).toHaveLength(1);
  });

  it("refuses an offset that leaves no region, and releases the copy before a trim (b7368420c, #19109)", () => {
    const { ops, rect } = rounded(1);
    expect(ops.sketch.offset({ curves: [rect.created!.curves[0]!], distance: 40, side: [0, 0] }, meta(ops, "too deep")).ok).toBe(false);
    const inner = must(ops.sketch.offset({ curves: [rect.created!.curves[0]!], distance: 2, side: [0, 0] }, meta(ops, "2 in")));
    must(ops.sketch.line({ points: [[0, -40], [0, 40]] }, meta(ops, "a cutter")));
    must(ops.sketch.trim({ curve: inner.created!.curves[0]!, at: [10, -31] }, meta(ops, "cut the copy")));
    expect(view(ops).offsets ?? []).toHaveLength(0);
    expect(view(ops).report.status).toBe("ok");
  });
});

// Value: protects=upstream #43338 (ef851d31f8, #29482): the copy of a rounded outline follows an outline that got a corner
// as any other offset does, under the ids it had, and is the rounded copy again once the outline is; fails_when=the refresh
// refuses an outline that is no longer convex and tangent at every corner, a corner as slight as a solve leaves is missed,
// or a retired arc's id is lost; why_new=solidcraft port at ca999a7d; seam=refreshOffsets, then sketch.drag and amend;
// no_claim=offset_sliding_ends (what a release holds there: NuoCAD sets a rounded outline's copy free as it stands).
describe("a rounded outline's offset when the outline gets a corner (convex_offset_follows_an_outline_that_got_a_corner)", () => {
  type Model = import("../src/sketch/model.js").SketchModel;
  /** Upstream's rounded(r), offset 1.4 mm inside, as a model. */
  function model(r: number): Model {
    const ops = open();
    must(ops.sketch.rectangleRounded({ p0: [-37 - r, -32 - r], p1: [37 + r, 32 + r], radius: r }, meta(ops, "a rounded rectangle")));
    must(ops.sketch.offset({ curves: ["l1"], distance: 1.4, side: [0, 0] }, meta(ops, "1.4 in")));
    const v = view(ops);
    return structuredClone({ points: v.points, curves: v.curves, constraints: v.constraints, counters: {}, offsets: v.offsets }) as unknown as Model;
  }
  const pos = (m: Model, id: string) => m.points.find((p) => p.id === id)!.pos;
  const line = (m: Model, id: string) => m.curves.find((c) => c.id === id) as { start: string; end: string };
  /** The area the copies enclose, walked anticlockwise: the polygon through their ends and each arc's segment. */
  const area = (m: Model) => {
    const o = m.offsets![0]!, live = o.roles!.filter((r) => !r.retired), ends = live.map((r) => pos(m, r.start));
    const polygon = ends.reduce((a, p, i) => a + p[0] * ends[(i + 1) % ends.length]![1] - p[1] * ends[(i + 1) % ends.length]![0], 0) / 2;
    return live.reduce((a, role) => {
      const c = m.curves.find((x) => x.id === role.output)!;
      if (c.type !== "arc") return a;
      const ctr = pos(m, c.center), s = pos(m, c.start), e = pos(m, c.end), r = dist(ctr, s);
      const sweep = (Math.atan2(e[1] - ctr[1], e[0] - ctr[0]) - Math.atan2(s[1] - ctr[1], s[0] - ctr[0]) + 4 * Math.PI) % (2 * Math.PI);
      return a + (r * r * (sweep - Math.sin(sweep))) / 2;
    }, polygon);
  };

  // At 5e-7 rad the outline still counts as tangent, but its copies' ends lie 7e-7 mm apart (d1833fb91f, #38002); where
  // arcs are left out, the corner is taken as tangent there.
  for (const angle of [5e-7, 2e-6, 1e-5, 1e-3, 0.2]) {
    for (const [radius, curves] of [[2, 8], [1, 4]] as const) {
      it(`follows a right side that leans ${angle} rad off its R${radius} corner, with ${curves} curves, and is rounded again after`, () => {
        const m = model(radius), o = m.offsets![0]!, made = [...o.outputs];
        expect(made).toHaveLength(curves);
        const before = area(m);
        // The right side starts where the arc about (37, -32) ends, which now is `angle` early.
        m.points.find((p) => p.id === line(m, "l2").start)!.pos = [37 + radius * Math.cos(-angle), -32 + radius * Math.sin(-angle)];
        offsetModule.refreshOffsets(m);
        expect(o.outputs).toEqual(made);
        for (const [i, s] of o.sources.entries()) {
          const role = o.roles![i]!;
          if (role.kind !== "line") continue;
          const src = line(m, s.curve), out = line(m, role.output);
          const [a, b] = s.forward ? [pos(m, src.start), pos(m, src.end)] : [pos(m, src.end), pos(m, src.start)];
          for (const q of [pos(m, out.start), pos(m, out.end)]) expect(((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0])) / dist(a, b)).toBeCloseTo(o.distance, 9);
        }
        expect(area(m)).toBeLessThan(before + 1e-8);
        expect(area(m)).toBeGreaterThan(before - 2 * 32);
        const settled = JSON.stringify(m);
        expect(offsetModule.refreshOffsets(m)).toBe(false);
        expect(JSON.stringify(m)).toBe(settled);
        // Rounded again, with room for every arc: all eight, under their own ids.
        const round = model(2);
        for (const c of ["l1", "l2", "l3", "l4", "a1", "a2", "a3", "a4"]) {
          const from = round.curves.find((x) => x.id === c) as unknown as Record<string, string>;
          for (const k of ["start", "end", "center"]) if (from[k]) m.points.find((p) => p.id === from[k])!.pos = pos(round, from[k]);
        }
        offsetModule.refreshOffsets(m);
        expect(o.outputs).toEqual(o.roles!.map((r) => r.output));
        expect(o.outputs).toHaveLength(8);
      });
    }
  }

  it("refuses a corner beside an arc the offset had left out once the arc has room for a copy", () => {
    const m = model(1), arc = m.curves.find((c) => c.id === "a2") as { center: string; start: string; end: string };
    // Its radius 2 mm, the copy 1.4 mm inside, and the bottom side no longer level.
    m.points.find((p) => p.id === arc.center)!.pos = [36, -31];
    m.points.find((p) => p.id === line(m, "l1").start)!.pos = [-37, -33.5];
    expect(() => offsetModule.refreshOffsets(m)).toThrow("an arc this offset left out has room for a copy now: delete the offset and make it again to follow the whole outline");
  });

  /** An R6 rounded rectangle offset 4 mm outside, its bottom side let go of the lower left corner arc, and that arc's other
   *  end dragged: the bottom side leaves the arc at an angle. */
  function dragged(): { ops: PilotCadOps; made: readonly string[]; offset: string } {
    const ops = open();
    must(ops.sketch.rectangleRounded({ p0: [-39, -34], p1: [39, 34], radius: 6 }, meta(ops, "a rounded rectangle")));
    const o = must(ops.sketch.offset({ curves: ["l1"], distance: 4, side: [90, 90] }, meta(ops, "4 out")));
    const free = view(ops).constraints.filter(({ kind: k }) => (k.kind === "vertical" && k.curve === "l2") || (k.kind === "tangent" && k.a === "l1" && k.b === "a1")).map((c) => c.id);
    expect(free).toHaveLength(2);
    must(ops.sketch.delete({ entities: free }, meta(ops, "let a corner go")));
    expect(must(ops.sketch.drag({ entity: "p6", to: [-38.6, -27.6] }, meta(ops, "the corner in"))).dragged!.reached).toBe(1);
    return { ops, made: o.created!.curves, offset: o.feature };
  }
  /** How far the ends of each copy of a line lie from it. */
  const gaps = (ops: PilotCadOps): number[] => {
    const v = view(ops), o = v.offsets![0]!;
    return o.sources.flatMap((s, i) => {
      const src = curveOf(v, s.curve), out = curveOf(v, o.roles![i]!.output);
      if (src.type !== "line" || out.type !== "line") return [];
      const a = at(v, src.start), b = at(v, src.end);
      return [out.start, out.end].map((p) => Math.abs((b[0] - a[0]) * (at(v, p)[1] - a[1]) - (b[1] - a[1]) * (at(v, p)[0] - a[0])) / dist(a, b));
    });
  };
  const reopened = (ops: PilotCadOps, without?: string) => PilotCadOps.fromEntries(kernel, solver, ops.entries().map(({ entry }) => {
    const e = JSON.parse(JSON.stringify(entry)) as typeof entry & { decided?: Record<string, unknown> };
    if (without && e.decided) delete e.decided[without];
    return e;
  }));

  it("takes the drag that makes the corner, a new distance after it, undo and a reopened log", () => {
    const { ops, made, offset } = dragged();
    expect(view(ops).report.status).toBe("ok");
    expect(view(ops).offsets![0]!.outputs).toEqual(made);
    expectClose(gaps(ops), Array(8).fill(4), 1e-9);
    // The drag that made the corner is a step before the amend's re-run of what follows the offset.
    must(ops.amend(offset, { distance: 3 }, meta(ops, "3 out")));
    expect(view(ops).report.status).toBe("ok");
    expect(view(ops).offsets![0]!.outputs).toEqual(made);
    expectClose(gaps(ops), Array(8).fill(3), 1e-9);
    expect(view(reopened(ops)).points).toEqual(view(ops).points);
    must(ops.undo(meta(ops, "4 out again")));
    expectClose(gaps(ops), Array(8).fill(4), 1e-9);
  });

  it("replays a drag landed before that, without the mark, to where the refused corner stopped it", () => {
    const { ops } = dragged(), old = reopened(ops, "corners");
    // What NuoCAD recorded before: the drag reached 0.18 of its way, the outline still rounded all the way round.
    expectClose(at(view(old), "p6"), [-38.9265625, -27.9265625], 1e-9);
    expect(view(old).report.status).toBe("ok");
    // An edit from now on follows the corner there too.
    must(old.sketch.drag({ entity: "p6", to: [-38.6, -27.6] }, meta(old, "the rest of the way")));
    expectClose(at(view(old), "p6"), [-38.6, -27.6], 1e-9);
    expectClose(gaps(old), Array(8).fill(4), 1e-9);
  });

  it("replays an offset landed before that, without the mark, as refused where an earlier edit made the corner", () => {
    const ops = open();
    must(ops.sketch.rectangleRounded({ p0: [-39, -34], p1: [39, 34], radius: 6 }, meta(ops, "a rounded rectangle")));
    const free = view(ops).constraints.filter(({ kind: k }) => (k.kind === "vertical" && k.curve === "l2") || (k.kind === "tangent" && k.a === "l1" && k.b === "a1")).map((c) => c.id);
    must(ops.sketch.delete({ entities: free }, meta(ops, "let a corner go")));
    // Held where it is, so the outline is still rounded all round when it is offset.
    const height = must(ops.sketch.dimension({ entities: ["origin", "p6"], type: "distance_y", value: 28 }, meta(ops, "the arc's end stays")));
    const offset = must(ops.sketch.offset({ curves: ["l1"], distance: 4, side: [100, 100] }, meta(ops, "4 out")));
    const statusOf = (o: PilotCadOps) => o.getState().steps.find((x) => x.stepId === offset.feature)!.status;
    expect(view(ops).offsets![0]!.roles).toBeDefined();
    must(ops.amend(height.feature, { value: 27.6 }, meta(ops, "a corner")));
    expect(statusOf(ops)).toBe("ok");
    expect(statusOf(reopened(ops))).toBe("ok");
    expect(statusOf(reopened(ops, "corners"))).toBe("failed");
  });
});

describe("pre-landing review fixes", () => {
  // Value: protects=an offset's dimension cannot be made a reference; fails_when=toggle_driven accepts offset_distance and
  // the sketch never solves again; why_new=the review's QA probe found it; seam=none; no_claim=none beyond protects
  it("refuses making an offset's dimension driven, leaving the sketch solved", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    const o = must(ops.sketch.offset({ curves: ["l1"], distance: 2, side: [-5, -5] }, meta(ops, "2 mm out")));
    const r = ops.sketch.toggleDriven({ constraint: o.sides![0]!.dimension! }, meta(ops, "a reference?"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.what).toContain("always drives its copies");
    expect(view(ops).report.status).toBe("ok");
  });

  // Value: protects=an offset of another offset's copy follows it in the same solve; fails_when=one refresh pass plans the
  // second copy from the first copy's old place; why_new=red team probe; seam=none; no_claim=none beyond protects
  it("moves an offset of an offset's copy in the same solve", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    must(ops.sketch.constraintFix({ entity: "p1" }, meta(ops, "hold a corner")));
    const o1 = must(ops.sketch.offset({ curves: ["l1"], distance: 2, side: [-5, -5] }, meta(ops, "2 out")));
    const o2 = must(ops.sketch.offset({ curves: [o1.created!.curves[0]!], distance: 2, side: [-10, -10] }, meta(ops, "2 more")));
    must(ops.sketch.dimension({ entities: ["l1"], type: "length", value: 50 }, meta(ops, "wider")));
    expect(view(ops).report.status).toBe("ok");
    expectBox(view(ops), o2.created!.curves, [-4, -4], [54, 34], 1e-7);
  });

  // Value: protects=geometry tied to a copy by a coincident follows it when the source moves; fails_when=the solve is not
  // repeated after the copies move; why_new=testing specialist; seam=none; no_claim=none beyond protects
  it("solves geometry tied to a copy again after the copy moves", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    must(ops.sketch.constraintFix({ entity: "p1" }, meta(ops, "hold a corner")));
    must(ops.sketch.offset({ curves: ["l1"], distance: 2, side: [-5, -5] }, meta(ops, "2 out")));
    const tail = must(ops.sketch.line({ points: [[42, 32], [60, 40]] }, meta(ops, "a line from the copy's corner")));
    expect(tail.created!.constraints.length).toBeGreaterThan(0); // tied by a coincident, not sharing the point
    must(ops.sketch.dimension({ entities: ["l1"], type: "length", value: 50 }, meta(ops, "wider")));
    const v = view(ops), l = curveOf(v, tail.created!.curves[0]!) as { start: string };
    expect(v.report.status).toBe("ok");
    expectClose(at(v, l.start), [52, 32], 1e-7);
  });

  // Value: protects=copies show determined only when their sources are; fails_when=the solver's held copy points read as
  // determined; why_new=testing specialist; seam=none; no_claim=the UI's colours
  it("counts copies determined only when their sources are", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle on the origin")));
    const o = must(ops.sketch.offset({ curves: ["l1"], distance: 2, side: [-5, -5] }, meta(ops, "2 out")));
    expect(view(ops).determined?.curves.some((c) => o.created!.curves.includes(c)) ?? false).toBe(false);
    must(ops.sketch.dimension({ entities: ["l1"], type: "length", value: 40 }, meta(ops, "40 wide")));
    must(ops.sketch.dimension({ entities: ["l2"], type: "length", value: 30 }, meta(ops, "30 high")));
    expect(view(ops).report.dof).toBe(0);
    expect(o.created!.curves.every((c) => view(ops).determined!.curves.includes(c))).toBe(true);
  });

  // Value: protects=a re-run amend keeps a rounded outline's retired corner ids reserved; fails_when=the counter is reset
  // below them and a later arc takes one; why_new=red team probe; seam=none; no_claim=none beyond protects
  it("keeps retired corner arcs' ids reserved across an amend that runs the offset again", () => {
    const ops = open();
    must(ops.sketch.rectangleRounded({ p0: [-38, -33], p1: [38, 33], radius: 1 }, meta(ops, "rounded")));
    const inner = must(ops.sketch.offset({ curves: ["l1"], distance: 1.4, side: [0, 0] }, meta(ops, "1.4 in")));
    must(ops.amend(inner.feature, { side: [1, 1] }, meta(ops, "another side point: runs again")));
    const reserved = view(ops).offsets![0]!.roles!.map((r) => r.output);
    const arc = must(ops.sketch.arcCenterPoint({ center: [100, 0], start: [105, 0], end: [100, 5] }, meta(ops, "an arc of mine")));
    expect(reserved).not.toContain(arc.created!.curves[0]);
    const back = must(ops.amend(inner.feature, { distance: 0.5 }, meta(ops, "0.5 in: corners back")));
    expect(back.warnings).toEqual([]);
    expect(view(ops).curves.some((c) => c.id === arc.created!.curves[0])).toBe(true);
  });

  // Value: protects=Trim cannot take a whole source of an offset away; fails_when=trim lands and the offset points at a gone
  // curve; why_new=red team probe; seam=none; no_claim=none beyond protects
  it("refuses a trim that takes a whole offset source away", () => {
    const ops = open();
    must(ops.sketch.slotCenterToCenter({ p0: [0, 0], p1: [20, 0], width: 6 }, meta(ops, "a slot")));
    const line = view(ops).curves.find((c) => c.type === "line" && !c.construction)!.id;
    must(ops.sketch.offset({ curves: [line], distance: 1, side: [10, 20] }, meta(ops, "1 out")));
    const ends = curveOf(view(ops), line) as { start: string; end: string };
    const mid = [(at(view(ops), ends.start)[0] + at(view(ops), ends.end)[0]) / 2, at(view(ops), ends.start)[1]] as [number, number];
    const r = ops.sketch.trim({ curve: line, at: mid }, meta(ops, "the whole side"));
    expect(r.ok).toBe(false);
    expect(view(ops).report.status).toBe("ok");
  });

  // Value: protects=a source change that would retire a corner arc whose centre a constraint names is held back, the arc
  // and its centre kept, and the refresh names why; fails_when=the retire check reads only the arc curve's references
  // (the drag alone would still be held, by the next solve failing on the removed centre); why_new=red team probe, the
  // refresh assertion /code-review round 2; seam=refreshOffsets on the sketch's model; no_claim=an amend of an earlier
  // step replays before later steps exist (their failure is reported then)
  it("holds back a drag that would retire a corner arc whose centre a dimension measures", async () => {
    const ops = open();
    must(ops.sketch.rectangleRounded({ p0: [-38, -33], p1: [38, 33], radius: 3 }, meta(ops, "rounded")));
    const inner = must(ops.sketch.offset({ curves: ["l1"], distance: 1, side: [0, 0] }, meta(ops, "1 in")));
    const roles = view(ops).offsets![0]!.roles!;
    const k = roles.findIndex((r) => r.kind === "arc");
    const copyArc = roles[k]!.output, source = view(ops).offsets![0]!.sources[k]!.curve;
    const pt = must(ops.sketch.point({ point: [80, 0] }, meta(ops, "a point")));
    must(ops.sketch.dimension({ entities: [pt.created!.points[0]!, `${copyArc}.center`], value: 50 }, meta(ops, "50 from the corner")));
    const radiusDim = view(ops).constraints.find((c) => c.kind.kind === "radius")!.id;
    must(ops.sketch.delete({ entities: [radiusDim] }, meta(ops, "free the corner radius")));
    const src = curveOf(view(ops), source) as { center: string; start: string; end: string };
    const c = at(view(ops), src.center), a = at(view(ops), src.start), b = at(view(ops), src.end);
    const mid: [number, number] = [c[0] + ((a[0] + b[0]) / 2 - c[0]) * 1.4142, c[1] + ((a[1] + b[1]) / 2 - c[1]) * 1.4142];
    ops.sketch.drag({ entity: source, from: mid, to: [c[0] + (mid[0] - c[0]) * 0.1, c[1] + (mid[1] - c[1]) * 0.1] }, meta(ops, "shrink the corner"));
    const v = view(ops), s2 = curveOf(v, source) as { center: string; start: string };
    expect(v.points.some((p) => p.id === `${copyArc}.center`)).toBe(true);
    expect(v.curves.some((x) => x.id === copyArc)).toBe(true);
    expect(Math.hypot(at(v, s2.start)[0] - at(v, s2.center)[0], at(v, s2.start)[1] - at(v, s2.center)[1])).toBeGreaterThan(1);
    expect(inner.created!.curves).toContain(copyArc);
    // The refresh itself refuses: deeper than the corners, every arc would retire, the measured one with them.
    const { refreshOffsets } = await import("../src/sketch/offset.js");
    const m = structuredClone({ points: v.points, curves: v.curves, constraints: v.constraints, counters: {}, offsets: v.offsets }) as unknown as import("../src/sketch/model.js").SketchModel;
    (m.constraints.find((x) => x.kind.kind === "offset_distance")!.kind as { value: number }).value = 3.5;
    expect(() => refreshOffsets(m)).toThrow(`corner arc ${copyArc} would vanish, and a constraint holds it or its centre`);
  });
});

describe("pre-landing review fixes, pass 2", () => {
  // Value: protects=corner arcs revived by an amend that runs the offset again keep their own centre ids; fails_when=a
  // revived arc takes its role id but a fresh centre id another arc's centre id later collides with; why_new=pass-2
  // specialist probe; seam=none; no_claim=none beyond protects
  it("brings retired corner arcs back with their own centre ids when an amend runs the offset again", () => {
    const ops = open();
    must(ops.sketch.rectangleRounded({ p0: [-38, -33], p1: [38, 33], radius: 1 }, meta(ops, "rounded")));
    const inner = must(ops.sketch.offset({ curves: ["l1"], distance: 1.4, side: [0, 0] }, meta(ops, "1.4 in")));
    must(ops.sketch.arcCenterPoint({ center: [100, 0], start: [105, 0], end: [100, 5] }, meta(ops, "an arc of mine")));
    must(ops.amend(inner.feature, { side: [1, 1], distance: 0.5 }, meta(ops, "another side point, 0.5 in: runs again")));
    const v = view(ops);
    for (const c of v.curves) if (c.type === "arc") expect(c.center).toBe(`${c.id}.center`);
  });

  // Value: protects=a Trim drag skips a crossing that would take an offset source away whole, trimming the rest;
  // fails_when=the orphan check refuses the whole path, or lets the crossing through; why_new=pass-2 red team;
  // seam=none; no_claim=the UI preview (it runs the same trimAlong)
  it("skips a path crossing that would take a whole offset source away, trimming the others", () => {
    const ops = open();
    must(ops.sketch.slotCenterToCenter({ p0: [0, 0], p1: [20, 0], width: 6 }, meta(ops, "a slot")));
    const v0 = view(ops);
    const line = v0.curves.find((c) => c.type === "line" && !c.construction)!.id;
    must(ops.sketch.offset({ curves: [line], distance: 1, side: [10, 20] }, meta(ops, "1 out")));
    const ends = curveOf(view(ops), line) as { start: string; end: string };
    const y = at(view(ops), ends.start)[1];
    // A free line inside the slot between the side and its construction centre line, and a path from just outside the
    // side across it to that line (stopping short of the centre line).
    const free = must(ops.sketch.line({ points: [[5, y / 2], [15, y / 2]] }, meta(ops, "a free line inside"))).created!.curves[0]!;
    const r = must(ops.sketch.trimPath({ points: [[10, y * 7 / 6], [10, y / 3]] }, meta(ops, "across both")));
    expect(r.trimmed).toEqual([{ deleted: free }]);
    expect(r.skipped!.some((w) => w.includes("would remove"))).toBe(true);
    expect(view(ops).curves.some((c) => c.id === line)).toBe(true);
    expect(view(ops).report.status).toBe("ok");
  });
});

describe("pre-landing review fixes, the granted round", () => {
  // Value: protects=an amended distance cannot take a copy past the 1 km modelling range; fails_when=refresh writes the
  // copy wherever the distance puts it; why_new=codex adversarial; seam=none; no_claim=none beyond protects
  it("refuses an amended distance that takes a copy out of the modelling range", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
    const o = must(ops.sketch.offset({ curves: ["c1"], distance: 2, side: [20, 0] }, meta(ops, "2 out")));
    const r = ops.amend(o.feature, { distance: 999_995 }, meta(ops, "far out"));
    const c = view(ops).curves.find((x) => x.id === o.created!.curves[0]);
    expect(!r.ok || r.value.evaluation.status === "failed" || c === undefined || (c.type === "circle" && c.r <= 1e6)).toBe(true);
    if (c?.type === "circle") expect(c.r).toBeLessThanOrEqual(1e6);
  });

  // Value: protects=a solve whose copies keep moving after the last round fails instead of reporting stale copies;
  // fails_when=the loop returns ok after its last re-solve without rebuilding the copies; why_new=codex adversarial;
  // seam=none (solveFollowingSources is the solver's own entry, given a solve that never settles); no_claim=the solver itself
  it("fails a solve whose copies never settle rather than report copies their source has left", async () => {
    const { addConstraint, addLine, addPoint, emptySketch } = await import("../src/sketch/model.js");
    const { applyOffset, solveFollowingSources } = await import("../src/sketch/offset.js");
    const m = emptySketch();
    const l = addLine(m, addPoint(m, [0, 0]).id, addPoint(m, [10, 0]).id);
    applyOffset(m, { curves: [l.id], distance: 2 });
    const copy = m.offsets![0]!.outputs[0]!;
    const tail = addLine(m, addPoint(m, [0, 2]).id, addPoint(m, [-5, 2]).id);
    addConstraint(m, { kind: "coincident", a: (m.curves.find((c) => c.id === copy) as { start: string }).start, b: tail.start });
    // A solve that always nudges the source: the copy moves after every round.
    let calls = 0;
    const r = solveFollowingSources(m, {}, (mm) => {
      calls++;
      const p = mm.points.find((q) => q.id === l.start)!;
      p.pos = [p.pos[0] + 1, p.pos[1]];
      return { status: "ok", dof: 0, redundant: [], conflicting: [], solver: "fake" };
    });
    expect(r.status).toBe("failed");
    expect(calls).toBeGreaterThan(1);
    expect(m.points.find((q) => q.id === l.start)!.pos).toEqual([0, 0]); // positions restored
  });

  // Value: protects=an amend that runs a step again keeps a plain chain's copies' ids when a rounded outline in the same
  // step loses corner arcs; fails_when=plain copies are matched by position among all curves; why_new=native adversarial
  // probe; seam=none; no_claim=none beyond protects
  it("keeps a plain chain's copy ids when a rounded outline offset in the same step loses its corners", () => {
    const ops = open();
    must(ops.sketch.rectangleRounded({ p0: [-38, -33], p1: [38, 33], radius: 1 }, meta(ops, "rounded")));
    must(ops.sketch.line({ points: [[100, 0], [110, 5], [120, 0], [130, 5]] }, meta(ops, "a zigzag")));
    const zig = view(ops).curves.filter((c) => c.type === "line" && c.id >= "l5").map((c) => c.id).filter((id) => (curveOf(view(ops), id) as { start: string }).start.length > 0);
    const o = must(ops.sketch.offset({ curves: ["l1", zig.at(-1)!], distance: 0.5, side: [0, 0] }, meta(ops, "both")));
    const pairs = () => {
      const v = view(ops);
      return Object.fromEntries((v.offsets ?? []).filter((x) => !x.roles).flatMap((x) => x.sources.map((s, i) => [s.curve, x.outputs[i]])));
    };
    const before = pairs();
    expect(Object.keys(before).length).toBe(3);
    must(ops.amend(o.feature, { side: [1, 1], distance: 1.4 }, meta(ops, "deeper, runs again")));
    expect(pairs()).toEqual(before);
  });

  // Value: protects=a later change that would retire a corner arc another curve is drawn on is refused, the arc and the
  // curve kept; fails_when=the retire check reads constraints only and leaves the curve on a fixed orphan point;
  // why_new=native adversarial probe; seam=none; no_claim=an amend of an earlier step replays before the curve exists
  // (the curve's step is then reported unbuildable)
  it("refuses a later change that would retire a corner arc another curve is drawn on", () => {
    const ops = open();
    must(ops.sketch.rectangleRounded({ p0: [-38, -33], p1: [38, 33], radius: 3 }, meta(ops, "rounded")));
    must(ops.sketch.offset({ curves: ["l1"], distance: 1, side: [0, 0] }, meta(ops, "1 in")));
    const off = view(ops).offsets![0]!;
    const k = off.roles!.findIndex((r) => r.kind === "arc");
    const copyArc = off.roles![k]!.output, source = off.sources[k]!.curve;
    must(ops.sketch.line({ points: [`${copyArc}.center`, [80, 80]] }, meta(ops, "a line from the corner's centre")));
    const radiusDim = view(ops).constraints.find((c) => c.kind.kind === "radius")!.id;
    must(ops.sketch.delete({ entities: [radiusDim] }, meta(ops, "free the corner radius")));
    const r = ops.sketch.dimension({ entities: [source], type: "radius", value: 0.5 }, meta(ops, "a corner smaller than the offset"));
    expect(r.ok).toBe(false);
    const v = view(ops);
    expect(v.curves.some((c) => c.id === copyArc)).toBe(true);
    expect(v.points.find((p) => p.id === `${copyArc}.center`)?.fixed).toBe(true);
  });

  // Value: protects=an offset chain is bounded by MAX_OFFSET_CURVES however few curves are named; fails_when=one picked
  // curve walks thousands; why_new=codex adversarial; seam=none; no_claim=time taken
  it("refuses a chain longer than the offset bound", async () => {
    const { MAX_OFFSET_CURVES } = await import("../src/sketch/offset.js");
    const ops = open();
    const pts = Array.from({ length: MAX_OFFSET_CURVES + 2 }, (_, i) => [i, i % 2] as [number, number]);
    must(ops.sketch.line({ points: pts }, meta(ops, "a long zigzag")));
    const r = ops.sketch.offset({ curves: ["l1"], distance: 0.1 }, meta(ops, "the whole chain"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.what).toContain(`at most ${MAX_OFFSET_CURVES}`);
  });
});

describe("code-review fixes", () => {
  // Value: protects=Extend lengthens an offset's source in place and the copy follows; fails_when=the test solve's
  // every-other-point-stays check counts the copy following its source as a move and Extend draws a new line instead;
  // why_new=/code-review of the Offset branch; seam=none; no_claim=arcs (the same moveEndInPlace)
  it("extends an offset's source in place, its copy following", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a line")));
    must(ops.sketch.line({ points: [[20, -5], [20, 5]] }, meta(ops, "a cutter")));
    const o = must(ops.sketch.offset({ curves: ["l1"], distance: 2, chain: false }, meta(ops, "2 up")));
    const curves = view(ops).curves.length;
    must(ops.sketch.extend({ curve: "l1", at: [10, 0] }, meta(ops, "to the cutter")));
    const v = view(ops);
    expect(v.curves).toHaveLength(curves);
    const l1 = curveOf(v, "l1") as { start: string; end: string };
    expectClose(at(v, l1.end), [20, 0], 1e-9);
    const copy = curveOf(v, o.created!.curves[0]!) as { start: string; end: string };
    expectClose([...at(v, copy.start), ...at(v, copy.end)], [0, 2, 20, 2], 1e-9);
    expect(v.report.status).toBe("ok");
  });

  // Value: protects=an amend of a Two Sides offset whose two sizes are within the side-matching tolerance runs the step
  // again instead of giving both sides the new distance; fails_when=the equal-sizes guard and size() use different
  // tolerances; why_new=/code-review of the Offset branch; seam=offsetValueEdit; no_claim=the rerun itself
  it("runs a Two Sides offset again when its two sizes are too close to tell apart", async () => {
    const { offsetValueEdit } = await import("../src/sketch/offset.js");
    const d = { constraints: [], offsets: [{ sources: [{ curve: "l1", forward: true }], outputs: ["l2"], distance: 2, closed: false }, { sources: [{ curve: "l1", forward: true }], outputs: ["l3"], distance: -2.0000000005, closed: false }] };
    expect(offsetValueEdit(d, { distance: 2, distance2: 2.0000000005 }, { distance: 3, distance2: 2.0000000005 })).toBeUndefined();
    expect(offsetValueEdit(d, { distance: 2, distance2: 2.0000000005 }, { distance: 3, distance2: 3 })?.offsets.map((o) => o.distance)).toEqual([3, -3]);
  });

  // Value: protects=a solve whose later round fails takes back the corner arcs an earlier round's refresh retired, with the
  // positions; fails_when=the failure restores positions only and leaves the arcs out of the sketch and their neighbouring
  // lines apart; why_new=/code-review of the Offset branch; seam=solveFollowingSources given a solve that fails its second
  // round; no_claim=the solver itself
  it("takes back retired corner arcs when a later round of the solve fails", async () => {
    const { addConstraint, addLine, addPoint } = await import("../src/sketch/model.js");
    const { solveFollowingSources } = await import("../src/sketch/offset.js");
    const ops = open();
    must(ops.sketch.rectangleRounded({ p0: [-40, -35], p1: [40, 35], radius: 3 }, meta(ops, "rounded")));
    must(ops.sketch.offset({ curves: ["l1"], distance: 1, side: [0, 0] }, meta(ops, "1 in")));
    const v = view(ops);
    const m = structuredClone({ points: v.points, curves: v.curves, constraints: v.constraints, counters: {}, offsets: v.offsets }) as unknown as import("../src/sketch/model.js").SketchModel;
    const off = m.offsets![0]!;
    const copyLine = off.roles!.find((r) => r.kind === "line")!.output;
    // Geometry tied to the copy, so the solve goes another round once the copy has moved.
    const tail = addLine(m, addPoint(m, [100, 100]).id, addPoint(m, [50, 50]).id);
    addConstraint(m, { kind: "point_on_curve", point: tail.end, curve: copyLine });
    const radius = m.constraints.find((c) => c.kind.kind === "radius")!;
    (radius.kind as { value: number }).value = 0.5; // the corners smaller than the offset: its arcs retire
    const before = { curves: m.curves.map((c) => c.id), points: m.points.map((p) => [p.id, p.pos]), outputs: [...off.outputs] };
    let calls = 0;
    const r = solveFollowingSources(m, {}, (mm) => {
      if (calls++ > 0) return { status: "failed", dof: -1, redundant: [], conflicting: [], solver: "fake" };
      // The first round solves for real, without following (the copies hold where they are).
      const held = mm.offsets;
      delete mm.offsets;
      const report = solver.solve(mm);
      mm.offsets = held!;
      return report;
    });
    expect(calls).toBe(2);
    expect(r.status).toBe("failed");
    expect(m.curves.map((c) => c.id)).toEqual(before.curves);
    expect(m.points.map((p) => [p.id, p.pos])).toEqual(before.points);
    expect(off.outputs).toEqual(before.outputs);
    expect(off.roles!.every((x) => !x.retired)).toBe(true);
  });

  // Value: protects=a new offset refreshes only itself: an older offset out of date (its last solve failed) is neither
  // moved nor allowed to fail the new one; fails_when=offsetSide refreshes every offset in the sketch; why_new=/code-review
  // of the Offset branch; seam=applyOffset on a model; no_claim=the recorded decision (sketchops)
  it("places a new offset without refreshing the others", async () => {
    const { addLine, addPoint, emptySketch } = await import("../src/sketch/model.js");
    const { applyOffset } = await import("../src/sketch/offset.js");
    const m = emptySketch();
    const l1 = addLine(m, addPoint(m, [0, 0]).id, addPoint(m, [10, 0]).id);
    const l2 = addLine(m, addPoint(m, [0, 20]).id, addPoint(m, [10, 20]).id);
    applyOffset(m, { curves: [l1.id], distance: 2 });
    const copy = m.curves.find((c) => c.id === m.offsets![0]!.outputs[0]) as { start: string; end: string };
    const was = [copy.start, copy.end].map((id) => m.points.find((p) => p.id === id)!.pos);
    // l1 shrunk to a point without a solve: refreshing its offset now throws.
    m.points.find((p) => p.id === l1.end)!.pos = [0, 0];
    const made = applyOffset(m, { curves: [l2.id], distance: 2 });
    expect(made).toHaveLength(1);
    expect([copy.start, copy.end].map((id) => m.points.find((p) => p.id === id)!.pos)).toEqual(was);
  });

  // Value: protects=the chain walk's endpoint index still joins ends ENDPOINT_JOIN apart that fall in neighbouring grid
  // cells, and keeps the walk's order; fails_when=the index looks up only an end's own cell; why_new=/code-review of the
  // Offset branch (chainOf filtered the whole pool at every step); seam=chainOf; no_claim=time taken
  it("joins chain ends within the join distance across grid cells", async () => {
    const { addLine, addPoint, emptySketch } = await import("../src/sketch/model.js");
    const { chainOf } = await import("../src/sketch/offset.js");
    const m = emptySketch();
    // 0.8e-4 apart, either side of x = 1e-4 (a cell edge), then a third line from a separate point near the second's end.
    const a = addLine(m, addPoint(m, [-10, 0]).id, addPoint(m, [0.7e-4, 0]).id);
    const b = addLine(m, addPoint(m, [1.5e-4, 0]).id, addPoint(m, [10, 10]).id);
    const c = addLine(m, addPoint(m, [10, 10 - 0.5e-4]).id, addPoint(m, [20, 0]).id);
    const noise = Array.from({ length: 50 }, (_, i) => addLine(m, addPoint(m, [100 + i, 50]).id, addPoint(m, [100 + i, 60]).id).id);
    const { order, closed } = chainOf(m, b.id, [...noise, a.id, b.id, c.id]);
    expect(closed).toBe(false);
    expect(order).toEqual([{ curve: a.id, forward: true }, { curve: b.id, forward: true }, { curve: c.id, forward: true }]);
  });
});

describe("code-review fixes, round 2", () => {
  /** A 76 × 66 rounded outline with corners of radius 3, its copy 1 in, the radius dimension deleted, and the drag that
   *  takes the first source corner arc to a tenth of its radius. */
  function shrinkCorner(ops: PilotCadOps) {
    const roles = view(ops).offsets![0]!.roles!;
    const k = roles.findIndex((r) => r.kind === "arc");
    const copyArc = roles[k]!.output, source = view(ops).offsets![0]!.sources[k]!.curve;
    const radiusDim = view(ops).constraints.find((c) => c.kind.kind === "radius")!.id;
    must(ops.sketch.delete({ entities: [radiusDim] }, meta(ops, "free the corner radius")));
    const src = curveOf(view(ops), source) as { center: string; start: string; end: string };
    const c = at(view(ops), src.center), a = at(view(ops), src.start), b = at(view(ops), src.end);
    const mid: [number, number] = [c[0] + ((a[0] + b[0]) / 2 - c[0]) * 1.4142, c[1] + ((a[1] + b[1]) / 2 - c[1]) * 1.4142];
    const r = ops.sketch.drag({ entity: source, from: mid, to: [c[0] + (mid[0] - c[0]) * 0.1, c[1] + (mid[1] - c[1]) * 0.1] }, meta(ops, "shrink the corner"));
    const s = curveOf(view(ops), source) as { center: string; start: string };
    return { r, copyArc, radius: dist(at(view(ops), s.start), at(view(ops), s.center)) };
  }

  // Value: protects=a drag that takes a source corner below the offset's depth retires the copy's corner arc and goes on;
  // fails_when=the drag's shrink guard reads the retired arc's missing radius as a shrink and undoes every such step;
  // why_new=/code-review round 2 (finding 1); seam=none; no_claim=the drag's frame count
  it("lets a drag retire a rounded copy's corner arc", () => {
    const ops = open();
    must(ops.sketch.rectangleRounded({ p0: [-38, -33], p1: [38, 33], radius: 3 }, meta(ops, "rounded")));
    must(ops.sketch.offset({ curves: ["l1"], distance: 1, side: [0, 0] }, meta(ops, "1 in")));
    const { r, copyArc, radius } = shrinkCorner(ops);
    expect(r.ok).toBe(true);
    expect(radius).toBeLessThan(1);
    expect(view(ops).curves.some((x) => x.id === copyArc)).toBe(false);
    expect(view(ops).offsets![0]!.roles!.filter((x) => x.retired)).toHaveLength(4);
    expect(view(ops).report.status).toBe("ok");
  });

  // Value: protects=an arc that starts on a copy's corner (the point shared, no constraint) is solved again once the copy
  // has moved, so it stays an arc; fails_when=only constraints count as geometry attached to a copy; why_new=/code-review
  // round 2 (finding 2); seam=none; no_claim=none beyond protects
  it("solves an arc drawn from a copy's corner again after the copy moves", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    must(ops.sketch.constraintFix({ entity: "p1" }, meta(ops, "hold a corner")));
    must(ops.sketch.offset({ curves: ["l1"], distance: 2, side: [-5, -5] }, meta(ops, "2 out")));
    const corner = view(ops).points.find((p) => dist(p.pos, [42, 32]) < 1e-9)!.id;
    const arc = must(ops.sketch.arcThreePoint({ start: corner, end: [42, 52], through: [52, 42] }, meta(ops, "an arc from the copy's corner")));
    expect(arc.created!.constraints).toEqual([]);
    const id = arc.created!.curves[0]!;
    expect((curveOf(view(ops), id) as { start: string; end: string }).start === corner || (curveOf(view(ops), id) as { end: string }).end === corner).toBe(true);
    must(ops.sketch.dimension({ entities: ["l1"], type: "length", value: 50 }, meta(ops, "wider")));
    const v = view(ops), c = curveOf(v, id) as { center: string; start: string; end: string };
    expect(v.report.status).toBe("ok");
    expectClose(at(v, corner), [52, 32], 1e-7);
    expect(Math.abs(dist(at(v, c.start), at(v, c.center)) - dist(at(v, c.end), at(v, c.center)))).toBeLessThan(1e-7);
  });

  // Value: protects=a released copy's corner that a line drawn from it shares is let go, so it can move again;
  // fails_when=unfixPoints keeps every point another curve uses fixed, with no constraint to show or delete;
  // why_new=/code-review round 2 (finding 3); seam=none; no_claim=none beyond protects
  it("lets go of a released copy's corner that a line drawn from it shares", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    const o = must(ops.sketch.offset({ curves: ["l1"], distance: 2, side: [-5, -5] }, meta(ops, "2 out")));
    const corner = view(ops).points.find((p) => dist(p.pos, [42, 32]) < 1e-9)!.id;
    const tail = must(ops.sketch.line({ points: [corner, [60, 40]] }, meta(ops, "a line from the copy's corner")));
    expect((curveOf(view(ops), tail.created!.curves[0]!) as { start: string }).start).toBe(corner);
    const away = o.created!.curves.find((id) => { const c = curveOf(view(ops), id) as { start: string; end: string }; return c.start !== corner && c.end !== corner; })!;
    must(ops.sketch.delete({ entities: [away] }, meta(ops, "delete a copy side: the offset goes")));
    expect(view(ops).offsets ?? []).toHaveLength(0);
    expect(view(ops).points.filter((p) => p.fixed && p.id !== "origin")).toEqual([]);
    must(ops.sketch.drag({ entity: corner, to: [45, 35] }, meta(ops, "the corner moves now")));
    expectClose(at(view(ops), corner), [45, 35], 1e-6);
  });

  // Value: protects=an amend that resends an offset's default keys (as an editor sends every field) is the value edit its
  // distance alone is: the copies keep their ids and the side they went; fails_when=the amend's defaults table reads an
  // offset's `direction` as extrude's "positive" or lacks `chain`, `flip`, `symmetric` and `instances`, so the step runs
  // again; why_new=/code-review round 2 (finding 4); seam=none; no_claim=keys that do change (decided afresh).
  it("takes an amend that resends the offset's default keys as a value edit", () => {
    const valueEdit = vi.mocked(offsetModule.offsetValueEdit);
    /** Whether an amend of a rectangle's 2 mm offset to 4 mm, with `more` sent too, was a value edit. */
    const editedInPlace = (more: Record<string, unknown>) => {
      const ops = open();
      must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
      const r = must(ops.sketch.offset({ curves: ["l1"], distance: 2, side: [20, -10] }, meta(ops, "2 mm out")));
      valueEdit.mockClear();
      must(ops.amend(r.feature, { distance: 4, ...more }, meta(ops, "4 mm out")));
      expectBox(view(ops), r.created!.curves, [-4, -4], [44, 34], 1e-7);
      return valueEdit.mock.results.some((x) => x.type === "return" && x.value !== undefined);
    };
    expect(editedInPlace({})).toBe(true);
    expect(editedInPlace({ direction: "one_side", chain: true, flip: false, symmetric: false, instances: 1 })).toBe(true);
    expect(editedInPlace({ side: [20, -11] })).toBe(false); // another side point: the step runs again
  });

  // Value: protects=a fillet named at an offset circle's centre gets the corner's own refusal, not the offset's;
  // fails_when=cornerCurves counts a curve whose centre is the point as meeting there; why_new=/code-review round 2
  // (finding 9); seam=none; no_claim=none beyond protects
  it("refuses a fillet at an offset circle's centre as no corner", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
    must(ops.sketch.offset({ curves: ["c1"], distance: 2, side: [20, 0] }, meta(ops, "2 out")));
    const centre = (curveOf(view(ops), "c1") as { center: string }).center;
    const r = ops.sketch.fillet({ point: centre, radius: 1 }, meta(ops, "a fillet at the centre"));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.what).not.toContain("is an offset");
      expect(r.error.what).toContain("the corner must join exactly two lines");
    }
  });

  // Value: protects=an amend's reply lists the sides the amended offset step made, whatever later steps did to them;
  // fails_when=the reply reads the sides off the sketch after the whole replay, where a later Trim released the offset
  // (`sides: []`); why_new=/code-review round 2 (finding 10); seam=none; no_claim=the sketch's own offsets list
  it("replies to an amend with the sides its step made, though a later trim released them", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    const o = must(ops.sketch.offset({ curves: ["l1"], distance: 2, side: [-5, -5] }, meta(ops, "2 out")));
    must(ops.sketch.line({ points: [[20, -10], [20, 5]] }, meta(ops, "a cutter")));
    must(ops.sketch.trim({ curve: o.created!.curves[0]!, at: [10, -2] }, meta(ops, "cut the copy: released")));
    expect(view(ops).offsets ?? []).toHaveLength(0);
    const a = must(ops.amend(o.feature, { distance: 3 }, meta(ops, "3 out")));
    expect(a.sides).toHaveLength(1);
    expect(Math.abs(a.sides![0]!.distance)).toBeCloseTo(3, 9);
    expect(a.sides![0]!.curves).toEqual(o.created!.curves);
    expect(a.sides![0]!.dimension).toBe(o.sides![0]!.dimension);
  });

  // Value: protects=offsets of splines and ellipses, and of a chain that runs into a spline, are refused naming the
  // free-form curve, changing nothing; fails_when=the chain walk or the refresh reads a spline or an ellipse as a circle
  // (crash or a wrong copy); why_new=splines and ellipses landed on main (#21) after Offset; seam=none; no_claim=offsets of
  // free-form curves themselves (freeform_offset.rs, not ported)
  it("refuses an offset of a spline, an ellipse, or a chain that runs into a spline", () => {
    const ops = open();
    const spline = must(ops.sketch.splineFitPoint({ points: [[0, 0], [10, 5], [20, 0]] }, meta(ops, "a spline"))).created!.curves[0]!;
    const ellipse = must(ops.sketch.ellipse({ center: [50, 0], major: [60, 0], minor_radius: 4 }, meta(ops, "an ellipse"))).created!.curves[0]!;
    const line = must(ops.sketch.line({ points: [[20, 0], [30, -10]] }, meta(ops, "a line from the spline's end"))).created!.curves[0]!;
    const before = JSON.stringify(view(ops).curves);
    for (const curves of [[spline], [ellipse], [line]]) {
      const r = ops.sketch.offset({ curves, distance: 1 }, meta(ops, `offset ${curves[0]}`));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.what).toContain("free-form");
    }
    expect(JSON.stringify(view(ops).curves)).toBe(before);
    // Chain off, the line alone is offset.
    must(ops.sketch.offset({ curves: [line], distance: 1, chain: false }, meta(ops, "the line alone")));
  });
});

describe("sketch.offset on a sketch moved to another plane", () => {
  // Value: protects=an offset of a projected face keeps its side when Redefine Sketch Plane turns the sketch over (onto the
  // plate's bottom face, or XY with flip): the projection is mirrored in the sketch's own coordinates, its loop walked the
  // other way round, and the copy stays inside the loop it was made inside; fails_when=the copy keeps its side of the walk
  // (x 3..37 becomes −3..43, the inner region 816 → 1200 mm²); why_new=the 2026-11-21 review of the merged sketch packages
  // (TODOS P1 "Redefine Sketch Plane × Offset × Project"); seam=sketchops applyDecision → offset.ts placeOffsets;
  // no_claim=open chains (no inside: they keep the side of their walk). Upstream has no test for it (its OffsetChain records
  // the walk-relative distance only); the values are the plate's: its 40 × 30 face 3 in is 34 × 24 = 816 mm², the ring
  // between them 1200 − 816 = 384 mm².
  const planes: [string, (step: string) => { plane: unknown; flip?: boolean }, (y: number) => number][] = [
    ["the plate's bottom face", (step) => ({ plane: { face: { step, role: "bottom" } } }), (y) => -y],
    ["XY turned over (flip: true)", () => ({ plane: "XY", flip: true }), (y) => -y],
    ["a parallel plane", () => ({ plane: { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }), (y) => y],
    ["the plate's top face", (step) => ({ plane: { face: { step, role: "top" } } }), (y) => y],
  ];
  for (const [name, where, mirror] of planes) {
    it(`keeps the copy of a projected face inside it, moved onto ${name}`, () => {
      const ops = new PilotCadOps(kernel, solver);
      const { extrude } = box(ops);
      const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
      const face = must(ops.sketch.project({ refs: [{ face: { step: extrude.feature, role: "top" } }] }, meta(ops, "the top face")));
      const made = must(ops.sketch.offset({ curves: face.created!.curves, distance: 3 }, meta(ops, "3 in"))).created!.curves;
      expectBox(view(ops), made, [3, 3], [37, 27]);
      const r = must(ops.sketch.redefine({ sketch: sk.feature, ...where(extrude.feature) }, meta(ops, "moved")));
      expect(r.warnings).toEqual([]);
      const v = ops.sketches().find((k) => k.stepId === sk.feature)!;
      expect(v.report.status).toBe("ok");
      const [y0, y1] = [mirror(3), mirror(27)].sort((a, b) => a - b);
      expectBox(v, made, [3, y0!], [37, y1!]);
      expectClose(v.profiles.map((p) => p.area).sort((a, b) => a - b), [384, 816], 1e-6);
    });
  }

  // Value: protects=the decision on TODOS "Offset of an open chain after a mirroring Redefine": an open chain has no
  // inside, and upstream's OffsetChain records only the walk-relative distance (crates/sketch/src/offset.rs at 578451de;
  // its redefine_sketch refreshes the projections and the offsets with no side kept), so a copy of one projected edge
  // keeps the side of its walk when Redefine turns the sketch over, as upstream's does, where a closed loop's copy keeps
  // its inside (keepSide, NuoCAD's); fails_when=keepSide starts turning open chains (a divergence from upstream);
  // why_new=that TODOS item; seam=offset.ts placeOffsets → keepSide; no_claim=upstream's own result, read not run.
  it("keeps an open chain's copy on the side of its walk, as upstream, when Redefine turns the sketch over", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops);
    const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const face = must(ops.sketch.project({ refs: [{ face: { step: extrude.feature, role: "top" } }] }, meta(ops, "the top face")));
    const edge = face.created!.curves[0]!;
    const made = must(ops.sketch.offset({ curves: [edge], distance: 3, chain: false }, meta(ops, "one edge, 3 to its left"))).created!.curves;
    /** The copy's start's signed distance to the left of its source's walk (start to end). */
    const left = (v: SketchView) => {
      const src = v.curves.find((c) => c.id === edge) as { start: string; end: string };
      const cp = v.curves.find((c) => c.id === made[0]) as { start: string };
      const [a, b, q] = [at(v, src.start), at(v, src.end), at(v, cp.start)];
      const u: Vec2 = [b[0] - a[0], b[1] - a[1]];
      return (u[0] * (q[1] - a[1]) - u[1] * (q[0] - a[0])) / Math.hypot(u[0], u[1]);
    };
    const before = left(view(ops));
    expect(Math.abs(before)).toBeCloseTo(3, 6);
    const src = view(ops).curves.find((c) => c.id === edge) as { start: string };
    const was = at(view(ops), src.start);
    must(ops.sketch.redefine({ sketch: sk.feature, plane: { face: { step: extrude.feature, role: "bottom" } } }, meta(ops, "onto the bottom face")));
    const v = ops.sketches().find((k) => k.stepId === sk.feature)!;
    expect(v.report.status).toBe("ok");
    // The sketch is turned over: the projected edge is mirrored (y → −y) in the sketch's own coordinates.
    expectClose([...at(v, src.start)], [was[0], -was[1]], 1e-6);
    expect(left(v)).toBeCloseTo(before, 6);
  });

  // Value: protects=a projected loop with arcs (stored anticlockwise, so a mirror swaps their ends) keeps its copy inside
  // too: a rounded rectangle (the convex outline's copy, whose corner arcs can retire) and a loop of three lines and an
  // arc; before, the turned plane was refused ("would over-constrain the sketch"); fails_when=the walk is not read again
  // (the arcs' copies swing outside or the step fails) or the copy arcs keep their ends (the corners tear);
  // why_new=found while fixing the case above; seam=offset.ts keepSide, rewalk; no_claim=none. Expected: the copy as it
  // was made, mirrored (y → −y), and the same regions (the rounded rectangle's 34 × 24 copy with radius 2 corners is
  // 816 − (4 − π)·4 = 812.566 mm²).
  const outlines: [string, (ops: PilotCadOps) => void][] = [
    ["a rounded rectangle", (ops) => void must(ops.sketch.rectangleRounded({ p0: [0, 0], p1: [40, 30], radius: 5 }, meta(ops, "the outline")))],
    ["three lines and an arc", (ops) => {
      must(ops.sketch.line({ points: [[0, 0], [40, 0], [40, 30]] }, meta(ops, "three sides")));
      must(ops.sketch.arcThreePoint({ start: [40, 30], through: [20, 40], end: [0, 30] }, meta(ops, "the top")));
      must(ops.sketch.line({ points: [[0, 30], [0, 0]] }, meta(ops, "the last side")));
    }],
  ];
  for (const [name, draw] of outlines) {
    it(`keeps the copy of ${name} projected inside it, on the plate's bottom face and XY turned over`, () => {
      for (const where of [(step: string) => ({ plane: { face: { step, role: "bottom" } } }), () => ({ plane: "XY", flip: true })]) {
        const ops = new PilotCadOps(kernel, solver);
        must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
        draw(ops);
        must(ops.sketch.finish({}, meta(ops, "done")));
        const extrude = must(ops.solid.extrude({ distance: 20, name: "Plate" }, meta(ops, "the plate")));
        const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
        const face = must(ops.sketch.project({ refs: [{ face: { step: extrude.feature, role: "top" } }] }, meta(ops, "the top face")));
        const made = must(ops.sketch.offset({ curves: [face.created!.curves[0]!], distance: 3 }, meta(ops, "3 in"))).created!;
        const was = view(ops);
        const areas = was.profiles.map((p) => p.area).sort((a, b) => a - b);
        if (name === "a rounded rectangle") expectClose(areas, [1200 - 816 - (4 - Math.PI) * 21, 816 - (4 - Math.PI) * 4], 1e-6);
        must(ops.sketch.redefine({ sketch: sk.feature, ...where(extrude.feature) }, meta(ops, "moved")));
        const v = ops.sketches().find((k) => k.stepId === sk.feature)!;
        expect(v.report.status).toBe("ok");
        for (const id of made.points) {
          const [x, y] = at(was, id);
          expectClose([...at(v, id)], [x, -y], 1e-6);
        }
        expectClose(v.profiles.map((p) => p.area).sort((a, b) => a - b), areas, 1e-6);
      }
    });
  }
});

// Value: protects=upstream #32535 (6c157cd66c, 694dad64cd, 241d58d2cc): an inward offset leaves out a short line its
// neighbours' copies overrun and joins them at their crossing, from any picked curve of the chain, and its refresh refuses
// once that line has room for a copy rather than draw across the corner; fails_when=withoutOverrunLines goes (the offset is
// refused as larger than the shape), a pick of the left-out line counts as unconsumed, or refuseRoomForLeftOut goes (the
// amend to 0.3 mm lands with the copy's corner outside the outline); why_new=NuoCAD refused this offset at b01cd951;
// seam=PilotCadOps sketch.offset and amend, refreshOffsets on the sketch's model; no_claim=open chains (upstream has no
// test of one either).
describe("an offset leaves out a short line its neighbours run over (offset_leaves_out_a_short_line_its_neighbours_run_over)", () => {
  /** Upstream's outline: a 62 × 48 rectangle with its top right corner cut off by 0.8 mm, l3 the 1.13 mm cut; not joined
   *  to the origin, so its corner there can be dragged as upstream's is. */
  function outline(): PilotCadOps {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [62, 0], [62, 47.2], [61.2, 48], [0, 48]], closed: true, connect: false }, meta(ops, "the cut rectangle")));
    expect(view(ops).curves.map((c) => c.id)).toEqual(["l1", "l2", "l3", "l4", "l5"]);
    return ops;
  }
  /** The copies' distinct corners, sorted. */
  const corners = (ops: PilotCadOps, made: readonly string[]): Vec2[] => {
    const v = view(ops), out: Vec2[] = [];
    for (const id of made) {
      const c = curveOf(v, id);
      if (c.type !== "line") throw new Error(`${id} is no line`);
      for (const p of [at(v, c.start), at(v, c.end)]) if (!out.some((q) => dist(p, q) < 1e-9)) out.push(p);
    }
    return out.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  };
  const want: Vec2[] = [[4.5, 4.5], [4.5, 43.5], [57.5, 4.5], [57.5, 43.5]];

  for (const pick of ["l1", "l3"]) {
    it(`offsets the rectangle 4.5 mm in as four lines meeting at (57.5, 43.5), picked by ${pick}`, () => {
      const ops = outline();
      const o = must(ops.sketch.offset({ curves: [pick], distance: 4.5, side: [47, 6], chain: true }, meta(ops, "4.5 in")));
      const made = o.created!.curves;
      expect(made).toHaveLength(4);
      const got = corners(ops, made);
      expect(got).toHaveLength(4);
      expectClose(got.flat(), want.flat(), 1e-9);
      // The cut is no source of the offset.
      expect(view(ops).offsets![0]!.sources.map((s) => s.curve)).not.toContain("l3");
      // The offset still follows its outline: the bottom side 2 mm lower takes the copy with it.
      must(ops.sketch.drag({ entity: "l1.start", from: [0, 0], to: [0, -2] }, meta(ops, "the bottom down")));
      expect(view(ops).report.status).toBe("ok");
    });
  }

  it("refuses an amend that gives the left-out line room for a copy, and takes one that leaves it run over (241d58d2cc)", () => {
    const ops = outline();
    const o = must(ops.sketch.offset({ curves: ["l1"], distance: 4.5, side: [47, 6], chain: true }, meta(ops, "4.5 in")));
    const made = o.created!.curves;
    const corner = () => corners(ops, made).some((p) => dist(p, [57.5, 43.5]) < 1e-9);
    // At 0.3 mm the cut's copy has room, and the sides' copies would meet at (61.7, 47.7), past the cut.
    const r = ops.amend(o.feature!, { distance: 0.3 }, meta(ops, "0.3 in"));
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toContain("a short line this offset left out has room for a copy now: delete the offset and make it again to follow the whole outline");
    expect(corner()).toBe(true);
    // 4 mm still runs the cut over: its copy would be 1.131 - 2 · 4 · tan 22.5° = -2.18 mm long.
    must(ops.amend(o.feature!, { distance: 4 }, meta(ops, "4 in")));
    expect(corner()).toBe(false);
    expectClose(corners(ops, made).flat(), [[4, 4], [4, 44], [58, 4], [58, 44]].flat(), 1e-9);
  });

  it("refuses a refresh once the left-out line is long enough for a copy (241d58d2cc)", async () => {
    const ops = outline();
    must(ops.sketch.offset({ curves: ["l1"], distance: 4.5, side: [47, 6], chain: true }, meta(ops, "4.5 in")));
    const v = view(ops);
    const { refreshOffsets } = await import("../src/sketch/offset.js");
    const m = structuredClone({ points: v.points, curves: v.curves, constraints: v.constraints, counters: {}, offsets: v.offsets }) as unknown as import("../src/sketch/model.js").SketchModel;
    const cut = m.curves.find((c) => c.id === "l3") as { start: string; end: string };
    const pt = (id: string) => m.points.find((p) => p.id === id)!;
    expectClose([...pt(cut.start).pos, ...pt(cut.end).pos], [62, 47.2, 61.2, 48], 1e-9);
    // With 10 mm legs, from (62, 38) to (52, 48), its copy is 14.142 - 2 · 4.5 · tan 22.5° = 10.41 mm long.
    pt(cut.start).pos = [62, 38];
    pt(cut.end).pos = [52, 48];
    expect(() => refreshOffsets(m)).toThrow("left out has room for a copy now");
  });

  it("keeps the cut's copy near enough, and refuses a distance the outline has no room for", () => {
    let ops = outline();
    expect(must(ops.sketch.offset({ curves: ["l1"], distance: 0.3, side: [47, 6], chain: true }, meta(ops, "0.3 in"))).created!.curves).toHaveLength(5);
    ops = outline();
    const r = ops.sketch.offset({ curves: ["l1"], distance: 30, side: [47, 6], chain: true }, meta(ops, "30 in"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.what).toContain("larger than the shape allows");
    expect(view(ops).curves).toHaveLength(5);
  });
});

// Value: protects=upstream #32863 (4ebc50896c, 5224cf3bf0): a driving dimension of an offset's own geometry (a copy
// side's length) moves the offset's sources, the copy staying one offset inside them, through an amend, undo and redo,
// a reference dimension turned driving, and the dimension deleted; a dimension that reads other geometry too (a free point
// to a copy side) moves that geometry and leaves the source as drawn; fails_when=solvedOffsets reads no dimension (the
// copy is held and the dimension refused as over-constraining) or reads every dimension on a copy (the point's dimension
// moves the rectangle); why_new=NuoCAD refused this dimension at b01cd951; seam=PilotCadOps sketch.dimension, amend,
// toggle_driven, delete; no_claim=two arcs meeting tangent (those copies stay held, see solvedOffset).
describe("an offset turns a fillet it uses up into a corner (offset_turns_a_fillet_it_uses_up_into_a_corner)", () => {
  const NO_ROOM = "an arc this offset left out has room for a copy now: delete the offset and make it again to follow the whole outline";
  /** Upstream's L, 60 × 40 with 20 mm legs, its inside corner rounded by the arc a1 of radius 3. */
  function outline(): PilotCadOps {
    const ops = open();
    must(ops.sketch.line({ points: [[20, 23], [20, 40], [0, 40], [0, 0], [60, 0], [60, 20], [23, 20]], connect: false }, meta(ops, "the L")));
    must(ops.sketch.arcCenterPoint({ center: [23, 23], start: [20, 23], end: [23, 20] }, meta(ops, "its round")));
    return ops;
  }
  const offset = (ops: PilotCadOps, distance: number, side: Vec2 = [50, 35], pick = "l1") => ops.sketch.offset({ curves: [pick], distance, side: [side[0], side[1]], chain: true }, meta(ops, "the offset"));
  /** How many of the copies end at `q`. */
  const meetAt = (ops: PilotCadOps, made: readonly string[], q: Vec2): number => {
    const v = view(ops);
    return made.filter((id) => {
      const c = curveOf(v, id);
      return (c.type === "line" || c.type === "arc") && [c.start, c.end].some((p) => dist(at(v, p), q) < 1e-9);
    }).length;
  };
  const reopened = (ops: PilotCadOps) => PilotCadOps.fromEntries(kernel, solver, JSON.parse(JSON.stringify(ops.entries().map(({ entry }) => entry))) as Parameters<typeof PilotCadOps.fromEntries>[2]);

  // The last pick is the round itself, the curve that is left out.
  for (const [d, pick] of [[3, "l1"], [4, "l1"], [6, "l1"], [6, "a1"]] as const) {
    it(`leaves the R3 round out of the copy ${d} mm outside, picked by ${pick}`, () => {
      const ops = outline(), made = must(offset(ops, d, [50, 35], pick)).created!.curves;
      expect(made).toHaveLength(6);
      expectClosedLoop(view(ops), made);
      for (const q of [[20 + d, 20 + d], [20 + d, 40 + d], [-d, 40 + d], [-d, -d], [60 + d, -d], [60 + d, 20 + d]] as Vec2[]) expect(meetAt(ops, made, q)).toBe(2);
      expect(view(ops).offsets![0]!.leftOut).toEqual(["a1"]);
    });
  }

  it("keeps the round's copy below its radius, and says nothing of arcs left out", () => {
    const ops = outline();
    expect(must(offset(ops, 2)).created!.curves).toHaveLength(7);
    expect(view(ops).offsets![0]!).not.toHaveProperty("leftOut");
  });

  it("follows a new distance with the corner, and refuses one that gives the round room, also from a saved log", () => {
    const ops = outline(), o = must(offset(ops, 6)), made = o.created!.curves;
    must(ops.amend(o.feature, { distance: 4 }, meta(ops, "4 out")));
    expect(meetAt(ops, made, [24, 24])).toBe(2);
    for (const design of [ops, reopened(ops)]) {
      expect(view(design).offsets![0]!.leftOut).toEqual(["a1"]);
      const r = design.amend(o.feature, { distance: 2 }, meta(design, "2 out"));
      expect(r.ok).toBe(false);
      expect(JSON.stringify(r)).toContain(NO_ROOM);
      // The offset is still the one made at 4 mm.
      expect(meetAt(design, made, [24, 24])).toBe(2);
      expect(view(design).report.status).toBe("ok");
    }
    must(ops.undo(meta(ops, "6 out again")));
    expect(meetAt(ops, made, [26, 26])).toBe(2);
  });

  it("follows the outline when an earlier step moves it, and no longer builds once the round is larger than the distance", () => {
    const ops = outline();
    const radius = must(ops.sketch.dimension({ entities: ["a1"], type: "radius", value: 3 }, meta(ops, "R3")));
    const made = must(offset(ops, 6)).created!.curves;
    must(ops.amend(radius.feature, { value: 5 }, meta(ops, "R5")));
    expect(view(ops).report.status).toBe("ok");
    expect(view(ops).offsets![0]!.outputs).toEqual(made);
    expectClosedLoop(view(ops), made);
    const r = must(ops.amend(radius.feature, { value: 7 }, meta(ops, "R7")));
    expect(r.warnings.join()).toContain(`(sketch.offset) is unbuildable: ${NO_ROOM}`);
    expect(view(ops).report.status).toBe("ok");
    // It builds again, under its ids, once the round is used up again.
    must(ops.amend(radius.feature, { value: 3 }, meta(ops, "R3 again")));
    expect(view(ops).offsets![0]!.outputs).toEqual(made);
    expectClosedLoop(view(ops), made);
  });

  it("does so on an open chain, and at an outside corner offset inward", () => {
    const open1 = open();
    must(open1.sketch.line({ points: [[60, 20], [23, 20]] }, meta(open1, "one side")));
    must(open1.sketch.arcCenterPoint({ center: [23, 23], start: [20, 23], end: [23, 20] }, meta(open1, "the round")));
    must(open1.sketch.line({ points: [[20, 23], [20, 40]] }, meta(open1, "the other")));
    const two = must(offset(open1, 5)).created!.curves;
    expect(two).toHaveLength(2);
    expect(meetAt(open1, two, [25, 25])).toBe(2);

    const ops = open();
    must(ops.sketch.line({ points: [[2, 0], [60, 0], [60, 20], [20, 20], [20, 40], [0, 40], [0, 2]], connect: false }, meta(ops, "the L")));
    must(ops.sketch.arcCenterPoint({ center: [2, 2], start: [0, 2], end: [2, 0] }, meta(ops, "an outside round")));
    const made = must(offset(ops, 5, [10, 10])).created!.curves;
    expect(made).toHaveLength(6);
    expect(meetAt(ops, made, [5, 5])).toBe(2);
    // A distance the outline has no room for stays refused, and the sketch keeps what it had.
    const before = view(ops).curves.length;
    expect(offset(ops, 12, [10, 10]).ok).toBe(false);
    expect(view(ops).curves).toHaveLength(before);
  });

  it("joins an arc beside a used up fillet only within its sweep (offset_joins_an_arc_beside_a_used_up_fillet_only_within_its_sweep)", () => {
    // An arc about (6, 0) of radius 5 to (1, 0), a fillet of 1 mm on to (0, 1), a line on to (-10, 1). At 2 mm the copies'
    // carriers cross at (6 - √48, -1), 0.1436 rad before the arc's end.
    const chain = (sweep: number) => {
      const ops = open();
      must(ops.sketch.arcCenterPoint({ center: [6, 0], start: [1, 0], end: [6 - 5 * Math.cos(sweep), -5 * Math.sin(sweep)] }, meta(ops, "the arc")));
      must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [1, 0], end: [0, 1] }, meta(ops, "the fillet")));
      must(ops.sketch.line({ points: [[0, 1], [-10, 1]] }, meta(ops, "the line")));
      return ops;
    };
    const short = chain(0.05), r = offset(short, 2, [-5, 0.5]);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toContain("collapses an arc");
    expect(view(short).curves).toHaveLength(3);

    const ops = chain(0.3), made = must(offset(ops, 2, [-5, 0.5])).created!.curves;
    expect(made).toHaveLength(2);
    expect(meetAt(ops, made, [6 - Math.sqrt(48), -1])).toBe(2);
    // The arc's far end stays 7 mm from its centre on the same ray.
    expect(meetAt(ops, made, [6 - 7 * Math.cos(0.3), -7 * Math.sin(0.3)])).toBe(1);
  });

  for (const [start, end] of [[[61.2, 48], [62, 47.2]], [[62, 47.2], [61.2, 48]]] as [Vec2, Vec2][]) {
    it(`minds no construction arc from (${start}) across a line it left out (offset_minds_no_construction_arc_across_a_line_it_left_out)`, () => {
      const ops = open();
      must(ops.sketch.line({ points: [[62, 0], [62, 47.2], [61.2, 48], [0, 48]] }, meta(ops, "a cut corner")));
      expect(must(offset(ops, 4.5, [30, 20])).created!.curves).toHaveLength(2);
      must(ops.sketch.arcCenterPoint({ center: [70, 56], start: [...start], end: [...end], construction: true }, meta(ops, "an arc across the cut")));
      expect(view(ops).report.status).toBe("ok");
    });
  }

  for (const [side, sign] of [[[20, -10], 1], [[20, 15], -1]] as [Vec2, number][]) {
    it(`keeps its corner over a fillet made after it, ${sign > 0 ? "outside" : "inside"} (offset_keeps_its_corner_over_a_fillet_made_after_it)`, () => {
      const ops = open();
      must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
      const width = must(ops.sketch.dimension({ entities: ["l1"], value: 40 }, meta(ops, "40 wide")));
      must(ops.sketch.dimension({ entities: ["l2"], value: 30 }, meta(ops, "30 high")));
      const o = must(offset(ops, 2, side)), made = o.created!.curves;
      must(ops.sketch.fillet({ a: "l2", b: "l3", radius: 5 }, meta(ops, "a round corner")));
      const reaches = (w: number, out: number) => {
        const v = view(ops);
        expect(v.report.status).toBe("ok");
        expect(v.offsets![0]!).not.toHaveProperty("leftOut");
        const lengths = made.map((id) => {
          const c = curveOf(v, id) as { start: string; end: string };
          return dist(at(v, c.start), at(v, c.end));
        });
        expectClose(lengths.sort((a, b) => a - b), [30 + 2 * out, 30 + 2 * out, w + 2 * out, w + 2 * out], 1e-6);
      };
      reaches(40, 2 * sign);
      must(ops.amend(width.feature, { value: 50 }, meta(ops, "50 wide")));
      reaches(50, 2 * sign);
      must(ops.amend(o.feature, { distance: 3 }, meta(ops, "3 away")));
      reaches(50, 3 * sign);
    });
  }

  it("forgets a left out arc that is deleted, and reads a record with ids that are none as damaged", () => {
    const ops = outline(), o = must(offset(ops, 6));
    must(ops.sketch.delete({ entities: ["a1"] }, meta(ops, "the round away")));
    const v = view(ops);
    expect(v.report.status).toBe("ok");
    expect(v.offsets![0]!.outputs).toEqual(o.created!.curves);
    expect(v.offsets![0]!).not.toHaveProperty("leftOut");

    const entries = JSON.parse(JSON.stringify(outlineWithOffset().entries().map(({ entry }) => entry))) as { command?: string; decided?: { sketch?: { offsets?: { leftOut?: unknown }[] } } }[];
    entries.find((e) => e.command === "sketch.offset")!.decided!.sketch!.offsets![0]!.leftOut = [7];
    const damaged = PilotCadOps.fromEntries(kernel, solver, entries as unknown as Parameters<typeof PilotCadOps.fromEntries>[2]);
    expect(view(damaged).offsets ?? []).toHaveLength(0);
  });
  const outlineWithOffset = () => {
    const ops = outline();
    must(offset(ops, 6));
    return ops;
  };

  it("replays an offset recorded without left out arcs as it was, following any distance its round has room for", () => {
    const ops = outline(), o = must(offset(ops, 2));
    const old = reopened(ops);
    expect(view(old)).toEqual(view(ops));
    must(old.amend(o.feature, { distance: 1 }, meta(old, "1 out")));
    // The round keeps its copy for good: a distance that uses it up is refused as before.
    expect(old.amend(o.feature, { distance: 4 }, meta(old, "4 out")).ok).toBe(false);
    expect(view(old).offsets![0]!.outputs).toHaveLength(7);
  });
});

describe("a driving dimension on an offset's copy moves its source (an_offset_side_takes_a_driving_dimension_and_its_source_follows)", () => {
  const len = (v: SketchView, id: string): number => {
    const c = curveOf(v, id);
    if (c.type !== "line") throw new Error(`${id} is no line`);
    return dist(at(v, c.start), at(v, c.end));
  };
  /** Upstream's start: a 65 × 94 rectangle about the origin offset 4 inside, its 94 deleted, one freedom left. */
  function start(): PilotCadOps {
    const ops = open();
    must(ops.sketch.rectangleCenter({ center: [0, 0], corner: [32.5, 47] }, meta(ops, "a rectangle")));
    must(ops.sketch.dimension({ entities: ["l1"], value: 65 }, meta(ops, "65 wide")));
    const height = must(ops.sketch.dimension({ entities: ["l2"], value: 94 }, meta(ops, "94 high")));
    const o = must(ops.sketch.offset({ curves: ["l1", "l2", "l3", "l4"], distance: 4, side: [0, 0] }, meta(ops, "4 inside")));
    expect(o.created!.curves).toEqual(["l7", "l8", "l9", "l10"]);
    expect(view(ops).report.dof).toBe(0);
    must(ops.sketch.delete({ entities: [height.created!.dimensions[0]!] }, meta(ops, "the height free")));
    expect(view(ops).report.dof).toBe(1);
    return ops;
  }
  const follows = (ops: PilotCadOps, inner: number) => {
    const v = view(ops);
    expect(len(v, "l8")).toBeCloseTo(inner, 9);
    expect(len(v, "l2")).toBeCloseTo(inner + 8, 9);
    expect(len(v, "l1")).toBeCloseTo(65, 9);
    expect(len(v, "l7")).toBeCloseTo(57, 9);
    expect(Math.abs(v.offsets![0]!.distance)).toBeCloseTo(4, 12);
  };

  it("takes a driving dimension on a copy side, the rectangle following to 88 high", () => {
    const ops = start();
    const d = must(ops.sketch.dimension({ entities: ["l8"], value: 80 }, meta(ops, "the inner side 80")));
    expect(view(ops).report.dof).toBe(0);
    follows(ops, 80);
    must(ops.amend(d.feature!, { value: 70 }, meta(ops, "70 instead")));
    follows(ops, 70);
    must(ops.undo(meta(ops, "back to 80")));
    follows(ops, 80);
    must(ops.redo(meta(ops, "70 again")));
    follows(ops, 70);
    // A second height is one too many.
    const r = ops.sketch.dimension({ entities: ["l2"], value: 90 }, meta(ops, "a second height"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.what).toContain("over-constrain");
    // Without the dimension the height is free again and the offset is held as before.
    must(ops.sketch.delete({ entities: [d.created!.dimensions[0]!] }, meta(ops, "the dimension away")));
    expect(view(ops).report.dof).toBe(1);
    follows(ops, 70);
  });

  it("turns a reference dimension on a copy side driving at the 86 it measures", () => {
    const ops = start();
    const r = must(ops.sketch.dimension({ entities: ["l8"], driven: true }, meta(ops, "a reference")));
    const id = r.created!.dimensions[0]!;
    expect((view(ops).constraints.find((c) => c.id === id)!.kind as { value: number }).value).toBeCloseTo(86, 9);
    must(ops.sketch.toggleDriven({ constraint: id, driven: false }, meta(ops, "driving")));
    expect(view(ops).report.dof).toBe(0);
    follows(ops, 86);
  });

  // The copies a dimension frees move with their sources, though the offset marks them fixed: what hangs on them is as
  // free as the rectangle is.
  it("reads a point dimensioned from a copy side as free while the rectangle's width is", () => {
    const ops = open();
    must(ops.sketch.rectangleCenter({ center: [0, 0], corner: [32.5, 47] }, meta(ops, "a rectangle")));
    must(ops.sketch.offset({ curves: ["l1", "l2", "l3", "l4"], distance: 4, side: [0, 0] }, meta(ops, "4 inside")));
    must(ops.sketch.dimension({ entities: ["l8"], value: 86 }, meta(ops, "the inner side 86")));
    const p = must(ops.sketch.point({ point: [40, 0] }, meta(ops, "a point"))).created!.points[0]!;
    must(ops.sketch.constraintHorizontalVertical({ points: ["origin", p], mode: "horizontal" }, meta(ops, "level with the origin")));
    must(ops.sketch.dimension({ entities: [p, "l8"], value: 11.5 }, meta(ops, "from the inner side")));
    const x = at(view(ops), p)[0];
    expect(view(ops).determined!.points).not.toContain(p);
    must(ops.sketch.dimension({ entities: ["l1"], value: 75 }, meta(ops, "wider")));
    expect(Math.abs(at(view(ops), p)[0] - x)).toBeCloseTo(5, 7);
    expect(view(ops).determined!.points).toContain(p);
  });

  // a_point_dimensioned_to_an_offset_side_moves_and_the_source_keeps_its_size (5224cf3bf0)
  for (const side of ["l7", "l9"]) {
    it(`moves a free point dimensioned 40 from the copy's side ${side}, and the rectangle keeps its size`, () => {
      const ops = open();
      must(ops.sketch.rectangleCenter({ center: [0, 0], corner: [32.5, 47] }, meta(ops, "a rectangle")));
      must(ops.sketch.dimension({ entities: ["l1"], value: 65 }, meta(ops, "65 wide")));
      must(ops.sketch.offset({ curves: ["l1", "l2", "l3", "l4"], distance: 4, side: [0, 0] }, meta(ops, "4 inside")));
      const p = must(ops.sketch.point({ point: [0, 80] }, meta(ops, "a point"))).created!.points[0]!;
      const before = at(view(ops), p);
      must(ops.sketch.dimension({ entities: [p, side], value: 40 }, meta(ops, "40 from the side")));
      const v = view(ops);
      expect(len(v, "l2")).toBeCloseTo(94, 9);
      expect(len(v, "l8")).toBeCloseTo(86, 9);
      expect(len(v, "l1")).toBeCloseTo(65, 9);
      expect(len(v, "l7")).toBeCloseTo(57, 9);
      expect(dist(at(v, p), before)).toBeGreaterThan(1);
    });
  }

  it("moves an open chain of a line and an arc by a dimension on the line's copy, the copy tangent at the arc", () => {
    const ops = open();
    // A line and a quarter arc tangent at (20, 0), the line's start fixed.
    must(ops.sketch.line({ points: [[0, 0], [20, 0]] }, meta(ops, "a line")));
    must(ops.sketch.arcTangent({ start: "l1.end", end: [30, 10] }, meta(ops, "an arc on")));
    const arc = view(ops).curves.find((c) => c.type === "arc")!;
    must(ops.sketch.dimension({ entities: [arc.id], type: "radius", value: 10 }, meta(ops, "radius 10")));
    const o = must(ops.sketch.offset({ curves: ["l1"], distance: 2, side: [10, 5] }, meta(ops, "2 to the inside")));
    const [lineCopy, arcCopy] = o.created!.curves;
    expect(curveOf(view(ops), arcCopy!).type).toBe("arc");
    must(ops.sketch.dimension({ entities: [lineCopy!], value: 25 }, meta(ops, "the copy 25 long")));
    const v = view(ops);
    expect(len(v, lineCopy!)).toBeCloseTo(25, 7);
    expect(len(v, "l1")).toBeCloseTo(25, 7);
    // The copy still runs on into its arc's copy, 2 inside the arc about the same centre.
    const a = curveOf(v, arc.id) as { center: string; start: string }, b = curveOf(v, arcCopy!) as { center: string; start: string };
    expectClose(at(v, b.center), at(v, a.center), 1e-7);
    expect(dist(at(v, b.start), at(v, b.center))).toBeCloseTo(8, 7);
  });
});

// Upstream #33532 (offset_names_owning_sketch_when_given_curve_ids_from_another_sketch) and #36329.
describe("an id of another sketch", () => {
  it("is refused by Offset and MidPoint with the sketches that have it", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "BaseSketch" }, meta(ops, "the base")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 20] }, meta(ops, "a rectangle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch with no name")));
    const offset = (curves: string[]) => refused(ops.sketch.offset({ curves, distance: 2 }, meta(ops, "offset")), "BadParams").what;
    expect(offset(["l2", "l4", "l1"])).toContain("unknown curve `l2` in the sketch being edited (belongs to `BaseSketch`; edit that sketch or project the curve first)");
    expect(offset(["l999"])).toMatch(/unknown curve `l999`$/);

    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "l1 here too")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: "XY", name: "ThirdSketch" }, meta(ops, "a third")));
    expect(offset(["l1"])).toContain("(found in `BaseSketch`, `Sketch2`; edit that sketch or project the curve first)");

    must(ops.sketch.point({ point: [5, 5] }, meta(ops, "a point")));
    const middle = (line: string) => refused(ops.sketch.constraintMidpoint({ a: "p1", b: line }, meta(ops, "to the middle")), "BadParams").what;
    expect(middle("l3")).toContain("unknown sketch point or curve `l3`: it is not in the sketch being edited (belongs to `BaseSketch`; project the curve first)");
    expect(middle("zz")).not.toContain("BaseSketch");
  });
});
