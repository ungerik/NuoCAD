// Also save as in the app (src/ui/alsoExport.ts, src/ui/file.ts saveDesign, the Design Properties checkboxes): a design
// whose properties tick STL or 3MF writes them beside its file at every Save, in the folder the person grants once with
// File > Choose Folder for Also Save As… (owner, 2026-12-20; its own click, since Save's opens the design's picker), with
// export records in the design file, written again through its handle; no folder chosen, a folder without the design, a
// browser without a folder picker, a download, or a requirement not met writes none and Save says why. A stand-in FileIO
// plays the browser.

import { afterEach, describe, expect, it, vi } from "vitest";
import { applyDesignProperties, alsoExportChange, appliedRecord, newDesignPropertiesDialog, staleFields, withAlso } from "../src/ui/designProperties.js";
import { resetFolders } from "../src/ui/alsoExport.js";
import { chooseAlsoSaveFolder, newDesign, saveDesign, setFileIO, type FileIO } from "../src/ui/file.js";
import { useStore } from "../src/ui/store.js";
import { appliedFields, FILE_MESSAGE } from "../src/ui/track.js";
import { evidenceOf, findEvidence } from "../src/project/evidence.js";
import { readProject } from "../src/project/container.js";
import { connected, mutated } from "./ui-support.js";

/** A block, "Block", saved as Bracket.nuocad through a handle (as Chromium's File System Access API gives one). */
async function block(also?: readonly string[]): Promise<void> {
  await connected();
  useStore.getState().setDoc({ name: "Bracket", savedRevision: 0, project: null, handle: DESIGN });
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "the block's sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the outline");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  await mutated({ op: "solid.extrude", params: { distance: 20, name: "Block" } }, "Block");
  if (also) await mutated({ op: "execute", id: "document.metadata.set", params: { key: "also_export", value: also } }, "also save as");
}

const DESIGN = { name: "Bracket.nuocad" };
const FOLDER = { folder: "the design's folder" };

const OTHER = { folder: "another folder" };

/** The stand-in browser: what Save wrote through the design's handle, what went into the folder, and how often a folder
 *  was asked for. `pick` answers the folder picker; only FOLDER holds the design file. */
function browser(pick: Awaited<ReturnType<NonNullable<FileIO["pickFolder"]>>> | "none" = { folder: FOLDER, name: "Parts" }) {
  const designs: Uint8Array[] = [];
  const folder = new Map<string, Uint8Array>();
  let asked = 0;
  const io: FileIO = {
    pick: async () => null,
    save: async (name, bytes, handle) => (designs.push(bytes), { name: handle ? (handle as { name: string }).name : name, handle: handle ?? DESIGN }),
    confirm: () => true,
    ...(pick === "none"
      ? {}
      : {
          pickFolder: async () => (asked++, pick),
          holds: async (f: unknown, design: unknown) => f === FOLDER && design === DESIGN,
          writeIn: async (f: unknown, name: string, bytes: Uint8Array) => (expect(f).toBe(FOLDER), void folder.set(name, bytes)),
        }),
  };
  setFileIO(io);
  return { designs, folder, asked: () => asked, io };
}

const said = () => useStore.getState().status;

/** The last design file Save wrote, read back. */
function lastSaved(designs: readonly Uint8Array[]) {
  const r = readProject(designs.at(-1)!);
  if (!r.ok) throw new Error(r.error.what);
  return r.project;
}

afterEach(() => {
  setFileIO(null);
  resetFolders();
});

describe("Also save as in the app", () => {
  // The folder is granted once from the File menu; every Save then writes Bracket.stl and Bracket.3mf into it, and the
  // design file, written again through its handle, holds a record of each (so the design is not unsaved again right
  // after). Save itself never asks for a folder: a browser lets one click open one picker.
  it("writes the ticked formats beside the design, in the folder chosen once", async () => {
    await block(["3mf", "stl"]);
    const b = browser();
    expect(await chooseAlsoSaveFolder()).toBe(true);
    expect(said()?.text).toBe("Each Save now also exports into Parts, while this page is open");
    expect(await saveDesign()).toBe(true);
    expect([...b.folder.keys()]).toEqual(["Bracket.stl", "Bracket.3mf"]);
    expect(b.designs).toHaveLength(2);
    const project = lastSaved(b.designs);
    expect(evidenceOf(project).records.map((r) => [r.command, r.files[0]!.name, r.params["format"]])).toEqual([
      ["file.save_mesh", "Bracket.stl", "stl"],
      ["file.save_mesh", "Bracket.3mf", "3mf"],
    ]);
    expect(findEvidence(project, b.folder.get("Bracket.stl")!)).toHaveLength(1);
    expect(said()?.text).toContain("also exported Bracket.stl, Bracket.3mf");
    expect(useStore.getState().doc.changed).toBeFalsy();

    await mutated({ op: "amend", stepId: useStore.getState().snapshot!.state.steps[3]!.stepId, params: { distance: 25 } }, "taller");
    expect(await saveDesign()).toBe(true);
    expect(b.asked()).toBe(1);
    expect(evidenceOf(lastSaved(b.designs)).records).toHaveLength(4);
  });

  // Value: protects=the app writes Also save as STEP beside the design through the store's reads, with its record; fails_when=the step format's export read or its bytes break in the app; why_new=the newest commit adds STEP and the app's tests ticked only STL and 3MF; seam=none; no_claim=browserIO's folder writes
  // A design that ticks STEP gets Bracket.step beside Bracket.nuocad at Save, the product named after the file, and the
  // design file written again holds its record.
  it("writes a STEP file beside the design", async () => {
    await block(["step"]);
    const b = browser();
    expect(await chooseAlsoSaveFolder()).toBe(true);
    expect(await saveDesign()).toBe(true);
    expect([...b.folder.keys()]).toEqual(["Bracket.step"]);
    const text = new TextDecoder().decode(b.folder.get("Bracket.step")!);
    expect(text).toMatch(/^ISO-10303-21;/);
    expect(text).toContain("FILE_NAME('Bracket.step'");
    const project = lastSaved(b.designs);
    expect(evidenceOf(project).records.map((r) => [r.command, r.files[0]!.name, r.params])).toEqual([["file.export_step", "Bracket.step", { name: "Bracket", path: "Bracket.step" }]]);
    expect(findEvidence(project, b.folder.get("Bracket.step")!)).toHaveLength(1);
    expect(said()).toMatchObject({ text: expect.stringContaining("also exported Bracket.step (with export records)"), error: false });
  });

  // Save As into the chosen folder: the file is known only after its picker, and the folder still holds it.
  it("writes them after a Save As into the folder chosen", async () => {
    await block(["stl"]);
    useStore.getState().setDoc({ ...useStore.getState().doc, handle: null });
    const b = browser();
    expect(await chooseAlsoSaveFolder()).toBe(true);
    expect(await saveDesign(true)).toBe(true);
    expect([...b.folder.keys()]).toEqual(["Bracket.stl"]);
    expect(b.designs).toHaveLength(2);
    expect(evidenceOf(lastSaved(b.designs)).records).toHaveLength(1);
  });

  // None written, each with its reason on the status line, the design saved all the same: no folder picker (Firefox,
  // Safari), no folder chosen, a folder that does not hold the design, and a requirement not met (owner, 2026-12-20:
  // skipped, an explicit export takes the confirm).
  it("writes none where it cannot, saying why", async () => {
    await block(["stl"]);
    let b = browser("none");
    expect(await chooseAlsoSaveFolder()).toBe(false);
    expect(await saveDesign()).toBe(true);
    expect(said()).toMatchObject({ text: expect.stringContaining("Export on save: STL not written, this browser gives a page no folder"), error: true });
    expect(b.designs).toHaveLength(1);
    expect(evidenceOf(lastSaved(b.designs)).records).toEqual([]);

    b = browser();
    expect(await saveDesign()).toBe(true);
    expect(said()?.text).toContain("no folder was chosen (choose the design's folder with File > Choose Folder for Export on Save…");
    expect(b.asked()).toBe(0);

    b = browser({ folder: OTHER, name: "Downloads" });
    expect(await chooseAlsoSaveFolder()).toBe(false);
    expect(said()).toMatchObject({ text: "Export on save: Downloads does not contain Bracket.nuocad; choose the folder it is saved in", error: true });
    expect(await saveDesign()).toBe(true);
    expect(said()?.text).toContain("no folder was chosen");
    expect(b.folder.size).toBe(0);

    b = browser();
    expect(await chooseAlsoSaveFolder()).toBe(true);
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "C's sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [30, 25], p1: [38, 45] } }, "into the block");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 5, name: "C" } }, "C");
    await mutated({ op: "execute", id: "requirement.no_overlap", params: { prose: "C sits beside the block", a: "Block", b: "C" } }, "no overlap");
    expect(await saveDesign()).toBe(true);
    expect(b.folder.size).toBe(0);
    expect(said()).toMatchObject({ text: expect.stringContaining("STL was not written to Bracket.stl: file.save_mesh is not available: requirements_not_met"), error: true });
  });

  // Value: protects=Save stays done and says which Also save as file failed: a write refused, records not written back or cancelled, a download, a folder check that throws; fails_when=an error throws or is silent; why_new=failure branches untested; seam=none; no_claim=browserIO
  // What goes wrong after the design file is written never undoes the Save; the status line says what and is an error:
  // one file the folder refuses (the other is written and only its record kept), the design file refusing or cancelling
  // the second write that carries the records (the files stay, without records), a design downloaded rather than saved
  // through a handle, and a folder whose check throws.
  it("keeps the save and says why when a file or its records cannot be written", async () => {
    await block(["stl", "3mf"]);
    // The stand-in browser with one part swapped for a failing one.
    const failing = (over: Partial<FileIO>) => {
      const b = browser();
      setFileIO({ ...b.io, ...over });
      return b;
    };
    let b = failing({ writeIn: async (_f, name, bytes) => {
      if (name.endsWith(".3mf")) throw new Error("disk full");
      b.folder.set(name, bytes);
    } });
    expect(await chooseAlsoSaveFolder()).toBe(true);
    expect(await saveDesign()).toBe(true);
    expect([...b.folder.keys()]).toEqual(["Bracket.stl"]);
    expect(said()).toEqual(expect.objectContaining({ text: expect.stringContaining("also exported Bracket.stl (with export records); 3MF was not written to Bracket.3mf: disk full"), error: true }));
    // Only the file written has a record: a record names a file that exists.
    expect(evidenceOf(lastSaved(b.designs)).records.map((r) => r.files[0]!.name)).toEqual(["Bracket.stl"]);
    expect(useStore.getState().doc.changed).toBeFalsy();

    let saves = 0;
    b = failing({ save: async (name, bytes, handle) => {
      if (++saves === 2) throw new Error("the file is locked");
      b.designs.push(bytes);
      return { name: handle ? (handle as { name: string }).name : name, handle: handle ?? DESIGN };
    } });
    expect(await saveDesign()).toBe(true);
    expect(said()).toEqual(expect.objectContaining({ text: expect.stringContaining("also exported Bracket.stl, Bracket.3mf; their export records were not written, the design file could not take them (the file is locked)"), error: true }));
    expect([...b.folder.keys()]).toEqual(["Bracket.stl", "Bracket.3mf"]);
    expect(b.designs).toHaveLength(1);

    // The second write cancelled (a write-permission prompt declined): the files are there, their records are not.
    b = failing({ save: async (name, bytes, handle) => {
      if (++saves === 4) return null;
      b.designs.push(bytes);
      return { name: handle ? (handle as { name: string }).name : name, handle: handle ?? DESIGN };
    } });
    expect(await saveDesign()).toBe(true);
    expect(said()).toEqual(expect.objectContaining({ text: expect.stringContaining("their export records were not written, the design file's write was cancelled"), error: true }));
    expect(b.designs).toHaveLength(1);

    b = failing({ save: async (name, bytes) => (b.designs.push(bytes), { name, handle: null }) });
    expect(await saveDesign()).toBe(true);
    expect(said()).toEqual(expect.objectContaining({ text: expect.stringContaining("Export on save: STL, 3MF not written, the design was downloaded"), error: true }));
    expect(b.folder.size).toBe(0);

    b = failing({ holds: async () => { throw new Error("the folder is gone"); } });
    expect(await saveDesign()).toBe(true);
    expect(said()).toEqual(expect.objectContaining({ text: expect.stringContaining("Export on save: STL, 3MF not written, the folder is gone"), error: true }));
    expect(b.folder.size).toBe(0);
  });

  // A folder chosen before the design is saved (no file yet), then a Save As somewhere else: the folder does not hold the
  // file, and Save says so.
  it("names a chosen folder that does not hold the design", async () => {
    await block(["stl"]);
    useStore.getState().setDoc({ ...useStore.getState().doc, handle: null });
    const b = browser({ folder: OTHER, name: "Downloads" });
    expect(await chooseAlsoSaveFolder()).toBe(true);
    expect(await saveDesign(true)).toBe(true);
    expect(said()).toMatchObject({ text: expect.stringContaining("the chosen folder, Downloads, does not contain Bracket.nuocad"), error: true });
    expect(b.folder.size).toBe(0);
    expect(b.designs).toHaveLength(1);
  });

  // New Design landing while Save makes the files (here: during the folder check) puts another design in the store, and
  // one built to the same revision passes the exports' revision check: its exports must not go beside the saved file,
  // nor its records into it. Save says the other design keeps its own file.
  it("writes none when another design is opened while they are made", async () => {
    await block(["stl"]);
    const b = browser();
    expect(await chooseAlsoSaveFolder()).toBe(true);
    const saved = useStore.getState().snapshot!.state.revision;
    setFileIO({ ...b.io, holds: async () => {
      await newDesign();
      await mutated({ op: "sketch.create", params: { plane: "XY" } }, "another sketch");
      await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, "a square");
      await mutated({ op: "sketch.finish", params: {} }, "done");
      await mutated({ op: "solid.extrude", params: { distance: 3, name: "Other" } }, "Other");
      await mutated({ op: "execute", id: "document.metadata.set", params: { key: "also_export", value: ["stl"] } }, "also save as");
      expect(useStore.getState().snapshot!.state.revision).toBe(saved);
      return true;
    } });
    expect(await saveDesign()).toBe(true);
    expect(b.folder.size).toBe(0);
    expect(b.designs).toHaveLength(1);
    expect(evidenceOf(lastSaved(b.designs)).records).toEqual([]);
    expect(said()?.text).toBe("Saved Bracket.nuocad; another design was opened meanwhile and keeps its own file");
  });

  // A second Save written while the first one makes its files (here: held once its export was read at the revision it
  // saved) puts the newer design in the file; the first must then not write its older design again with its records, nor its older files
  // beside it, which would leave the file one edit behind while the app says it is saved.
  it("leaves the files to a Save that wrote meanwhile", async () => {
    await block(["stl"]);
    const b = browser();
    expect(await chooseAlsoSaveFolder()).toBe(true);
    const read = useStore.getState().read;
    let release = () => {};
    let held = false;
    useStore.setState({ read: async (...args: Parameters<typeof read>) => {
      const r = await read(...args);
      if (!held && args[0] === "file.save_mesh") {
        held = true;
        await new Promise<void>((go) => (release = go));
      }
      return r;
    } });
    try {
      const first = saveDesign();
      await vi.waitFor(() => expect(held).toBe(true));
      await mutated({ op: "amend", stepId: useStore.getState().snapshot!.state.steps[3]!.stepId, params: { distance: 25 } }, "taller");
      const newer = useStore.getState().snapshot!.state.revision;
      expect(await saveDesign()).toBe(true);
      release();
      expect(await first).toBe(true);
      expect(evidenceOf(lastSaved(b.designs)).records.map((r) => r.rev)).toEqual([newer]);
      expect(findEvidence(lastSaved(b.designs), b.folder.get("Bracket.stl")!)).toHaveLength(1);
      expect(said()?.text).toContain("Export on save: skipped, the Save that followed this one exports the files");
    } finally {
      useStore.setState({ read });
    }
  });

  // A second Save started while the first makes its files, and cancelled at its picker, writes nothing: the first then
  // writes all its files and their records, as if the second had never been clicked.
  it("writes the files when a Save started meanwhile is cancelled", async () => {
    await block(["stl", "3mf"]);
    const b = browser();
    expect(await chooseAlsoSaveFolder()).toBe(true);
    const read = useStore.getState().read;
    let release = () => {};
    let held = false;
    useStore.setState({ read: async (...args: Parameters<typeof read>) => {
      const r = await read(...args);
      if (!held && args[0] === "file.save_mesh") {
        held = true;
        await new Promise<void>((go) => (release = go));
      }
      return r;
    } });
    try {
      const first = saveDesign();
      await vi.waitFor(() => expect(held).toBe(true));
      setFileIO({ ...b.io, save: async () => null });
      expect(await saveDesign(true)).toBe(false);
      setFileIO(b.io);
      release();
      expect(await first).toBe(true);
      expect([...b.folder.keys()]).toEqual(["Bracket.stl", "Bracket.3mf"]);
      expect(evidenceOf(lastSaved(b.designs)).records).toHaveLength(2);
      expect(said()?.text).toContain("also exported Bracket.stl, Bracket.3mf (with export records)");
    } finally {
      useStore.setState({ read });
    }
  });

  // A Save As… to another file, made while the first Save makes its files, has the last word: the design keeps the
  // second file's name, handle and revision once the first finishes, and the first writes no older files beside it.
  it("keeps the file a later Save As… wrote", async () => {
    await block(["stl"]);
    const b = browser();
    expect(await chooseAlsoSaveFolder()).toBe(true);
    const read = useStore.getState().read;
    let release = () => {};
    let held = false;
    useStore.setState({ read: async (...args: Parameters<typeof read>) => {
      const r = await read(...args);
      if (!held && args[0] === "file.save_mesh") {
        held = true;
        await new Promise<void>((go) => (release = go));
      }
      return r;
    } });
    const COPY = { name: "Copy.nuocad" };
    try {
      const first = saveDesign();
      await vi.waitFor(() => expect(held).toBe(true));
      await mutated({ op: "amend", stepId: useStore.getState().snapshot!.state.steps[3]!.stepId, params: { distance: 25 } }, "taller");
      const newer = useStore.getState().snapshot!.state.revision;
      setFileIO({ ...b.io, save: async (_name, bytes) => (b.designs.push(bytes), { name: COPY.name, handle: COPY }) });
      expect(await saveDesign(true)).toBe(true);
      setFileIO(b.io);
      release();
      expect(await first).toBe(true);
      const doc = useStore.getState().doc;
      expect([doc.name, doc.handle, doc.savedRevision]).toEqual(["Copy", COPY, newer]);
      expect(b.folder.size).toBe(0);
      expect(said()?.text).toContain("Export on save: skipped, the Save that followed this one exports the files");
    } finally {
      useStore.setState({ read });
    }
  });

  // A Save during a replay writes the design but no Also save as file: the store's reads show the replayed design then,
  // not the one saved. And a status line naming files and folders never goes into the session track (it travels with
  // the design file).
  it("writes none during a replay, and keeps its file messages out of the session track", async () => {
    await block(["stl"]);
    const b = browser();
    expect(await chooseAlsoSaveFolder()).toBe(true);
    useStore.setState({ replay: { source: null, histories: { everything: [], path: [] }, history: "everything", at: 0, playing: false, track: [], follow: false, docRevision: 0 } });
    try {
      expect(await saveDesign()).toBe(true);
    } finally {
      useStore.setState({ replay: null });
    }
    expect(b.folder.size).toBe(0);
    expect(said()).toMatchObject({ text: expect.stringContaining("Export on save: STL not written, a replay is under way"), error: true });
    expect(FILE_MESSAGE.test(said()!.text)).toBe(true);
    expect(FILE_MESSAGE.test("Export on save: Downloads does not contain Bracket.nuocad; choose the folder it is saved in")).toBe(true);
    // So do the storage dialogs' refusals, which name repositories, folders and designs.
    for (const text of ["Open: Bracket: not a log", "Open Folder: Secret: E_FORMAT", "Opened Bracket from GitHub", "GitHub: acme/private was not found", "Save: acme/private changed", "The credentials could not be kept on this computer (EACCES: /Users/ada/x)", "The remembered credentials could not be removed from this computer (EPERM: /Users/ada/x).", "The remembered sign-ins could not be read from this computer (EACCES: /Users/ada/x)."]) expect(FILE_MESSAGE.test(text)).toBe(true);
  });

  // The Design Properties checkboxes: ticking changes also_export through the same one step as the text fields; the
  // replay card names it; another client's change to it in the meantime is refused rather than overwritten.
  it("sets also_export from Design Properties", async () => {
    await block();
    const d = newDesignPropertiesDialog();
    expect(d.also).toEqual([]);
    const ticked = { ...d, ...withAlso(d, "step", true) };
    const both = { ...ticked, ...withAlso(ticked, "stl", true) };
    expect(alsoExportChange(both)).toEqual(["stl", "step"]);
    expect(appliedFields(appliedRecord(both))).toEqual([["Export on save", "stl, step"]]);
    useStore.getState().openProperties(both);
    await applyDesignProperties(both);
    expect(useStore.getState().snapshot!.state.metadata).toEqual({ also_export: ["stl", "step"] });
    const again = newDesignPropertiesDialog();
    expect(again.also).toEqual(["stl", "step"]);
    const off = { ...again, ...withAlso(again, "stl", false), ...withAlso(again, "step", false) };
    expect(alsoExportChange({ ...off, also: [] })).toEqual([]);
    expect(staleFields({ ...again, also: [] }, { also_export: ["3mf"] })).toEqual(["Export on save"]);
    await applyDesignProperties({ ...again, also: [] });
    expect(useStore.getState().snapshot!.state.metadata).toBeUndefined();
  });
});
