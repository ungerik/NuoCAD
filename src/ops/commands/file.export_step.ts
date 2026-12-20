// file.export_step (upstream crates/engine/src/cmd/file.rs export_step and crates/io/src/lib.rs export_step_bodies and
// step_header, at b01cd9515700, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): the bodies as a STEP
// file, each its exact shape (step X1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md). Its flat structure is
// upstream's: one product named after the file, each body a named solid of it (a surface body a named surface model), in
// AP242 with millimetres; the header carries the design's author, organization and description (src/ops/step.ts).
//
// Where NuoCAD differs:
// - The core writes no files, so it is a read (no log entry), as file.save_mesh is: the file comes back as `data`, its
//   text, which the app saves (File › Export › STEP…). A `path` is refused here; a host that writes files takes it
//   through its `file` tool (src/mcp/files.ts: nuocad-mcp writes the file inside its directory, the product's name from
//   the file stem, as upstream). With no path to name the file, `name` gives the product's name and the header's file
//   name (upstream: the path's file stem).
// - OCCT writes the entities (STEPCAFControl_Writer), not upstream's own writer: no colours (NuoCAD's bodies have none),
//   layers or materials, and the solid's order is the design's.
// - Not ported: `structure: products` (a product per body), face names and persistent face names, the provenance stamp
//   (`stamp`, which waits for file.verify_export), `instance_suffix` (no occurrences before A1), `writer: cadmpeg`, PMI.
//   A design with components exports flat, as if every body were in one part: components are not occurrences until A1.
// - Product data and the time stamp, NuoCAD's own (owner, 2026-12-20; upstream writes the product's name alone and no
//   time): the product carries a part number (PRODUCT.id), a description and a revision (PRODUCT_DEFINITION_FORMATION.id)
//   from the design properties, or from a component's part properties when every body exported is in that one
//   component; its name, without `name`, is that component's name, else the design's project, else as upstream's. The
//   header's time stamp is the UTC time of the log entry the head is on. One product per component waits for A1.
// - Export is refused while a step does not build or a requirement fails, conflicts or is unknown (docs/design.md, the
//   failure table; docs/plans/2026-12-16-clearance-requirements.md), as every NuoCAD export is.

import { KernelFailure } from "../../kernel/types.js";
import { exportGateError } from "../dxfops.js";
import { unmetRow } from "../requirement-params.js";
import { requirementsGate, unmetRequirements } from "../requirements.js";
import { badParams, disabled, fail, kernelFailed, ok, unresolvedReference } from "../errors.js";
import { ROOT_COMPONENT } from "../../log/document.js";
import { AUTHOR, DESCRIPTION, ORGANIZATION, PART_NUMBER, PROJECT, REVISION, textOf, utcTime } from "../metadata.js";
import { partText } from "../partprops.js";
import { defineCommand } from "../registry.js";
import { array, flag, integer, nullable, object, oneOf, optional, string, text, type Infer } from "../schema.js";
import { withProductData, withStepHeader } from "../step.js";
import { EXPORT_PATH, pathRefused } from "../exportPath.js";

const ID = "file.export_step";

const params = object({
  path: optional(nullable(text(1000, EXPORT_PATH))),
  bodies: optional(nullable(array(text(), { max: 10_000 }, "the bodies to export, by name (default: every body), each a named solid of the one product"))),
  name: optional(nullable(text(200, "the product's name and the file name the header gives (`<name>.step`), as the path's file stem would give them; default the component's name when every body is in one component, else the design's project, else the one body's name, else \"design\""))),
  proceed: optional(nullable(flag("true: export although a requirement fails, conflicts or is unknown (ask the user first); without it such an export writes nothing and lists them (requirements_not_met)"))),
});

const result = object({
  format: oneOf(["Step"], "the file's format, as upstream names it"),
  name: string("the product's name"),
  encoding: oneOf(["text"], "`data` holds the file's text (STEP is ASCII: every other character is written as an escape)"),
  data: string("the file"),
  bytes: integer("the file's size in bytes"),
  bodies: array(object({ name: text(), solid: flag("false: a surface body, written as a surface model") })),
  requirements_unmet: optional(array(unmetRow, {}, "with proceed: the requirements the file went out with unmet")),
  warnings: array(string("what the file leaves out or changed")),
});

export type ExportStepParams = Infer<typeof params>;
export type ExportedStep = Infer<typeof result>;

export const fileExportStep = defineCommand({
  id: ID,
  effects: "read-only",
  summary: "The bodies as a STEP file (AP242, mm), each a named solid of one product, the header from the design properties, returned for the caller to save; refused while a step does not build.",
  params,
  result,
  supported: ["bodies (default all)", "name (the product's name, for the path's file stem)", "header from the design properties (author, organization, description), time stamp from the log (NuoCAD's)", "product data: part number, description and revision from the design's or the one component's properties (NuoCAD's)", "surface bodies as named surface models", "path through the `file` tool of a host that writes files (nuocad-mcp): a .step or .stp file, the name from its stem"],
  rejected: [
    "structure: products (a product per body)",
    "face_names, persistent_face_names (named faces)",
    "stamp (the provenance stamp waits for file.verify_export)",
    "instance_suffix (no occurrences before step A1)",
    "writer: cadmpeg",
  ],
  read: (p, doc) => {
    // Checked here, not in `check`: the host's file tool checks the same params before it runs this read without them.
    if (typeof p.path === "string") return fail(pathRefused(ID, p.path));
    // The gate answers before the bodies are looked up, as file.save_mesh's does.
    const intents = new Map(doc.folded.steps.map((s) => [s.stepId, s.intent]));
    const gate = exportGateError(doc.state.steps.map((s) => ({ stepId: s.stepId, command: s.command, status: s.status, intent: intents.get(s.stepId) ?? "" })), ID);
    if (gate) return fail(gate);
    const unmet = requirementsGate(ID, doc.state.requirements, p.proceed === true);
    if (unmet) return fail(unmet);
    const unmetNow = unmetRequirements(doc.state.requirements);
    const went = unmetNow.length ? { requirements_unmet: unmetNow } : {};
    const all = [...doc.state.bodies.keys()];
    if (!all.length) return fail(disabled(ID, "the design has no body to export", "solid.extrude"));
    const asked = p.bodies ?? [];
    const unknown = asked.find((b) => !doc.state.bodies.has(b));
    if (unknown !== undefined) return fail({ ...unresolvedReference(unknown, unknown, all, "bodies"), context: { pointer: `/bodies/${asked.indexOf(unknown)}`, ref: unknown, candidates: all } });
    // In the design's order, each once.
    const names = asked.length ? all.filter((n) => asked.includes(n)) : all;
    const m = doc.state.metadata;
    // The product is the design, or the one component every body exported is in: its properties go into the product.
    const holders = new Set(names.map((n) => doc.state.bodies.get(n)!.component));
    const only = holders.size === 1 ? [...holders][0]! : ROOT_COMPONENT;
    const part = only === ROOT_COMPONENT ? undefined : doc.state.components.get(only);
    const props = part ? part.metadata : m;
    const text = (key: string) => (part ? partText(props, key) : textOf(m, key));
    const name = p.name ?? part?.name ?? textOf(m, PROJECT) ?? (names.length === 1 ? names[0]! : "design");
    if (!name.trim()) return fail(badParams(ID, "/name", "a name with a character other than white space", p.name));
    const bodies = names.map((n) => ({ name: n, body: doc.state.bodies.get(n)!.body }));
    let written: string;
    try {
      written = doc.replayer.stepText(name, bodies);
    } catch (e) {
      if (!(e instanceof KernelFailure)) throw e;
      return fail(kernelFailed(ID, `the STEP writer refused the bodies: ${e.detail}`, "export fewer bodies to find the one it refuses", e.message));
    }
    const product = withProductData(written, { name, partNumber: text(PART_NUMBER), description: text(DESCRIPTION), revision: text(REVISION) });
    const data = withStepHeader(product, { fileName: `${name}.step`, timeStamp: utcTime(doc.dates.modified) ?? undefined, author: textOf(m, AUTHOR) ?? undefined, organization: textOf(m, ORGANIZATION) ?? undefined, description: textOf(m, DESCRIPTION) ?? undefined });
    const listed = bodies.map((b) => ({ name: b.name, solid: doc.replayer.measure(b.body).closed }));
    // STEP text is ASCII once escaped: one byte per character.
    return ok({ format: "Step" as const, name, encoding: "text" as const, data, bytes: data.length, bodies: listed, warnings: [], ...went });
  },
});
