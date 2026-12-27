// The schemas describe_command shows for the commands implemented by hand, against the commands: a call recorded in a
// session or a demo lands again, its reply fitting the result schema, and is changed one param at a time, to another type
// and to just past each limit of its schema: whatever the schema then excludes the command must refuse. That calls which land fit their params schema is params-schema.test.ts's
// part, over every recorded call.

import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import type { Entry } from "../src/log/document.js";
import type { AssetStore } from "../src/ops/assets.js";
import type { PilotCadOps } from "../src/ops/cadops.js";
import { LogPlayer } from "../src/ops/player.js";
import { describeCommand, listCommandSummaries } from "../src/runtime/commands.js";
import { UNRECORDED } from "./command-docs-unrecorded.js";
import { load, recordings } from "./sessions-recorded.js";
import { kernel, meta, must, solver } from "./support.js";

type Params = Readonly<Record<string, unknown>>;
type OpEntry = Extract<Entry, { kind: "op" }>;
interface Recorded { readonly entry: OpEntry; readonly at: number; readonly entries: readonly Entry[]; readonly assets: AssetStore }

/** A value of each JSON type, and one no enum holds. Null is left out: many commands read it as the key left out, which
 *  not every schema says. */
const WRONG: readonly unknown[] = [{ zz: 1 }, ["zz"], "zz nope", true, -1.5];

type Schema = Readonly<Record<string, unknown>>;

/** Values just past each limit `schema` sets on a param that holds `value` (undefined: it is not sent): text too long,
 *  numbers out of range, lists too long or too short, in its first item and its keys too. */
function pastLimits(root: Schema, schema: Schema, value: unknown, depth = 0): unknown[] {
  const ref = schema["$ref"] as string | undefined;
  if (ref) return pastLimits(root, (root["$defs"] as Record<string, Schema>)[ref.split("/").pop()!]!, value, depth);
  if (depth > 4) return [];
  const at = (key: string): number | undefined => (typeof schema[key] === "number" ? (schema[key] as number) : undefined);
  const forms = [...((schema["anyOf"] ?? []) as Schema[]), ...((schema["oneOf"] ?? []) as Schema[])];
  const out = forms.flatMap((s) => pastLimits(root, s, value, depth + 1));
  // Beside a number the text is an expression: one that is too long and nothing else (`aaaa` is an unknown parameter).
  if (forms.some((s) => s["type"] === "number")) for (const s of forms) if (typeof s["maxLength"] === "number") out.push("1".padEnd(s["maxLength"] + 1));
  const longest = at("maxLength"), min = at("minimum"), above = at("exclusiveMinimum"), max = at("maximum"), below = at("exclusiveMaximum"), most = at("maxItems"), fewest = at("minItems");
  if (longest !== undefined) out.push("a".repeat(longest + 1));
  if (at("minLength")) out.push("");
  if (min !== undefined) out.push(min - 1);
  if (above !== undefined) out.push(above);
  if (max !== undefined) out.push(max + 1);
  if (below !== undefined) out.push(below);
  if (schema["type"] === "integer") out.push(1.5);
  if (Array.isArray(value) && value.length && schema["type"] === "array") {
    if (most !== undefined && most <= 2000) out.push(Array.from({ length: most + 1 }, (_, i) => value[i % value.length] as unknown));
    if (fewest) out.push(value.slice(0, fewest - 1));
    if (schema["items"]) out.push(...pastLimits(root, schema["items"] as Schema, value[0], depth + 1).map((x) => [x, ...value.slice(1)]));
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, s] of Object.entries((schema["properties"] ?? {}) as Record<string, Schema>)) out.push(...pastLimits(root, s, (value as Params)[key], depth + 1).map((x) => ({ ...value, [key]: x })));
  }
  return out;
}

/** `value` with each param the `schema` names inside it, or inside its first item, set to each wrong value, beside the
 *  others and alone. */
function wrongInside(root: Schema, schema: Schema, value: unknown, depth = 0): unknown[] {
  const ref = schema["$ref"] as string | undefined;
  if (ref) return wrongInside(root, (root["$defs"] as Record<string, Schema>)[ref.split("/").pop()!]!, value, depth);
  if (depth > 6) return [];
  const out = [...((schema["anyOf"] ?? []) as Schema[]), ...((schema["oneOf"] ?? []) as Schema[])].flatMap((s) => wrongInside(root, s, value, depth + 1));
  if (Array.isArray(value) && value.length && schema["items"]) out.push(...[...WRONG, ...wrongInside(root, schema["items"] as Schema, value[0], depth + 1)].map((x) => [x, ...value.slice(1)]));
  const beside = value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Params) : {};
  for (const [key, s] of Object.entries((schema["properties"] ?? {}) as Record<string, Schema>)) out.push(...[...WRONG, ...wrongInside(root, s, beside[key], depth + 1)].flatMap((x) => [{ ...beside, [key]: x }, { [key]: x }]));
  return out;
}

const recorded = new Map<string, Recorded[]>();
for (const file of recordings) {
  const { entries, assets } = load(file);
  entries.forEach((entry, at) => {
    if (entry.kind === "op" && !entry.owner) recorded.set(entry.command, [...(recorded.get(entry.command) ?? []), { entry, at, entries, assets }]);
  });
}

/** Where a recorded call was sent: canvas.to_sketch lands as one unit that starts with the sketch it makes. */
function sentAt({ entry, entries, at }: Recorded): number {
  return entry.command === "canvas.to_sketch" && entry.unit ? entries.findIndex((e) => e.unit === entry.unit) : at;
}

/** The params of a recorded call as it was sent: canvas.to_sketch's step also records the sketch it made. */
function sent(e: OpEntry): Params {
  const params = (e.params ?? {}) as Params;
  if (e.command !== "canvas.to_sketch") return params;
  const { sketch: _made, ...rest } = params;
  return rest;
}

const ajv = new Ajv2020({ strict: false });
const byHand = listCommandSummaries().map((c) => must(describeCommand(c.id))).filter((d) => !d.registered);

describe("what a description excludes, its command refuses", () => {
  // The schemas written beside the hand-written commands stay true: a wrong type, a missing required param, a value
  // past a limit, or a param that does not go with the others is refused by the command itself, inside a list or an
  // object too.
  it("is tried for every command implemented by hand", () => {
    expect(byHand.length).toBeGreaterThan(150);
    expect(byHand.map((d) => d.id).filter((id) => !recorded.has(id) && !UNRECORDED.includes(id))).toEqual([]);
    expect(UNRECORDED.filter((id) => recorded.has(id))).toEqual([]);
  });

  // A step another command writes: called itself, it is refused whatever it is given.
  const written = new Set(["solid.split_piece"]);
  for (const id of written) {
    it(`${id}, which no call makes`, () => {
      const { entry, at, entries, assets } = recorded.get(id)![0]!;
      const ops = new LogPlayer(kernel, solver, assets).at(entries, at);
      expect(ops.execute(id, sent(entry), meta(ops, "the recorded call"))).toMatchObject({ ok: false, error: { code: "Disabled" } });
    });
  }

  for (const d of byHand.filter((x) => recorded.has(x.id) && !written.has(x.id))) {
    it(d.id, () => {
      const fits = ajv.compile(d.params as object);
      const calls = recorded.get(d.id)!;
      // The recording with the shortest history before the call: the cheapest design to build.
      const call = calls.reduce((a, b) => (b.at < a.at ? b : a));
      const player = new LogPlayer(kernel, solver, call.assets);
      const fresh = (): PilotCadOps => {
        const ops = player.at(call.entries, sentAt(call));
        // A paste lands the look a read copied before, which no log holds: its step records it.
        if (d.id === "appearance.paste") ops.lookClipboard = call.entry.decided!["look"] as PilotCadOps["lookClipboard"];
        // It saves the section on show, which is view state no log holds.
        if (d.id === "inspect.section.save") must(ops.execute("inspect.section", { plane: "XY", at: 1 }, meta(ops, "a section to save")));
        if (call.entry.component) must(ops.execute("component.activate", { component: call.entry.component }, meta(ops, "where the call was made")));
        return ops;
      };
      let ops = fresh();
      const base = sent(call.entry);
      const problems: string[] = [];
      // The call as it was recorded lands, so a refusal below is of what was changed, not of the design.
      const reply = must(ops.execute(d.id, base as Record<string, unknown>, meta(ops, "the recorded call")));
      const result = d.result === null ? null : ajv.compile(d.result as object);
      if (result && !result(reply)) problems.push(`replied ${JSON.stringify(reply).slice(0, 600)}: ${ajv.errorsText(result.errors)}`);
      ops = fresh();
      const send = (params: Params): void => {
        if (fits(params)) return;
        const r = ops.execute(d.id, params as Record<string, unknown>, meta(ops, "what the description excludes"));
        if (!r.ok) return;
        problems.push(`took ${JSON.stringify(params)}: ${ajv.errorsText(fits.errors)}`);
        ops = fresh();
      };
      for (const [key, schema] of Object.entries((d.params["properties"] ?? {}) as Record<string, Schema>)) {
        for (const wrong of WRONG) send({ ...base, [key]: wrong });
        for (const inside of new Set(wrongInside(d.params as Schema, schema, base[key]).map((x) => JSON.stringify(x)))) send({ ...base, [key]: JSON.parse(inside) as unknown });
        for (const past of pastLimits(d.params as Schema, schema, base[key])) send({ ...base, [key]: past });
        if (key in base) {
          const { [key]: _left, ...rest } = base;
          send(rest);
        } else {
          // A value the param had in another recorded call: whether it goes with this call's others.
          const other = calls.find((c) => key in sent(c.entry));
          if (other) send({ ...base, [key]: sent(other.entry)[key] });
        }
      }
      expect(problems).toEqual([]);
    });
  }
});
