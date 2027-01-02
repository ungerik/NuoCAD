// Also save as STL, 3MF or STEP, per design (upstream crates/engine/src/cmd/also_export.rs at b01cd9515700, MIT OR
// Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): once a design is saved, the same design exported beside
// it, `<folder>/<design's file name>.stl`, `.3mf` or `.step`, for each format asked for. The design keeps its own choice
// in its properties (`also_export`, src/ops/metadata.ts, set in Design Properties or with document.metadata.set); a save
// that names its own `also_export` (the MCP server's file.save) wins.
//
// This file makes the files; the savers write them: the MCP server's file.save (src/mcp/files.ts) and the app's Save
// (src/ui/alsoExport.ts, in a folder the person grants). Where NuoCAD differs from upstream:
// - Each export is NuoCAD's export read with its defaults (file.save_mesh: binary STL or 3MF, standard quality, mm;
//   file.export_step), the solid's name the design file's stem, as upstream's file.export takes it from the path.
// - The exports read the revision the save wrote: a design changed in between writes none, and says so.
// - A requirement not met skips the file with the export's own refusal as the reason (owner, 2026-12-20); upstream has
//   no requirements. Saying `proceed` takes an explicit export.
// - Each file written leaves an export record (src/project/evidence.ts) in the design file the same save writes (owner,
//   2026-12-20), so the design does not count as changed right after a save.
// - The browser app writes them where the person grants the design's folder (owner, 2026-12-20); upstream's browser
//   build writes none.

import { alsoExportOf, type AlsoExportFormat, type Metadata } from "../ops/metadata.js";
import { exportedBytes, stemName } from "../ops/exportPath.js";
import type { RequirementRow } from "../ops/requirements.js";
import { isUnmet } from "../ops/requirements.js";
import { addEvidence, evidenceFile, type ExportEvidence } from "./evidence.js";
import type { Project } from "./container.js";

/** The export read each format is written with, and its file extension (upstream FORMATS). */
export const ALSO_EXPORT_READS: Readonly<Record<AlsoExportFormat, { readonly id: string; readonly extension: string; params(name: string): Record<string, unknown> }>> = {
  stl: { id: "file.save_mesh", extension: "stl", params: (name) => ({ format: "stl", name }) },
  "3mf": { id: "file.save_mesh", extension: "3mf", params: (name) => ({ format: "3mf", name }) },
  step: { id: "file.export_step", extension: "step", params: (name) => ({ name }) },
};

/** The design file extensions a sibling's name replaces; any other is part of the name (`rev 1.2` gives `rev 1.2.stl`). */
const DESIGN_EXTENSION = /\.(nuocad|jsonl)$/i;

/** The file `format` goes to beside the design file named `design` (a file name, not a path): the same base name with the
 *  format's extension (upstream sibling_path). */
export function siblingName(design: string, format: AlsoExportFormat): string {
  const ext = ALSO_EXPORT_READS[format].extension;
  return DESIGN_EXTENSION.test(design) ? design.replace(DESIGN_EXTENSION, `.${ext}`) : `${design}.${ext}`;
}

/** The design file's stem, as an export names its solid from a path (at most 200 characters, file.save_mesh's `name`). */
export function stemOf(design: string): string {
  return stemName(design.replace(DESIGN_EXTENSION, ""));
}

/** What a saver reads the design with: an export read's value and the revision it answered for, or why not. */
export type ExportReader = (id: string, params: Record<string, unknown>) => Promise<{ readonly ok: true; readonly value: unknown; readonly revision: number } | { readonly ok: false; readonly what: string }>;

/** The state a save wrote, as far as Also save as reads it (src/ops/cadops.ts State, the app's snapshot). */
export interface SavedState {
  readonly revision: number;
  readonly bodies: readonly unknown[];
  /** The history is rolled back: its bodies are not the design that is saved. */
  readonly rolledBack?: unknown;
  readonly metadata?: Metadata;
  readonly requirement_rows?: readonly RequirementRow[];
}

/** A file to write beside the design, made; or one that could not be made, with why. */
export type AlsoExportFile =
  | { readonly format: AlsoExportFormat; readonly name: string; readonly command: string; readonly params: Readonly<Record<string, unknown>>; readonly bytes: Uint8Array }
  | { readonly format: AlsoExportFormat; readonly name: string; readonly error: string };

/** The formats a save writes beside the design: `given` (a save's own `also_export`) when it names a list, else the
 *  design's own property. */
export function alsoExportFormatsFor(given: readonly AlsoExportFormat[] | null | undefined, metadata: Metadata | undefined): AlsoExportFormat[] {
  return given ? [...given] : alsoExportOf(metadata ?? {});
}

/** Why a save writes no file beside the design while the history is rolled back. */
export const ROLLED_BACK = "the history is rolled back, and the file would hold a part of the design that was saved; roll to the end and save again";

/** The files a save of `state` to the design file `design` (a file name) also writes, in the order of `formats`: each
 *  made by its export read at the saved revision. None for a design with no body (upstream: nothing to export yet). */
export async function makeAlsoExports(formats: readonly AlsoExportFormat[], design: string, state: SavedState, read: ExportReader): Promise<AlsoExportFile[]> {
  if (!formats.length) return [];
  if (state.rolledBack) return formats.map((format) => ({ format, name: siblingName(design, format), error: ROLLED_BACK }));
  if (!state.bodies.length) return [];
  const name = stemOf(design);
  const out: AlsoExportFile[] = [];
  for (const format of formats) {
    const how = ALSO_EXPORT_READS[format];
    const file = siblingName(design, format);
    const params = how.params(name);
    const r = await read(how.id, params);
    if (!r.ok) {
      out.push({ format, name: file, error: r.what.replace(new RegExp(`^${how.id.replace(/\./g, "\\.")}: `), "") });
      continue;
    }
    if (r.revision !== state.revision) {
      out.push({ format, name: file, error: "the design changed while it was saved; save again" });
      continue;
    }
    const bytes = exportedBytes(how.id, r.value);
    out.push(bytes ? { format, name: file, command: how.id, params, bytes } : { format, name: file, error: `${how.id} answered without a file` });
  }
  return out;
}

/** `project` with an export record for each file made (`path` names it as the record will: a path from the saver's root,
 *  or the file name), at the saved revision with its requirements; and each record's id by the file's format. A record
 *  the project cannot take (a newer evidence index, the record bound) is a warning, and the file is still written. */
export function recordAlsoExports(project: Project, files: readonly AlsoExportFile[], state: SavedState, path: (name: string) => string, at: string): { project: Project; ids: Partial<Record<AlsoExportFormat, string>>; warnings: string[] } {
  const requirements = state.requirement_rows ?? [];
  const unmet = requirements.filter((r) => isUnmet(r.status)).map((r) => r.step);
  const ids: Partial<Record<AlsoExportFormat, string>> = {};
  const warnings: string[] = [];
  let p = project;
  for (const f of files) {
    if ("error" in f) continue;
    const record: Omit<ExportEvidence, "id"> = { rev: state.revision, at, command: f.command, params: { ...f.params, path: path(f.name) }, files: [evidenceFile(path(f.name), f.bytes)], ...(requirements.length ? { requirements } : {}), ...(unmet.length ? { requirements_unmet: unmet } : {}) };
    const r = addEvidence(p, record);
    if (!r.ok) {
      warnings.push(`${f.name}: ${r.what}`);
      continue;
    }
    p = r.project;
    ids[f.format] = r.record.id;
  }
  return { project: p, ids, warnings };
}
