// Section Analysis. Adapted from solidcraft crates/engine/src/cmd/section.rs, crates/engine/src/lib.rs (SectionPlane,
// section_cuts, SectionState) and crates/doc/src/saved_sections.rs at 0b976da3bc2406ccde5b057f049805e1a13a8ab6 (MIT OR
// Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): a view-only cut through the model by up to six planes.
// Each plane hides what lies on its positive side, so the part kept is what every plane keeps: two square to each other
// keep a quarter.
//
// The section on show is view state: it changes no geometry, is no step of the log and is not saved with the design, as
// upstream's; each change of it is still an undo step (sectionHistory.ts). A saved section is design data: a name for
// planes, kept by the steps of the log (applySectionStep), so it is saved, undone and replayed with them.
//
// Pure functions of the state: cadops.ts runs them for a call, and the Section Analysis dialog runs the same ones for its
// live preview (src/ui/section/), so both cut alike.
//
// Where NuoCAD differs: a key set to null is refused by the schema (section-params.ts), where upstream reads it as absent.

import type { Vec3 } from "../kernel/types.js";
import { add, cross, dot, len3 as len, scale, sub, unit } from "../geom/vec3.js";
import { isRecord } from "../util/json.js";

/** The most planes a section cuts with, a slice counting as two. */
export const MAX_SECTION_PLANES = 6;
/** Thinnest slab a slice keeps: a slice of thickness 0 keeps this much, so its cut still draws (mm). */
export const SLICE_MIN_MM = 0.01;
/** Longest name a saved section may have (characters). */
export const MAX_SAVED_SECTION_NAME_CHARS = 128;
/** Most sections a design keeps. */
export const MAX_SAVED_SECTIONS = 100;

/** One plane of a section: what lies on the side its normal points to is hidden. */
export interface SectionPlane {
  /** Its number in the section, 1 to 6: it decides the hatch angle. */
  readonly id: number;
  /** A point on it, in the world (mm). */
  readonly origin: Vec3;
  /** Unit length. */
  readonly normal: Vec3;
  /** Hidden with its eye: it stays in the section and cuts nothing. */
  readonly hidden: boolean;
  /** A slice's thickness (mm): both sides hidden, keeping a slab this thick about the plane. */
  readonly slice?: number;
}

/** The section of a view. `planes` by id. `folder`: while the Analysis folder is hidden, the ids that come back with it. */
export interface SectionState {
  readonly planes: readonly SectionPlane[];
  readonly hatch: boolean;
  readonly folder: readonly number[] | null;
}

/** A named section the design keeps. */
export interface SavedSection {
  readonly name: string;
  readonly planes: readonly SectionPlane[];
  readonly hatch: boolean;
}

/** A saved section of a design. `step`: the step that kept it first, which tells it from the others under any name; a save
 *  under the name it has changes it and leaves the step. */
export interface KeptSection extends SavedSection {
  readonly step: string;
}

/** A half-space the section hides: where `normal · (p - origin) > 0`. */
export interface SectionCut {
  readonly id: number;
  readonly origin: Vec3;
  readonly normal: Vec3;
}

export const NO_SECTION: SectionState = { planes: [], hatch: true, folder: null };

/** A refusal: the param it is about (a JSON pointer) and upstream's words. */
export interface SectionRefusal {
  readonly pointer: string;
  readonly why: string;
}
const no = (pointer: string, why: string): { readonly refused: SectionRefusal } => ({ refused: { pointer, why } });

/** A plane a call names, resolved: a point on it, its unit normal and, for a named plane, the world axis along it. */
export interface GivenPlane {
  readonly origin: Vec3;
  readonly normal: Vec3;
  readonly axis?: 0 | 1 | 2;
}

/** inspect.section's params with every expression a number. */
export interface SectionParams {
  readonly plane?: unknown;
  readonly offset?: number;
  readonly at?: number;
  readonly flip?: boolean;
  readonly slice?: number;
  readonly hatch?: boolean;
  readonly clear?: boolean;
  readonly add?: boolean;
  readonly replace?: number;
  readonly remove?: number;
  readonly hide?: number | readonly number[];
  readonly show?: number | readonly number[];
  readonly folder?: boolean;
  readonly save?: string;
}

/** The plane a call made or moved, as its reply gives it. */
export interface MadePlane {
  readonly id: number;
  readonly origin: Vec3;
  readonly normal: Vec3;
  readonly hatch: boolean;
  readonly slice?: number;
  readonly axis?: "X" | "Y" | "Z";
  readonly at?: number;
}

/** `+ 0` turns a negative zero (a flipped axis) into a plain zero. */
const plain = (v: Vec3): Vec3 => [v[0] + 0, v[1] + 0, v[2] + 0];
const finite = (v: Vec3) => v.every(Number.isFinite);
const byId = (planes: readonly SectionPlane[]) => [...planes].sort((a, b) => a.id - b.id);
const width = (c: { readonly slice?: number }) => (c.slice === undefined ? 1 : 2);
const shown = (s: SectionState) => s.planes.filter((c) => !c.hidden);

/** Whether the section cuts anything now. */
export const sectionOn = (s: SectionState | undefined | null): s is SectionState => !!s && s.planes.some((c) => !c.hidden);

/** The half-spaces the section hides now: a plane hides its normal side, a slice is two planes facing each other that
 *  keep the slab between them. Both walls keep the plane's id, so they share its hatch. */
export function sectionCuts(s: Pick<SectionState, "planes">): SectionCut[] {
  return s.planes.filter((c) => !c.hidden).flatMap((c): SectionCut[] => {
    if (c.slice === undefined) return [{ id: c.id, origin: c.origin, normal: c.normal }];
    const half = Math.max(c.slice, SLICE_MIN_MM) / 2;
    return [
      { id: c.id, origin: add(c.origin, scale(c.normal, half)), normal: c.normal },
      { id: c.id, origin: sub(c.origin, scale(c.normal, half)), normal: plain(scale(c.normal, -1)) },
    ];
  });
}

/** Whether the section keeps `p` (within `eps` mm of its planes). */
export function sectionKeeps(cuts: readonly SectionCut[], p: Vec3, eps = 0): boolean {
  return cuts.every((c) => dot(c.normal, sub(p, c.origin)) <= eps);
}

/** Two planes that cut alike to a rounding (upstream plane_geom same_cut), whatever point of them is named. */
export function sameCut(a: Pick<SectionPlane, "origin" | "normal">, b: Pick<SectionPlane, "origin" | "normal">): boolean {
  return len(sub(a.normal, b.normal)) <= 1e-9 && Math.abs(dot(a.normal, sub(b.origin, a.origin))) <= 1e-9 * (1 + Math.max(len(a.origin), len(b.origin)));
}

/** Whether the plane `c` of a section is the plane `p` a saved section shows. */
export const isSavedPlane = (c: SectionPlane, p: SectionPlane): boolean => !p.hidden && sameCut(c, p) && c.slice === p.slice;

export function sameSection(a: SectionState, b: SectionState): boolean {
  return a.hatch === b.hatch && JSON.stringify([a.folder, a.planes]) === JSON.stringify([b.folder, b.planes]);
}

/** Move the planes `ids` names between those on show and the hidden ones. */
const setShown = (s: SectionState, ids: readonly number[], on: boolean): SectionState => ({ ...s, planes: s.planes.map((c) => (ids.includes(c.id) ? { ...c, hidden: !on } : c)) });

/** The lowest id no plane has (a section with room for one more always has one), so no two planes share a hatch angle. */
function freeId(planes: readonly SectionPlane[]): number {
  for (let id = 1; id <= MAX_SECTION_PLANES; id++) if (!planes.some((c) => c.id === id)) return id;
  return 1;
}

/** The `plane` param moved by `offset`, against its normal as given, or to the world coordinate `at`. */
export function movedPlane(given: GivenPlane, p: Pick<SectionParams, "offset" | "at">): GivenPlane | { readonly refused: SectionRefusal } {
  if (p.offset !== undefined && p.at !== undefined) return no("/at", "give either `offset` (along the normal) or `at` (a world coordinate), not both");
  if (p.at !== undefined && given.axis === undefined) return no("/at", "`at` needs a named plane (XY, XZ, YZ); move an {origin, normal} plane by its origin");
  // The named planes pass through the world origin, and the offset runs against the normal.
  const offset = p.at !== undefined ? -p.at * Math.sign(given.normal[given.axis!]) : (p.offset ?? 0);
  return { ...given, origin: plain(sub(given.origin, scale(given.normal, offset))) };
}

/** A section call's outcome: the section after it and the plane it made or moved (null for the others). */
export type SectionChange = { readonly state: SectionState; readonly made: MadePlane | null } | { readonly refused: SectionRefusal };

/**
 * inspect.section on the section `s` (upstream `section` and `change`), its save aside. `plane` resolves the `plane`
 * param, asked only for a call that cuts.
 */
export function changeSection(s: SectionState, p: SectionParams, plane: () => GivenPlane | { readonly refused: SectionRefusal }): SectionChange {
  const r = change(s, p, plane);
  if ("refused" in r) return r;
  let state = r.state;
  // A plane on show shows the folder again, with the planes it hid.
  if (state.folder !== null && shown(state).length) state = { ...setShown(state, state.folder, true), folder: null };
  if (state.folder !== null) {
    const hidden = state.planes.map((c) => c.id);
    state = { ...state, folder: hidden.length ? state.folder.filter((id) => hidden.includes(id)) : null };
  }
  return { state, made: state.planes.length ? r.made : null };
}

function change(s: SectionState, p: SectionParams, plane: () => GivenPlane | { readonly refused: SectionRefusal }): SectionChange {
  if (p.clear) return { state: { ...s, planes: [] }, made: null };
  const cutting = (["plane", "replace", "remove"] as const).some((k) => p[k] !== undefined);
  if (p.folder !== undefined) {
    if (cutting || p.hide !== undefined || p.show !== undefined || p.add) return no("/folder", "`folder` is given alone, without `plane`, `add`, `replace`, `remove`, `hide` or `show`");
    if (p.folder) return { state: s.folder === null ? s : { ...setShown(s, s.folder, true), folder: null }, made: null };
    if (s.folder !== null) return { state: s, made: null };
    const on = shown(s).map((c) => c.id);
    return { state: { ...setShown(s, on, false), folder: on }, made: null };
  }
  const known = (id: number) => s.planes.some((c) => c.id === id);
  if (p.hide !== undefined || p.show !== undefined) {
    const key = p.hide !== undefined ? "hide" : "show";
    if ((p.hide !== undefined && p.show !== undefined) || cutting || p.add) return no(`/${key}`, "`hide` and `show` take plane ids alone: give one of them without `plane`, `add`, `replace` or `remove`");
    const given = p[key]!;
    const ids = typeof given === "number" ? [given] : given;
    const missing = ids.find((id) => !known(id));
    if (missing !== undefined) return no(`/${key}`, `the section has no plane ${missing}`);
    // While the folder is hidden, a plane's eye changes only whether it comes back with it.
    if (s.folder !== null) {
      const back = s.folder.filter((id) => !ids.includes(id));
      return { state: { ...s, folder: key === "hide" ? back : [...new Set([...back, ...ids])].sort((a, b) => a - b) }, made: null };
    }
    return { state: setShown(s, ids, key === "show"), made: null };
  }
  const add_ = p.add === true, replace = p.replace;
  if (replace !== undefined && (add_ || p.remove !== undefined)) return no("/replace", "`replace` moves one plane: give it without `add` or `remove`");
  if (replace !== undefined && !known(replace)) return no("/replace", `the section has no plane ${replace}`);
  if (p.remove !== undefined) {
    if (p.plane !== undefined || add_) return no("/remove", "give either a `plane` to cut with or the `remove` id of one, not both");
    if (!known(p.remove)) return no("/remove", `the section has no plane ${p.remove}`);
    return { state: { ...s, planes: s.planes.filter((c) => c.id !== p.remove) }, made: null };
  }
  const given = plane();
  if ("refused" in given) return given;
  const moved = movedPlane(given, p);
  if ("refused" in moved) return moved;
  const { origin, axis } = moved;
  const normal = plain(p.flip ? scale(moved.normal, -1) : moved.normal);
  const slice = p.slice;
  if (slice !== undefined && !(Number.isFinite(slice) && slice >= 0)) return no("/slice", "`slice` must be a thickness of 0 or more");
  if (!finite(origin) || !finite(normal) || Math.abs(len(normal) - 1) > 1e-6) return no("/plane", "the plane must be finite");
  const hatch = p.hatch ?? (add_ || replace !== undefined ? s.hatch : true);
  const made = (id: number, at: Vec3, n: Vec3, t: number | undefined): MadePlane => ({ id, origin: at, normal: n, hatch, ...(t !== undefined ? { slice: t } : {}), ...(axis !== undefined ? { axis: (["X", "Y", "Z"] as const)[axis], at: at[axis] } : {}) });
  const tol = 1e-9 * (1 + len(origin));
  const twin = s.planes.find((c) => c.id !== replace && len(sub(c.normal, normal)) <= 1e-9 && Math.abs(dot(c.normal, sub(origin, c.origin))) <= tol);
  // The plane is one the hidden Analysis folder brings back: it cuts nothing now, so adding it shows the folder again,
  // with it, and adds nothing (upstream #29123). It stays as it is.
  if (add_ && twin?.hidden && s.folder?.includes(twin.id)) return { state: { ...setShown(s, [twin.id], true), hatch }, made: made(twin.id, twin.origin, twin.normal, twin.slice) };
  if ((add_ || replace !== undefined) && twin) return no("/plane", "the section already cuts with this plane");
  const others = replace !== undefined ? s.planes.filter((c) => c.id !== replace) : add_ ? s.planes : [];
  if (others.reduce((n, c) => n + width(c), 0) + (slice !== undefined ? 2 : 1) > MAX_SECTION_PLANES) return no(slice !== undefined ? "/slice" : "/plane", `a section cuts with at most ${MAX_SECTION_PLANES} planes, a slice counting as two; remove one first`);
  const id = replace ?? (add_ ? freeId(s.planes) : 1);
  const plane_: SectionPlane = { id, origin, normal, hidden: false, ...(slice !== undefined ? { slice } : {}) };
  return { state: { ...s, planes: byId([...others, plane_]), hatch }, made: made(id, origin, normal, slice) };
}

/** What inspect.section.save keeps of the section on show (one with planes): its planes, or the one `plane` names as one on show. */
export function sectionToSave(s: SectionState, name: string, plane?: number): SavedSection | { readonly refused: SectionRefusal } {
  // While the folder is hidden, the planes that come back with it are the ones that show.
  let planes = s.planes.map((c) => (c.hidden && s.folder?.includes(c.id) ? { ...c, hidden: false } : c));
  if (plane !== undefined) {
    planes = planes.filter((c) => c.id === plane).map((c) => ({ ...c, hidden: false }));
    if (!planes.length) return no("/plane", `the section has no plane ${plane}`);
  }
  return { name, planes, hatch: s.hatch };
}

/** The plane of the saved section `x`, shown or hidden there, that `c` is. */
export const savedPlaneOf = (x: SavedSection, c: SectionPlane | undefined): SectionPlane | undefined => c && x.planes.find((p) => sameCut(c, p) && c.slice === p.slice);

/** The saved section `was` after its plane `before`, shown or hidden, became `made`: its other planes stay, but for one
 *  that cuts as `made` does now. A section of one plane, or one that does not have `before`, is `made` alone. Upstream
 *  keeps `made` alone always, and so loses the others. */
export function savedWith(was: SavedSection | undefined, name: string, before: SectionPlane | undefined, made: SectionPlane, hatch: boolean): SavedSection {
  const p = was && savedPlaneOf(was, before);
  return { name, hatch, planes: p ? was!.planes.flatMap((x) => (x === p ? [{ ...made, id: p.id }] : sameCut(x, made) ? [] : [x])) : [made] };
}

/** Why no saved section called `name` can be kept, or null: one of that name is replaced, else there must be room. */
export function noRoomFor(saved: readonly SavedSection[], name: string): string | null {
  return !saved.some((x) => x.name === name) && saved.length >= MAX_SAVED_SECTIONS ? "too many saved sections" : null;
}

/** A saved section's name as it is kept: spaces around it cut; null when it is empty or too long. */
export function sectionName(name: string): string | null {
  const n = name.trim();
  return n && [...n].length <= MAX_SAVED_SECTION_NAME_CHARS ? n : null;
}

/** Shows a saved section in place of the one on show, or with `add` beside it. */
export function showSaved(s: SectionState, saved: SavedSection, beside: boolean): SectionState | { readonly refused: SectionRefusal } {
  const wrong = savedSectionError(saved);
  if (wrong) return no("/section", wrong);
  if (!beside) return { planes: byId(saved.planes), hatch: saved.hatch, folder: null };
  let state: SectionState = s.folder === null ? s : { ...setShown(s, s.folder, true), folder: null };
  for (const c of saved.planes) {
    if (c.hidden) continue;
    // One the section has already (whatever point of it is named) is shown; the others join it with the lowest free ids.
    const found = state.planes.find((o) => sameCut(o, c));
    const others = state.planes.filter((o) => o !== found);
    if (others.reduce((n, o) => n + width(o), 0) + width(c) > MAX_SECTION_PLANES) return no("/add", `a section cuts with at most ${MAX_SECTION_PLANES} planes, a slice counting as two; hide one first`);
    const { slice: _slice, ...at } = found ?? { ...c, id: freeId(state.planes) };
    void _slice;
    state = { ...state, planes: byId([...others, { ...at, hidden: false, ...(c.slice !== undefined ? { slice: c.slice } : {}) }]) };
  }
  return { ...state, hatch: saved.hatch };
}

/** The section on show without the planes of the deleted saved section `gone` (upstream #32599): left there, the cut
 *  stayed on the model with no saved section to name it. */
export function withoutSaved(s: SectionState, gone: SavedSection): SectionState {
  const planes = s.planes.filter((c) => !gone.planes.some((g) => isSavedPlane(c, g)));
  if (planes.length === s.planes.length) return s;
  const left = s.folder?.filter((id) => planes.some((c) => c.id === id)) ?? null;
  return { ...s, planes, folder: planes.length ? left : null };
}

/** The saved section that is on show exactly as saved, or null; null too while the Analysis folder is hidden. */
export function shownSaved(s: SectionState, saved: readonly SavedSection[]): string | null {
  if (s.folder !== null || !s.planes.length) return null;
  const key = (hatch: boolean, planes: readonly SectionPlane[]) => JSON.stringify([hatch, byId(planes).map((c) => [c.id, c.origin, c.normal, c.hidden, c.slice ?? null])]);
  const now = key(s.hatch, s.planes);
  return saved.find((x) => savedSectionError(x) === null && key(x.hatch, x.planes) === now)?.name ?? null;
}

/** The planes as the replies give them. */
export const planeRows = (planes: readonly SectionPlane[]): SectionPlane[] => byId(planes).map((c) => ({ id: c.id, origin: plain(c.origin), normal: plain(c.normal), hidden: c.hidden, ...(c.slice !== undefined ? { slice: c.slice } : {}) }));

/** Why a saved section can't be shown (a design file can hold anything), or null. */
export function savedSectionError(x: SavedSection): string | null {
  if (x.planes.length > MAX_SECTION_PLANES || x.planes.reduce((n, c) => n + width(c), 0) > MAX_SECTION_PLANES) return `the saved section \`${x.name}\` has more than ${MAX_SECTION_PLANES} planes`;
  const ids = new Set(x.planes.map((c) => c.id));
  const ok = ids.size === x.planes.length && x.planes.every((c) => Number.isInteger(c.id) && c.id >= 1 && c.id <= MAX_SECTION_PLANES && finite(c.origin) && finite(c.normal) && Math.abs(len(c.normal) - 1) <= 1e-6 && (c.slice === undefined || (Number.isFinite(c.slice) && c.slice >= 0)));
  return ok ? null : `the saved section \`${x.name}\` holds a plane that can't be shown`;
}

// ---- The steps of the log ------------------------------------------------------------------------------------------

/** The commands whose calls keep, rename or delete a saved section: each is a step of the log. */
export const SECTION_STEPS = ["inspect.section", "inspect.section.save", "inspect.section.rename", "inspect.section.delete"] as const;
export type SectionStep = (typeof SECTION_STEPS)[number];
export const isSectionStep = (id: string): id is SectionStep => (SECTION_STEPS as readonly string[]).includes(id);

const vec = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x));

/** What a saved-section step recorded (its `decided.saved`), or null when it is of another shape (a file edited by hand). */
function recorded(v: unknown): SavedSection | null {
  if (!isRecord(v) || typeof v["name"] !== "string" || sectionName(v["name"]) !== v["name"] || typeof v["hatch"] !== "boolean" || !Array.isArray(v["planes"])) return null;
  const planes = readPlanes(v["planes"]);
  if (!planes) return null;
  const saved = { name: v["name"], planes, hatch: v["hatch"] };
  return planes.length && savedSectionError(saved) === null ? saved : null;
}

function readPlanes(list: readonly unknown[]): SectionPlane[] | null {
  const planes: SectionPlane[] = [];
  for (const c of list) {
    if (!isRecord(c) || typeof c["id"] !== "number" || !vec(c["origin"]) || !vec(c["normal"]) || !(c["hidden"] === undefined || typeof c["hidden"] === "boolean") || !(c["slice"] === undefined || typeof c["slice"] === "number")) return null;
    planes.push({ id: c["id"], origin: c["origin"], normal: c["normal"], hidden: c["hidden"] === true, ...(c["slice"] !== undefined ? { slice: c["slice"] } : {}) });
  }
  return planes;
}

/** Whether `v`, from a file, is a section that can be on show. */
export function isSectionState(v: unknown): v is SectionState {
  if (!isRecord(v) || typeof v["hatch"] !== "boolean" || !Array.isArray(v["planes"]) || !(v["folder"] === null || (Array.isArray(v["folder"]) && v["folder"].length <= MAX_SECTION_PLANES && v["folder"].every((id) => typeof id === "number")))) return false;
  const planes = readPlanes(v["planes"]);
  return planes !== null && planes.length > 0 && savedSectionError({ name: "", planes, hatch: v["hatch"] }) === null;
}

/** Applies a saved-section step to the sections the steps before it left. A step whose section is gone (its save undone or
 *  retracted) changes nothing. Returns what is wrong with a step's record, or null. */
export function applySectionStep(step: string, command: SectionStep, params: Readonly<Record<string, unknown>>, decided: Readonly<Record<string, unknown>> | undefined, saved: KeptSection[]): string | null {
  if (command === "inspect.section" || command === "inspect.section.save") {
    const x = recorded(decided?.["saved"]);
    if (!x) return "the step records no saved section that can be shown";
    const i = saved.findIndex((o) => o.name === x.name);
    if (i >= 0) saved[i] = { ...x, step: saved[i]!.step };
    else if (saved.length < MAX_SAVED_SECTIONS) saved.push({ ...x, step });
    return null;
  }
  const i = saved.findIndex((o) => o.name === params["section"]);
  if (i < 0) return null;
  if (command === "inspect.section.delete") saved.splice(i, 1);
  else {
    const name = typeof params["name"] === "string" ? sectionName(params["name"]) : null;
    if (name === null) return "a saved section's name is 1…128 characters";
    if (!saved.some((o, j) => j !== i && o.name === name)) saved[i] = { ...saved[i]!, name };
  }
  return null;
}

// ---- A plane's own frame and hatch ----------------------------------------------------------------------------------

/** The angle (degrees) each plane's cut faces are hatched at, by the plane's id, in the plane's own frame. */
export const SECTION_HATCH_ANGLES = [45, 135, 30, 60, 120, 150] as const;

/** The plane's own frame (right, up) as seen from the side its normal points to, world Z up: fixed by the plane alone, so
 *  its hatch keeps its direction as the camera moves (upstream section_plane_frame). */
export function sectionPlaneFrame(normal: Vec3): { readonly right: Vec3; readonly up: Vec3 } {
  const n = unit(normal);
  const right = unit(Math.abs(n[2]) < 0.9 ? cross([0, 0, 1], n) : sub([1, 0, 0], scale(n, n[0])));
  return { right, up: cross(n, right) };
}

/** The direction of the hatch lines on the section plane `id` (normal `n`); `turned`: a quarter turn round. */
export function sectionHatchLine(n: Vec3, id: number, turned = false): Vec3 {
  const { right, up } = sectionPlaneFrame(n);
  const a = ((SECTION_HATCH_ANGLES[(Math.max(id, 1) - 1) % MAX_SECTION_PLANES]! + (turned ? 90 : 0)) * Math.PI) / 180;
  return add(scale(right, Math.cos(a)), scale(up, Math.sin(a)));
}
