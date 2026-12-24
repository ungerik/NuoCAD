// Insert Mesh (step M3 of docs/plans/2026-11-18-extensions-mesh-assemblies.md; upstream's SOLID › INSERT › Insert Mesh,
// which opens a file picker at once): a mesh file picked, then a dialog for what the file does not say or the import
// needs to be told (the unit of an STL, OBJ or PLY, decision 45; the gap, decision 14; which way up a glTF is), with a
// preview of each mesh as it would come in: its size in mm, its triangles, and whether it closes. OK puts the file's bytes
// in the design's assets (asset.add) and lands file.insert_mesh, as an agent's call does: the preview runs the same
// import (src/mesh/import.ts) the step runs.

import { MeshReadError, previewMeshImport, readMeshFile, sniffMeshFormat, type MeshFile, type MeshFormat, type MeshPreview, type MeshUnit } from "../mesh/import";
import { pickFile, type FileAccept } from "./file";
import { importName } from "./stepFile";
import { useStore } from "./store";

/** What the picker offers. */
export const MESH_FILES: FileAccept = { description: "Mesh file", mime: "model/stl", extensions: [".stl", ".obj", ".ply", ".3mf", ".gltf", ".glb"] };

/** The units the dialog offers (file.insert_mesh's). */
export const MESH_UNIT_CHOICES: readonly (readonly [MeshUnit, string])[] = [
  ["mm", "Millimetres (mm)"],
  ["cm", "Centimetres (cm)"],
  ["m", "Metres (m)"],
  ["in", "Inches (in)"],
  ["ft", "Feet (ft)"],
];

export interface InsertMeshState {
  readonly kind: "insertMesh";
  /** The file's name as picked, and its bytes. */
  readonly file: string;
  readonly bytes: Uint8Array;
  readonly format: MeshFormat;
  /** The unit the file states (3MF, glTF), which the import takes unless `units` names another; absent for an STL, OBJ
   *  or PLY. */
  readonly statedUnit?: MeshUnit;
  /** The unit chosen: required for a file that states none, "" until one is chosen; for a 3MF or glTF, "" takes the
   *  unit the file states and another overrides it (decision 45), for a file whose writer got it wrong. */
  readonly units: MeshUnit | "";
  /** The gap as typed, in mm. */
  readonly gap: string;
  /** glTF only: which axis the file holds up. */
  readonly up: "y" | "z";
}

/** The file the dialog read, kept while it is open: the preview runs again as the fields change, without reading it
 *  again. Let go when the dialog closes (forgetMeshFile), however it closes. */
let read: { bytes: Uint8Array; file: MeshFile } | null = null;

/** Lets the file the dialog read go: a file of hundreds of MB is not kept after a cancel. */
export function forgetMeshFile(): void {
  read = null;
}

function meshFileOf(d: InsertMeshState): MeshFile {
  if (read?.bytes !== d.bytes) read = { bytes: d.bytes, file: readMeshFile(d.bytes, d.format, "") };
  return read.file;
}

/** Whether a format states its unit (3MF, glTF), so file.insert_mesh needs no `units`. */
export function statesUnit(format: MeshFormat): boolean {
  return format === "3mf" || format === "gltf" || format === "glb";
}

/** The gap typed, as a number of mm from 0 to 10, or null. */
export function gapOf(text: string): number | null {
  const v = Number(text.trim());
  return text.trim() !== "" && Number.isFinite(v) && v >= 0 && v <= 10 ? v : null;
}

/** file.insert_mesh's params for the dialog's fields (the asset named once it is put in), or why there are none yet. */
export function insertMeshParams(d: InsertMeshState, path: string): { readonly params: Record<string, unknown>; readonly name: string } | { readonly error: string } {
  const gap = gapOf(d.gap);
  if (gap === null) return { error: "Gap: a distance in mm from 0 to 10" };
  if (!statesUnit(d.format) && !d.units) return { error: `Units: the ${d.format.toUpperCase()} file does not say what unit its coordinates are in` };
  const name = importName(d.file);
  return { name, params: { path, name, gap, ...(d.units ? { units: d.units } : {}), ...(d.format === "gltf" || d.format === "glb" ? { up: d.up } : {}) } };
}

/** What the dialog previews for its fields: each mesh as it would come in, or why it would not. */
export function insertMeshPreview(d: InsertMeshState): MeshPreview | { error: string } {
  const made = insertMeshParams(d, "");
  if ("error" in made) return made;
  const p = made.params;
  try {
    return previewMeshImport(meshFileOf(d), { gap: p["gap"] as number, ...(p["units"] ? { units: p["units"] as MeshUnit } : {}), ...(p["up"] ? { up: p["up"] as "y" | "z" } : {}) });
  } catch (e) {
    // Reading the file again (a stale cache) may fail as the first read did not; the dialog shows why.
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** Insert Mesh: the picker, then the dialog. Cancelled, or a file of no mesh format: nothing changes. */
export async function insertMesh(): Promise<void> {
  const picked = await pickFile(MESH_FILES);
  if (!picked) return;
  const s = useStore.getState();
  const format = sniffMeshFormat(picked.bytes);
  if (!format) return s.say(`Insert Mesh: ${picked.name} is not a mesh file this reads (STL, OBJ, PLY, 3MF, glTF, GLB)`, true);
  let file: MeshFile;
  try {
    file = readMeshFile(picked.bytes, format, "");
  } catch (e) {
    if (e instanceof MeshReadError) return s.say(`Insert Mesh: ${picked.name}: ${e.message}`, true);
    throw e;
  }
  read = { bytes: picked.bytes, file };
  s.openDialog({ kind: "insertMesh", file: picked.name, bytes: picked.bytes, format, ...(file.unit ? { statedUnit: file.unit } : {}), units: "", gap: "0", up: file.up ?? "z" });
}

/** OK: the file into the design's assets, then file.insert_mesh. The dialog stays open on a refusal. */
export async function landInsertMesh(d: InsertMeshState): Promise<void> {
  const s = useStore.getState();
  const added = await s.addAsset(d.bytes);
  if (useStore.getState().designs !== s.designs) return;
  if (!added.ok) return s.setDialogError(`${d.file}: ${added.error.what}`);
  const made = insertMeshParams(d, added.value.asset);
  if ("error" in made) {
    await s.dropAsset(added.value.asset);
    return s.setDialogError(made.error);
  }
  const r = await s.mutate({ op: "execute", id: "file.insert_mesh", params: made.params }, `insert ${d.file}`, s.designs);
  if (!r.ok) {
    await s.dropAsset(added.value.asset);
    return s.setDialogError(r.error.what.replace(/^file\.insert_mesh: /, ""));
  }
  read = null;
  s.openDialog(null);
  const bodies = r.result.created_bodies;
  s.say(`Inserted ${d.file}: ${bodies.length === 1 ? bodies[0] : `${bodies.length} mesh bodies`} in the component ${made.name}${r.result.warnings.length ? `; ${r.result.warnings[0]}` : ""}`);
}
