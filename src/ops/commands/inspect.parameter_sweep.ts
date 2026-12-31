// inspect.parameter_sweep and inspect.parameter_variants (upstream crates/engine/src/cmd/parameter_sweep.rs and
// crates/engine/src/schema/parameter_sweep.rs at 0b976da3bc2406ccde5b057f049805e1a13a8ab6; behaviour re-implemented from
// reading, see ATTRIBUTION.md): what the design becomes when a parameter takes each of a list of values, or when several
// take a named set of values together. Each candidate is rebuilt in a copy that starts from the open design
// (ReadContext.withParameters), so the design, its history, undo and redo stay as they are. Their parameters, limits,
// refusals and result fields are upstream's.
//
// Where NuoCAD differs:
// - No joints and no masses yet: `joints_lost`, `joints_flipped` and `mass_g` are left out, so no reply reads as if they
//   had been checked. The solver does not tell a solve that turned a triangle over, so `folded` is left out too.
// - `failed` holds every step that builds now and does not at the candidate: failed, skipped, or in conflict because what
//   it refers to is gone.
// - `requirements` is NuoCAD's: the design's requirements that are met now and are not at the candidate. They make a
//   candidate not ok, but its metrics are still given, as it did build.
// - Steps and sketches are named by their step ids, as everywhere here, with the timeline's name beside them.

import { KernelFailure } from "../../kernel/types.js";
import { badParams, fail, kernelFailed, ok, type Result } from "../errors.js";
import { componentInstances } from "../occurrences.js";
import { hasParameter, isParameterCommand } from "../parameters.js";
import { featureNamesOf, type ReplayState } from "../replay.js";
import { defineCommand, type ReadContext } from "../registry.js";
import { array, count, flag, integer, nullable, number, object, optional, string, text, type Infer, type Schema } from "../schema.js";

/** Upstream's limits (schema/parameter_sweep.rs). */
const MAX_VALUES = 200;
const MAX_VARIANTS = 12;
const MAX_VARIANT_PARAMETERS = 16;
const MAX_VARIANT_NAME = 80;
const MAX_VALUE_TEXT = 1000;
const MAX_BOUND = 1e9;

const bytes = (s: string) => new TextEncoder().encode(s).length;

/** A parameter's value: a finite number, or an expression's text, which stays text here (exprFields.ts). */
const isValue = (v: unknown): v is number | string => (typeof v === "number" ? Number.isFinite(v) : typeof v === "string" && v.trim() !== "" && bytes(v) <= MAX_VALUE_TEXT);
const VALUE_WORDS = `a finite number or a nonblank expression of at most ${MAX_VALUE_TEXT} bytes`;
const valueJson = { anyOf: [{ type: "number" }, { type: "string", minLength: 1, maxLength: MAX_VALUE_TEXT, pattern: "\\S" }] };
const value: Schema<number | string> = {
  kind: "text",
  optional: false,
  description: VALUE_WORDS,
  check: (v, at) => (isValue(v) ? null : { pointer: at, expected: VALUE_WORDS, got: v }),
  json: () => ({ ...valueJson, description: VALUE_WORDS }),
};

/** A variant's values, by parameter name. */
const valueSet: Schema<Record<string, number | string>> = {
  kind: "text",
  optional: false,
  description: `1 to ${MAX_VARIANT_PARAMETERS} existing parameters by name, each with ${VALUE_WORDS}; they change together, so one may read another's new value`,
  check: (v, at) => {
    if (v === null || typeof v !== "object" || Array.isArray(v)) return { pointer: at, expected: "an object {parameter: number | expression}", got: v };
    const entries = Object.entries(v);
    if (!entries.length || entries.length > MAX_VARIANT_PARAMETERS) return { pointer: at, expected: `an object of 1 to ${MAX_VARIANT_PARAMETERS} parameters`, got: entries.length };
    const wrong = entries.find(([, x]) => !isValue(x));
    return wrong ? { pointer: `${at}/${wrong[0].replace(/~/g, "~0").replace(/\//g, "~1")}`, expected: VALUE_WORDS, got: wrong[1] } : null;
  },
  json() {
    return { type: "object", minProperties: 1, maxProperties: MAX_VARIANT_PARAMETERS, additionalProperties: valueJson, description: this.description };
  },
};

const step = { name: string("its name in the timeline") };
const changes = object(
  {
    failed: array(object({ feature: string("the step"), ...step, error: string() }), {}, "steps that build now and do not here"),
    warned: array(object({ feature: string("the step"), ...step, warning: string() }), {}, "steps that build here with a warning they do not have now"),
    sketches_flipped: array(object({ sketch: string("the sketch's step"), ...step, degrees: number() }), {}, "sketches whose plane's normal turned more than 90° from where it is now"),
    sketches_failed: array(object({ sketch: string("the sketch's step"), ...step, failing: array(string()) }), {}, "sketches that solve now and do not here, with the constraints that fail"),
    requirements: array(object({ requirement: string("the requirement's step"), prose: string(), status: string("fail, conflict or unknown"), why: nullable(string()) }), {}, "requirements that are met now and are not here"),
  },
  "what goes wrong here that does not in the design as it is",
);
type Changes = Infer<typeof changes>;

const metrics = object({
  bodies: integer("a component's bodies once for each of its places"),
  open_bodies_skipped: integer("open surface bodies, which enclose no volume"),
  unmeasured_bodies: integer("bodies the kernel could not measure: they are not in the volume"),
  volume_mm3: number("the closed bodies' volume together, at every place"),
});
type Metrics = Infer<typeof metrics>;

/** What the design looks like at one set of values. */
interface Look {
  /** Per step that did not build: why. */
  readonly errors: ReadonlyMap<string, string>;
  readonly warnings: ReadonlyMap<string, string>;
  readonly state: ReplayState;
}

function lookAt(state: ReplayState): Look {
  const errors = new Map<string, string>(), warnings = new Map<string, string>();
  for (const s of state.steps) {
    if (isParameterCommand(s.command)) continue;
    if (s.status === "failed" || s.status === "skipped" || s.status === "conflict") errors.set(s.stepId, s.error ?? s.conflict?.phrase ?? s.status);
    else if (s.status === "ok" && s.warning) warnings.set(s.stepId, s.warning);
  }
  return { errors, warnings, state };
}

/** The angle between two directions, in degrees to a tenth. */
function degreesBetween(a: readonly number[], b: readonly number[]): number {
  const cos = a.reduce((sum, x, i) => sum + x * b[i]!, 0) / (Math.hypot(...a) * Math.hypot(...b));
  return Math.round((Math.acos(Math.min(1, Math.max(-1, cos))) * 1800) / Math.PI) / 10;
}

/** What changed from `base` (the design as it is) to `at` (at one set of values). */
function compare(base: Look, at: Look, names: (step: string) => string | undefined): Changes {
  // A step an extension generates at these values alone is in no timeline: it goes by its command.
  const nameOf = (id: string) => names(id) ?? at.state.steps.find((s) => s.stepId === id)?.command ?? id;
  const failed = [...at.errors].filter(([id]) => !base.errors.has(id)).map(([feature, error]) => ({ feature, name: nameOf(feature), error }));
  const warned = [...at.warnings].filter(([id, w]) => base.warnings.get(id) !== w).map(([feature, warning]) => ({ feature, name: nameOf(feature), warning }));
  const sketches_flipped: Changes["sketches_flipped"] = [], sketches_failed: Changes["sketches_failed"] = [];
  for (const [id, now] of at.state.sketches) {
    const was = base.state.sketches.get(id);
    if (!was) continue;
    const degrees = degreesBetween(now.frame.normal, was.frame.normal);
    if (degrees > 90) sketches_flipped.push({ sketch: id, name: nameOf(id), degrees });
    if (now.report.status === "failed" && was.report.status !== "failed") sketches_failed.push({ sketch: id, name: nameOf(id), failing: [...now.report.conflicting] });
  }
  const unmet = (s: string) => s === "fail" || s === "conflict" || s === "unknown";
  const before = new Map(base.state.requirements.map((r) => [r.step, r.status]));
  const requirements = at.state.requirements.filter((r) => unmet(r.status) && !unmet(before.get(r.step) ?? "")).map((r) => ({ requirement: r.step, prose: r.prose, status: r.status, why: r.why }));
  return { failed, warned, sketches_flipped, sketches_failed, requirements };
}

/** Whether something no longer builds, or builds the other way round (upstream has_regressions). */
const regressed = (c: Changes) => c.failed.length + c.sketches_flipped.length + c.sketches_failed.length > 0;

/** The bodies as the world shows them (worldBodies), a component's once for each of its places. A place changes neither
 *  whether a body is closed nor its volume, so each is measured where it was built. */
function measured(state: ReplayState, replayer: ReadContext["replayer"]): Metrics {
  const instances = componentInstances(state.occurrences);
  let bodies = 0, open = 0, unmeasured = 0, volume = 0;
  for (const { body, component } of state.bodies.values()) {
    // A body of a component placed nowhere is drawn where it is built.
    const places = instances.get(component)?.length ?? 1;
    bodies += places;
    try {
      const m = replayer.measure(body);
      if (!m.closed) open += places;
      else if (m.volume_mm3 === null || !Number.isFinite(m.volume_mm3)) unmeasured += places;
      else volume += places * m.volume_mm3;
    } catch (e) {
      if (!(e instanceof KernelFailure)) throw e;
      unmeasured += places;
    }
  }
  return { bodies, open_bodies_skipped: open, unmeasured_bodies: unmeasured, volume_mm3: volume };
}

/** The design's names for its steps, as the timeline has them; a step without a row there by its command. */
function stepNames(doc: ReadContext): (step: string) => string | undefined {
  const names = featureNamesOf(doc.folded, doc.state.deletedSteps);
  return (id) => names.get(id) ?? doc.folded.steps.find((s) => s.stepId === id)?.command;
}

/** The refusal when the kernel runs short of memory after `done` of `all` candidates. */
const outOfMemory = (id: string, done: number, all: number, what: string) =>
  fail(kernelFailed(id, `the geometry kernel ran short of memory after ${done} of ${all} ${what}`, `try fewer ${what} a call, about ${Math.max(1, Math.floor(done / 2))}: the memory is free again some time after each`));

const unknownParameter = (id: string, pointer: string, name: string) => badParams(id, pointer, `a parameter of the design (no parameter \`${name}\`: parameters.list shows them)`, name);
const tenth = (ms: number) => Math.round(ms * 10) / 10;

const variantsParams = object({
  variants: array(
    object({ name: text(MAX_VARIANT_NAME, "a label of its own, not blank"), set: valueSet }),
    { min: 1, max: MAX_VARIANTS },
    "the candidates, each starting from the open design",
  ),
});

const variantsResult = object({
  baseline: metrics,
  results: array(
    object({
      name: string(),
      ms: number("how long the rebuild took"),
      ok: flag("it built, could be measured, and nothing that holds now is lost"),
      error: optional(string("why the parameters do not take these values; nothing was built")),
      diagnostics: optional(changes),
      metrics: optional(metrics),
    }),
    {},
    "one entry a variant, in the order given",
  ),
});

export type ParameterVariantsParams = Infer<typeof variantsParams>;
export type ParameterVariantsResult = Infer<typeof variantsResult>;

const VARIANTS = "inspect.parameter_variants";

export const inspectParameterVariants = defineCommand({
  id: VARIANTS,
  effects: "read-only",
  summary: "Compare up to 12 named sets of parameter values, each rebuilt in a copy of the design: volume and body counts beside the design's own, and what no longer builds, turns over or misses a requirement. Nothing is changed.",
  params: variantsParams,
  result: variantsResult,
  supported: ["variants (1 to 12: name, and set of 1 to 16 existing parameters, each a number or an expression)", "baseline: the design as it is"],
  rejected: ["mass_g (not worked out for a candidate yet; inspect.center_of_mass weighs the design as it is)", "joints_lost, joints_flipped (joints not ported)", "folded (the solver does not report it)", "suppress in a variant (upstream #43841 at ca999a7d371d)"],
  check: (p) => {
    const seen = new Set<string>();
    for (const [i, v] of p.variants.entries()) {
      const label = v.name.trim();
      if (!label || bytes(v.name) > MAX_VARIANT_NAME || seen.has(label)) return badParams(VARIANTS, `/variants/${i}/name`, `a distinct nonblank name (at most ${MAX_VARIANT_NAME} bytes)`, v.name);
      seen.add(label);
    }
    return null;
  },
  read: (p, doc): Result<ParameterVariantsResult> => {
    for (const [i, v] of p.variants.entries()) {
      const unknown = Object.keys(v.set).find((n) => !hasParameter(doc.state.parameters, n));
      if (unknown !== undefined) return fail(unknownParameter(VARIANTS, `/variants/${i}/set`, unknown));
    }
    const base = lookAt(doc.state), nameOf = stepNames(doc);
    const tryOne = (v: ParameterVariantsParams["variants"][number]): ParameterVariantsResult["results"][number] => {
      const { ms, built } = doc.withParameters(v.set);
      const head = { name: v.name, ms: tenth(ms) };
      if (!built.ok) return { ...head, ok: false, error: built.error.what };
      const diagnostics = compare(base, lookAt(built.value), nameOf);
      if (regressed(diagnostics)) return { ...head, ok: false, diagnostics };
      const m = measured(built.value, doc.replayer);
      return { ...head, ok: m.unmeasured_bodies === 0 && diagnostics.requirements.length === 0, diagnostics, metrics: m };
    };
    const results: ParameterVariantsResult["results"][number][] = [];
    for (const v of p.variants) {
      if (doc.shortOfMemory()) return outOfMemory(VARIANTS, results.length, p.variants.length, "variants");
      results.push(tryOne(v));
    }
    return ok({ baseline: measured(doc.state, doc.replayer), results });
  },
});

const bound = (which: string): Schema<number> => {
  const expected = `a number from -${MAX_BOUND} to ${MAX_BOUND}`;
  return {
    ...number(which),
    check: (v, at) => (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= MAX_BOUND ? null : { pointer: at, expected, got: v }),
    json: () => ({ type: "number", minimum: -MAX_BOUND, maximum: MAX_BOUND, "x-kind": "number", description: which }),
  };
};

const sweepParams = object({
  parameter: text(undefined, "the parameter, by name (parameters.list)"),
  values: optional(nullable(array(value, { min: 1, max: MAX_VALUES }, "the values it takes in turn; or give `from` and `to`"))),
  from: optional(nullable(bound("the first value of an even sweep, with `to`"))),
  to: optional(nullable(bound("the last value of an even sweep, with `from`"))),
  steps: optional(nullable(count(1, MAX_VALUES - 1, "with `from` and `to`: the steps between them (default 10), so one value more"))),
});

const sweepResult = object({
  parameter: string(),
  results: array(
    object({
      value,
      ms: number("how long the rebuild took"),
      ok: flag("nothing that holds now is lost"),
      error: optional(string("why the parameter does not take this value; nothing was built")),
      ...Object.fromEntries(Object.entries(changes.properties).map(([k, s]) => [k, optional(s as Schema<unknown>)])) as { [K in keyof Changes]: ReturnType<typeof optional<Schema<Changes[K]>>> },
    }),
    {},
    "one entry a value, in order",
  ),
  summary: object({
    values: integer(),
    ok: integer(),
    slowest_ms: number(),
    failed: integer(),
    sketches_flipped: integer(),
    sketches_failed: integer(),
    requirements: integer(),
  }, "how many values show each"),
});

export type ParameterSweepParams = Infer<typeof sweepParams>;
export type ParameterSweepResult = Infer<typeof sweepResult>;

const SWEEP = "inspect.parameter_sweep";

export const inspectParameterSweep = defineCommand({
  id: SWEEP,
  effects: "read-only",
  summary: "Rebuild the design in a copy at each of up to 200 values of one parameter, and say at which ones a step stops building, a sketch plane turns over, a sketch no longer solves or a requirement is missed. Nothing is changed.",
  params: sweepParams,
  result: sweepResult,
  supported: ["values (1 to 200 numbers or expressions)", "from, to, steps (an even sweep)"],
  rejected: ["joints_lost, joints_flipped (joints not ported)", "folded (the solver does not report it)"],
  check: (p) => {
    const even = p.from != null && p.to != null;
    if (p.values != null ? p.from != null || p.to != null : !even) return badParams(SWEEP, "/values", "given, or `from` and `to` instead of it", p.values ?? null);
    return null;
  },
  read: (p, doc): Result<ParameterSweepResult> => {
    if (!hasParameter(doc.state.parameters, p.parameter)) return fail(unknownParameter(SWEEP, "/parameter", p.parameter));
    const steps = p.steps ?? 10;
    const values = p.values ?? Array.from({ length: steps + 1 }, (_, i) => p.from! + ((p.to! - p.from!) * i) / steps);
    const base = lookAt(doc.state), nameOf = stepNames(doc);
    const summary = { values: values.length, ok: 0, slowest_ms: 0, failed: 0, sketches_flipped: 0, sketches_failed: 0, requirements: 0 };
    const tryOne = (v: number | string): ParameterSweepResult["results"][number] => {
      const { ms, built } = doc.withParameters({ [p.parameter]: v });
      const head = { value: v, ms: tenth(ms) };
      summary.slowest_ms = Math.max(summary.slowest_ms, head.ms);
      if (!built.ok) return { ...head, ok: false, error: built.error.what };
      const c = compare(base, lookAt(built.value), nameOf);
      for (const k of ["failed", "sketches_flipped", "sketches_failed", "requirements"] as const) if (c[k].length) summary[k]++;
      const holds = !regressed(c) && c.requirements.length === 0;
      if (holds) summary.ok++;
      return { ...head, ok: holds, ...c };
    };
    const results: ParameterSweepResult["results"][number][] = [];
    for (const v of values) {
      if (doc.shortOfMemory()) return outOfMemory(SWEEP, results.length, values.length, "values");
      results.push(tryOne(v));
    }
    return ok({ parameter: p.parameter, results, summary });
  },
});
