// What an agent does across design files: component.edit_in_place changes a linked design from the design that shows it,
// component.paste_from_design takes chosen parts of another design, and inspect.where_used finds the designs that use one.
// The ids are upstream's (crates/engine/src/cmd/component.rs and where_used.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd),
// the interfaces NuoCAD's own (docs/plans/2027-01-01-agent-command-interfaces.md): upstream's first opens a tab, its second
// pastes what was copied in another window. ../agent/definition.ts, ../agent/transfer.ts and, for the files,
// src/mcp/definition.ts and src/mcp/whereUsed.ts do the work.

import { isPlacement, MAX_PLACEMENT_DEPTH, readMat, type Mat34 } from "../../geom/placement.js";
import { MAX_ID_CHARS } from "../../log/document.js";
import { impactShape } from "../agent/impact.js";
import { badParams, disabled, fail } from "../errors.js";
import { defineCommand } from "../registry.js";
import { anyObject, array, flag, integer, nullable, number, object, oneOf, openObject, optional, record, string, text, union } from "../schema.js";

const MAX_STEPS = 200;
const MAX_OBJECTS = 200;
const key = (what: string) => text(MAX_ID_CHARS, what);
const placement = (what: string) => union([text(200), array(text(200), { max: MAX_PLACEMENT_DEPTH })], "an occurrence's id or name (\"Bracket:2\"), or its path of ids from the design down", what);
const matrix = array(number(), { min: 12, max: 12 }, "a row-major 3×4, a rotation and a translation in mm");

export const EDIT_IN_PLACE = "component.edit_in_place";
const intent = optional(text(2000, "why, for the linked design's own history; default the edit's"));
export const componentEditInPlace = defineCommand({
  id: EDIT_IN_PLACE,
  effects: "mutating",
  runs: "others",
  summary: "Changes the design a component is linked to, from here: runs steps in it, updates every placement here, and then writes its file, unless the file, this copy or something built on it says no.",
  params: object({
    component: optional(key("a component linked to a design, or one inside it, by id or name. Needed without `occurrence`")),
    occurrence: optional(placement("the placement the edit is made from: where `$point`, `$direction` and `$sketch_point` are read. Needed for those where the component stands in several places")),
    expected_definition: text(64, "what the linked design says that you decided on: its `content` in component.links. Another copy here, or another file, is refused as a Conflict"),
    steps: array(union(
      [
        object({ id: key("a command that changes a design, as execute takes it"), params: optional(anyObject("the command's params, in the linked design")), intent }),
        object({ amend: key("a step of the linked design, by its id there"), params: anyObject("the params to change, as amend takes them"), intent }),
        object({ retract: key("a step of the linked design to take out, by its id there"), intent }),
      ],
      "{id, params?}, {amend, params} or {retract}",
    ), { min: 1, max: MAX_STEPS }, "what to do there, in order and as one change, in the linked design's own names, ids and coordinates: for a component inside it, in that one's. `$0` names what step 0 of these made, as in batch, also where this call is itself in one. A value of a param may be taken from here: {\"$point\": x}, {\"$direction\": x} and, while a sketch is open there, {\"$sketch_point\": x}, where x is [x, y, z] in the world here or something of this design ({step, role}, {body, face}, {sketch}, {plane}, {axis}, {point} …): it goes in as numbers in the linked design's coordinates"),
    destination: optional(oneOf(["file", "new_file", "here"], "\"file\" (default): the linked file itself; \"new_file\": a new file at `path`, which the component is linked to from then on, the old one staying as it is; \"here\": no file, the changed design is kept in this one alone and no longer linked")),
    path: optional(text(4096, "with destination \"new_file\": the design file to write (.nuocad); one that is there is not written over")),
    update: optional(oneOf(["all", "this"], "which components here take the change: \"all\" that read the same copy of the same file (default for \"file\"), or \"this\" one alone (default otherwise)")),
    breaking: optional(oneOf(["refuse", "keep"], "\"refuse\" (default): an edit that breaks a feature, leaves a reference open or fails a requirement, here or in the linked design, is refused with its whole impact; \"keep\": it lands, and what broke stays unbuilt")),
    host: optional(array(object({ step: optional(key("the step that links it; absent: the new file")), file: text(4096), relative: optional(text(4096)), content: nullable(text(64), "null: no file yet, or none that opens"), problem: optional(text(2000, "why it can't be written")) }), { max: 10_000 }, "what a host that writes files found of those it may write; the MCP server fills it in, over anything given")),
  }),
  result: openObject({
    revision: integer("this design's revision after the change"),
    component: string("the linked component, by id"),
    definition: object({ name: string(), content_before: string(), content: string("what it says now: the next edit's `expected_definition`"), revision_before: integer(), revision: integer("the linked design's own revision"), copy: string("the copy this design holds: assets/<sha256>.nuocad"), edited_in: string("the component of the linked design the steps started in") }),
    steps: array(openObject({ index: integer() }), {}, "what each step answered there: `feature` is its id in the linked design"),
    taken_from_here: array(object({ step: integer(), pointer: string(), from: anyObject("what was asked for"), value: array(number(), {}, "what went in") })),
    destination: openObject({ kind: oneOf(["file", "new_file", "here"]), file: optional(string("the file written")) }),
    propagation: openObject({
      updated: array(object({ component: string(), name: string(), step: string() }), {}, "the components here that show the change"),
      left: array(object({ component: string(), name: string(), step: string(), why: string() }), {}, "components linked to the same file that don't"),
    }),
    placements: array(object({ component: string(), path: array(string()), label: string(), transform: array(number(), {}, "in the world") }), {}, "every place here where the change shows"),
    placements_omitted: optional(integer()),
    definition_impact: impactShape,
    impact: impactShape,
    warnings: array(string()),
  }),
  supported: ["edit.try, which shows all of it before: the impact in the linked design and here, every placement, and the file that would be written", "commands, amends and retracts mixed", "a component inside the linked design, when the link keeps its components", "a link that gives the design's parameters values: the edit is made in the design as saved, and shown here with them", "one undo here; the file keeps the change"],
  rejected: ["an edit made for another copy or another file than there is (Conflict)", "a linked STEP file", "a design linked inside the linked one: open the design that links it, and edit it there", "steps that name files by path", "a batch, unless `destination` is \"here\""],
  check: (p) => {
    if (p.component === undefined && p.occurrence === undefined) return badParams(EDIT_IN_PLACE, "/component", "`component` or `occurrence`: which linked design", undefined);
    if ((p.destination === "new_file") !== (p.path !== undefined)) return badParams(EDIT_IN_PLACE, "/path", p.path === undefined ? "the file to write, with destination \"new_file\"" : "absent unless destination is \"new_file\"", p.path);
    return null;
  },
});

const PASTE = "component.paste_from_design";
export const componentPasteFromDesign = defineCommand({
  id: PASTE,
  effects: "mutating",
  runs: "others",
  summary: "Brings chosen components and bodies of another design file, as it is or at one of its revisions, in as this design's own: components with their steps or as finished shapes, bodies as finished shapes.",
  params: object({
    path: text(4096, "the other design: a file path for the MCP server, else an asset of this design, assets/<sha256>.nuocad"),
    revision: optional(integer("the revision of that design to take them from; default the one it was saved at. document.inspect and timeline.roll_to read it there")),
    source: optional(text(4096, "what the history here calls that design; the MCP server gives the file's path")),
    objects: array(union(
      [
        object({ component: key("a component there, by id or name: with every place it stands in") }),
        object({ occurrence: placement("one placement there: its component, in that place alone") }),
        object({ body: key("a body there, by its world name: where it stands") }),
      ],
      "{component}, {occurrence} or {body}",
    ), { min: 1, max: MAX_OBJECTS }, "what to bring; placements of one component make one component here, placed as often"),
    history: optional(oneOf(["steps", "result"], "\"steps\" (default for components): with the steps that build it, their parameters, looks, materials, joints and poses; \"result\": each body as its exact shape, which nothing there can change. Bodies come as \"result\"")),
    into: optional(key("the component they go into, by id or name, \"root\" for the design; default the active one")),
    placement: optional(oneOf(["source", "origin"], "\"source\" (default): in the world here where they stand in the world there; \"origin\": each in one place, its own origin on that of `into`")),
    matrix: optional(array(number(), { min: 12, max: 12 }, "a move of all of them after that, in the world here (with \"origin\", in `into`): a rigid row-major 3×4 rotation and translation in mm")),
  }),
  result: openObject({
    revision: integer("the design's revision after the change"),
    source: object({ path: string(), file: optional(string()), name: string("the other design's name"), revision: integer("the revision taken"), content: string("the SHA-256 of the history in that file, as component.links gives it") }),
    into: string("the component, by id"),
    pasted: array(openObject({
      object: integer("which of `objects`, the first of a component's"),
      component: string("the new component; for a body the one it went into"),
      name: optional(string()),
      history: oneOf(["steps", "result"]),
      bodies: array(string(), {}, "their names here"),
      placements: optional(array(object({ occurrence: string(), from_path: array(string(), {}, "the placement there, by its path of ids"), transform: matrix }))),
      features: optional(integer("how many steps came")),
      ids: optional(record(string(), 1_000_000, "steps, components and placements: their ids there to those here")),
      parameters: optional(array(string(), {}, "the parameters that came, as they are called here")),
      joints: optional(array(object({ joint: string(), name: string() }))),
      poses: optional(array(string())),
      links: optional(array(string(), {}, "the steps that link files themselves, as they did there")),
      bodies_made: optional(array(openObject({ body: string(), from: string("its name there"), maker: string("the step that made it there"), step: string("the step that holds it here") }))),
    })),
    renamed_parameters: array(object({ component: string(), from: string(), to: string() }), {}, "parameters whose names were taken"),
    notices: array(string(), {}, "what did not come along, and why"),
    warnings: array(string()),
  }),
  supported: ["edit.try, which shows it before", "components inside the chosen ones", "a place at the same world coordinates as there, or at an origin, and a move after it", "one undo"],
  rejected: ["a component whose steps use something outside it there: the refusal names both; bring it as \"result\"", "a component that shows a linked file there: insert that file", "a body with its steps: bring its component", "mesh bodies as \"result\"", "a mirrored placement", "grounding and parts-list types of placements, which stay there"],
  check: (p) => {
    const m = p.matrix === undefined ? null : readMat(p.matrix);
    return p.matrix !== undefined && !(m && isPlacement(m as Mat34)) ? badParams(PASTE, "/matrix", "a rigid placement: a rotation (no scale, shear or mirror) and a translation within 1e9 mm", p.matrix) : p.revision !== undefined && p.revision < 1 ? badParams(PASTE, "/revision", "a revision from 1", p.revision) : null;
  },
});

const copyState = object({
  state: oneOf(["current", "earlier", "later", "diverged", "unreadable"], "how the copy it builds from stands to the design asked for as its file is now: the same history; an earlier revision of it; one that goes on further than the file (the file was saved back); one that parted from it"),
  revision: optional(integer("the revision of that design the copy holds; for \"diverged\" the last one both have")),
  content: optional(string()),
});
const usedCopy = object({ step: string(), file: string(), from_revision: integer(), to_revision: nullable(integer(), "null: still"), copy: copyState });
const WHERE = "inspect.where_used";
export const inspectWhereUsed = defineCommand({
  id: WHERE,
  effects: "read-only",
  summary: "Every design file below a folder that uses a design, itself or through other designs: where it stands in each, which revision of it each holds, cycles, and what could not be read.",
  params: object({
    path: optional(text(4096, "the design to look for; default the open design's own file")),
    root: optional(text(4096, "the folder to look in, with the folders in it; default the whole folder the server reads")),
    max_depth: optional(integer("how many levels of designs to follow: 1 is the designs that link it themselves; 1 to 256, default 32")),
    earlier: optional(flag("default false; true: also what the history of each design says of links it had before, and of copies since replaced")),
  }),
  result: object({
    path: string("the design looked for"),
    content: string("what its history says, as component.links gives it"),
    revision: integer("its revision"),
    root: string("the folder looked in"),
    parents: array(object({
      path: string(),
      depth: integer("1: it links the design itself; 2: it links one that does, and so on"),
      cycle: optional(array(string(), {}, "it also lies below the design: the files from it back to itself")),
      uses: array(object({
        file: string("the design it links: the one asked for, or one of `parents`"),
        step: string("the step that holds the link"),
        component: string("the component that shows it, by id"),
        name: string(),
        found_by: oneOf(["path", "history"], "path: the link names the file; history: the file it names is gone, and its copy is a copy of the design"),
        placements: array(object({ path: array(string(), {}, "occurrence ids from the design down"), label: string() }), {}, "where the component stands in that design"),
        placements_omitted: optional(integer()),
        parameters: optional(record(union([number(), string()], "a number or an expression"), 1000, "the values the link gives")),
        suppressed: optional(flag("the link is suppressed there: it stays in the design and shows nothing")),
        copy: copyState,
      })),
      holds: array(object({ through: array(string(), {}, "the files from the one it links down to the one asked for; one that is gone as its link names it"), copies: integer("how many times it stands that way, over every placement"), copy: copyState }), {}, "which revision of the design asked for its bodies are built from: of a link, the copy; of a design linked further down, the copy in the copy"),
      earlier: optional(array(usedCopy, {}, "with `earlier`: the copies of the design its own links read, by revisions of that design")),
    }), {}, "nearest first"),
    order: array(string(), {}, "the same files, each after those it links: the order to bring a change in with component.update_links. Designs in a cycle, and above one, come last"),
    formerly: optional(array(object({ path: string(), earlier: array(usedCopy) }), {}, "with `earlier`: designs that linked it once and do no more")),
    coverage: object({
      designs: integer("the design files read"),
      folders: integer(),
      unreadable: array(object({ path: string(), why: string() }), {}, "files and folders that could not be read: a use in them is not found"),
      unreadable_count: integer(),
      not_entered: array(string(), {}, "symbolic links, which are not followed"),
      not_entered_count: integer(),
      hidden_folders: integer("folders whose name starts with a dot, which are left out"),
      truncated: array(string(), {}, "the limits that were reached; empty: everything below the folder was looked at"),
      unresolved_links: array(object({ path: string(), file: string(), component: string(), why: string() }), {}, "links that lead to no design read here, and whose copy is none of the design: a use through them is not found"),
      unresolved_count: integer(),
    }),
    warnings: array(string()),
  }),
  supported: ["design files (.nuocad, .jsonl logs) and project folders, as they are on disk", "links by component.insert_design, at any depth", "at most 10000 designs, 20000 folders, 32 folder levels, 10000 links a design and 100000 in all; `truncated` says which was reached"],
  rejected: ["a place outside the folder the server reads", "what the open design has not saved", "a host without a file system", "upstream's document formats .sc and .solidcraft, which NuoCAD converts first"],
  check: (p) => (p.max_depth !== undefined && !(p.max_depth >= 1 && p.max_depth <= 256) ? badParams(WHERE, "/max_depth", "1 to 256", p.max_depth) : null),
  read: () => fail(disabled(WHERE, "nothing here reads a folder of designs", "the MCP server's read: it looks below the folder it serves")),
});
