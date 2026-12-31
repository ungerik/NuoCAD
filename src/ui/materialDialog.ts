// The Physical Material dialog's logic (ui-egui dialogs_library.rs and material_editor.rs at 0b976da3bc24): what the bodies
// picked, or a component's own bodies, are made of. The material shown follows the bodies picked until one is chosen;
// bodies of different materials show none, and OK waits for a choice. New, Duplicate and Edit open a draft whose Save
// lands material.create or material.edit at once: Cancel afterwards keeps the material and assigns nothing. OK runs
// material.assign once. Own mass (one body) lands body.mass at once too: what a bought part weighs, whatever its material
// says (upstream has the command and no control for it). Kept apart from the React dialog so the calls are tested without a DOM.
//
// Upstream's draft also edits the engineering card's values; NuoCAD shows them and leaves changing them to
// material.create and material.edit (TODOS.md).

import { DEFAULT_MATERIAL, isBodyMass } from "../ops/materials";
import type { MaterialCard } from "../ops/materialCard";
import type { OpCall } from "../runtime/protocol";
import type { Sel } from "./store";
import { listed, type MaterialRow, type WeighedBody, type Weights } from "./weights";

/** A material being made or changed. */
export interface MaterialDraft {
  /** The design material Save changes; null: Save makes a new one. */
  readonly of: string | null;
  readonly name: string;
  /** g/cm³, as typed. */
  readonly density: string;
  /** The look its bodies show when nothing else gives them one; `shown` false: none. */
  readonly shown: boolean;
  readonly color: string;
  readonly opacity: number;
  /** The engineering card a duplicate keeps. */
  readonly card?: MaterialCard;
}

export interface MaterialState {
  readonly kind: "material";
  readonly bodies: readonly string[];
  /** Instead of bodies: a component (its id), whose own bodies all get the material. */
  readonly component: string | null;
  /** The material chosen, by name; null: what the bodies picked are made of. */
  readonly material: string | null;
  readonly draft: MaterialDraft | null;
  /** Delete was asked for a material bodies use: what they get instead. */
  readonly replace: string | null;
}

/** A fresh dialog on a component, or on the bodies selected (a face's or an edge's body too). */
export function newMaterialDialog(selection: readonly Sel[], component: string | null = null): MaterialState {
  const bodies = component !== null ? [] : [...new Set(selection.flatMap((x) => (x.kind === "body" || x.kind === "face" || x.kind === "edge" ? [x.body] : [])))];
  return { kind: "material", bodies, component, material: null, draft: null, replace: null };
}

/** The bodies the dialog is about: those picked that the design has, or the component's own. */
export function targetBodies(d: MaterialState, w: Weights, componentOf: (body: string) => string): WeighedBody[] {
  return d.component !== null ? [...w.bodies.values()].filter((b) => componentOf(b.name) === d.component) : d.bodies.flatMap((n) => (w.bodies.has(n) ? [w.bodies.get(n)!] : []));
}

/** The material the dialog shows: the one chosen while the design has it, else the one all bodies have; null when they
 *  differ or there are none. */
export function shownMaterial(d: MaterialState, w: Weights, on: readonly WeighedBody[]): MaterialRow | null {
  const named = (n: string) => w.materials.find((m) => m.name === n) ?? null;
  const chosen = d.material === null ? null : named(d.material);
  if (chosen) return chosen;
  return on.length && on.every((b) => b.material === on[0]!.material) ? named(on[0]!.material) : null;
}

/** Whether the material chosen was saved a moment ago and the list read before that does not have it yet: OK waits, as the
 *  bodies' present material is shown until then. `revision`: the design's now. */
export function listBehind(d: MaterialState, w: Weights, revision: number): boolean {
  return d.material !== null && w.revision !== revision && !w.materials.some((m) => m.name === d.material);
}

/** OK's call, or what is missing. */
export function materialCall(d: MaterialState, material: MaterialRow | null, on: readonly WeighedBody[]): OpCall | string {
  if (d.draft) return "save or discard the material first";
  if (!on.length) return d.component !== null ? "this component has no bodies of its own" : "select bodies";
  if (!material) return "select a material: the bodies have different ones";
  return { op: "execute", id: "material.assign", params: { material: material.name, ...(d.component !== null ? { component: d.component } : { bodies: on.map((b) => b.name) }) } };
}

/** The mass typed in kg (the unit may be written too, or g), or null when it is not one a body can be given. */
export function parseMass(text: string): number | null {
  const t = /^((?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*(kg|g)?$/i.exec(text.trim());
  if (!t) return null;
  const kg = t[2]?.toLowerCase() === "g" ? Number(t[1]) / 1000 : Number(t[1]);
  return isBodyMass(kg) ? kg : null;
}

/** Set's call for the Own mass typed for `body`: nothing typed takes the given mass away. Null when that changes nothing;
 *  a string says what is wrong. */
export function ownMassCall(body: WeighedBody, text: string): OpCall | null | string {
  const mass = text.trim() ? parseMass(text) : null;
  if (mass === null && text.trim()) return "Own mass must be a number above 0, in kg";
  if (mass === null ? !body.given : body.given && body.mass === mass * 1000) return null;
  return { op: "execute", id: "body.mass", params: { body: body.name, mass } };
}

/** Whether every body has `material` already: OK then closes the dialog without a step. */
export function assignsNothing(material: MaterialRow | null, on: readonly WeighedBody[]): boolean {
  return material !== null && on.length > 0 && on.every((b) => b.material === material.name);
}

/** The intent an OK records (at most MAX_INTENT_CHARS). */
export function materialIntent(material: string, where: string, count: number): string {
  return `material ${material} on ${[...where].length <= 200 ? where : `${count} bodies`}`;
}

/** The materials in the dialog's list: the design's own first, then the built-in ones. */
export function catalogue(w: Weights): readonly (readonly [string, readonly MaterialRow[]])[] {
  const own = w.materials.filter((m) => m.user), built = w.materials.filter((m) => !m.user);
  return [...(own.length ? [["This design", own] as const] : []), ["Built-in", built] as const];
}

/** The gray a draft without a look starts its colour on. */
const PLAIN = "#a0a4a8";

export function newDraft(): MaterialDraft {
  return { of: null, name: "", density: "", shown: false, color: PLAIN, opacity: 1 };
}

const draftOn = (m: MaterialRow) => ({ density: String(m.density_g_cm3), shown: Boolean(m.appearance), color: m.appearance?.color ?? PLAIN, opacity: m.appearance?.opacity ?? 1 });

export function editDraft(m: MaterialRow): MaterialDraft {
  return { of: m.name, name: m.name, ...draftOn(m) };
}

/** A new material like `m`, with a name the design does not have yet, and its engineering card. */
export function duplicateDraft(m: MaterialRow, all: readonly MaterialRow[]): MaterialDraft {
  const taken = new Set(all.map((x) => x.name.toLowerCase()));
  let name = `${m.name} copy`;
  for (let k = 2; taken.has(name.toLowerCase()); k++) name = `${m.name} copy ${k}`;
  return { of: null, name, ...draftOn(m), ...(m.physical_card ? { card: m.physical_card } : {}) };
}

/** The density typed (g/cm³, the unit may be written too), or null when it is not a number above 0. */
export function parseDensity(text: string): number | null {
  const t = text.trim().replace(/\s*g\/cm(³|\^?3)$/i, "");
  if (!/^(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(t)) return null;
  const v = Number(t);
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** Save's call; null when an edit changes nothing; a string says what is wrong. An edit sends only what changed. */
export function draftCall(d: MaterialDraft, was: MaterialRow | null): OpCall | null | string {
  const name = d.name.trim(), density = parseDensity(d.density);
  if (!name) return "give the material a name";
  if (density === null) return "Density must be a number above 0, in g/cm³";
  const color = d.color.toLowerCase();
  if (d.of === null) {
    const look = d.shown ? { color, ...(d.opacity !== 1 ? { opacity: d.opacity } : {}) } : {};
    return { op: "execute", id: "material.create", params: { name, density_g_cm3: density, ...look, ...(d.card ? { physical_card: d.card } : {}) } };
  }
  const old = was?.appearance ?? null;
  const look = !d.shown ? (old ? { color: null } : {}) : old?.color === color && old.opacity === d.opacity ? {} : { color, opacity: d.opacity };
  const set = { ...(name !== d.of ? { name } : {}), ...(density !== was?.density_g_cm3 ? { density_g_cm3: density } : {}), ...look };
  return Object.keys(set).length ? { op: "execute", id: "material.edit", params: { material: d.of, ...set } } : null;
}

/** The bodies made of `name`. */
export function bodiesOf(w: Weights, name: string): string[] {
  return [...w.bodies.values()].filter((b) => b.material === name).map((b) => b.name);
}

/** Which bodies hold `material`, in words; `names` is empty when only bodies earlier in the history do. */
export function usedText(names: readonly string[], material: string): string {
  if (!names.length) return `A body earlier in the history is made of ${material}.`;
  return `${listed(names)} ${names.length === 1 ? "is" : "are"} made of ${material}.`;
}

export function deleteCall(name: string, replace: string | null): OpCall {
  return { op: "execute", id: "material.delete", params: { material: name, ...(replace !== null ? { replace } : {}) } };
}

/** An engineering card in a line: which values it holds and where they come from; null without one. */
export function cardText(card: MaterialCard | undefined): string | null {
  if (!card) return null;
  const kinds = [...new Set(card.properties.map((p) => p.data.kind.replace(/_/g, " ")))];
  return `Engineering card ${card.designation}: ${kinds.join(", ") || "no values"}. Source: ${card.sources.map((s) => s.title).join("; ") || "none"}.`;
}

export { DEFAULT_MATERIAL };
