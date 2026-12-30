// Linked STEP files (step A3a, "Linked files (A3)" of docs/plans/2026-11-18-extensions-mesh-assemblies.md, decisions 54
// to 57; upstream solidcraft crates/engine/src/cmd/component_link.rs and crates/engine/src/schema/component_link.rs at
// b01cd9515700fedc2f2bc2051b472dc93859d65e, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// A link is a file.insert_step step with a `link` record ({file, relative?, handle?}) a host wrote; the copy the design
// builds from is the asset its `path` names. The core reads no files, so:
// - component.links (a read) lists each linked import as the log has it; a host adds what it finds of the file (found,
//   changed, state, reason), as upstream's answer has it.
// - component.update_links and component.relink are the host's (file-io): it reads the files, adds the changed ones as
//   assets and calls component.apply_link_update with them.
// - component.apply_link_update (NuoCAD's own) matches each import's parts, placements, bodies and faces, old file against
//   new (src/ops/linkUpdate.ts, decision 55), and writes every amend and rebind in one unit, so one undo restores them.
// - component.break_link removes the record; the bodies, their faces and every reference stay, with upstream's notice
//   that a STEP file has no history.
// cadops.ts runs the two mutating ones (execute); these definitions give them their schemas.

import { ROOT_COMPONENT } from "../../log/document.js";
import { ok } from "../errors.js";
import { defineCommand } from "../registry.js";
import { array, count, flag, integer, nullable, object, oneOf, optional, string, text, type Infer } from "../schema.js";
import { linkRecord, type LinkRecord } from "./file.insert_step.js";

/** The most imports one update takes (a design's links, each one import). */
export const MAX_LINK_UPDATES = 1000;

const linkEntry = object({
  component: string("the linked component, by id (the import's own component)"),
  name: string("its name"),
  step: string("the file.insert_step step that holds the link"),
  path: string("the copy the design builds from: the asset, assets/<sha256>.step (its name is the SHA-256 of the bytes last read)"),
  file: string("the linked file as the host read it: an absolute path, or (the app in a browser) the file's name"),
  relative: optional(string("the same file relative to the project file's folder, when it lies in that folder or below it")),
  handle: optional(string("the app in a browser: the id it keeps the file's handle under")),
  importer: object({ format: oneOf(["step"]) }),
  read_at: optional(string("when the copy was last read in: the time of the import's insert or of its latest amend (an update, a relink), ISO 8601")),
  found: optional(nullable(flag("the host's: whether the file is there (null: not looked for)"))),
  changed: optional(nullable(flag("the host's: whether the file's SHA-256 is no longer the copy's (null: not found)"))),
  state: optional(oneOf(["missing", "unreadable", "not_allowed", "ambiguous", "needs_permission"], "the host's, when the file cannot be read again: why")),
  reason: optional(string("the host's: what state means for this file")),
  paths: optional(array(string(), {}, "the host's, for an ambiguous link: both files it found, absolute and relative")),
  older_units: optional(flag("true: the import was saved by a version that read this file's inch as 1 mm, so its parts are too small: component.update_links gives them their real size, unless keep_units")),
});

/** What `keep_units` does (upstream's own words, #40672). */
const KEEP_UNITS = "default false: a STEP part saved by a version that read an inch as 1 mm gets its real size; true: it keeps the size it was saved with, also where its file changed";

export const componentLinks = defineCommand({
  id: "component.links",
  effects: "read-only",
  summary: "The linked components: each STEP import that keeps its file linked, with the file and the copy the design builds from; a host that reads files adds whether the file is found and changed.",
  params: object({}),
  result: object({ links: array(linkEntry) }),
  supported: ["linked STEP files (file.insert_step with link)", "found, changed, state (missing, unreadable, not_allowed, ambiguous, needs_permission) and reason, added by the host (the MCP server, the app)"],
  rejected: ["linked designs, configuration, structure, flexible (step A3b)", "host: NuoCAD does not look on network locations", "component (upstream #43477 at ca999a7d371d)"],
  read: (_p, doc) => {
    const links: Infer<typeof linkEntry>[] = [];
    for (const s of doc.folded.steps) {
      if (s.command !== "file.insert_step" || doc.folded.retracted.has(s.stepId) || doc.state.deletedSteps.has(s.stepId)) continue;
      const link = s.params["link"] as LinkRecord | boolean | undefined;
      if (link === undefined || typeof link === "boolean") continue;
      const own = s.decided?.["component"];
      const component = typeof own === "string" && doc.state.components.has(own) ? own : ROOT_COMPONENT;
      links.push({
        component,
        name: doc.state.components.get(component)?.name ?? doc.state.rootName,
        step: s.stepId,
        path: String(s.params["path"]),
        file: link.file,
        ...(link.relative !== undefined ? { relative: link.relative } : {}),
        ...(link.handle !== undefined ? { handle: link.handle } : {}),
        importer: { format: "step" },
        ...(s.changedAt !== undefined ? { read_at: s.changedAt } : {}),
        ...(s.params["complex_unit_factors"] !== true && doc.replayer.unitsRead(String(s.params["path"])) === "shapes" ? { older_units: true } : {}),
      });
    }
    return ok({ links });
  },
});

const failedEntry = object({ component: string(), name: string(), step: optional(string("the import's file.insert_step step")), error: string() });
const counts = object({ kept: array(string()), new: array(string()), gone: array(string()) });
export const linkReport = object({
  component: string("the linked component"),
  name: string("its name"),
  step: string("its file.insert_step step"),
  file: nullable(string("the linked file as recorded")),
  parts: counts,
  placements: object({ kept: array(string()), new: array(string()), gone: array(string()), user_moved: array(string("a placement kept where the user moved it, not where the new file puts it")) }),
  bodies: counts,
  faces: object({ kept: integer(), moved: integer(), new: integer(), gone: integer() }),
  properties: array(object({ property: string(), from: nullable(string()), to: nullable(string()), hidden: flag("a value the user set (component.metadata.set) hides the file's") })),
  conflicts: array(string("a step whose reference into the import is a conflict now: pick it again or retract it")),
  moved_refs: array(object({ step: string(), from: string("the role before"), to: string("the role after") })),
});

const updateResult = object({
  updated: array(object({ component: string(), name: string() })),
  unchanged: array(object({ component: string(), name: string() })),
  failed: array(failedEntry, {}, "a link not updated: its file missing, unreadable or not allowed, or its one body not found in the new file; it keeps its bodies"),
  warnings: array(string()),
  report: array(linkReport),
});

export const componentUpdateLinks = defineCommand({
  id: "component.update_links",
  effects: "file-io",
  summary: "Read linked files again and bring their changes in, matching each file's parts, placements, bodies and faces to the old ones, as one undo step; answers what was updated, unchanged and failed, with a report per file.",
  params: object({
    component: optional(text(200, "id or name of one linked component (default: every linked component)")),
    components: optional(array(text(200), { max: MAX_LINK_UPDATES }, "ids or names of linked components; goes on past a file it cannot read (that one keeps its bodies and is named in failed)")),
    keep_units: optional(flag(KEEP_UNITS)),
  }),
  result: updateResult,
  supported: ["component, components, every link", "keep_units (upstream #40672)", "a file whose SHA-256 is its copy's is unchanged without being read by the kernel, unless its import gets its real size", "the matching of decision 55 (NuoCAD's own: upstream binds a linked face by its place in the file)", "report (NuoCAD's own)"],
  rejected: ["linked_bodies, allow_failing_features (linked designs, step A3b)"],
});

export const componentRelink = defineCommand({
  id: "component.relink",
  effects: "file-io",
  summary: "Link a linked STEP component to another file (its new place); when the bytes differ from the copy's, the new file is matched as an update is.",
  params: object({
    component: text(200, "id or name of a linked component"),
    path: text(4096, "the STEP file to link to (the host decides which paths it reads)"),
  }),
  result: object({ path: string(), previous_path: string(), warnings: array(string()), report: optional(linkReport) }),
  supported: ["a STEP link (NuoCAD's own: upstream refuses it, decision 57)"],
  rejected: ["configuration, parameters, names, occurrence, structure, flexible (linked designs, step A3b)"],
});

export const componentApplyLinkUpdate = defineCommand({
  id: "component.apply_link_update",
  effects: "mutating",
  own: true,
  summary: "Bring new copies of linked STEP files in: for each import, the asset the host added and the record of where it read it; matches parts, placements, bodies and faces to the old file's and writes every amend and rebind as one undo step.",
  params: object({
    updates: array(
      object({
        step: text(200, "the import's file.insert_step step id (component.links names it)"),
        path: text(200, "the new copy: an asset of this design, assets/<sha256>.step (asset.add)"),
        link: optional(nullable(linkRecord)),
        body_index: optional(count(0, 1_000_000, "an import of one body: its place in the new file (default: the matched body's)")),
      }),
      { min: 1, max: MAX_LINK_UPDATES },
      "the imports to update, each once",
    ),
    keep_units: optional(flag(`${KEEP_UNITS}; with the path an import has, it changes nothing but the record`)),
  }),
  result: object({ report: array(linkReport), failed: array(failedEntry), warnings: optional(array(string("e.g. the project's assets near the project file's limits (decision 56)"))) }),
  supported: ["the matching of decision 55: parts by name, part number and bodies; placements by name and place; bodies by solid name and geometry; faces exact, then moved within tolerance", "one undo unit"],
});

export const componentBreakLink = defineCommand({
  id: "component.break_link",
  effects: "mutating",
  summary: "Unlink a linked component: a STEP file has no history, so it keeps its bodies, faces and every reference as imported bodies, no longer read again.",
  params: object({ component: text(200, "id or name of a linked component") }),
  result: object({ component: string(), path: string(), history: flag(), features: array(string()), components: integer(), parameters: array(string()), renamed_parameters: array(object({ from: string(), to: string() })), nested_links: array(string()), notices: array(string()), warnings: array(string()) }),
  supported: ["a linked STEP file (its record removed by an amend of the import)"],
  rejected: ["a linked design's history brought in (step A3b)"],
});
