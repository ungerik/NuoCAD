// file.stl_to_step (upstream crates/engine/src/cmd/file.rs stl_to_step, at b01cd9515700, MIT OR Apache-2.0, taken under
// MIT; see NOTICE and ATTRIBUTION.md): an STL file as a STEP file, each of its closed meshes rebuilt as a solid of flat
// faces (step M5 of docs/plans/2026-11-18-extensions-mesh-assemblies.md, decision 44: mesh.convert's faceted solid, the
// one conversion ported). Upstream converts in a temporary design and leaves the open one unchanged; so does this: the
// meshes are imported, converted and written here, and nothing lands in the log.
//
// Where NuoCAD differs:
// - The core reads and writes no files, so it is a read, as file.export_step is: `input` names an STL asset of the
//   design (the MCP server puts a file path's bytes in for the call and lets them go again), `output` is refused and the
//   file comes back as `data`. With no output path to name it, `name` gives the product's name and the header's file
//   name (upstream: the output's file stem).
// - `units` is required (decision 45: an STL does not say its unit; upstream takes millimetres).
// - `tolerance` is a number of millimetres (upstream: a length expression, "0.05 mm").
// - The meshes are welded where their points are equal (upstream's rule, file.insert_mesh's gap 0).
// - No app command yet (TODOS.md): upstream's File › Convert STL to STEP opens two file pickers.

import { KernelFailure } from "../../kernel/types.js";
import { meshAssetFormat } from "../assets.js";
import { badParams, fail, kernelFailed, ok } from "../errors.js";
import { defineCommand } from "../registry.js";
import { DEFAULT_CONVERT_TOLERANCE, MESH_READING, meshWarning } from "../../mesh/import.js";
import { array, integer, literal, nullable, number, object, oneOf, optional, string, text, type Infer } from "../schema.js";
import { importedName, uniqueBodyNames, withStepHeader } from "../step.js";
import { INSERT_MESH_UNITS } from "./file.insert_mesh.js";

const ID = "file.stl_to_step";

const params = object({
  input: text(200, "the STL file: an asset of this design, assets/<sha256>.stl (the runtime's asset.add puts a file's bytes in and names it; the MCP server does it for a file path)"),
  output: optional(literal(null, "refused unless null: NuoCAD's core writes no files; the STEP file comes back as `data` for the caller to save")),
  units: oneOf(INSERT_MESH_UNITS, "the unit the STL's coordinates are in (required: the file does not say)"),
  tolerance: optional(nullable(number("how far the solid's flat faces may lie from the mesh's triangles, in mm, above 0 and at most 10 (default 0.05)"))),
  name: optional(nullable(text(200, "the product's name and the file name the header gives (`<name>.step`); default the one body's name, else \"design\" (the MCP server gives the input's file name)"))),
});

const result = object({
  input: string("the STL asset converted"),
  format: oneOf(["Step"], "the file's format, as upstream names it"),
  name: string("the product's name"),
  encoding: oneOf(["text"], "`data` holds the file's text"),
  data: string("the STEP file"),
  bytes: integer("the file's size in bytes"),
  converted_bodies: array(string("a solid of the file, named after its STL solid")),
  warnings: array(string("what the conversion changed: triangles the weld dropped or turned")),
});

export type StlToStepParams = Infer<typeof params>;
export type StlToStep = Infer<typeof result>;

export const fileStlToStep = defineCommand({
  id: ID,
  effects: "read-only",
  summary: "An STL file as a STEP file (AP242, mm), each closed mesh rebuilt as a solid of flat faces, returned for the caller to save; the open design is unchanged.",
  params,
  result,
  supported: ["input (an STL asset of the design)", "units mm|cm|m|in|ft (required)", "tolerance (mm, default 0.05)", "name (the product's name, for the output's file stem)"],
  rejected: [
    "output (NuoCAD's core writes no files: the STEP file comes back as `data`, and the caller saves it)",
    "an STL without units (upstream takes millimetres)",
    "tolerance as a length expression (a number of mm)",
  ],
  check(v) {
    if (meshAssetFormat(v.input) !== "stl") return badParams(ID, "/input", "an STL (.stl) file: an asset of this design, assets/<sha256>.stl (the runtime's asset.add request puts its bytes in; the MCP server does it for a file path)", v.input);
    const t = v.tolerance;
    if (t !== undefined && t !== null && !(Number.isFinite(t) && t > 0 && t <= 10)) return badParams(ID, "/tolerance", "a length above 0 and at most 10 mm", t);
    if (v.name !== undefined && v.name !== null && !v.name.trim()) return badParams(ID, "/name", "a name with a character other than white space", v.name);
    return null;
  },
  read: (p, doc) => {
    const tolerance = p.tolerance ?? DEFAULT_CONVERT_TOLERANCE;
    const file = doc.replayer.meshFile(p.input, { gap: 0, units: p.units }, MESH_READING);
    if ("error" in file) return fail(badParams(ID, "/input", `an STL file the reader takes (${file.error})`, p.input));
    if (!file.meshes.length) return fail(badParams(ID, "/input", "an STL with a mesh in it: the STL contains no mesh bodies", p.input));
    const open = file.meshes.find((m) => m.kind !== "body");
    const names = uniqueBodyNames(file.meshes.map((m) => importedName(m.name) || importedName(p.name ?? "") || "Body"), new Set());
    if (open) {
      const k = file.meshes.indexOf(open);
      return fail(badParams(ID, "/input", `an STL of closed meshes: ${meshWarning(names[k]!, open)?.split(": it has no volume")[0] ?? `mesh ${names[k]} is open`}, and only a closed mesh converts to a solid`, p.input));
    }
    const warnings = [...file.warnings, ...file.meshes.flatMap((m, k) => meshWarning(names[k]!, m) ?? [])];
    const name = p.name ?? (names.length === 1 ? names[0]! : "design");
    let written: string;
    try {
      const bodies = file.meshes.map((m, k) => ({ name: names[k]!, body: doc.replayer.meshSolid(m.mesh, tolerance) }));
      written = doc.replayer.stepText(name, bodies);
    } catch (e) {
      if (!(e instanceof KernelFailure)) throw e;
      return fail(kernelFailed(ID, `the meshes did not convert to solids: ${e.detail}`, "import the STL with file.insert_mesh and look at it, or try a larger tolerance", e.message));
    }
    const data = withStepHeader(written, { fileName: `${name}.step` });
    return ok({ input: p.input, format: "Step" as const, name, encoding: "text" as const, data, bytes: data.length, converted_bodies: names, warnings });
  },
});
