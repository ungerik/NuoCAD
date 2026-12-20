// Also save as STL, 3MF or STEP in the app (upstream crates/ui-egui/src/also_export.rs at b01cd9515700; the files are
// made by src/project/alsoExport.ts): once Save has written the design to its file, the formats the design has ticked
// (Design Properties, its `also_export` property) are written beside it with the same base name.
//
// A page is given the design's file, never its folder, and a browser lets one click open one picker: Save's click is
// spent on the design file (its save picker or write permission), so the folder is granted in a click of its own, File >
// Choose Folder for Also Save As… (showDirectoryPicker), and kept while the page is open. Each Save checks that the
// folder holds the file it wrote (owner, 2026-12-20, amended the same day for the one-picker rule). Upstream's browser
// build writes none; where the browser has no folder picker (Firefox, Safari), no folder was chosen or it does not hold
// the design, or the design was downloaded rather than saved to a file, none are written either, and Save says why. The
// exports are made at the revision Save wrote, and each file written leaves an export record in the design file, written
// again through its handle. A file that fails is said on the status line; the save stays done.

import { makeAlsoExports, recordAlsoExports, type AlsoExportFile, type ExportReader, type SavedState } from "../project/alsoExport";
import type { Project } from "../project/container";
import type { AlsoExportFormat } from "../ops/metadata";
import { useStore } from "./store";
import { errorText } from "../util/error";

/** The browser's part of Also save as (FileIO's `pickFolder`, `holds` and `writeIn`, replaceable in tests). */
export interface FolderIO {
  /** Asks for a folder to write in, opened where `near` (a design's handle, or null) is: the folder, or null when the
   *  person cancels. Needs a click of its own. */
  pickFolder?(near: unknown): Promise<{ folder: unknown; name: string } | null>;
  /** Whether the design file `design` (the handle Save wrote it through) is directly in `folder`. */
  holds?(folder: unknown, design: unknown): Promise<boolean>;
  /** Writes `bytes` as the file `name` in `folder`, replacing one there. */
  writeIn?(folder: unknown, name: string, bytes: Uint8Array): Promise<void>;
}

/** The menu item that grants the folder, as Save's reasons name it. */
export const CHOOSE_FOLDER = "File > Choose Folder for Also Save As…";

/** The folder granted for Also save as while the page is open. */
let granted: { folder: unknown; name: string } | null = null;

/** Keeps `folder` as the one Also save as writes in. */
export function grantFolder(folder: unknown, name: string): void {
  granted = { folder, name };
}

/** Forgets the folder (tests). */
export function resetFolders(): void {
  granted = null;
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

/** Prepares the Also save as files of a Save that wrote the design file `name` through `handle`, at the state it saved:
 *  checks the granted folder holds that file, makes the exports, and adds their records to `project`. Null when the
 *  design asks for none or has no body (upstream: nothing to export). Opens no picker: Save's click is spent. */
export async function prepareAlsoSave(io: FolderIO, formats: readonly AlsoExportFormat[], name: string, handle: unknown, state: SavedState | null, project: Project): Promise<AlsoSave | null> {
  if (!formats.length) return null;
  const skip = (why: string): AlsoSave => ({ project, write: async () => noneWritten(formats, why) });
  if (!state) return skip("the design changed while it was saved; save again");
  if (!state.bodies.length) return null;
  if (!handle) return skip("the design was downloaded, not saved to a file this page can write beside");
  if (!io.pickFolder || !io.holds || !io.writeIn) return skip("this browser gives a page no folder to write in (Chromium-based browsers do)");
  if (!granted) return skip(`no folder to write in was chosen (${CHOOSE_FOLDER} chooses the design's folder)`);
  const { folder, name: folderName } = granted;
  try {
    if (!(await io.holds(folder, handle))) return skip(`the folder chosen, ${folderName}, does not hold ${name} (${CHOOSE_FOLDER} chooses its folder)`);
  } catch (e) {
    return skip(errorText(e));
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
