// Mesh import (step M3 of docs/plans/2026-11-18-extensions-mesh-assemblies.md, "Mesh primitives"): a file's meshes
// scaled to mm by the unit given (or the one the file states, decision 45), stood up when the file has Y up, welded
// within the gap given (decision 14), triangles that collapsed dropped, each sheet's orientation made consistent, and
// checked: a `MeshBody` when closed, else a `MeshSurface` with its defects. Nothing is repaired silently: what changed
// is counted in the result. Replay runs the same steps on the same bytes (decision 42), so the result is a function of
// the file, the unit, the gap and the up axis.

import { isAsciiStl, isBinaryStl, isBinaryStlWithoutCount, readStl } from "./read/stl.js";
import { readObj } from "./read/obj.js";
import { isPly, readPly } from "./read/ply.js";
import { isZip, read3mf } from "./read/threemf.js";
import { isGlb, isGltfJson, readGltf } from "./read/gltf.js";
import { MESH_READING, MESH_UNITS, MeshReadError, type MeshFile, type MeshFormat, type MeshReading, type MeshUnit } from "./read/types.js";
import { MAX_MESH_COORDINATE, defectPlaces, meshBox, meshDefects, meshKind, orientMesh, weldMesh, type MeshDefects, type MeshKind, type TriMesh } from "./trimesh.js";
import type { Vec3 } from "../kernel/types.js";

export { MESH_FORMATS, MESH_READING, MESH_UNITS, MeshReadError, type MeshFile, type MeshFormat, type MeshReading, type MeshUnit } from "./read/types.js";

/** The format of a mesh file by its bytes, or null: GLB and 3MF (a zip) by their magic, PLY by its header, binary STL
 *  by its size, ASCII STL by "solid" and facets, a .gltf as JSON with an asset, OBJ as text with `v` and `f` lines. */
export function sniffMeshFormat(bytes: Uint8Array): MeshFormat | null {
  if (isGlb(bytes)) return "glb";
  if (isZip(bytes)) return "3mf";
  if (isPly(bytes)) return "ply";
  if (isBinaryStl(bytes)) return "stl";
  if (isAsciiStl(bytes)) return "stl";
  if (isBinaryStlWithoutCount(bytes)) return "stl";
  if (isGltfJson(bytes)) return "gltf";
  const head = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 64 * 1024)));
  if (/^\s*v\s/m.test(head) && (/^\s*f\s/m.test(head) || bytes.length > head.length)) return "obj";
  return null;
}

/** The file's meshes as written; `defaultName` names a mesh the file leaves unnamed (an STL's, a PLY's);
 *  `reading`: the way an OBJ's or PLY's faces and a glTF's nodes are read (MeshReading), default today's. */
export function readMeshFile(bytes: Uint8Array, format: MeshFormat, defaultName: string, reading = MESH_READING): MeshFile {
  try {
    return readMeshFileAs(bytes, format, defaultName, reading);
  } catch (e) {
    // A file the reader did not foresee (a JSON field of the wrong type, a count too large to allocate) is still the
    // file's fault, not the importer's: callers handle a MeshReadError.
    if (e instanceof MeshReadError) throw e;
    throw new MeshReadError(`the ${format.toUpperCase()} file is malformed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function readMeshFileAs(bytes: Uint8Array, format: MeshFormat, defaultName: string, reading: MeshReading): MeshFile {
  switch (format) {
    case "stl": {
      const r = readStl(bytes, defaultName);
      return { format, meshes: [r.mesh], warnings: r.warnings };
    }
    case "obj":
      return { format, ...readObj(bytes, defaultName, reading) };
    case "ply":
      return { format, meshes: [readPly(bytes, defaultName, reading)], warnings: [] };
    case "3mf": {
      const r = read3mf(bytes);
      return { format, meshes: r.meshes, warnings: r.warnings, ...(r.unit ? { unit: r.unit } : {}) };
    }
    case "gltf":
    case "glb":
      return { format, ...readGltf(bytes, defaultName, reading), unit: "m", up: "y" };
  }
}

/** The largest gap the import welds within, in mm. */
export const MAX_MESH_GAP = 10;

export interface MeshImportOptions {
  /** The unit the file's coordinates are in; default the unit the file states. */
  readonly units?: MeshUnit;
  /** Points closer than this (mm, after scaling) on every axis become one vertex; 0 joins only equal points. */
  readonly gap: number;
  /** The axis the file holds up; default the one its format says (glTF: Y), else Z. */
  readonly up?: "y" | "z";
}

/** The units an out of range mesh is told to try: file.insert_mesh's (upstream's list; a micron is a 3MF's alone). */
const TRY_UNITS = ["mm", "cm", "m", "in", "ft"] as const;

/** Why the mesh, in `unit` and not yet scaled, can't be imported at that unit: a coordinate that is not finite, or one
 *  past MAX_MESH_COORDINATE once scaled, with how far the file reaches in its own numbers and in mm, and the units it
 *  would fit at (upstream #34258). Null when every coordinate fits. */
function outOfRange(label: string, positions: Float64Array, unit: MeshUnit): string | null {
  let reach = 0;
  for (const v of positions) {
    if (!Number.isFinite(v)) return `${label} has a coordinate that is not a finite number`;
    reach = Math.max(reach, Math.abs(v));
  }
  const mm = reach * MESH_UNITS[unit];
  if (mm <= MAX_MESH_COORDINATE) return null;
  // The fewest decimals that still show the reach past the limit.
  const digits = Array.from({ length: 10 }, (_, d) => mm.toFixed(d)).find((t) => Number(t) > MAX_MESH_COORDINATE) ?? String(mm);
  const fits = TRY_UNITS.filter((u) => reach * MESH_UNITS[u] <= MAX_MESH_COORDINATE);
  const way = fits.length ? `units that fit: ${fits.join(", ")}` : "no unit brings it within the limit; move it nearer the origin in the file";
  return `${label} reaches ${reach} from the origin, which at ${unit} is ${Number.isFinite(mm) ? `${digits} mm` : "beyond any number"}, past the limit of ${MAX_MESH_COORDINATE} mm; ${way}`;
}

export interface ImportedMesh {
  /** The mesh's place among the file's meshes (MeshFile.meshes), from 0: a mesh the weld emptied leaves a gap. */
  readonly index: number;
  readonly name: string;
  readonly mesh: TriMesh;
  readonly kind: MeshKind;
  readonly defects: MeshDefects;
  /** Where the defects are: midpoints of at most ten open and ten over-shared edges, in mm. */
  readonly openAt: readonly Vec3[];
  readonly overSharedAt: readonly Vec3[];
  /** Triangles the weld collapsed (two corners at one vertex), dropped. */
  readonly collapsed: number;
  /** Triangles turned to agree with their sheet, or to face out of a closed mesh. */
  readonly turned: number;
}

export interface MeshImport {
  readonly unit: MeshUnit;
  readonly up: "y" | "z";
  readonly meshes: readonly ImportedMesh[];
  readonly warnings: readonly string[];
}

/** `asset`: the design asset the file is, where its materials' images are read from later (paint.ts). */
export function importMeshFile(file: MeshFile, options: MeshImportOptions, asset?: string): MeshImport {
  const unit = options.units ?? file.unit;
  if (!unit) throw new MeshReadError(`a ${file.format.toUpperCase()} file states no unit: name the unit its coordinates are in`);
  if (!(options.gap >= 0 && Number.isFinite(options.gap))) throw new MeshReadError(`the gap must be 0 or more mm, not ${options.gap}`);
  const up = options.up ?? file.up ?? "z";
  const scale = MESH_UNITS[unit];
  const meshes: ImportedMesh[] = [];
  const warnings = [...file.warnings];
  for (const [index, m] of file.meshes.entries()) {
    // An STL's or PLY's mesh is read unnamed (the call names it later).
    const label = m.name ? `mesh \`${m.name}\`` : file.meshes.length > 1 ? `mesh ${index + 1}` : "the mesh";
    const far = outOfRange(label, m.positions, unit);
    if (far) throw new MeshReadError(far);
    const positions = new Float64Array(m.positions.length);
    for (let i = 0; i < positions.length; i += 3) {
      const x = m.positions[i]! * scale, y = m.positions[i + 1]! * scale, z = m.positions[i + 2]! * scale;
      // Y up stood up: a quarter turn about X, Y becoming Z.
      if (up === "y") positions.set([x, 0 - z, y], i);
      else positions.set([x, y, z], i);
    }
    const welded = weldMesh(positions, m.triangles, options.gap, m.paint && (asset !== undefined ? { ...m.paint, asset } : m.paint));
    const collapsed = m.triangles.length / 3 - welded.indices.length / 3;
    if (!welded.indices.length) {
      warnings.push(`${label} has no triangles left after welding within ${options.gap} mm and was left out`);
      continue;
    }
    const { mesh, turned } = orientMesh(welded);
    const defects = meshDefects(mesh);
    const places = defects.open || defects.overShared ? defectPlaces(mesh) : { open: [], overShared: [] };
    meshes.push({ index, name: m.name, mesh, kind: meshKind(mesh, defects), defects, openAt: places.open, overSharedAt: places.overShared, collapsed, turned });
  }
  if (!meshes.length) throw new MeshReadError(warnings[warnings.length - 1] ?? "the file has no meshes");
  return { unit, up, meshes, warnings };
}

/** One mesh as the import dialog previews it: its size in mm, its triangles and what the weld left open. */
export interface MeshPreviewItem {
  readonly name: string;
  readonly triangles: number;
  readonly min: Vec3;
  readonly size: Vec3;
  readonly kind: MeshKind;
  readonly open: number;
  readonly overShared: number;
  readonly collapsed: number;
}

/** What the import dialog shows for a file read once and the unit, gap and up axis chosen so far: the unit the file
 *  states (to fill the field in), and each mesh as it would come in; or why it would be refused, with the unit the file
 *  states still given. The import itself (file.insert_mesh) runs the same importMeshFile. */
export type MeshPreview =
  | { readonly format: MeshFormat; readonly statedUnit?: MeshUnit; readonly unit: MeshUnit; readonly up: "y" | "z"; readonly meshes: readonly MeshPreviewItem[]; readonly warnings: readonly string[] }
  | { readonly format: MeshFormat; readonly statedUnit?: MeshUnit; readonly error: string };

export function previewMeshImport(file: MeshFile, options: MeshImportOptions): MeshPreview {
  const stated = file.unit ? { statedUnit: file.unit } : {};
  let imported: MeshImport;
  try {
    imported = importMeshFile(file, options);
  } catch (e) {
    // Any failure is the preview's answer: the dialog shows it rather than staying blank.
    return { format: file.format, ...stated, error: e instanceof Error ? e.message : String(e) };
  }
  const meshes = imported.meshes.map((m): MeshPreviewItem => {
    const box = meshBox(m.mesh);
    return {
      name: m.name,
      triangles: m.mesh.indices.length / 3,
      min: box.min,
      size: [box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]],
      kind: m.kind,
      open: m.defects.open,
      overShared: m.defects.overShared,
      collapsed: m.collapsed,
    };
  });
  return { format: file.format, ...stated, unit: imported.unit, up: imported.up, meshes, warnings: imported.warnings };
}

/** The tolerance mesh.convert sews within when it names none (upstream's "0.05 mm"). */
export const DEFAULT_CONVERT_TOLERANCE = 0.05;

/** What an imported mesh's step warns of: an open mesh (a MeshSurface, upstream's "mesh_surface"), its open and
 *  over-shared edges with where the first are, and what the import changed (triangles dropped or turned). */
export function meshWarning(name: string, m: ImportedMesh): string | undefined {
  const at = (ps: readonly Vec3[]) => ps.slice(0, 3).map((q) => `(${q.map((c) => Number(c.toFixed(3))).join(", ")})`).join(", ");
  const parts: string[] = [];
  if (m.kind === "surface") {
    const open = m.defects.open ? `${m.defects.open} open edges, first at ${at(m.openAt)}` : "";
    const shared = m.defects.overShared ? `${m.defects.overShared} edges shared by more than two triangles or run twice the same way, first at ${at(m.overSharedAt)}` : "";
    parts.push(`mesh ${name} is a mesh surface, not a closed mesh body (${[open, shared].filter(Boolean).join("; ")}): it has no volume, and the gap may close it`);
  }
  if (m.collapsed) parts.push(`${m.collapsed} triangles collapsed in the weld and were dropped`);
  if (m.turned) parts.push(`${m.turned} triangles were turned to agree with their neighbours`);
  return parts.length ? parts.join("; ") : undefined;
}
