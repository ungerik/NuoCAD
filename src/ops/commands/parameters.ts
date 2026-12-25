// The reads of the design's parameters (upstream crates/engine/src/cmd/parameters.rs `list`, `users`, `graph`,
// `export`, `complete` and `evaluate`, with their replies from crates/engine/src/schema/parameters.rs, at
// b01cd9515700fedc2f2bc2051b472dc93859d65e, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): step P1 of
// docs/plans/2026-11-18-extensions-mesh-assemblies.md. The changes are steps of the log (cadops.ts parameters).
//
// Where NuoCAD differs: no `d1`, `d2`, … feature or sketch parameters (only named ones, decision 51), so `filter: sketch`
// and `feature` list nothing and `include_model` adds only the named driven dimensions; `path` is refused (the runtime
// holds no files: the host's file tool writes `text`); `expr.evaluate` answers an angle in degrees, as every NuoCAD reply
// (porting guide §5), where upstream answers radians.

import { defaultUnit, evaluate, FUNCTIONS, kindFromUnit, kindOf, references, roundReported, toKind, typedProblem, unitProblem, UNITS, valueInUnit, valueOfKind, definition, type Kind } from "../expr.js";
import { retractedSteps, stepUsers } from "../paramops.js";
import { csvField, cycleNames, groupTree, hasParameter, isText, parameterEdges, parameterRows, parametersCsv, parametersJson, parameterUsers, findParam, type ParameterRow } from "../parameters.js";
import { parameterValues } from "../replay.js";
import { defineCommand, type ReadContext } from "../registry.js";
import { evaluateWords, isBuilt, isTextUnit, unquote, wordsReferences } from "../words.js";
import { array, flag, integer, nullable, object, oneOf, optional, string, type Schema } from "../schema.js";
import { badParams, fail, ok } from "../errors.js";

/** A JSON value of any shape (rows, users): described, checked as an object. */
const anyObject = (description: string): Schema<Record<string, unknown>> => ({
  kind: "object",
  optional: false,
  description,
  check: (v, at) => (v !== null && typeof v === "object" && !Array.isArray(v) ? null : { pointer: at, expected: "an object", got: v }),
  json: () => ({ type: "object", "x-kind": "object", description }),
});

/** Every row, with the values the sketches measure now. */
function rows(doc: ReadContext): { rows: ParameterRow[]; ev: ReturnType<typeof parameterValues> } {
  const ev = parameterValues(doc.state);
  const name = (id: string) => {
    const p = doc.folded.steps.find((s) => s.stepId === id)?.params["name"];
    return typeof p === "string" ? p : id;
  };
  return { rows: parameterRows(doc.state.parameters, ev, name), ev };
}

const sketchName = (doc: ReadContext) => (id: string) => {
  const p = doc.folded.steps.find((s) => s.stepId === id)?.params["name"];
  return typeof p === "string" ? p : id;
};

export const parametersList = defineCommand({
  id: "parameters.list",
  effects: "read-only",
  summary: "The design's parameters, favourites first: each one's expression, unit, value (mm, degrees), the parameters it uses and those that use it, and any cycles.",
  params: object({
    include_user_groups: optional(flag("include the groups and each user parameter's group id")),
    favorites: optional(nullable(flag("only the favourites; when true, `filter` is not read"))),
    filter: optional(nullable(string("which ones, case ignored: all, user, driven, sketch, feature, model or favorites; anything else lists all"))),
  }),
  result: object({
    parameters: array(anyObject("a parameter: name, expression, unit, value (mm, degrees, g), display_value (its own unit), error, comment, source (user or driven), feature and input (a driven dimension's sketch and constraint), favorite, uses, used_by, text (a text parameter's), read_only, user_group")),
    user_groups: optional(array(anyObject("a group: id, name, parent, namespace"))),
    count: integer(),
    cycles: array(string()),
  }),
  supported: ["filter user, driven, model, favorites", "include_user_groups", "text parameters"],
  rejected: ["sketch and feature parameters (d1, d2, …): NuoCAD names only what someone names (decision 51), so those filters list nothing"],
  read: (p, doc) => {
    const t = doc.state.parameters;
    const filter = p.favorites === true ? "favorites" : (p.filter ?? "all").toLowerCase();
    const listed = rows(doc).rows.filter((r) => {
      switch (filter) {
        case "favorites": case "favourites": case "favorite": return r.favorite;
        case "user": case "sketch": case "driven": case "feature": return r.source === filter;
        case "model": return r.source !== "user";
        default: return true;
      }
    });
    listed.sort((a, b) => Number(b.favorite) - Number(a.favorite));
    const groups = p.include_user_groups === true;
    const parameters = listed.map((r) => {
      const { user_group, ...rest } = r;
      return (groups && user_group !== undefined ? { ...rest, user_group } : rest) as Record<string, unknown>;
    });
    return ok({
      parameters,
      ...(groups ? { user_groups: t.groups.map((g) => ({ id: g.id, name: g.name, ...(g.parent !== undefined ? { parent: g.parent } : {}), namespace: g.namespace === true })) } : {}),
      count: parameters.length,
      cycles: cycleNames(t),
    });
  },
});

export const parametersUsers = defineCommand({
  id: "parameters.users",
  effects: "read-only",
  summary: "What uses a parameter: the parameters whose expressions read it, and the steps whose values do (a feature's input, a sketch dimension).",
  params: object({ name: string("the parameter, by name") }),
  result: object({
    name: string(),
    users: array(anyObject("a user: {type: parameter, name}, {type: feature, feature (its step id), name, input} or {type: dimension, feature (the sketch's step id), name, constraint}")),
    drives: array(anyObject("a step whose values read it: id (its step id) and name")),
  }),
  supported: ["parameters, feature values and sketch dimensions that read it"],
  rejected: [],
  read: (p, doc) => {
    const name = p.name.trim();
    if (!name) return fail(badParams("parameters.users", "/name", "a parameter's name", p.name));
    if (!hasParameter(doc.state.parameters, name)) return fail({ code: "BadParams", what: `parameters.users: no parameter \`${name}\``, recovery: "parameters.list names them", sideEffects: "none", context: { name } });
    const steps = stepUsers(doc.folded, name, sketchName(doc), retractedSteps(doc.state));
    const drives = [...new Map(steps.map((u) => [u.type === "parameter" ? "" : u.feature, u])).values()].filter((u) => u.type !== "parameter").map((u) => ({ id: (u as { feature: string }).feature, name: (u as { name: string }).name }));
    return ok({ name, users: [...parameterUsers(doc.state.parameters, name), ...steps] as unknown as Record<string, unknown>[], drives });
  },
});

export const parametersGraph = defineCommand({
  id: "parameters.graph",
  effects: "read-only",
  summary: "The parameters as a graph: every name, each (user, used) pair, the names on a cycle, and each parameter's error.",
  params: object({}),
  result: object({ nodes: array(string()), edges: array(array(string())), cycles: array(string()), errors: anyObject("each parameter's error, by name") }),
  supported: ["user, text and named driven parameters"],
  rejected: [],
  read: (_p, doc) => {
    const t = doc.state.parameters;
    const ev = parameterValues(doc.state);
    return ok({ nodes: [...t.params.map((x) => x.name), ...t.driven.map((d) => d.name)], edges: parameterEdges(t), cycles: cycleNames(t), errors: Object.fromEntries([...ev.errors].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) });
  },
});

export const parametersExport = defineCommand({
  id: "parameters.export",
  effects: "read-only",
  summary: "The user parameters as CSV (name, unit, expression, value, comment, favorite) or JSON, the text parameters.import reads back; with include_model, a report that adds the named driven dimensions.",
  params: object({
    format: optional(nullable(oneOf(["csv", "json", "CSV", "JSON"], "csv (default) or json"))),
    include_model: optional(nullable(flag("also the named driven dimensions, with source, owner and input (a report, not for import)"))),
    path: optional(nullable(string("refused: the runtime holds no files; write `text` with the host's file tool"))),
  }),
  result: object({ format: string(), path: nullable(string()), text: string(), not_exported: integer(), note: optional(string()) }),
  supported: ["csv", "json", "include_model"],
  rejected: ["path (the runtime holds no files: the host's file tool writes the reply's `text`)"],
  read: (p, doc) => {
    if (p.path != null) return fail(badParams("parameters.export", "/path", "absent: the runtime holds no files; write the reply's `text` with the host's file tool", p.path));
    const format = (p.format ?? "csv").toLowerCase();
    const t = doc.state.parameters;
    const { rows: all, ev } = rows(doc);
    let text: string;
    if (p.include_model === true) {
      const listed = all.map((r) => {
        const q = findParam(t, r.name);
        return { ...r, expression: q && isText(q) ? r.expression : r.expression };
      });
      if (format === "json") text = JSON.stringify(listed.map((r) => ({ name: r.name, expression: r.expression, unit: r.unit, value: r.display_value ?? r.value, comment: r.comment, favorite: r.favorite, source: r.source, owner: r.feature ?? null, input: r.input ?? null })), null, 2);
      else {
        // A field a spreadsheet would run as a formula gets its `'`, as the import CSV's (csvField).
        const q = csvField;
        text = "name,unit,expression,value,comment,favorite,source,owner,input\n" + listed.map((r) => `${q(r.name)},${q(r.unit)},${q(r.expression)},${r.display_value ?? r.value ?? ""},${q(r.comment)},${r.favorite},${q(r.source)},${q(r.feature ?? "")},${q(r.input ?? "")}\n`).join("");
      }
    } else text = format === "json" ? parametersJson(t) : parametersCsv(t, ev);
    return ok({ format, path: null, text, not_exported: 0 });
  },
});

/** The word an expression ends with, before the cursor (upstream completion_word). */
function completionWord(text: string): string {
  const m = /[\p{L}\p{N}_.]*$/u.exec(text);
  return m ? m[0] : "";
}

/** Whether each word of `query` starts a successive word of `name` (`ww` finds `wall_width`; upstream name_words_match). */
function wordsMatch(name: string, query: string): boolean {
  const words = name.split(/_|(?<=[a-z0-9])(?=[A-Z])/).filter(Boolean).map((w) => w.toLowerCase());
  let q = query.toLowerCase().replace(/_/g, "");
  for (const w of words) {
    if (!q) break;
    let n = 0;
    while (n < w.length && n < q.length && w[n] === q[n]) n++;
    q = q.slice(n);
  }
  return q === "";
}

/** How well `name` completes `word` (0 a prefix, 1 a substring, 2 the starts of its words), or null (upstream
 *  completion_rank). */
function completionRank(rawName: string, word: string): number | null {
  const name = rawName.endsWith(".") ? rawName.slice(0, -1) : rawName;
  let candidate = name, query = word;
  const dot = word.lastIndexOf(".");
  if (dot >= 0) {
    const parent = word.slice(0, dot);
    const at = name.lastIndexOf(".");
    if (at < 0 || !parent || name.slice(0, at) !== parent) return null;
    candidate = name.slice(at + 1);
    query = word.slice(dot + 1);
  }
  if (!query) return 0;
  const lq = query.toLowerCase(), lc = candidate.toLowerCase();
  if (lc.startsWith(lq)) return 0;
  if (lc.includes(lq)) return 1;
  return wordsMatch(candidate, query) ? 2 : null;
}

const KIND_WORD: Readonly<Record<Kind, string>> = { length: "length", angle: "angle", unitless: "number", mass: "mass", volume: "volume", area: "area" };

export const parametersComplete = defineCommand({
  id: "parameters.complete",
  effects: "read-only",
  summary: "Completions for the word before the cursor in an expression: parameters (by name, anywhere in it), functions, constants and units.",
  params: object({
    prefix: optional(nullable(string("the text before the cursor"))),
    include_groups: optional(nullable(flag("also the namespaces, each ending in a dot"))),
  }),
  result: object({ suggestions: array(anyObject("a suggestion: text, kind (group, parameter, function, unit, constant) and detail")) }),
  supported: ["parameters, namespaces, functions, constants, units"],
  rejected: [],
  read: (p, doc) => {
    const word = completionWord(p.prefix ?? "");
    const lower = word.toLowerCase();
    const starts = (n: string) => !word || n.toLowerCase().startsWith(lower);
    const out: { text: string; kind: string; detail: string }[] = [];
    if (p.include_groups === true) {
      const tree = groupTree(doc.state.parameters.groups);
      if (!("error" in tree)) for (const g of tree) if (g.group.namespace && completionRank(`${g.path}.`, word) !== null) out.push({ text: `${g.path}.`, kind: "group", detail: "" });
    }
    const ranked = rows(doc).rows.map((r) => ({ r, rank: completionRank(r.name, word) })).filter((x) => x.rank !== null) as { r: ParameterRow; rank: number }[];
    ranked.sort((a, b) => a.rank - b.rank || Number(b.r.favorite) - Number(a.r.favorite) || Number(a.r.source !== "user") - Number(b.r.source !== "user"));
    for (const { r } of ranked.slice(0, 200)) {
      const v = r.text !== undefined ? (r.error === null ? `'${r.text}'` : "error") : (r.display_value ?? r.value) !== null ? `${(r.display_value ?? r.value)!.toFixed(4)} ${r.unit}`.trim() : "error";
      let detail = `${r.expression} = ${v}`;
      if (r.feature !== undefined && r.input !== undefined) detail += ` (${r.feature} ${r.input})`;
      if (r.comment) detail += ` — ${r.comment}`;
      out.push({ text: r.name, kind: "parameter", detail });
    }
    for (const [f, sig] of FUNCTIONS) if (starts(f)) out.push({ text: `${f}(`, kind: "function", detail: sig });
    if (starts("pi")) out.push({ text: "pi", kind: "constant", detail: "3.14159…" });
    for (const [u, k] of UNITS) if (word && starts(u)) out.push({ text: u, kind: "unit", detail: KIND_WORD[k] });
    return ok({ suggestions: out });
  },
});

export const exprEvaluate = defineCommand({
  id: "expr.evaluate",
  effects: "read-only",
  summary: "Evaluate an expression against the design's parameters: its value (mm, degrees, g, mm³, mm²), its kind, its value in a unit, and the parameters it reads. Changes nothing.",
  params: object({
    expression: string("the expression (`W / 2 + 3 mm`), a number, or `name = expression`"),
    unit: optional(nullable(string("a unit to show the value in (`in`, `deg`), or `text` for a text parameter's words"))),
    kind: optional(nullable(oneOf(["length", "angle", "mass", "volume", "area", "unitless", "number"], "the kind it must be"))),
  }),
  result: anyObject("{ok: true, value, kind, display_value, references, defines?} or {ok: false, error, references, defines?}; with unit `text`, {ok: true, kind: text, text, references}"),
  supported: ["units, functions, parameters, `name = expression`, text (unit text)"],
  rejected: [],
  read: (p, doc) => {
    const e = p.expression;
    const unit = p.unit ?? undefined;
    const ev = parameterValues(doc.state);
    if (unit !== undefined && isTextUnit(unit)) {
      if (!isBuilt(e)) return ok({ ok: true, kind: "text", text: unquote(e), references: [] });
      const refs = wordsReferences(e);
      const r = evaluateWords(e.trim(), (n) => ev.texts.get(n) ?? (ev.errors.has(n) ? { error: ev.errors.get(n)! } : undefined), (n) => ev.values.get(n) ?? (ev.errors.has(n) ? { error: ev.errors.get(n)! } : undefined));
      return ok(r.ok ? { ok: true, kind: "text", text: r.text, references: refs } : { ok: false, error: r.error, references: refs });
    }
    if (unit !== undefined) {
      const why = unitProblem(unit);
      if (why) return fail(badParams("expr.evaluate", "/unit", `a unit (${why})`, unit));
    }
    const kind: Kind | undefined = p.kind === "number" ? "unitless" : p.kind ?? (unit !== undefined ? kindFromUnit(unit) : undefined);
    const refs = references(e);
    const def = definition(e);
    const defines = def ? { defines: def.name } : {};
    const lookup = (n: string) => ev.values.get(n) ?? { error: ev.errors.get(n) ?? `unknown parameter \`${n}\`` };
    const misread = typedProblem(e);
    if (misread !== null) return ok({ ok: false, error: misread, references: refs, ...defines });
    const r = evaluate(e, lookup, unit !== undefined ? { unit } : {});
    if (!r.ok) return ok({ ok: false, error: r.error, references: refs, ...defines });
    let value: number, k: Kind;
    if (kind !== undefined) {
      const as = toKind(r.value, kind, unit);
      if (!as.ok) return ok({ ok: false, error: as.error, references: refs, ...defines });
      value = as.value;
      k = kind;
    } else {
      const own = kindOf(r.value);
      if (own === null) return ok({ ok: false, error: "the result has a mixed unit", references: refs, ...defines });
      value = r.value.value;
      k = own;
    }
    const shown = valueInUnit(valueOfKind(k, value), unit ?? defaultUnit(k));
    return ok({ ok: true, value: roundReported(value), kind: KIND_WORD[k], display_value: roundReported(shown), references: refs, ...defines });
  },
});
