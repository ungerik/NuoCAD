// solid.shell's params (upstream ShellParams, crates/engine/src/schema/features.rs, and shell, crates/engine/src/cmd/
// features.rs, at b01cd951): checked and turned into what the kernel takes. Upstream picks the faces by points on them;
// NuoCAD names them by reference, so a pick survives a rename and an amend of the step before it.

import type { EntityRef } from "../log/document.js";
import { MIN_SHELL_MM, type ShellOptions } from "../kernel/types.js";
import type { Expr } from "./cadops.js";
import { MAX_SURFACE_REFS, parseFaceRefs } from "./surfacetools.js";

export interface SolidShellParams {
  /** The faces to open, all on one body. Absent or empty: none, a closed hollow body. */
  faces?: EntityRef[];
  /** The body to hollow, by its name. Needed only without `faces` in a component with several solids. */
  body?: string;
  /** How thick the walls are, in mm. */
  thickness: Expr;
  /** Where the walls grow from the body's faces: into it (the default), out of it, or half to each side. */
  direction?: ShellOptions["direction"];
  /** Also open every face a picked one runs smoothly into (default false: only the picked faces). */
  tangent_chain?: boolean;
}

/** The keys solid.shell takes. */
export const SHELL_KEYS = ["faces", "body", "thickness", "direction", "tangent_chain"] as const;

/** Keys solid.shell does not take, and what to do instead. */
export const SHELL_REFUSED_KEYS: Readonly<Record<string, string>> = {
  name: "absent: a shell changes a body and does not name one (a feature has no name of its own in NuoCAD)",
};

const DIRECTIONS: readonly unknown[] = ["inside", "outside", "both"];

/** The kernel's options and the faces to open that a shell's params give (its expressions already numbers), or which param is
 *  wrong and what it should be. */
export function shellOptions(p: Readonly<Record<string, unknown>>): { ok: true; options: ShellOptions; faces: EntityRef[] } | { ok: false; pointer: string; expected: string; value: unknown } {
  const bad = (key: string, expected: string) => ({ ok: false as const, pointer: `/${key}`, expected, value: p[key] });
  const { faces, body, thickness, direction, tangent_chain: chain } = p;
  const none = faces === undefined || (Array.isArray(faces) && !faces.length);
  const refs = none ? [] : parseFaceRefs(faces);
  if (!refs || refs.length > MAX_SURFACE_REFS) return bad("faces", `a list of up to ${MAX_SURFACE_REFS} faces {step, role} or {step, index} to open, empty for a closed hollow body (upstream's points on the faces are picks, which NuoCAD names by reference)`);
  if (body !== undefined && !(typeof body === "string" && body.length > 0)) return bad("body", "a body's name");
  if (!(typeof thickness === "number" && Number.isFinite(thickness) && thickness >= MIN_SHELL_MM)) return bad("thickness", `a number of at least ${MIN_SHELL_MM} mm (direction says to which side the walls grow)`);
  if (direction !== undefined && !DIRECTIONS.includes(direction)) return bad("direction", "inside, outside or both");
  if (chain !== undefined && typeof chain !== "boolean") return bad("tangent_chain", "true or false");
  return { ok: true, faces: refs, options: { thickness, direction: (direction ?? "inside") as ShellOptions["direction"], tangentChain: chain === true } };
}
