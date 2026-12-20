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
// - An assembly (the extensions plan's "STEP assemblies (after A1)") comes in as upstream's does: the top product is the
//   import's own component, each product placed in it a component inside it, placed where the file places it, a product
//   placed several times one component with an occurrence.copy per further placement, its bodies once, each in its own
//   part's frame (file.import_body `frame: part`). OCCT's reader binds no STEPCAFControl_Reader, so the tree comes from
//   the file's text (src/ops/stepAssembly.ts) and is checked against the bodies OCCT placed: a tree it cannot follow,
//   or that disagrees with them, comes in flat with a warning saying why. A file of several top products makes each a
//   component in the import's own. `flatten: true` and `body_index` come in flat: one component, a body per placement.
// - OCCT's reader (STEPControl_Reader), not upstream's: no IGES, FreeCAD or Rhino files, no `reader: cadmpeg`; no PMI; a
//   flat import's bodies take no product prefix. Its colours are read from the file's text instead (extensions plan AP3,
//   src/ops/step.ts stepPaint): each body's and face's, shown as the design's looks show them, outside the chain
//   (Replayer.resolveLooks), in an assembly's parts as in a flat import.
// - `matrix` and `tolerance` are upstream's (the extensions plan's decision 53, wired once A1 and P1 were both on main):
//   `matrix` places the import's own component in the active component, a rigid 3×4 or 4×4 row-major placement, flat or
//   as rows, after `up`, checked rigid within `tolerance`; its translation entries may be length expressions, kept as
//   text in the step. A parameter change moves the import with them, unless its placement is grounded (the design's
//   first part is, by default) or was moved since; NuoCAD's builder amends the component's placing entry, where
//   upstream records an expressed move. Like every builder number in NuoCAD, `tolerance` takes an expression too.
// - Not ported: `names` other than auto, `folder`, `split_to_files` and its options, `envelope`, `link` (a copy is
//   always kept), the rigid group (component.unlock is not ported), `history`, `reader`, `exporter` and `pmi`; the
//   reply's step_import header, content_sha256 (the asset's name holds it), surface_bodies and `transform`.
// - `body_index` is upstream's: zero-based over the bodies in the kernel's order (solids, then surface bodies).
// - Product data, NuoCAD's own (owner, 2026-12-20): the import's component takes the part number (PRODUCT.id, unless it
//   is empty or repeats the name), description and revision (PRODUCT_DEFINITION_FORMATION.id) of the file's top product
//   as part properties when the step lands (src/ops/replay.ts importPartProperties, step.ts stepPartProperties); a
//   component.metadata.set after it changes them, and an amend to another file reads them again.

import { isIdentityMat, isPlacement, MAX_ROTATION_TOLERANCE, mulMat, orthonormalised, readMat, ROTATION_TOLERANCE, tidyMat, type Mat34 } from "../../geom/placement.js";
import { MAX_COMPONENT_NAME } from "../components.js";
import { headerLine, MAX_GENERATED_STEPS_IMPORT, MAX_IMPORTED_NAME, placeholderName, stepBodyNames, type StepText } from "../step.js";
import type { StepPlan } from "../stepAssembly.js";
import { badParams } from "../errors.js";
import { BuildRefused, BUILDER_RESULT, defineCommand, type GeneratedStep } from "../registry.js";
import { coordinate, flag, integer, number, object, oneOf, optional, real, text, tuple, union, type Infer } from "../schema.js";

const ID = "file.insert_step";

/** A placement's entries (occurrence.move's `matrix` forms): its translation entries (the last of each of the first three
 *  rows) a coordinate or a length expression, its rotation entries and a 4×4's last row numbers only, as upstream's
 *  component_matrix::with_exprs reads them. */
const ONLY_TRANSLATION = "a number: only matrix's translation entries (4, 8 and 12, or the last of each of the first three rows) take a length expression";
const R = real(undefined, ONLY_TRANSLATION);
const T = coordinate();
const row = (translation: boolean) => tuple([R, R, R, translation ? T : R]);
const matrix = union(
  [tuple([R, R, R, T, R, R, R, T, R, R, R, T]), tuple([R, R, R, T, R, R, R, T, R, R, R, T, R, R, R, R]), tuple([row(true), row(true), row(true)]), tuple([row(true), row(true), row(true), row(false)])],
  "12 numbers (row-major 3×4, flat or as three rows) or 16 (a 4×4 ending [0, 0, 0, 1]); only the translation entries take a length expression",
  "where the import's component is placed in the active component, after `up`: a rigid row-major 3×4 rotation and translation, or a 4×4 ending [0, 0, 0, 1], flat or as rows, as occurrence.move takes it; its translation entries (4, 8 and 12) may be length expressions, and the import follows their parameters when they change (unless its placement is grounded or was moved since); a scale, shear or mirror is refused",
);

const params = object({
  path: text(200, "the STEP file: an asset of this design, assets/<sha256>.step (the runtime's asset.add puts a file's bytes in and names it; the MCP server does it for a file path)"),
  name: optional(text(200, "the new component's name, and its bodies' where the file names none (default Import; the app and the MCP server give the file's name)")),
  up: optional(oneOf(["z", "y"], "z (default: the file's axes are kept) or y (the file has Y up: its bodies are turned a quarter turn about X, Y becoming Z)")),
  body_index: optional(integer("only this body of the file, zero-based in the kernel's order (its solids, then its surface bodies); default every body; the file then comes in flat")),
  flatten: optional(flag("default false: an assembly's products become nested components, a part placed several times one component with a placement each; true: every body in the import's own component, a body per placement where the file places it")),
  matrix: optional(matrix),
  tolerance: optional(number(`how far matrix's rotation may be from a rotation and still be taken (and made exact): above 0, at most ${MAX_ROTATION_TOLERANCE} (default ${ROTATION_TOLERANCE})`)),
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
  supported: ["path (a STEP asset of the design)", "name (the component's)", "up z|y", "body_index", "names: auto (a solid's own name, else the product's)", "surface bodies (shells in no solid)", "an assembly's products as nested components, a repeated part as one component with several placements", "flatten", "the top product's part number, description and revision as the component's part properties (NuoCAD's)", "the file's colours of each body and face, with their opacity and name", "matrix (its translation entries numbers or length expressions that follow their parameters), tolerance"],
  rejected: [
    "IGES, FreeCAD and Rhino files, reader: cadmpeg (OCCT reads STEP only)",
    "names: solid|product|instance (auto only)",
    "folder, split_to_files, split_folder, overwrite, structure",
    "envelope, link (a copy is always kept), history, pmi",
  ],
  check(v) {
    if (v.tolerance !== undefined && !(Number.isFinite(v.tolerance) && v.tolerance > 0 && v.tolerance <= MAX_ROTATION_TOLERANCE)) return badParams(ID, "/tolerance", `a number above 0 and at most ${MAX_ROTATION_TOLERANCE}`, v.tolerance);
    if (v.matrix === undefined) return null;
    const m = readMat(v.matrix);
    if (!m || !isPlacement(m, v.tolerance ?? ROTATION_TOLERANCE)) return badParams(ID, "/matrix", "a rigid placement: a rotation (no scale, shear or mirror) within `tolerance`, and a translation within 1e9 mm", v.matrix);
    return null;
  },
  ownPlacement: (v) => (v.matrix === undefined ? null : readMat(v.matrix)),
  build(v, ctx): GeneratedStep[] {
    const up = v.up ?? "z";
    if (!ctx.stepFile) throw new BuildRefused(badParams(ID, "/path", "a runtime that reads STEP files", v.path));
    const file = ctx.stepFile(v.path, up);
    if ("error" in file) throw new BuildRefused(file.error);
    const count = file.solids + file.shells;
    if (v.body_index !== undefined && v.body_index < 0) throw new BuildRefused(badParams(ID, "/body_index", `a body of the file: 0 to ${count - 1}`, v.body_index));
    const plan = v.flatten === true || v.body_index !== undefined || !file.plan || "error" in file.plan ? null : file.plan;
    if (plan) return assemblySteps(v.path, up, plan, file.text, file.entities, v.name?.trim() || "Import", file.taken);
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

/** A quarter turn about X, Y becoming Z (`up: y`), as the kernel turns a body read Y up. */
const Y_UP: Mat34 = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0];

/** The steps that bring an assembly in (stepAssemblyPlan): the top part's bodies in the import's own component, a
 *  component.create per part where the file first places it, an occurrence.copy per further placement, each part's
 *  bodies in its component in their own frame. `up: y` turns what stands in the import's own component. */
function assemblySteps(path: string, up: "z" | "y", plan: StepPlan, text: StepText, entities: readonly (number | null)[], fallback: string, taken: ReadonlySet<string>): GeneratedStep[] {
  const out: GeneratedStep[] = [];
  const used = new Set(taken);
  const clip = (name: string, max: number) => (name.length > max ? name.slice(0, max).trimEnd() : name);
  const unique = (w: string) => {
    let name = w;
    for (let k = 2; used.has(name); k++) name = `${w} ${k}`;
    used.add(name);
    return name;
  };
  const said = (name: string, max = MAX_IMPORTED_NAME) => (placeholderName(name) ? null : clip(headerLine(name), max) || null);
  const compFallback = clip(fallback, MAX_COMPONENT_NAME) || "Import";
  const made = new Map<number, string>();
  const tag = (n: number) => (n < 0 ? `top${-n}` : String(n));
  const emit = (pd: number, local: string | null) => {
    const part = plan.parts.get(pd)!;
    for (const k of part.bodies) {
      const entity = entities[k];
      const own = entity === null || entity === undefined ? undefined : text.named.get(entity);
      const name = unique((own !== undefined ? said(own) : null) ?? said(part.name) ?? fallback);
      out.push({
        local: `body-${k + 1}`,
        command: "file.import_body",
        params: { path, solid: k + 1, name, ...(local ? { frame: "part" } : up === "y" ? { up } : {}) },
        ...(local ? { component: local } : {}),
        intent: `body ${k + 1} of the STEP file: ${name}`,
      });
    }
    for (const u of part.uses) {
      // What stands in the import's own component is turned with it.
      const at = tidyMat(orthonormalised(local === null && up === "y" ? mulMat(Y_UP, u.placement) : u.placement));
      const parent = local === null ? "$component" : `$${local}`;
      const child = plan.parts.get(u.child)!;
      const name = said(child.name, MAX_COMPONENT_NAME) ?? compFallback;
      const mine = made.get(u.child);
      if (mine === undefined) {
        const childLocal = `part-${tag(u.child)}`;
        made.set(u.child, childLocal);
        out.push({ local: childLocal, command: "component.create", params: { name, parent, activate: false, ...(isIdentityMat(at, 1e-12) ? {} : { transform: at }) }, ...(local ? { component: local } : {}), intent: `part ${name} of the STEP file` });
        emit(u.child, childLocal);
      } else {
        out.push({ local: `use-${tag(u.id)}`, command: "occurrence.copy", params: { component: `$${mine}`, parent, transform: at }, ...(local ? { component: local } : {}), intent: `part ${name} placed again` });
      }
    }
  };
  emit(plan.top, null);
  if (out.length > MAX_GENERATED_STEPS_IMPORT) throw new BuildRefused(badParams(ID, "/path", `a file the import makes at most ${MAX_GENERATED_STEPS_IMPORT} steps of (this one needs ${out.length}); bring it in with flatten: true, or one body with body_index`, path));
  return out;
}
