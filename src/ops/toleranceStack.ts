// The arithmetic of inspect.tolerance_stack (upstream crates/engine/src/cmd/tolerance_stack.rs at
// ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): what a chain
// of toleranced dimensions leaves between two parts, at worst, by root sum of squares and in simulated builds. The random
// numbers and their order are upstream's, so one seed gives the builds it gives there.

export type Distribution = "normal" | "uniform" | "triangular";

/** One dimension of the chain with its values worked out; lengths in mm. */
export interface Link {
  readonly name: string;
  readonly parameter?: string;
  readonly nominal: number;
  readonly plus: number;
  readonly minus: number;
  readonly sign: number;
  readonly coating: { readonly thickness: number; readonly tolerance: number; readonly surfaces: number; readonly adds: boolean };
  readonly distribution: Distribution;
  /** How many standard deviations of a normal distribution half the band is. */
  readonly sigma: number;
}

/** SplitMix64 as the numbers in (0, 1) upstream draws from it: 64 bits in two halves, as a number holds only 53. */
export class SplitMix64 {
  private hi: number;
  private lo: number;
  /** `seed`: a whole number from 0 to 2^53 − 1. */
  constructor(seed: number) {
    this.hi = Math.floor(seed / 2 ** 32) >>> 0;
    this.lo = seed >>> 0;
  }

  next(): number {
    const low = this.lo + 0x7f4a7c15;
    this.lo = low >>> 0;
    this.hi = (this.hi + 0x9e3779b9 + (low > 0xffffffff ? 1 : 0)) >>> 0;
    let [hi, lo] = [this.hi, this.lo];
    const mix = (shift: number, mh: number, ml: number) => {
      const xl = (lo ^ ((lo >>> shift) | (hi << (32 - shift)))) >>> 0, xh = (hi ^ (hi >>> shift)) >>> 0;
      // The product's low half in full, from halves of 16 bits; of the high half, what stays within 32.
      const a = xl & 0xffff, b = xl >>> 16, c = ml & 0xffff, d = ml >>> 16;
      const ac = a * c, mid = b * c + (ac >>> 16), low = (mid & 0xffff) + a * d;
      hi = (Math.imul(xh, ml) + Math.imul(xl, mh) + b * d + Math.floor(mid / 65536) + Math.floor(low / 65536)) >>> 0;
      lo = (((low & 0xffff) << 16) | (ac & 0xffff)) >>> 0;
    };
    mix(30, 0xbf58476d, 0x1ce4e5b9);
    mix(27, 0x94d049bb, 0x133111eb);
    lo = (lo ^ ((lo >>> 31) | (hi << 1))) >>> 0;
    hi = (hi ^ (hi >>> 31)) >>> 0;
    // Its 53 highest bits, in the middle of their step.
    return (hi * 2 ** 21 + (lo >>> 11) + 0.5) / 2 ** 53;
  }

  /** How far off a dimension comes out, its band `half` wide to each side. */
  offset(distribution: Distribution, half: number, deviation: number): number {
    if (half === 0) return 0;
    if (distribution === "uniform") return (2 * this.next() - 1) * half;
    if (distribution === "triangular") return (this.next() + this.next() - 1) * half;
    const size = Math.sqrt(-2 * Math.log(this.next()));
    return size * Math.cos(2 * Math.PI * this.next()) * deviation;
  }
}

/** The share of a normal distribution below `z` standard deviations (Abramowitz and Stegun 7.1.26, good to 1.5e-7). */
export function normalBelow(z: number): number {
  const x = -z / Math.SQRT2, t = 1 / (1 + 0.3275911 * Math.abs(x));
  const tail = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-x * x);
  return Math.min(1, Math.max(0, 0.5 * (x >= 0 ? tail : 2 - tail)));
}

const deviationOf = (half: number, distribution: Distribution, sigma: number): number => (half === 0 ? 0 : half / (distribution === "normal" ? sigma : Math.sqrt(distribution === "uniform" ? 3 : 6)));

function quantile(sorted: Float64Array, q: number): number {
  const at = q * (sorted.length - 1), k = Math.floor(at), a = sorted[k]!;
  return a + (at - k) * ((sorted[k + 1] ?? a) - a);
}

/** The stack of `links`; null when its numbers run past what a number holds. */
export function toleranceStack(links: readonly Link[], o: { readonly minClearance: number; readonly rssSigma: number; readonly trials: number; readonly seed: number }) {
  const items = links.map((l) => {
    const half = 0.5 * (l.plus - l.minus), c = l.coating, size = c.surfaces * c.thickness, coatHalf = Math.abs(l.sign) * c.surfaces * c.tolerance;
    const shift = (c.adds ? l.sign : -Math.abs(l.sign)) * size + 0, deviation = deviationOf(half, l.distribution, l.sigma), coatDeviation = deviationOf(coatHalf, l.distribution, l.sigma);
    return { l, half, deviation, coatHalf, coatDeviation, shift, mean: l.sign * (l.nominal + 0.5 * (l.plus + l.minus)) + shift + 0, band: Math.abs(l.sign) * half + coatHalf, variance: (l.sign * deviation) ** 2 + coatDeviation ** 2 };
  });
  const sum = (f: (x: (typeof items)[number]) => number) => items.reduce((all, x) => all + f(x), 0);
  const uncoated = sum((x) => x.l.sign * x.l.nominal), coating = sum((x) => x.shift), mean = sum((x) => x.mean), band = sum((x) => x.band), variance = sum((x) => x.variance);
  if (![uncoated + coating, mean, band, variance].every(Number.isFinite)) return null;
  const { minClearance, rssSigma, trials, seed } = o, deviation = Math.sqrt(variance);
  const random = new SplitMix64(seed), builds = new Float64Array(trials);
  let total = 0, bind = 0;
  for (let k = 0; k < trials; k++) {
    let gap = mean;
    for (const x of items) {
      const dimension = random.offset(x.l.distribution, x.half, x.deviation);
      gap += x.l.sign * dimension + random.offset(x.l.distribution, x.coatHalf, x.coatDeviation);
    }
    if (gap < minClearance) bind++;
    total += gap;
    builds[k] = gap;
  }
  const middle = total / trials;
  let squares = 0;
  for (const g of builds) squares += (g - middle) ** 2;
  builds.sort();
  return {
    nominal: uncoated + coating,
    nominal_uncoated: uncoated,
    coating_shift_total: coating,
    min_clearance: minClearance,
    worst_case: { min: mean - band, max: mean + band, half_band: band, binds: mean - band < minClearance },
    rss: {
      mean,
      std_dev: deviation,
      sigma_multiplier: rssSigma,
      min: mean - rssSigma * deviation,
      max: mean + rssSigma * deviation,
      p_bind_analytical: deviation > 0 ? normalBelow((minClearance - mean) / deviation) : mean < minClearance ? 1 : 0,
      binds: mean - rssSigma * deviation < minClearance,
    },
    monte_carlo: {
      trials,
      seed,
      mean: middle,
      std_dev: trials > 1 ? Math.sqrt(squares / (trials - 1)) : 0,
      min: builds[0]!,
      max: builds[trials - 1]!,
      p01: quantile(builds, 0.01),
      p05: quantile(builds, 0.05),
      p50: quantile(builds, 0.5),
      p95: quantile(builds, 0.95),
      p99: quantile(builds, 0.99),
      bind_count: bind,
      p_bind: bind / trials,
    },
    contributors: items.map(({ l, ...x }) => ({
      name: l.name,
      ...(l.parameter === undefined ? {} : { parameter: l.parameter }),
      nominal: l.nominal,
      plus: l.plus,
      minus: l.minus,
      sign: l.sign,
      effective_mean: x.mean,
      worst_case_half_band: x.band,
      coating_shift: x.shift,
      std_dev: Math.sqrt(x.variance),
      variance_share_pct: variance > 0 ? (100 * x.variance) / variance : 0,
      distribution: l.distribution,
    })),
  };
}
