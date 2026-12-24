// The Appearance dialog's logic (ui-egui dialogs_appearance.rs at b01cd9515700, reduced to the plain looks): a library
// swatch or a colour with its opacity, and the objects it goes on, bodies or faces (Apply to). It opens on the selection:
// faces when only faces are selected, else bodies. A click in the view adds an object to the targets, or takes it out
// again. OK runs appearance.assign once; Remove Override runs it with `appearance: null`. Kept apart from the React
// dialog so the call is tested without a DOM.

import { category, LIBRARY, libraryLook, type Look } from "../ops/appearance";
import type { DisplayTessellation, Vec3 } from "../kernel/types";
import type { BodyView, OpCall } from "../runtime/protocol";
import type { Sel } from "./store";

/** A face picked into the dialog: by its step and role when it has one (a rename or an edit upstream keeps it), else by
 *  a point on it and its body, as upstream's dialog sends it. */
export interface AppearanceFacePick {
  readonly body: string;
  readonly index: number;
  readonly label: string;
  readonly spot: { readonly step: string; readonly role: string } | { readonly body: string; readonly point: Vec3 };
}

export interface AppearanceState {
  readonly kind: "appearance";
  /** Apply to: faces instead of bodies (upstream Ap::faces). */
  readonly faces: boolean;
  readonly bodies: readonly string[];
  readonly picks: readonly AppearanceFacePick[];
  /** The library look the colour came from; null once the colour or the opacity is changed by hand (Custom). */
  readonly look: string | null;
  /** `#rrggbb`. */
  readonly color: string;
  /** 0 to 1, as typed. */
  readonly opacity: string;
  /** The look the dialog opened on, when it is a named one outside the library (a copied or an imported look): OK keeps
   *  its name while the colour and opacity are its own. */
  readonly named?: Look | null;
  /** What the dialog opened on (dialogKey): OK with nothing changed lands no step. */
  readonly opened?: string;
}

/** The look the dialog starts with when nothing selected has one: the library's first, satin aluminium (upstream starts
 *  on a near colour, `[196, 199, 204]`). */
const START: Look = LIBRARY[0]!;

/** A point inside face `index` of `mesh`: the middle of its first triangle (a face's centre may lie off it, as a ring's). */
export function pointOnFace(mesh: DisplayTessellation, index: number): Vec3 | null {
  const f = mesh.faces[index];
  if (!f || f.count < 3) return null;
  const p = mesh.positions;
  const at = (k: number) => mesh.indices[f.start + k]! * 3;
  const [a, b, c] = [at(0), at(1), at(2)];
  const mid = (i: number) => (p[a + i]! + p[b + i]! + p[c + i]!) / 3;
  return [mid(0), mid(1), mid(2)];
}

/** Face `index` of `body` as the dialog picks it; null when the body or its mesh is not there. */
export function facePick(body: BodyView, index: number, mesh: DisplayTessellation | undefined, point?: Vec3): AppearanceFacePick | null {
  const view = body.faces[index];
  if (!view) return null;
  const role = view.ref?.role;
  if (view.ref && role !== undefined) return { body: body.name, index, label: view.label, spot: { step: view.ref.step, role } };
  const at = point ?? (mesh ? pointOnFace(mesh, index) : null);
  return at ? { body: body.name, index, label: view.label, spot: { body: body.name, point: at } } : null;
}

/** The look shown on face `index` of `body` now: its own, else its body's, else null. */
function lookOn(body: BodyView | undefined, index: number | null): Look | null {
  const l = body?.looks;
  if (!l) return null;
  const own = index === null ? undefined : l.faces.find(([k]) => k === index)?.[1];
  return own ?? l.body;
}

/** A fresh dialog on the selection: faces when only faces are selected, else the bodies (a face's or an edge's body
 *  too); its colour is the first selected object's look, else upstream's satin aluminium. */
export function newAppearanceDialog(selection: readonly Sel[], bodies: readonly BodyView[], meshOf: (id: string) => DisplayTessellation | undefined): AppearanceState {
  const faces = selection.some((x) => x.kind === "face") && !selection.some((x) => x.kind === "body");
  const byName = new Map(bodies.map((b) => [b.name, b]));
  const picks = faces
    ? selection.flatMap((x) => {
        if (x.kind !== "face") return [];
        const b = byName.get(x.body);
        const p = b ? facePick(b, x.index, meshOf(b.meshId)) : null;
        return p ? [p] : [];
      })
    : [];
  const named = faces ? [] : [...new Set(selection.flatMap((x) => (x.kind === "body" || x.kind === "face" || x.kind === "edge" ? [x.body] : [])))].filter((b) => byName.has(b));
  const first = selection.find((x) => x.kind === "body" || x.kind === "face");
  const shown = first && (first.kind === "body" || first.kind === "face") ? lookOn(byName.get(first.body), first.kind === "face" ? first.index : null) : null;
  const look = shown ?? START;
  // A library name shows only while the colour and opacity are that look's: a look renamed or retinted is Custom.
  const lib = libraryLook(look.name);
  const same = lib !== null && lib.color === look.color && lib.opacity === look.opacity;
  const own = !same && shown && shown.name !== "Custom" ? shown : null;
  const d: AppearanceState = { kind: "appearance", faces, bodies: named, picks, look: same ? look.name : null, color: look.color, opacity: String(look.opacity), named: own };
  // Opened on nothing, OK always assigns: what is picked next is new.
  return shown ? { ...d, opened: dialogKey(d) } : d;
}

/** The look and the objects the dialog shows, as one key. */
function dialogKey(d: AppearanceState): string {
  return JSON.stringify([d.faces, d.bodies, d.picks.map((p) => [p.body, p.index]), d.look, d.color.toLowerCase(), d.opacity.trim()]);
}

/** `key` (dialogKey) with its bodies under the names `called` gives them. */
export function renamedKey(key: string, called: (name: string) => string): string {
  const [faces, bodies, picks, ...look] = JSON.parse(key) as [boolean, string[], [string, number][], ...unknown[]];
  return JSON.stringify([faces, bodies.map(called), picks.map(([body, index]) => [called(body), index]), ...look]);
}

/** Whether the dialog shows what it opened on: OK then closes it without a step (a look shown, maybe from its component
 *  or the file the body came from, is not assigned to the body by accepting it). */
export function unchanged(d: AppearanceState): boolean {
  return d.opened !== undefined && dialogKey(d) === d.opened;
}

/** The dialog with library look `name` chosen; unchanged when there is no such look. */
export function chooseLook(d: AppearanceState, name: string): AppearanceState {
  const l = libraryLook(name);
  return l ? { ...d, look: l.name, color: l.color, opacity: String(l.opacity) } : d;
}

/** A body clicked: into the targets, or out again. */
export function toggleBody(d: AppearanceState, body: string): AppearanceState {
  return { ...d, bodies: d.bodies.includes(body) ? d.bodies.filter((b) => b !== body) : [...d.bodies, body] };
}

/** A face clicked: into the targets, or out again. */
export function toggleFace(d: AppearanceState, pick: AppearanceFacePick): AppearanceState {
  const same = (p: AppearanceFacePick) => p.body === pick.body && p.index === pick.index;
  return { ...d, picks: d.picks.some(same) ? d.picks.filter((p) => !same(p)) : [...d.picks, pick] };
}

/** The opacity typed, or null when it is not a number from 0 to 1. */
export function parseOpacity(text: string): number | null {
  const t = text.trim();
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(t)) return null;
  const v = Number(t);
  return v >= 0 && v <= 1 ? v : null;
}

/** The targets as appearance.assign takes them, or what is missing. */
function targets(d: AppearanceState): Record<string, unknown> | string {
  if (d.faces) return d.picks.length ? { faces: d.picks.map((p) => p.spot) } : "select faces";
  return d.bodies.length ? { bodies: [...d.bodies] } : "select bodies";
}

/** OK's call: the look on the targets, a library look by its name while its colour and opacity are the library's, else
 *  the colour and opacity (a Custom look); a string says what is missing or wrong. */
export function appearanceCall(d: AppearanceState): OpCall | string {
  const on = targets(d);
  if (typeof on === "string") return on;
  const opacity = parseOpacity(d.opacity);
  if (opacity === null) return "Opacity must be a number from 0 to 1";
  if (!/^#[0-9a-f]{6}$/i.test(d.color)) return "Color must be #rrggbb";
  const lib = d.look ? libraryLook(d.look) : null;
  const color = d.color.toLowerCase();
  // A named look of its own colour keeps its name (appearance with color: that colour, called that).
  const kept = d.named && d.named.color === color && d.named.opacity === opacity ? d.named.name : null;
  const look = lib && lib.color === color && lib.opacity === opacity ? { appearance: lib.name } : kept ? { appearance: kept, color, opacity } : { color, opacity };
  return { op: "execute", id: "appearance.assign", params: { ...on, ...look } };
}

/** Remove Override's call: the targets back to what is under them (their body's, component's or the default look). */
export function removeOverrideCall(d: AppearanceState): OpCall | string {
  const on = targets(d);
  return typeof on === "string" ? on : { op: "execute", id: "appearance.assign", params: { ...on, appearance: null } };
}

/** The library grouped by category, in library order. */
export function libraryByCategory(): readonly (readonly [string, readonly Look[]])[] {
  const out = new Map<string, Look[]>();
  for (const l of LIBRARY) {
    const c = category(l.name);
    (out.get(c) ?? out.set(c, []).get(c)!).push(l);
  }
  return [...out];
}

/** The objects an intent names: the bodies by name while that stays short, else how many (an intent is at most
 *  MAX_INTENT_CHARS, 1000). */
function targetsText(d: AppearanceState): string {
  if (d.faces) return `${d.picks.length} face${d.picks.length === 1 ? "" : "s"}`;
  const names = d.bodies.join(", ");
  return [...names].length <= 200 ? names : `${d.bodies.length} bodies`;
}

/** The intent an OK records. */
export function appearanceIntent(d: AppearanceState): string {
  const look = d.look ?? (d.named && d.named.color === d.color.toLowerCase() ? d.named.name : d.color);
  return `appearance ${[...look].slice(0, 128).join("")} on ${targetsText(d)}`;
}

/** The intent Remove Override records. */
export function removeOverrideIntent(d: AppearanceState): string {
  return `remove the appearance override on ${targetsText(d)}`;
}
