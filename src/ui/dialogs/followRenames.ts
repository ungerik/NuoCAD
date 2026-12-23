// An open dialog names bodies as they were called when they were picked, and the design may change under it: an agent
// renames a body, gives its name to another, deletes it, undoes that. So the app keeps, beside the dialog, which body each
// of its names means (the step that made it) and brings the names up to date with each new snapshot: a name never comes to
// mean another body.

import { GONE } from "../../ops/ids";
import type { Snapshot } from "../../runtime/protocol";
import { renamedKey } from "../appearanceDialog";
import type { Dialog } from "../store";
import { renamedPicks } from "./bodyMotion";

type Shown = Pick<Snapshot, "bodies" | "steps" | "usedUp">;

/** The step that made the body each name in the open dialog means, where it is known. */
export type NamedBodies = ReadonlyMap<string, string>;

/** The fields of a dialog that list body names; Combine's `target` is one name, and a pick remembers its body as `body`. */
const LISTS: readonly string[] = ["targets", "tools", "bodies"];

/** The bodies a dialog may name: a later step's tool, which an edit still finds, and those of the design. */
const all = (s: Shown): readonly { readonly name: string; readonly maker?: string }[] => [...(s.usedUp ?? []), ...s.bodies];

/** `d` with each body name in it replaced by `called`'s; `d` itself when none changes. */
function withNames(d: Dialog, called: (name: string) => string): Dialog {
  const names = (v: unknown): unknown => (typeof v === "string" ? called(v) : each(v, names));
  const holds = (k: string | undefined, x: unknown, top: boolean): boolean =>
    typeof x === "string" ? k === "body" || (top && k === "target") : top && k !== undefined && LISTS.includes(k) && Array.isArray(x) && x.every((n) => typeof n === "string");
  const walk = (v: unknown, top = false): unknown => relabelled(v, each(v, (x, k) => (holds(k, x, top) ? names(x) : walk(x))));
  return walk(d, true) as Dialog;
}

/** `now`, a pick (`was`) under its body's name of today, with that name in the label it is shown by too ("A · face 3"). */
function relabelled(was: unknown, now: unknown): unknown {
  if (now === was) return now;
  const a = was as { readonly body?: unknown; readonly label?: unknown }, b = now as { readonly body?: unknown };
  if (typeof a.body !== "string" || typeof a.label !== "string" || typeof b.body !== "string") return now;
  return a.label === a.body || a.label.startsWith(`${a.body} · `) ? { ...b, label: b.body + a.label.slice(a.body.length) } : now;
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
  // The edited step names the bodies it recorded, also where a body it made itself has the name of one it used up.
  const editing = (d as { editing?: string }).editing, step = (s: Shown) => Object.entries(s.steps.find((x) => x.stepId === editing)?.bodyMakers ?? {});
  const before = new Map([...all(was).map((b) => [b.name, b.maker] as const), ...step(was)]), after = new Set(all(now).map((b) => b.name));
  const names = new Map([...step(now).map(([name, maker]) => [maker, name] as const), ...all(now).map((b) => [b.maker, b.name] as const)]);
  const called = (name: string): string => {
    const maker = held.get(name) ?? before.get(name);
    let to = maker === undefined ? undefined : names.get(maker);
    if (to === undefined) for (to = name; after.has(to) && (maker !== undefined || !before.has(to)); ) to += GONE;
    if (maker !== undefined) next.set(to, maker);
    return to;
  };
  return { dialog: withKeys(withNames(d, called), called), held: next };
}

/** `d` with the body names in the keys it keeps of its picks under `called` too: the picks Mirror's Operation was set for,
 *  so that a choice made by hand stays, and what Appearance opened on, so that OK still changes nothing. */
function withKeys(d: Dialog, called: (name: string) => string): Dialog {
  if (d.kind === "mirrorBodies" && d.decidedFor !== undefined) {
    const decidedFor = renamedPicks(d.decidedFor, called);
    return decidedFor === d.decidedFor ? d : { ...d, decidedFor };
  }
  if (d.kind === "appearance" && d.opened !== undefined) {
    const opened = renamedKey(d.opened, called);
    return opened === d.opened ? d : { ...d, opened };
  }
  return d;
}
