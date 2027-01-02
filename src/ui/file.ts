// File › New Design, Open… and Save (docs/plans/2026-11-18-construction-replay.md step 1). Save writes the project file
// (src/project/container.ts): the log the runtime holds, with every other file the opened project carried written back.
// Open reads a project file or a bare log (a JSON Lines file whose line 1 is the log header) and replaces the design
// once the runtime has replayed it; a refused file leaves the design as it was. Where the browser lets a page keep a
// file (the File System Access API), Save writes the same file again; elsewhere it downloads a copy.

import { isSolidcraftFile, SOLIDCRAFT_EXTENSIONS } from "../solidcraftImport/file";
import { projectOf, summaryOf } from "../solidcraftImport/report";
import type { SolidcraftReport } from "../solidcraftImport/convert";
import { closeImportReport, showImportReport } from "./importReport";
import { assetsOf, newProject, PROJECT_EXTENSION, ProjectBoundsError, readDesignFile, sessionsOf, writeProject, type DesignRead, type Project, type ReadBounds } from "../project/container";
import { applyAutoPreview } from "../project/screenshots";
import type { WorkerWrite } from "../project/worker";
import { getStorageHooks } from "./dialogs/storageState";
import { endTool } from "./sketch/tools";
import { startReplay, stopReplay } from "./replay";
import { dropVoice, settleVoice, voiceBusy } from "./voice";
import { logIdOf, recorder } from "./track";
import { onDesignLeft, openRevision, REPLAYING, UNTITLED, unsaved, useStore, type DocFile } from "./store";
import { addEvidence, EVIDENCE_INDEX, type EvidenceFile } from "../project/evidence";
import { errorText } from "../util/error";
import { isUnmet, type RequirementRow } from "../ops/requirements";
import { grantFolder, inTurn, prepareAlsoSave, type AlsoSaid, type FolderIO } from "./alsoExport";
import { alsoExportOf } from "../ops/metadata";
import { markSavedHandles, noticeLinksOnOpen, pruneLinkHandles } from "./links";
import { askInPage } from "./ask";
import { reloadOnHotUpdate } from "./hot";

/** A file the user picked: its name, its bytes, and the handle Save may write back to. */
export interface PickedFile {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly handle?: unknown;
}

/** The kind of file a picker asks for (Insert SVG's drawings); without one it asks for a design. */
export interface FileAccept {
  readonly description: string;
  readonly mime: string;
  readonly extensions: readonly string[];
}

/** The browser's part, replaceable in tests. Also save as writes beside the design through `pickFolder`, `holds` and
 *  `writeIn` (src/ui/alsoExport.ts); without them it writes none. */
export interface FileIO extends FolderIO {
  /** Asks for a file to open (a design, or the kind `accept` names); null when the user cancels. */
  pick(accept?: FileAccept): Promise<PickedFile | null>;
  /** Asks for a file and what lies beside it, several picked at once (a glTF with its .bin and images); null when the user
   *  cancels. Without it, `pick` is asked for the one. */
  pickMany?(accept: FileAccept): Promise<readonly PickedFile[] | null>;
  /** Asks for a folder and reads the files in it and below that have one of the names (each a file's name without its
   *  folder, lower case), by their paths below it; null when the user cancels. */
  filesIn?(names: ReadonlySet<string>): Promise<Readonly<Record<string, Uint8Array>> | null>;
  /** Writes `bytes` to `handle`, or asks where (Save As, or no handle yet); the name and handle written, or null when
   *  the user cancels. `type`: the kind of file the picker offers (an export's), default a NuoCAD project. */
  save(suggestedName: string, bytes: Uint8Array, handle: unknown, type?: FileAccept): Promise<{ name: string; handle: unknown } | null>;
  /** Asks the user to confirm: dropping unsaved changes, or an export while requirements are not met. */
  confirm(text: string): boolean;
  /** Asks the user for a line of text (why a requirement not met is removed); null when they cancel. Without it, the
   *  answer is null. */
  ask?(text: string): string | null | Promise<string | null>;
  /** Reads a picked file's design (readDesignFile) somewhere that does not freeze the page; without it, Open reads on
   *  the page itself. */
  read?(bytes: Uint8Array, bounds?: ReadBounds): Promise<DesignRead>;
  /** Writes a project file's bytes (writeProject, the same bytes) somewhere that does not freeze the page, throwing its
   *  ProjectBoundsError; without it, Save writes on the page itself. */
  write?(project: Project): Promise<Uint8Array>;
}

/** The STEP files Insert STEP, Relink… and Export STEP pick and save (ISO 10303-21's media type). */
/** A design file to link: a project directory or a solidcraft file is opened, not linked. */
export const DESIGN_FILES: FileAccept = { description: "NuoCAD design", mime: "application/octet-stream", extensions: [".nuocad", ".jsonl"] };
export const STEP_FILES: FileAccept = { description: "STEP file", mime: "model/step", extensions: [".step", ".stp"] };

/** The tests' stand-in, or null: then the browser's, and the storage dialogs open for Save As… and Open…. */
let io: FileIO | null = null;
let browser: FileIO | null = null;

/** Asks the person for a line of text; null when they cancel (or nothing can ask). */
export async function askUser(text: string): Promise<string | null> {
  return (await fileIO().ask?.(text)) ?? null;
}

/** Asks the person a yes or no question. */
export const confirmUser = (text: string): boolean => fileIO().confirm(text);

/** Asks the person whether to export although requirements are not met (the plan's Q3): true to go ahead. */
export function confirmUnmet(what: string, unmet: readonly RequirementRow[]): boolean {
  const lines = unmet.slice(0, 8).map((r) => `• ${r.prose}: ${r.status}${r.why ? ` (${r.why})` : ""}`);
  const more = unmet.length > 8 ? `\n…and ${unmet.length - 8} more` : "";
  return fileIO().confirm(`${what}: ${unmet.length === 1 ? "a requirement is" : `${unmet.length} requirements are`} not met:\n${lines.join("\n")}${more}\n\nExport anyway?`);
}

/** Asks whether to export although the history is rolled back, when it is: the file holds only what is shown. */
export function confirmRolledBack(what: string): boolean {
  const at = useStore.getState().snapshot?.state.rolledBack;
  return !at || fileIO().confirm(`${what}: the history is rolled back, so the file leaves out ${at.feature_count - at.position} of ${at.feature_count} features.\n\nExport what is shown?`);
}

/** Which design is open (AppState.designs): a Save that returns after another took its place must not name that one (two
 *  Saves of the same design leave it as it is). */
export const openNow = (): number => useStore.getState().designs;

// A voice note under way belongs to the design that closed, whoever opened the other one.
onDesignLeft(dropVoice);

/** Sets the browser IO (tests pass a stand-in). */
export function setFileIO(x: FileIO | null): void {
  io = x;
}

function fileIO(): FileIO {
  return io ?? (browser ??= browserIO());
}

/** A picked file's design, read where the IO reads it (the browser's: a worker). */
export function readPicked(bytes: Uint8Array, bounds?: ReadBounds): Promise<DesignRead> {
  const io = fileIO();
  return io.read ? io.read(bytes, bounds) : Promise.resolve(readDesignFile(bytes, bounds));
}

/** A picked file's design as readPicked gives it, a solidcraft file (`.sc`) converted by the runtime, with what became of
 *  it: the open design stays until the project is opened. */
async function readAnyDesign(file: PickedFile): Promise<{ readonly ok: false; readonly code: string; readonly what: string } | (Extract<DesignRead, { ok: true }> & { readonly report?: SolidcraftReport })> {
  if (!isSolidcraftFile(file.bytes)) return readPicked(file.bytes);
  useStore.getState().say(`Converting ${file.name} from solidcraft…`);
  const r = await useStore.getState().convertSolidcraft(file.bytes);
  return r.ok ? { ok: true, zip: false, project: projectOf(r), report: r.report } : { ok: false, code: "E_SOLIDCRAFT", what: r.error.what.replace(/^E_SOLIDCRAFT: /, "") };
}

/** A design's project file, written where the IO writes it (the browser's: a worker, as a STEP file deflates for
 *  seconds). Throws writeProject's ProjectBoundsError. */
export function writeOff(project: Project): Promise<Uint8Array> {
  const io = fileIO();
  return io.write ? io.write(project) : Promise.resolve().then(() => writeProject(project));
}

/** Asks for a file of the kind `accept` names (Insert SVG) to bring into the open design; null when the user cancels, or
 *  when another design was opened while the picker waited, which the status line says. */
export async function pickFile(accept: FileAccept): Promise<PickedFile | null> {
  const design = openNow();
  return ofDesign(design, await fileIO().pick(accept));
}

/** Asks for a file and those that belong to it (FileIO.pickMany); null as pickFile's. */
export async function pickFiles(accept: FileAccept): Promise<readonly PickedFile[] | null> {
  const design = openNow(), io = fileIO();
  if (io.pickMany) return ofDesign(design, await io.pickMany(accept));
  const one = ofDesign(design, await io.pick(accept));
  return one && [one];
}

/** What was picked for `design`, or null when another was opened meanwhile, which the status line says. */
function ofDesign<T>(design: number, picked: T | null): T | null {
  if (picked === null || design === openNow()) return picked;
  useStore.getState().say("The file was not brought in: another design was opened meanwhile", true);
  return null;
}

/** Asks for a folder and reads the named files in it (FileIO.filesIn); null when the user cancels or no folder can be
 *  asked for. */
export async function filesInFolder(names: ReadonlySet<string>): Promise<Readonly<Record<string, Uint8Array>> | null> {
  return (await fileIO().filesIn?.(names)) ?? null;
}

/** An export's file (an STL, a DXF), saved where the person picks (a download where the browser has no picker): the
 *  name written, or null when they cancel. */
export async function saveExport(suggestedName: string, bytes: Uint8Array, type: FileAccept): Promise<{ name: string; design: number } | null> {
  // The design the export is of: one opened while the picker waits must not get its record.
  const design = openNow();
  const written = await fileIO().save(suggestedName, bytes, null, type);
  return written ? { name: written.name, design } : null;
}

/** Keeps an export's evidence record with the open design (src/project/evidence.ts): the files it wrote, hashed, and the
 *  log revision it read. The record is the design's from now on and goes into its file at the next Save, as a voice note
 *  does. `design` is what saveExport answered: when another design was opened while the picker waited, none is added.
 *  Answers the record's id, or why none was added (the export itself stands). */
export function recordExport(command: string, params: Readonly<Record<string, unknown>>, rev: number, design: number, files: readonly EvidenceFile[], requirements: readonly RequirementRow[] = []): { id: string } | { error: string } {
  if (design !== openNow()) return { error: "another design was opened meanwhile, so no export record was added" };
  const doc = useStore.getState().doc;
  // The requirements at that revision, and those it went out with unmet (the person chose to export anyway).
  const unmet = requirements.filter((r) => isUnmet(r.status)).map((r) => r.step);
  const r = addEvidence(doc.project ?? newProject(""), { rev, at: new Date().toISOString(), command, params, files, ...(requirements.length ? { requirements } : {}), ...(unmet.length ? { requirements_unmet: unmet } : {}) });
  if (!r.ok) return { error: r.what };
  useStore.getState().setDoc({ ...doc, project: r.project, changed: true });
  return { id: r.record.id };
}

/** A design's name from its file name: the extension goes. */
export function designName(fileName: string): string {
  return fileName.replace(/\.(nuocad|jsonl|json|zip|sc|solidcraft)$/i, "") || "Untitled";
}

/** Counts the Saves started, in the order their design files are written (one at a time, `inTurn`). */
let saves = 0;
/** The latest Save (by `saves`) whose design file was written: an earlier Save must then not write its older design
 *  again (Also save as's second write) nor its older files beside it, nor put its own file name, handle and revision
 *  back on the design. A later Save cancelled, or still at its picker, has written nothing and stops none of that. */
let lastWritten = 0;

/** The order of the Saves that write elsewhere (src/ui/storage.ts), which is the same: a slow upload that ends after a
 *  later Save As… to a file must not move the design back. */
export const saveOrder = {
  next: (): number => ++saves,
  written: (seq: number): void => void (lastWritten = Math.max(lastWritten, seq)),
  /** Whether a Save started after `seq` has written the design. */
  passed: (seq: number): boolean => lastWritten > seq,
};

/** File > Save (Ctrl+S): the design back to where it was loaded from or last saved (its local file, or a
 *  StorageBackend such as GitHub); a design saved nowhere yet opens the Save dialog, as Save As… does. With a FileIO
 *  stand-in (tests) or no dialogs registered, the local file's Save. */
export async function saveCommand(): Promise<boolean> {
  const hooks = getStorageHooks();
  if (io !== null || !hooks || useStore.getState().doc.handle !== null) return saveDesign();
  const handled = await hooks.saveCurrent();
  if (handled !== null) return handled;
  hooks.openDialog("save");
  return false;
}

/** File > Save As… (Ctrl+Shift+S): the Save dialog (Browser Workspace, local file or folder, GitHub, Dropbox, …); with
 *  a FileIO stand-in (tests) or no dialogs registered, the local file picker. */
export async function saveAsCommand(): Promise<boolean> {
  const hooks = getStorageHooks();
  if (io !== null || !hooks) return saveDesign(true);
  hooks.openDialog("save");
  return false;
}

/** File > Open… (Ctrl+O): the Open Design dialog (LoadDialog.tsx); with a FileIO stand-in (tests) or no dialogs registered, the file picker. */
export async function loadCommand(): Promise<boolean> {
  const hooks = getStorageHooks();
  if (io !== null || !hooks) return openDesign();
  hooks.openDialog("load");
  return false;
}

/** Save (or Save As…, `as`): the design to its file (or its active StorageBackend when opened from one). `design`: the
 *  one a name and preview were given for (AppState.designs), when no other may be written under them. */
export async function saveDesign(as = false, override?: { readonly name?: string | undefined; readonly previewPng?: Uint8Array | null | undefined; readonly design?: number }): Promise<boolean> {
  // When saving directly (not Save As) in the real browser (no test FileIO stand-in) for a design loaded from a
  // StorageBackend (OPFS, GitHub, Dropbox, Google Drive, OneDrive, S3), save back to that backend.
  const hooks = getStorageHooks();
  if (!as && io === null && !override && useStore.getState().doc.handle === null && hooks) {
    const handled = await hooks.saveCurrent();
    if (handled !== null) return handled;
  }
  const seq = ++saves;
  const s = useStore.getState();
  const r = await s.fetchLog();
  if (!r.ok) return s.say(`Save: ${r.error.what}`, true), false;
  // The design the log is of: an Open or New Design queued before this Save has landed by now, so both name it.
  const design = openNow();
  if (override?.design !== undefined && override.design !== design) return s.say("Save: another design was opened meanwhile, so nothing was written", true), false;
  const doc = useStore.getState().doc;
  // The session track of this sitting goes in beside the log (sessions/<id>.jsonl); earlier sittings' stay as they were.
  const files = new Map(doc.project?.files ?? []);
  // The images the canvases show (assets/<sha256>.<ext>), beside the log.
  for (const [name, bytes] of Object.entries(r.assets ?? {})) files.set(name, bytes);
  const track = recorder.text(logIdOf(r.log).first);
  if (track) files.set(`sessions/${track.id}.jsonl`, new TextEncoder().encode(track.text));
  let project: Project = { ...(doc.project ?? newProject("")), log: r.log, files };
  // The linked files' handles this log names are kept for good from now on (src/ui/links.ts, pruning's rule 2): marked
  // before the write, as a cancelled Save only keeps more.
  await markSavedHandles(r.log);
  const previewPng = override ? override.previewPng : io === null ? await hooks?.freshPreview() : undefined;
  if (previewPng !== undefined) project = applyAutoPreview(project, previewPng);
  // Also save as (src/ui/alsoExport.ts): the design's formats, made at the state this Save writes.
  const snap = useStore.getState().snapshot?.state;
  const state = snap && snap.revision === r.revision ? snap : null;
  const formats = alsoExportOf(state?.metadata ?? s.snapshot?.state.metadata ?? {});
  const currentIo = fileIO();
  const suggestedBase = override?.name?.trim() || doc.name;
  let written: { name: string; handle: unknown } | null;
  try {
    // The bytes are made before this Save's turn (a STEP file deflates for seconds), so no other Save's write waits on them.
    const bytes = await writeOff(project);
    written = await inTurn(async () => {
      const w = await currentIo.save(`${suggestedBase}${PROJECT_EXTENSION}`, bytes, as ? null : doc.handle);
      if (w) lastWritten = Math.max(lastWritten, seq);
      return w;
    });
  } catch (e) {
    return s.say(`Save: ${errorText(e)}`, true), false;
  }
  if (!written) return false; // cancelled
  // Also save as, once the design file is written (Save's click is spent on its picker or write permission, so nothing
  // here may ask for one): the exports go beside it and their records into it, written again through its handle. An Open
  // or New Design landing meanwhile puts its own design in the store, and a later Save that wrote a newer design has
  // the last word: either way nothing more of this Save is written.
  let alsoSaid: AlsoSaid | null = null;
  if (formats.length && openNow() === design) {
    const also = await prepareAlsoSave(currentIo, formats, written.name, written.handle, state, project);
    if (also) {
      const handle = written.handle;
      const name = written.name;
      const out = await also.finish(
        () => (openNow() !== design ? "opened" : lastWritten > seq ? "later" : null),
        async (p) => (await currentIo.save(name, await writeOff(p), handle)) !== null,
      );
      alsoSaid = out.said;
      if (out.project) project = out.project;
    }
  }
  // An Open or New Design that landed while the save waited (on its picker, a permission prompt) has its own file: the
  // saved design's name and handle must not be put on it, or the next Save writes it over this file.
  if (openNow() !== design) return s.say(`Saved ${written.name}; another design was opened meanwhile and keeps its own file`), true;
  // A later Save (a Save As… to another file, say) wrote the design while this one wrote its Also save as files: the
  // design keeps that Save's file, name and revision.
  if (lastWritten > seq) return s.say(alsoSaid?.text ? `Saved ${written.name}; ${alsoSaid.text}` : `Saved ${written.name}; a later Save wrote the design since`, alsoSaid?.error === true), true;
  // A voice note recorded or deleted while the file was written is kept, and still counts as unsaved.
  const latest = useStore.getState().doc.project;
  const meanwhile = latest !== doc.project && latest !== null;
  // Also save as's records, written into the file, stay with the design unless an export recorded one meanwhile (the
  // index then is that export's, and the next Save writes it without them).
  const index = latest?.files.get(EVIDENCE_INDEX) === doc.project?.files.get(EVIDENCE_INDEX) ? project.files.get(EVIDENCE_INDEX) : undefined;
  const kept: Project = meanwhile ? { ...latest, log: r.log, files: new Map([...latest.files, ...[...files].filter(([name]) => name.startsWith("sessions/")), ...(index ? [[EVIDENCE_INDEX, index] as const] : [])]) } : project;
  if (as) getStorageHooks()?.clearCurrent();
  useStore.getState().setDoc({ name: designName(written.name), savedRevision: r.revision, project: kept, handle: written.handle, ...(meanwhile ? { changed: true } : {}) });
  // The track goes with the file wherever it is shared: Save says so (Save a Copy Without Sessions… leaves it out).
  const said = track ? `Saved ${written.name} (with this sitting's session: the view, picks and dialogs)` : `Saved ${written.name}`;
  s.say(alsoSaid?.text ? `${said}; ${alsoSaid.text}` : said, alsoSaid?.error === true);
  return true;
}

/** File > Choose Folder for Also Save As…: the folder Also save as writes the design's exports in, granted in a click of
 *  its own (a browser lets one click open one picker, and Save's is spent on the design file). It must hold the design
 *  file when the design has one; a design not saved yet takes it as it is, and its Save checks it then. */
export async function chooseAlsoSaveFolder(): Promise<boolean> {
  const s = useStore.getState();
  const io = fileIO();
  if (!io.pickFolder || !io.holds) return s.say("Export on save: this browser does not let a page write into a folder (Chromium-based browsers do)", true), false;
  const handle = s.doc.handle;
  let r: { folder: unknown; name: string } | null;
  try {
    r = await io.pickFolder(handle);
    if (r && handle && !(await io.holds(r.folder, handle))) {
      const own = (handle as { name?: unknown }).name;
      return s.say(`Export on save: ${r.name} does not contain ${typeof own === "string" ? own : "the design file"}; choose the folder it is saved in`, true), false;
    }
  } catch (e) {
    return s.say(`Export on save: ${errorText(e)}`, true), false;
  }
  if (!r) return false; // cancelled
  grantFolder(r.folder, r.name);
  s.say(`Each Save now also exports into ${r.name}, while this page is open`);
  return true;
}

/** Save a Copy Without Sessions…: the design as a new file without any session track, for sharing. The open design
 *  keeps its own file, tracks included; the copy is not the file it is saved to. */
export async function saveCopyWithoutSessions(): Promise<boolean> {
  const s = useStore.getState();
  const r = await s.fetchLog();
  if (!r.ok) return s.say(`Save a Copy: ${r.error.what}`, true), false;
  const doc = useStore.getState().doc;
  const files = new Map([...(doc.project?.files ?? [])].filter(([name]) => !name.startsWith("sessions/")));
  for (const [name, bytes] of Object.entries(r.assets ?? {})) files.set(name, bytes);
  const project: Project = { ...(doc.project ?? newProject("")), log: r.log, files };
  await markSavedHandles(r.log);
  let written: { name: string; handle: unknown } | null;
  try {
    written = await fileIO().save(`${doc.name} (without sessions)${PROJECT_EXTENSION}`, await writeOff(project), null);
  } catch (e) {
    return s.say(`Save a Copy: ${errorText(e)}`, true), false;
  }
  if (!written) return false; // cancelled
  s.say(`Saved a copy as ${written.name}, without session tracks`);
  return true;
}

/** Open…: asks for a file, then opens it. */
export async function openDesign(): Promise<boolean> {
  if (useStore.getState().replay) return useStore.getState().say(`Open: ${REPLAYING}`, true), false;
  if (!(await dropChanges("Open"))) return false;
  const asked = openDocument();
  let picked: PickedFile | null;
  try {
    picked = await fileIO().pick();
  } catch (e) {
    return useStore.getState().say(`Open: ${errorText(e)}`, true), false;
  }
  return picked ? openFile(picked, asked) : false;
}

/** Opens a file handed over from outside the page (the desktop app's `.nuocad` files opened with it): asks first, as
 *  Open… does, when the design has unsaved changes. Save then asks where, as for a file without a handle. */
export async function openGiven(file: PickedFile): Promise<boolean> {
  if (useStore.getState().replay) return useStore.getState().say(`Open: ${REPLAYING}`, true), false;
  if (!(await dropChanges("Open"))) return false;
  return openFile({ name: file.name, bytes: file.bytes });
}

/** What is open, as openFile compares it. */
const openDocument = () => {
  const s = useStore.getState();
  return { revision: s.snapshot?.state.revision, doc: s.doc };
};

/** Opens a picked file: a project, a bare log, or a solidcraft design, which becomes a NuoCAD design without a file.
 *  `asked`: what was open when the caller asked about unsaved changes, so that a change made since, also while the file
 *  was picked, is asked about. */
export async function openFile(file: PickedFile, asked = openDocument()): Promise<boolean> {
  const s = useStore.getState();
  const read = await readAnyDesign(file);
  if (!read.ok) return s.say(`Open ${file.name}: ${read.code}: ${read.what}`, true), false;
  // The page stayed live while the file was read: a replay begun, an edit made or a voice note recorded meanwhile is not
  // dropped unasked. An edit still queued when the read answers counts too, so the revision is compared once the queue
  // has drained.
  await useStore.getState().settled();
  if (useStore.getState().replay) return s.say(`Open: ${REPLAYING}`, true), false;
  const now = openDocument(), changed = now.revision !== asked.revision || now.doc !== asked.doc || voiceBusy();
  if (changed && !(await dropChanges("Open"))) return false;
  endTool();
  // An agent's change that lands from here on refuses the open.
  const at = useStore.getState().snapshot;
  const r = await s.replaceDocument({ kind: "open", log: read.project.log, assets: assetsOf(read.project), ...(at?.document !== undefined ? { over: { document: at.document, revision: at.state.revision } } : {}) });
  if (!r.ok) return s.say(`Open ${file.name}: ${r.error.what}`, true), false;
  // A bare log is saved as a project under a new name: its handle names a log file, not a project.
  const handle = read.zip ? (file.handle ?? null) : null;
  useStore.getState().setDoc({ name: designName(file.name), savedRevision: useStore.getState().snapshot?.state.revision ?? 0, project: read.zip || read.report ? read.project : null, handle });
  recorder.start();
  if (read.report) showImportReport(file.name, read.report);
  else closeImportReport();
  s.say(`Opened ${file.name}${read.report ? `, ${summaryOf(read.report)}` : ""}${r.warnings.length ? ` (${r.warnings.join("; ")})` : ""}`);
  useStore.getState().requestFit();
  linksReplaced(read.project.log);
  return true;
}

/** Opens a project read from a design link (src/ui/openLink.ts) as an unsaved copy `name` with no file to write back to,
 *  so Save asks where; it counts as saved as it opens, so leaving it untouched asks nothing. The caller asked about
 *  unsaved changes: `asked` is what it asked about, and an edit, a voice note or an export record since is asked about here. The answer:
 *  the warnings of opening it, null when the person kept their changes, or why it was refused. `agent`: an agent opens it. */
export async function openLinked(project: Project, name: string, asked: { readonly design: number; readonly revision: number; readonly doc: DocFile }, agent = false): Promise<{ readonly warnings: readonly string[] } | { readonly error: string } | null> {
  await useStore.getState().settled();
  const s = useStore.getState();
  if (s.replay) return { error: REPLAYING };
  if ((s.designs !== asked.design || openRevision(s) !== asked.revision || s.doc !== asked.doc || voiceBusy()) && !(await dropChanges("Open"))) return null;
  endTool();
  const r = await s.replaceDocument({ kind: "open", log: project.log, assets: assetsOf(project) }, agent);
  if (!r.ok) return { error: r.error.what };
  useStore.getState().setDoc({ name, savedRevision: useStore.getState().snapshot?.state.revision ?? 0, project, handle: null });
  recorder.start();
  useStore.getState().requestFit();
  linksReplaced(project.log);
  return { warnings: r.warnings };
}

/** Another design in place of the open one (Open, Take over, New Design): its linked files looked at (src/ui/links.ts),
 *  a notice naming those changed, gone or not checked (none for a design without links); nothing is read in. The
 *  handles kept for the design that closed and never saved go (pruning's rules 3 and 4). */
export function linksReplaced(log: string): void {
  void noticeLinksOnOpen();
  void pruneLinkHandles(log);
}


/** Watch Recording…: asks for a project or log file and replays it without replacing the open design. */
export async function watchRecording(): Promise<boolean> {
  let picked: PickedFile | null;
  try {
    picked = await fileIO().pick();
  } catch (e) {
    return useStore.getState().say(`Watch Recording: ${errorText(e)}`, true), false;
  }
  if (!picked) return false;
  const read = await readAnyDesign(picked);
  if (!read.ok) return useStore.getState().say(`Watch Recording ${picked.name}: ${read.code}: ${read.what}`, true), false;
  const playing = await startReplay({ text: read.project.log, source: picked.name, tracks: [...sessionsOf(read.project).values()], project: read.project });
  if (playing && read.report) showImportReport(picked.name, read.report);
  return playing;
}

/** Take over (src/ui/demos.ts): the watched project, already cut at the step shown (src/project/handover.ts), replaces the
 *  open design as an unsaved design `name` with no file to write back to, so Save asks where. It counts as saved as it
 *  opens: leaving it untouched asks nothing. The replay ends only once the person agreed to drop their changes; a
 *  refusal leaves it running where it was. The answer: the warnings of opening it (a canvas image the file lacks), or null
 *  when it did not open. Open Demo Design (src/ui/demos.ts openDemoDesign) opens a whole demo the same way, named `action` in what it
 *  asks and says. */
export async function openHandedOver(project: Project, name: string, action = "Take over"): Promise<readonly string[] | null> {
  if (!(await dropChanges(action))) return null;
  await stopReplay();
  endTool();
  const s = useStore.getState();
  const r = await s.replaceDocument({ kind: "open", log: project.log, assets: assetsOf(project) });
  if (!r.ok) return s.say(`${action}: ${r.error.what}`, true), null;
  useStore.getState().setDoc({ name, savedRevision: useStore.getState().snapshot?.state.revision ?? 0, project, handle: null });
  recorder.start();
  linksReplaced(project.log);
  return r.warnings;
}

/** New Design: an empty design in place of this one. */
export async function newDesign(): Promise<boolean> {
  if (useStore.getState().replay) return useStore.getState().say(`New Design: ${REPLAYING}`, true), false;
  if (!(await dropChanges("New Design"))) return false;
  endTool();
  const s = useStore.getState();
  const r = await s.replaceDocument({ kind: "new" });
  if (!r.ok) return s.say(`New Design: ${r.error.what}`, true), false;
  useStore.getState().setDoc(UNTITLED);
  recorder.start();
  linksReplaced("");
  return true;
}

/** Whether the design may be replaced: nothing unsaved, or the user agrees to drop it. Asked once the edits already queued
 *  have landed and a voice note under way is part of the design, so an edit or a note still on its way is counted. */
export async function dropChanges(what: string): Promise<boolean> {
  await useStore.getState().settled();
  await settleVoice();
  const s = useStore.getState();
  if (!unsaved(s)) return true;
  return fileIO().confirm(`${what}: the changes to ${s.doc.name} since it was last saved will be lost. Continue?`);
}

/** The File System Access API where the browser has it (Chromium), else a file input and a download. */
interface FsHandle {
  readonly name: string;
  getFile(): Promise<{ arrayBuffer(): Promise<ArrayBuffer> }>;
  createWritable(): Promise<{ write(data: Uint8Array): Promise<void>; close(): Promise<void>; abort(): Promise<void> }>;
}
interface FsFolder {
  readonly name: string;
  resolve(h: FsHandle): Promise<string[] | null>;
  getFileHandle(name: string, o: { create: boolean }): Promise<FsHandle>;
}
type FsWindow = {
  showOpenFilePicker?: (o: unknown) => Promise<FsHandle[]>;
  showSaveFilePicker?: (o: unknown) => Promise<FsHandle>;
  showDirectoryPicker?: (o: unknown) => Promise<FsFolder>;
};
const TYPES = [{ description: "NuoCAD project", accept: { "application/zip": [PROJECT_EXTENSION] } }];

function aborted(e: unknown): boolean {
  return e instanceof Error && e.name === "AbortError";
}

const bytesOf = async (f: File): Promise<Uint8Array> => new Uint8Array(await f.arrayBuffer());

/** The files a file input set up by `how` gives; null when the person cancels. */
function chosen(how: (input: HTMLInputElement) => unknown): Promise<File[] | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    how(input);
    input.onchange = () => resolve([...(input.files ?? [])]);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

function browserIO(): FileIO {
  const w = globalThis as unknown as FsWindow;
  return {
    async pick(accept) {
      if (w.showOpenFilePicker) {
        try {
          const types = accept ? [{ description: accept.description, accept: { [accept.mime]: [...accept.extensions] } }] : [...TYPES, { description: "NuoCAD log", accept: { "application/jsonl": [".jsonl"] } }, { description: "solidcraft design", accept: { "application/x-solidcraft": SOLIDCRAFT_EXTENSIONS.map((x) => `.${x}`) } }];
          const [h] = await w.showOpenFilePicker({ types });
          if (!h) return null;
          const f = await h.getFile();
          return { name: h.name, bytes: new Uint8Array(await f.arrayBuffer()), handle: h };
        } catch (e) {
          if (aborted(e)) return null;
          throw e;
        }
      }
      const f = (await chosen((input) => (input.accept = accept ? accept.extensions.join(",") : [PROJECT_EXTENSION, ".jsonl", ".zip", ...SOLIDCRAFT_EXTENSIONS.map((x) => `.${x}`)].join(","))))?.[0];
      return f ? { name: f.name, bytes: await bytesOf(f) } : null;
    },
    async pickMany(accept) {
      const files = await chosen((input) => {
        input.multiple = true;
        input.accept = accept.extensions.join(",");
      });
      return files?.length ? Promise.all(files.map(async (f) => ({ name: f.name, bytes: await bytesOf(f) }))) : null;
    },
    async filesIn(names) {
      const files = await chosen((input) => (input.webkitdirectory = true));
      if (!files) return null;
      const out: Record<string, Uint8Array> = {};
      // The path starts with the folder's own name, which the file naming these does not know.
      for (const f of files) if (names.has(f.name.toLowerCase())) out[f.webkitRelativePath.split("/").slice(1).join("/") || f.name] = await bytesOf(f);
      return out;
    },
    async save(suggestedName, bytes, handle, type) {
      if (w.showSaveFilePicker) {
        try {
          const types = type ? [{ description: type.description, accept: { [type.mime]: [...type.extensions] } }] : TYPES;
          const h = (handle as FsHandle | null) ?? (await w.showSaveFilePicker({ suggestedName, types }));
          if (SOLIDCRAFT_EXTENSIONS.some((x) => h.name.toLowerCase().endsWith(`.${x}`))) throw new Error(`${h.name} is a solidcraft design, which NuoCAD does not write: choose another name`);
          const out = await h.createWritable();
          await out.write(bytes);
          await out.close();
          return { name: h.name, handle: h };
        } catch (e) {
          if (aborted(e)) return null;
          throw e;
        }
      }
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: type?.mime ?? "application/zip" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = suggestedName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      return { name: suggestedName, handle: null };
    },
    // Also save as: the folder File > Choose Folder for Also Save As… grants, which each Save checks holds the design file
    // (FileSystemDirectoryHandle.resolve).
    ...(w.showDirectoryPicker
      ? {
          async pickFolder(near: unknown) {
            try {
              const folder = await w.showDirectoryPicker!({ id: "nuocad-design-folder", mode: "readwrite", ...(near ? { startIn: near } : {}) });
              return { folder, name: folder.name };
            } catch (e) {
              if (aborted(e)) return null;
              throw e;
            }
          },
          async holds(folder: unknown, design: unknown) {
            return (await (folder as FsFolder).resolve(design as FsHandle))?.length === 1;
          },
          async writeIn(folder: unknown, name: string, bytes: Uint8Array) {
            const h = await (folder as FsFolder).getFileHandle(name, { create: true });
            const out = await h.createWritable();
            try {
              await out.write(bytes);
              await out.close();
            } catch (e) {
              // An abandoned stream keeps the browser's swap file and lock until it is collected.
              await out.abort().catch(() => undefined);
              throw e;
            }
          },
        }
      : {}),
    confirm(text) {
      return globalThis.confirm(text);
    },
    // In a window of the page's own: the desktop edition has no prompt() (Electron does not offer it).
    ask: askInPage,
    read(bytes, bounds) {
      // The bytes are copied, not transferred: a worker that fails to load leaves them here to read on the page.
      return inWorker({ read: bytes, bounds }, (r) => r as DesignRead, () => readDesignFile(bytes, bounds));
    },
    async write(project) {
      // The project is copied too, for the same reason; the bytes written come back handed over.
      const r = await inWorker<WorkerWrite | Uint8Array>({ write: project }, (m) => m as WorkerWrite, () => writeProject(project));
      if (r instanceof Uint8Array) return r;
      if (!r.ok) throw new ProjectBoundsError(r.bounds);
      return r.bytes;
    },
  };
}

/** Sends `message` to a project worker (src/project/worker.ts) and answers what it posts back, read by `answer`; the
 *  worker ends once it has answered. Where the page may not start one (a CSP without worker-src throws here), the
 *  message cannot be sent (a project too large to copy throws a DataCloneError), the worker does not load, or its
 *  answer cannot be deserialized, `onPage` does the work on the page instead (and what it throws, the answer throws). */
function inWorker<T>(message: unknown, answer: (data: unknown) => T, onPage: () => T): Promise<T> {
  return new Promise((resolve, reject) => {
    const here = () => {
      try {
        resolve(onPage());
      } catch (e) {
        reject(e);
      }
    };
    let worker: Worker;
    try {
      worker = new Worker(new URL("../project/worker.ts", import.meta.url), { type: "module" });
    } catch {
      return here();
    }
    const done = (then: () => void) => {
      worker.terminate();
      then();
    };
    worker.onmessage = (e: MessageEvent) => done(() => resolve(answer(e.data)));
    // An answer that cannot be deserialized would otherwise leave Open or Save waiting for good.
    worker.onerror = worker.onmessageerror = () => done(here);
    try {
      worker.postMessage(message);
    } catch {
      done(here);
    }
  });
}

// It subscribes at load: a hot update reloads the page rather than subscribing twice (hot.ts).
reloadOnHotUpdate(import.meta.hot);
