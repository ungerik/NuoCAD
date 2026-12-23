// An open dialog names bodies as they were called when they were picked, and the design may change under it: an agent
// renames a body, gives its name to another, deletes it, undoes that. So the app keeps, beside the dialog, which body each
// of its names means (the step that made it) and brings the names up to date with each new snapshot: a name never comes to
// mean another body.

import { GONE } from "../../ops/ids";
import type { Snapshot } from "../../runtime/protocol";
import type { Dialog } from "../store";

type Shown = Pick<Snapshot, "bodies" | "steps">;

/** The step that made the body each name in the open dialog means, where it is known. */
export type NamedBodies = ReadonlyMap<string, string>;

/** The fields of a dialog that list body names; Combine's `target` is one name, and a pick remembers its body as `body`. */
const LISTS: readonly string[] = ["targets", "tools", "bodies"];

/** The parameters a step names bodies in, as text: the same before and after when only names moved. */
const named = (p: Readonly<Record<string, unknown>>): string => JSON.stringify(["targets", "tools", "bodies", "target", "body", "with"].map((k) => p[k] ?? null));

/** The bodies the edited step recorded: each one's name in `was` with the one in `now`. The runtime knows them by the steps
 *  it recorded, also a body the step itself used up, which the design no longer has. */
function recorded(was: Shown, now: Shown, editing: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  const before = was.steps.find((s) => s.stepId === editing), after = now.steps.find((s) => s.stepId === editing);
  if (!before?.bodyNames || !after?.bodyNames || named(before.params) !== named(after.params)) return out;
  const list = (n: NonNullable<typeof before.bodyNames>) => [n.target, ...(n.tools ?? []), ...(n.targets ?? []), ...(n.bodies ?? [])];
  const then = list(after.bodyNames);
  list(before.bodyNames).forEach((name, i) => name !== undefined && then[i] !== undefined && out.set(name, then[i]));
  return out;
}

/** `d` with each body name in it replaced by `called`'s; `d` itself when none changes. */
function withNames(d: Dialog, called: (name: string) => string): Dialog {
  const names = (v: unknown): unknown => (typeof v === "string" ? called(v) : each(v, names));
  const holds = (k: string | undefined, x: unknown, top: boolean): boolean =>
    typeof x === "string" ? k === "body" || (top && k === "target") : top && k !== undefined && LISTS.includes(k) && Array.isArray(x) && x.every((n) => typeof n === "string");
  const walk = (v: unknown, top = false): unknown => each(v, (x, k) => (holds(k, x, top) ? names(x) : walk(x)));
  return walk(d, true) as Dialog;
}

/** A list or plain object with `f` of each value, or the same one when `f` changes none. */
function each(v: unknown, f: (x: unknown, key?: string) => unknown): unknown {
  if (Array.isArray(v)) {
    const out = v.map((x: unknown) => f(x));
    return out.some((x, i) => x !== v[i]) ? out : v;
  }
  if (v === null || typeof v !== "object" || Object.getPrototypeOf(v) !== Object.prototype) return v;
  const old = Object.entries(v), out = old.map(([k, x]) => [k, f(x, k)] as const);
  return out.some(([, x], i) => x !== old[i]![1]) ? Object.fromEntries(out) : v;
}

/**
 * The open dialog `d`, read against snapshot `was`, under the names `now` has for its bodies, and which body each of those
 * names means, for the next snapshot (`held`: this answer's of the one before).
 *
 * A body no longer in the design keeps its name while no other body has it: a step before the one that used it up still
 * finds it, and any other refuses it. When another body has the name, the dialog marks its own as missing (GONE), and the
 * mark goes when the body is back.
 */
export function followRenames(d: Dialog | null, held: NamedBodies, was: Shown | null, now: Shown): { dialog: Dialog | null; held: NamedBodies } {
  const next = new Map<string, string>();
  if (!d || !was) return { dialog: d, held: next };
  const step = recorded(was, now, (d as { editing?: string }).editing);
  const before = new Map(was.bodies.map((b) => [b.name, b.maker])), after = new Map(now.bodies.map((b) => [b.name, b.maker])), names = new Map(now.bodies.map((b) => [b.maker, b.name]));
  const called = (name: string): string => {
    const own = step.get(name);
    if (own !== undefined) return own;
    const maker = held.get(name) ?? before.get(name);
    let to = maker === undefined ? undefined : names.get(maker);
    if (to === undefined) for (to = name; after.has(to) && (maker !== undefined || !before.has(to)); ) to += GONE;
    if (maker !== undefined) next.set(to, maker);
    return to;
  };
  return { dialog: withNames(d, called), held: next };
}
