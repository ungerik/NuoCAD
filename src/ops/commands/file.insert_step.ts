// file.insert_step (upstream crates/engine/src/cmd/file.rs insert_step, at b01cd9515700, MIT OR Apache-2.0, taken under
// MIT; see NOTICE and ATTRIBUTION.md): a STEP file's bodies brought into the design in a new component named after the
// file (step X2 of docs/plans/2026-11-18-extensions-mesh-assemblies.md). The file is a design asset, `assets/<sha256>.step`,
// kept beside the log and saved in the project file, so the design replays from the same bytes wherever it opens.
//
// It is a step that owns others, as an extension step does (registry `build`, `component: "own"`): it makes its own
// component, and one file.import_body step in it per body of the file, each an ordinary one-body step known by its own
// step id (owner decision 2026-12-20: one body per solid). An amend rebuilds them by difference (a new name renames the
// component and the bodies the file did not name), a retract takes them all away, and each is locked against changes of
// its own. An imported body's faces are named `f1`, `f2`… in the file's order, its edges and corners by their faces, and
// sketches, fillets and holes may use them (owner decision 2026-12-20): the file is fixed by its hash, so the numbering
// moves only when the step is amended to another file.
//
// Its bodies are named as upstream's `names: auto` names them (src/ops/step.ts stepBodyNames): a solid's own name (the
// entity the reader made it of, never its position), else the file's one product's, else the import's name, each made
// unique with ` 2`, ` 3`…; the solids first, then the shells
// that lie in no solid (surface bodies), in the kernel's order; a closed shell outside any solid comes in as a solid.
//
// Where NuoCAD differs:
// - The core reads no files: `path` names the asset (the runtime's asset.add puts the bytes in; the app's Insert STEP and
//   the MCP server do it for a file).
// - OCCT's reader (STEPControl_Reader), not upstream's: no IGES, FreeCAD or Rhino files, no `reader: cadmpeg`; the
//   reader keeps no product structure, so an assembly comes in flat in one component (as upstream's `flatten: true`, but
//   without the product prefixes), a part placed several times as one body per placement; no colours or PMI.
// - Not ported: `names` other than auto, `flatten` (always flat), `folder`, `split_to_files` and its options, `matrix`
//   and `tolerance` (no occurrences before A1), `envelope`, `link` (a copy is always kept), `history`, `reader`,
//   `exporter` and `pmi`; the reply's step_import header, content_sha256 (the asset's name holds it) and surface_bodies.
// - `body_index` is upstream's: zero-based over the bodies in the kernel's order (solids, then surface bodies).
// - Product data, NuoCAD's own (owner, 2026-12-20): the import's component takes the part number (PRODUCT.id, unless it
//   is empty or repeats the name), description and revision (PRODUCT_DEFINITION_FORMATION.id) of the file's top product
//   as part properties when the step lands (src/ops/replay.ts importPartProperties, step.ts stepPartProperties); a
//   component.metadata.set after it changes them, and an amend to another file reads them again.

import { MAX_GENERATED_STEPS_IMPORT, stepBodyNames } from "../step.js";
import { badParams } from "../errors.js";
import { BuildRefused, BUILDER_RESULT, defineCommand, type GeneratedStep } from "../registry.js";
import { integer, object, oneOf, optional, text, type Infer } from "../schema.js";

const ID = "file.insert_step";

const params = object({
  path: text(200, "the STEP file: an asset of this design, assets/<sha256>.step (the runtime's asset.add puts a file's bytes in and names it; the MCP server does it for a file path)"),
  name: optional(text(200, "the new component's name, and its bodies' where the file names none (default Import; the app and the MCP server give the file's name)")),
  up: optional(oneOf(["z", "y"], "z (default: the file's axes are kept) or y (the file has Y up: its bodies are turned a quarter turn about X, Y becoming Z)")),
  body_index: optional(integer("only this body of the file, zero-based in the kernel's order (its solids, then its surface bodies); default every body")),
});

export type InsertStepParams = Infer<typeof params>;

export const fileInsertStep = defineCommand({
  id: ID,
  effects: "mutating",
  summary: "Brings a STEP file's bodies into the design, in a new component named after the file, one Import step per body.",
  params,
  result: BUILDER_RESULT,
  component: "own",
  componentName: "Import",
  supported: ["path (a STEP asset of the design)", "name (the component's)", "up z|y", "body_index", "names: auto (a solid's own name, else the product's)", "surface bodies (shells in no solid)", "the top product's part number, description and revision as the component's part properties (NuoCAD's)"],
  rejected: [
    "IGES, FreeCAD and Rhino files, reader: cadmpeg (OCCT reads STEP only)",
    "names: solid|product|instance (auto only)",
    "flatten: false (OCCT's reader keeps no product structure: every import is flat)",
    "folder, split_to_files, split_folder, overwrite, structure",
    "matrix, tolerance (no occurrences before step A1)",
    "envelope, link (a copy is always kept), history, pmi",
  ],
  build(v, ctx): GeneratedStep[] {
    const up = v.up ?? "z";
    if (!ctx.stepFile) throw new BuildRefused(badParams(ID, "/path", "a runtime that reads STEP files", v.path));
    const file = ctx.stepFile(v.path, up);
    if ("error" in file) throw new BuildRefused(file.error);
    const count = file.solids + file.shells;
    if (v.body_index !== undefined && v.body_index < 0) throw new BuildRefused(badParams(ID, "/body_index", `a body of the file: 0 to ${count - 1}`, v.body_index));
    const names = stepBodyNames(file.text, file.entities, v.name?.trim() || "Import", file.taken);
    const picked = v.body_index === undefined ? names.map((_, k) => k) : [v.body_index];
    if (v.body_index !== undefined && v.body_index >= count) throw new BuildRefused(badParams(ID, "/body_index", `a body of the file: 0 to ${count - 1}`, v.body_index));
    if (picked.length > MAX_GENERATED_STEPS_IMPORT) throw new BuildRefused(badParams(ID, "/path", `a file of at most ${MAX_GENERATED_STEPS_IMPORT} bodies (this one holds ${count}); pick one with body_index`, v.path));
    return picked.map((k) => ({
      local: `body-${k + 1}`,
      command: "file.import_body",
      params: { path: v.path, solid: k + 1, name: names[k]!, ...(up === "y" ? { up } : {}) },
      intent: `body ${k + 1} of the STEP file: ${names[k]}`,
    }));
  },
});
