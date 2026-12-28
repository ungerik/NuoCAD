// @vitest-environment happy-dom
// Insert Mesh and Convert Mesh in the app (src/ui/meshImport.ts, src/ui/meshPick.ts; steps M3 and M5 of
// docs/plans/2026-11-18-extensions-mesh-assemblies.md): the file picker, the dialog's unit, gap and preview, the import
// as one feature in the timeline, and Convert Mesh from the command search on the mesh body selected or alone.

import { afterEach, describe, expect, it } from "vitest";
import { setFileIO } from "../src/ui/file";
import { addMissingFiles, forgetMeshFile, insertMesh, insertMeshParams, insertMeshPreview, landInsertMesh, type InsertMeshState } from "../src/ui/meshImport";
import { write3mf } from "../src/ops/threemf";
import { disabledReason, start } from "../src/ui/actions";
import { embossCall, shownScope } from "../src/ui/dialogs/calls";
import { useStore, type Dialog } from "../src/ui/store";
import { camera } from "../src/ui/viewport/camera";
import { capturePreview } from "../src/ui/viewport/previewCapture";
import type { OpCall } from "../src/runtime/protocol";
import { featureList } from "../src/ui/shell/features";
import { stlBinary } from "../src/ops/stl";
import { weldMesh } from "../src/mesh/trimesh";
import { MATERIALS_GLTF } from "./gltf-fixture";
import { connected, mutated } from "./ui-support";

afterEach(() => setFileIO(null));

/** A cube of side `s` as 12 triangles facing out, every triangle with its own three points. */
function cubeSoup(s = 10): number[] {
  const c = (i: number): number[] => [i & 1 ? s : 0, i & 2 ? s : 0, i & 4 ? s : 0];
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  const positions: number[] = [];
  for (const [a, b, cc, d] of quads) positions.push(...c(a!), ...c(b!), ...c(cc!), ...c(a!), ...c(cc!), ...c(d!));
  return positions;
}

function cubeStl(s = 10): Uint8Array {
  const c = (i: number): number[] => [i & 1 ? s : 0, i & 2 ? s : 0, i & 4 ? s : 0];
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  const positions: number[] = [];
  for (const [a, b, cc, d] of quads) positions.push(...c(a!), ...c(b!), ...c(cc!), ...c(a!), ...c(cc!), ...c(d!));
  return stlBinary([weldMesh(positions, Array.from({ length: positions.length / 3 }, (_, i) => i), 0)], "Cube").bytes;
}

describe("Insert Mesh in the app", () => {
  // Value: protects=a person inserts an STL: the dialog opens on the picked file, asks for the unit an STL does not
  // state before it previews, previews the mesh's kind and triangles, and Insert lands one Mesh feature named after
  // the file, whose body Convert Mesh then turns into a solid from the command search; fails_when=the dialog lands an
  // STL without a unit, the preview disagrees with the import, the timeline lists the generated step, or Convert Mesh
  // is offered with no mesh body to take; why_new=steps M3 and M5; seam=insertMesh, landInsertMesh, disabledReason and
  // start("mesh.convert"); no_claim=the dialog's drawing.
  it("inserts an STL through the dialog and converts it from the command search", async () => {
    await connected();
    expect(disabledReason("mesh.convert")).toContain("select a mesh body");
    const bytes = cubeStl();
    setFileIO({ pick: async () => ({ name: "Bracket.stl", bytes }), save: async () => null, confirm: () => true });
    await insertMesh();
    const d = useStore.getState().dialog as InsertMeshState;
    expect(d).toMatchObject({ kind: "insertMesh", file: "Bracket.stl", format: "stl", units: "" });
    expect(insertMeshPreview(d)).toMatchObject({ error: expect.stringContaining("Units") });
    const chosen: InsertMeshState = { ...d, units: "cm" };
    expect(insertMeshPreview(chosen)).toMatchObject({ meshes: [{ kind: "body", triangles: 12 }] });
    await landInsertMesh(chosen);
    const snap = useStore.getState().snapshot!;
    expect(snap.state.bodies.map((b) => [b.name, Math.round(b.measures.volume_mm3 ?? 0)])).toEqual([["Bracket", 1_000_000]]);
    expect(featureList(snap).map((f) => [f.command, f.name])).toEqual([["file.insert_mesh", "Mesh1"]]);
    // Convert Mesh takes the only mesh body of the active component; the import's component is the active one to be.
    const component = snap.state.components!.find((c) => c.name === "Bracket")!.id;
    await useStore.getState().mutate({ op: "execute", id: "component.activate", params: { component } }, "work in the import");
    expect(disabledReason("mesh.convert")).toBeNull();
    await start("mesh.convert");
    const after = useStore.getState().snapshot!;
    expect(after.bodies.find((b) => b.name === "Bracket")!.mesh).toBeUndefined();
    expect(featureList(after).map((f) => f.name)).toEqual(["Mesh1", "MeshConvert1"]);
    expect(disabledReason("mesh.convert")).toContain("select a mesh body");
  });

  it("says no longer that it reads a file once another dialog took the import's place", async () => {
    await connected();
    const convert = useStore.getState().convertFile;
    useStore.setState({ convertFile: async (r) => (useStore.getState().openDialog({ kind: "properties" } as unknown as Dialog), convert(r)) });
    setFileIO({ pick: async () => ({ name: "Bracket.stl", bytes: cubeStl() }), save: async () => null, confirm: () => true });
    try {
      await insertMesh();
      expect(useStore.getState().dialog?.kind).toBe("properties");
      expect(useStore.getState().status?.text ?? "").not.toContain("Reading");
    } finally {
      useStore.setState({ convertFile: convert, dialog: null });
    }
  });

  // A glTF in several files: picked alone it cannot be read, so the dialog says what is missing and takes the folder that
  // holds it; the design then keeps one .glb and where it came from.
  it("asks for the folder of a glTF's other files, and inserts it with its materials", async () => {
    await connected();
    const { gltf, bin, image } = MATERIALS_GLTF();
    const asked: string[][] = [];
    setFileIO({
      pick: async () => ({ name: "Plate.gltf", bytes: gltf }),
      filesIn: async (names) => (asked.push([...names].sort()), asked.length === 1 ? {} : { "plate.bin": bin, "textures/plate.png": image }),
      save: async () => null,
      confirm: () => true,
    });
    await insertMesh();
    const dialog = () => useStore.getState().dialog as InsertMeshState;
    expect(dialog().converted).toMatchObject({ missing: ["plate.bin", "textures/plate.png"], error: expect.stringContaining("plate.bin") });
    expect(insertMeshPreview(dialog())).toMatchObject({ error: expect.stringContaining("Pick the folder") });
    // The wrong folder changes nothing and says so.
    await addMissingFiles(dialog());
    expect(useStore.getState().dialogError).toContain("none of the missing files");
    useStore.getState().patchDialog({ gap: "0.01" });
    await addMissingFiles(dialog());
    expect(asked[0]).toEqual(["plate.bin", "plate.png"]);
    expect(dialog()).toMatchObject({ format: "glb", gap: "0.01", converted: { missing: [] } });
    expect(dialog().converted!.error).toBeUndefined();
    expect(insertMeshPreview(dialog())).toMatchObject({ meshes: [{ kind: "body", triangles: 4 }] });
    await landInsertMesh(dialog());
    const s = useStore.getState();
    expect(s.dialog).toBeNull();
    const view = s.snapshot!.bodies[0]!;
    expect(s.meshes.get(view.meshId)!.paint!.materials.map((m) => [m.name, m.colorMap !== undefined])).toEqual([["Plate", true]]);
    // A preview waits for the images: a design opened meanwhile is not pictured as the one saved.
    expect(await capturePreview(camera.get(), 32, 24)).toBeInstanceOf(Uint8Array);
    const late = capturePreview(camera.get(), 32, 24);
    useStore.setState({ designs: useStore.getState().designs + 1 });
    expect(await late).toBeNull();
    expect(s.snapshot!.state.steps.some((x) => x.command === "file.insert_mesh")).toBe(true);
  });

  it("takes files picked together as the model and those beside it", async () => {
    await connected();
    const { gltf, bin, image } = MATERIALS_GLTF();
    setFileIO({ pick: async () => null, pickMany: async () => [{ name: "plate.png", bytes: image }, { name: "plate.bin", bytes: bin }, { name: "Plate.gltf", bytes: gltf }], save: async () => null, confirm: () => true });
    await insertMesh();
    expect(useStore.getState().dialog).toMatchObject({ kind: "insertMesh", file: "Plate.gltf", converted: { missing: [] } });
    useStore.getState().openDialog(null);
  });

  // Value: protects=upstream op_auto_tests.rs a_deboss_beside_a_mesh_names_only_the_solid (#36141): with a body hidden, a
  // new Emboss or Deboss with no Target Face names the shown solids and not the mesh body beside them, which would refuse
  // it; a mesh alone is named, so the refusal says to convert it; fails_when=the mesh is among the targets and OK is
  // refused; why_new=solidcraft port at 0b976da3; seam=shownScope over the store's bodies, embossCall, the runtime.
  it("leaves the mesh body out of a new Emboss's or Deboss's bodies", async () => {
    await connected();
    setFileIO({ pick: async () => ({ name: "Scan.stl", bytes: cubeStl() }), save: async () => null, confirm: () => true });
    await insertMesh();
    await landInsertMesh({ ...(useStore.getState().dialog as InsertMeshState), units: "mm" });
    const component = useStore.getState().snapshot!.state.components!.find((c) => c.name === "Scan")!.id;
    await mutated({ op: "execute", id: "component.activate", params: { component } }, "work in the import");
    for (const [name, x] of [["Block", 20], ["Hidden", 40]] as const) await mutated({ op: "execute", id: "solid.box", params: { corner: [x, 0, 0], length: 10, width: 10, height: 10, name } }, name);
    useStore.getState().toggleBody("Hidden");
    const shown = () => shownScope(useStore.getState().snapshot!.bodies, useStore.getState().hiddenBodies);
    expect(shown()).toEqual(["Block"]);
    await mutated({ op: "sketch.create", params: { plane: { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [22, 2], p1: [28, 8] } }, "a square on Block");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await start("solid.emboss");
    useStore.getState().patchDialog({ mode: "deboss", depth: "1" });
    const call = embossCall(useStore.getState().dialog as Extract<Dialog, { kind: "emboss" }>, shown()) as Extract<OpCall, { op: "execute" }>;
    expect(call.params["targets"]).toEqual(["Block"]);
    await mutated(call, "a deboss");
    expect(useStore.getState().snapshot!.state.bodies.map((b) => [b.name, Math.round(b.measures.volume_mm3 ?? 0)])).toEqual([["Scan", 1000], ["Block", 964], ["Hidden", 1000]]);
    useStore.getState().openDialog(null);
    useStore.getState().toggleBody("Block");
    expect(shown()).toEqual(["Scan"]);
  });

  // Value: protects=a picked file the dialog cannot take says why in the status line and opens no dialog: bytes of no
  // mesh format (a binary STL cut short, which no longer sniffs as one) and a mesh format that fails to read (a PLY of
  // points only, refused as a point cloud); fails_when=the dialog opens on a file the import would refuse, the
  // MeshReadError escapes as a crash, or the message drops the file's name; why_new=the happy path never reaches
  // insertMesh's two early returns; seam=insertMesh; no_claim=the dialog's drawing.
  it("opens no dialog for a file of no mesh format or one that fails to read", async () => {
    await connected();
    const pick = async (name: string, bytes: Uint8Array) => {
      useStore.setState({ status: null });
      setFileIO({ pick: async () => ({ name, bytes }), save: async () => null, confirm: () => true });
      await insertMesh();
      return useStore.getState();
    };
    const whole = cubeStl();
    const cut = await pick("Cut.stl", whole.subarray(0, whole.length - 20));
    expect(cut.dialog).toBeNull();
    expect(cut.status).toMatchObject({ error: true, text: "Insert Mesh: Cut.stl is not a mesh file this reads (STL, OBJ, PLY, 3MF, glTF, GLB)" });
    const points = new TextEncoder().encode("ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0 0\n1 0 0\n0 1 0\n");
    const cloud = await pick("Scan.ply", points);
    expect(cloud.dialog).toBeNull();
    expect(cloud.status).toMatchObject({ error: true, text: "Insert Mesh: Scan.ply: the PLY file has no faces: it is a point cloud, not a mesh" });
    expect(useStore.getState().snapshot!.steps).toEqual([]);
  });

  // Value: protects=the gap field takes a distance from 0 to 10 mm and nothing else, in the params and the preview, and
  // a unit that puts the mesh out of range shows the import's MeshReadError in the preview instead of throwing;
  // fails_when=a gap of 11, -1 or text reaches file.insert_mesh, or the preview throws on a mesh it cannot scale;
  // why_new=the happy path only sends gap 0; seam=insertMeshParams, insertMeshPreview; no_claim=the dialog's drawing.
  it("refuses a gap outside 0 to 10 mm and previews a unit that puts the mesh out of range as an error", async () => {
    await connected();
    setFileIO({ pick: async () => ({ name: "Huge.stl", bytes: cubeStl(1e8) }), save: async () => null, confirm: () => true });
    await insertMesh();
    const d = { ...(useStore.getState().dialog as InsertMeshState), units: "mm" as const };
    expect(insertMeshParams({ ...d, gap: "10" }, "assets/x.stl")).toMatchObject({ name: "Huge", params: { path: "assets/x.stl", name: "Huge", gap: 10, units: "mm" } });
    for (const gap of ["11", "-1", "", "wide", "10.001"]) {
      expect(insertMeshParams({ ...d, gap }, "assets/x.stl"), gap).toEqual({ error: "Gap: a distance in mm from 0 to 10" });
      expect(insertMeshPreview({ ...d, gap }), gap).toEqual({ error: "Gap: a distance in mm from 0 to 10" });
    }
    expect(insertMeshPreview(d)).toMatchObject({ meshes: [{ kind: "body", triangles: 12 }] });
    // An STL names no mesh, so the message says "the mesh".
    expect(insertMeshPreview({ ...d, units: "ft" })).toMatchObject({ format: "stl", error: expect.stringMatching(/^the mesh reaches 100000000 from the origin, .*; units that fit: mm, cm$/u) });
  });

  // Value: protects=OK on fields the import refuses keeps the dialog open with the refusal and lets go of the file's
  // bytes it put in the design's assets: a gap out of range (refused before the call) and a unit that puts the mesh
  // out of range (file.insert_mesh refused by the runtime, its "file.insert_mesh: " prefix dropped); fails_when=the
  // dialog closes on a refusal, the error is lost, or the asset stays in memory with no step naming it; why_new=the
  // happy path never reaches landInsertMesh's refusal branches; seam=landInsertMesh, the store's dropAsset, the
  // runtime's asset.drop.
  it("keeps the dialog open on a refused insert and drops the asset it added", async () => {
    const rt = await connected();
    const bytes = cubeStl(1e8);
    setFileIO({ pick: async () => ({ name: "Huge.stl", bytes }), save: async () => null, confirm: () => true });
    await insertMesh();
    const d = useStore.getState().dialog as InsertMeshState;
    const dropped: string[] = [];
    const real = useStore.getState().dropAsset;
    useStore.setState({ dropAsset: async (name: string) => (dropped.push(name), real(name)) });
    try {
      await landInsertMesh({ ...d, units: "mm", gap: "11" });
      expect(useStore.getState()).toMatchObject({ dialog: { kind: "insertMesh", file: "Huge.stl" }, dialogError: "Gap: a distance in mm from 0 to 10" });
      await landInsertMesh({ ...d, units: "ft", gap: "0" });
      const s = useStore.getState();
      expect(s.dialog).toMatchObject({ kind: "insertMesh", file: "Huge.stl" });
      expect(s.dialogError).toMatch(/^\/path must be a mesh file that imports: the mesh reaches 100000000 from the origin, which at ft is 30480000000 mm, past the limit of 1000000000 mm; units that fit: mm, cm, got "assets\/[0-9a-f]{64}\.stl"$/u);
      expect(s.dialogError).not.toMatch(/^file\.insert_mesh: /);
    } finally {
      useStore.setState({ dropAsset: real });
    }
    expect(dropped).toHaveLength(2);
    expect(dropped[0]).toMatch(/^assets\/[0-9a-f]{64}\.stl$/u);
    expect(dropped[1]).toBe(dropped[0]);
    expect(rt.handle({ kind: "asset", name: dropped[0]! })).toMatchObject({ kind: "asset", ok: false });
    expect(useStore.getState().snapshot!.steps).toEqual([]);
  });
});

describe("Insert Mesh of a file that states its unit", () => {
  // Value: protects=decision 45 in the dialog: a 3MF's stated unit is the default, and choosing another overrides it
  // for a file whose writer got it wrong (the command allows it); the file read for the preview goes when the dialog
  // closes; fails_when=the dialog drops the chosen unit for a 3MF, or keeps the decoded file after a cancel;
  // why_new=Codex's review of the branch; seam=insertMeshParams, insertMeshPreview, forgetMeshFile; no_claim=the
  // dialog's drawing.
  it("takes the 3MF's unit by default and another when chosen", async () => {
    await connected();
    const bytes = write3mf([{ name: "Lid", mesh: weldMesh(cubeSoup(), Array.from({ length: 36 }, (_, i) => i), 0) }], "mm").bytes;
    setFileIO({ pick: async () => ({ name: "Lid.3mf", bytes }), save: async () => null, confirm: () => true });
    await insertMesh();
    const d = useStore.getState().dialog as InsertMeshState;
    expect(d).toMatchObject({ format: "3mf", statedUnit: "mm", units: "" });
    expect(insertMeshParams(d, "assets/x.3mf")).toMatchObject({ params: { gap: 0 } });
    expect((insertMeshParams(d, "assets/x.3mf") as { params: Record<string, unknown> }).params["units"]).toBeUndefined();
    expect(insertMeshPreview(d)).toMatchObject({ unit: "mm", meshes: [{ size: [10, 10, 10] }] });
    const inches: InsertMeshState = { ...d, units: "in" };
    expect(insertMeshParams(inches, "assets/x.3mf")).toMatchObject({ params: { units: "in" } });
    expect(insertMeshPreview(inches)).toMatchObject({ unit: "in", meshes: [{ size: [254, 254, 254] }] });
    await landInsertMesh(inches);
    expect(useStore.getState().snapshot!.state.bodies.map((b) => [b.name, Math.round(b.measures.volume_mm3 ?? 0)])).toEqual([["Lid", 16_387_064]]);
    forgetMeshFile();
  });
});
