// Insert Mesh (step M3 of docs/plans/2026-11-18-extensions-mesh-assemblies.md; upstream's SOLID › INSERT › Insert Mesh,
// which opens a file picker at once): a mesh file picked, then a dialog for what the file does not say or the import
// needs to be told (the unit of an STL, OBJ or PLY, decision 45; the gap, decision 14; which way up a glTF is), with a
// preview of each mesh as it would come in: its size in mm, its triangles, and whether it closes. OK puts the file's bytes
// in the design's assets (asset.add) and lands file.insert_mesh, as an agent's call does: the preview runs the same
// import (src/mesh/import.ts) the step runs.

import { MeshReadError, previewMeshImport, readMeshFile, sniffMeshFormat, type MeshFile, type MeshFormat, type MeshPreview, type MeshUnit } from "../mesh/import";
import type { Converted, FormatInfo } from "../formats/convert";
import { pathParts } from "../formats/importer";
import { filesInFolder, pickFiles, type FileAccept, type PickedFile } from "./file";
import { importName } from "./stepFile";
import { useStore } from "./store";

/** The model files NuoCAD reads itself; a zip holds one with the files that belong to it. */
const OWN = [".stl", ".obj", ".ply", ".3mf", ".gltf", ".glb", ".zip"];
/** What a model names beside itself, offered so it can be picked with it: a glTF's data, and images. */
const BESIDE = [".bin", ".png", ".jpg", ".jpeg", ".webp", ".avif", ".tif", ".tiff", ".tga", ".exr", ".hdr", ".bmp"];

/** What the picker offers: NuoCAD's formats and those the extensions read (src/formats/importer.ts). */
export function meshFiles(formats: readonly FormatInfo[]): FileAccept {
  return { description: "Mesh file", mime: "model/stl", extensions: [...OWN, ...formats.flatMap((f) => f.extensions), ...BESIDE] };
}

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
  /** A file made into another to keep (src/formats/convert.ts): the one picked and those given with it, what it was,
   *  what the conversion left out, and the files it names that are still missing. `bytes` is then the .glb made. */
  readonly converted?: {
    readonly picked: PickedFile;
    readonly files: Readonly<Record<string, Uint8Array>>;
    readonly source: { readonly file: string; readonly format: string; readonly by?: string } | null;
    /** What a person calls its format. */
    readonly title: string;
    readonly warnings: readonly string[];
    readonly missing: readonly string[];
    /** Why nothing can be inserted yet: files are missing it cannot be read without. */
    readonly error?: string;
  };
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
  return { name, params: { path, name, gap, ...(d.units ? { units: d.units } : {}), ...(d.format === "gltf" || d.format === "glb" ? { up: d.up } : {}), ...(d.converted?.source ? { source: d.converted.source } : {}) } };
}

/** What the dialog previews for its fields: each mesh as it would come in, or why it would not. */
export function insertMeshPreview(d: InsertMeshState): MeshPreview | { error: string } {
  if (d.converted?.error) return { error: d.converted.error };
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

/** The model among files picked together, by the formats read: a lone file is it whatever its name. */
export function modelAmong(picked: readonly PickedFile[], formats: readonly FormatInfo[]): PickedFile {
  const kinds = [...formats.flatMap((f) => f.extensions), ".glb", ".gltf", ".3mf", ".obj", ".ply", ".stl", ".zip"];
  const rank = (f: PickedFile) => {
    const k = kinds.findIndex((e) => f.name.toLowerCase().endsWith(e));
    return k < 0 ? kinds.length : k;
  };
  return [...picked].sort((a, b) => rank(a) - rank(b))[0]!;
}

/** The dialog's fields for a picked file as the runtime converted it, or why it is no file this reads. */
function dialogFor(picked: PickedFile, files: Readonly<Record<string, Uint8Array>>, made: Converted, formats: readonly FormatInfo[]): InsertMeshState | { readonly error: string } {
  const fields = { kind: "insertMesh" as const, file: picked.name, units: "" as const, gap: "0" };
  const title = (format: string) => formats.find((f) => f.format === format)?.title ?? { gltf: "glTF", zip: "zip" }[format] ?? format;
  if (!made.ok) {
    if (!made.missing?.length) return { error: `${picked.name}: ${made.error.what}` };
    return { ...fields, bytes: new Uint8Array(), format: "glb", up: "y", converted: { picked, files, source: null, title: "glTF", warnings: [], missing: made.missing, error: `it names files that were not given: ${made.missing.slice(0, 5).join(", ")}${made.missing.length > 5 ? ", …" : ""}. Pick the folder that holds them` } };
  }
  const bytes = made.kept ? picked.bytes : made.bytes;
  const format = sniffMeshFormat(bytes);
  if (!format) return { error: `${picked.name} is not a mesh file this reads (${["STL", "OBJ", "PLY", "3MF", "glTF", "GLB", ...formats.map((f) => f.title)].join(", ")})` };
  let file: MeshFile;
  try {
    file = readMeshFile(bytes, format, "");
  } catch (e) {
    if (e instanceof MeshReadError) return { error: `${picked.name}: ${e.message}` };
    throw e;
  }
  read = { bytes, file };
  const converted = made.kept ? {} : { converted: { picked, files, source: { file: made.name.slice(0, 255), format: made.from, ...(made.by ? { by: `${made.by.id} ${made.by.version}` } : {}) }, title: title(made.from), warnings: made.warnings, missing: made.missing } };
  return { ...fields, bytes, format, ...(file.unit ? { statedUnit: file.unit } : {}), up: file.up ?? "z", ...converted };
}

/** Insert Mesh: the picker, then the dialog. Cancelled, or a file of no mesh format: nothing changes. */
export async function insertMesh(): Promise<void> {
  const store = () => useStore.getState();
  const formats = await store().formats();
  const all = await pickFiles(meshFiles(formats));
  if (!all) return;
  const picked = modelAmong(all, formats), files = Object.fromEntries(all.filter((f) => f !== picked).map((f) => [f.name, f.bytes]));
  const design = store().designs;
  store().say(`Reading ${picked.name}…`);
  const made = await store().convertFile({ name: picked.name, bytes: picked.bytes, files });
  // Another design came meanwhile, or another dialog.
  if (store().designs !== design || store().dialog) return;
  const d = dialogFor(picked, files, made, formats);
  if ("error" in d) return store().say(`Insert Mesh: ${d.error}`, true);
  store().say("");
  store().openDialog(d);
}

/** Add from Folder…: the missing files looked for in a folder the person picks, and the file read again with those found. */
export async function addMissingFiles(d: InsertMeshState): Promise<void> {
  const c = d.converted, store = () => useStore.getState();
  if (!c) return;
  const names = new Set(c.missing.map((m) => pathParts(m).at(-1)?.toLowerCase() ?? ""));
  const found = await filesInFolder(names);
  const open = () => {
    const now = store().dialog;
    return now?.kind === "insertMesh" && now.converted === c ? now : null;
  };
  if (!found || !open()) return;
  if (!Object.keys(found).length) return store().setDialogError(`none of the missing files is in that folder (${[...names].slice(0, 5).join(", ")})`);
  const files = { ...c.files, ...found }, formats = await store().formats();
  const made = await store().convertFile({ name: c.picked.name, bytes: c.picked.bytes, files });
  const now = open();
  if (!now) return;
  const next = dialogFor(c.picked, files, made, formats);
  if ("error" in next) return store().setDialogError(next.error);
  // What was typed meanwhile stays.
  store().patchDialog({ ...next, units: now.units, gap: now.gap, ...(c.error ? {} : { up: now.up }) });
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
