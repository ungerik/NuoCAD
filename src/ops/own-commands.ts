// NuoCAD's own commands: ids upstream solidcraft does not have, so neither the catalogue overlay
// (docs/cad-catalogue.overlay.json, generated from upstream's registry) nor the UI's generated command list
// (src/ui/generated/commands.json) can name them. What those give an upstream command, this list gives an own one: where
// the toolbar shows it, its icon, the sentence describe_command shows, and its params' JSON Schema (porting guide §4,
// "NuoCAD's own commands"). The command itself is implemented as the others are (cadops.ts KEYS, paramsError, execute;
// replay.ts runStep), and its id is listed in scripts/port-docs-allowlist.txt so the docs may name it.

import { V_ANGLE_MAX, V_ANGLE_MIN } from "./engrave.js";
import { MIN_LENGTH_MM } from "../kernel/types.js";
import { MODEL_RANGE_MM } from "../sketch/model.js";
import { REQUIREMENT_PARAMS } from "./requirement-params.js";
import { provenanceShape } from "./agent/provenance.js";
import { toJsonSchema } from "./schema.js";
import { INSERT_GEOMETRY_SCHEMA } from "../sketch/insertGeometry.js";
import { COMPARE_DESIGNS_SUMMARY } from "./compare-designs-params.js";

export interface OwnCommand {
  readonly id: string;
  /** The toolbar's label, tab and panel, and the icon's name (src/ui/assets/icons-nuocad/svg/model/<icon>.svg). */
  readonly label: string;
  readonly tab: string;
  readonly panel: string;
  readonly icon: string;
  /** The upstream command the toolbar shows it after (in its panel). */
  readonly after: string;
  /** One sentence, as describe_command shows it. */
  readonly summary: string;
  /** JSON Schema 2020-12 of the params; cadops.ts paramsError is what checks them. Absent for a command of the registry:
   *  its definition has them. */
  readonly paramsSchema?: Readonly<Record<string, unknown>>;
}

const length = (description: string, min = MIN_LENGTH_MM) => ({ type: "number", minimum: min, maximum: MODEL_RANGE_MM, description });
const faceRef = {
  description: "A flat face of a step's body to cut into: {step, role} or {step, index}. Absent: the sketch's plane",
  oneOf: [
    { type: "object", properties: { step: { type: "string" }, role: { type: "string" } }, required: ["step", "role"], additionalProperties: false },
    { type: "object", properties: { step: { type: "string" }, index: { type: "integer", minimum: 0 } }, required: ["step", "index"], additionalProperties: false },
  ],
};

export const OWN_COMMANDS: readonly OwnCommand[] = [
  {
    id: "solid.engrave",
    label: "Engrave",
    tab: "SOLID",
    panel: "CREATE",
    icon: "engrave",
    after: "solid.emboss",
    summary: "Cuts a groove along sketch curves with a V, ball or flat engraving tool; the reply's width is the groove's width at the face.",
    paramsSchema: {
      type: "object",
      properties: {
        sketch: { type: "string", description: "The sketch's step id or name; absent: the last finished sketch" },
        curves: { type: "array", items: { type: "string" }, minItems: 1, uniqueItems: true, description: "Curve ids of the sketch; absent: every curve that is not construction geometry, the outline of the sketch's face (sketch.create project_edges) only when it is all there is" },
        tool: {
          description: "The engraving tool, turning about the sketch's normal",
          oneOf: [
            {
              type: "object",
              properties: {
                shape: { const: "v" },
                angle: { type: "number", minimum: V_ANGLE_MIN, maximum: V_ANGLE_MAX, description: "The V's included angle in degrees" },
                depth: length("How deep the tip cuts below the face (mm)"),
                tip_diameter: length("The flat at the V's tip (mm); default 0", 0),
              },
              required: ["shape", "angle", "depth"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: { shape: { const: "ball" }, diameter: length("The ball's diameter (mm)"), depth: length("How deep it cuts (mm); deeper than the radius, the groove's walls run straight up") },
              required: ["shape", "diameter", "depth"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: { shape: { const: "flat" }, diameter: length("The end mill's diameter (mm)"), depth: length("How deep it cuts (mm)") },
              required: ["shape", "diameter", "depth"],
              additionalProperties: false,
            },
          ],
        },
        targets: { type: "array", items: { type: "string" }, minItems: 1, uniqueItems: true, description: "The bodies to cut; absent: every body the groove meets" },
        face: faceRef,
      },
      required: ["tool"],
      additionalProperties: false,
    },
  },
  // Requirements (docs/plans/2026-12-16-clearance-requirements.md): no toolbar place yet (tab ""), as upstream's Clearance.
  {
    id: "requirement.clearance",
    label: "Clearance Requirement",
    tab: "",
    panel: "",
    icon: "interference",
    after: "inspect.interference",
    summary: "Records that two bodies (or chosen faces of them) must stay at least min_mm apart, optionally at most max_mm, optionally along a direction, after allowances that may close the gap; checked again on every change, and an export warns while it is not met.",
    paramsSchema: toJsonSchema(REQUIREMENT_PARAMS["requirement.clearance"]),
  },
  {
    id: "requirement.no_overlap",
    label: "No Overlap Requirement",
    tab: "",
    panel: "",
    icon: "interference",
    after: "requirement.clearance",
    summary: "Records that two bodies must not share volume (touching is allowed); checked again on every change, and an export warns while it is not met.",
    paramsSchema: toJsonSchema(REQUIREMENT_PARAMS["requirement.no_overlap"]),
  },
  {
    id: "requirement.rationale",
    label: "Design Rationale",
    tab: "",
    panel: "",
    icon: "interference",
    after: "requirement.no_overlap",
    summary: "Records a requirement in prose only, with its source: design rationale, listed as inert (never as passing).",
    paramsSchema: toJsonSchema(REQUIREMENT_PARAMS["requirement.rationale"]),
  },
  // STEP import (docs/plans/2026-11-18-extensions-mesh-assemblies.md, step X2): one body of a STEP file, the step
  // file.insert_step makes per body of the file it brings in (and locks); upstream keeps the bodies in its import step.
  {
    id: "file.import_body",
    label: "Import Body",
    tab: "",
    panel: "",
    icon: "import",
    after: "file.insert_step",
    summary: "One body of a STEP asset (solid: its number, from 1, in the kernel's order: the file's solids, then its surface bodies), as a new body; file.insert_step makes one per body of the file.",
    paramsSchema: {
      type: "object",
      properties: {
        path: { type: "string", pattern: "^assets/[0-9a-f]{64}\\.step$", description: "The STEP file: an asset of this design, assets/<sha256>.step" },
        solid: { type: "integer", minimum: 1, description: "The body's number in the file, from 1: its solids, then its surface bodies" },
        name: { type: "string", minLength: 1, maxLength: 200, description: "The new body's name; default the next free Body <n>" },
        up: { enum: ["z", "y"], description: "z (default: the file's axes are kept) or y (the file has Y up: turned a quarter turn about X)" },
        frame: { enum: ["file", "part"], description: "file (default: the body where the file places it) or part (in its own part's frame, placed by its component: an assembly's import; not with up)" },
        complex_unit_factors: { type: "boolean", description: "Recorded by a new import of a file that needs it (default true there): the file's units are read by their conversion factors, also an inch whose factor is a complex instance, so the body has its real size; false, or a saved step without it: such a unit is read as 1 mm, as it was before" },
        provenance: { ...toJsonSchema(provenanceShape), description: "Recorded by body.remove_history and timeline.use_rebuilt: the body the shape was taken from" },
      },
      required: ["path", "solid"],
      additionalProperties: false,
    },
  },
  // Linked designs (step A3b of docs/plans/2026-11-18-extensions-mesh-assemblies.md): one body of a linked design, the step
  // component.insert_design makes per body of it (and locks); upstream keeps the bodies in its link step.
  {
    id: "file.import_design_body",
    label: "Linked Body",
    tab: "",
    panel: "",
    icon: "import",
    after: "component.insert_design",
    summary: "One finished body of a design asset (body: the step that made it there), built there with the values given for its parameters; component.insert_design makes one per body of the linked design.",
    paramsSchema: {
      type: "object",
      properties: {
        path: { type: "string", pattern: "^assets/[0-9a-f]{64}\\.nuocad$", description: "The design file: an asset of this design, assets/<sha256>.nuocad" },
        body: { type: "string", minLength: 1, maxLength: 200, description: "The id of the step that made the body in its design" },
        at: { type: "array", minItems: 1, maxItems: 64, items: { type: "string", minLength: 1, maxLength: 200 }, description: "The placements its component stands at there, from that design down, where the body came in without its component; absent: the body in its component's own frame" },
        parameters: { type: "object", maxProperties: 64, additionalProperties: { type: "number" }, description: "Values that design is built with, by parameter name: mm, degrees, or without a unit" },
        name: { type: "string", minLength: 1, maxLength: 200, description: "The new body's name; default the next free Body <n>" },
      },
      required: ["path", "body"],
      additionalProperties: false,
    },
  },
  // Occurrences (step A1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md): the step component.mirror writes per
  // body when it mirrors as opposite_hand. Upstream holds the mirror image inside its mirror command; NuoCAD logs one step
  // per body so later features can name the mirrored body's faces. No toolbar place: Mirror (component.mirror) makes it.
  {
    id: "component.mirror.body",
    label: "Mirrored Body",
    tab: "",
    panel: "",
    icon: "mirror",
    after: "component.mirror",
    summary: "Builds the mirror image of a body in the active component, reflected in the body's own origin plane across the given axis, and follows the source body as it changes; component.mirror (as opposite_hand) writes it for each body of the part.",
    paramsSchema: {
      type: "object",
      properties: {
        source: { type: "string", minLength: 1, maxLength: 200, description: "The step id of the step that made the source body" },
        axis: { enum: [0, 1, 2], description: "The component's own axis the reflection reverses (0 x, 1 y, 2 z)" },
        name: { type: "string", minLength: 1, maxLength: 200, description: "The mirrored body's name" },
      },
      required: ["source", "axis", "name"],
      additionalProperties: false,
    },
  },
  // The step solid.split_body writes for each new body it makes. Upstream's pieces are bodies of the split itself, found by
  // name; NuoCAD logs a step per body, so references to a piece name its step and stay with it. No toolbar place.
  {
    id: "solid.split_piece",
    label: "Split Piece",
    tab: "",
    panel: "",
    icon: "split_body",
    after: "solid.split_body",
    summary: "Holds one of the new bodies a split makes; solid.split_body writes one for each piece but the first, and it goes with the split. An amend of its name renames the body.",
    paramsSchema: {
      type: "object",
      properties: {
        split: { type: "string", minLength: 1, maxLength: 200, description: "The step id of the solid.split_body the body is a piece of" },
        name: { type: "string", minLength: 1, maxLength: 200, description: "The body's name" },
      },
      required: ["split", "name"],
      additionalProperties: false,
    },
  },
  // Mesh import (docs/plans/2026-11-18-extensions-mesh-assemblies.md, step M3): one mesh of a mesh file, the step
  // file.insert_mesh makes per mesh of the file it brings in (and locks); upstream keeps the meshes in its import step.
  {
    id: "file.import_mesh",
    label: "Import Mesh",
    tab: "",
    panel: "",
    icon: "import",
    after: "file.insert_mesh",
    summary: "One mesh of a mesh asset (mesh: its number, from 1, in the file's order), imported with units, gap and up as a mesh body; file.insert_mesh makes one per mesh of the file.",
    paramsSchema: {
      type: "object",
      properties: {
        path: { type: "string", pattern: "^assets/[0-9a-f]{64}\\.(stl|obj|ply|3mf|gltf|glb)$", description: "The mesh file: an asset of this design, assets/<sha256>.<format>" },
        mesh: { type: "integer", minimum: 1, description: "The mesh's number in the file, from 1" },
        name: { type: "string", minLength: 1, maxLength: 200, description: "The new body's name; default the next free Body <n>" },
        units: { enum: ["um", "mm", "cm", "m", "in", "ft"], description: "The unit the file's coordinates are in; default the one the file states" },
        gap: { type: "number", minimum: 0, maximum: 10, description: "Points closer than this (mm, after scaling) on every axis become one vertex; 0 joins only equal points" },
        up: { enum: ["z", "y"], description: "The axis the file holds up; default the format's (glTF: y, turned a quarter turn about X)" },
      },
      required: ["path", "mesh", "gap"],
      additionalProperties: false,
    },
  },
  // Whole sketches at once (docs/plans/2026-12-28-solidcraft-files.md): what opening a solidcraft file records its sketches
  // with, and an agent's way to draw an outline with its constraints in one call. No toolbar place: a person draws.
  {
    id: "sketch.insert_geometry",
    label: "Insert Geometry",
    tab: "",
    panel: "",
    icon: "import",
    after: "sketch.insert_dxf",
    summary: "Adds points, curves and geometric constraints to the open sketch in one step, under the ids given, so a whole outline with its constraints is one call; dimensions follow as sketch.dimension calls.",
    paramsSchema: INSERT_GEOMETRY_SCHEMA,
  },
  // Comparing two designs (docs/plans/2026-12-25-compare-designs.md): a registry read, so its summary and params come from
  // its definition (src/ops/commands/inspect.compare_designs.ts). Upstream has it in its engine only, with no command.
  {
    id: "inspect.compare_designs",
    label: "Compare Designs",
    tab: "SOLID",
    panel: "INSPECT",
    icon: "compare_designs",
    after: "inspect.compare",
    summary: COMPARE_DESIGNS_SUMMARY,
  },
];

export const OWN_BY_ID: ReadonlyMap<string, OwnCommand> = new Map(OWN_COMMANDS.map((c) => [c.id, c]));
