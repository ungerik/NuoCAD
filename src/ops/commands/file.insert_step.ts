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
//   src/ops/step.ts stepPaints): each body's and face's, shown as the design's looks show them, outside the chain
//   (Replayer.resolveLooks), in an assembly's parts as in a flat import.
// - `matrix` and `tolerance` are upstream's (the extensions plan's decision 53, wired once A1 and P1 were both on main):
//   `matrix` places the import's own component in the active component, a rigid 3×4 or 4×4 row-major placement, flat or
//   as rows, after `up`, checked rigid within `tolerance`; its translation entries may be length expressions, kept as
//   text in the step. A parameter change moves the import with them, unless its placement is grounded (the design's
//   first part is, by default) or was moved since; NuoCAD's builder amends the component's placing entry, where
//   upstream records an expressed move. Like every builder number in NuoCAD, `tolerance` takes an expression too.
// - `link` (step A3a, "Linked files (A3)" of the extensions plan): the core keeps the copy (the asset `path` names) and
//   the link as a record a host wrote (`{file, relative?, handle?}`: the MCP server turns `link: true` with a file path
//   into one, the app with a file handle); `link: true` that reached the core unrecorded is refused. When the file
//   changes, component.apply_link_update matches the new file's parts, placements, bodies and faces to the old ones and
//   writes what it matched as `bodies`, `parts`, `uses` and `next` (decision 55), so a matched body keeps its local name,
//   its step id and the references to it; this builder only follows those maps. An import without them builds as X2's
//   did: `body-<k>` from place k, `part-<n>` and `use-<n>` from the STEP entity numbers.
// - Not ported: `names` other than auto, `folder`, `split_to_files` and its options, `envelope`, the rigid group (component.unlock is not ported), `history`, `reader`, `exporter` and `pmi`; the
//   reply's step_import header, content_sha256 (the asset's name holds it), surface_bodies and `transform`.
// - `complex_unit_factors` is the mark upstream's import feature saves (#40672 at ca999a7d371d): the file's units are read
//   by their conversion factors, also one written as a complex instance, which OCCT reads as 1 mm (src/ops/stepUnits.ts).
//   A new import of a file with such a unit records it and gives it to its body steps; an import without it, made before,
//   keeps the size it had until Update Links reads its file anew.
// - `body_index` is upstream's: zero-based over the bodies in the kernel's order (solids, then surface bodies).
// - Product data, NuoCAD's own (owner, 2026-12-20): the import's component takes the part number (the file's `part_number`
//   property, else PRODUCT.id unless it is empty or repeats the name), description and revision (PRODUCT_DEFINITION_FORMATION.id) of the file's top product
//   as part properties when the step lands (src/ops/replay.ts importPartProperties, step.ts stepPartProperties); a
//   component.metadata.set after it changes them, and an amend to another file reads them again.

import { columnMajorProblem, isIdentityMat, isPlacement, MAX_ROTATION_TOLERANCE, mulMat, orthonormalised, readMat, ROTATION_TOLERANCE, tidyMat, type Mat34 } from "../../geom/placement.js";
import { MAX_COMPONENT_NAME } from "../components.js";
import { headerLine, MAX_GENERATED_STEPS_IMPORT, MAX_IMPORTED_NAME, placeholderName, stepBodyNames, type StepText } from "../step.js";
import type { StepPlan } from "../stepAssembly.js";
import { badParams } from "../errors.js";
import { BuildRefused, BUILDER_RESULT, defineCommand, type GeneratedStep } from "../registry.js";
import { array, coordinate, flag, integer, number, object, oneOf, optional, real, text, tuple, union, type Infer, type Schema } from "../schema.js";

const ID = "file.insert_step";

/** A placement's entries (occurrence.move's `matrix` forms): its translation entries (the last of each of the first three
 *  rows) a coordinate or a length expression, its rotation entries and a 4×4's last row numbers only, as upstream's
 *  component_matrix::with_exprs reads them. */
const ONLY_TRANSLATION = "a number: only matrix's translation entries (4, 8 and 12, or the last of each of the first three rows) take a length expression";
const R = real(undefined, ONLY_TRANSLATION);
const T = coordinate();
const row = (translation: boolean) => tuple([R, R, R, translation ? T : R]);
export const rigidMatrix = (description: string) => union(
  [tuple([R, R, R, T, R, R, R, T, R, R, R, T]), tuple([R, R, R, T, R, R, R, T, R, R, R, T, R, R, R, R]), tuple([row(true), row(true), row(true)]), tuple([row(true), row(true), row(true), row(false)])],
  "12 numbers (row-major 3×4, flat or as three rows) or 16 (a 4×4 ending [0, 0, 0, 1]); only the translation entries take a length expression",
  description,
);
const matrix = rigidMatrix("where the import's component is placed in the active component, after `up`: a rigid row-major 3×4 rotation and translation, or a 4×4 ending [0, 0, 0, 1], flat or as rows, as occurrence.move takes it; its translation entries (4, 8 and 12) may be length expressions, and the import follows their parameters when they change (unless its placement is grounded or was moved since); a scale, shear or mirror is refused");

export const moveBy = (description: string) => union(
  [tuple([T, T, T]), object({ x: T, y: T, z: T })],
  "[x, y, z] in mm, or {x, y, z}",
  description,
);
const translate = moveBy("where the import's component is moved to in the active component, after `up`, in mm: a matrix that only translates; its entries may be length expressions, and the import follows them as it follows matrix's; not with matrix");

/** Where the values place the import's component: `matrix`, or `translate` as one; null where they give neither, or
 *  numbers that are no matrix. */
export function placementOf(v: { readonly matrix?: unknown; readonly translate?: unknown }): Mat34 | null {
  if (v.matrix !== undefined) return readMat(v.matrix);
  if (v.translate === undefined) return null;
  const t = v.translate as readonly number[] | { readonly x: number; readonly y: number; readonly z: number };
  const [x, y, z] = Array.isArray(t) ? (t as readonly number[]) : [(t as { x: number }).x, (t as { y: number }).y, (t as { z: number }).z];
  return [1, 0, 0, x!, 0, 1, 0, y!, 0, 0, 1, z!];
}

/** A whole number of at least `min` that takes no expression (the matching writes it; a parameter never moves it). */
function whole(description: string, min = 1): Schema<number> {
  const base = real(description);
  const expected = `a whole number of at least ${min}`;
  return { ...base, check: (v, at) => (typeof v === "number" && Number.isSafeInteger(v) && v >= min ? null : { pointer: at, expected, got: v }), json: () => ({ ...base.json(), type: "integer", minimum: min }) };
}

/** The most entries a map the matching writes may hold: a body, part or placement per generated step. */
const MAX_MAP_ENTRIES = MAX_GENERATED_STEPS_IMPORT;
/** A generated step's local name as the matching writes it: `body-<n>`, `part-<n>` or `use-<n>`. */
const localOf = (prefix: "body" | "part" | "use", description: string): Schema<string> => {
  const base = text(40, description);
  const pattern = new RegExp(`^${prefix}-(top)?[1-9][0-9]*$`, "u");
  return { ...base, check: (v, at) => (typeof v === "string" && pattern.test(v) ? null : { pointer: at, expected: `${prefix}-<n>, a local name the import gives its step`, got: v }) };
};

/** The link a host recorded (the MCP server's file path, the app's file handle): where the file was read. */
export const linkRecord = object(
  {
    file: text(4096, "the linked file as the host read it: an absolute path (the MCP server), or the file's name (the app in a browser, which knows no path)"),
    relative: optional(text(4096, "the same file relative to the project file's folder, written when the design has a project file and the file lies in that folder or below it")),
    handle: optional(text(100, "the app in a browser: the id under which it keeps the file's handle (IndexedDB), written anew by each insert and relink")),
  },
  "a linked file's record",
);
export type LinkRecord = Infer<typeof linkRecord>;

/** What `complex_unit_factors` says, on an import and on each body step it makes. */
export const UNIT_FACTORS = "recorded by a new import of a file that needs it (default true there): the file's units are read by their conversion factors, also an inch whose factor is a complex instance (LENGTH_MEASURE_WITH_UNIT with MEASURE_WITH_UNIT), so its parts have their real size; false, or a saved step without it: such a unit is read as 1 mm, as it was before";

const params = object({
  path: text(200, "the STEP file: an asset of this design, assets/<sha256>.step (the runtime's asset.add puts a file's bytes in and names it; the MCP server does it for a file path)"),
  name: optional(text(200, "the new component's name, and its bodies' where the file names none (default Import; the app and the MCP server give the file's name)")),
  up: optional(oneOf(["z", "y"], "z (default: the file's axes are kept) or y (the file has Y up: its bodies are turned a quarter turn about X, Y becoming Z)")),
  body_index: optional(integer("only this body of the file, zero-based in the kernel's order (its solids, then its surface bodies); default every body; the file then comes in flat")),
  flatten: optional(flag("default false: an assembly's products become nested components, a part placed several times one component with a placement each; true: every body in the import's own component, a body per placement where the file places it")),
  matrix: optional(matrix),
  translate: optional(translate),
  tolerance: optional(number(`how far matrix's rotation may be from a rotation and still be taken (and made exact): above 0, at most ${MAX_ROTATION_TOLERANCE} (default ${ROTATION_TOLERANCE})`)),
  link: optional(
    union(
      [flag(), linkRecord],
      "true (the host keeps the link: the MCP server with a file path, the app with a file handle), false (a copy only, the default where no host can read the file again), or the link's record {file, relative?, handle?} a host wrote",
      "keep the file linked, so Update Links (component.update_links) reads it again when it changes: default true where the host can read the file again (the MCP server given a file path, the app with a file handle), false elsewhere; the design keeps a copy either way, so it opens and builds without the file",
    ),
  ),
  bodies: optional(array(object({ local: localOf("body", "the body's step's local name"), solid: whole("the body in the file: 1-based, in the kernel's order (its solids, then its surface bodies)"), name: optional(text(MAX_IMPORTED_NAME, "the name the body keeps (a matched body keeps the one it had); absent: named from the file, as a new body is")) }), { max: MAX_MAP_ENTRIES }, "written by the matching of a changed file (component.apply_link_update): each body's local name, so a body matched across revisions keeps its step; every body of the file has one")),
  parts: optional(array(object({ local: localOf("part", "the part's component.create's local name"), product: whole("its product definition's entity number in the file", -1_000_000) }), { max: MAX_MAP_ENTRIES }, "written by the matching of a changed file: each part's local name, by its product definition in the current file")),
  uses: optional(array(object({ local: localOf("use", "the further placement's occurrence.copy's local name"), usage: whole("its NEXT_ASSEMBLY_USAGE_OCCURRENCE's entity number in the file", -1_000_000) }), { max: MAX_MAP_ENTRIES }, "written by the matching of a changed file: each further placement's local name, by its usage in the current file")),
  next: optional(whole("written by the matching of a changed file: the next free number of a new local name")),
  complex_unit_factors: optional(flag(UNIT_FACTORS)),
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
  supported: ["path (a STEP asset of the design)", "name (the component's)", "up z|y", "body_index", "names: auto (a solid's own name, else the product's)", "surface bodies (shells in no solid)", "an assembly's products as nested components, a repeated part as one component with several placements", "flatten", "complex_unit_factors (upstream #40672 at ca999a7d371d): a length or angle unit whose conversion factor is a complex instance, or that is converted from a converted unit, at its real size", "the top product's part number, description and revision as the component's part properties (NuoCAD's)", "the file's colours of each body and face, with their opacity and name", "matrix (its translation entries numbers or length expressions that follow their parameters), tolerance", "translate ([x, y, z] or {x, y, z} in mm; NuoCAD's own: its entries may be length expressions)", "link (a record the host writes: the MCP server for a file path, the app for a file handle; Update Links reads it again, matching parts, placements, bodies and faces to the old file's, NuoCAD's own)"],
  rejected: [
    "IGES, FreeCAD and Rhino files, reader: cadmpeg (OCCT reads STEP only)",
    "names: solid|product|instance (auto only)",
    "folder, split_to_files, split_folder, overwrite, structure",
    "envelope, history, pmi",
  ],
  check(v) {
    if (v.link === true) return badParams(ID, "/link", "false, or the link's record {file, relative?, handle?}: only a host that reads files (the MCP server given a file path, the app with a file handle) keeps a link, and it writes the record", v.link);
    const dup = <T,>(list: readonly T[] | undefined, key: (x: T) => string | number) => {
      const seen = new Set<string | number>();
      for (const [i, x] of (list ?? []).entries()) {
        if (seen.has(key(x))) return i;
        seen.add(key(x));
      }
      return -1;
    };
    for (const [k, list, keys] of [["bodies", v.bodies, [(x: { local: string }) => x.local, (x: { solid: number }) => x.solid]], ["parts", v.parts, [(x: { local: string }) => x.local, (x: { product: number }) => x.product]], ["uses", v.uses, [(x: { local: string }) => x.local, (x: { usage: number }) => x.usage]]] as const) {
      for (const key of keys) {
        const i = dup(list as never[] | undefined, key as never);
        if (i >= 0) return badParams(ID, `/${k}/${i}`, "an entry whose local name and file entity no other entry has", (list as unknown[])[i]);
      }
    }
    if (v.tolerance !== undefined && !(Number.isFinite(v.tolerance) && v.tolerance > 0 && v.tolerance <= MAX_ROTATION_TOLERANCE)) return badParams(ID, "/tolerance", `a number above 0 and at most ${MAX_ROTATION_TOLERANCE}`, v.tolerance);
    if (v.matrix !== undefined && v.translate !== undefined) return badParams(ID, "/translate", "either matrix or translate, not both", v.translate);
    if (v.matrix === undefined) return null;
    const m = readMat(v.matrix);
    const columnMajor = m ? null : columnMajorProblem(v.matrix, v.tolerance);
    if (columnMajor) return badParams(ID, "/matrix", `a row-major matrix: this one ${columnMajor}`, v.matrix);
    if (!m || !isPlacement(m, v.tolerance ?? ROTATION_TOLERANCE)) return badParams(ID, "/matrix", "a rigid placement: a rotation (no scale, shear or mirror) within `tolerance`, and a translation within 1e9 mm", v.matrix);
    return null;
  },
  ownPlacement: placementOf,
  build(v, ctx): GeneratedStep[] {
    const up = v.up ?? "z";
    if (!ctx.stepFile) throw new BuildRefused(badParams(ID, "/path", "a runtime that reads STEP files", v.path));
    const factors = v.complex_unit_factors === true;
    const file = ctx.stepFile(v.path, up, factors);
    if ("error" in file) throw new BuildRefused(file.error);
    const count = file.solids + file.shells;
    if (v.body_index !== undefined && v.body_index < 0) throw new BuildRefused(badParams(ID, "/body_index", `a body of the file: 0 to ${count - 1}`, v.body_index));
    const plan = importPlan(v, file.plan);
    const maps = localMaps(v);
    if (plan) return assemblySteps(v.path, up, factors, plan, file.text, file.entities, v.name?.trim() || "Import", file.taken, maps);
    // A new body's name from the file steers clear of the names the matched bodies keep.
    const kept = keptNames(maps);
    const names = stepBodyNames(file.text, file.entities, v.name?.trim() || "Import", kept.size ? new Set([...file.taken, ...kept]) : file.taken);
    const picked = v.body_index === undefined ? names.map((_, k) => k) : [v.body_index];
    if (v.body_index !== undefined && v.body_index >= count) throw new BuildRefused(badParams(ID, "/body_index", `a body of the file: 0 to ${count - 1}`, v.body_index));
    if (picked.length > MAX_GENERATED_STEPS_IMPORT) throw new BuildRefused(badParams(ID, "/path", `a file of at most ${MAX_GENERATED_STEPS_IMPORT} bodies (this one holds ${count}); pick one with body_index`, v.path));
    return picked.map((k) => {
      const m = bodyLocal(maps, k, v.path);
      const name = m?.name ?? names[k]!;
      return {
        local: m?.local ?? `body-${k + 1}`,
        command: "file.import_body",
        params: { path: v.path, solid: k + 1, name, ...(up === "y" ? { up } : {}), ...(factors ? { complex_unit_factors: true } : {}) },
        intent: `body ${k + 1} of the STEP file: ${name}`,
      };
    });
  },
});

/** The product tree an import follows: the file's, unless the values bring it in flat (`flatten`, `body_index`) or the
 *  tree cannot be followed. */
export function importPlan(v: Pick<InsertStepParams, "flatten" | "body_index">, plan: StepPlan | { readonly error: string } | null): StepPlan | null {
  return v.flatten === true || v.body_index !== undefined || !plan || "error" in plan ? null : plan;
}

/** The local names the matching of a changed file wrote (`bodies`, `parts`, `uses`), by the file's entities; null for an
 *  import without them, which names its steps by place and entity number. */
export interface LocalMaps {
  readonly bodies: ReadonlyMap<number, { readonly local: string; readonly name?: string }>;
  readonly parts: ReadonlyMap<number, string>;
  readonly uses: ReadonlyMap<number, string>;
}

export function localMaps(v: Pick<InsertStepParams, "bodies" | "parts" | "uses">): LocalMaps | null {
  if (v.bodies === undefined) return null;
  return {
    bodies: new Map(v.bodies.map((b) => [b.solid, { local: b.local, ...(b.name !== undefined ? { name: b.name } : {}) }])),
    parts: new Map((v.parts ?? []).map((p) => [p.product, p.local])),
    uses: new Map((v.uses ?? []).map((u) => [u.usage, u.local])),
  };
}

/** Body `k`'s (0-based) entry in the maps, or null without maps; a body the maps leave out is refused (every body of the
 *  file has an entry once the matching wrote them). */
function bodyLocal(maps: LocalMaps | null, k: number, path: string): { local: string; name?: string } | null {
  if (!maps) return null;
  const m = maps.bodies.get(k + 1);
  if (!m) throw new BuildRefused(badParams(ID, "/bodies", `an entry for body ${k + 1} of the file (every body of ${path} has one)`, [...maps.bodies.keys()]));
  return m;
}

/** The names the matched bodies keep. */
function keptNames(maps: LocalMaps | null): Set<string> {
  return new Set([...(maps?.bodies.values() ?? [])].flatMap((b) => (b.name !== undefined ? [b.name] : [])));
}

/** A quarter turn about X, Y becoming Z (`up: y`), as the kernel turns a body read Y up. */
const Y_UP: Mat34 = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0];

/** The steps that bring an assembly in (stepAssemblyPlan): the top part's bodies in the import's own component, a
 *  component.create per part where the file first places it, an occurrence.copy per further placement, each part's
 *  bodies in its component in their own frame. `up: y` turns what stands in the import's own component. */
function assemblySteps(path: string, up: "z" | "y", factors: boolean, plan: StepPlan, text: StepText, entities: readonly (number | null)[], fallback: string, taken: ReadonlySet<string>, maps: LocalMaps | null): GeneratedStep[] {
  const out: GeneratedStep[] = [];
  const used = new Set([...taken, ...keptNames(maps)]);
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
      const m = bodyLocal(maps, k, path);
      const name = m?.name ?? unique((own !== undefined ? said(own) : null) ?? said(part.name) ?? fallback);
      out.push({
        local: m?.local ?? `body-${k + 1}`,
        command: "file.import_body",
        params: { path, solid: k + 1, name, ...(local ? { frame: "part" } : up === "y" ? { up } : {}), ...(factors ? { complex_unit_factors: true } : {}) },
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
        const childLocal = maps ? maps.parts.get(u.child) : `part-${tag(u.child)}`;
        if (childLocal === undefined) throw new BuildRefused(badParams(ID, "/parts", `an entry for product definition #${u.child} of the file`, [...maps!.parts.keys()]));
        made.set(u.child, childLocal);
        out.push({ local: childLocal, command: "component.create", params: { name, parent, activate: false, ...(isIdentityMat(at, 1e-12) ? {} : { transform: at }) }, ...(local ? { component: local } : {}), intent: `part ${name} of the STEP file` });
        emit(u.child, childLocal);
      } else {
        const useLocal = maps ? maps.uses.get(u.id) : `use-${tag(u.id)}`;
        if (useLocal === undefined) throw new BuildRefused(badParams(ID, "/uses", `an entry for NEXT_ASSEMBLY_USAGE_OCCURRENCE #${u.id} of the file`, [...maps!.uses.keys()]));
        out.push({ local: useLocal, command: "occurrence.copy", params: { component: `$${mine}`, parent, transform: at }, ...(local ? { component: local } : {}), intent: `part ${name} placed again` });
      }
    }
  };
  emit(plan.top, null);
  if (out.length > MAX_GENERATED_STEPS_IMPORT) throw new BuildRefused(badParams(ID, "/path", `a file the import makes at most ${MAX_GENERATED_STEPS_IMPORT} steps of (this one needs ${out.length}); bring it in with flatten: true, or one body with body_index`, path));
  return out;
}
