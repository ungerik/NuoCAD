// Adapted from solidcraft crates/doc/src/params.rs, crates/doc/src/text_params.rs (the Document half) and
// crates/engine/src/cmd/parameters.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e (MIT OR Apache-2.0, taken under MIT;
// see NOTICE and ATTRIBUTION.md).
//
// The design's parameters (step P1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md, "Parameters"): user
// parameters (a number with an expression and a unit, or a text), the driven dimensions someone named, and the groups the
// Parameters window files them under. Each mutating parameters.* call is one `op` step of the log, as a design property
// step is (metadata.ts): cadops.ts checks a call here (applyParameterCall in "call" mode, with the users of a name and the
// sketches it can see) and appends it; replay.ts folds every parameter step on the path through the same function in
// "replay" mode **before any other step runs**, so the table is design-wide state, as upstream's, and a change appended
// at the end re-evaluates a step anywhere before it. The expression language is expr.ts; a text parameter's words are
// words.ts.
//
// Where NuoCAD differs from upstream (each also in the CHANGELOG and the port ledger's notes):
// - Names only where someone gives them (owner, 2026-12-20): no `d1`, `d2`, … model parameters for feature inputs and
//   sketch dimensions, so `filter: sketch|feature|model` lists nothing and parameters.rename renames user, text and named
//   driven parameters only.
// - A parameter's unit for a length is mm and for an angle deg (porting guide §5): `in`, `cm`, `rad` … are refused as a
//   parameter's unit; an expression may still say `1 in`.
// - Group ids are minted per design from 1 (upstream shares the feature id counter); parameters.group.create's `id`
//   (script export's replay id) is refused.
// - A text parameter may be moved among the user parameters (upstream moves number parameters only).
// - No configurations: parameters.change switches no features (`switched` is always empty).

import { clip } from "./errors.js";
import { defaultUnit, evaluate, evaluateDef, evaluateParams, kindOf, paramNameProblem, references, renameReferences, roundReported, typedProblem, unitInfo, unitProblem, valueInUnit, type Lookup, type NoValue, type ParamDef, type Value } from "./expr.js";
import { evaluateWords, exported, isBuilt, isTextUnit, renameWordsReferences, unquote, wordsReferences, TEXT_UNIT } from "./words.js";

/** Most parameters, and most groups, one design holds (upstream MAX_PARAMS). */
export const MAX_PARAMS = 100_000;
/** The most text a parameters.import reads: room for MAX_PARAMS rows of a few dozen bytes each. */
export const MAX_IMPORT_BYTES = 16 * 1024 * 1024;
/** Longest expression, comment and text (upstream's 4096 bytes). */
export const MAX_EXPRESSION_BYTES = 4096;
/** Longest parameter name and namespace path (upstream). */
export const MAX_NAME_BYTES = 64;
/** Most built text parameters one evaluation reads through (upstream MAX_BUILT_READS). */
const MAX_BUILT_READS = 256;

/** A user parameter: a number with its expression and unit, or a text (`unit: "text"`; `built`: its expression is a words
 *  expression built from parameters, else the text itself). */
export interface Param {
  readonly name: string;
  readonly expression: string;
  readonly unit: string;
  readonly comment: string;
  readonly built?: true;
}

/** A group of the Parameters window; a namespace's path takes part in its members' names (`motor.kv`). */
export interface ParamGroup {
  readonly id: number;
  readonly name: string;
  readonly parent?: number;
  readonly namespace?: true;
}

/** A driven (reference) dimension named by parameters.name_driven: a read-only parameter whose value is the dimension's
 *  measured value. `sketch` is the sketch.create step id, `constraint` the dimension's id in the sketch. */
export interface DrivenName {
  readonly name: string;
  readonly sketch: string;
  readonly constraint: string;
  readonly comment?: string;
}

/** The design's parameters, as the parameter steps on the path leave them. */
export interface ParamTable {
  /** User parameters (numbers and texts) in the order the Parameters window lists them. */
  readonly params: readonly Param[];
  readonly favorites: readonly string[];
  readonly groups: readonly ParamGroup[];
  /** Group membership by parameter name. */
  readonly members: Readonly<Record<string, number>>;
  /** The id the next group gets. */
  readonly nextGroup: number;
  readonly driven: readonly DrivenName[];
}

export const EMPTY_TABLE: ParamTable = { params: [], favorites: [], groups: [], members: {}, nextGroup: 1, driven: [] };

/** The mutating commands, each one log step, with the keys a call takes (cadops.ts KEYS). */
export const PARAMETER_KEYS = {
  "parameters.add": ["name", "expression", "value", "unit", "comment", "favorite"],
  "parameters.change": ["name", "expression", "value", "unit", "comment", "favorite", "new_name", "delete", "changes"],
  "parameters.rename": ["name", "new_name"],
  "parameters.delete": ["name"],
  "parameters.favorite": ["name", "favorite"],
  "parameters.move": ["name", "before", "after"],
  "parameters.comment": ["name", "comment"],
  "parameters.group.create": ["name", "parent", "namespace", "id"],
  "parameters.group.rename": ["group", "name", "parent"],
  "parameters.group.delete": ["group"],
  "parameters.group.assign": ["name", "group"],
  "parameters.name_driven": ["sketch", "constraint", "name"],
  "parameters.import": ["text", "path"],
} as const;
export type ParameterCommand = keyof typeof PARAMETER_KEYS;

export function isParameterCommand(id: string): id is ParameterCommand {
  return Object.hasOwn(PARAMETER_KEYS, id);
}

const TEXT = { fits: (v: unknown) => typeof v === "string", words: "text" };
/** The name of a parameter there is: no limit of length, since renaming a namespace can take a name past a new one's. */
const NAME = { fits: (v: unknown) => trimmedName(v) !== null, words: "text: a parameter's name" };
const NEW_NAME = { fits: (v: unknown) => bytes(trimmedName(v) ?? "") > 0 && bytes(trimmedName(v) ?? "") <= MAX_NAME_BYTES, words: `text of 1 to ${MAX_NAME_BYTES} bytes` };
const FLAG = { fits: (v: unknown) => typeof v === "boolean", words: "true or false" };
const NUMBER_OR_TEXT = { fits: (v: unknown) => exprArg(v) !== undefined, words: "a number or text" };
/** The optional keys whose value applyParameterCall skips when it is of another type, and what each takes. */
const OPTIONAL_KEYS: Partial<Record<ParameterCommand, Readonly<Record<string, { readonly fits: (v: unknown) => boolean; readonly words: string }>>>> = {
  "parameters.add": { expression: NUMBER_OR_TEXT, value: NUMBER_OR_TEXT, unit: TEXT, comment: TEXT, favorite: FLAG },
  "parameters.change": { name: NAME, expression: NUMBER_OR_TEXT, value: NUMBER_OR_TEXT, unit: TEXT, comment: TEXT, favorite: FLAG, new_name: NEW_NAME, delete: { ...NAME, words: "text: the name of the parameter to delete" } },
  "parameters.favorite": { favorite: FLAG },
  "parameters.move": { before: TEXT, after: TEXT },
  "parameters.group.create": { namespace: FLAG },
};

/** A live call's params with the optional keys set to null left out, or why one can't be read (upstream's strict
 *  parameter check, schema/parameters.rs, in its words): without this the call would land and skip the value. NuoCAD
 *  checks every key given, also those a call with `changes`, `delete` or `expression` does not read. A step in a log is
 *  not held to it, so a design saved with such a value still opens. */
export function givenParams(command: ParameterCommand, p: Record<string, unknown>): { readonly given: Record<string, unknown> } | { readonly error: string } {
  const given = { ...p };
  for (const [key, takes] of Object.entries(OPTIONAL_KEYS[command] ?? {})) {
    if (given[key] === null) delete given[key];
    else if (given[key] !== undefined && !takes.fits(given[key])) return { error: `\`${key}\` must be ${takes.words}` };
  }
  for (const [key, what] of [["expression", "expression"], ["value", "expression"], ["comment", "comment"]] as const) {
    const text = given[key];
    if (typeof text === "string" && bytes(text) > MAX_EXPRESSION_BYTES) return { error: `${what} too long` };
  }
  return { given };
}

/** Something that reads a parameter (upstream ParamUser): another parameter, or a step's value. */
export type ParamUser =
  | { readonly type: "parameter"; readonly name: string }
  | { readonly type: "feature"; readonly feature: string; readonly name: string; readonly input: string }
  | { readonly type: "dimension"; readonly feature: string; readonly name: string; readonly constraint: string };

/** One user as upstream's ParamUser::describe words it. */
export function describeUser(u: ParamUser): string {
  switch (u.type) {
    case "parameter": return `parameter ${u.name}`;
    case "feature": return `${u.name} (${u.input})`;
    case "dimension": return `${u.name} dimension ${u.constraint}`;
  }
}

/** What "call" mode sees beyond the table: who reads a name (the steps' values), and the sketches' dimensions. */
export interface CallEnv {
  /** The steps on the path whose values read `name` (not other parameters: the table knows those). */
  readonly stepUsers: (name: string) => readonly ParamUser[];
  /** A sketch's dimension by the sketch reference and the constraint id: whether it is driven and its sketch's step id,
   *  or why it can't be named. */
  readonly drivenDimension?: (sketch: string, constraint: string) => { readonly sketch: string; readonly driven: boolean } | { readonly error: string };
  /** The values of named driven dimensions now (the end of the path). */
  readonly driven?: Lookup;
}

/** What a call did, for its reply and for the steps cadops.ts amends with it. */
export interface Applied {
  readonly table: ParamTable;
  /** Names renamed by the call, old → new, applied together: every step value reading an old name is rewritten. */
  readonly renames: readonly (readonly [string, string])[];
  /** The parameter a single change or add names (after a rename), for the reply. */
  readonly name?: string;
  readonly expression?: string;
  readonly changedThrough?: string;
  readonly deleted?: string;
  readonly group?: ParamGroup;
  readonly unassigned?: number;
  readonly imported?: readonly string[];
  /** The names a batch (`changes`) or an import set. */
  readonly changed?: readonly string[];
}

/** `whole`: the reason lists several rows, each already cut to a readable length, and is said in full. */
export type Outcome = Applied | { readonly error: string; readonly whole?: true };

const enc = new TextEncoder();
const bytes = (s: string) => enc.encode(s).length;
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
/** An expression given as a number or a text (upstream expr_arg: a number is written as its shortest text). */
function exprArg(v: unknown): string | undefined {
  if (typeof v === "string") return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return undefined;
}

// --- Reading the table -----------------------------------------------------------------------------------------------

/** The group parameter `name` is a member of: an own key only, so a parameter named `constructor` or `toString` isn't
 *  read as a member of what Object.prototype holds under that name. */
export function groupOf(members: Readonly<Record<string, number>>, name: string): number | undefined {
  return Object.hasOwn(members, name) ? members[name] : undefined;
}
export function findParam(t: ParamTable, name: string): Param | undefined {
  return t.params.find((p) => p.name === name);
}
export function isText(p: Param | undefined): boolean {
  return p !== undefined && isTextUnit(p.unit);
}
export function drivenOf(t: ParamTable, name: string): DrivenName | undefined {
  return t.driven.find((d) => d.name === name);
}
/** Whether `name` names a parameter row (user, text or driven). */
export function hasParameter(t: ParamTable, name: string): boolean {
  return findParam(t, name) !== undefined || drivenOf(t, name) !== undefined;
}

/** Each group with its path (namespaces join with `.`, ordinary groups with ` / `) and depth, parents first; or why the
 *  groups are malformed (upstream UserParameterGroups::tree). */
export function groupTree(groups: readonly ParamGroup[]): { group: ParamGroup; path: string; depth: number }[] | { error: string } {
  const children = new Map<number | undefined, ParamGroup[]>();
  const ids = new Set<number>();
  const names = new Set<string>();
  for (const g of groups) {
    const label = groupLabelProblem(g.name);
    if (label) return { error: label };
    const key = `${g.parent ?? ""}\u0000${g.name}`;
    if (g.id <= 0 || g.name.trim() !== g.name || ids.has(g.id) || names.has(key)) return { error: `invalid or duplicate parameter group \`${g.name}\`` };
    ids.add(g.id);
    names.add(key);
    if (g.namespace) {
      const why = paramNameProblem(g.name);
      if (why) return { error: why };
    }
    children.set(g.parent, [...(children.get(g.parent) ?? []), g]);
  }
  const out: { group: ParamGroup; path: string; depth: number }[] = [];
  const stack: { group: ParamGroup; path: string; depth: number }[] = [...(children.get(undefined) ?? [])].reverse().map((g) => ({ group: g, path: g.name, depth: 0 }));
  while (stack.length) {
    const { group, path, depth } = stack.pop()!;
    if (depth >= 8 || (group.namespace && bytes(path) > 62)) return { error: "a parameter path allows eight groups and 64 bytes including the parameter" };
    for (const child of [...(children.get(group.id) ?? [])].reverse()) {
      if (Boolean(child.namespace) !== Boolean(group.namespace)) return { error: "a namespace and an ordinary group cannot contain each other" };
      stack.push({ group: child, path: `${path}${group.namespace ? "." : " / "}${child.name}`, depth: depth + 1 });
    }
    out.push({ group, path, depth });
  }
  if (out.length !== groups.length) return { error: "parameter groups have a missing parent or a cycle" };
  return out;
}

/** A C0 or C1 control character (U+0000–U+001F, U+007F–U+009F), which a name may not hold. */
function isControlChar(ch: string): boolean {
  const c = ch.codePointAt(0)!;
  return c <= 0x1f || (c >= 0x7f && c <= 0x9f);
}

function groupLabelProblem(name: string): string | null {
  if (!name || [...name].length > 128 || [...name].some(isControlChar)) return "a parameter group name needs 1 to 128 characters without control characters";
  return null;
}

/** Namespace paths by id. */
function namespaces(groups: readonly ParamGroup[]): Map<string, number> | { error: string } {
  const tree = groupTree(groups);
  if ("error" in tree) return tree;
  return new Map(tree.filter((x) => x.group.namespace).map((x) => [x.path, x.group.id]));
}

function namespaceRoots(t: ParamTable): string[] {
  return t.groups.filter((g) => g.namespace && g.parent === undefined).map((g) => g.name);
}

/** Every name a parameter has or a namespace root takes (upstream name_taken). */
export function nameTaken(t: ParamTable, name: string): boolean {
  return hasParameter(t, name) || namespaceRoots(t).includes(name);
}

/** Why `name` can't name a user parameter (a flat name, or a dotted name in an existing namespace), and the namespace it
 *  joins (upstream user_parameter_namespace). */
function userNamespace(t: ParamTable, name: string): { group: number | null } | { error: string } {
  if (!name.includes(".")) {
    const why = paramNameProblem(name) ?? (namespaceRoots(t).includes(name) ? `\`${name}\` names a namespace` : null);
    return why ? { error: why } : { group: null };
  }
  const paths = namespaces(t.groups);
  if ("error" in paths) return paths;
  const segments = name.split(".");
  if (bytes(name) > MAX_NAME_BYTES || segments.some((s) => s === "" || paramNameProblem(s) !== null) || paths.has(name)) return { error: `invalid or reserved parameter path \`${name}\`` };
  const prefix = name.slice(0, name.lastIndexOf("."));
  const id = paths.get(prefix);
  return id === undefined ? { error: `unknown parameter namespace \`${prefix}\`` } : { group: id };
}

/** The number parameters as the evaluator takes them. */
export function numberDefs(t: ParamTable): ParamDef[] {
  return t.params.filter((p) => !isText(p)).map((p) => ({ name: p.name, expression: p.expression, unit: p.unit }));
}

/** Why `name` gives no number: what is wrong with it, that it is a text parameter, or that there is none of that name. */
export function noValue(ev: Evaluated, name: string): NoValue {
  const text = ev.texts.get(name);
  return { error: ev.errors.get(name) ?? (text !== undefined ? `\`${name}\` is a text parameter: a number reads none` : `unknown parameter \`${name}\``), ...(text !== undefined ? { text } : {}) };
}

/** Every parameter's value (lengths mm, angles degrees, masses g) and error, and every text parameter's text. `driven`
 *  answers a named driven dimension (the measured value, or why there is none yet). */
export interface Evaluated {
  readonly values: ReadonlyMap<string, Value>;
  readonly errors: ReadonlyMap<string, string>;
  readonly texts: ReadonlyMap<string, string>;
}

export function evaluateTable(t: ParamTable, driven?: Lookup): Evaluated {
  const drivenLookup = (name: string): ReturnType<Lookup> | undefined => {
    const d = drivenOf(t, name);
    if (!d) return undefined;
    return driven ? driven(name) : { error: `\`${name}\` is a driven dimension of sketch ${d.sketch}, measured when the sketch solves` };
  };
  const { values, errors } = evaluateParams(numberDefs(t), t.driven.length ? drivenLookup : undefined);
  const vals = new Map(values);
  const errs = new Map(errors);
  for (const d of t.driven) {
    const v = drivenLookup(d.name)!;
    if ("error" in v) errs.set(d.name, v.error);
    else vals.set(d.name, v);
  }
  const texts = new Map<string, string>();
  const textParams = new Map(t.params.filter(isText).map((p) => [p.name, p]));
  let reads = 0;
  const textOf = (name: string, path: string[]): string | { error: string } | undefined => {
    const p = textParams.get(name);
    if (!p) return undefined;
    if (!p.built) return p.expression;
    if (path.includes(name)) return { error: `text parameters are built from each other in a circle: ${[...path.slice(path.indexOf(name)), name].join(" → ")}` };
    if (++reads > MAX_BUILT_READS) return { error: `text parameters read each other more than ${MAX_BUILT_READS} times` };
    const r = evaluateWords(p.expression, (n) => textOf(n, [...path, name]), (n) => vals.get(n) ?? (errs.has(n) ? { error: errs.get(n)! } : undefined));
    return r.ok ? r.text : { error: r.error };
  };
  for (const p of textParams.values()) {
    reads = 0;
    const r = textOf(p.name, []);
    if (typeof r === "string") texts.set(p.name, r);
    else if (r) errs.set(p.name, r.error);
  }
  return { values: vals, errors: errs, texts };
}

/** The names a parameter's definition reads. */
export function readsOf(p: Param): string[] {
  return isText(p) ? (p.built ? wordsReferences(p.expression) : []) : references(p.expression);
}

/** The parameters that read `name` (upstream's Parameter users). */
export function parameterUsers(t: ParamTable, name: string): ParamUser[] {
  return t.params.filter((p) => p.name !== name && readsOf(p).includes(name)).map((p) => ({ type: "parameter", name: p.name }));
}

/** (user, used) edges between parameters (upstream param_graph's parameter half). */
export function parameterEdges(t: ParamTable): [string, string][] {
  return t.params.flatMap((p) => [...new Set(readsOf(p))].map((r) => [p.name, r] as [string, string]));
}

/** The names on a cycle (upstream cycles): a name that reads itself through others. */
export function cycleNames(t: ParamTable): string[] {
  // Tarjan's strongly connected components, iterative and linear: a name is on a cycle when its component holds more
  // than one name, or it reads itself.
  const out = new Map<string, string[]>();
  for (const [a, b] of parameterEdges(t)) (out.get(a) ?? out.set(a, []).get(a)!).push(b);
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const onCycle = new Set<string>();
  let next = 0;
  for (const root of out.keys()) {
    if (index.has(root)) continue;
    const work: { n: string; i: number }[] = [{ n: root, i: 0 }];
    index.set(root, next);
    low.set(root, next++);
    stack.push(root);
    onStack.add(root);
    while (work.length) {
      const top = work.at(-1)!;
      const succ = out.get(top.n) ?? [];
      if (top.i < succ.length) {
        const m = succ[top.i++]!;
        if (!index.has(m)) {
          index.set(m, next);
          low.set(m, next++);
          stack.push(m);
          onStack.add(m);
          work.push({ n: m, i: 0 });
        } else if (onStack.has(m)) low.set(top.n, Math.min(low.get(top.n)!, index.get(m)!));
        continue;
      }
      work.pop();
      const parent = work.at(-1);
      if (parent) low.set(parent.n, Math.min(low.get(parent.n)!, low.get(top.n)!));
      if (low.get(top.n) !== index.get(top.n)) continue;
      const component: string[] = [];
      let m: string;
      do {
        m = stack.pop()!;
        onStack.delete(m);
        component.push(m);
      } while (m !== top.n);
      if (component.length > 1 || succ.includes(top.n)) for (const c of component) onCycle.add(c);
    }
  }
  return [...onCycle].sort();
}

/** The unit a new number parameter takes when the call names none (upstream infer_unit_in): its value's kind's; a
 *  unit-less value that reads parameters stays unit-less, and a bare number, or one that can't be evaluated yet, is a
 *  length in mm. */
function inferUnit(t: ParamTable, expression: string, driven?: Lookup): string {
  const ev = evaluateTable(t, driven);
  return unitOfValue(expression, (n) => ev.values.get(n) ?? { error: `unknown parameter \`${n}\`` });
}

/** The unit a new number parameter given none takes from what `expression` comes to with `lookup` (inferUnit). */
function unitOfValue(expression: string, lookup: Lookup): string {
  const r = evaluate(expression, lookup);
  const k = r.ok ? kindOf(r.value) : null;
  if (k === "unitless" && references(expression).length) return "";
  return k === null || k === "unitless" ? "mm" : defaultUnit(k);
}

/** Why `unit` can't be a number parameter's unit in NuoCAD (guide §5: lengths are kept in mm, angles in degrees), or null. */
export function nuocadUnitProblem(unit: string): string | null {
  const why = unitProblem(unit);
  if (why) return why;
  const info = unitInfo(unit);
  if (!info) return `unknown unit \`${unit}\``;
  const u = unit.trim();
  if (info.kind === "length" && u !== "mm") return `\`${u}\` is not a unit NuoCAD keeps a parameter in: lengths are kept in mm (an expression may still say \`1 ${u}\`)`;
  if (info.kind === "angle" && u !== "deg") return `\`${u}\` is not a unit NuoCAD keeps a parameter in: angles are kept in degrees (an expression may still say \`1 ${u}\`)`;
  return null;
}

// --- Changing the table ----------------------------------------------------------------------------------------------

/** A parameters call as the log keeps it, given the table before and after it. A unit the call worked out from the
 *  expression is written in: the expression may read a named driven dimension, whose measured value replay doesn't have
 *  when it folds the parameter steps first, and a replay that guessed again would make an angle a length. */
export function recordedCall(command: ParameterCommand, p: Record<string, unknown>, before: ParamTable, after: ParamTable): Record<string, unknown> {
  const settled = (name: string): string | undefined => {
    const x = findParam(after, name);
    return x && !findParam(before, name) && !isText(x) ? x.unit : undefined;
  };
  if (command === "parameters.add" || command === "parameters.change") {
    // Only a text unit is a unit the call gave (setParam reads `unit: null` as none, and works one out).
    if (typeof p["unit"] === "string" || p["changes"] !== undefined || typeof p["name"] !== "string") return p;
    // Without a value nothing was worked out: a parameter that is new here was only renamed, and keeps its unit.
    if (p["expression"] === undefined && p["value"] === undefined) return p;
    const created = after.params.filter((x) => !findParam(before, x.name));
    const unit = created.length === 1 ? settled(created[0]!.name) : undefined;
    return unit === undefined ? p : { ...p, unit };
  }
  if (command === "parameters.import" && typeof p["text"] === "string") {
    const rows = importRows(p["text"], "replay");
    if ("error" in rows || rows.every((r) => r.unit !== undefined || settled(r.name.trim()) === undefined)) return p;
    const filled = rows.map((r) => (r.unit !== undefined ? r : { ...r, ...(settled(r.name.trim()) !== undefined ? { unit: settled(r.name.trim()) } : {}) }));
    return { ...p, text: JSON.stringify(filled) };
  }
  return p;
}

/** A change of `t`, refused with upstream's words, or the table after it. `mode: "call"` checks everything a live call
 *  checks (the result evaluates, nothing reads a deleted name); `"replay"` applies what the step recorded and refuses
 *  only what can no longer apply (a parameter an undone step made is gone). */
export function applyParameterCall(command: ParameterCommand, p: Record<string, unknown>, t: ParamTable, mode: "call" | "replay", env?: CallEnv): Outcome {
  switch (command) {
    case "parameters.add": return add(p, t, mode, env);
    case "parameters.change": return change(p, t, mode, env);
    case "parameters.rename": {
      const name = trimmedName(p["name"]);
      if (!name) return { error: "`name` is required" };
      const to = str(p["new_name"]);
      if (to === undefined) return { error: "`new_name` must be text" };
      return rename(t, name, to);
    }
    case "parameters.delete": {
      const name = trimmedName(p["name"]);
      if (!name) return { error: "`name` is required" };
      return remove(t, name, mode, env);
    }
    case "parameters.favorite": {
      const name = trimmedName(p["name"]);
      if (!name) return { error: "`name` is required" };
      if (!hasParameter(t, name)) return { error: `unknown parameter \`${name}\`` };
      const on = p["favorite"] === undefined ? true : p["favorite"] === true;
      const favorites = on ? (t.favorites.includes(name) ? t.favorites : [...t.favorites, name]) : t.favorites.filter((f) => f !== name);
      return { table: { ...t, favorites }, renames: [], name };
    }
    case "parameters.move": {
      const name = trimmedName(p["name"]);
      if (!name) return { error: "`name` is required" };
      const before = str(p["before"]);
      const after = str(p["after"]);
      if ((before === undefined) === (after === undefined)) return { error: "give `before` or `after`: another user parameter" };
      const target = (before ?? after)!.trim();
      const from = t.params.findIndex((x) => x.name === name);
      if (from < 0 || !findParam(t, target)) return { error: `unknown user parameter \`${from < 0 ? name : target}\`` };
      if (name === target) return { error: "a parameter cannot move next to itself" };
      const rest = t.params.filter((x) => x.name !== name);
      const at = rest.findIndex((x) => x.name === target) + (after !== undefined ? 1 : 0);
      return { table: { ...t, params: [...rest.slice(0, at), t.params[from]!, ...rest.slice(at)] }, renames: [], name };
    }
    case "parameters.comment": {
      const name = trimmedName(p["name"]);
      if (!name) return { error: "`name` is required" };
      const comment = str(p["comment"]);
      if (comment === undefined) return { error: "`comment` must be text" };
      return setComment(t, name, comment);
    }
    case "parameters.group.create": return groupCreate(p, t);
    case "parameters.group.rename": return groupRename(p, t);
    case "parameters.group.delete": {
      const id = p["group"];
      if (!Number.isInteger(id)) return { error: "`group` must be a group id" };
      const g = t.groups.find((x) => x.id === id);
      if (!g) return { error: `unknown parameter group ${String(id)}` };
      if (t.groups.some((x) => x.parent === id) || (g.namespace && Object.values(t.members).includes(id as number))) return { error: "move the child groups and qualified parameters first" };
      const members = Object.fromEntries(Object.entries(t.members).filter(([, m]) => m !== id));
      return { table: { ...t, groups: t.groups.filter((x) => x.id !== id), members }, renames: [], unassigned: Object.keys(t.members).length - Object.keys(members).length };
    }
    case "parameters.group.assign": {
      const name = trimmedName(p["name"]);
      if (!name) return { error: "`name` is required" };
      const group = p["group"] ?? null;
      if (group !== null && !Number.isInteger(group)) return { error: "`group` must be a group id or null" };
      if (!findParam(t, name)) return { error: `\`${name}\` is not a stored user parameter` };
      const target = group === null ? undefined : t.groups.find((g) => g.id === group);
      if (group !== null && !target) return { error: `unknown parameter group ${String(group)}` };
      if ((name.includes(".") || target?.namespace) && (group ?? undefined) !== groupOf(t.members, name)) return { error: "rename the parameter to its full destination name to change namespace" };
      const members = { ...t.members };
      if (group === null) delete members[name];
      else members[name] = group as number;
      return { table: { ...t, members }, renames: [], name };
    }
    case "parameters.name_driven": return nameDriven(p, t, mode, env);
    case "parameters.import": return importParams(p, t, mode, env);
  }
}

function trimmedName(v: unknown): string | null {
  const s = str(v)?.trim();
  return s ? s : null;
}

function add(p: Record<string, unknown>, t: ParamTable, mode: "call" | "replay", env?: CallEnv): Outcome {
  const name = trimmedName(p["name"]);
  if (!name) return { error: "`name` is required" };
  const expression = exprArg(p["expression"]) ?? exprArg(p["value"]);
  if (expression === undefined) return { error: "`expression` must be a number or text" };
  if (nameTaken(t, name)) return { error: `there is already a parameter \`${name}\`` };
  if (t.params.length >= MAX_PARAMS) return { error: "too many parameters" };
  const misread = mode === "call" && !isTextUnit(str(p["unit"]) ?? "") ? typedProblem(expression) : null;
  if (misread !== null) return { error: misread };
  const r = setParam(t, name, expression, str(p["unit"]), str(p["comment"]), mode, env);
  if ("error" in r) return r;
  const favorite = p["favorite"] === true ? [...r.table.favorites.filter((f) => f !== name), name] : r.table.favorites;
  return { ...r, table: { ...r.table, favorites: favorite } };
}

/** Add or change a user parameter (upstream Document::set_param and set_text_param). */
function setParam(t: ParamTable, name: string, expression: string, unit: string | undefined, comment: string | undefined, mode: "call" | "replay", env?: CallEnv): Outcome {
  const existing = findParam(t, name);
  const made = paramFor(t, name, expression, unit, comment, existing, (e) => inferUnit(t, e, env?.driven));
  if ("error" in made) return made;
  const { param, group } = made;
  const params = existing ? t.params.map((x) => (x.name === name ? param : x)) : [...t.params, param];
  const members = group !== null ? { ...t.members, [name]: group } : t.members;
  const next: ParamTable = { ...t, params, members };
  if (mode === "call") {
    const ev = evaluateTable(next, env?.driven);
    const error = ev.errors.get(name);
    if (error !== undefined) return { error };
  }
  return { table: next, renames: [], name, expression: param.expression };
}

/** Parameter `name` as `expression` makes it, `existing` being the one it replaces, or why it can't be: setParam's checks
 *  without the table around it, which an import calls once per row. `infer` works out the unit of a new number parameter
 *  given none. */
function paramFor(t: ParamTable, name: string, expression: string, unit: string | undefined, comment: string | undefined, existing: Param | undefined, infer: (expression: string) => string): { param: Param; group: number | null } | { error: string } {
  const text = unit !== undefined ? isTextUnit(unit) : isText(existing);
  if (unit !== undefined && !isTextUnit(unit) && isText(existing)) return { error: `\`${name}\` is a text parameter` };
  if (text && existing && !isText(existing)) return { error: `\`${name}\` is a number parameter` };
  if (drivenOf(t, name)) return { error: `\`${name}\` is a read-only driven dimension parameter and cannot be edited` };
  // The name of a parameter there is was checked when it was made, and renaming its namespace can have made it longer than
  // a new one may be: it stays in its group.
  const ns = existing ? { group: null } : userNamespace(t, name);
  if ("error" in ns) return ns;
  if (bytes(expression) > MAX_EXPRESSION_BYTES) return { error: "expression too long" };
  if (comment !== undefined && bytes(comment) > MAX_EXPRESSION_BYTES) return { error: "comment too long" };
  if (text) {
    // A text is the text as typed, or a words expression built from parameters (upstream set_text_param).
    const built = isBuilt(expression);
    const stored = built ? expression.trim() : unquote(expression);
    return { param: { name, expression: stored, unit: TEXT_UNIT, comment: comment ?? existing?.comment ?? "", ...(built ? { built: true as const } : {}) }, group: ns.group };
  }
  if (!expression.trim()) return { error: "empty expression" };
  if (unit !== undefined) {
    const why = nuocadUnitProblem(unit);
    if (why) return { error: why };
  }
  return { param: { name, expression: expression.trim(), unit: unit?.trim() ?? existing?.unit ?? infer(expression), comment: comment ?? existing?.comment ?? "" }, group: ns.group };
}

function change(p: Record<string, unknown>, t: ParamTable, mode: "call" | "replay", env?: CallEnv): Outcome {
  const hasExpr = p["expression"] !== undefined || p["value"] !== undefined;
  // NuoCAD deviates: upstream lands what else the call asks for and skips the unit. A step in a log is not held to it, so
  // a design saved with such a unit still opens.
  const unitAlone = mode === "call" && !hasExpr && p["unit"] !== undefined ? { error: "`unit` is read only with `expression` or `value`: give the parameter's value too" } : null;
  if (unitAlone && (p["changes"] !== undefined || p["delete"] !== undefined)) return unitAlone;
  if (p["changes"] !== undefined) return changeMany(p["changes"], t, mode, env);
  if (typeof p["delete"] === "string") return remove(t, p["delete"].trim(), mode, env);
  let name = trimmedName(p["name"]);
  if (!name) return { error: "`name` is required" };
  let table = t;
  const renames: (readonly [string, string])[] = [];
  if (typeof p["new_name"] === "string") {
    const r = rename(table, name, p["new_name"]);
    if ("error" in r) return r;
    renames.push(...r.renames);
    table = r.table;
    name = p["new_name"].trim();
  }
  if ((hasExpr || typeof p["unit"] === "string") && drivenOf(table, name)) return { error: `\`${name}\` is a read-only driven dimension parameter and cannot be edited` };
  if (unitAlone) return unitAlone;
  let e: string | undefined;
  if (hasExpr) {
    e = exprArg(p["expression"]) ?? exprArg(p["value"]);
    if (e === undefined) return { error: "`expression` must be a number or text" };
  } else if (!(renames.length || p["favorite"] !== undefined || p["comment"] !== undefined)) return { error: "`expression` must be a number or text" };
  // A number with a thousands separator is refused as it is typed; the parameter's own expression given again is not
  // typed, and a step in a log is read as it was built.
  const current = findParam(table, name);
  const misread = mode === "call" && e !== undefined && !isText(current) && !isTextUnit(str(p["unit"]) ?? "") ? typedProblem(e, current?.expression) : null;
  if (misread !== null) return { error: misread };
  let changedThrough: string | undefined;
  // `name = expression` names the value being changed (#4071): the parameter is renamed, references following, and
  // takes the expression. A text parameter's text is only text.
  const def = e !== undefined && !(isText(findParam(table, name)) || (typeof p["unit"] === "string" && isTextUnit(p["unit"]))) ? definitionOf(e) : null;
  if (def) {
    if (renames.length) return { error: `\`${def.name} = …\` renames \`${name}\` already: give \`new_name\` or \`name = expression\`, not both` };
    if (!def.expression) return { error: `\`${def.name} =\` needs a value after the \`=\`` };
    const refersTo = findParam(table, name)?.expression.trim();
    if (refersTo === def.name && findParam(table, def.name)) {
      changedThrough = name;
      name = def.name;
    }
    if (def.name !== name) {
      if (nameTaken(table, def.name)) return { error: `there is already a parameter \`${def.name}\`: type \`${def.name}\` to use it, or change it in Parameters` };
      const r = rename(table, name, def.name);
      if ("error" in r) return r;
      renames.push(...r.renames);
      table = r.table;
      name = def.name;
    }
    e = def.expression;
  }
  const unit = str(p["unit"]);
  const comment = str(p["comment"]);
  if (e !== undefined) {
    const r = setParam(table, name, e, unit, comment, mode, env);
    if ("error" in r) return r;
    table = r.table;
  } else {
    if (!hasParameter(table, name)) return { error: `no parameter \`${name}\`` };
    if (comment !== undefined) {
      const r = setComment(table, name, comment);
      if ("error" in r) return r;
      table = r.table;
    }
  }
  if (typeof p["favorite"] === "boolean") {
    if (!hasParameter(table, name)) return { error: `unknown parameter \`${name}\`` };
    table = { ...table, favorites: p["favorite"] ? [...table.favorites.filter((f) => f !== name), name] : table.favorites.filter((f) => f !== name) };
  }
  return { table, renames, name, ...(e !== undefined ? { expression: findParam(table, name)?.expression ?? e } : {}), ...(changedThrough ? { changedThrough } : {}) };
}

/** A definition typed as a value (`w = 3`, `#w = 3`), or null (expr.ts definition). */
function definitionOf(text: string): { name: string; expression: string } | null {
  const eq = text.indexOf("=");
  if (eq < 0) return null;
  let left = text.slice(0, eq).trim();
  const right = text.slice(eq + 1).trim();
  if (left.startsWith("#")) left = left.slice(1);
  if (right.startsWith("=")) return null;
  if (!left.split(".").every((s) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(s))) return null;
  return { name: left, expression: right };
}

/** The parameter to name when the change of `changed` is refused (upstream param_to_blame): of the `errors` it leaves in
 *  `changed` or adds to those there were `before`, first one of a changed parameter, and among those first one whose own
 *  expression is wrong. A parameter that reads a wrong one has an error too, and may be worked out first. */
function parameterToBlame(params: readonly Param[], errors: ReadonlyMap<string, string>, before: ReadonlyMap<string, string>, changed: ReadonlySet<string>): string | undefined {
  const refused = [...errors.keys()].filter((n) => changed.has(n) || !before.has(n)).sort();
  if (!refused.length) return undefined;
  const byName = new Map(params.map((p) => [p.name, p]));
  const rank = (n: string): number => {
    const p = byName.get(n);
    const readsAWrongOne = p !== undefined && readsOf(p).some((r) => r !== n && errors.has(r));
    return (changed.has(n) ? 0 : 2) + (readsAWrongOne ? 1 : 0);
  };
  return refused.reduce((best, n) => (rank(n) < rank(best) ? n : best));
}

/** Change existing expressions together, against their final dependency graph (upstream change_params_atomic): never
 *  creates a parameter; all or nothing. */
function changeMany(changes: unknown, t: ParamTable, mode: "call" | "replay", env?: CallEnv): Outcome {
  if (changes === null || typeof changes !== "object" || Array.isArray(changes)) return { error: "`changes` must be an object {name: expression, …}" };
  const entries = Object.entries(changes as Record<string, unknown>);
  if (entries.length > 10_000) return { error: "too many parameter changes" };
  const before = mode === "call" ? evaluateTable(t, env?.driven).errors : new Map<string, string>();
  let params = [...t.params];
  const changed = new Set<string>();
  for (const [rawName, raw] of entries) {
    const name = rawName.trim();
    const expression = exprArg(raw);
    if (expression === undefined || bytes(expression) > MAX_EXPRESSION_BYTES || !expression.trim()) return { error: "expression is empty or too long" };
    if (drivenOf(t, name)) return { error: `\`${name}\` is a read-only driven dimension parameter and cannot be edited` };
    const i = params.findIndex((x) => x.name === name);
    if (i < 0) return { error: `unknown parameter \`${name}\`` };
    const cur = params[i]!;
    const misread = mode === "call" && !isText(cur) ? typedProblem(expression, cur.expression) : null;
    if (misread !== null) return { error: `\`changes.${rawName}\`: ${misread}` };
    let next: Param;
    if (isText(cur)) {
      const built = isBuilt(expression);
      const { built: _b, ...rest } = cur;
      void _b;
      next = { ...rest, expression: built ? expression.trim() : unquote(expression), ...(built ? { built: true as const } : {}) };
    } else next = { ...cur, expression: expression.trim() };
    if (next.expression !== cur.expression || Boolean(next.built) !== Boolean(cur.built)) changed.add(name);
    params[i] = next;
  }
  const table = { ...t, params };
  if (mode === "call") {
    const ev = evaluateTable(table, env?.driven);
    const wrong = parameterToBlame(params, ev.errors, before, changed);
    if (wrong !== undefined) return { error: `parameter \`${wrong}\`: ${ev.errors.get(wrong)!}` };
  }
  return { table, renames: [], changed: [...changed] };
}

function remove(t: ParamTable, name: string, mode: "call" | "replay", env?: CallEnv): Outcome {
  const p = findParam(t, name);
  if (!p) {
    if (drivenOf(t, name)) return { error: `\`${name}\` is a driven dimension parameter: delete or edit the sketch dimension instead` };
    return { error: `unknown parameter \`${name}\`` };
  }
  if (mode === "call") {
    const users = [...parameterUsers(t, name), ...(env?.stepUsers(name) ?? [])];
    if (users.length) return { error: `\`${name}\` is used by ${users.map(describeUser).join(", ")}` };
  }
  const members = { ...t.members };
  delete members[name];
  return { table: { ...t, params: t.params.filter((x) => x.name !== name), favorites: t.favorites.filter((f) => f !== name), members }, renames: [], deleted: name };
}

/** A driven name with its comment set, or without one when `comment` is empty. */
function withComment(d: DrivenName, comment: string): DrivenName {
  const { comment: _old, ...rest } = d;
  return comment ? { ...rest, comment } : rest;
}

function setComment(t: ParamTable, name: string, comment: string): Outcome {
  if (bytes(comment) > MAX_EXPRESSION_BYTES) return { error: "comment too long" };
  if (findParam(t, name)) return { table: { ...t, params: t.params.map((x) => (x.name === name ? { ...x, comment } : x)) }, renames: [], name };
  const d = drivenOf(t, name);
  if (!d) return { error: `unknown parameter \`${name}\`` };
  return { table: { ...t, driven: t.driven.map((x) => (x.name === name ? withComment(x, comment) : x)) }, renames: [], name };
}

/** Rename `old` to `new` everywhere in the table: the parameter, every expression that reads it, favourites and group
 *  membership (upstream rename_param). The steps' values follow through `renames` (cadops.ts amends them). */
export function rename(t: ParamTable, old: string, rawNew: string): Outcome {
  const to = rawNew.trim();
  if (!hasParameter(t, old)) return { error: `unknown parameter \`${old}\`` };
  if (old === to) return { table: t, renames: [], name: to };
  const ns = userNamespace(t, to);
  if ("error" in ns) return ns;
  if (ns.group !== null && !findParam(t, old)) return { error: "only a user parameter can enter a namespace" };
  if (nameTaken(t, to)) return { error: `there is already a parameter \`${to}\`` };
  return renameMany(t, [[old, to]], ns.group);
}

/** Rename several names at once (a namespace move renames all its members). */
function renameMany(t: ParamTable, pairs: readonly (readonly [string, string])[], group?: number | null): Applied | { error: string } {
  const map = new Map(pairs);
  const rewrite = (e: string, words: boolean) => renameAll(e, map, words);
  const params: Param[] = [];
  for (const p of t.params) {
    const expression = rewrite(p.expression, isText(p) ? Boolean(p.built) : true);
    if (expression !== p.expression && bytes(expression) > MAX_EXPRESSION_BYTES) return { error: `renaming makes parameter \`${p.name}\`'s expression longer than 4096 bytes` };
    params.push({ ...p, name: map.get(p.name) ?? p.name, expression: isText(p) && !p.built ? p.expression : expression });
  }
  const members: Record<string, number> = {};
  for (const [n, g] of Object.entries(t.members)) members[map.get(n) ?? n] = g;
  if (group !== undefined && pairs.length === 1) {
    const [, to] = pairs[0]!;
    if (group !== null) members[to] = group;
    else if (to.includes(".") === false && t.groups.find((g) => g.id === groupOf(members, to))?.namespace) delete members[to];
  }
  return {
    table: { ...t, params, favorites: t.favorites.map((f) => map.get(f) ?? f), members, driven: t.driven.map((d) => ({ ...d, name: map.get(d.name) ?? d.name })) },
    renames: pairs,
    ...(pairs.length === 1 ? { name: pairs[0]![1] } : {}),
  };
}

/** `e` with every name of `map` renamed at once (a swap stays a swap). */
export function renameAll(e: string, map: ReadonlyMap<string, string>, numeric = true): string {
  const to = (name: string) => map.get(name) ?? null;
  return numeric ? renameReferences(e, to) : renameWordsReferences(e, to);
}

function groupCreate(p: Record<string, unknown>, t: ParamTable): Outcome {
  if (p["id"] !== undefined) return { error: "`id` (a script's replay id) is not ported: NuoCAD mints a group's id" };
  const name = str(p["name"])?.trim();
  if (name === undefined) return { error: "`name` must be text" };
  const parent = p["parent"] ?? null;
  if (parent !== null && !Number.isInteger(parent)) return { error: "`parent` must be a group id" };
  const namespace = p["namespace"] === true;
  if (t.groups.length >= MAX_PARAMS) return { error: "too many parameter groups" };
  if (namespace && parent === null && nameTaken(t, name)) return { error: `the name \`${name}\` is already used` };
  const group: ParamGroup = { id: t.nextGroup, name, ...(parent !== null ? { parent: parent as number } : {}), ...(namespace ? { namespace: true as const } : {}) };
  const groups = [...t.groups, group];
  const paths = namespaces(groups);
  if ("error" in paths) return paths;
  if (parent !== null && !t.groups.some((g) => g.id === parent)) return { error: `unknown parameter group ${String(parent)}` };
  if (namespace && parent !== null) {
    const path = [...paths].find(([, id]) => id === group.id)?.[0];
    if (path && nameTaken(t, path)) return { error: `parameter \`${path}\` already exists` };
  }
  return { table: { ...t, groups, nextGroup: t.nextGroup + 1 }, renames: [], group };
}

function groupRename(p: Record<string, unknown>, t: ParamTable): Outcome {
  const id = p["group"];
  if (!Number.isInteger(id)) return { error: "`group` must be a group id" };
  const cur = t.groups.find((g) => g.id === id);
  if (!cur) return { error: `unknown parameter group ${String(id)}` };
  const name = str(p["name"])?.trim();
  if (name === undefined) return { error: "`name` must be text" };
  const parent = p["parent"] === undefined ? cur.parent : p["parent"] === null ? undefined : p["parent"];
  if (parent !== undefined && !Number.isInteger(parent)) return { error: "`parent` must be a group id or null" };
  const { parent: _p, ...rest } = cur;
  void _p;
  const edited: ParamGroup = { ...rest, name, ...(parent !== undefined ? { parent: parent as number } : {}) };
  const groups = t.groups.map((g) => (g.id === id ? edited : g));
  const paths = namespaces(groups);
  if ("error" in paths) return paths;
  if (!cur.namespace) return { table: { ...t, groups }, renames: [], group: edited };
  // A root namespace's name is a name of the design, as groupCreate checks: it cannot take a parameter's.
  if (edited.parent === undefined && (cur.parent !== undefined || name !== cur.name) && hasParameter(t, name)) return { error: `the name \`${name}\` is already used` };
  // A namespace's new path renames its members (`motor.kv` → `engine.kv`), and every expression follows.
  const byId = new Map([...paths].map(([path, gid]) => [gid, path]));
  const edits: [string, string][] = [];
  for (const [old, gid] of Object.entries(t.members)) {
    const prefix = byId.get(gid);
    const dot = old.lastIndexOf(".");
    if (prefix !== undefined && dot >= 0) {
      const to = `${prefix}.${old.slice(dot + 1)}`;
      if (to !== old) edits.push([old, to]);
    }
  }
  const taken = new Set([...t.params.map((x) => x.name), ...t.driven.map((d) => d.name), ...namespaceRoots(t)]);
  for (const [, to] of edits) {
    if (taken.has(to) && !edits.some(([from]) => from === to)) return { error: `there is already a parameter \`${to}\`` };
  }
  const renamed = renameMany({ ...t, groups }, edits);
  if ("error" in renamed) return renamed;
  const { name: _single, ...outcome } = renamed;
  return { ...outcome, group: edited };
}

function nameDriven(p: Record<string, unknown>, t: ParamTable, mode: "call" | "replay", env?: CallEnv): Outcome {
  const sketch = str(p["sketch"]);
  const constraint = str(p["constraint"]);
  const name = trimmedName(p["name"]);
  if (!sketch) return { error: "`sketch` must be the sketch's step id or name" };
  if (!constraint) return { error: "`constraint` must be a dimension's id" };
  if (!name) return { error: "`name` is required" };
  const why = paramNameProblem(name) ?? (namespaceRoots(t).includes(name) ? `\`${name}\` names a namespace` : null);
  if (why) return { error: why };
  if (nameTaken(t, name)) return { error: `there is already a parameter \`${name}\`` };
  let sketchId = sketch;
  if (mode === "call" && env?.drivenDimension) {
    const d = env.drivenDimension(sketch, constraint);
    if ("error" in d) return d;
    if (!d.driven) return { error: `constraint \`${constraint}\` is not a driven dimension: name a reference dimension, or give the dimension's value as an expression` };
    sketchId = d.sketch;
  }
  if (t.driven.some((d) => d.sketch === sketchId && d.constraint === constraint)) return { error: `dimension \`${constraint}\` already has a name` };
  return { table: { ...t, driven: [...t.driven, { name, sketch: sketchId, constraint }] }, renames: [], name };
}

// --- Import and export -----------------------------------------------------------------------------------------------

/** Split records or fields only outside quotes (upstream split_csv). */
function splitCsv(text: string, sep: string): string[] {
  const out: string[] = [];
  let quoted = false;
  let cur = "";
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    if (c === sep && !quoted) {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out;
}

/** A field a spreadsheet would run as a formula is written with a `'` before it (upstream crates/doc/src/csv.rs). The
 *  full-width forms act as formulas in some locales. Leading `'` and spaces don't hide a formula: a spreadsheet may trim
 *  the spaces as it reads. */
const FORMULA_START = /^['\s]*[=+\-@\t\r\n＝＋－＠]/;
/** A whole finite number and nothing else (upstream plain_number: Rust's f64 parse), which a spreadsheet reads as that
 *  number, so it needs no guard: `-5`, `+1e-9`. */
const PLAIN_NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
export function csvField(s: string): string {
  const guarded = FORMULA_START.test(s) && !PLAIN_NUMBER.test(s) ? `'${s}` : s;
  return /[",;\t\n\r]/.test(guarded) || guarded !== guarded.trim() ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}
function unguard(s: string): string {
  return s.startsWith("'") && FORMULA_START.test(s.slice(1)) ? s.slice(1) : s;
}

/** The separator a CSV uses, read from its header line (upstream csv.rs separator): `;` when the header has a `;` and no
 *  `,` outside quotes, else `,`. Spreadsheets in many languages write `;`, because their decimal mark is a comma. */
function csvSeparator(header: string): "," | ";" {
  return splitCsv(header, ";").length > 1 && splitCsv(header, ",").length === 1 ? ";" : ",";
}

function csvFields(record: string, separator: "," | ";"): string[] | { error: string } {
  const out: string[] = [];
  for (const raw of splitCsv(record, separator)) {
    const field = raw.trim();
    if (!field.includes('"')) {
      out.push(unguard(field));
      continue;
    }
    const inner = field.startsWith('"') && field.endsWith('"') && field.length >= 2 ? field.slice(1, -1) : null;
    if (inner === null || inner.split('""').some((part) => part.includes('"'))) return { error: "invalid quoting in parameter CSV" };
    out.push(unguard(inner.replace(/""/g, '"')));
  }
  return out;
}

/** One row of an imported parameter table. `value`: the number in the `value` column beside an expression. */
interface ImportRow {
  readonly name: string;
  readonly expression: string;
  readonly unit?: string;
  readonly comment?: string;
  readonly favorite?: boolean;
  readonly value?: number;
}

/** The `favorite` cell export writes: `true` or `false`; `undefined` for an empty one. */
function favoriteMark(mark: unknown): boolean | undefined | { error: string } {
  if (mark === undefined || mark === null || typeof mark === "boolean") return mark ?? undefined;
  const text = typeof mark === "string" ? mark.trim().toLowerCase() : JSON.stringify(mark);
  if (text === "") return undefined;
  return text === "true" ? true : text === "false" ? false : { error: `\`favorite\` must be true or false, not \`${text}\`` };
}

/** The rows a parameters import names (CSV with a header, or JSON [{name, expression, unit?, comment?, favorite?}]).
 *  A mark that is neither true nor false is refused in a call and read as none in a step of a log (`mode`), which may
 *  have been recorded when an import didn't read the marks. */
function importRows(text: string, mode: "call" | "replay"): ImportRow[] | { error: string } {
  const marked = (mark: unknown): { favorite?: boolean } | { error: string } => {
    const favorite = favoriteMark(mark);
    if (favorite !== undefined && typeof favorite !== "boolean") return mode === "call" ? favorite : {};
    return favorite === undefined ? {} : { favorite };
  };
  if (text.trimStart().startsWith("[")) {
    let v: unknown;
    try {
      v = JSON.parse(text);
    } catch (e) {
      return { error: `parameters JSON: ${(e as Error).message}` };
    }
    if (!Array.isArray(v)) return { error: "parameters JSON must be a list" };
    const rows: ImportRow[] = [];
    for (const r of v) {
      const s = (k: string): string | undefined => {
        const x = r !== null && typeof r === "object" ? (r as Record<string, unknown>)[k] : undefined;
        return typeof x === "string" ? x : typeof x === "number" && Number.isFinite(x) ? String(x) : undefined;
      };
      const name = s("name");
      if (name === undefined) return { error: "a parameter without `name`" };
      const unit = s("unit");
      const comment = s("comment");
      const favorite = marked((r as Record<string, unknown>)["favorite"]);
      if ("error" in favorite) return favorite;
      const value = (r as Record<string, unknown>)["value"];
      rows.push({ name, expression: s("expression") ?? s("value") ?? "", ...(unit !== undefined ? { unit } : {}), ...(comment !== undefined ? { comment } : {}), ...favorite, ...(typeof value === "number" ? { value } : {}) });
    }
    return rows;
  }
  const records = splitCsv(text.replace(/^\ufeff/, ""), "\n").map((r) => r.replace(/\r$/, ""));
  const separator = csvSeparator(records[0] ?? "");
  const header = csvFields(records[0] ?? "", separator);
  if ("error" in header) return header;
  const col = (n: string) => header.findIndex((h) => h.trim().toLowerCase() === n);
  const ni = col("name");
  const ei = col("expression") >= 0 ? col("expression") : col("value");
  if (ni < 0 || ei < 0) return { error: "the CSV needs `name` and `expression` columns" };
  const ui = col("unit");
  const ci = col("comment");
  const fi = col("favorite");
  const vi = col("value");
  const rows: ImportRow[] = [];
  for (const record of records.slice(1).filter((r) => r.trim()).slice(0, MAX_PARAMS + 1)) {
    const f = csvFields(record, separator);
    if ("error" in f) return f;
    const favorite = marked(fi >= 0 ? f[fi] : undefined);
    if ("error" in favorite) return favorite;
    // A spreadsheet may write the number back with a decimal comma.
    const value = vi >= 0 ? (f[vi] ?? "").trim().replaceAll(",", ".") : "";
    // An empty unit field is a unit-less parameter, as upstream reads it, not a unit to guess.
    rows.push({ name: f[ni] ?? "", expression: f[ei] ?? "", ...(ui >= 0 && f[ui] !== undefined ? { unit: f[ui] } : {}), ...(ci >= 0 && f[ci] !== undefined ? { comment: f[ci] } : {}), ...favorite, ...(PLAIN_NUMBER.test(value) ? { value: Number(value) } : {}) });
  }
  return rows;
}

/** Whether each import row is a text parameter: its unit says so, else the row before it of that name, else the design's
 *  parameter (upstream import_params' `text_rows`). */
function importTextRows(rows: readonly { name: string; unit?: string }[], t: ParamTable): boolean[] {
  const last = new Map<string, boolean>();
  return rows.map((r) => {
    const name = r.name.trim();
    const was = last.get(name) ?? isText(findParam(t, name));
    const text = r.unit !== undefined ? isTextUnit(r.unit) : was;
    last.set(name, text);
    return text;
  });
}

/** The order import rows apply in, or null for a cycle (upstream params_import_order::order): a row waits for the rows
 *  whose final definitions its expression reads (only a name's last row contributes its references; a text is literal),
 *  and a duplicate row for the row before it of that name, so the last write wins. Kahn's algorithm, ready rows in input
 *  order. */
export function importOrder(rows: readonly { name: string; expression: string; text: boolean }[], refs: (expression: string) => string[]): number[] | null {
  const last = new Map<string, number>();
  const previous: (number | undefined)[] = rows.map((r, i) => {
    const before = last.get(r.name);
    last.set(r.name, i);
    return before;
  });
  const dependents: number[][] = rows.map(() => []);
  const counts = rows.map((r, i) => {
    const deps = new Set<number>();
    if (last.get(r.name) === i && !r.text) for (const n of refs(r.expression)) {
      const d = last.get(n);
      if (d !== undefined) deps.add(d);
    }
    if (previous[i] !== undefined) deps.add(previous[i]!);
    for (const d of deps) dependents[d]!.push(i);
    return deps.size;
  });
  const ready = counts.flatMap((c, i) => (c === 0 ? [i] : []));
  const ordered: number[] = [];
  for (let head = 0; head < ready.length; head++) {
    const i = ready[head]!;
    ordered.push(i);
    for (const d of dependents[i]!) if (--counts[d]! === 0) ready.push(d);
  }
  return ordered.length === rows.length ? ordered : null;
}

function importParams(p: Record<string, unknown>, t: ParamTable, mode: "call" | "replay", env?: CallEnv): Outcome {
  if ((p["path"] ?? undefined) !== undefined && (mode === "call" || p["text"] === undefined)) return { error: "`path` is not read by the design: the host reads the file and passes its `text`" };
  const text = str(p["text"]);
  if (text === undefined) return { error: "`text` must be text" };
  if (bytes(text) > MAX_IMPORT_BYTES) return { error: `an import of at most ${MAX_IMPORT_BYTES} bytes` };
  const rows = importRows(text, mode);
  if ("error" in rows) return rows;
  if (rows.length > MAX_PARAMS) return { error: "too many parameters" };
  const texts = importTextRows(rows, t);
  const imported = importRowsInto(rows, texts, t, mode, env);
  if (mode === "replay") return imported;
  const misread = misreadRows(rows, texts, "error" in imported ? null : evaluateTable(imported.table, env?.driven), t);
  return misread === null ? imported : { error: misread, whole: true };
}

/** Most rows a refused import names one by one. */
const MOST_ROWS_NAMED = 10;

/** The rows whose expression is a number with a thousands separator, named with what each would be read as, or null
 *  (upstream #38676): `2 500 mm` in a table would come in as 1000 mm. A table exported from a design that holds such a
 *  product has the product in its `value` column too, so that row is what it says, as is one that gives a parameter the
 *  expression it has. `ev`: the values with the table imported, null when it can't be. */
function misreadRows(rows: readonly ImportRow[], texts: readonly boolean[], ev: Evaluated | null, t: ParamTable): string | null {
  const isProduct = (r: ImportRow): boolean => {
    const v = r.value === undefined ? undefined : ev?.values.get(r.name.trim());
    if (v === undefined) return false;
    const read = roundReported(valueInUnit(v, r.unit?.trim() ?? findParam(t, r.name.trim())?.unit ?? "mm"));
    return Math.abs(r.value! - read) <= 1e-9 * Math.abs(read);
  };
  const misread = rows.flatMap((r, i) => {
    const why = texts[i] ? null : typedProblem(r.expression, findParam(t, r.name.trim())?.expression);
    return why === null || isProduct(r) ? [] : [`\`${clip(r.name)}\`: ${clip(why)}`];
  });
  if (!misread.length) return null;
  const more = misread.length > MOST_ROWS_NAMED ? `; and ${misread.length - MOST_ROWS_NAMED} more` : "";
  return `${misread.slice(0, MOST_ROWS_NAMED).join("; ")}${more}. Nothing was imported`;
}

/** The table with the rows of an import in it (upstream with_imported_rows). */
function importRowsInto(rows: readonly ImportRow[], texts: readonly boolean[], t: ParamTable, mode: "call" | "replay", env?: CallEnv): Outcome {
  // The rows apply in dependency order (upstream params_import_order), each looked up by name, and a new row given no unit
  // takes it from the values so far, which each row adds its own to (upstream import_row's `vals`): the table is built
  // once, not worked out again per row. Existing parameters keep their places, new ones follow their first row.
  const order = importOrder(rows.map((r, i) => ({ name: r.name.trim(), expression: r.expression, text: texts[i]! })), references);
  if (order === null) return { error: "circular parameter references in import" };
  const params: (Param | undefined)[] = [...t.params];
  const at = new Map(params.map((x, i) => [x!.name, i]));
  for (const row of rows) {
    const name = row.name.trim();
    if (!at.has(name)) {
      at.set(name, params.length);
      params.push(undefined);
    }
  }
  const members: Record<string, number> = { ...t.members };
  const vals = new Map<string, Value>();
  let valued = false;
  const lookup: Lookup = (n) => vals.get(n) ?? { error: `unknown parameter \`${n}\`` };
  for (const index of order) {
    const row = rows[index]!;
    const name = row.name.trim();
    const i = at.get(name)!;
    const existing = params[i];
    if (!existing && nameTaken(t, name)) return { error: `parameter \`${name}\`: there is already a parameter \`${name}\`` };
    const made = paramFor(t, name, row.expression, row.unit, row.comment, existing, (e) => {
      if (!valued) {
        // The first row that needs it works out the table as imported so far, once; later rows add theirs.
        const sofar = params.filter((x): x is Param => x !== undefined);
        for (const [k, v] of evaluateTable({ ...t, params: sofar, members }, env?.driven).values) vals.set(k, v);
        valued = true;
      }
      return unitOfValue(e, lookup);
    });
    if ("error" in made) return { error: `parameter \`${name}\`: ${made.error}` };
    params[i] = made.param;
    if (made.group !== null) members[name] = made.group;
    if (valued && !isText(made.param)) {
      const v = evaluateDef({ name, expression: made.param.expression, unit: made.param.unit }, lookup);
      if (v.ok) vals.set(name, v.value);
      else vals.delete(name);
    }
  }
  const imported = rows.map((r) => r.name.trim());
  let favorites = [...t.favorites];
  rows.forEach((r, i) => {
    if (r.favorite === undefined) return;
    favorites = favorites.filter((f) => f !== imported[i]);
    if (r.favorite) favorites.push(imported[i]!);
  });
  const table: ParamTable = { ...t, params: params as Param[], favorites, members };
  if (mode === "call") {
    const ev = evaluateTable(table, env?.driven);
    for (const name of imported) {
      const e = ev.errors.get(name);
      if (e !== undefined) return { error: `parameter \`${name}\`: ${e}` };
    }
  }
  return { table, renames: [], imported, changed: imported };
}

// --- Rows ------------------------------------------------------------------------------------------------------------

/** One row of the parameters table (upstream ParameterRow). `value` is mm / degrees / g whatever the unit; `display_value`
 *  is in the parameter's own unit. */
export interface ParameterRow {
  readonly name: string;
  readonly user_group?: number;
  readonly expression: string;
  readonly unit: string;
  readonly value: number | null;
  readonly display_value: number | null;
  readonly error: string | null;
  readonly comment: string;
  readonly source: "user" | "driven";
  readonly feature?: string;
  readonly input?: string;
  readonly favorite: boolean;
  readonly uses: readonly string[];
  readonly used_by: readonly string[];
  readonly text?: string;
  readonly read_only: boolean;
}

/** Every row: user parameters in their order, then the named driven dimensions. `sketchName` names a driven dimension's
 *  sketch for its `feature`. */
export function parameterRows(t: ParamTable, ev: Evaluated, sketchName: (id: string) => string = (id) => id): ParameterRow[] {
  // Each name's edges indexed once, so a table of many parameters lists in one pass.
  const usesOf = new Map<string, Set<string>>();
  const usedByOf = new Map<string, Set<string>>();
  for (const [a, b] of parameterEdges(t)) {
    (usesOf.get(a) ?? usesOf.set(a, new Set()).get(a)!).add(b);
    (usedByOf.get(b) ?? usedByOf.set(b, new Set()).get(b)!).add(a);
  }
  const uses = (n: string) => [...(usesOf.get(n) ?? [])];
  const usedBy = (n: string) => [...(usedByOf.get(n) ?? [])];
  const favorites = new Set(t.favorites);
  const rows: ParameterRow[] = [];
  for (const p of t.params) {
    const v = ev.values.get(p.name);
    const text = isText(p);
    const group = groupOf(t.members, p.name);
    rows.push({
      name: p.name,
      ...(group !== undefined ? { user_group: group } : {}),
      expression: p.expression,
      unit: p.unit,
      value: v ? roundReported(v.value) : null,
      display_value: v && !text ? roundReported(valueInUnit(v, p.unit)) : null,
      error: ev.errors.get(p.name) ?? null,
      comment: p.comment,
      source: "user",
      favorite: favorites.has(p.name),
      uses: uses(p.name),
      used_by: usedBy(p.name),
      ...(text && ev.texts.has(p.name) ? { text: ev.texts.get(p.name)! } : {}),
      read_only: false,
    });
  }
  for (const d of t.driven) {
    const v = ev.values.get(d.name);
    const k = v ? kindOf(v) : null;
    rows.push({
      name: d.name,
      expression: v ? String(roundReported(v.value)) : "",
      unit: k ? defaultUnit(k) : "",
      value: v ? roundReported(v.value) : null,
      display_value: v ? roundReported(v.value) : null,
      error: ev.errors.get(d.name) ?? null,
      comment: d.comment ?? "",
      source: "driven",
      feature: sketchName(d.sketch),
      input: d.constraint,
      favorite: favorites.has(d.name),
      uses: [],
      used_by: usedBy(d.name),
      read_only: true,
    });
  }
  return rows;
}

/** User parameters as CSV (`name,unit,expression,value,comment,favorite`; upstream params_csv). */
export function parametersCsv(t: ParamTable, ev: Evaluated): string {
  let out = "name,unit,expression,value,comment,favorite\n";
  for (const r of parameterRows(t, ev).filter((x) => x.source === "user")) {
    const p = findParam(t, r.name)!;
    const expression = isText(p) ? exported(p.expression, Boolean(p.built)) : r.expression;
    const value = r.display_value ?? r.value;
    out += `${csvField(r.name)},${csvField(r.unit)},${csvField(expression)},${value === null ? "" : String(value)},${csvField(r.comment)},${r.favorite}\n`;
  }
  return out;
}

/** User parameters as JSON [{name, expression, unit, comment, favorite?}]. */
export function parametersJson(t: ParamTable): string {
  return JSON.stringify(t.params.map((p) => ({ name: p.name, expression: isText(p) ? exported(p.expression, Boolean(p.built)) : p.expression, unit: p.unit, comment: p.comment, ...(t.favorites.includes(p.name) ? { favorite: true } : {}) })), null, 2);
}

/** A parameter's value in its kind's reply unit (mm, degrees, g …), as replies give it. */
export function reported(v: Value | undefined): number | null {
  return v ? roundReported(v.value) : null;
}
