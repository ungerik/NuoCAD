// The catalogue overlay's paramsSchema (porting guide §4 rule 4: the contract an agent reads) against what the commands
// accept: every ported sketch command has one, each names exactly the keys its command takes, and every call that
// lands in the recorded sessions and in the oracle cases validates against it.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { DesignOps, type Meta } from "../src/ops/cadops.js";
import { REGISTRY } from "../src/ops/commands/index.js";
import { validate } from "../src/ops/schema.js";
import { readProject } from "../src/project/container.js";
import { agentCall } from "./agent-call.js";
import { runScript, toScript } from "./oracle/translate.js";
import { kernel, solver } from "./support.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (f: string): unknown => JSON.parse(fs.readFileSync(path.join(ROOT, f), "utf8"));
type Schema = { properties?: Record<string, unknown>; required?: string[] };
const OVERLAY = readJson("docs/cad-catalogue.overlay.json") as { entries: Record<string, { paramsSchema: Schema | null; authored: boolean; registry?: true }> };
const LEDGER = readJson("docs/solidcraft-port-ledger.json") as { units: { id: string; kind: string; status: string }[] };

const ajv = new Ajv2020({ strict: false, allErrors: true });
const validators = new Map(Object.entries(OVERLAY.entries).flatMap(([id, e]) => (e.paramsSchema ? [[id, ajv.compile(e.paramsSchema)] as const] : [])));

/** Why `params` does not fit `id`'s schema, or null when it does (or the command has none). */
function misfit(id: string, params: unknown): string | null {
  const v = validators.get(id);
  if (!v || v(params)) return null;
  return `${id} ${JSON.stringify(params)}: ${ajv.errorsText(v.errors)}`;
}

/** The keys a command takes, as an agent learns them from a refusal: `{zz: 1}` is refused naming them. */
function acceptedKeys(ops: DesignOps, id: string): string[] {
  const meta: Meta = { intent: "which keys", expected_revision: ops.getState().revision, operationId: `keys-${id}` };
  const r = agentCall(ops, id, { zz: 1 }, meta);
  if (r.ok) throw new Error(`${id} took an unknown key`);
  const m = / takes (.+?), got /.exec(r.error.what);
  if (!m) throw new Error(`${id}: ${r.error.what}`);
  return m[1] === "no params" ? [] : m[1]!.split(", ");
}

describe("the overlay's paramsSchema", () => {
  // Value: protects=a sketch command the ledger shows ported or reconciled carries its contract in the overlay
  // (TODOS "Continue the UI port" (1)); fails_when=a package ports a sketch command without authoring its schema;
  // why_new=176 of 183 entries were drafts; seam=none; no_claim=commands outside the sketch namespace.
  it("exists for every ported sketch command", () => {
    // One that another command does (its target names that one) is described there: in the overlay or, one of NuoCAD's own, which
    // the overlay leaves out, in the registry.
    const upstream = new Set(LEDGER.units.map((u) => u.id));
    const doneBy = (u: { id: string; target?: string | null }): string => /#([a-z_]+(?:\.[a-z_0-9]+)+)$/.exec(u.target ?? "")?.[1] ?? u.id;
    const ported = LEDGER.units.filter((u) => u.kind === "command" && u.id.startsWith("sketch.") && (u.status === "ported" || u.status === "reconciled")).map(doneBy).filter((id) => upstream.has(id) || !REGISTRY.has(id));
    expect(ported.length).toBeGreaterThan(40);
    expect(ported.filter((id) => !OVERLAY.entries[id]?.paramsSchema)).toEqual([]);
    // gen-catalogue.ts keeps authored entries, and writes a registry command's from its definition (src/ops/commands/).
    expect(ported.filter((id) => !OVERLAY.entries[id]?.authored && !OVERLAY.entries[id]?.registry)).toEqual([]);
  });

  // Value: protects=the schema and the implementation name the same keys, so an agent that follows the schema is never
  // refused for a key and never misses one; fails_when=a command gains or drops a key and its schema does not follow;
  // why_new=nothing tied the two; seam=none; no_claim=the keys' types (the calls below).
  it("names exactly the keys each implemented command takes", () => {
    const ops = new DesignOps(kernel, solver);
    const implemented = new Set(ops.listCommands().map((c) => c.id));
    const drift = [...validators.keys()].filter((id) => implemented.has(id)).flatMap((id) => {
      const schema = Object.keys(OVERLAY.entries[id]!.paramsSchema!.properties ?? {}).sort();
      const takes = acceptedKeys(ops, id).sort();
      return JSON.stringify(schema) === JSON.stringify(takes) ? [] : [`${id}: schema ${schema.join(",")} / takes ${takes.join(",")}`];
    });
    expect(drift).toEqual([]);
  });

  // Value: protects=no schema refuses a call the command takes (a key marked required that is not, a type too narrow);
  // fails_when=a schema is stricter than its command for a call a session or an oracle case makes; why_new=schemas were
  // written from reading; seam=none; no_claim=calls no session or case makes (the hostile seeds add some).
  // The calls files name earlier results by placeholder (`"$5.created.curves"`), so the params are read from the op
  // entries of the log recorded from them, as they landed. That is the committed log: the re-record check
  // (tests/sessions-recorded.ts) records every calls file again and holds the result to it line by line.
  const sessions = path.join(ROOT, "tests/sessions");
  const callsFiles = fs.readdirSync(sessions).filter((f) => f.endsWith(".calls.json"));
  it("finds the recorded sessions", () => expect(callsFiles.length).toBeGreaterThan(30));
  it.each(callsFiles)("takes every call the recorded session %s makes", (f) => {
    const r = readProject(new Uint8Array(fs.readFileSync(path.join(sessions, f.replace(/\.calls\.json$/, ".nuocad")))));
    if (!r.ok) throw new Error(`${f}: its recording does not read: ${r.error.what}`);
    let ops = 0;
    const misfits = r.project.log.split("\n").filter(Boolean).flatMap((line) => {
      const e = (JSON.parse(line) as { entry?: { kind: string; command?: string; params?: unknown } }).entry;
      if (e?.kind !== "op" || !e.command) return [];
      ops++;
      // canvas.to_sketch's step records the sketch it made beside the keys a call sends (cadops.ts loadedParamsError).
      const { sketch: _made, ...sent } = (e.params ?? {}) as Record<string, unknown>;
      // What a command records otherwise than it is called (step ids where a call may give names) has a schema of its own.
      const logged = REGISTRY.get(e.command)?.logged;
      if (logged) {
        const at = validate(e.command, logged, e.params ?? {});
        return at ? [at.what] : [];
      }
      const bad = misfit(e.command, e.command === "canvas.to_sketch" ? sent : (e.params ?? {}));
      return bad ? [bad] : [];
    });
    expect(misfits).toEqual([]);
    expect(ops, "the recording holds the session's calls").toBeGreaterThan(0);
  });

  // A value the command takes in a shape it does not record (a list of formats in any case, recorded in lower case; an
  // empty list, recorded as null) is allowed by its schema.
  it("takes every call as the recorded sessions send it", () => {
    let calls = 0;
    const misfits = callsFiles.flatMap((f) => {
      const file = readJson(`tests/sessions/${f}`) as { calls: { call?: { op: string; id?: string; command?: string; params?: unknown }; refused?: string }[] };
      return file.calls.flatMap(({ call, refused }) => {
        if (!call?.params || refused || call.op === "amend" || /"\$\d/.test(JSON.stringify(call.params))) return [];
        calls++;
        const bad = misfit(call.id ?? call.command ?? call.op, call.params);
        return bad ? [`${f}: ${bad}`] : [];
      });
    });
    expect(misfits).toEqual([]);
    expect(calls).toBeGreaterThan(1000);
  });

  it("takes every call the oracle cases make", () => {
    const sent: { id: string; params: unknown }[] = [];
    for (const name of ["19-l-bracket-constrained", "20-slot-constrained", "25-sketch-triangle", "26-sketch-belt", "27-sketch-trapezoid", "64-sketch-tangent-arc-chain", "65-sketch-gear-tooth", "66-sketch-linkage", "03-box-through-hole", "13-combine-join", "18-hole-features", "57-hole-pattern-sketch-points"]) {
      const ops = new DesignOps(kernel, solver);
      const execute = ops.execute.bind(ops);
      ops.execute = (id, params, meta) => {
        const r = execute(id, params, meta);
        if (r.ok) sent.push({ id, params });
        return r;
      };
      runScript(ops, toScript(readJson(`tests/oracle/${name}/recipe.json`)));
    }
    expect(sent.length).toBeGreaterThan(100);
    expect(sent.map((c) => misfit(c.id, c.params)).filter(Boolean)).toEqual([]);
  });
});
