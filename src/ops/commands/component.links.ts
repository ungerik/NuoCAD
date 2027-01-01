// Linked files: STEP files and NuoCAD designs (steps A3a and A3b, "Linked files (A3)" of docs/plans/2026-11-18-extensions-mesh-assemblies.md, decisions 54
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
//   A linked design (component.insert_design) needs no matching: what its bodies are known by are the steps of its own log.
// - component.break_link of a STEP file removes the record; the bodies, their faces and every reference stay, with upstream's notice
//   that a STEP file has no history.
//   Of a design, it copies the design's history in (decision 64).
// cadops.ts runs the two mutating ones (execute); these definitions give them their schemas.

import { ROOT_COMPONENT } from "../../log/document.js";
import { ok } from "../errors.js";
import { defineCommand } from "../registry.js";
import { designContent } from "../../project/content.js";
import type { AssetStore } from "../assets.js";
import { INSERT_DESIGN } from "../linkedDesign.js";
import { array, count, flag, integer, nullable, object, oneOf, optional, real, record, string, text, union, type Infer } from "../schema.js";
import { linkRecord, type LinkRecord } from "./file.insert_step.js";

/** The most imports one update takes (a design's links, each one import). */
export const MAX_LINK_UPDATES = 1000;

const linkEntry = object({
  component: string("the linked component, by id (the import's own component)"),
  name: string("its name"),
  step: string("the step that holds the link: file.insert_step's, or component.insert_design's for a linked design"),
  path: string("the copy the design builds from: the asset, assets/<sha256>.step or .nuocad (its name is the SHA-256 of the bytes last read)"),
  file: string("the linked file as the host read it: an absolute path, or (the app in a browser) the file's name"),
  relative: optional(string("the same file relative to the project file's folder, when it lies in that folder or below it")),
  handle: optional(string("the app in a browser: the id it keeps the file's handle under")),
  importer: object({ format: oneOf(["step", "nuocad"], "step: a STEP file's import; nuocad: a linked design") }),
  content: optional(string("a linked design: the SHA-256 of its history, without when it was saved: a file is changed when its content is")),
  parameters: optional(record(union([real(), string()], "a number or an expression of this design's parameters", "a value the link gives"), 1000, "a linked design: the values the link gives its parameters")),
  structure: optional(flag("a linked design: whether the link keeps its components")),
  suppressed: optional(flag("true: the link is suppressed, so nothing of it is built now; an update or a relink changes it all the same")),
  read_at: optional(string("when the copy was last read in: the time of the import's insert or of its latest amend (an update, a relink), ISO 8601")),
  found: optional(nullable(flag("the host's: whether the file is there (null: not looked for)"))),
  changed: optional(nullable(flag("the host's: whether the file says something else than the copy: another SHA-256, for a design another content (null: not found)"))),
  state: optional(oneOf(["missing", "unreadable", "not_allowed", "ambiguous", "needs_permission"], "the host's, when the file cannot be read again: why")),
  reason: optional(string("the host's: what state means for this file")),
  paths: optional(array(string(), {}, "the host's, for an ambiguous link: both files it found, absolute and relative")),
  older_units: optional(flag("true: the import was saved by a version that read this file's inch as 1 mm, so its parts are too small: component.update_links gives them their real size, unless keep_units")),
});

/** What `keep_units` does (upstream's own words, #40672). */
const KEEP_UNITS = "default false: a STEP part saved by a version that read an inch as 1 mm gets its real size; true: it keeps the size it was saved with, also where its file changed";

/** What a linked design's link says besides its file. */
function designSaid(p: Readonly<Record<string, unknown>>, assets: Pick<AssetStore, "get">): { content?: string; parameters?: Record<string, number | string>; structure: boolean } {
  const bytes = assets.get(String(p["path"])), content = bytes ? designContent(bytes) : null;
  return { ...(content !== null ? { content } : {}), ...(p["parameters"] ? { parameters: p["parameters"] as Record<string, number | string> } : {}), structure: p["structure"] === true || p["flexible"] === true };
}

export const componentLinks = defineCommand({
  id: "component.links",
  effects: "read-only",
  summary: "The linked components: each STEP import that keeps its file linked and each linked design, with the file and the copy the design builds from; a host that reads files adds whether the file is found and changed.",
  params: object({}),
  result: object({ links: array(linkEntry) }),
  supported: ["linked STEP files (file.insert_step with link)", "linked designs (component.insert_design with link)", "found, changed, state (missing, unreadable, not_allowed, ambiguous, needs_permission) and reason, added by the host (the MCP server, the app)"],
  rejected: ["configuration (NuoCAD's designs have none)", "host: NuoCAD does not look on network locations", "component (upstream #43477 at ca999a7d371d)"],
  read: (_p, doc) => {
    const links: Infer<typeof linkEntry>[] = [];
    for (const s of doc.folded.steps) {
      const design = s.command === INSERT_DESIGN;
      const asleep = doc.folded.suppressed?.has(s.stepId) === true;
      if ((s.command !== "file.insert_step" && !design) || (doc.folded.retracted.has(s.stepId) && !asleep) || doc.state.deletedSteps.has(s.stepId)) continue;
      const link = s.params["link"] as LinkRecord | boolean | undefined;
      if (link === undefined || typeof link === "boolean") continue;
      const own = s.decided?.["component"];
      // A suppressed link's component is not built, and keeps its id and its name.
      const made = asleep ? doc.folded.steps.find((x) => x.stepId === own)?.params["name"] : undefined;
      const component = typeof own === "string" && (doc.state.components.has(own) || asleep) ? own : ROOT_COMPONENT;
      links.push({
        component,
        name: doc.state.components.get(component)?.name ?? (asleep ? String(made ?? s.params["name"] ?? own) : doc.state.rootName),
        step: s.stepId,
        path: String(s.params["path"]),
        file: link.file,
        ...(link.relative !== undefined ? { relative: link.relative } : {}),
        ...(link.handle !== undefined ? { handle: link.handle } : {}),
        importer: { format: design ? "nuocad" : "step" },
        ...(design ? designSaid(s.params, doc.assets) : {}),
        ...(asleep ? { suppressed: true } : {}),
        ...(s.changedAt !== undefined ? { read_at: s.changedAt } : {}),
        ...(doc.replayer.readsOldUnits(s.params) ? { older_units: true } : {}),
      });
    }
    return ok({ links });
  },
});

const failedEntry = object({ component: string(), name: string(), step: optional(string("the step that holds the link")), error: string() });
const counts = object({ kept: array(string()), new: array(string()), gone: array(string()) });
export const linkReport = object({
  component: string("the linked component"),
  name: string("its name"),
  step: string("the step that holds the link"),
  file: nullable(string("the linked file as recorded")),
  parts: counts,
  placements: object({ kept: array(string()), new: array(string()), gone: array(string()), user_moved: array(string("a placement kept where the user moved it, not where the new file puts it")) }),
  bodies: counts,
  faces: object({ kept: integer(), moved: integer(), new: integer(), gone: integer() }),
  properties: array(object({ property: string(), from: nullable(string()), to: nullable(string()), hidden: flag("a value the user set (component.metadata.set) hides the file's") })),
  conflicts: array(string("a step or requirement whose reference into the linked file is a conflict now: pick it again or retract it")),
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
  supported: ["component, components, every link", "linked designs, built again with the values the link gives (a file with other parameters than those is named in failed)", "keep_units (upstream #40672)", "a file whose SHA-256 is its copy's is unchanged without being read by the kernel, unless its import gets its real size", "the matching of decision 55 (NuoCAD's own: upstream binds a linked face by its place in the file)", "report (NuoCAD's own)"],
  rejected: ["linked_bodies (NuoCAD links no single bodies)", "allow_failing_features: what fails in a linked design is a warning, and its other bodies come in"],
});

export const componentRelink = defineCommand({
  id: "component.relink",
  effects: "file-io",
  summary: "Link a linked component to another file (its new place): a STEP file's to a STEP file, a design's to a design file; when the file says something else than the copy, it comes in as an update does.",
  params: object({
    component: text(200, "id or name of a linked component"),
    path: text(4096, "the STEP or design file to link to (the host decides which paths it reads)"),
  }),
  result: object({ path: string(), previous_path: string(), warnings: array(string()), report: optional(linkReport) }),
  supported: ["a STEP link (NuoCAD's own: upstream refuses it, decision 57)", "a linked design"],
  rejected: ["configuration, names, occurrence", "parameters: component.set_link_parameters", "structure, flexible: component.link_mode"],
});

export const componentApplyLinkUpdate = defineCommand({
  id: "component.apply_link_update",
  effects: "mutating",
  own: true,
  summary: "Bring new copies of linked files in: for each STEP import or linked design, the asset the host added and the record of where it read it; builds a linked design again, matches parts, placements, bodies and faces to the old file's and writes every amend and rebind as one undo step.",
  params: object({
    updates: array(
      object({
        step: text(200, "the step that holds the link (component.links names it)"),
        path: text(200, "the new copy: an asset of this design, assets/<sha256>.step, or .nuocad for a linked design (asset.add)"),
        link: optional(nullable(linkRecord)),
        body_index: optional(count(0, 1_000_000, "an import of one body: its place in the new file (default: the matched body's)")),
      }),
      { min: 1, max: MAX_LINK_UPDATES },
      "the imports to update, each once",
    ),
    keep_units: optional(flag(`${KEEP_UNITS}; with the path an import has, it changes nothing but the record`)),
  }),
  result: object({ report: array(linkReport), failed: array(failedEntry), warnings: optional(array(string("e.g. the project's assets near the project file's limits (decision 56)"))) }),
  supported: ["the matching of decision 55: parts by name, part number and bodies; placements by name and place; bodies by solid name and geometry; faces exact, then moved within tolerance", "a linked design's bodies, components and faces by the steps of its own history", "one undo unit"],
});

export const componentBreakLink = defineCommand({
  id: "component.break_link",
  effects: "mutating",
  summary: "Unlink a linked component. A linked design's history becomes this design's: its steps, parameters and components, with what was built on it going on. A STEP file has no history, so it keeps its bodies, faces and every reference as imported bodies. Neither is read again.",
  params: object({ component: text(200, "id or name of a linked component") }),
  result: object({ component: string(), path: string(), history: flag(), features: array(string()), components: integer(), parameters: array(string()), renamed_parameters: array(object({ from: string(), to: string() })), nested_links: array(string()), notices: array(string()), warnings: array(string()) }),
  supported: ["a linked STEP file (its record removed by an amend of the import)", "a linked design, with the links inside it; one whose history cannot go on here keeps its bodies, and notices says why (history: false)"],
  rejected: [],
});
