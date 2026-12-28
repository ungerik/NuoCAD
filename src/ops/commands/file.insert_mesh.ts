// file.insert_mesh (upstream crates/engine/src/cmd/file.rs insert_mesh and add_mesh, at b01cd9515700, MIT OR
// Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): a mesh file's meshes brought into the design as mesh
// bodies, in a new component named after the file (step M3 of docs/plans/2026-11-18-extensions-mesh-assemblies.md,
// "Mesh primitives"). The file is a design asset, `assets/<sha256>.<format>`, kept beside the log and saved in the
// project file; replay imports it again from those bytes (decision 42), so the design stores no welded mesh.
//
// It is an owner step, as file.insert_step is (registry `build`, `component: "own"`): its own component, and one
// file.import_mesh step in it per mesh of the file, each locked; an amend rebuilds them by difference, a retract takes
// them all away. A closed mesh comes in as a mesh body (MeshBody), an open one as a mesh surface (MeshSurface), its open
// edges said in its step's warning with where the first are.
//
// Its file.import_mesh steps record the way an OBJ's or PLY's faces are read (`decided.reading`, src/mesh/read/types.ts
// MeshReading): replay reads the file again, so a design saved before concave faces kept their notch (upstream #37681)
// keeps the shape it had, an amend of the import's values included; another file in `path` is read today's way.
//
// Where NuoCAD differs:
// - The core reads no files: `path` names the asset (the runtime's asset.add puts the bytes in; the app's Insert Mesh
//   and the MCP server do it for a file).
// - `gap` is required (decision 14): points closer than it on every axis join. 0 joins only equal points, upstream's
//   rule, which leaves an STL that its writer rounded open.
// - An STL, OBJ or PLY file without `units` is refused (decision 45): upstream takes it as millimetres. For a 3MF or glTF
//   file, which states its unit, `units` overrides that unit (decision 45); upstream refuses it there.
// - Each mesh is its own body and step (one body per mesh, as file.insert_step makes one per solid); a glTF comes in flat,
//   one body per placed mesh (decision 43), without its node tree as components.
// - A file of another format, a glTF in several files or a compressed one is made into a .glb before it is put in
//   (src/formats/convert.ts, decision 71 of the extensions plan); `source` then says what it was.
// - A glTF's materials and images come in with its meshes (src/mesh/paint.ts, decision 69), drawn where the design gives
//   the body no look.
// - Not ported: OpenUSD files and `geometry`, `origin`, `crease_angle_degrees` (the display splits smooth regions at 30°),
//   and the reply's per-mesh header (its bodies, units and stand_up are in the steps it generated).

import { BuildRefused, BUILDER_RESULT, defineCommand, type GeneratedStep } from "../registry.js";
import { badParams } from "../errors.js";
import { meshAssetFormat } from "../assets.js";
import { importedName, MAX_GENERATED_STEPS_IMPORT, uniqueBodyNames } from "../step.js";
import { nullable, number, object, oneOf, optional, text, type Infer } from "../schema.js";
import { MAX_MESH_GAP } from "../../mesh/import.js";

const ID = "file.insert_mesh";

/** The units a file's coordinates may be named in (upstream's point-cloud UNITS). */
export const INSERT_MESH_UNITS = ["mm", "cm", "m", "in", "ft"] as const;

const params = object({
  path: text(200, "the mesh file: an asset of this design, assets/<sha256>.stl, .obj, .ply, .3mf, .gltf or .glb (the runtime's asset.add puts a file's bytes in and names it). The MCP server takes a file path here too, a Blender file's (.blend) as well, a glTF with its .bin and images beside it, or a .zip of one: it converts what needs it and names the asset"),
  name: optional(text(200, "the new component's name, and its bodies' where the file names none (default Import; the app and the MCP server give the file's name)")),
  units: optional(oneOf(INSERT_MESH_UNITS, "the unit the file's coordinates are in: required for an STL, OBJ or PLY (the file does not say); for a 3MF or glTF, which states its own, it overrides that unit")),
  gap: number("points closer than this on every axis (mm, after scaling) become one vertex, from 0 to 10; 0 joins only equal points"),
  up: optional(oneOf(["z", "y"], "glTF only: y (default: the format's own, turned a quarter turn about X so Y becomes Z) or z (the file's axes are kept)")),
  source: optional(nullable(object({
    file: text(255, "the name of the file it was"),
    format: text(16, "its format (blend, gltf, zip)"),
    by: optional(text(200, "the extension that read it, with its version")),
  }, "what the asset was made from, when it was converted from another file; a note that changes nothing built (the app and the MCP server give it)"))),
});

export type InsertMeshParams = Infer<typeof params>;

export const fileInsertMesh = defineCommand({
  id: ID,
  effects: "mutating",
  summary: "Brings a mesh file's meshes (STL, OBJ, PLY, 3MF, glTF) into the design as mesh bodies, in a new component named after the file, one Import step per mesh.",
  params,
  result: BUILDER_RESULT,
  component: "own",
  componentName: "Import",
  supported: ["path (a mesh asset of the design: .stl, .obj, .ply, .3mf, .gltf, .glb)", "name (the component's)", "units mm|cm|m|in|ft (required for STL, OBJ and PLY; overrides a 3MF's or glTF's own)", "gap (required: the weld's)", "up z|y (glTF)", "source (NuoCAD's: the file a converted asset was made from, kept for people and agents to read; it changes nothing built)"],
  rejected: [
    "OpenUSD files (.usd, .usda, .usdc, .usdz) and geometry: exact",
    "an STL, OBJ or PLY file without units (upstream takes millimetres)",
    "origin, crease_angle_degrees",
  ],
  check(v) {
    if (!(Number.isFinite(v.gap) && v.gap >= 0 && v.gap <= MAX_MESH_GAP)) return badParams(ID, "/gap", `0 to ${MAX_MESH_GAP} mm: points closer than this become one vertex`, v.gap);
    const format = meshAssetFormat(v.path);
    if (!format) return badParams(ID, "/path", "a mesh asset of this design, assets/<sha256>.stl, .obj, .ply, .3mf, .gltf or .glb: put the file's bytes in first (the runtime's asset.add request; the MCP server does it for a file path)", v.path);
    const stated = format === "3mf" || format === "gltf" || format === "glb";
    if (v.units === undefined && !stated) return badParams(ID, "/units", `the unit the ${format.toUpperCase()} file's coordinates are in (${INSERT_MESH_UNITS.join(", ")}): the file does not say`, null);
    if (v.up !== undefined && format !== "gltf" && format !== "glb") return badParams(ID, "/up", "no up: `up` applies to glTF files only", v.up);
    return null;
  },
  build(v, ctx): GeneratedStep[] {
    if (!ctx.meshFile) throw new BuildRefused(badParams(ID, "/path", "a runtime that reads mesh files", v.path));
    const file = ctx.meshFile(v.path, { gap: v.gap, ...(v.units !== undefined ? { units: v.units } : {}), ...(v.up !== undefined ? { up: v.up } : {}) });
    if ("error" in file) throw new BuildRefused(file.error);
    if (file.meshes.length > MAX_GENERATED_STEPS_IMPORT) throw new BuildRefused(badParams(ID, "/path", `a file of at most ${MAX_GENERATED_STEPS_IMPORT} meshes (this one holds ${file.meshes.length})`, v.path));
    const fallback = v.name?.trim() || "Import";
    const names = uniqueBodyNames(file.meshes.map((m) => importedName(m.name) || importedName(fallback)), file.taken);
    return file.meshes.map((m, k) => ({
      local: `mesh-${m.index + 1}`,
      command: "file.import_mesh",
      // The unit and up axis the import took, written out: the step says what it read the file as.
      params: { path: v.path, mesh: m.index + 1, name: names[k]!, units: file.unit, gap: v.gap, up: file.up },
      intent: `mesh ${m.index + 1} of the ${file.format.toUpperCase()} file: ${names[k]} (${m.kind === "body" ? "a closed mesh body" : "an open mesh surface"} of ${m.triangles} triangles)`,
    }));
  },
});
