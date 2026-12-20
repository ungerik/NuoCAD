// Also save as in the app (src/ui/alsoExport.ts, src/ui/file.ts saveDesign, the Design Properties checkboxes): a design
// whose properties tick STL or 3MF writes them beside its file at every Save, in the folder the person grants once
// (owner, 2026-12-20), with export records in the design file that Save writes; a declined folder, a browser without a
// folder picker, a download, or a requirement not met writes none and Save says why. A stand-in FileIO plays the browser.

import { afterEach, describe, expect, it } from "vitest";
import { applyDesignProperties, alsoExportChange, appliedRecord, newDesignPropertiesDialog, staleFields, withAlso } from "../src/ui/designProperties.js";
import { resetFolders } from "../src/ui/alsoExport.js";
import { saveDesign, setFileIO, type FileIO } from "../src/ui/file.js";
import { useStore } from "../src/ui/store.js";
import { appliedFields } from "../src/ui/track.js";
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

/** The stand-in browser: what Save wrote through the design's handle, what went into the folder, and how often the
 *  folder was asked for. `grant` answers the folder picker. */
function browser(grant: Awaited<ReturnType<NonNullable<FileIO["folderOf"]>>> | "none" = { folder: FOLDER }) {
  const designs: Uint8Array[] = [];
  const folder = new Map<string, Uint8Array>();
  let asked = 0;
  const io: FileIO = {
    pick: async () => null,
    save: async (name, bytes, handle) => (designs.push(bytes), { name: handle ? (handle as { name: string }).name : name, handle: handle ?? DESIGN }),
    confirm: () => true,
    ...(grant === "none"
      ? {}
      : {
          folderOf: async (design: unknown) => (expect(design).toBe(DESIGN), asked++, grant),
          writeIn: async (f: unknown, name: string, bytes: Uint8Array) => (expect(f).toBe(FOLDER), void folder.set(name, bytes)),
        }),
  };
  setFileIO(io);
  return { designs, folder, asked: () => asked };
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
  // The first Save asks for the folder once, writes Bracket.stl and Bracket.3mf into it, and the design file it wrote
  // holds a record of each (so the design is not unsaved again right after); a later Save writes them again without asking.
  it("writes the ticked formats beside the design, asking for the folder once", async () => {
    await block(["3mf", "stl"]);
    const b = browser();
    expect(await saveDesign()).toBe(true);
    expect([...b.folder.keys()]).toEqual(["Bracket.stl", "Bracket.3mf"]);
    expect(b.asked()).toBe(1);
    expect(b.designs).toHaveLength(1);
    const project = lastSaved(b.designs);
    expect(evidenceOf(project).records.map((r) => [r.command, r.files[0]!.name, r.params["format"]])).toEqual([
      ["file.save_mesh", "Bracket.stl", "stl"],
      ["file.save_mesh", "Bracket.3mf", "3mf"],
    ]);
    expect(findEvidence(project, b.folder.get("Bracket.stl")!)).toHaveLength(1);
    expect(said()?.text).toContain("also saved Bracket.stl, Bracket.3mf");
    expect(useStore.getState().doc.changed).toBeFalsy();

    await mutated({ op: "amend", stepId: useStore.getState().snapshot!.state.steps[3]!.stepId, params: { distance: 25 } }, "taller");
    expect(await saveDesign()).toBe(true);
    expect(b.asked()).toBe(1);
    expect(evidenceOf(lastSaved(b.designs)).records).toHaveLength(4);
  });

  // Save As: the file is known only after its picker, so the records go in with a second write through its handle.
  it("writes them after a Save As, the records written into the new file", async () => {
    await block(["stl"]);
    useStore.getState().setDoc({ ...useStore.getState().doc, handle: null });
    const b = browser();
    expect(await saveDesign(true)).toBe(true);
    expect([...b.folder.keys()]).toEqual(["Bracket.stl"]);
    expect(b.designs).toHaveLength(2);
    expect(evidenceOf(lastSaved(b.designs)).records).toHaveLength(1);
  });

  // None written, each with its reason on the status line, the design saved all the same: no folder picker (Firefox,
  // Safari), a declined folder (not asked again until Design Properties' OK), and a requirement not met (owner,
  // 2026-12-20: skipped, an explicit export takes the confirm).
  it("writes none where it cannot, saying why", async () => {
    await block(["stl"]);
    let b = browser("none");
    expect(await saveDesign()).toBe(true);
    expect(said()).toMatchObject({ text: expect.stringContaining("Also save as STL: not written, this browser gives a page no folder"), error: true });
    expect(evidenceOf(lastSaved(b.designs)).records).toEqual([]);

    b = browser(null);
    await saveDesign();
    await saveDesign();
    expect(b.asked()).toBe(1);
    expect(said()?.text).toContain("no access to the design's folder");
    expect(b.folder.size).toBe(0);

    resetFolders();
    b = browser();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "C's sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [30, 25], p1: [38, 45] } }, "into the block");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 5, name: "C" } }, "C");
    await mutated({ op: "execute", id: "requirement.no_overlap", params: { prose: "C sits beside the block", a: "Block", b: "C" } }, "no overlap");
    expect(await saveDesign()).toBe(true);
    expect(b.folder.size).toBe(0);
    expect(said()).toMatchObject({ text: expect.stringContaining("STL was not written to Bracket.stl: file.save_mesh is not available: requirements_not_met"), error: true });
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
    expect(appliedFields(appliedRecord(both))).toEqual([["Also save as", "stl, step"]]);
    useStore.getState().openProperties(both);
    await applyDesignProperties(both);
    expect(useStore.getState().snapshot!.state.metadata).toEqual({ also_export: ["stl", "step"] });
    const again = newDesignPropertiesDialog();
    expect(again.also).toEqual(["stl", "step"]);
    const off = { ...again, ...withAlso(again, "stl", false), ...withAlso(again, "step", false) };
    expect(alsoExportChange({ ...off, also: [] })).toEqual([]);
    expect(staleFields({ ...again, also: [] }, { also_export: ["3mf"] })).toEqual(["Also save as"]);
    await applyDesignProperties({ ...again, also: [] });
    expect(useStore.getState().snapshot!.state.metadata).toBeUndefined();
  });
});
