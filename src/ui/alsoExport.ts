// Also save as STL, 3MF or STEP in the app (upstream crates/ui-egui/src/also_export.rs at b01cd9515700; the files are
// made by src/project/alsoExport.ts): once Save has written the design to its file, the formats the design has ticked
// (Design Properties, its `also_export` property) are written beside it with the same base name.
//
// A page is given the design's file, never its folder, so the first Save that needs the folder asks for it
// (showDirectoryPicker, opened where the design is), checks that the design file is in it, and keeps it for that file
// while the page is open (owner, 2026-12-20). Upstream's browser build writes none; where the browser has no folder
// picker (Firefox, Safari), a person declines, or the design was downloaded rather than saved to a file, none are written
// either, and Save says why. The exports are made at the revision Save wrote, and each file written leaves an export
// record in the design file the same Save writes. A file that fails is said on the status line; the save stays done.

import { makeAlsoExports, recordAlsoExports, type AlsoExportFile, type ExportReader, type SavedState } from "../project/alsoExport";
import type { Project } from "../project/container";
import type { AlsoExportFormat } from "../ops/metadata";
import { useStore } from "./store";
import { errorText } from "../util/error";

/** The browser's part of Also save as (FileIO's `folderOf` and `writeIn`, replaceable in tests). */
export interface FolderIO {
  /** Asks for the folder that holds the design file `design` (the handle Save wrote it through): the folder, why not, or
   *  null when the person cancels. */
  folderOf?(design: unknown): Promise<{ folder: unknown } | { error: string } | null>;
  /** Writes `bytes` as the file `name` in `folder`, replacing one there. */
  writeIn?(folder: unknown, name: string, bytes: Uint8Array): Promise<void>;
}

/** The folder granted for a design file, while the page is open; a design file whose folder was declined is not asked
 *  about again at every Save (Design Properties' OK, a Save As or opening it again asks anew). */
let granted: { design: unknown; folder: unknown } | null = null;
let declined: unknown = null;

/** Forgets a declined folder, so the next Save asks again (Design Properties ticked a format). */
export function askFolderAgain(): void {
  declined = null;
}

/** Forgets every folder (tests). */
export function resetFolders(): void {
  granted = null;
  declined = null;
}

/** The format as the status line names it. */
const LABEL: Readonly<Record<AlsoExportFormat, string>> = { stl: "STL", "3mf": "3MF", step: "STEP" };

/** What a Save also writes, made and recorded, ready to write once the design file is. */
export interface AlsoSave {
  /** The project with each made file's record, to write as the design file. */
  readonly project: Project;
  /** Writes the made files into the folder; the status line's text for them. */
  write(): Promise<{ readonly text: string; readonly error: boolean }>;
}

/** The store's reads as Also save as takes them. */
function storeReader(): ExportReader {
  return async (id, params) => {
    const r = await useStore.getState().read(id, params);
    return r.ok ? { ok: true, value: r.value, revision: r.revision ?? -1 } : { ok: false, what: r.error.what };
  };
}

/** Why none of `formats` is written, as the status line says it. */
function noneWritten(formats: readonly AlsoExportFormat[], why: string): { text: string; error: boolean } {
  return { text: `Also save as ${formats.map((f) => LABEL[f]).join(", ")}: not written, ${why}`, error: true };
}

/** Prepares the Also save as files of a Save that wrote (or will write) the design file `name` through `handle`, at the
 *  state it saved: asks for the folder when none is granted for that file, makes the exports, and adds their records to
 *  `project`. Null when the design asks for none or has no body (upstream: nothing to export). */
export async function prepareAlsoSave(io: FolderIO, formats: readonly AlsoExportFormat[], name: string, handle: unknown, state: SavedState | null, project: Project): Promise<AlsoSave | null> {
  if (!formats.length) return null;
  const skip = (why: string): AlsoSave => ({ project, write: async () => noneWritten(formats, why) });
  if (!state) return skip("the design changed while it was saved; save again");
  if (!state.bodies.length) return null;
  if (!handle) return skip("the design was downloaded, not saved to a file this page can write beside");
  if (!io.folderOf || !io.writeIn) return skip("this browser gives a page no folder to write in (Chromium-based browsers do)");
  let folder = granted?.design === handle ? granted.folder : null;
  if (folder === null) {
    if (declined === handle) return skip("no access to the design's folder (Design Properties' OK, or Save As, asks again)");
    let r: Awaited<ReturnType<NonNullable<FolderIO["folderOf"]>>>;
    try {
      r = await io.folderOf(handle);
    } catch (e) {
      return skip(errorText(e));
    }
    if (r === null || "error" in r) {
      declined = handle;
      return skip(r === null ? "no access to the design's folder was given" : r.error);
    }
    folder = r.folder;
    granted = { design: handle, folder };
  }
  const made = await makeAlsoExports(formats, name, state, storeReader());
  const recorded = recordAlsoExports(project, made, state, (n) => n, new Date().toISOString());
  const writeIn = io.writeIn;
  const into = folder;
  return {
    project: recorded.project,
    async write() {
      const done: string[] = [];
      const failed: string[] = [...recorded.warnings];
      for (const f of made as AlsoExportFile[]) {
        if ("error" in f) {
          failed.push(`${LABEL[f.format]} was not written to ${f.name}: ${f.error}`);
          continue;
        }
        try {
          await writeIn(into, f.name, f.bytes);
          done.push(f.name);
        } catch (e) {
          failed.push(`${LABEL[f.format]} was not written to ${f.name}: ${errorText(e)}; its export record stays in the design`);
        }
      }
      const text = [done.length ? `also saved ${done.join(", ")}${recorded.warnings.length ? "" : " (with export records)"}` : "", ...failed].filter(Boolean).join("; ");
      return { text, error: failed.length > 0 };
    },
  };
}
