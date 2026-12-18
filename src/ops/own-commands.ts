// NuoCAD's own commands: ids upstream solidcraft does not have, so neither the catalogue overlay
// (docs/cad-catalogue.overlay.json, generated from upstream's registry) nor the UI's generated command list
// (src/ui/generated/commands.json) can name them. What those give an upstream command, this list gives an own one: where
// the toolbar shows it, its icon, the sentence describe_command shows, and its params' JSON Schema (porting guide §4,
// "NuoCAD's own commands"). The command itself is implemented as the others are (cadops.ts KEYS, paramsError, execute;
// replay.ts runStep), and its id is listed in scripts/port-docs-allowlist.txt so the docs may name it.

import { V_ANGLE_MAX, V_ANGLE_MIN } from "./engrave.js";
import { MIN_LENGTH_MM } from "../kernel/types.js";
import { MODEL_RANGE_MM } from "../sketch/model.js";
import { CONTACT_PARAMS, REQUIREMENT_PARAMS } from "./requirement-params.js";
import { toJsonSchema } from "./schema.js";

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
  /** JSON Schema 2020-12 of the params; cadops.ts paramsError is what checks them. */
  readonly paramsSchema: Readonly<Record<string, unknown>>;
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
        curves: { type: "array", items: { type: "string" }, minItems: 1, uniqueItems: true, description: "Curve ids of the sketch; absent: every drawn (not construction) curve" },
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
  // Upstream's intended contacts (#32248) came after this branch's ledger pin (0d753a90), so the generated catalogue does
  // not have them yet: they are listed here until the pin moves to b01cd951 or later, then the overlay names them.
  {
    id: "assembly.intended_contact.add",
    label: "Mark Contact Intended",
    tab: "",
    panel: "",
    icon: "interference",
    after: "requirement.rationale",
    summary: "Saves a pair of bodies as touching or overlapping by design, with why: inspect.interference then calls the overlap intended and inspect.clearance lists the pair apart. A pair saved again takes the new reason.",
    paramsSchema: toJsonSchema(CONTACT_PARAMS["assembly.intended_contact.add"]),
  },
  {
    id: "assembly.intended_contact.remove",
    label: "Remove Intended Contact",
    tab: "",
    panel: "",
    icon: "delete",
    after: "assembly.intended_contact.add",
    summary: "Removes a saved intended contact by its two sides, in either order: a body by its name now, or the name it was saved with when the body is gone.",
    paramsSchema: toJsonSchema(CONTACT_PARAMS["assembly.intended_contact.remove"]),
  },
];

export const OWN_BY_ID: ReadonlyMap<string, OwnCommand> = new Map(OWN_COMMANDS.map((c) => [c.id, c]));
