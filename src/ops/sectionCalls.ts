// What a Section Analysis call does.
// Adapted from solidcraft crates/engine/src/cmd/section.rs (section, save, show, rename, delete, plane) at
// 0b976da3bc2406ccde5b057f049805e1a13a8ab6 (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): its
// checks and refusals, the section on show after it, the step it lands and its reply. The section's own rules are
// section.ts's; cadops.ts evaluates the params, lands the step and keeps the undo.

import type { Vec3 } from "../kernel/types.js";
import type { ErrorBase, Result } from "./errors.js";
import { clip, disabled, fail, ok, preview } from "./errors.js";
import { placeFrame, type Mat34 } from "../geom/placement.js";
import { ROOT_COMPONENT } from "../log/document.js";
import { datumKind } from "./construct.js";
import { unit } from "../geom/vec3.js";
import { NAMED_FRAMES } from "./sketchplane.js";
import {
  changeSection,
  MAX_SAVED_SECTION_NAME_CHARS,
  MAX_SECTION_PLANES,
  noRoomFor,
  planeRows,
  savedSectionError,
  savedWith,
  sectionName,
  sectionToSave,
  showSaved,
  withoutSaved,
  type GivenPlane,
  type MadePlane,
  type SavedSection,
  type SectionParams,
  type SectionPlane,
  type SectionRefusal,
  type SectionState,
} from "./section.js";
import type { SectionCommand } from "./section-params.js";
import type { PlaneView } from "./cadops.js";
import type { Snapshot } from "../runtime/protocol.js";

/** A refusal in upstream's words. */
export function sectionRefused(id: string, r: SectionRefusal, got?: unknown): ErrorBase {
  return {
    code: "BadParams",
    what: `${id}: ${r.why}`,
    recovery: "fix the arguments and retry; nothing was changed (inspect.section.list names the saved sections, get_state the section on show)",
    sideEffects: "none",
    context: { id, pointer: clip(r.pointer), ...(got !== undefined ? { got: preview(got) } : {}) },
  };
}

/** Why a name gives no construction plane: its plane is not built, or planes of several other components have it. */
type NoPlane = "unbuilt" | { readonly several: readonly string[] } | null;

/** The construction planes a call can name: by step id or name, each where the world shows it. */
export interface SectionPlanes {
  readonly find: (key: string) => { readonly frame: { readonly origin: Vec3; readonly xDir: Vec3; readonly yDir: Vec3; readonly normal: Vec3 }; readonly world: Mat34 } | NoPlane;
}

/** The construction plane `key` names among the `built` ones: by step id, by its name in the `active` component, or by its
 *  name in the one other component that has a plane called so. `steps`: the design's but the deleted ones, which tell a plane that is not built. */
export function planeNamed<P extends { readonly name: string; readonly component?: string }>(
  key: string,
  active: string,
  built: readonly (readonly [string, P])[],
  steps: readonly { readonly stepId: string; readonly command: string; readonly params: Readonly<Record<string, unknown>>; readonly component?: string }[],
): { readonly plane: P } | NoPlane {
  const byId = built.find(([id]) => id === key);
  if (byId) return { plane: byId[1] };
  const inActive = (x: { readonly component?: string }) => (x.component ?? ROOT_COMPONENT) === active;
  const called = built.filter(([, p]) => p.name === key), own = called.find(([, p]) => inActive(p));
  if (own) return { plane: own[1] };
  const unbuilt = steps.filter((s) => datumKind(s.command) === "plane" && (s.stepId === key || s.params["name"] === key));
  if (unbuilt.some((s) => s.stepId === key || (inActive(s) && !built.some(([id]) => id === s.stepId)))) return "unbuilt";
  if (called.length > 1) return { several: called.map(([id]) => id) };
  return called[0] ? { plane: called[0][1] } : unbuilt.length ? "unbuilt" : null;
}

/** planeNamed for a design as a client has it. */
export function planeInView(snap: Pick<Snapshot, "planes" | "steps"> & { readonly state: Pick<Snapshot["state"], "activeComponent"> }, key: string): { readonly plane: PlaneView } | NoPlane {
  return planeNamed(key, snap.state.activeComponent ?? ROOT_COMPONENT, (snap.planes ?? []).map((x) => [x.id, x] as const), snap.steps.filter((x) => !x.retracted));
}

/** The names that mean an origin plane, in capitals (upstream origin_plane_alias). */
const ORIGIN_NAMES: Readonly<Record<string, string>> = { XY: "XY", XZ: "XZ", YZ: "YZ", TOP: "XY", FRONT: "XZ", RIGHT: "YZ" };

/** The `plane` param of a section call (upstream `plane`): a point on it, its unit normal and, for a named plane, the
 *  world axis along the normal. */
export function givenPlane(plane: unknown, planes: SectionPlanes): GivenPlane | { readonly refused: SectionRefusal } {
  const no = (why: string, pointer = "/plane") => ({ refused: { pointer, why } });
  if (typeof plane === "string") {
    const key = plane.trim();
    const named = NAMED_FRAMES[ORIGIN_NAMES[key.toUpperCase()] ?? ""];
    if (named) {
      const normal = named.normal;
      return { origin: [0, 0, 0], normal, axis: normal.findIndex((c) => Math.abs(c) > 0.5) as 0 | 1 | 2 };
    }
    const found = planes.find(key);
    if (found === "unbuilt") return no(`construction plane \`${clip(key)}\` is not built (undone or failed)`);
    if (found && "several" in found) return no(`several construction planes are called \`${clip(key)}\` (ids ${found.several.join(", ")}): give the plane's id`);
    if (found) {
      const f = placeFrame(found.world, found.frame);
      return { origin: f.origin, normal: unit(f.normal) };
    }
  }
  if (plane !== null && typeof plane === "object" && !Array.isArray(plane)) {
    const p = plane as { origin?: Vec3; normal: Vec3 };
    const size = Math.max(...p.normal.map(Math.abs));
    if (!(size > 0)) return no("the plane needs a non-zero `normal`", "/plane/normal");
    // Scaled first: the squares of a tiny direction would come to zero.
    return { origin: p.origin ?? [0, 0, 0], normal: unit(p.normal.map((c) => c / size) as unknown as Vec3) };
  }
  return no("`plane` must be XY, XZ, YZ, a construction plane name or id, or {origin, normal}");
}

/** The reply of a section command (OpResult.section_analysis). */
export type SectionReply =
  | { readonly section: MadePlane | null; readonly planes: readonly SectionPlane[]; readonly folder: readonly number[] | null }
  | { readonly section: string; readonly planes: number }
  | { readonly section: string; readonly planes: readonly SectionPlane[]; readonly hatch: boolean }
  | { readonly deleted: string };

export interface SectionOutcome {
  /** The section on show after the call. */
  readonly after: SectionState;
  /** The step of the log it lands, when it changes the saved sections. */
  readonly step?: { readonly params: Record<string, unknown>; readonly decided?: Record<string, unknown> };
  readonly reply: SectionReply;
}

/** Runs the section command `id` with params its schema took (every expression a number). */
export function sectionCall(id: SectionCommand, params: Readonly<Record<string, unknown>>, env: { readonly section: SectionState; readonly saved: readonly SavedSection[]; readonly planes: SectionPlanes }): Result<SectionOutcome> {
  const { section, saved } = env;
  const refuse = (pointer: string, why: string, got?: unknown) => fail(sectionRefused(id, { pointer, why }, got));
  const named = (key: string): Result<string> => {
    const name = sectionName(String(params[key]));
    return name === null ? refuse(`/${key}`, `\`${key}\` must be 1…${MAX_SAVED_SECTION_NAME_CHARS} characters`, params[key]) : ok(name);
  };
  /** The step that keeps `x`; none when the design keeps it so already. */
  const keep = (x: SavedSection): Pick<SectionOutcome, "step"> => {
    const value = { name: x.name, hatch: x.hatch, planes: planeRows(x.planes) };
    const was = saved.find((o) => o.name === x.name);
    if (was && JSON.stringify([was.hatch, planeRows(was.planes)]) === JSON.stringify([value.hatch, value.planes])) return {};
    return { step: { params: { ...params }, decided: { saved: value } } };
  };
  if (id === "inspect.section") {
    const p = params as SectionParams;
    let name: string | null = null;
    if (p.save !== undefined) {
      const n = named("save");
      if (!n.ok) return n;
      const full = noRoomFor(saved, (name = n.value));
      if (full) return refuse("/save", full);
    }
    const r = changeSection(section, p, () => givenPlane(p.plane, env.planes));
    if ("refused" in r) return fail(sectionRefused(id, r.refused, params[r.refused.pointer.split("/")[1]!]));
    const reply = { section: r.made, planes: planeRows(r.state.planes), folder: r.state.folder };
    if (name === null) return ok({ after: r.state, reply });
    if (!r.made) return refuse("/save", "`save` keeps the plane made or moved: give it with `plane`", p.save);
    const { id: plane, origin, normal, slice } = r.made;
    const made: SectionPlane = { id: plane, origin, normal, hidden: false, ...(slice !== undefined ? { slice } : {}) };
    const x = savedWith(saved.find((o) => o.name === name), name, section.planes.find((c) => c.id === p.replace), made, r.state.hatch);
    const wrong = savedSectionError(x);
    if (wrong) return refuse("/save", x.planes.length > 1 ? `the saved section \`${clip(name)}\` has no room for the slice beside its other planes: a section cuts with at most ${MAX_SECTION_PLANES} planes, a slice counting as two` : wrong, p.save);
    return ok({ after: r.state, reply, ...keep(x) });
  }
  if (id === "inspect.section.save") {
    const n = named("name");
    if (!n.ok) return n;
    if (!section.planes.length) return fail(disabled(id, "there is no Section Analysis to save", "inspect.section"));
    const x = sectionToSave(section, n.value, params["plane"] as number | undefined);
    if ("refused" in x) return fail(sectionRefused(id, x.refused, params["plane"]));
    const full = noRoomFor(saved, n.value);
    if (full) return refuse("/name", full);
    return ok({ after: section, reply: { section: x.name, planes: x.planes.length }, ...keep(x) });
  }
  const one = saved.find((x) => x.name === params["section"]);
  if (!one) return refuse("/section", `no saved section \`${clip(String(params["section"]))}\``, params["section"]);
  if (id === "inspect.section.show") {
    const wrong = savedSectionError(one);
    if (wrong) return refuse("/section", wrong);
    const after = showSaved(section, one, params["add"] === true);
    if ("refused" in after) return fail(sectionRefused(id, after.refused, params["add"]));
    return ok({ after, reply: { section: one.name, planes: planeRows(after.planes), hatch: after.hatch } });
  }
  if (id === "inspect.section.rename") {
    const n = named("name");
    if (!n.ok) return n;
    const name = n.value;
    if (saved.some((x) => x !== one && x.name === name)) return refuse("/name", `another saved section is called \`${clip(name)}\``, name);
    return ok({ after: section, reply: { section: name, planes: one.planes.length }, ...(name === one.name ? {} : { step: { params: { section: one.name, name } } }) });
  }
  return ok({ after: withoutSaved(section, one), reply: { deleted: one.name }, step: { params: { section: one.name } } });
}
