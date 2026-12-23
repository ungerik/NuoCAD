// An open dialog names bodies as they were called when they were picked. An agent may rename one while the dialog is open,
// and give its old name to another, so each new snapshot carries the dialog's names along: by the step that made a body, and
// for the bodies the edited step recorded (one it took in is no longer in the design) by that step. A body deleted
// meanwhile is marked so: its name must not come to mean another body.

import { GONE } from "../../ops/ids";
import type { Snapshot } from "../../runtime/protocol";
import type { Dialog } from "../store";

type Shown = Pick<Snapshot, "bodies" | "steps">;

/** The parameters a step names bodies in, as text: the same before and after when only names moved. */
const named = (p: Readonly<Record<string, unknown>>): string => JSON.stringify(["targets", "tools", "bodies", "target", "body", "with"].map((k) => p[k] ?? null));

/** Each body's name in `was` with the one it has in `now`. */
function renames(was: Shown, now: Shown, editing: string | undefined): Map<string, string> {
  const names = new Map(now.bodies.map((b) => [b.maker, b.name])), out = new Map<string, string>();
  for (const b of was.bodies) {
    if (b.maker === undefined) continue;
    // One a later step took in keeps its name: a step before that one still finds it.
    const step = now.steps.find((s) => s.stepId === b.maker);
    out.set(b.name, names.get(b.maker) ?? (step && !step.retracted ? b.name : `${b.name}${GONE}`));
  }
  // What the edited step recorded comes before a live body of the same name: the dialog opened with it.
  const before = editing === undefined ? undefined : was.steps.find((s) => s.stepId === editing), after = before && now.steps.find((s) => s.stepId === editing);
  if (before?.bodyNames && after?.bodyNames && named(before.params) === named(after.params)) {
    const list = (n: NonNullable<typeof before.bodyNames>) => [n.target, ...(n.tools ?? []), ...(n.targets ?? []), ...(n.bodies ?? [])];
    const then = list(after.bodyNames);
    list(before.bodyNames).forEach((name, i) => name !== undefined && then[i] !== undefined && out.set(name, then[i]));
  }
  for (const [a, b] of out) if (a === b) out.delete(a);
  return out;
}

/** `d` with the bodies it names, also those its picks remember (`body`), under the names `now` has for them. */
export function followRenames(d: Dialog | null, was: Shown | null, now: Shown): Dialog | null {
  if (!d || !was) return d;
  const names = renames(was, now, (d as { editing?: string }).editing);
  if (!names.size) return d;
  const called = (v: unknown): unknown => (typeof v === "string" ? (names.get(v) ?? v) : Array.isArray(v) ? v.map(called) : v);
  const walk = (v: unknown, top: boolean): unknown => {
    if (Array.isArray(v)) return v.map((x) => walk(x, false));
    if (v === null || typeof v !== "object" || Object.getPrototypeOf(v) !== Object.prototype) return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "body" || (top && ["target", "targets", "tools", "bodies"].includes(k)) ? (typeof x === "object" && !Array.isArray(x) ? walk(x, false) : called(x)) : walk(x, false)]));
  };
  return walk(d, true) as Dialog;
}
