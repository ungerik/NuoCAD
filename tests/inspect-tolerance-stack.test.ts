// inspect.tolerance_stack (docs/plans/2027-01-01-agent-cad-commands.md): the two chains of upstream's tests (crates/engine/
// tests/unit/cmd/tolerance_stack_tests.rs at ca999a7d371d) with every number they check, which also hold the random numbers
// to upstream's, and the refusals.

import { describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import { REGISTRY } from "../src/ops/commands/index.js";
import { validate } from "../src/ops/schema.js";
import { SplitMix64, normalBelow } from "../src/ops/toleranceStack.js";
import { kernel, meta, must, refused, solver } from "./support.js";

const ID = "inspect.tolerance_stack";
const fresh = () => new DesignOps(kernel, solver);
const read = (ops: DesignOps, params: Record<string, unknown>) => {
  const r = must(ops.read(ID, params)) as OpResult & Record<string, any>;
  expect(validate(ID, REGISTRY.get(ID)!.result!, r)).toBeNull();
  return r as any;
};
const no = (ops: DesignOps, params: Record<string, unknown>) => refused(ops.read(ID, params), "BadParams").what;
const near = (x: number) => expect.closeTo(x, 11);

describe("inspect.tolerance_stack", () => {
  it("gives a coated slot, tab and shim's clearance in all three ways", () => {
    const r = read(fresh(), {
      trials: 4, seed: 7, rss_sigma: 2, min_clearance: 0.28125,
      contributors: [
        { name: "Slot", nominal: 20.5, plus: 0.375, minus: -0.125, sigma_level: 4, coating_thickness: 0.0625, coating_tolerance: 0.03125, coating_surfaces: 2 },
        { name: "Tab", nominal: 20, plus: -0.125, minus: -0.375, sign: -1, sigma_level: 4 },
        { name: "Shim", nominal: 0.125, tolerance: 0.0625, sign: -2, sigma_level: 4, coating_thickness: 0.03125, coating_effect: "add_to_dimension" },
      ],
    });
    expect(r).toMatchObject({
      nominal: 0.0625, nominal_uncoated: 0.25, coating_shift_total: -0.1875, min_clearance: 0.28125,
      worst_case: { min: -0.125, max: 1, half_band: 0.5625, binds: true },
      rss: { mean: 0.4375, std_dev: 0.078125, sigma_multiplier: 2, min: 0.28125, max: 0.59375, p_bind_analytical: near(0.02275006288725641), binds: false },
      monte_carlo: { trials: 4, seed: 7, mean: near(0.4468321093484571), std_dev: near(0.0675544000130499), min: near(0.3698659016409792), max: near(0.5346199105121796), p01: near(0.37198456351514664), p05: near(0.38045921101181635), p50: near(0.4414213126203348), p95: near(0.5207801231044691), p99: near(0.5318519530306375), bind_count: 0, p_bind: 0 },
    });
    expect(r.contributors.map((c: any) => [c.name, c.variance_share_pct])).toEqual([["Slot", near(68)], ["Tab", near(16)], ["Shim", near(16)]]);
  });

  it("reads a parameter as it is now, and uniform and triangular lengths", () => {
    const ops = fresh();
    must(ops.execute("parameters.add", { name: "bore_depth", expression: "2 cm" }, meta(ops, "bore")));
    const params = { trials: 4, seed: 7, min_clearance: 0.46875, contributors: [{ parameter: "bore_depth", tolerance: 0.125, distribution: "uniform" }, { name: "spacer", nominal: 19.5, tolerance: 0.25, sign: -1, distribution: "triangular" }] };
    const r = read(ops, params);
    expect(r).toMatchObject({ rss: { p_bind_analytical: near(0.4012937293158863) }, monte_carlo: { mean: near(0.544291436796981), std_dev: near(0.07888008984580042), bind_count: 1, p_bind: 0.25 } });
    expect(r.contributors[0]).toMatchObject({ name: "item_1", parameter: "bore_depth", nominal: 20 });
    must(ops.execute("parameters.change", { name: "bore_depth", expression: "3 cm" }, meta(ops, "deeper")));
    expect(read(ops, params).nominal).toBe(10.5);
    must(ops.execute("parameters.add", { name: "tilt", expression: "5 deg" }, meta(ops, "tilt")));
    expect(no(ops, { contributors: [{ parameter: "tilt" }] })).toContain("contributors[0] (`item_1`)");
    expect(no(ops, { contributors: [{ nominal: 1 }, { name: "Gone", parameter: "gone" }] })).toMatch(/no `gone`.*contributors\[1\] \(`Gone`\)/);
  });

  it("spreads many builds as the statistics say, and lengths without tolerance not at all", () => {
    const r = read(fresh(), { trials: 200_000, contributors: [{ nominal: 10, tolerance: 0.3 }, { nominal: 9.7, tolerance: 0.1, sign: -1, distribution: "uniform" }] });
    expect(r.monte_carlo.mean).toBeCloseTo(0.3, 3);
    expect(r.monte_carlo.std_dev).toBeCloseTo(Math.hypot(0.1, 0.1 / Math.sqrt(3)), 3);
    const sure = read(fresh(), { trials: 3, contributors: [{ nominal: 5 }, { nominal: 5.5, sign: -1 }] });
    expect(sure).toMatchObject({ rss: { std_dev: 0, p_bind_analytical: 1 }, monte_carlo: { min: -0.5, max: -0.5, std_dev: 0, p_bind: 1 } });
    expect(sure.contributors[0].variance_share_pct).toBe(0);
  });

  it("draws SplitMix64's own numbers", () => {
    // The first words for seed 0 and 1234567 as published with the generator.
    const share = (word: bigint) => expect.closeTo(Number(word >> 11n) / 2 ** 53, 15);
    const r = new SplitMix64(0);
    expect([r.next(), r.next(), new SplitMix64(1234567).next()]).toEqual([share(0xe220a8397b1dcdafn), share(0x6e789e6aa1b965f4n), share(6457827717110365317n)]);
    expect(normalBelow(0)).toBeCloseTo(0.5, 7);
    expect(normalBelow(-3)).toBeCloseTo(0.0013498980, 6);
  });

  it("refuses what makes no chain, naming the contributor", () => {
    const ops = fresh(), one = (c: Record<string, unknown>, more = {}) => no(ops, { contributors: [{ name: "Pin", nominal: 5, ...c }], ...more });
    expect(no(ops, { contributors: [] })).toContain("contributors");
    expect(one({ parameter: "d" })).toContain("exactly one of");
    expect(one({ nominal: undefined })).toContain("exactly one of");
    expect(one({ tolerance: 1, plus: 1 })).toContain("not both");
    expect(one({ plus: 0.1, minus: 0.2 })).toContain("not above `plus`");
    expect(one({ sign: 0 })).toContain("not 0");
    expect(one({ coating_tolerance: 0.1 })).toContain("coating_thickness");
    expect(one({ coating_surfaces: 17 })).toContain("0 to 16");
    expect(one({ sigma_level: 13 })).toContain("at most 12");
    expect(one({}, { rss_sigma: 0 })).toContain("rss_sigma");
    expect(one({}, { trials: 0 })).toContain("trials");
    expect(one({}, { trials: 500_001 })).toContain("trials");
    expect(one({ drawing_dimension: {} })).toContain("drawing_dimension");
  });
});
