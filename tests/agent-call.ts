// One call of a catalogue command as an agent sends it: through ops.execute, and when execute answers that the
// command is a read, through ops.read(id, params) (the registry's reads) or the method that refusal names ("a read: call
// ops.<ns>.<method>"), with the params and no meta. A new read joins the hostile-params and schema tests without an edit.

import type { Meta, PilotCadOps } from "../src/ops/cadops.js";
import type { Result } from "../src/ops/errors.js";

const READ = /a read: call (ops\.[a-z]+\.[A-Za-z0-9]+)/;

export function agentCall(ops: PilotCadOps, id: string, params: unknown, meta: Meta): Result<unknown> {
  const r = ops.execute(id, params as Record<string, unknown>, meta);
  // A read of the command registry (src/ops/commands/): execute names read(id, params), which takes no meta.
  if (!r.ok && r.error.what.includes("a read: call read(id, params)")) return ops.read(id, params);
  const m = r.ok ? null : READ.exec(r.error.what);
  if (!m) return r;
  const [, ns, method] = m[1]!.split(".") as [string, string, string];
  const fn = (ops as unknown as Record<string, Record<string, unknown>>)[ns]?.[method];
  if (typeof fn !== "function") return r;
  return (fn as (p: unknown) => Result<unknown>).call((ops as unknown as Record<string, unknown>)[ns], params);
}
