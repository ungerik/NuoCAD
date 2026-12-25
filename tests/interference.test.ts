// inspect.interference (upstream crates/engine/src/cmd/interference.rs at 0d753a903ace19a2d8c0ddee6f98d845df70b223),
// called through PilotCadOps.read as an agent calls it. The oracle values are exact for boxes: an overlap is the volume
// of the shared box.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { InterferenceResult } from "../src/ops/commands/inspect.interference.js";
import { KernelFailure } from "../src/kernel/types.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

/** A: 40 × 30 × 20 from the origin. C overlaps A by 5 × 30 × 20 (x 35..50). B touches C's far side (x 50..60). Far is
 *  well away. */
function design() {
  const ops = new PilotCadOps(kernel, solver);
  const a = box(ops, { name: "A" }).extrude;
  const c = box(ops, { p0: [35, 0], p1: [50, 30], name: "C" }).extrude;
  box(ops, { p0: [50, 0], p1: [60, 30], name: "B" });
  box(ops, { p0: [200, 0], p1: [210, 10], name: "Far" });
  return { ops, a, c };
}

const interference = (ops: PilotCadOps, params: Record<string, unknown> = {}) => must(ops.read("inspect.interference", params)) as InterferenceResult;

describe("inspect.interference", () => {
  // Value: protects=upstream's interference list: the overlapping pair with its volume, box and centre, marked unintended,
  // a touching pair cleared without a hit, a far pair pruned by boxes; fails_when=contact counts as interference, a far
  // pair is intersected, or the volume is not the shared box's; why_new=no command listed overlaps across a design;
  // seam=interference() over Replayer.distanceBetween and overlapOf; no_claim=timings.
  it("lists each overlapping pair with its volume and counts the pairs it pruned, cleared and intersected", () => {
    const { ops } = design();
    const r = interference(ops);
    expect(r.count).toBe(1);
    const hit = r.interferences[0]!;
    expect([hit.a, hit.b]).toEqual(["A", "C"]);
    expectClose(hit.volume_mm3, 5 * 30 * 20);
    expectClose(hit.center, [37.5, 15, 10]);
    expect(hit.intent).toBe("unintended");
    expect(hit.a_part).toEqual({ component: "", path: [], path_ids: [] });
    expect(r.checked).toBe(4);
    // A–C overlap, C–B touch: both boxes meet; A–B are 10 apart in x but their boxes do not meet, nor does Far's.
    expect(r.pairs_candidate).toBe(2);
    expect(r.pairs_intersected).toBe(2);
    expect(r.pairs_cleared).toBe(0);
    expect(r).toMatchObject({ unchecked: [], pairs_not_checked: 0, budget_exceeded: false, budget_s: 240, threads: 0, truncated: false, thread_engagements: [] });
    expect(r.slowest.length).toBeLessThanOrEqual(8);
  });

  // Upstream a_call_with_no_pair_says_nothing_was_checked (#34511), for both commands.
  it("says nothing was checked when no pair is left to check", () => {
    const one = new PilotCadOps(kernel, solver);
    box(one, { name: "A" });
    expect(interference(one)).toMatchObject({ count: 0, note: expect.stringContaining("nothing was checked for interference and `count: 0` does not mean the bodies are clear") });
    expect(must(one.read("inspect.clearance", {}))).toMatchObject({ overlaps: [], near: [], note: expect.stringContaining("fewer than two solid bodies are in play") });
    const { ops } = design();
    for (const params of [{ bodies: ["A"] }, { bodies: ["A"], against: ["A"] }]) {
      expect(interference(ops, params).note, JSON.stringify(params)).toContain("name a second body in `bodies`");
      expect((must(ops.read("inspect.clearance", params)) as { note?: string }).note, JSON.stringify(params)).toContain("nothing was checked for overlap or clearance");
    }
    // Two bodies apart were compared: clear.
    for (const params of [{}, { bodies: ["A", "Far"] }, { bodies: ["A"], against: "*" }]) expect(interference(ops, params).note, JSON.stringify(params)).toBeUndefined();
    expect((must(ops.read("inspect.clearance", { bodies: ["A", "Far"] })) as { note?: string }).note).toBeUndefined();
  });

  // Upstream limit_lists_the_largest_overlaps_and_counts_the_rest (#34634).
  it("limit lists the largest overlaps and counts the rest", () => {
    const { ops } = design();
    // D overlaps A by 10 × 30 × 20 and B by nothing; E overlaps Far by 2 × 10 × 20.
    box(ops, { p0: [-10, 0], p1: [10, 30], name: "D" });
    box(ops, { p0: [208, 0], p1: [230, 10], name: "E" });
    const all = interference(ops);
    expect([all.count, all.total_volume_mm3, all.omitted]).toEqual([3, undefined, undefined]);
    for (const [limit, listed] of [[0, []], [1, [6000]], [2, [6000, 3000]], [9, [6000, 3000, 400]]] as const) {
      const r = interference(ops, { limit });
      expectClose(r.interferences.map((h) => h.volume_mm3), [...listed]);
      expect([r.interferences.length, r.count, r.omitted]).toEqual([listed.length, 3, 3 - listed.length]);
      expectClose(r.total_volume_mm3!, 9400);
    }
    for (const limit of [-1, 1.5]) expect(refused(ops.read("inspect.interference", { limit }), "BadParams").what).toContain("limit must be a whole number");
  });

  // Value: protects=upstream's scope: `bodies` with `against` pairs only across the lists, "*" pairs `bodies` with every
  // other body, `exclude_pairs` leaves a pair out and counts it, and a reason is not kept (param_warnings says how to keep
  // it); fails_when=pairs inside one list are checked, "*" checks only `bodies` among themselves, or an excluded pair is
  // intersected; why_new=as above; seam=interference() selection; no_claim=the warning's exact wording beyond its pointer
  // to requirement.contact.
  it("scopes pairs by bodies, against and \"*\", and leaves excluded pairs out", () => {
    const { ops } = design();
    const across = interference(ops, { bodies: ["B"], against: ["C", "Far"] });
    expect(across.count).toBe(0);
    expect(across.pairs_candidate).toBe(1);
    expect(across.checked).toBe(1);
    const star = interference(ops, { bodies: ["A"], against: "*" });
    expect(star.interferences.map((h) => [h.a, h.b])).toEqual([["A", "C"]]);
    const left = interference(ops, { exclude_pairs: [["C", "A"]] });
    expect(left.count).toBe(0);
    expect(left.pairs_excluded).toBe(1);
    expect(left.param_warnings).toEqual([]);
    const why = interference(ops, { exclude_pairs: [["A", "C", "press fit"]] });
    expect(why.count).toBe(0);
    expect(why.param_warnings.join(" ")).toContain("assembly.intended_contact.add");
  });

  // Value: protects=intent from the design: a Combine that keeps its tool joins an overlap on purpose, so the pair is
  // "intended: combined by <step>"; fails_when=every overlap reads unintended, or a renamed body loses its intent;
  // why_new=NuoCAD reads intent from the log, not from a call's exclude_pairs; seam=intentOf; no_claim=the volume.
  it("marks an overlap a Combine kept on purpose as intended, through a rename", () => {
    const { ops, c } = design();
    const comb = must(ops.solid.combine({ target: "A", tools: ["C"], keep_tools: true }, meta(ops, "join C, keeping it")));
    must(ops.amend(c.feature, { name: "Insert" }, meta(ops, "rename")));
    const r = interference(ops, { bodies: ["A", "Insert"] });
    expect(r.count).toBe(1);
    expect(r.interferences[0]!.intent).toBe(`intended: combined by ${comb.feature}`);
  });

  // Value: protects=upstream's refusals and budget: a budget out of range and an unknown body are refused with a pointer,
  // and a spent budget lists the remaining pairs as not checked instead of dropping them; fails_when=a pair past the budget
  // disappears or counts as clear; why_new=as above; seam=interference() budget loop; no_claim=how long a pair takes.
  it("refuses a bad budget or body, and lists pairs past the budget as not checked", () => {
    const { ops } = design();
    expect(refused(ops.read("inspect.interference", { budget_s: 0 }), "BadParams").context).toMatchObject({ pointer: "/budget_s" });
    expect(refused(ops.read("inspect.interference", { budget_s: 90_000 }), "BadParams").context).toMatchObject({ pointer: "/budget_s" });
    expect(refused(ops.read("inspect.interference", { bodies: ["A", "Nope"] }), "UnresolvedReference").context).toMatchObject({ pointer: "/bodies/1", candidates: ["A", "C", "B", "Far"] });
    expect(refused(ops.read("inspect.interference", { exclude_pairs: [["A", "Nope"]] }), "BadParams").context).toMatchObject({ pointer: "/exclude_pairs/0/1" });
    const spent = interference(ops, { budget_s: 1e-9 });
    expect(spent.budget_exceeded).toBe(true);
    expect(spent.pairs_not_checked).toBe(2);
    expect(spent.count).toBe(0);
    expect(spent.unchecked[0]!.reason).toBe("not checked: the time budget of 1e-9 s ran out (budget_s)");
  });
});

describe("inspect.interference, after review", () => {
  // Value: protects=a Combine that did not build is no intent: the overlap it was to join stays unintended; fails_when=
  // every Combine in the log marks its bodies' overlap intended, built or not; why_new=outside review of the branch (C11);
  // seam=intentOf; no_claim=why the Combine failed (a stubbed kernel here).
  it("does not mark an overlap intended by a Combine that failed", () => {
    const { ops } = design();
    must(ops.solid.combine({ target: "A", tools: ["C"], keep_tools: true }, meta(ops, "join C, keeping it")));
    // The same log replayed on a kernel whose join fails: the Combine is in the log but builds nothing.
    const failing = new Proxy(kernel, {
      get(target, key) {
        if (key === "boolean") {
          return (op: Parameters<typeof kernel.boolean>[0], ...rest: unknown[]) => {
            if (op !== "intersect") throw new KernelFailure("boolean", "the join failed", "A and C");
            return (kernel.boolean as (...a: unknown[]) => unknown).call(target, op, ...rest);
          };
        }
        const v = Reflect.get(target, key) as unknown;
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
    const fresh = PilotCadOps.fromEntries(failing, solver, ops.entries().map((e) => e.entry));
    expect(fresh.getState().steps.find((s) => s.command === "solid.combine")!.status).not.toBe("ok");
    const r = interference(fresh, { bodies: ["A", "C"] });
    expect(r.count).toBe(1);
    expect(r.interferences[0]!.intent).toBe("unintended");
  });
});
