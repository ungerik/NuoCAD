// What a mesh file reader gives (step M3 of docs/plans/2026-11-18-extensions-mesh-assemblies.md): the file's meshes as
// written, in the file's own unit, not yet welded, each a list of points and triangles indexing them.

import type { MeshPaint } from "../paint.js";

export type MeshFormat = "stl" | "obj" | "ply" | "3mf" | "gltf" | "glb";

export const MESH_FORMATS: readonly MeshFormat[] = ["stl", "obj", "ply", "3mf", "gltf", "glb"];

/** Length units a mesh's coordinates may be in, with millimetres per unit. `um` (a micron) is NuoCAD's: a 3MF file may
 *  state it; upstream's list is mm, cm, m, in, ft. */
export const MESH_UNITS = { um: 0.001, mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 } as const;
export type MeshUnit = keyof typeof MESH_UNITS;

export interface FileMesh {
  /** The mesh's name in the file, or the default the reader was given. */
  readonly name: string;
  /** x, y, z per point, in the file's unit. */
  readonly positions: Float64Array;
  /** Three point indices per triangle. */
  readonly triangles: Uint32Array;
  /** The materials the file gives it (glTF), one per triangle, without the asset its images are in. */
  readonly paint?: MeshPaint;
}

export interface MeshFile {
  readonly format: MeshFormat;
  readonly meshes: readonly FileMesh[];
  /** The unit the file states (3MF's `<model unit>`, glTF's metres); none for STL, OBJ and PLY. */
  readonly unit?: MeshUnit;
  /** The axis the file holds up, where the format says (glTF: Y). */
  readonly up?: "y" | "z";
  /** What was left out of the file, in words. */
  readonly warnings: readonly string[];
}

/** How a file is read, where a later version of NuoCAD reads more of it. An OBJ or PLY, 1: every face as a fan about its first corner, which fills the notch of a
 *  concave one, and an OBJ line that ends in a backslash as two lines. 2 (upstream #37681, #35807): a concave face split
 *  inside its outline, and such a line continued on the next. A glTF, 1:
 *  its meshes where their nodes stand; 2: also hung on their bones, with shape keys at the file's weights, once per instance,
 *  and without what the file hides (gltf.ts). An import records the reading it was made with in its
 *  step's `decided` (`reading`); a step without one was made with 1, and keeps its shape. */
export type MeshReading = 1 | 2;
export const MESH_READING: MeshReading = 2;

/** A file that cannot be read as the format it claims, with the reason in words. */
export class MeshReadError extends Error {}

/** Most triangles and points one file may hold. Upstream allows 20 million (MAX_STL_TRIANGLES, obj.rs MAX_VERTICES);
 *  NuoCAD 5 million, as the import's edge checks keep one Map entry per triangle side and a Map in V8 (Chrome, Node)
 *  holds at most 2^24 entries: past about 5.6 million triangles the browser would fail where Bun does not. */
export const MAX_FILE_TRIANGLES = 5_000_000;
export const MAX_FILE_POINTS = 5_000_000;
/** Most times one file may place an object or node (a 3MF component, a glTF node): a shared child placed under a
 *  shared child doubles at every level, so nesting depth alone does not bound the work. */
export const MAX_FILE_PLACEMENTS = 1_000_000;
