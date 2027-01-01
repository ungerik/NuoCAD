// Designs linked into a design, and components that are separate files (step A3b of "Linked designs (A3b)" in
// docs/plans/2026-11-18-extensions-mesh-assemblies.md): what each command takes and answers; cadops.ts runs them, and a
// host that reads files turns a path into an asset before and writes the files that come out. Ported from solidcraft at
// ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md):
// crates/engine/src/cmd/component_link.rs (insert_design, link_mode, copies, replace_with_link),
// crates/engine/src/cmd/link_parameters.rs, crates/engine/src/cmd/component_extract.rs and crates/engine/src/cmd/file.rs
// (package).
//
// component.insert_design is a step that owns others, as file.insert_step is: it makes its own component and one
// file.import_design_body step in it per finished body of the linked design, each known by the step that made the body
// there, so what is built on a body stays on it when the link is read again. With `structure` the linked design's own
// components and their placements are steps too. The other design is built from its history on its own (linkedDesign.ts).
//
// Where NuoCAD differs:
// - The linked design's joints stay in its file: `flexible` keeps the components and says that they stand still. An edit of
//   that design (component.edit_in_place) moves them.
// - A design has no configurations: `configuration` and `configuration_identity` are refused.
// - `document` (a design open in the session without a file) is refused: the design is given as a file.
// - What fails in the linked design is a warning and the bodies that build come in; upstream refuses such a design unless
//   `allow_failing_features`. Opening a design never refuses here, and an insert shows what opening will.
// - Its canvases are not brought in.

import { columnMajorProblem, isPlacement, MAX_ROTATION_TOLERANCE, mulMat, readMat, rotationMat, ROTATION_TOLERANCE, type Mat34 } from "../../geom/placement.js";
import { ROOT_COMPONENT } from "../../log/document.js";
import { uniqueBodyName } from "../bodyMotion.js";
import { badParams } from "../errors.js";
import { EXPORT_PATH, pathRefused } from "../exportPath.js";
import { DESIGN_BODY, INSERT_DESIGN, localOfBody, localOfComponent, localOfPlacement, placedBodies, type LinkedDesign, type LinkValues } from "../linkedDesign.js";
import { BUILDER_RESULT, BuildRefused, defineCommand, type GeneratedStep } from "../registry.js";
import { angle, array, flag, integer, literal, nullable, number, object, oneOf, openObject, optional, point3, record, string, text, union, type Infer } from "../schema.js";
import type { Vec3 } from "../../geom/types.js";
import { linkRecord, moveBy, placementOf, rigidMatrix } from "./file.insert_step.js";

/** The most parameters a link sets, and the longest name or value of one (upstream link_parameters.rs). */
export const MAX_LINK_PARAMETERS = 64;
export const MAX_LINK_PARAMETER_NAME = 256;

const component = (what: string) => text(200, `${what}, by id or name`);
const given = (description: string) => record(number(), MAX_LINK_PARAMETERS, description);
/** A value a link sets in a call: a number or an expression, which the step keeps. */
const NAMED_VALUES = "values to build the linked design with, by the names of its parameters: {\"length\": \"800 mm\"}; each a number or an expression over this design's parameters, which the link follows; a plain number counts in the parameter's own unit";

const params = object({
  path: text(200, "the design file (.nuocad): an asset of this design, assets/<sha256>.nuocad (the runtime's asset.add puts a file's bytes in and names it; the MCP server does it for a file path)"),
  name: optional(text(200, "the new component's name (default: the linked design's name)")),
  parent: optional(component("the component it goes into (default: the active one); only when it is inserted")),
  parameters: optional(given(NAMED_VALUES)),
  structure: optional(flag("default false: every body goes into the one new component, whatever components the design has; true: the design's own components and their placements are kept as components inside the new one, each with its part properties, and stay where that design has them")),
  flexible: optional(flag("default false; true: the components are kept as with `structure`. The linked design's joints stay in its file, so the placement stays rigid, with a warning")),
  matrix: optional(rigidMatrix("where the new component is placed in its parent: a rigid row-major 3×4 rotation and translation, or a 4×4 ending [0, 0, 0, 1], flat or as rows; its translation entries (4, 8 and 12) may be length expressions, and the component follows their parameters unless it is grounded or was moved since; a scale, shear or mirror is refused")),
  to_matrix: optional(rigidMatrix("the same as matrix (upstream takes both names)")),
  translate: optional(moveBy("where the new component is moved to in its parent, in mm, after the turn; not with matrix")),
  axis: optional(point3("the direction of a turn about `origin`; with angle, not with matrix")),
  angle: optional(angle("how far to turn about axis, in degrees or as an expression")),
  origin: optional(point3("a point of the turn's axis, in the parent's frame (default its origin)")),
  tolerance: optional(number(`how far matrix's rotation may be from a rotation and still be taken (and made exact): above 0, at most ${MAX_ROTATION_TOLERANCE} (default ${ROTATION_TOLERANCE})`)),
  reuse: optional(flag("default false; true: where the same file is linked already with the same parameters, a further placement of that component is made instead, free to move, an expression in its place counting as its value now; only when it is inserted")),
  link: optional(union([flag(), linkRecord], "true, false or the link's record {file, relative?, handle?} a host wrote", "keep the file linked, so Update Links (component.update_links) reads it again when it changes: default true where the host can read the file again, false elsewhere; the design keeps a copy either way")),
});

export type InsertDesignParams = Infer<typeof params>;

/** The placement the values give, or null where they give none. */
function designPlacement(v: { readonly matrix?: unknown; readonly to_matrix?: unknown; readonly translate?: unknown; readonly axis?: unknown; readonly angle?: unknown; readonly origin?: unknown }): Mat34 | null {
  const m = v.matrix ?? v.to_matrix;
  if (m !== undefined) return readMat(m);
  const moved = placementOf({ translate: v.translate });
  if (v.axis === undefined || typeof v.angle !== "number") return moved;
  const turned = rotationMat(v.axis as Vec3, (v.angle * Math.PI) / 180, (v.origin as Vec3 | undefined) ?? [0, 0, 0]);
  return turned && moved ? mulMat(moved, turned) : (turned ?? moved);
}

/** The steps a link makes of the design (`values`: what it was built with). */
export function designSteps(path: string, d: LinkedDesign, values: LinkValues | undefined, structure: boolean, taken: ReadonlySet<string>): GeneratedStep[] {
  const used = new Set(taken), out: GeneratedStep[] = [];
  const free = (name: string) => {
    const n = uniqueBodyName(name, (x) => used.has(x));
    used.add(n);
    return n;
  };
  const withValues = values && Object.keys(values).length ? { parameters: values } : {};
  const bodyStep = (maker: string, name: string, at: readonly string[] | null, into?: string): GeneratedStep => {
    const called = free(name);
    return { local: localOfBody(maker, at), command: DESIGN_BODY, params: { path, body: maker, ...(at ? { at } : {}), ...withValues, name: called }, ...(into ? { component: into } : {}), intent: `${called} of the linked design` };
  };
  if (!structure) return placedBodies(d).map((p) => bodyStep(p.body.maker, p.body.name, p.at));
  const made = new Set<string>();
  const homeOf = (c: string) => (c === ROOT_COMPONENT ? "$component" : `$${localOfComponent(c)}`);
  const into = (c: string) => (c === ROOT_COMPONENT ? {} : { component: localOfComponent(c) });
  // A component comes with its first placement, a further one on its own; each after the component it stands in.
  const waiting = [...d.occurrences];
  for (let moved = true; moved && waiting.length; ) {
    moved = false;
    for (let k = 0; k < waiting.length; ) {
      const o = waiting[k]!;
      if (o.parent !== ROOT_COMPONENT && !made.has(o.parent)) {
        k++;
        continue;
      }
      waiting.splice(k, 1);
      moved = true;
      const c = d.components.find((x) => x.id === o.component);
      if (!c) continue;
      const placed = { parent: homeOf(o.parent), transform: o.transform, grounded: false, ...(o.bomType ? { bom_type: o.bomType } : {}) };
      if (made.has(c.id)) out.push({ local: localOfPlacement(o.id), command: "occurrence.copy", params: { component: homeOf(c.id), ...placed }, ...into(o.parent), intent: `${c.name} placed again` });
      else out.push({ local: localOfComponent(c.id), command: "component.create", params: { name: c.name, activate: false, ...placed }, ...into(o.parent), intent: `component ${c.name} of the linked design` });
      made.add(c.id);
    }
  }
  for (const b of d.bodies) if (b.component === ROOT_COMPONENT || made.has(b.component)) out.push(bodyStep(b.maker, b.name, null, b.component === ROOT_COMPONENT ? undefined : localOfComponent(b.component)));
  return out;
}

export const componentInsertDesign = defineCommand({
  id: INSERT_DESIGN,
  effects: "mutating",
  summary: "Inserts another design as a component linked to its file: its finished bodies, built with the values given for its parameters; its history stays in its file.",
  params,
  result: BUILDER_RESULT,
  component: "own",
  componentName: "Design",
  supported: ["path (a design asset), name, parent, parameters, structure", "matrix, to_matrix and tolerance; translate, axis, angle and origin", "reuse", "link (NuoCAD's own, as file.insert_step keeps one)", "bodies with their looks, materials, masses and threads, and the design's part properties on the component"],
  rejected: ["configuration, configuration_identity (a design has no configurations)", "document (give the design as a file)", "format, options (importer plugins)", "the linked design's canvases", "surface bodies, which are left out and named, as upstream links solid bodies only"],
  check(v) {
    if (v.link === true) return badParams(INSERT_DESIGN, "/link", "false, or the link's record {file, relative?, handle?}: only a host that reads files keeps a link, and it writes the record", v.link);
    const bad = Object.keys(v.parameters ?? {}).find((n) => !n || n.length > MAX_LINK_PARAMETER_NAME);
    if (bad !== undefined) return badParams(INSERT_DESIGN, "/parameters", `names of 1 to ${MAX_LINK_PARAMETER_NAME} characters`, bad);
    if (v.tolerance !== undefined && !(v.tolerance > 0 && v.tolerance <= MAX_ROTATION_TOLERANCE)) return badParams(INSERT_DESIGN, "/tolerance", `a number above 0 and at most ${MAX_ROTATION_TOLERANCE}`, v.tolerance);
    if (v.matrix !== undefined && v.to_matrix !== undefined) return badParams(INSERT_DESIGN, "/to_matrix", "either matrix or to_matrix, not both", v.to_matrix);
    const key = v.matrix !== undefined ? "matrix" : "to_matrix", m = v.matrix ?? v.to_matrix;
    if (m !== undefined) {
      const other = (["translate", "axis", "angle", "origin"] as const).find((k) => v[k] !== undefined);
      if (other) return badParams(INSERT_DESIGN, `/${other}`, `absent with ${key}, which holds the whole placement`, v[other]);
      const read = readMat(m), columnMajor = read ? null : columnMajorProblem(m, v.tolerance);
      if (columnMajor) return badParams(INSERT_DESIGN, `/${key}`, `a row-major matrix: this one ${columnMajor}`, m);
      return read && isPlacement(read, v.tolerance ?? ROTATION_TOLERANCE) ? null : badParams(INSERT_DESIGN, `/${key}`, "a rigid placement: a rotation (no scale, shear or mirror) within `tolerance`, and a translation within 1e9 mm", m);
    }
    if ((v.axis === undefined) !== (v.angle === undefined)) return badParams(INSERT_DESIGN, v.axis === undefined ? "/axis" : "/angle", "both axis and angle, or neither", null);
    if (v.origin !== undefined && v.axis === undefined) return badParams(INSERT_DESIGN, "/origin", "absent without axis and angle", v.origin);
    const at = designPlacement(v);
    return v.axis !== undefined && !rotationMat(v.axis, 1) ? badParams(INSERT_DESIGN, "/axis", "a direction", v.axis) : at && !isPlacement(at) ? badParams(INSERT_DESIGN, "/translate", "a place within 1e9 mm", v.translate) : null;
  },
  ownPlacement: designPlacement,
  build(v, ctx): GeneratedStep[] {
    if (!ctx.designFile) throw new BuildRefused(badParams(INSERT_DESIGN, "/path", "a runtime that reads design files", v.path));
    const read = ctx.designFile(v.path, v.parameters ?? {});
    if ("error" in read) throw new BuildRefused(read.error);
    return designSteps(v.path, read.design, v.parameters, v.structure === true || v.flexible === true, read.taken);
  },
});

export const componentSetLinkParameters = defineCommand({
  id: "component.set_link_parameters",
  effects: "mutating",
  runs: "others",
  summary: "Sets the values a linked design is built with and builds its component again, as one undo step.",
  params: object({
    component: component("a component linked to a design"),
    parameters: nullable(record(nullable(union([number(), text(4096)], "a number or an expression")), MAX_LINK_PARAMETERS, `${NAMED_VALUES}; null or {} clears them, so the design has the values it was saved with`)),
    merge: optional(flag("default false: these values replace the link's; true: only these change, null taking one away")),
  }),
  result: openObject({ revision: integer("the design's revision after the change"), component: string("the component, by id"), parameters: record(union([number(), string()], "a number or an expression"), MAX_LINK_PARAMETERS, "what the link sets now"), updated: array(string(), {}, "the components built again, by id") }),
  supported: ["values as numbers or expressions over this design's parameters, which the component follows", "merge", "what was built on the component stays on the faces that are still there"],
  rejected: ["a name the linked design has no parameter of", "a value of another kind than the parameter's (an angle for a length)", "text parameters", "reading the linked file again: component.update_links does"],
});

export const componentLinkMode = defineCommand({
  id: "component.link_mode",
  effects: "mutating",
  runs: "others",
  summary: "Changes whether a linked design keeps its own components inside its component here, as one undo step.",
  params: object({
    component: component("a component linked to a design"),
    occurrence: optional(text(200, "one of its placements, by id or name, to make flexible or rigid (default: every one)")),
    structure: optional(flag("true: the linked design's components are components inside this one; false: every body is in this one (default: as the link is)")),
    flexible: optional(flag("true: the components are kept as with `structure`; the linked design's joints stay in its file, so nothing becomes flexible and the answer says so; needs structure")),
  }),
  result: openObject({
    revision: integer("the design's revision after the change"),
    component: string("the component, by id"),
    structure: flag("whether the linked design's components are kept"),
    flexible: array(string(), {}, "the flexible placements, by id: none, as the linked design's joints stay in its file"),
    subcomponents: array(string(), {}, "the linked design's components inside this one, by id"),
    joints: integer("how many joints move them here: 0"),
    warnings: array(string()),
  }),
  supported: ["structure", "flexible, which keeps the components and says that they stand still"],
  rejected: ["neither structure nor flexible", "a linked STEP file, whose parts are components unless it was inserted with flatten"],
  check: (p) => (p.structure === undefined && p.flexible === undefined ? badParams("component.link_mode", "/structure", "`structure` or `flexible`: what to change", null) : p.flexible === true && p.structure === false ? badParams("component.link_mode", "/flexible", "absent with structure: false, which keeps no components to move", true) : null),
});

export const componentCopies = defineCommand({
  id: "component.copies",
  effects: "read-only",
  summary: "The components that are not linked and whose own history builds the same bodies as a linked component: copies component.replace_with_link can replace.",
  params: object({ component: component("a linked component") }),
  result: object({ copies: array(object({ component: string("by id"), name: string() })) }),
  supported: ["bodies compared in their component's frame, face by face, within 1e-6 mm, whatever they are called"],
  rejected: ["a component that is not linked"],
  read: (p, doc) => doc.componentCopies(p.component),
});

export const componentReplaceWithLink = defineCommand({
  id: "component.replace_with_link",
  effects: "mutating",
  runs: "others",
  summary: "Replaces components by a linked one that has the same bodies: their history goes, and their placements become placements of the linked component.",
  params: object({
    component: optional(component("the component to replace")),
    components: optional(array(component("a component to replace"), { min: 1, max: 1000 })),
    with: optional(component("the linked component that takes their place; give this or path")),
    path: optional(text(200, "a design file to link in their place, an asset of this design (the MCP server takes a file path): the component it is linked to already, else a new one")),
    link: optional(nullable(linkRecord)),
  }),
  result: openObject({ revision: integer("the design's revision after the change"), component: string("the linked component, by id"), name: string("its name"), replaced: array(string(), {}, "the components that went, by name"), warnings: array(string()) }),
  supported: ["all or nothing, and one undo", "what other features built on the bodies goes on with the linked ones", "grounding and the placements' own parts-list types are kept"],
  rejected: ["a component whose bodies are not the same as the linked one's", "a linked component, or one that holds the link", "a component with components inside it", "both with and path, or neither"],
  check: (p) =>
    (p.component === undefined) === (p.components === undefined)
      ? badParams("component.replace_with_link", "/component", "`component` or `components`, one of them", null)
      : (p.with === undefined) === (p.path === undefined)
        ? badParams("component.replace_with_link", "/with", "`with` or `path`, one of them", null)
        : null,
});

const extractPath = text(4096, "the design file to write (.nuocad), as the host takes paths. Default: the component's name, in `folder`");
const extractParams = object({
  component: optional(component("a component that is not linked")),
  components: optional(union([literal("all"), array(union([text(200), object({ component: component("a component that is not linked"), path: optional(extractPath), link: optional(nullable(linkRecord)) })], "a component by id or name, or {component, path}"), { min: 1, max: 1000 })], "\"all\", or a list of components, each by id or name or as {component, path}", "several, in place of `component`: each a component or {component, path}; \"all\": every one at the top of the design that is not linked, but those that can't go, which `kept` names. Two of one name get `Plate.nuocad` and `Plate (2).nuocad`")),
  path: optional(extractPath),
  folder: optional(text(4096, "where files without a `path` go. Default: the design's own folder")),
  overwrite: optional(flag("replace a design file that is there already; never this design's own or one it links. Default false")),
  skip_refused: optional(flag("with a list of `components`: leave those that can't go and name them in `kept`, rather than refuse the call")),
  link: optional(nullable(linkRecord)),
});
export type ExtractParams = Infer<typeof extractParams>;

export const componentExtract = defineCommand({
  id: "component.extract",
  effects: "mutating",
  runs: "others",
  summary: "Moves a component's history, with the components inside it, into a design file of its own, and links the component to that file; or does so with several components, or all of them. One undo step.",
  params: extractParams,
  check: (p) => {
    const bad = (pointer: string, expected: string, got: unknown) => badParams("component.extract", pointer, expected, got);
    if ((p.component === undefined) === (p.components === undefined)) return bad("/component", "`component` or `components`, one of them", p.component ?? null);
    if (p.components !== undefined && (p.path !== undefined || p.link != null)) return bad(p.path !== undefined ? "/path" : "/link", "left out with `components`: each entry has its own", p.path ?? p.link);
    if (p.path !== undefined && p.folder !== undefined) return bad("/folder", "left out with `path`, which says where the file goes", p.folder);
    return p.skip_refused !== undefined && p.components === undefined ? bad("/skip_refused", "left out with one `component`", p.skip_refused) : null;
  },
  result: openObject({
    revision: integer("the design's revision after the change"),
    feature: string("the step that holds the link"),
    warnings: array(string()),
    path: optional(string("with `component`: the file written")),
    file: optional(string("with `component`: the copy this design keeps: assets/<sha256>.nuocad")),
    component: optional(string("with `component`: the linked component, by id")),
    bodies: optional(array(string(), {}, "with `component`: its bodies here, by name")),
    notices: optional(array(openObject({ what: string() }), {}, "with `component`: what the new design holds otherwise than this one")),
    copies: optional(array(object({ component: string(), name: string() }), {}, "with `component`: components that build the same bodies (component.replace_with_link)")),
    parts: optional(array(openObject({ component: string("its id"), name: string(), path: string("the file written"), file: string("the copy this design keeps"), feature: string("the step that holds its link"), bodies: array(string()), notices: array(openObject({ what: string() })) }), {}, "with `components`: those that are linked to their own files now")),
    kept: optional(array(object({ component: string(), name: string(), why: string() }), {}, "with `components`: those left as they are (\"all\", or skip_refused)")),
  }),
  supported: ["the steps, parameters they read, looks, materials, part properties, and the joints and poses inside it go along", "every placement stays, and what other features built on the bodies goes on with the linked ones", "where the host writes files (nuocad-mcp), the file is written and the component linked to it, or neither; elsewhere this design alone keeps the new one, and notices says so"],
  rejected: ["a linked component", "a component whose steps use something outside it, or that something outside changed: the refusal names both", "a file that is there already, without overwrite", "no path and no folder while the design has no file: there is no folder of its own to write beside"],
});

const bodyRow = object({ component: string(), name: string() });
const packageParams = object({
    path: optional(nullable(text(4096, EXPORT_PATH))),
    format: optional(oneOf(["container"], "container: NuoCAD's one design file format")),
    compression: optional(oneOf(["fast", "compact"], "taken as upstream takes it; a design file is always written the one way")),
    keep_history: optional(flag("default true; false: the finished bodies only, each exact, without the steps that made them")),
    as_mesh: optional(array(text(200), { max: 10000 }, "with keep_history: false: bodies to hold as meshes, by name")),
    chord: optional(number("with as_mesh: how far a mesh may be from the surface, in mm (default 0.01)")),
});
const packageResult = openObject({
    nuocad: optional(string("the file, as base64; absent where the host wrote it to path")),
    bytes: integer("the file's size"),
    brought_in: array(bodyRow, {}, "the linked designs whose history came in"),
    not_included: array(object({ component: string(), name: string(), reason: string() }), {}, "the links that keep their bodies only, and why"),
    notices: array(string()),
    breps: optional(integer("with keep_history: false: how many bodies are exact")),
    meshes: optional(integer("with keep_history: false: how many are meshes")),
    left_out: optional(array(string(), {}, "with keep_history: false: what the file does not hold")),
    warnings: array(string()),
  });
export type PackageParams = Infer<typeof packageParams>;
export type Packaged = Infer<typeof packageResult>;
export const filePackage = defineCommand({
  id: "file.package",
  effects: "read-only",
  summary: "Saves a copy of the design with every design it links brought in as components with their own history, as one design file to send; the open design and its files stay as they are.",
  params: packageParams,
  result: packageResult,
  supported: ["linked designs at every level, brought in as component.break_link does, with their joints and poses", "linked STEP files, which keep their bodies and are no longer linked", "keep_history and as_mesh"],
  rejected: ["format: json (upstream's second format)"],
  check: (p) => (typeof p.path === "string" ? pathRefused("file.package", p.path) : (p.as_mesh !== undefined || p.chord !== undefined) && p.keep_history !== false ? badParams("file.package", p.as_mesh !== undefined ? "/as_mesh" : "/chord", "only with keep_history: false", p.as_mesh ?? p.chord) : p.chord !== undefined && !(p.chord > 0 && p.chord <= 10) ? badParams("file.package", "/chord", "above 0 and at most 10 mm", p.chord) : null),
  read: (p, doc) => doc.packaged(p),
});

