// inspect.compare_designs: which bodies were added, removed or changed between two design files or two states of one
// design. NuoCAD's own command: upstream solidcraft has the comparison as a function of its engine only
// (crates/engine/src/version_compare.rs at 5961549b18a79fff4998c2c76256fa1725186794), whose field names and words are kept
// here. The work and what NuoCAD adds: ../compareDesigns.ts; the decisions: docs/plans/2026-12-25-compare-designs.md.

import { compareDesigns, type DesignsCompared } from "../compareDesigns.js";
import { badParams, fail, kernelFailed, ok } from "../errors.js";
import { defineCommand } from "../registry.js";
import { COMPARE_DESIGNS_PARAMS as params, COMPARE_DESIGNS_SUMMARY, DEFAULT_TOLERANCE } from "../compare-designs-params.js";
import { array, flag, integer, nullable, number, object, oneOf, optional, string, type Infer } from "../schema.js";

const ID = "inspect.compare_designs";
/** How long a comparison may take (ms), as upstream's command line has it: past it there is no answer rather than half. */
export const TIME_LIMIT = 300_000;

const stepSaid = { step: string("its step id"), command: string() };
const listed = { ...stepSaid, name: nullable(string()), intent: string() };
const volume = nullable(number("mm³; null when it encloses none, or the design has no such body"));
const result = object({
  verdict: string("the comparison in a sentence"),
  a: object({ revision: integer(), bodies: integer() }),
  b: object({ revision: integer(), bodies: integer() }),
  counts: object({ added: integer(), removed: integer(), changed: integer(), not_compared: integer(), unchanged: integer() }),
  bodies: array(
    object({
      body: string("its name; \"old → new\" when it was renamed"),
      change: oneOf(["added", "removed", "changed", "not_compared", "unchanged"], "not_compared: it is in both, but its shapes could not be compared (`warnings` says why)"),
      volume_a: volume,
      volume_b: volume,
      name_a: nullable(string()),
      name_b: nullable(string()),
      matched_by: nullable(oneOf(["step", "name", "shape"], "how the two were known to be one body: the same step made both, their equal name, or a similar volume, area, size and place")),
      deviation_mm: nullable(number("how far apart the two surfaces are at most")),
      moved: flag("its component stands elsewhere"),
      from: array(string(), {}, "an added body: the bodies it was copied, split off or made from, by their names in a (in b where a has none)"),
      removed_by: nullable(object(stepSaid, "a removed body: the step that used it up; null when no step of b did (its own step is gone)")),
      into: array(string(), {}, "the bodies `removed_by` made or changed, or what later steps joined those into: what it was joined into or cut; without `removed_by`, the body it is a piece of, split in a only"),
      steps: array(string(), {}, "the steps of `steps` it is built from, and for a moved one those that place its component: why it changed"),
    }),
    {},
    "added, removed, changed, then unchanged; by name within",
  ),
  steps: nullable(
    object(
      {
        added: array(object(listed), {}, "steps only b has"),
        removed: array(object(listed), {}, "steps only a has"),
        changed: array(object({ ...listed, params: array(object({ key: string(), a: nullable(string()), b: nullable(string()) }), {}, "the params that differ, as JSON text; null: absent"), rebound: flag("a lost reference of the step was given another face, edge or body") })),
        unlisted: integer("steps beyond the 200 listed of each kind"),
      },
      "the steps that differ; null when the designs share no history",
    ),
  ),
  pieces: optional(array(object({ side: oneOf(["a", "b"]), body: string(), change: oneOf(["added", "removed", "changed"]), mesh: object({ positions: array(number(), {}, "xyz per vertex, mm"), indices: array(integer()) }) }), {}, "with `evidence`: added and removed bodies whole, and the part of a changed body's surface that differs, on each side")),
  tolerance_mm: number(),
  limited: flag("a cap was hit: the pieces are coarser, or too many bodies were left to pair by shape"),
  warnings: array(string()),
});

export type CompareDesignsParams = Infer<typeof params>;
export type CompareDesignsResult = Infer<typeof result>;

class OutOfTime extends Error {}

const bodiesAre = (n: number) => (n === 1 ? "1 body is" : `${n} bodies are`);

/** The comparison in a sentence, in the words of upstream's command line (its pull request #37339). */
function verdictOf(counts: CompareDesignsResult["counts"], tolerance: number): string {
  const within = `(tolerance ${tolerance.toFixed(4)} mm)`;
  const differ = ([["added", counts.added], ["removed", counts.removed], ["changed", counts.changed], ["not compared", counts.not_compared]] as const).filter(([, n]) => n > 0);
  if (!differ.length) return counts.unchanged ? `no change: ${bodiesAre(counts.unchanged)} the same ${within}` : "no change: neither design has a body";
  return `${differ.map(([what, n]) => `${n} ${what}`).join(", ")}; ${counts.unchanged} unchanged ${within}`;
}

export const inspectCompareDesigns = defineCommand({
  id: ID,
  own: true,
  effects: "read-only",
  summary: COMPARE_DESIGNS_SUMMARY,
  params,
  result,
  supported: ["a, b: {file}, {revision}, both, or {} for the open design now", "tolerance (mm)", "evidence (the differing surfaces, for a view to draw)"],
  rejected: ["upstream's default tolerance of 0.1 % of the size (0.01 mm, as inspect.compare)"],
  check: (p) => {
    for (const [key, s] of [["a", p.a], ["b", p.b]] as const) if (typeof s?.revision === "number" && s.revision < 0) return badParams(ID, `/${key}/revision`, "a revision from 0", s.revision);
    return null;
  },
  read: (p, doc) => {
    const until = Date.now() + TIME_LIMIT;
    const a = doc.designAt(p.a, "/a", "A");
    if (!a.ok) return a;
    const b = doc.designAt(p.b ?? {}, "/b", "B");
    if (!b.ok) return b;
    const tol = p.tolerance ?? DEFAULT_TOLERANCE;
    let c: DesignsCompared;
    try {
      c = compareDesigns(a.value, b.value, doc.replayer, {
        tolerance: tol,
        evidence: p.evidence ?? false,
        tick: () => {
          if (Date.now() > until) throw new OutOfTime();
        },
      });
    } catch (e) {
      if (e instanceof OutOfTime) return fail(kernelFailed(ID, `the comparison ran past its time limit of ${TIME_LIMIT / 1000} s`, "compare single bodies with inspect.compare, or give a larger `tolerance`"));
      throw e;
    }
    const count = (change: string) => c.bodies.filter((r) => r.change === change).length;
    const counts = { added: count("added"), removed: count("removed"), changed: count("changed"), not_compared: count("not_compared"), unchanged: count("unchanged") };
    const bodiesIn = (of: "name_a" | "name_b") => c.bodies.filter((r) => r[of] !== null).length;
    return ok({
      verdict: verdictOf(counts, tol),
      a: { revision: a.value.revision, bodies: bodiesIn("name_a") },
      b: { revision: b.value.revision, bodies: bodiesIn("name_b") },
      counts,
      bodies: c.bodies as CompareDesignsResult["bodies"],
      steps: c.steps as CompareDesignsResult["steps"],
      ...(c.pieces ? { pieces: c.pieces as unknown as NonNullable<CompareDesignsResult["pieces"]> } : {}),
      tolerance_mm: tol,
      limited: c.limited,
      warnings: [...c.warnings],
    });
  },
});
