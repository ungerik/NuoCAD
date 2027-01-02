// Features as something an agent can carry: read out of the design as a recipe, changed, and landed again here or in another
// design. timeline.inspect, timeline.export_script, timeline.paste, timeline.edit, timeline.rename and body.rename
// (src/ops/commands/recipe.ts) are built from this. Upstream keeps features on a clipboard and writes scripts for its command
// line (crates/engine/src/cmd/clipboard.rs, script.rs and edit.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd); here the
// recipe is the call's own value, so nothing is remembered between calls and a recipe can be looked at before it lands.
//
// The steps are copied as component.break_link copies them (historyCopy.ts): each keeps what it decided when it landed, so
// curve ids, picked faces and targets mean in the copy what they meant in the original.

import { applyDir, applyPoint, invertRigid, isIdentityMat, mulMat, placeFrame, translationMat, type Mat34 } from "../../geom/placement.js";
import { dist3 } from "../../geom/vec3.js";
import type { Frame, Vec3 } from "../../kernel/types.js";
import { isFoldOp, RENAME_COMMAND, ROOT_COMPONENT, SUPPRESS_COMMAND, type Decided, type Entry, type Folded, type FoldedStep } from "../../log/document.js";
import { canonical } from "../../util/json.js";
import { uniqueBodyName } from "../bodyMotion.js";
import { patternGrid, patternIndex, SOLID_PATTERNS, type SolidPatternCommand } from "../bodyPattern.js";
import type { Meta, OpResult } from "../cadops.js";
import { isConstructCommand } from "../construct.js";
import { badParams, disabled, fail, ok, type Result } from "../errors.js";
import { references } from "../expr.js";
import { renamer, renameInStep, stepReads } from "../exprFields.js";
import { resolveComponent } from "../components.js";
import { componentWorld } from "../occurrences.js";
import { EDGE_PLACES, movedPlaces } from "../edgePlaces.js";
import { recordedSources, SOURCES } from "../sources.js";
import { BODY_PARAMS, copiedStep, firstNamed, namedInRoles, type CopyMap } from "../historyCopy.js";
import { DESIGN_BODY } from "../linkedDesign.js";
import { drivenOf, findParam, nameTaken, readsOf } from "../parameters.js";
import { extensionSchema } from "../paramops.js";
import { isPrimitive, placeKey } from "../primitives.js";
import { namesBody } from "../replay.js";
import { makerStep, PLACE_MARK } from "../roles.js";
import { faceFrame, flipAxis, flipFrame, parseFacePlane, resolveFrame } from "../sketchplane.js";
import { wiresOf } from "../../sketch/wire.js";
import { featureByKey, featuresOf, groupOf, usedBy, type Feature } from "../timeline.js";
import { withContext, type AgentHost } from "./host.js";
import { harmOf, harmRefused, impactOf, type Side } from "./impact.js";
import { RECIPE_FORMAT } from "./recipeFormat.js";

/** As it would be read back from a file: without what JSON leaves out. */
const json = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const ASSET = /assets\/[0-9a-f]{64}\.[a-z0-9]+/g;

export interface RecipeStep {
  readonly step: string;
  readonly command: string;
  readonly params: Record<string, unknown>;
  readonly intent?: string;
  readonly decided?: Record<string, unknown>;
  readonly owner?: string;
  readonly local?: string;
  readonly suppressed?: true;
}
export interface Recipe {
  readonly format: typeof RECIPE_FORMAT;
  readonly features: readonly { readonly feature: string; readonly name: string }[];
  readonly steps: readonly RecipeStep[];
  readonly parameters: readonly { readonly name: string; readonly expression: string; readonly unit?: string; readonly comment?: string }[];
  readonly driven: readonly { readonly name: string; readonly sketch: string; readonly constraint: string }[];
  /** What it builds on that is not in it. */
  readonly uses: readonly { readonly step: string; readonly command: string; readonly name: string; readonly body?: string }[];
  readonly files: readonly string[];
}

/** The design as a recipe is read from it. */
export interface RecipeSource extends Side {
  readonly stored: Folded;
  readonly answered: ReadonlyMap<string, FoldedStep>;
}

const PLACING = /^(component|occurrence|joint)\./;

/** The features asked for, in the order of the timeline, or what is wrong with a key. */
export function featuresAsked(side: Side, id: string, keys: readonly string[] | undefined, at = "/features"): Result<Feature[]> {
  const all = featuresOf(side.state, side.folded);
  if (!keys) return ok(all);
  const wanted = new Set<string>();
  for (const [i, key] of keys.entries()) {
    const f = featureByKey(all, side.folded, key);
    if ("error" in f) return fail(badParams(id, `${at}/${i}`, `a feature of the timeline, by its step id or its name: ${f.error}`, key));
    wanted.add(f.id);
  }
  return ok(all.filter((f) => wanted.has(f.id)));
}

/** The recipe of `features`. `whole`: with every feature they build on, so that it stands on its own. */
export function recipeOf(src: RecipeSource, id: string, features: readonly Feature[], whole: boolean, stays = false): Result<Recipe> {
  const { folded, state, stored } = src, all = featuresOf(state, folded), ids = new Set(folded.steps.map((s) => s.stepId));
  const owner = new Map(all.flatMap((f) => [...groupOf(folded, f.id)].map((s) => [s, f] as const)));
  const taken = new Set(features.map((f) => f.id)), bySteps = new Map(folded.steps.map((s) => [s.stepId, s]));
  const live = (s: FoldedStep) => (!folded.retracted.has(s.stepId) || folded.suppressed?.has(s.stepId) === true) && !state.deletedSteps.has(s.stepId);
  // The parameters the values of steps read, and those these read.
  const table = state.parameters, written = new Map(stored.steps.map((s) => [s.stepId, s]));
  const readBy = (steps: Iterable<FoldedStep>): Set<string> => {
    const wanted = new Set<string>();
    const want = (names: Iterable<string>): void => {
      for (const n of names) {
        if (wanted.has(n) || !(findParam(table, n) ?? drivenOf(table, n))) continue;
        wanted.add(n);
        const p = findParam(table, n);
        if (p) want(readsOf(p));
      }
    };
    for (const s of steps) want(stepReads(s.command, s.params, extensionSchema));
    return wanted;
  };
  const linked = new Set(folded.steps.filter((s) => s.command === DESIGN_BODY).map((s) => s.stepId)), there = new Set(folded.steps.filter(live).map((s) => s.stepId));
  // A feature on a body that was joined or cut names its faces by the steps that made them, so it needs those as well.
  const builtOn = (s: FoldedStep): string[] => [...usedBy(s, ids), ...namedInRoles(s.params, there, linked)];
  if (whole) {
    // A cut, a join, an emboss or a hole that names no bodies builds on those it changed all the same.
    const results = new Map(state.steps.map((s) => [s.stepId, s])), eaten = new Map<string, string[]>();
    for (const [maker, by] of state.consumedBy) eaten.set(by, [...(eaten.get(by) ?? []), maker]);
    const changed = (s: string): string[] => [...(results.get(s)?.bodies?.map((b) => b.maker) ?? []), ...(state.makerOf.has(s) ? [state.makerOf.get(s)!] : []), ...(eaten.get(s) ?? [])].map(makerStep);
    for (const queue = [...taken]; queue.length; ) {
      const group = [...groupOf(folded, queue.pop()!)], reads = readBy(group.flatMap((s) => written.get(s) ?? []));
      // A dimension with a parameter's name is made by its sketch.
      for (const u of [...group.flatMap((s) => [...builtOn(bySteps.get(s)!), ...changed(s)]), ...table.driven.filter((d) => reads.has(d.name)).map((d) => d.sketch)]) {
        const f = owner.get(u);
        if (f && !taken.has(f.id)) taken.add(f.id), queue.push(f.id);
      }
    }
  }
  const chosen = all.filter((f) => taken.has(f.id)), own = new Set(chosen.flatMap((f) => [...groupOf(folded, f.id)]));
  const steps = stored.steps.filter((s) => own.has(s.stepId) && live(s)).map((s) => src.answered.get(s.stepId) ?? s);
  const placed = steps.find((s) => PLACING.test(s.command));
  if (placed) return fail(disabled(id, `${owner.get(placed.stepId)?.name ?? placed.stepId} makes components, which a recipe of features does not hold`, "component.extract (a component as a design of its own) or component.paste_new (a copy of it here)"));
  if (state.openSketch && own.has(state.openSketch)) return fail(disabled(id, `sketch ${state.openSketch} is being edited`, "sketch.finish"));
  const made = new Map([...state.bodies].map(([name, b]) => [makerStep(b.maker), name]));
  const uses = new Set(steps.flatMap(builtOn).filter((u) => !own.has(u)));
  const wanted = readBy(steps);
  // A copy within the design (`stays`) goes on reading it there.
  const outside = stays ? undefined : table.driven.find((d) => wanted.has(d.name) && !own.has(d.sketch));
  if (outside) return fail(withContext(disabled(id, `a value reads ${outside.name}, a dimension of sketch ${owner.get(outside.sketch)?.name ?? outside.sketch}, which is not among the features`, "that sketch among the features, or build_on: \"include\""), { feature: outside.sketch }));
  return ok({
    format: RECIPE_FORMAT,
    features: chosen.map((f) => ({ feature: f.id, name: f.name })),
    steps: steps.map((s) => stepRecord(s, folded)),
    parameters: table.params.filter((p) => wanted.has(p.name)).map((p) => ({ name: p.name, expression: p.expression, ...(p.unit ? { unit: p.unit } : {}), ...(p.comment ? { comment: p.comment } : {}) })),
    driven: table.driven.filter((d) => own.has(d.sketch)).map((d) => ({ name: d.name, sketch: d.sketch, constraint: d.constraint })),
    uses: folded.steps.filter((s) => uses.has(s.stepId)).map((s) => ({ step: s.stepId, command: s.command, name: owner.get(s.stepId)?.name ?? state.components.get(s.stepId)?.name ?? s.command, ...(made.has(s.stepId) ? { body: made.get(s.stepId)! } : {}) })),
    files: [...new Set(JSON.stringify(steps.map((s) => [s.params, s.decided])).match(ASSET) ?? [])],
  });
}

export function stepRecord(s: FoldedStep, folded: Folded): RecipeStep {
  const { feature_frames: _frames, ...decided } = (s.decided ?? {}) as Record<string, unknown>;
  void _frames;
  return json({ step: s.stepId, command: s.command, params: s.params, intent: s.intent, ...(Object.keys(decided).length ? { decided } : {}), ...(s.owner !== undefined ? { owner: s.owner } : {}), ...(s.local !== undefined ? { local: s.local } : {}), ...(folded.suppressed?.has(s.stepId) ? { suppressed: true as const } : {}) }) as unknown as RecipeStep;
}

export interface PasteParams {
  readonly features?: readonly string[];
  readonly recipe?: Recipe;
  readonly uses?: Readonly<Record<string, string>>;
  readonly parameters?: "refuse" | "keep_ours" | "rename";
  readonly component?: string;
  readonly translate?: readonly [number, number, number];
  readonly before?: string;
  readonly after?: string;
}

/** The steps whose values name no place of the world: they go where the sketches and bodies they name go. */
export const FOLLOWS = /^(solid\.(extrude|fillet|chamfer|vertex_chamfer|offset_face|combine|shell|pipe|sweep|loft|emboss|engrave|rib|web|remove|thread|pattern\.rectangular|pattern\.path)|surface\.(thicken|extrude|loft|sweep|stitch|unstitch|offset|patch|extend|reverse_normal|fillet|chamfer|blend)|sketch\..*)$/;

/** Among them, the values that name a place of the world or a way through it all the same: they are taken along. */
const PLACES: Readonly<Record<string, readonly string[]>> = {
  "solid.extrude": ["to", "to.point"], "solid.hole": ["to", "to.point"], "solid.thread": ["from"], "surface.patch": ["points.*"], "surface.extend": ["up_to.origin"],
  "surface.blend": ["seam.*"], "surface.fillet": ["a.point", "b.point"], "surface.chamfer": ["a.point", "b.point"],
};
const WAYS: Readonly<Record<string, readonly string[]>> = {
  "solid.pattern.rectangular": ["dir1", "dir2"], "solid.sweep": ["orientation", "orientation.direction"], "surface.sweep": ["orientation"],
  "solid.hole": ["direction"], "solid.rib": ["pull"], "solid.web": ["pull"], "surface.extend": ["up_to.normal"],
};
const AXES: Readonly<Record<string, Vec3>> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };

/** A point or a direction among a step's values, as [x, y, z] or {x, y, z}; null for anything else. */
function vectorOf(v: unknown): Vec3 | null {
  const q = Array.isArray(v) ? v : v !== null && typeof v === "object" && "x" in v ? [v.x, (v as { y?: unknown }).y, (v as { z?: unknown }).z] : null;
  return q?.length === 3 && q.every((x) => typeof x === "number") ? (q as unknown as Vec3) : null;
}
/** `v` with what stands at `path` ("a.b", `*` every item) put through `to`. */
function changedAt(v: unknown, path: readonly string[], to: (x: unknown) => unknown): unknown {
  if (!path.length) return to(v);
  if (v === null || typeof v !== "object") return v;
  const [key, ...rest] = path as [string, ...string[]];
  if (Array.isArray(v)) return key === "*" ? v.map((x) => changedAt(x, rest, to)) : v;
  return Object.hasOwn(v, key) ? { ...v, [key]: changedAt((v as Record<string, unknown>)[key], rest, to) } : v;
}
/** What a moved step may name that stays where it is: the bodies it joins or cuts, and what an extrude runs to. */
const STAYS: ReadonlySet<string> = new Set(["targets", "target", "target_features", "to"]);
/** The face an emboss or an engraving goes onto stays as well, where its sketch goes along. */
const ON_FACE = /^solid\.(emboss|engrave)$/;
/** Whether a following step takes its shape from something that is not copied with it: one of the steps `ids` or the bodies
 *  `bodies`, or the design's own origin. Moved, it would be half here and half there. A face or an edge that one of the steps
 *  `own` made on a body that stays goes along with that step. A body is known by the step that made it (`decided`), as the
 *  name among the values may be another body's by now. */
function heldOutside(command: string, params: Readonly<Record<string, unknown>>, decided: Readonly<Record<string, unknown>>, own: ReadonlySet<string>, ids: ReadonlySet<string>, bodies: ReadonlySet<string>): boolean {
  const held = (v: unknown, body: boolean): boolean => {
    // What a sketch's own steps call `a` and `b` is no body.
    if (typeof v === "string") return (body && !command.startsWith("sketch.") && bodies.has(v)) || (firstNamed(v, ids) !== undefined && firstNamed(v, own) === undefined);
    if (Array.isArray(v)) return v.some((x) => held(x, body));
    if (v === null || typeof v !== "object") return false;
    if ("step" in v && ("role" in v || "index" in v)) return firstNamed(v, ids) !== undefined && firstNamed(v, own) === undefined;
    return Object.entries(v).some(([k, x]) => held(x, BODY_PARAMS.has(k)));
  };
  if (Object.entries(params).some(([k, v]) => !STAYS.has(k) && !(k === "face" && ON_FACE.test(command)) && (BODY_PARAMS.has(k) && decided[k] !== undefined ? held(decided[k], false) : held(v, BODY_PARAMS.has(k))))) return true;
  const origin = (v: unknown): boolean => (typeof v === "string" ? /^(origin|X|Y|Z|XY|XZ|YZ)$/i.test(v) : v !== null && typeof v === "object" && ["origin", "axis", "plane"].some((k) => k in v && ((v as Record<string, unknown>)[k] === true || origin((v as Record<string, unknown>)[k]))));
  return /^sketch\.(project|intersect|include_3d)$/.test(command) && Array.isArray(params["refs"]) && params["refs"].some(origin);
}
/** A following step's own places and ways taken along `by`; null where they cannot be. `turned`: `by` is no mere shift. */
function carriedValues(command: string, params: Record<string, unknown>, by: Mat34, turned: boolean): Record<string, unknown> | null {
  // Distances go to edges by the way these run in the world, and to the faces of an edge by which one faces up most.
  if (turned && /^(solid\.(vertex_)?chamfer|surface\.chamfer)$/.test(command) && ["distance2", "distance3", "angle"].some((k) => params[k] !== undefined)) return null;
  // One of the origin's planes stays where it is.
  if (command === "surface.extend" && ["XY", "XZ", "YZ"].includes(params["up_to"] as string)) return null;
  let out: unknown = params;
  for (const at of PLACES[command] ?? []) out = changedAt(out, at.split("."), (v) => { const q = vectorOf(v); return q ? applyPoint(by, q) : v; });
  if (turned) for (const at of WAYS[command] ?? []) out = changedAt(out, at.split("."), (v) => { const q = vectorOf(v) ?? (typeof v === "string" ? AXES[v] : undefined); return q ? applyDir(by, q) : v; });
  return out as Record<string, unknown>;
}

/** Lands the steps of a recipe under ids of their own, checks that each builds, and says what became of it. */
export function paste(h: AgentHost, source: () => RecipeSource, p: PasteParams, meta: Meta): Result<OpResult> {
  const id = "timeline.paste", before = h.now(), { state, folded } = before;
  if (state.openSketch) return fail(disabled(id, `sketch ${state.openSketch} is being edited`, "sketch.finish"));
  let recipe = p.recipe;
  if (!recipe) {
    const asked = featuresAsked(before, id, p.features);
    if (!asked.ok) return asked;
    const r = recipeOf(source(), id, asked.value, false, true);
    if (!r.ok) return r;
    recipe = r.value;
  }
  const here = new Map(folded.steps.filter((s) => !folded.retracted.has(s.stepId) || folded.suppressed?.has(s.stepId)).map((s) => [s.stepId, s]));
  const own = new Map(recipe.steps.map((s) => [s.step, s]));
  if (own.size !== recipe.steps.length) return fail(badParams(id, "/recipe/steps", "each step once", recipe.steps.length));
  const misplaced = recipe.steps.findIndex((s) => PLACING.test(s.command));
  if (misplaced >= 0) return fail(badParams(id, `/recipe/steps/${misplaced}/command`, "a step of a feature: components and placements are copied with component.paste_new", recipe.steps[misplaced]!.command));
  const history = recipe.steps.findIndex((s) => isFoldOp(s.command));
  if (history >= 0) return fail(badParams(id, `/recipe/steps/${history}/command`, "a step of a feature: this one changes the timeline itself, so call it after the paste", recipe.steps[history]!.command));
  // A step keeps to the bodies it had settled on, whatever they are called since: other names for them would say nothing.
  const answered = p.recipe ? source().answered : undefined;
  const same = (x: unknown, y: unknown) => canonical(json(x ?? null)) === canonical(json(y ?? null));
  for (const [i, s] of recipe.steps.entries()) {
    const was = answered?.get(s.step), other = was && ["targets", "target", "tools", "bodies", "body"].find((k) => s.decided?.[k] !== undefined && same(was.decided?.[k], s.decided[k]) && !same(was.params[k], s.params[k]));
    if (other) return fail(badParams(id, `/recipe/steps/${i}/params/${other}`, "the bodies it was exported with: paste it as it is, then change the copy's with timeline.edit", s.params[other]));
  }
  const home = p.component === undefined ? { id: h.activeComponent() } : resolveComponent(state, p.component);
  if ("error" in home) return fail(badParams(id, "/component", home.error, p.component));
  const target = home.id;

  // What it builds on that it does not hold: this design's own steps, or those `uses` puts in their place.
  const ids = new Map<string, string>(), names = new Map<string, string>();
  const bodyOf = (step: string) => [...state.bodies].find(([, b]) => makerStep(b.maker) === step)?.[0];
  for (const k of Object.keys(p.uses ?? {})) if (!recipe.uses.some((u) => u.step === k)) return fail(withContext(badParams(id, `/uses/${k}`, "a step the recipe uses and does not hold", k), { uses: recipe.uses }));
  for (const u of recipe.uses) {
    const given = p.uses?.[u.step], to = given ?? u.step, step = to === undefined ? undefined : (here.get(to) ?? here.get(featuresOf(state, folded).find((f) => f.name === to)?.id ?? ""));
    if (!step) return fail(withContext(badParams(id, `/uses/${u.step}`, `the step of this design that takes the place of ${u.name} (${u.command})${u.body ? `, which made the body ${u.body}` : ""}: a step id or a feature's name`, given), { uses: recipe.uses }));
    if (step.stepId !== u.step) ids.set(u.step, step.stepId);
    const body = bodyOf(step.stepId);
    if (u.body !== undefined && body !== undefined && u.body !== body) names.set(u.body, body);
  }
  const lost = recipe.files.find((f) => !h.assets.has(f));
  if (lost !== undefined) return fail(withContext(badParams(id, "/recipe/files", "files this design holds: insert the file here first (file.insert_step, file.insert_mesh, canvas.insert)", lost), { files: recipe.files }));

  // Ids that sort as the ones they stand for: a tie between faces is settled by their names, which hold them.
  const minted = recipe.steps.map(() => h.mintStep()).sort();
  [...own.keys()].sort().forEach((s, k) => ids.set(s, minted[k]!));

  // Names nobody has here.
  const taken = new Set([...state.bodies.keys(), ...[...here.values()].flatMap((s) => givenNames(s))]);
  for (const s of recipe.steps) for (const n of givenNames(s)) {
    if (names.has(n)) continue;
    const free = uniqueBodyName(n, (x) => taken.has(x));
    taken.add(free), names.set(n, free);
  }
  const features = new Set(featuresOf(state, folded).map((f) => f.name.toLowerCase()));
  const ownName = (name: string) => {
    const free = uniqueBodyName(name, (x) => features.has(x.toLowerCase()));
    features.add(free.toLowerCase());
    return free;
  };

  // Its parameters: one that is here with the same text is the same one.
  const table = state.parameters, renamed = new Map<string, string>(), added: Recipe["parameters"][number][] = [], kept: string[] = [];
  // A new name is none of this design's and none that comes in, whether it has been looked at yet or not.
  const held = new Set([...recipe.parameters, ...recipe.driven].map((x) => x.name));
  const free = (name: string) => {
    let out = name;
    for (let k = 2; held.has(out) || nameTaken(table, out); k++) out = `${name}_${k}`;
    held.add(out), renamed.set(name, out);
  };
  // The same text means something else where it reads one that comes in under another name.
  const other = new Set([...recipe.driven.filter((d) => nameTaken(table, d.name)), ...recipe.parameters.filter((q) => { const mine = findParam(table, q.name); return mine ? mine.expression !== q.expression : drivenOf(table, q.name) !== undefined; })].map((q) => q.name));
  // Copies within the design go on with its own parameters, unless they are asked to have theirs.
  for (let n = -1; (p.parameters === "rename" || (p.recipe !== undefined && p.parameters !== "keep_ours")) && n !== other.size; ) {
    n = other.size;
    for (const q of recipe.parameters) if (references(q.expression).some((x) => other.has(x))) other.add(q.name);
  }
  for (const [i, q] of recipe.parameters.entries()) {
    const mine = findParam(table, q.name);
    if (!mine && !drivenOf(table, q.name)) { added.push(q); continue; }
    if (mine && !other.has(q.name)) continue;
    if (p.parameters === "keep_ours" && mine) kept.push(q.name);
    else if (p.parameters === "rename") free(q.name), added.push(q);
    else return fail(withContext(badParams(id, "/parameters", `"keep_ours" (the copies follow this design's) or "rename" (the recipe's comes in under another name): ${q.name} is ${mine?.expression ?? "a dimension"} here and ${q.expression} in the recipe${mine?.expression === q.expression ? `, but ${references(q.expression).find((x) => other.has(x))} is another one there` : ""}`, p.parameters ?? "refuse"), { parameter: q.name, pointer_in_recipe: `/recipe/parameters/${i}` }));
  }
  for (const d of recipe.driven) if (nameTaken(table, d.name)) free(d.name);
  const rename = renamer(renamed);

  // Where the copies go: where the originals are in the world, and on by `translate`. Each original is in the component it
  // is in now (a sketch may have moved since it was made), and several may be in several.
  const homeOf = (step: string) => { const s = here.get(step); return s ? (state.stepComponent.get(step) ?? s.component ?? ROOT_COMPONENT) : target; };
  const world = (c: string) => componentWorld(state.occurrences, c), shifts = new Map<string, Mat34>();
  const shiftFrom = (from: string): Mat34 => {
    const known = shifts.get(from);
    if (known) return known;
    const by = mulMat(invertRigid(world(target)), mulMat(translationMat((p.translate ?? [0, 0, 0]) as Vec3), world(from)));
    shifts.set(from, by);
    return by;
  };
  // A step may have been changed since the recipe was taken: what it names of this design counts as well.
  const beside = [...here.keys()].filter((s) => !own.has(s)), outside = new Set([...recipe.uses.map((u) => ids.get(u.step) ?? u.step), ...beside]);
  const chosen = new Set(recipe.uses.filter((u) => ids.has(u.step)).map((u) => u.step));
  const copied = new Set(own.keys()), used = new Set([...recipe.uses.map((u) => u.step), ...beside]);
  const usedBodies = new Set([...recipe.uses.flatMap((u) => u.body ?? []), ...[...state.bodies].filter(([n, b]) => !names.has(n) && !own.has(makerStep(b.maker))).map(([n]) => n)]);
  const standing = own.size ? source().answered : undefined;

  const map: CopyMap = {
    ids, root: target, names,
    placements: new Set(state.occurrences.keys()),
    path: (path) => path,
    expressions: renamed.size ? (s) => ({ ...s.params, ...renameInStep(s.command, s.params, rename, extensionSchema) }) : null,
  };
  return h.unit(meta, (next) => {
    const at = (intent: string): { intent: string; operationId: string; at: string } => ({ intent, operationId: next(intent).operationId, at: h.stamp() });
    const op = (command: string, params: Record<string, unknown>, intent: string): Entry => ({ kind: "op", stepId: h.mintStep(), command, params: json(params), ...at(intent) }) as Entry;
    const entries: Entry[] = added.map((q) => op("parameters.add", { name: renamed.get(q.name) ?? q.name, expression: rename(q.expression), ...(q.unit ? { unit: q.unit } : {}), ...(q.comment ? { comment: q.comment } : {}) }, `Parameter ${renamed.get(q.name) ?? q.name}`));
    const otherFile: string[] = [], fallback: string[] = [], elsewhere: string[] = [], loose: string[] = [], holes: { step: string; values: Record<string, unknown> }[] = [];
    for (const s of recipe.steps) {
      const c = copiedStep({ stepId: s.step, command: s.command, params: s.params, intent: s.intent ?? meta.intent, ...(s.decided ? { decided: s.decided as Decided } : {}), ...(s.owner !== undefined ? { owner: s.owner } : {}), ...(s.local !== undefined ? { local: s.local } : {}) }, ROOT_COMPONENT, map);
      let params: Record<string, unknown> = { ...c.params };
      if ((s.command === "sketch.create" || isConstructCommand(s.command)) && typeof params["name"] === "string") params["name"] = ownName(params["name"]);
      let decided = c.decided;
      // On a body the caller chose in place of another one, a reference stands on the file that one reads now.
      const were = recordedSources({ ...(s.decided ? { decided: s.decided } : {}) }), picked = recordedSources({ ...(decided ? { decided } : {}) });
      if (picked.length && picked.length === were.length && were.some((w) => Object.keys(w.imports).some((k) => chosen.has(k.split("/")[0]!)))) {
        decided = { ...decided, [SOURCES]: picked.map((x, k) => ({ ...x, imports: Object.fromEntries(Object.entries(were[k]!.imports).flatMap(([key, was], n) => {
          const own = Object.keys(x.imports)[n] ?? key;
          if (!chosen.has(key.split("/")[0]!)) return [[own, was]];
          const now = Object.entries(h.importsOf(own));
          if (now.some(([, file]) => file !== was) && !otherFile.includes(s.step)) otherFile.push(s.step);
          return now;
        })) })) } as Decided;
      }
      const from = homeOf(s.step), by = shiftFrom(from);
      if (!isIdentityMat(by, 1e-9) && !s.owner) {
        const shift = by.every((v, k) => k % 4 === 3 || Math.abs(v - [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0][k]!) < 1e-12), d: Vec3 = [by[3]!, by[7]!, by[11]!];
        const moved = (v: unknown): unknown => (Array.isArray(v) ? v.map((x, k) => (typeof x === "number" ? x + d[k]! : `(${String(x)}) + (${d[k]!} mm)`)) : v);
        // This design's own sketch says where it lies, unless the recipe has another plane for it by now.
        const planeOf = (q: Readonly<Record<string, unknown>> | undefined) => canonical(json({ plane: q?.["plane"], flip: q?.["flip"] }));
        const same = s.command === "sketch.create" && here.has(s.step) && planeOf(standing?.get(s.step)?.params) === planeOf(s.params);
        const sketch = same ? state.sketches.get(s.step) : undefined, free = s.command === "sketch.create" && !sketch ? freePlane(s.params) : null;
        const links = s.command.startsWith("sketch.") && firstNamed([params, decided], outside) !== undefined;
        if (decided?.[EDGE_PLACES] !== undefined) decided = { ...decided, [EDGE_PLACES]: movedPlaces(decided[EDGE_PLACES], by) };
        // 3D curves are in the component's coordinates, whatever the sketch's plane.
        if (sketch && wiresOf(sketch.model).length) fallback.push(s.step);
        else if (free) {
          elsewhere.push(s.step);
          const f = placeFrame(by, free);
          params["plane"] = { origin: f.origin, x_dir: f.xDir, y_dir: f.yDir };
          delete params["flip"];
          decided = undefined;
        } else if (sketch) {
          elsewhere.push(s.step);
          // On a face that is copied with it the copy follows that, where the face gives it the very place it is to have: the
          // origin of a face's sketch is below the design's, so a shift along the face would leave the curves behind. That is
          // so only where the face goes the same way: it is in the sketch's own component, and the sketch is read there.
          const f = placeFrame(by, sketch.frame), face = parseFacePlane(s.params["plane"]), there = faceFrame(f.origin, f.normal);
          const at = sketch.drawnOn?.by, inPlace = !at || isIdentityMat(at, 1e-9);
          const held = face !== null && own.has(face.step) && from === target && homeOf(face.step) === from && inPlace && firstNamed([params, decided], outside) === undefined && [[there.origin, f.origin], [there.xDir, f.xDir], [there.yDir, f.yDir]].every(([a, b]) => dist3(a!, b!) < 1e-9);
          if (!held) {
            if (face || firstNamed([s.params["plane"]], new Set(here.keys())) !== undefined) loose.push(featuresOf(state, folded).find((x) => x.id === s.step)?.name ?? s.step);
            params["plane"] = { origin: f.origin, x_dir: f.xDir, y_dir: f.yDir };
            delete params["flip"], delete params["project_edges"];
            decided = undefined;
          }
        } else if (shift && isPrimitive(s.command)) {
          const key = placeKey(s.command, params);
          params[key] = moved(params[key] ?? [0, 0, 0]);
        } else if (s.command === "solid.hole" && params["sketch"] !== undefined) {
          // On the points of a sketch it goes where that does, through the bodies it names or finds there.
          if (own.has(String(s.params["sketch"]))) params = carriedValues(s.command, params, by, !shift)!;
          else fallback.push(s.step);
        } else if (shift && s.command === "solid.hole" && Array.isArray(params["position"])) {
          const values = { ...carriedValues(s.command, params, by, false), position: moved(params["position"]) };
          // A suppressed one stands on nothing now: it finds its face when it is brought back.
          if (s.suppressed) params = values;
          else holes.push({ step: c.stepId, values });
        }
        else if (!FOLLOWS.test(s.command) || links || s.command === "sketch.create" || s.command === "sketch.create3d" || heldOutside(s.command, s.params, s.decided ?? {}, copied, used, usedBodies)) fallback.push(s.step);
        else {
          const carried = carriedValues(s.command, params, by, !shift);
          if (carried) params = carried;
          else fallback.push(s.step);
        }
      }
      entries.push({ kind: "op", stepId: c.stepId, command: c.command, params: json(params), ...(target !== ROOT_COMPONENT ? { component: target } : {}), ...(decided ? { decided } : {}), ...(c.owner !== undefined ? { owner: c.owner } : {}), ...(c.local !== undefined ? { local: c.local } : {}), ...at(c.intent) } as Entry);
    }
    const stands = (step: string) => {
      const s = own.get(step)!;
      return fail(withContext(badParams(id, "/translate", `absent: ${s.command} ${s.step} stands at a place of its own or follows something that is not copied or does not go along. Paste without it and move what it made with solid.move, or copy the whole component and place it (component.paste_new)`, p.translate), { step: s.step, command: s.command }));
    };
    if (fallback.length) return stands(fallback[0]!);
    for (const d of recipe.driven) entries.push(op("parameters.name_driven", { sketch: ids.get(d.sketch)!, constraint: d.constraint, name: renamed.get(d.name) ?? d.name }, `Parameter ${renamed.get(d.name) ?? d.name}`));
    const asleep = recipe.steps.filter((s) => s.suppressed).map((s) => ids.get(s.step)!);
    const landed = h.landEntries(entries);
    if (!landed.ok) return landed;
    // Only now that it is drawn, and before it is suppressed, does a sketch say whether it holds 3D curves: this design may
    // have another one of its id, or none.
    const inSpace = elsewhere.find((s) => { const sk = h.now().state.sketches.get(ids.get(s)!); return sk !== undefined && wiresOf(sk.model).length > 0; });
    if (inSpace !== undefined) return stands(inSpace);
    if (asleep.length) {
      const done = h.landEntries([op(SUPPRESS_COMMAND, { steps: asleep, suppressed: true }, "Suppressed in the original")]);
      if (!done.ok) return done;
    }
    // Their places are looked at anew, on the bodies as they stand now.
    for (const x of holes) {
      const r = h.amend(x.step, x.values["to"] === undefined ? { position: x.values["position"] } : { position: x.values["position"], to: x.values["to"] }, next("Moved with the copies"));
      if (!r.ok) return r;
    }
    const copies = new Set(recipe.steps.map((s) => ids.get(s.step)!));
    const now = featuresOf(h.now().state, h.now().folded).filter((f) => copies.has(f.id));
    if (p.before !== undefined || p.after !== undefined) {
      const r = h.execute("timeline.reorder_many", { features: now.map((f) => f.id), ...(p.before !== undefined ? { before: p.before } : { after: p.after }) }, next("To their place"));
      if (!r.ok) return fail(withContext(r.error, { pointer: p.before !== undefined ? "/before" : "/after" }));
    }
    const after = h.now(), back = new Map([...ids].map(([a, b]) => [b, a]));
    const failed = after.state.steps.find((s) => copies.has(s.stepId) && s.status !== "ok" && s.status !== "retracted" && !asleep.includes(s.stepId));
    if (failed) return fail(withContext(disabled(id, `the copy of ${own.get(back.get(failed.stepId)!)!.command} ${back.get(failed.stepId)!} does not build here: ${failed.error ?? failed.status}`, "a recipe whose steps build here (timeline.inspect shows them), or other `uses`"), { step: back.get(failed.stepId)!, status: failed.status }));
    const impact = impactOf(before, after, h.replayer());
    if (harmOf(impact)) return fail(withContext(disabled(id, "the copies break something of the design", "another place for them"), { impact }));
    const reply = h.reply(meta, state, minted[0] ?? "");
    const warnings = [...(reply.warnings ?? []), ...loose.map((name) => `the copy of ${name} stands at a place of its own and does not follow the face or plane it was drawn on. After a change of that, move it with sketch.create's \`plane\` (timeline.edit)`), ...otherFile.map((s) => `${now.find((f) => f.id === ids.get(s))?.name ?? own.get(s)!.command} stands on faces or edges of another imported file than the original: their names (f1, f2, …) only count them in a file, so look whether these are the ones meant`)];
    return ok({
      ...reply,
      ...(warnings.length ? { warnings } : {}),
      features: now.map((f) => ({ feature: f.id, name: f.name, from: back.get(f.id)! })),
      steps: Object.fromEntries(recipe.steps.map((s) => [s.step, ids.get(s.step)!])),
      bodies: Object.fromEntries([...names].filter(([, n]) => after.state.bodies.has(n) && !state.bodies.has(n))),
      parameters: { added: added.map((q) => renamed.get(q.name) ?? q.name), renamed: Object.fromEntries(renamed), kept_ours: kept },
      impact,
    } as unknown as OpResult);
  });
}

/** The frame of a sketch's plane given by its numbers, turned over as the sketch asks; null for any other. */
function freePlane(params: Readonly<Record<string, unknown>>): Frame | null {
  const { plane, flip } = params;
  if (plane === null || typeof plane !== "object" || (flip !== undefined && typeof flip !== "boolean" && !/^[xy]$/i.test(String(flip)))) return null;
  const f = resolveFrame(plane), axis = f && flipAxis(flip, f);
  return f && axis ? flipFrame(f, axis === "y") : f;
}

/** The body names a step gives. */
function givenNames(s: { readonly command: string; readonly params: Readonly<Record<string, unknown>> }): string[] {
  const list = s.params["body_names"];
  return [...(namesBody(s.command) && typeof s.params["name"] === "string" ? [s.params["name"]] : []), ...(Array.isArray(list) ? list.filter((n): n is string => typeof n === "string" && n !== "") : [])];
}

export interface EditParams {
  readonly edits: readonly { readonly feature: string; readonly set?: Readonly<Record<string, unknown>>; readonly definition?: Readonly<Record<string, unknown>> }[];
  readonly allow_errors?: boolean;
}

/** `root` with the value at a dotted path, as a copy; null where the path leads through something that holds nothing. */
function setPath(root: unknown, path: readonly string[], value: unknown): unknown {
  const [k, ...rest] = path;
  if (k === undefined) return value;
  if (Array.isArray(root)) {
    const i = Number(k);
    if (!Number.isInteger(i) || i < 0 || i >= root.length) return null;
    const v = setPath(root[i], rest, value);
    return v === null && rest.length ? null : root.map((x: unknown, j) => (j === i ? v : x));
  }
  if (root !== undefined && (root === null || typeof root !== "object")) return null;
  const v = setPath((root as Record<string, unknown> | undefined)?.[k], rest, value);
  return v === null && rest.length ? null : { ...(root as Record<string, unknown> | undefined), [k]: v };
}

/** Changes the values of features, or puts whole definitions in their place, as one change that is refused as one. */
export function editFeatures(h: AgentHost, p: EditParams, meta: Meta): Result<OpResult> {
  const id = "timeline.edit", before = h.now(), { state, folded } = before, all = featuresOf(state, folded), stored = new Map(h.stored().steps.map((s) => [s.stepId, s]));
  const rows: { step: string; name: string; change: Record<string, unknown>; at: number }[] = [];
  for (const [i, e] of p.edits.entries()) {
    const key = stored.get(e.feature), f = key && !folded.retracted.has(e.feature) ? null : featureByKey(all, folded, e.feature);
    if (f && "error" in f) return fail(badParams(id, `/edits/${i}/feature`, `a feature by its step id or name, or a step by its id: ${f.error}`, e.feature));
    const step = f ? stored.get(f.id)! : key!, was = step.params, change: Record<string, unknown> = {};
    if (rows.some((r) => r.step === step.stepId)) return fail(badParams(id, `/edits/${i}/feature`, "each feature once: put its changes together", e.feature));
    if (e.definition) {
      // Which sketch a curve is in is where the step stands, not one of its values: it can't change, so it may be left out.
      for (const k of Object.keys(was)) if (!(k in e.definition) && !(k === "sketch" && step.command.startsWith("sketch."))) change[k] = null;
      Object.assign(change, e.definition);
    } else {
      let next: Record<string, unknown> = was;
      for (const [path, value] of Object.entries(e.set ?? {})) {
        const to = setPath(next, path.split("."), value);
        if (to === null) return fail(withContext(badParams(id, `/edits/${i}/set/${path}`, `a value of the step, a nested one with dots: it has ${Object.keys(was).join(", ")}`, value), { definition: was }));
        next = to as Record<string, unknown>;
        change[path.split(".")[0]!] = next[path.split(".")[0]!];
      }
    }
    for (const k of Object.keys(change)) if (JSON.stringify(change[k]) === JSON.stringify(was[k]) || (change[k] === null && was[k] === undefined)) delete change[k];
    rows.push({ step: step.stepId, name: all.find((x) => x.id === step.stepId)?.name ?? step.command, change, at: i });
  }
  const said = (r: OpResult) => ok({ ...r, edited: rows.map((r) => ({ feature: r.step, name: r.name, changed: Object.keys(r.change) })), impact: impactOf(before, h.now(), h.replayer()) } as unknown as OpResult);
  const doing = rows.filter((r) => Object.keys(r.change).length);
  if (!doing.length) {
    const r = h.unchanged(meta);
    return r.ok ? said(r.value) : r;
  }
  return h.unit(meta, (next) => {
    for (const r of doing) {
      const done = h.amend(r.step, r.change, next(`Edit ${r.name}: ${meta.intent}`));
      if (done.ok) continue;
      const pointer = (done.error.context as { pointer?: string } | undefined)?.pointer;
      return fail(withContext(done.error, { edit: r.at, feature: r.step, pointer: `/edits/${r.at}${pointer ? pointer.replace(/^\/params/, p.edits[r.at]!.definition ? "/definition" : "/set") : ""}` }));
    }
    const impact = impactOf(before, h.now(), h.replayer());
    if (harmOf(impact) && p.allow_errors !== true) return fail(harmRefused(id, impact, "makes the change", p.allow_errors ?? false));
    return said(h.reply(meta, state, doing[0]!.step));
  });
}

/** Gives features names of their own in the timeline. */
export function renameFeatures(h: AgentHost, p: { readonly names: readonly { readonly feature: string; readonly name: string }[] }, meta: Meta): Result<OpResult> {
  const id = RENAME_COMMAND, before = h.now(), all = featuresOf(before.state, before.folded);
  const names = new Map(all.map((f) => [f.id, f.name])), rows: { f: Feature; name: string }[] = [];
  for (const [i, n] of p.names.entries()) {
    const f = featureByKey(all, before.folded, n.feature), name = n.name.trim();
    if ("error" in f) return fail(badParams(id, `/names/${i}/feature`, `a feature of the timeline, by its step id or its name: ${f.error}`, n.feature));
    if (!name || name !== n.name.replace(/[\n\r]/g, "")) return fail(badParams(id, `/names/${i}/name`, "a name on one line, with no space at its ends", n.name));
    rows.push({ f, name }), names.set(f.id, name);
  }
  for (const [i, r] of rows.entries()) {
    const other = [...names].find(([k, v]) => k !== r.f.id && v.toLowerCase() === r.name.toLowerCase());
    if (other) return fail(badParams(id, `/names/${i}/name`, `a name no other feature has (${other[0]} is called ${other[1]})`, r.name));
  }
  const said = (r: OpResult) => ok({ ...r, renamed: rows.map((x) => ({ feature: x.f.id, was: x.f.name, name: x.name })) } as unknown as OpResult);
  const doing = rows.filter((r) => r.name !== r.f.name);
  if (!doing.length) {
    const r = h.unchanged(meta);
    return r.ok ? said(r.value) : r;
  }
  return h.unit(meta, (next) => {
    // A sketch and a construction keep their name among their own values, by which calls may name them.
    const held = (f: Feature) => f.step.command === "sketch.create" || isConstructCommand(f.step.command);
    const own = doing.filter((x) => held(x.f)), low = (s: string) => s.toLowerCase();
    // One whose name another of them takes first goes by a name nobody has.
    const given = own.filter((r) => own.some((x) => x !== r && low(x.name) === low(r.f.name)));
    const had = new Set([...names.values(), ...all.map((f) => f.name)].map(low));
    for (const r of given) {
      const name = uniqueBodyName("Being renamed", (x) => had.has(low(x)));
      had.add(low(name));
      const done = h.amend(r.f.id, { name }, next(`Rename ${r.f.name}`));
      if (!done.ok) return done;
    }
    for (const r of own) {
      const done = h.amend(r.f.id, { name: r.name }, next(`Rename ${r.f.name}`));
      if (!done.ok) return done;
    }
    const labels = doing.filter((x) => !held(x.f));
    if (labels.length) {
      const done = h.appendOp(id, { names: Object.fromEntries(labels.map((x) => [x.f.id, x.name])) }, next(), h.mintStep(), ROOT_COMPONENT);
      if (!done.ok) return done;
    }
    return said(h.reply(meta, before.state, doing[0]!.f.id));
  });
}

/** Renames a body where its step names it; what refers to it goes on, as references hold the step. */
export function renameBody(h: AgentHost, p: { readonly body: string; readonly name: string }, meta: Meta): Result<OpResult> {
  const id = "body.rename", { state } = h.now(), b = state.bodies.get(p.body), name = p.name.trim();
  if (state.openSketch) return fail(disabled(id, `sketch ${state.openSketch} is being edited`, "sketch.finish"));
  if (!b) return fail(badParams(id, "/body", `a body of the design: ${[...state.bodies.keys()].join(", ") || "it has none"}`, p.body));
  if (!name) return fail(badParams(id, "/name", "a name", p.name));
  const said = (r: OpResult) => ok({ ...r, body: name, was: p.body, maker: b.maker } as unknown as OpResult);
  if (name === p.body) {
    const r = h.unchanged(meta);
    return r.ok ? said(r.value) : r;
  }
  if (state.bodies.has(name)) return fail(badParams(id, "/name", `a name no other body has (${[...state.bodies.keys()].join(", ")})`, p.name));
  const step = h.stored().steps.find((s) => s.stepId === makerStep(b.maker))!, [, place, source] = b.maker.split(PLACE_MARK);
  let change: Record<string, unknown> = { name };
  if (SOLID_PATTERNS.has(step.command) && place !== undefined) {
    const now = h.now().folded.steps.find((s) => s.stepId === step.stepId)!, at = patternIndex(patternGrid(step.command as SolidPatternCommand, now.params));
    const [i, j] = place.split(".").map((x) => Number(x) - 1), list = [...((step.params["body_names"] as string[] | undefined) ?? [])];
    const bodies = [now.params["bodies"], now.params["features"]].find(Array.isArray)?.length ?? 1;
    const n = Math.min(bodies - 1, (source === undefined ? 1 : Number(source)) - 1) * at.count + at.at([i!, j ?? 0]);
    while (list.length <= n) list.push("");
    list[n] = name;
    change = { body_names: list };
  } else if (Array.isArray(step.params["body_names"]) && place !== undefined) change = { body_names: (step.params["body_names"] as string[]).map((x) => (x === p.body ? name : x)) };
  return h.unit(meta, (next) => {
    const r = h.amend(step.stepId, change, next());
    if (!r.ok) return fail(withContext(r.error, { maker: b.maker, command: step.command }));
    const now = [...h.now().state.bodies].find(([, x]) => x.maker === b.maker)?.[0];
    if (now !== name) return fail(withContext(disabled(id, `${step.command} names this body itself (it is ${now ?? "gone"} after the change)`, "a body whose step takes a name, or component.from_bodies to tell it apart by its component"), { maker: b.maker }));
    return said(h.reply(meta, state, step.stepId));
  });
}
