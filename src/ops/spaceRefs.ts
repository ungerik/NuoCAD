// What the commands that work on a sketch's 3D curves read from the design: the plane a 3D point is held on
// (sketch.constraint.on_plane), the face a helix winds on (sketch.helix), the two things whose surfaces cross
// (sketch.intersection_curve), the curves and faces of a projection onto a surface (sketch.project_to_surface),
// and, for a planar sketch, the curve a point is held on where it goes through the plane (sketch.constraint.pierce), and the
// body it cuts (sketch.fit_curves_to_section). Each
// reference has the form a Project step's has (projectedGeometry.ts LinkRef), so replay finds, conflicts and rebinds it
// the same way; this file says where it sits in the params.

import { SPACE_PLANES } from "../sketch/wire.js";

/** The commands whose references give 3D curves that stay linked to what they were read from. */
export const SPACE_CURVES = ["sketch.helix", "sketch.intersection_curve", "sketch.project_to_surface"] as const;
export type SpaceCurveCommand = (typeof SPACE_CURVES)[number];

export function isSpaceCurve(command: string): command is SpaceCurveCommand {
  return (SPACE_CURVES as readonly string[]).includes(command);
}

export type SpaceCommand = SpaceCurveCommand | "sketch.constraint.on_plane" | "sketch.constraint.pierce" | "sketch.fit_curves_to_section";

/** Whether a command's references sit where this file says. */
export function isSpaceCommand(command: string): command is SpaceCommand {
  return command === "sketch.constraint.on_plane" || command === "sketch.constraint.pierce" || command === "sketch.fit_curves_to_section" || isSpaceCurve(command);
}

export type SpacePlaneName = keyof typeof SPACE_PLANES;

/** `xy`, `yz` or `xz`, in either case, when `v` names a plane through the origin of the sketch's 3D space. */
export function spacePlane(v: unknown): SpacePlaneName | null {
  const name = typeof v === "string" ? v.toLowerCase() : "";
  return Object.hasOwn(SPACE_PLANES, name) ? (name as SpacePlaneName) : null;
}

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** `{step, path?}` of a body as a link's source has it. */
const bodyRef = (v: unknown) => { const { path, ...body } = (v ?? {}) as Record<string, unknown>; return { body, ...(path !== undefined ? { path } : {}) }; };

/** The references such a step reads, in order, each as a link source has it; null when it reads none. */
export function spaceRefs(command: SpaceCommand, p: Record<string, unknown>): unknown[] | null {
  const refs = spaceRefsAt(command, p).map((x) => x.ref);
  return refs.length ? refs : null;
}

/** The references the params name, each with where it sits; in an amend, those it names anew. */
export function spaceRefsAt(command: SpaceCommand, p: Record<string, unknown>): { readonly path: string; readonly ref: unknown }[] {
  const at = (key: string, form: (v: unknown) => unknown = (v) => v) => (p[key] === undefined ? [] : [{ path: `/${key}`, ref: form(p[key]) }]);
  const all = (key: string, form: (v: unknown) => unknown = (v) => v) => list(p[key]).map((v, i) => ({ path: `/${key}/${i}`, ref: form(v) }));
  const face = (v: unknown) => ({ face: v });
  switch (command) {
    case "sketch.constraint.on_plane": return spacePlane(p["plane"]) ? [] : at("plane", (v) => (typeof v === "string" ? { construction_plane: v } : v));
    case "sketch.constraint.pierce": return at("curve");
    case "sketch.fit_curves_to_section": return at("body", bodyRef);
    case "sketch.helix": return at("face", face);
    case "sketch.intersection_curve": return [...at("a"), ...at("b")];
    case "sketch.project_to_surface": return [...all("curves"), ...at("face", face), ...all("faces", face)];
  }
}

/** The params with the reference at `path` (spaceRefsAt) replaced by `ref`, in the form the params have it there. */
export function withSpaceRef(p: Record<string, unknown>, path: string, ref: unknown): Record<string, unknown> {
  const [key, i] = path.slice(1).split("/") as [string, string | undefined];
  const r = ref as Record<string, unknown>;
  const v = key === "body" ? { ...(r["body"] as object), ...(r["path"] !== undefined ? { path: r["path"] } : {}) } : key === "plane" ? (r["construction_plane"] ?? r) : key === "face" || key === "faces" ? r["face"] : r;
  return { ...p, [key]: i === undefined ? v : list(p[key]).map((x, k) => (k === Number(i) ? v : x)) };
}

/** How many curves and faces a projection onto a surface names. Its links stand curve by curve, one for each face. */
export function projected(p: Record<string, unknown>): { readonly curves: number; readonly faces: number } {
  return { curves: list(p["curves"]).length, faces: (p["face"] === undefined ? 0 : 1) + list(p["faces"]).length };
}

/** What the links of these commands read, by their source (sketchops.ts): the references it names, in the forms parseLinkRef
 *  reads, and what the link is, in words that end where the sources' own begin. Null for any other link's source. */
export function spaceSource(source: unknown): { readonly refs: readonly unknown[]; readonly of: (said: readonly string[]) => string } | null {
  const s = (source ?? {}) as { helix?: unknown; intersection?: unknown; on_surface?: { curve?: unknown; face?: unknown } };
  if (s.helix !== undefined) return { refs: [s.helix], of: ([face]) => `helix on ${face}` };
  if (Array.isArray(s.intersection)) return { refs: s.intersection, of: ([a, b]) => `where ${a} and ${b} cross` };
  if (s.on_surface) return { refs: [s.on_surface.curve, s.on_surface.face], of: ([curve, face]) => `${curve} projected onto ${face}` };
  return null;
}

/** Whether the link `ref` of such a step is made from its reference `i`: a helix's and an intersection's from all of them,
 *  a projected curve's from that curve and its face. */
export function linkReads(command: string, p: Record<string, unknown>, ref: number, i: number): boolean {
  if (!isSpaceCurve(command)) return ref === i;
  if (command !== "sketch.project_to_surface") return true;
  const { curves, faces } = projected(p);
  return i < curves ? Math.floor(ref / faces) === i : ref % faces === i - curves;
}
