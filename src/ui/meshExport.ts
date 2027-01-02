// File › Save as mesh… (upstream crates/ui-egui/src/dialogs_save_mesh.rs at 0d753a903ace19a2d8c0ddee6f98d845df70b223:
// the Bodies input with Select All and Select Visible, Format and Quality, remembered as save_mesh_format and
// save_mesh_quality): the bodies as STL or 3MF through file.save_mesh, which answers with the file's bytes; the app saves
// them. NuoCAD's dialog also offers what the command takes beyond upstream's dialog: ASCII, a chord tolerance in mm, the
// unit (STL has none, so the dialog says what one unit in the file is; a 3MF names it) and one file per body (a zip). The export runs while
// the dialog is open, so it shows the triangle count and the file's size, and Save writes what was shown at once (a
// browser lets a save picker open only straight after a click). Every save leaves an evidence record with the design
// (src/project/evidence.ts): each file's SHA-256 and the revision it came from.

import { zipSync } from "fflate";
import { evidenceFile, type EvidenceFile } from "../project/evidence";
import { MAX_CHORD, MIN_CHORD, type SavedMesh } from "../ops/commands/file.save_mesh";
import { fromBase64, STL_UNITS, type StlUnit } from "../ops/stl";
import { THREEMF_UNITS } from "../ops/threemf";
import { recordExport, saveExport, type FileAccept } from "./file";
import { withBodies } from "./picked";
import { prefs, setPrefs, type Prefs } from "./prefs";
import { rolledTo, useStore, type Sel } from "./store";
import { errorText } from "../util/error";
import { isUnmet, requirementRow, type RequirementRow, type RequirementVerdict } from "../ops/requirements";

/** The time a per-body zip gives its members: 1980-01-01 in local time, made when the zip is, as fflate writes the
 *  zip's DOS time from local fields; so the same export gives the same bytes in every time zone (as write3mf's). */
const zipTime = (): Date => new Date(1980, 0, 1);

export type MeshBodies = Prefs["save_mesh_bodies"];
export type MeshQualityChoice = Prefs["save_mesh_quality"] | "chord";
/** The formats the dialog writes (3mf-tagged is not ported). */
export type MeshFormat = "stl" | "3mf";

/** The dialog's fields (store Dialog `saveMesh`). */
export interface SaveMeshState {
  readonly kind: "saveMesh";
  readonly bodies: MeshBodies;
  readonly format: MeshFormat;
  readonly quality: MeshQualityChoice;
  /** The chord tolerance as typed, in mm (Quality: Chord tolerance). */
  readonly chord: string;
  /** ASCII STL (STL only). */
  readonly ascii: boolean;
  readonly units: StlUnit;
  readonly perBody: boolean;
}

export const QUALITY_CHOICES: readonly (readonly [MeshQualityChoice, string])[] = [
  ["standard", "Standard"],
  ["fine", "Fine"],
  ["finest", "Finest"],
  ["chord", "Chord tolerance"],
];
export const UNIT_CHOICES: readonly (readonly [StlUnit, string])[] = [
  ["mm", "Millimetres (mm)"],
  ["cm", "Centimetres (cm)"],
  ["m", "Metres (m)"],
  ["in", "Inches (in)"],
  ["ft", "Feet (ft)"],
];

const TYPES: Readonly<Record<MeshFormat, FileAccept>> = {
  stl: { description: "STL mesh", mime: "model/stl", extensions: [".stl"] },
  "3mf": { description: "3MF model", mime: "model/3mf", extensions: [".3mf"] },
};
const ZIPS: Readonly<Record<MeshFormat, FileAccept>> = {
  stl: { description: "STL meshes (zip)", mime: "application/zip", extensions: [".zip"] },
  "3mf": { description: "3MF models (zip)", mime: "application/zip", extensions: [".zip"] },
};

/** The dialog as last used (the preferences), Bodies on Selected when bodies are selected now; with File › Visible bodies
 *  only ticked, on Visible unless every selected body is shown (upstream dialogs_save_mesh.rs, #34582). */
export function newSaveMeshDialog(p: Prefs = prefs(), selection: readonly Sel[] = withBodies(useStore.getState().selection, useStore.getState().snapshot), hidden: ReadonlySet<string> = useStore.getState().hiddenBodies): SaveMeshState {
  const picked = selectedBodies(selection);
  const chosen = picked.length > 0 && !(p.export_visible_only && picked.some((b) => hidden.has(b)));
  return {
    kind: "saveMesh",
    bodies: chosen ? "selected" : p.export_visible_only || p.save_mesh_bodies === "selected" ? "visible" : p.save_mesh_bodies,
    // A 3mf-tagged preference (upstream's) opens on plain 3MF, the nearest this dialog writes.
    format: p.save_mesh_format === "stl" ? "stl" : "3mf",
    quality: p.save_mesh_chord !== null ? "chord" : p.save_mesh_quality,
    chord: p.save_mesh_chord !== null ? String(p.save_mesh_chord) : "0.01",
    ascii: p.save_mesh_ascii,
    units: p.save_mesh_units,
    perBody: p.save_mesh_per_body,
  };
}

/** The bodies a selection names: picked bodies, and the bodies of picked faces, edges and corners, once each. */
export function selectedBodies(selection: readonly Sel[]): string[] {
  const names = selection.flatMap((x) => ("body" in x ? [x.body] : []));
  return [...new Set(names)];
}

/** The bodies Bodies names, in the design's order: the selected ones, the shown ones, or all. */
export function meshBodies(choice: MeshBodies, all: readonly { readonly name: string }[], selection: readonly Sel[], hidden: ReadonlySet<string>): string[] {
  if (choice === "all") return all.map((b) => b.name);
  if (choice === "visible") return all.filter((b) => !hidden.has(b.name)).map((b) => b.name);
  const picked = new Set(selectedBodies(selection));
  return all.filter((b) => picked.has(b.name)).map((b) => b.name);
}

/** file.save_mesh's params for the dialog's fields and `bodies`, without `bodies` and `name` (set per file); or why the
 *  fields are not a call yet, named as the dialog's row. A chord out of the command's range is refused here with its
 *  reason, never clamped. */
export function saveMeshParams(d: SaveMeshState): Record<string, unknown> | string {
  const params: Record<string, unknown> = {};
  if (d.quality === "chord") {
    const text = d.chord.trim().replace(/\s*mm$/i, "");
    const chord = text === "" ? Number.NaN : Number(text);
    if (!Number.isFinite(chord)) return "Chord tolerance must be a number of mm, such as 0.01";
    if (chord < MIN_CHORD) return `Chord tolerance: ${text} mm is finer than ${MIN_CHORD} mm, the finest an export takes`;
    if (chord > MAX_CHORD) return `Chord tolerance: ${text} mm is coarser than ${MAX_CHORD} mm, the coarsest an export takes`;
    params["chord"] = chord;
  } else if (d.quality !== "standard") params["quality"] = d.quality; // standard is the command's own default
  if (d.format === "3mf") params["format"] = "3mf";
  else if (d.ascii) params["ascii"] = true;
  if (d.units !== "mm") params["units"] = d.units;
  return params;
}

/** One file an export makes: its name and bytes, and the export's answer for it. */
export interface MeshFile {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly result: SavedMesh;
}

/** What the dialog's export made: the file to save (an STL, or a zip of one per body), its parts, the params each part
 *  was read with, and the revision read. */
export interface MeshExport {
  readonly key: string;
  readonly file: { readonly name: string; readonly bytes: Uint8Array; readonly type: FileAccept };
  readonly parts: readonly MeshFile[];
  readonly params: Readonly<Record<string, unknown>>;
  readonly revision: number;
  readonly triangles: number;
  /** The design's requirements when it was made (src/ops/requirements.ts): its evidence record keeps them, and those not
   *  met are what the dialog warns about before Save. */
  readonly requirements: readonly RequirementRow[];
}

/** A name a file system takes: the characters Windows and macOS refuse become `_`. */
export function fileStem(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").trim() || "design";
}

/** The key of an export: the same fields, bodies and design give the same file. */
export function exportKey(d: SaveMeshState, bodies: readonly string[], design: string, revision: number | undefined): string {
  return JSON.stringify([saveMeshParams(d), d.perBody, bodies, design, revision ?? 0, rolledTo(useStore.getState())]);
}

/** Runs the export for the dialog's fields: one read for one file, one per body for a zip. Answers the file and what made
 *  it, or the refusal (the core's, or the fields'). */
export async function runMeshExport(d: SaveMeshState, bodies: readonly string[], design: string): Promise<MeshExport | { error: string }> {
  const s = useStore.getState();
  const key = exportKey(d, bodies, design, s.snapshot?.state.revision);
  const params = saveMeshParams(d);
  if (typeof params === "string") return { error: params };
  if (!bodies.length) return { error: "Bodies: pick the bodies to save (select them, or choose Visible or All)" };
  const groups = d.perBody && bodies.length > 1 ? bodies.map((b) => [b]) : [bodies];
  const parts: MeshFile[] = [];
  let revision: number | undefined;
  for (const group of groups) {
    const name = group.length === 1 ? group[0]! : design;
    // The dialog itself asks about requirements not met (Save anyway), so the core's export warning is answered here.
    const r = await s.read("file.save_mesh", { ...params, bodies: group, name, proceed: true });
    if (!r.ok) return { error: r.error.what.replace(/^file\.save_mesh: /, "") };
    if (revision !== undefined && r.revision !== revision) return { error: "the design changed while it was being saved; save again" };
    revision = r.revision;
    const result = r.value as SavedMesh;
    const bytes = result.encoding === "base64" ? fromBase64(result.data) : new TextEncoder().encode(result.data);
    parts.push({ name: `${fileStem(name)}.${d.format}`, bytes, result });
  }
  const triangles = parts.reduce((n, p) => n + p.result.triangles, 0);
  // The params the export ran with; a zip's parts each ran with one of the bodies, named after it.
  const all = { ...params, bodies: [...bodies], ...(groups.length === 1 ? { name: groups[0]!.length === 1 ? groups[0]![0]! : design } : {}) };
  // The requirements as they stand at the revision the file was meshed at (not the snapshot this call began with: an
  // edit may land in between), so the evidence record says what the file went out with.
  const listed = await s.read("requirement.list", {});
  if (!listed.ok) return { error: listed.error.what };
  if (listed.revision !== revision) return { error: "the design changed while it was being saved; save again" };
  const requirements = (listed.value as { requirements: RequirementVerdict[] }).requirements.map(requirementRow);
  if (parts.length === 1) return { key, file: { name: parts[0]!.name, bytes: parts[0]!.bytes, type: TYPES[d.format] }, parts, params: all, revision: revision ?? 0, triangles, requirements };
  // One file per body; two bodies whose names make one file name are told apart by a number.
  const entries: Record<string, Uint8Array> = {};
  const named: MeshFile[] = parts.map((p) => {
    let n = p.name;
    for (let k = 2; Object.hasOwn(entries, n); k++) n = p.name.replace(/\.(stl|3mf)$/, ` (${k}).$1`);
    entries[n] = p.bytes;
    return { ...p, name: n };
  });
  return { key, file: { name: `${fileStem(design)}.zip`, bytes: zipSync(entries, { mtime: zipTime() }), type: ZIPS[d.format] }, parts: named, params: all, revision: revision ?? 0, triangles, requirements };
}

/** What the dialog says about the unit: a 3MF names it; an STL does not, and slicers read an STL as millimetres. */
export function unitHint(d: Pick<SaveMeshState, "format" | "units">): string {
  if (d.format === "3mf") return `The 3MF names its unit: ${THREEMF_UNITS[d.units]}.`;
  if (d.units === "mm") return "STL has no unit field: 1 in the file is 1 mm, as slicers read it.";
  return `STL has no unit field: 1 in the file is 1 ${d.units}. Slicers read STL as mm, so a 3D print comes out ${STL_UNITS[d.units]}× too small unless it is scaled.`;
}

/** A size in bytes as the dialog shows it. */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

/** How many of the writer's warnings the status line shows; the rest are counted. */
const SHOWN_WARNINGS = 3;

/** Saves an export the dialog made: the picker for its file, then its evidence record and the dialog's choices kept for
 *  next time. Answers the status line's text, or null when the person cancelled. */
export async function saveMeshExport(d: SaveMeshState, made: MeshExport): Promise<{ text: string; error: boolean } | null> {
  let saved: Awaited<ReturnType<typeof saveExport>>;
  try {
    saved = await saveExport(made.file.name, made.file.bytes, made.file.type);
  } catch (e) {
    // The picker refused, or the write failed (permission, disk space): nothing was saved, and the status says why.
    return { text: `Save as mesh: ${errorText(e)}`, error: true };
  }
  if (saved === null) return null;
  const written = saved.name;
  setPrefs({
    save_mesh_format: d.format,
    ...(d.quality === "chord" ? { save_mesh_chord: made.params["chord"] as number } : { save_mesh_quality: d.quality, save_mesh_chord: null }),
    save_mesh_ascii: d.ascii,
    save_mesh_units: d.units,
    save_mesh_bodies: d.bodies,
    save_mesh_per_body: d.perBody,
  });
  const members: EvidenceFile[] | undefined = made.parts.length > 1 ? made.parts.map((p) => evidenceFile(p.name, p.bytes)) : undefined;
  const unmet = made.requirements.some((r) => isUnmet(r.status));
  const rec = recordExport("file.save_mesh", { ...made.params, ...(unmet ? { proceed: true } : {}) }, made.revision, saved.design, [evidenceFile(written, made.file.bytes, members)], made.requirements);
  // What the 3MF writer changed in a metadata text or a name (file.save_mesh warnings), once each and at most
  // SHOWN_WARNINGS of them, so a design of many bodies cannot push the status past what the status chip shows.
  const warned = [...new Set(made.parts.flatMap((p) => p.result.warnings))];
  const changed = warned.slice(0, SHOWN_WARNINGS).map((w) => `; ${w}`).join("") + (warned.length > SHOWN_WARNINGS ? `; ${warned.length - SHOWN_WARNINGS} more ${warned.length - SHOWN_WARNINGS === 1 ? "text" : "texts"} changed` : "");
  const what = `${written}: ${made.triangles.toLocaleString("en")} triangles, ${sizeText(made.file.bytes.length)}, 1 unit = 1 ${d.units}`;
  return "error" in rec ? { text: `Saved ${what}; ${rec.error}${changed}`, error: true } : { text: `Saved ${what} (export record ${rec.id}, kept with the design when it is saved)${changed}`, error: false };
}
