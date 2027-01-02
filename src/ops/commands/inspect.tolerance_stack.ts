// inspect.tolerance_stack (upstream crates/engine/src/cmd/tolerance_stack.rs and schema/tolerance_stack.rs at
// ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): what is left
// between two parts when every dimension between them is as far off as its tolerance lets it be (src/ops/toleranceStack.ts
// does the sums).
//
// Where NuoCAD differs: a contributor is a fixed length or a parameter, never a drawing's dimension, as NuoCAD has no
// drawings; a seed is at most 2^53 − 1, the largest whole number JSON readers keep; and one call simulates at most
// MAX_DRAWS dimensions, where upstream lets half a million builds of 256 dimensions run on.

import { badParams, fail, ok, type ErrorBase, type Result } from "../errors.js";
import { toKind } from "../expr.js";
import { parameterValues } from "../replay.js";
import { defineCommand, type ReadContext } from "../registry.js";
import { array, flag, integer, number, object, oneOf, optional, string, text, type Infer } from "../schema.js";
import { toleranceStack, type Link } from "../toleranceStack.js";

const ID = "inspect.tolerance_stack";
const MAX_CONTRIBUTORS = 256, MAX_TRIALS = 500_000, MAX_DRAWS = 20_000_000, MAX_SIGMA = 12, MAX_SURFACES = 16;

const DISTRIBUTIONS = ["normal", "uniform", "triangular"] as const;
const contributor = object({
  name: optional(text(200, "what the replies call it; default item_1, item_2, …")),
  nominal: optional(number("its length, mm; this or `parameter`")),
  parameter: optional(text(200, "a length parameter of the design, by name, read as it is now")),
  tolerance: optional(number("±mm; or `plus` and `minus`")),
  plus: optional(number("how much longer it may be, mm; default 0; may be negative, as a shaft's fit is")),
  minus: optional(number("the other end of the band, as a signed deviation in mm: -0.1 for a tenth shorter; default 0, never above `plus`")),
  sign: optional(number("how it counts: 1 where it opens the gap (a bore, a slot), -1 where it closes it (a pin, a tab), or another factor; default 1")),
  coating_thickness: optional(number("the coat on each of its coated surfaces, mm; default 0")),
  coating_tolerance: optional(number("± of that, mm, not more than the thickness; default 0")),
  coating_surfaces: optional(integer(`how many of its surfaces are coated, 0 to ${MAX_SURFACES}: 2 for a diameter; default 1 with a thickness`)),
  coating_effect: optional(oneOf(["reduce_clearance", "add_to_dimension"], "reduce_clearance: the coat always closes the gap; add_to_dimension: it makes this length longer, as on a spacer; default reduce_clearance")),
  distribution: optional(oneOf(DISTRIBUTIONS, "how its lengths spread over the band; default normal")),
  sigma_level: optional(number(`normal: how many standard deviations half the band is, above 0 to ${MAX_SIGMA}; default 3`)),
});

const params = object({
  contributors: array(contributor, { min: 1, max: MAX_CONTRIBUTORS }, "the dimensions of the chain"),
  min_clearance: optional(number("the gap that must be left, mm: a build with less binds; default 0")),
  rss_sigma: optional(number(`how many standard deviations the statistical range reaches to each side, above 0 to ${MAX_SIGMA}; default 3`)),
  trials: optional(integer(`builds to simulate, 1 to ${MAX_TRIALS}; default 10000`)),
  seed: optional(integer("of the simulation: one seed always gives the same builds; default 42")),
});

const mm = (what: string) => number(`${what}, mm`);
const result = object({
  nominal: mm("the gap with every length at its nominal, coats included"),
  nominal_uncoated: mm("the same without coats"),
  coating_shift_total: mm("what the coats change"),
  min_clearance: mm("the gap that must be left"),
  worst_case: object({ min: mm("with every length at its worst end"), max: mm("at its best end"), half_band: mm("half of what lies between"), binds: flag("min is below min_clearance") }),
  rss: object({ mean: mm("the gap in the middle of every band"), std_dev: mm("its standard deviation, the root of the sum of squares"), sigma_multiplier: number("rss_sigma"), min: mm("mean less that many"), max: mm("mean and that many"), p_bind_analytical: number("the share of builds that bind, 0 to 1, if the gap spreads normally: exact when every contributor does"), binds: flag("min is below min_clearance") }, "the statistical range"),
  monte_carlo: object({ trials: integer("builds simulated"), seed: integer("of the simulation"), mean: mm("their mean gap"), std_dev: mm("its spread"), min: mm("the least"), max: mm("the greatest"), p01: mm("1 in 100 has less"), p05: mm("5 in 100 have less"), p50: mm("half have less"), p95: mm("95 in 100 have less"), p99: mm("99 in 100 have less"), bind_count: integer("builds that bind"), p_bind: number("their share, 0 to 1") }, "simulated builds"),
  contributors: array(
    object({
      name: string("its name"),
      parameter: optional(string("the parameter it was read from")),
      nominal: mm("its length"),
      plus: mm("the band's upper end"),
      minus: mm("its lower end"),
      sign: number("how it counts"),
      effective_mean: mm("what it gives to the gap in the middle of its band, coat included"),
      worst_case_half_band: mm("what it can take from the gap at worst"),
      coating_shift: mm("what its coat changes"),
      std_dev: mm("its standard deviation in the gap"),
      variance_share_pct: number("its share of the gap's spread, percent: the largest is the one to tighten"),
      distribution: oneOf(DISTRIBUTIONS, "its distribution"),
    }),
    {},
    "one entry a contributor, in order",
  ),
});
type Params = Infer<typeof params>;
type Input = Params["contributors"][number];

/** Contributor `k` with its defaults, or what is wrong with it. */
function linkOf(c: Input, k: number, lengthOf: (name: string) => Result<number>): Link | { readonly error: ErrorBase } {
  const name = c.name === undefined ? `item_${k + 1}` : c.name.trim(), at = `/contributors/${k}`, who = `contributors[${k}] (\`${name}\`)`;
  const wrong = (key: string, what: string, got: unknown) => ({ error: badParams(ID, key ? `${at}/${key}` : at, `${what} in ${who}`, got) });
  if (!name) return wrong("name", "a name that is not empty", c.name);
  if ((c.nominal === undefined) === (c.parameter === undefined)) return wrong("", "exactly one of `nominal` and `parameter`", c);
  if (c.tolerance !== undefined && (c.plus !== undefined || c.minus !== undefined)) return wrong("tolerance", "`tolerance` or `plus` and `minus`, not both", c.tolerance);
  for (const key of ["tolerance", "coating_thickness", "coating_tolerance"] as const) if ((c[key] ?? 0) < 0) return wrong(key, "a length in mm, not negative,", c[key]);
  const plus = c.tolerance ?? c.plus ?? 0, minus = c.tolerance === undefined ? (c.minus ?? 0) : 0 - c.tolerance, sign = c.sign ?? 1;
  if (minus > plus) return wrong("minus", `a deviation not above \`plus\` (${plus})`, minus);
  if (sign === 0) return wrong("sign", "a factor that is not 0", sign);
  const thickness = c.coating_thickness ?? 0, tolerance = c.coating_tolerance ?? 0, surfaces = c.coating_surfaces ?? (thickness > 0 ? 1 : 0), sigma = c.sigma_level ?? 3;
  if (tolerance > thickness) return wrong("coating_tolerance", `not more than \`coating_thickness\` (${thickness})`, tolerance);
  if (surfaces < 0 || surfaces > MAX_SURFACES) return wrong("coating_surfaces", `0 to ${MAX_SURFACES} surfaces`, surfaces);
  if (!(sigma > 0 && sigma <= MAX_SIGMA)) return wrong("sigma_level", `above 0 and at most ${MAX_SIGMA}`, sigma);
  const parameter = c.parameter?.trim(), nominal = parameter === undefined ? ok(c.nominal!) : lengthOf(parameter);
  if (!nominal.ok) return wrong("parameter", nominal.error.what, c.parameter);
  return { name, ...(parameter === undefined ? {} : { parameter }), nominal: nominal.value, plus, minus, sign, coating: { thickness, tolerance, surfaces, adds: c.coating_effect === "add_to_dimension" }, distribution: c.distribution ?? "normal", sigma };
}

function stack(p: Params, doc: ReadContext) {
  const ev = p.contributors.some((c) => c.parameter !== undefined) ? parameterValues(doc.state) : null;
  const lengthOf = (name: string): Result<number> => {
    const no = (what: string) => fail(badParams(ID, "/contributors", what, name));
    const why = ev!.errors.get(name), v = ev!.values.get(name);
    if (why !== undefined) return no(`a parameter with a value (\`${name}\` cannot be evaluated: ${why})`);
    if (!v) return no(ev!.texts.has(name) ? `a length parameter (\`${name}\` is a text)` : `a parameter of the design (there is no \`${name}\`)`);
    const mm = toKind(v, "length");
    return mm.ok ? ok(mm.value) : no(`a length parameter (\`${name}\`: ${mm.error})`);
  };
  const links: Link[] = [];
  for (const [k, c] of p.contributors.entries()) {
    const l = linkOf(c, k, lengthOf);
    if ("error" in l) return fail(l.error);
    links.push(l);
  }
  const all = toleranceStack(links, { minClearance: p.min_clearance ?? 0, rssSigma: p.rss_sigma ?? 3, trials: p.trials ?? 10_000, seed: p.seed ?? 42 });
  return all ? ok(all) : fail(badParams(ID, "/contributors", "lengths whose sum is a finite number", p.contributors.length));
}

export const inspectToleranceStack = defineCommand({
  id: ID,
  effects: "read-only",
  summary: "What a chain of toleranced lengths leaves between two parts: the worst case, the statistical range (root sum of squares) and simulated builds, with each contributor's share; for a fit or a clearance before it is made.",
  params,
  result,
  supported: ["lengths and length parameters of the design", "one-sided and uneven tolerances, coats, three distributions", "one seed gives the same builds every time, here and in upstream"],
  rejected: ["drawing_dimension: NuoCAD has no drawings", `more than ${MAX_DRAWS} simulated lengths in one call (trials × contributors)`],
  check: (p) => {
    if (p.rss_sigma !== undefined && !(p.rss_sigma > 0 && p.rss_sigma <= MAX_SIGMA)) return badParams(ID, "/rss_sigma", `above 0 and at most ${MAX_SIGMA}`, p.rss_sigma);
    if (p.trials !== undefined && !(p.trials >= 1 && p.trials <= MAX_TRIALS)) return badParams(ID, "/trials", `1 to ${MAX_TRIALS}`, p.trials);
    if (p.seed !== undefined && !(p.seed >= 0 && Number.isSafeInteger(p.seed))) return badParams(ID, "/seed", `0 to ${Number.MAX_SAFE_INTEGER}`, p.seed);
    return (p.trials ?? 10_000) * p.contributors.length <= MAX_DRAWS ? null : badParams(ID, "/trials", `at most ${Math.floor(MAX_DRAWS / p.contributors.length)} builds of ${p.contributors.length} contributors`, p.trials);
  },
  read: stack,
});
