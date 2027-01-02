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

import { ROLLED_BACK, makeAlsoExports, recordAlsoExports, type AlsoExportFile, type ExportReader, type SavedState } from "../project/alsoExport";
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
export const CHOOSE_FOLDER = "File > Choose Folder for Export on Save…";

/** The folder granted for Also save as while the page is open. */
let granted: { folder: unknown; name: string } | null = null;

/** Keeps `folder` as the one Also save as writes in. */
export function grantFolder(folder: unknown, name: string): void {
  granted = { folder, name };
}

/** The page's writes of design files and of the files beside them, in the order they were asked for. */
let writes: Promise<unknown> = Promise.resolve();

/** Runs `write` once the writes asked for before it are done: a Save's check that no later Save wrote the design, and
 *  the write that follows it, then see no other Save's write land in between. */
export function inTurn<T>(write: () => Promise<T>): Promise<T> {
  const run = writes.then(write);
  writes = run.catch(() => undefined);
  return run;
}

/** Forgets the folder (tests). */
export function resetFolders(): void {
  granted = null;
}

/** The format as the status line names it. */
const LABEL: Readonly<Record<AlsoExportFormat, string>> = { stl: "STL", "3mf": "3MF", step: "STEP" };

/** What the status line says about Also save as. */
export interface AlsoSaid {
  readonly text: string;
  readonly error: boolean;
}

/** Why a Save stops before writing: another design is open (Save says so itself), or a later Save wrote a newer one. */
export type Superseded = "opened" | "later" | null;

/** What a Save also writes, made at the revision it saved, ready to write beside the design file. */
export interface AlsoSave {
  /** Writes the made files into the folder, then the design file again through `rewrite` with the records of the files
   *  written (only those: a record names a file that exists). `superseded` is asked in each write's turn (`inTurn`),
   *  right before it, and `rewrite` runs in its turn. Answers the
   *  status line's text (null when another design was opened) and the project written, or null when none was. */
  finish(superseded: () => Superseded, rewrite: (project: Project) => Promise<boolean>): Promise<{ readonly said: AlsoSaid | null; readonly project: Project | null }>;
}

/** The store's reads as Also save as takes them. */
function storeReader(): ExportReader {
  return async (id, params) => {
    const r = await useStore.getState().read(id, params);
    return r.ok ? { ok: true, value: r.value, revision: r.revision ?? -1 } : { ok: false, what: r.error.what };
  };
}

/** Why none of `formats` is written, as the status line says it. */
function noneWritten(formats: readonly AlsoExportFormat[], why: string): AlsoSaid {
  return { text: `Export on save: ${formats.map((f) => LABEL[f]).join(", ")} not written, ${why}`, error: true };
}

/** What a later Save, or another design opened meanwhile, leaves of this one's files. */
function superseded(why: Superseded): { said: AlsoSaid | null; project: null } {
  return { said: why === "later" ? { text: "Export on save: skipped, the Save that followed this one exports the files", error: false } : null, project: null };
}

/** Prepares the Also save as files of a Save that wrote the design file `name` through `handle`, at the state it saved:
 *  checks the granted folder holds that file and makes the exports. Null when the design asks for none or has no body
 *  (upstream: nothing to export). Opens no picker: Save's click is spent. A replay shows another design than the one
 *  saved, so none are made during one. */
export async function prepareAlsoSave(io: FolderIO, formats: readonly AlsoExportFormat[], name: string, handle: unknown, state: SavedState | null, project: Project): Promise<AlsoSave | null> {
  if (!formats.length) return null;
  const skip = (why: string): AlsoSave => ({ finish: async (stale) => (stale() ? superseded(stale()) : { said: noneWritten(formats, why), project: null }) });
  if (useStore.getState().replay) return skip("a replay is under way and shows another design; save again once it ends");
  if (!state) return skip("the design changed while it was saved; save again");
  if (state.rolledBack) return skip(ROLLED_BACK);
  if (!state.bodies.length) return null;
  if (!handle) return skip("the design was downloaded, not saved to a file this page can write beside");
  if (!io.pickFolder || !io.holds || !io.writeIn) return skip("this browser gives a page no folder to write in (Chromium-based browsers do)");
  if (!granted) return skip(`no folder was chosen (choose the design's folder with ${CHOOSE_FOLDER})`);
  const { folder, name: folderName } = granted;
  try {
    if (!(await io.holds(folder, handle))) return skip(`the chosen folder, ${folderName}, does not contain ${name} (choose its folder with ${CHOOSE_FOLDER})`);
  } catch (e) {
    return skip(errorText(e));
  }
  let made: AlsoExportFile[];
  try {
    made = await makeAlsoExports(formats, name, state, storeReader());
  } catch (e) {
    return skip(errorText(e));
  }
  const writeIn = io.writeIn;
  return {
    async finish(stale, rewrite) {
      const written: AlsoExportFile[] = [];
      const failed: string[] = [];
      for (const f of made) {
        if ("error" in f) {
          failed.push(`${LABEL[f.format]} was not written to ${f.name}: ${f.error}`);
          continue;
        }
        // Older files than the design a later Save wrote are never put beside it.
        const why = await inTurn(async () => {
          const why = stale();
          if (why) return why;
          try {
            await writeIn(folder, f.name, f.bytes);
            written.push(f);
          } catch (e) {
            failed.push(`${LABEL[f.format]} was not written to ${f.name}: ${errorText(e)}`);
          }
          return null;
        });
        if (why) return superseded(why);
      }
      const names = written.map((f) => f.name).join(", ");
      const said = (first: string, error = false): AlsoSaid => ({ text: [first, ...failed].filter(Boolean).join("; "), error: error || failed.length > 0 });
      if (!written.length) return { said: said(""), project: null };
      const recorded = recordAlsoExports(project, written, state, (n) => n, new Date().toISOString());
      const records = recorded.warnings.length === written.length ? null : recorded.project;
      failed.unshift(...recorded.warnings);
      if (!records) return { said: said(`also exported ${names}`), project: null };
      // The design file again with the records, unless a later Save has written a newer design meanwhile.
      let done: Superseded | boolean;
      try {
        done = await inTurn(async () => stale() ?? (await rewrite(records)));
      } catch (e) {
        return { said: said(`also exported ${names}; their export records were not written, the design file could not take them (${errorText(e)})`, true), project: null };
      }
      if (done === "opened") return superseded(done);
      if (done === "later") return { said: said(`also exported ${names}; their export records are left out, a later Save wrote the design`), project: null };
      if (!done) return { said: said(`also exported ${names}; their export records were not written, the design file's write was cancelled`, true), project: null };
      return { said: said(`also exported ${names} (with export records)`), project: records };
    },
  };
}
