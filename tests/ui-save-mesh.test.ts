// File › Save as mesh… (src/ui/meshExport.ts, src/ui/dialogs/SaveMeshDialog.tsx), through the app's store over an
// in-process runtime: the dialog opens as last used, takes the selected, visible or all bodies, refuses a chord out of
// range with its reason, makes one STL or a zip of one per body, remembers its choices, and leaves an evidence record
// (src/project/evidence.ts) that the next Save writes into the .nuocad file.

import { unzipSync } from "fflate";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { disabledReason, start } from "../src/ui/actions.js";
import { SaveMeshDialog } from "../src/ui/dialogs/SaveMeshDialog.js";
import { exportSketchDxf } from "../src/ui/dxfExport.js";
import { meshBodies, newSaveMeshDialog, runMeshExport, saveMeshExport, saveMeshParams, unitHint, type MeshExport, type SaveMeshState } from "../src/ui/meshExport.js";
import { newDesign, saveDesign, setFileIO, type FileAccept } from "../src/ui/file.js";
import { DEFAULT_PREFS, prefs, restorePrefs } from "../src/ui/prefs.js";
import { useStore } from "../src/ui/store.js";
import { evidenceOf, EVIDENCE_INDEX } from "../src/project/evidence.js";
import { newProject, readProject } from "../src/project/container.js";
import { sha256Bytes } from "../src/util/sha256.js";
import { binaryStlBytes } from "../src/ops/stl.js";
import { connected, mutated } from "./ui-support.js";

/** A block (40 × 30 × 20, "Block") and a pin beside it ("Pin"). */
async function blockAndPin(): Promise<void> {
  await connected();
  useStore.getState().setDoc({ name: "Bracket", savedRevision: 0, project: null, handle: null });
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "the block's sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the outline");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  await mutated({ op: "solid.extrude", params: { distance: 20, name: "Block" } }, "Block");
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "the pin's sketch");
  await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [60, 15], radius: 6 } }, "the pin");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  await mutated({ op: "solid.extrude", params: { distance: 30, name: "Pin" } }, "Pin");
}

/** A FileIO that keeps what is saved instead of asking where. */
function disk(): { saved: { name: string; bytes: Uint8Array; type?: FileAccept }[] } {
  const saved: { name: string; bytes: Uint8Array; type?: FileAccept }[] = [];
  setFileIO({ pick: async () => null, save: async (name, bytes, _handle, type) => (saved.push({ name, bytes, ...(type ? { type } : {}) }), { name, handle: null }), confirm: () => true });
  return { saved };
}

const dialog = () => {
  const d = useStore.getState().dialog;
  expect(d?.kind).toBe("saveMesh");
  return d as SaveMeshState;
};

const made = async (d: SaveMeshState, bodies: readonly string[]): Promise<MeshExport> => {
  const r = await runMeshExport(d, bodies, useStore.getState().doc.name);
  if ("error" in r) throw new Error(r.error);
  return r;
};

afterEach(() => {
  setFileIO(null);
  restorePrefs(DEFAULT_PREFS, new Set());
});

describe("Save as mesh", () => {
  // Value: protects=the File menu's Save as mesh opens a dialog as upstream's does (all of the design's shown bodies by
  // default, Standard), Bodies on Selected when bodies are selected, and is off with no body; fails_when=the menu item
  // stays "not ported", the dialog ignores the selection, or hidden bodies go into Visible; why_new=M4's dialog;
  // seam=actions start/disabledReason, meshExport newSaveMeshDialog and meshBodies; no_claim=the viewport's picks.
  it("opens with the last choices, on the selected bodies when there are some", async () => {
    await connected();
    expect(disabledReason("file.save_mesh")).toBe("there is no body to save yet");
    await blockAndPin();
    expect(disabledReason("file.save_mesh")).toBeNull();
    await start("file.save_mesh");
    expect(dialog()).toEqual({ kind: "saveMesh", bodies: "visible", format: "stl", quality: "standard", chord: "0.01", ascii: false, units: "mm", perBody: false });
    useStore.getState().openDialog(null);
    useStore.getState().select({ kind: "face", body: "Pin", index: 0 });
    await start("file.save_mesh");
    expect(dialog().bodies).toBe("selected");
    const all = useStore.getState().snapshot!.bodies;
    const sel = useStore.getState().selection;
    expect(meshBodies("selected", all, sel, new Set())).toEqual(["Pin"]);
    expect(meshBodies("visible", all, sel, new Set(["Pin"]))).toEqual(["Block"]);
    expect(meshBodies("all", all, sel, new Set(["Pin"]))).toEqual(["Block", "Pin"]);
    // An export is a read: opened while a sketch is being edited, the dialog lands nothing and the sketch stays open.
    useStore.getState().openDialog(null);
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch under way");
    const before = useStore.getState().snapshot!.state;
    await start("file.save_mesh");
    expect(dialog().kind).toBe("saveMesh");
    expect(useStore.getState().snapshot!.state).toMatchObject({ revision: before.revision, activeSketch: before.activeSketch });
    // The rows (a server render reads the store's first state, so the counts are meshBodies' above).
    const html = renderToStaticMarkup(createElement(SaveMeshDialog, { d: { ...dialog(), quality: "chord" } }));
    for (const row of ["SAVE AS MESH", "Bodies", "Format", "Quality", "Chord (mm)", "Units", "Files", "STL has no unit field: 1 in the file is 1 mm"]) expect(html).toContain(row);
  });

  // Value: protects=the dialog's fields become file.save_mesh's params (standard and mm left to the command's defaults)
  // and a chord out of 0.001..1000 mm is refused with its reason, never clamped; fails_when=a typed chord is clamped or
  // sent unchecked; why_new=the brief's "refuse out-of-range values with a stated reason"; seam=saveMeshParams;
  // no_claim=none beyond protects.
  it("turns the fields into the command's params, and refuses a chord out of range with its reason", () => {
    const d: SaveMeshState = { kind: "saveMesh", bodies: "all", format: "stl", quality: "standard", chord: "0.01", ascii: false, units: "mm", perBody: false };
    expect(saveMeshParams(d)).toEqual({});
    expect(saveMeshParams({ ...d, quality: "finest", ascii: true, units: "in" })).toEqual({ quality: "finest", ascii: true, units: "in" });
    expect(saveMeshParams({ ...d, quality: "chord", chord: "0.05 mm" })).toEqual({ chord: 0.05 });
    expect(saveMeshParams({ ...d, quality: "chord", chord: "0.0005" })).toBe("Chord tolerance: 0.0005 mm is finer than 0.001 mm, the finest an export takes");
    expect(saveMeshParams({ ...d, quality: "chord", chord: "5000" })).toBe("Chord tolerance: 5000 mm is coarser than 1000 mm, the coarsest an export takes");
    expect(saveMeshParams({ ...d, quality: "chord", chord: "fine" })).toBe("Chord tolerance must be a number of mm, such as 0.01");
    // 3MF: ASCII is an STL choice, so a 3MF sends no `ascii`.
    expect(saveMeshParams({ ...d, format: "3mf", ascii: true, units: "in" })).toEqual({ format: "3mf", units: "in" });
    // The unit row's hint: a 3MF names its unit; an STL in another unit than mm is read as mm by a slicer.
    expect(unitHint({ format: "3mf", units: "in" })).toBe("The 3MF names its unit: inch.");
    expect(unitHint({ format: "stl", units: "mm" })).toBe("STL has no unit field: 1 in the file is 1 mm, as slicers read it.");
    expect(unitHint({ format: "stl", units: "in" })).toBe("STL has no unit field: 1 in the file is 1 in. Slicers read STL as mm, so a 3D print comes out 25.4× too small unless it is scaled.");
  });

  // Value: protects=Save writes the STL the dialog showed, remembers the choices, and keeps an evidence record (the file's
  // SHA-256, the revision it came from, the params) that the next Save writes into the .nuocad; fails_when=the record is
  // missing, hashes other bytes than were saved, names another revision, or is lost on Save; why_new=owner request
  // 2026-12-16 (evidence records); seam=a FileIO stand-in; no_claim=the browser's picker.
  it("saves one STL, remembers the choices, and records its evidence in the design's file", async () => {
    await blockAndPin();
    const { saved } = disk();
    const d: SaveMeshState = { kind: "saveMesh", bodies: "all", format: "stl", quality: "fine", chord: "0.01", ascii: false, units: "in", perBody: false };
    const m = await made(d, ["Block"]);
    expect(m.file.name).toBe("Block.stl");
    expect(m.file.bytes.length).toBe(binaryStlBytes(12));
    const r = await saveMeshExport(d, m);
    expect(r?.error).toBe(false);
    expect(r?.text).toMatch(/^Saved Block\.stl: 12 triangles, 684 B, 1 unit = 1 in \(export record x1, kept with the design when it is saved\)$/);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ name: "Block.stl", type: { mime: "model/stl", extensions: [".stl"] } });
    expect(prefs()).toMatchObject({ save_mesh_quality: "fine", save_mesh_chord: null, save_mesh_units: "in", save_mesh_bodies: "all", save_mesh_ascii: false, save_mesh_per_body: false });
    const revision = useStore.getState().snapshot!.state.revision;
    const [record] = evidenceOf(useStore.getState().doc.project).records;
    expect(record).toMatchObject({ id: "x1", rev: revision, command: "file.save_mesh", params: { quality: "fine", units: "in", bodies: ["Block"], name: "Block" } });
    expect(record!.files).toEqual([{ name: "Block.stl", bytes: 684, sha256: sha256Bytes(saved[0]!.bytes) }]);
    expect(useStore.getState().doc.changed).toBe(true);
    // The next Save writes the record into the project file.
    expect(await saveDesign()).toBe(true);
    const file = readProject(saved.at(-1)!.bytes);
    expect(file.ok && file.project.files.has(EVIDENCE_INDEX)).toBe(true);
    expect(file.ok && evidenceOf(file.project).records).toEqual([record]);
    // Chord tolerance is remembered as the chord, the quality left as it was.
    const chord = { ...d, quality: "chord" as const, chord: "0.2" };
    await saveMeshExport(chord, await made(chord, ["Pin"]));
    expect(prefs()).toMatchObject({ save_mesh_quality: "fine", save_mesh_chord: 0.2 });
    expect(newSaveMeshDialog(prefs(), [])).toMatchObject({ quality: "chord", chord: "0.2", units: "in", bodies: "all" });
  });

  // Value: protects=Format 3MF saves a .3mf (a zip holding the model part, in the unit chosen, one object per body),
  // remembers the format, records its evidence, and a remembered 3mf-tagged opens on 3MF; fails_when=the file is named
  // .stl, the unit is lost, or the format is not remembered; why_new=3MF export (owner, 2026-12-16); seam=a FileIO
  // stand-in; no_claim=a slicer opening it (tests/stl-export.test.ts reads the model back).
  it("saves a 3MF in the unit chosen and remembers the format", async () => {
    await blockAndPin();
    const { saved } = disk();
    const d: SaveMeshState = { kind: "saveMesh", bodies: "all", format: "3mf", quality: "standard", chord: "0.01", ascii: false, units: "cm", perBody: false };
    const m = await made(d, ["Block", "Pin"]);
    expect(m.file).toMatchObject({ name: "Bracket.3mf", type: { mime: "model/3mf", extensions: [".3mf"] } });
    const r = await saveMeshExport(d, m);
    expect(r?.text).toMatch(/^Saved Bracket\.3mf: [\d,]+ triangles, [\d.]+ KB, 1 unit = 1 cm \(export record x1/);
    const model = new TextDecoder().decode(unzipSync(saved[0]!.bytes)["3D/3dmodel.model"]!);
    expect(model).toContain('<model unit="centimeter"');
    expect(model).toContain('<object id="2" type="model" name="Block">');
    expect(model).toContain('<object id="3" type="model" name="Pin">');
    expect(model).toContain('<vertex x="4" y="3" z="2"/>');
    expect(prefs().save_mesh_format).toBe("3mf");
    expect(newSaveMeshDialog(prefs(), []).format).toBe("3mf");
    expect(newSaveMeshDialog({ ...prefs(), save_mesh_format: "3mf-tagged" }, []).format).toBe("3mf");
    const record = evidenceOf(useStore.getState().doc.project).records.at(-1)!;
    expect(record).toMatchObject({ command: "file.save_mesh", params: { format: "3mf", units: "cm", bodies: ["Block", "Pin"], name: "Bracket" } });
    expect(record.files).toEqual([{ name: "Bracket.3mf", bytes: saved[0]!.bytes.length, sha256: sha256Bytes(saved[0]!.bytes) }]);
  });

  // Value: protects=the status line says what the 3MF writer changed in the metadata (the design properties' project and
  // description here), after the export record; fails_when=the warning is lost between file.save_mesh and the status;
  // why_new=owner, 2026-12-18 (3MF text fidelity); seam=a FileIO stand-in; no_claim=the writer's rules
  // (tests/stl-export.test.ts).
  it("says what the 3MF writer changed in the metadata", async () => {
    await blockAndPin();
    await mutated({ op: "execute", id: "document.metadata.set", params: { values: { project: "Brac\u200bket", description: "two\u202e" } } }, "the design's properties");
    disk();
    const d: SaveMeshState = { kind: "saveMesh", bodies: "all", format: "3mf", quality: "standard", chord: "0.01", ascii: false, units: "mm", perBody: false };
    const r = await saveMeshExport(d, await made(d, ["Block", "Pin"]));
    expect(r?.text).toMatch(/\(export record x\d+, kept with the design when it is saved\); Title: U\+200B left out \(invisible\); Description: U\+202E left out \(invisible\)$/);
    expect(r?.error).toBe(false);
  });

  // Value: protects=a one-file-per-body 3MF lists each part's writer warnings once in the status line, at most three of
  // them and a count of the rest; fails_when=the parts' warnings are not gathered, one is repeated, or a design of many
  // bodies pushes the status past what the chip shows; why_new=only a single-file 3MF was tested (review p1), and a
  // 100-body export wrote 6,000 characters of warnings (Codex, review voices); seam=a FileIO stand-in; no_claim=the
  // writer's rules (tests/stl-export.test.ts).
  it("lists each part's writer warnings once for one 3MF per body, three at most", async () => {
    await connected();
    useStore.getState().setDoc({ name: "Bracket", savedRevision: 0, project: null, handle: null });
    await mutated({ op: "execute", id: "document.metadata.set", params: { values: { project: "Brac\u200bket" } } }, "the design's properties");
    for (const [x, name] of [[0, "Blo\u200bck"], [60, "Pi\u200bn"]] as const) {
      await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
      await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [x, 0], p1: [x + 10, 10] } }, "an outline");
      await mutated({ op: "sketch.finish", params: {} }, "done");
      await mutated({ op: "solid.extrude", params: { distance: 5, name } }, name);
    }
    disk();
    const d: SaveMeshState = { kind: "saveMesh", bodies: "all", format: "3mf", quality: "standard", chord: "0.01", ascii: false, units: "mm", perBody: true };
    const r = await saveMeshExport(d, await made(d, ["Blo\u200bck", "Pi\u200bn"]));
    const warned = r!.text.slice(r!.text.indexOf("saved)") + "saved)".length);
    expect(warned).toBe(
      '; Title: U+200B left out (invisible); the name of object 2 ("Block"): U+200B left out (invisible); the name of object 2 ("Pin"): U+200B left out (invisible)',
    );
    // A fourth text changed is counted, not listed.
    await mutated({ op: "execute", id: "document.metadata.set", params: { values: { description: "two\u202e" } } }, "a description");
    disk();
    const more = await saveMeshExport(d, await made(d, ["Blo\u200bck", "Pi\u200bn"]));
    expect(more!.text.endsWith('; the name of object 2 ("Block"): U+200B left out (invisible); 1 more text changed')).toBe(true);
  });

  // Value: protects=One per body writes a zip of one STL per body, each the export of that body alone, and the record
  // hashes the zip and every member; fails_when=the members are not the single-body exports, or the record lists the zip
  // alone; why_new=the dialog's Files row; seam=fflate's zip; no_claim=how a slicer opens a zip.
  it("saves one STL per body in a zip, each member recorded", async () => {
    await blockAndPin();
    const { saved } = disk();
    const d: SaveMeshState = { kind: "saveMesh", bodies: "all", format: "stl", quality: "standard", chord: "0.01", ascii: true, units: "mm", perBody: true };
    const m = await made(d, ["Block", "Pin"]);
    expect(m.file).toMatchObject({ name: "Bracket.zip", type: { mime: "application/zip" } });
    await saveMeshExport(d, m);
    const entries = unzipSync(saved[0]!.bytes);
    expect(Object.keys(entries).sort()).toEqual(["Block.stl", "Pin.stl"]);
    const block = await made({ ...d, perBody: false }, ["Block"]);
    expect(entries["Block.stl"]).toEqual(block.file.bytes);
    expect(new TextDecoder().decode(entries["Pin.stl"]!).startsWith("solid Pin\n")).toBe(true);
    const record = evidenceOf(useStore.getState().doc.project).records.at(-1)!;
    expect(record.params).toEqual({ ascii: true, bodies: ["Block", "Pin"] });
    expect(record.files[0]).toMatchObject({ name: "Bracket.zip", sha256: sha256Bytes(saved[0]!.bytes) });
    expect(record.files[0]!.members!.map((x) => [x.name, x.sha256])).toEqual([["Block.stl", sha256Bytes(entries["Block.stl"]!)], ["Pin.stl", sha256Bytes(entries["Pin.stl"]!)]]);
    // The same zip in every time zone (fflate writes the DOS time from local fields), so its recorded hash can be
    // made again anywhere.
    const tz = process.env["TZ"];
    try {
      process.env["TZ"] = "UTC";
      const utc = (await made(d, ["Block", "Pin"])).file.bytes;
      process.env["TZ"] = "America/Los_Angeles";
      expect((await made(d, ["Block", "Pin"])).file.bytes).toEqual(utc);
    } finally {
      if (tz === undefined) delete process.env["TZ"];
      else process.env["TZ"] = tz;
    }
  });

  // Value: protects=cancelling the picker keeps nothing (no record, no remembered choices; the dialog stays), and a save
  // whose record cannot be kept (an evidence index from a newer NuoCAD) still writes the file and says, as an error, that
  // no record was added, leaving the index as it was; fails_when=a cancelled save records evidence or changes the
  // preferences, or a refused record throws, hides the refusal, or rewrites the newer index; why_new=the tests above
  // only save with a picker that answers and a project that takes records; seam=a FileIO stand-in; no_claim=the
  // browser's picker and its AbortError (browserIO's own mapping to null).
  it("keeps nothing when the picker is cancelled, and saves but says so when no record can be kept", async () => {
    await blockAndPin();
    const d: SaveMeshState = { kind: "saveMesh", bodies: "all", format: "stl", quality: "fine", chord: "0.01", ascii: false, units: "in", perBody: false };
    const m = await made(d, ["Block"]);
    setFileIO({ pick: async () => null, save: async () => null, confirm: () => true });
    expect(await saveMeshExport(d, m)).toBeNull();
    expect(prefs()).toMatchObject({ save_mesh_quality: DEFAULT_PREFS.save_mesh_quality, save_mesh_units: DEFAULT_PREFS.save_mesh_units });
    expect(evidenceOf(useStore.getState().doc.project).records).toEqual([]);

    const newer = new TextEncoder().encode('{"kind":"evidence","schema":2}\n');
    const project = { ...newProject(""), files: new Map([[EVIDENCE_INDEX, newer]]) };
    useStore.getState().setDoc({ ...useStore.getState().doc, project });
    const { saved } = disk();
    const r = await saveMeshExport(d, m);
    expect(saved.map((f) => f.name)).toEqual(["Block.stl"]);
    expect(r).toEqual({ error: true, text: `Saved Block.stl: 12 triangles, 684 B, 1 unit = 1 in; ${EVIDENCE_INDEX} is schema 2, newer than this app's 1: read it with a newer NuoCAD; no record of this export was added` });
    expect(useStore.getState().doc.project!.files.get(EVIDENCE_INDEX)).toBe(newer);
    // The choices are still remembered: the file was written.
    expect(prefs()).toMatchObject({ save_mesh_quality: "fine", save_mesh_units: "in" });
  });

  // Value: protects=a save the browser refuses (picker or write: permission, disk space) says why instead of failing
  // silently, keeps no record and no choices; and a design opened while the picker waited gets no record of the export
  // it never made (the file is still written); fails_when=saveMeshExport lets the rejection escape (an unhandled promise
  // in the dialog) or recordExport writes into whichever design is open; why_new=pre-landing review (red team, testing
  // specialist); seam=a FileIO stand-in; no_claim=the browser's own error messages.
  it("says why a save failed, and records nothing in a design opened while the picker waited", async () => {
    await blockAndPin();
    const d: SaveMeshState = { kind: "saveMesh", bodies: "all", format: "stl", quality: "standard", chord: "0.01", ascii: false, units: "mm", perBody: false };
    const m = await made(d, ["Block"]);
    setFileIO({ pick: async () => null, save: async () => Promise.reject(new Error("the disk is full")), confirm: () => true });
    expect(await saveMeshExport(d, m)).toEqual({ text: "Save as mesh: the disk is full", error: true });
    expect(evidenceOf(useStore.getState().doc.project).records).toEqual([]);
    expect(prefs()).toMatchObject({ save_mesh_units: DEFAULT_PREFS.save_mesh_units });

    const saved: string[] = [];
    setFileIO({ pick: async () => null, save: async (name) => (await newDesign(), saved.push(name), { name, handle: null }), confirm: () => true });
    const r = await saveMeshExport(d, m);
    expect(saved).toEqual(["Block.stl"]);
    expect(r).toEqual({ error: true, text: "Saved Block.stl: 12 triangles, 684 B, 1 unit = 1 mm; another design was opened meanwhile, so no export record was added" });
    expect(evidenceOf(useStore.getState().doc.project).records).toEqual([]);
  });

  // Value: protects=the dialog says why it cannot save: no bodies picked, or the export gate while a step does not build
  // (named); fails_when=the gate's refusal is lost or Save writes anyway; why_new=M4; seam=runMeshExport;
  // no_claim=the dialog's error row rendering.
  it("says why it cannot save: no bodies, or a step that does not build", async () => {
    await blockAndPin();
    const d: SaveMeshState = { kind: "saveMesh", bodies: "selected", format: "stl", quality: "standard", chord: "0.01", ascii: false, units: "mm", perBody: false };
    expect(await runMeshExport(d, [], "Bracket")).toEqual({ error: "Bodies: pick the bodies to save (select them, or choose Visible or All)" });
    const block = useStore.getState().snapshot!.state.steps.find((s) => s.command === "solid.extrude")!;
    const fi = await mutated({ op: "solid.fillet", params: { edges: { all: block.stepId }, radius: 1 } }, "round it");
    await useStore.getState().mutate({ op: "amend", stepId: fi.feature, params: { radius: 50 } }, "a radius that cannot fit");
    const r = await runMeshExport(d, ["Pin"], "Bracket");
    expect("error" in r && r.error).toMatch(new RegExp(`^file\\.save_mesh is not available: export is refused while steps do not build: solid\\.fillet ${fi.feature}`));
  });
});

describe("exports with requirements not met", () => {
  /** Block and Pin with a 15 mm clearance requirement between them, which the 8 mm gap fails. */
  async function failing(): Promise<string> {
    await blockAndPin();
    const r = await mutated({ op: "execute", id: "requirement.clearance", params: { prose: "the pin clears the block", a: "Block", b: "Pin", min_mm: 15 } }, "a requirement");
    expect(useStore.getState().snapshot!.state.requirement_rows).toMatchObject([{ step: r.feature, status: "fail" }]);
    return r.feature;
  }

  // Value: protects=the plan's Q3 (warn and ask, never refuse) in the app: Save as mesh exports with the requirement
  // listed (the dialog's Save anyway), and the evidence record keeps the requirements at that revision and names those
  // that went out unmet; fails_when=the core's export warning blocks the dialog, or the record drops the requirements;
  // why_new=R5 of docs/plans/2026-12-16-clearance-requirements.md; seam=a FileIO stand-in; no_claim=the dialog's render.
  it("saves a mesh anyway and records the requirements it went out with", async () => {
    const req = await failing();
    const { saved } = disk();
    const d: SaveMeshState = { kind: "saveMesh", bodies: "all", format: "stl", quality: "standard", chord: "0.01", ascii: false, units: "mm", perBody: false };
    // Value (extended): protects=the record's requirements are read at the revision the file was meshed at, not taken
    // from the snapshot the export began with; fails_when=a snapshot behind the design (an edit landing mid-export) puts
    // its rows in the record; why_new=review of R5; seam=runMeshExport; no_claim=none beyond protects.
    const st = useStore.getState().snapshot!;
    useStore.setState({ snapshot: { ...st, state: { ...st.state, requirement_rows: [] } } });
    const m = await made(d, ["Block"]);
    expect(m.requirements).toMatchObject([{ step: req, status: "fail", prose: "the pin clears the block" }]);
    expect((await saveMeshExport(d, m))?.error).toBe(false);
    expect(saved).toHaveLength(1);
    const record = evidenceOf(useStore.getState().doc.project).records.at(-1)!;
    expect(record).toMatchObject({ command: "file.save_mesh", params: { proceed: true }, requirements: [{ step: req, status: "fail" }], requirements_unmet: [req] });
  });

  // Value: protects=Export DXF asks before writing while a requirement is not met: No writes nothing and says why, Yes
  // exports and records the requirement as unmet; fails_when=the export goes out unasked, or No still writes;
  // why_new=as above; seam=a FileIO stand-in whose confirm answers; no_claim=the wording of the question beyond its list.
  it("asks before a DXF export, and writes nothing when the answer is no", async () => {
    const req = await failing();
    const asked: string[] = [];
    let answer = false;
    const saved: string[] = [];
    setFileIO({ pick: async () => null, save: async (name) => (saved.push(name), { name, handle: null }), confirm: (text) => (asked.push(text), answer) });
    const sketch = useStore.getState().snapshot!.steps.find((s) => s.command === "sketch.create")!.stepId;
    await exportSketchDxf(sketch, "Plate");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/^Export DXF: a requirement is not met:\n• the pin clears the block: fail/);
    expect(saved).toEqual([]);
    expect(useStore.getState().status).toMatchObject({ error: true, text: expect.stringMatching(/not exported, requirements are not met/) });
    answer = true;
    await exportSketchDxf(sketch, "Plate");
    expect(saved).toEqual(["Plate.dxf"]);
    expect(evidenceOf(useStore.getState().doc.project).records.at(-1)).toMatchObject({ command: "sketch.export_dxf", params: { proceed: true }, requirements_unmet: [req] });
  });
});
