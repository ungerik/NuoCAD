// The params of the requirement commands (NuoCAD's own: docs/plans/2026-12-16-clearance-requirements.md) and of the
// intended contacts (upstream assembly.intended_contact.*, #32248, crates/engine/src/schema/intended_contacts.rs and
// crates/engine/src/cmd/intended_contacts.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e, past this branch's ledger pin;
// behaviour re-implemented from reading). A light module (schemas only), so the UI's command list and describe_command
// can read them without the kernel.

import { array, bodyRef, flag, nullable, number, object, oneOf, optional, string, text, tuple, union, type Infer, type Schema } from "./schema.js";

/** A face by the step whose topology names it and its role there: survives renames and rebuilds. */
export const faceRef = object({ step: text(200, "the step whose topology names the face (get_state lists them)"), role: text(200, "the face's role in that step's topology") });

/** Only these faces of an operand take part. */
export const facesOf = (which: string) => optional(nullable(array(faceRef, { min: 1, max: 1000 }, `only these faces of ${which} take part (default: the whole body)`)));

/** The direction of a directional gap. */
export const alongSchema = union(
  [
    oneOf(["x", "y", "z", "-x", "-y", "-z"], "a world axis"),
    tuple([number(), number(), number()], "a world vector (not zero; its length does not matter)"),
    object({ normal: faceRef }, "the outward normal of a flat face of either body, by {step, role}: the direction turns with the part"),
  ],
  'a world axis ("x", "-z", …), a vector [x, y, z], or {normal: {step, role}}',
  "how far `a` travels along this direction before it touches `b` (default: the shortest 3D gap)",
);

/** The most a limit or an allowance may be (mm): upstream's MAX_CLEARANCE. */
export const MAX_LIMIT_MM = 1e6;
/** The longest prose, source, label and reason. */
export const MAX_PROSE = 2000;
export const MAX_SOURCE = 500;
/** Upstream's MAX_REASON (schema/intended_contacts.rs). */
export const MAX_REASON = 500;
/** Upstream's MAX_CONTACTS (cmd/intended_contacts.rs). */
export const MAX_CONTACTS = 10_000;
export const MAX_ALLOWANCES = 100;

/** Text with something in it but spaces, at most `max` characters. */
export function filled(max: number, description: string): Schema<string> {
  const base = text(max, description);
  const expected = `text that is not blank, at most ${max} characters`;
  return { ...base, check: (v, at) => (typeof v === "string" && v.trim() !== "" && [...v].length <= max ? null : { pointer: at, expected, got: v }), json: () => ({ ...base.json(), minLength: 1, maxLength: max, pattern: "\\S" }) };
}

/** A number from `min` to `max`. */
export function between(min: number, max: number, description: string): Schema<number> {
  const base = number(description);
  const expected = `a number from ${min} to ${max}`;
  return { ...base, check: (v, at) => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? null : { pointer: at, expected, got: v }), json: () => ({ ...base.json(), minimum: min, maximum: max }) };
}

const prose = filled(MAX_PROSE, "why the design needs this, in a sentence a person reads: the requirement's reason (mandatory)");
const source = optional(nullable(filled(MAX_SOURCE, 'where it comes from: a drawing, a datasheet, a knowledge unit, "stated by <who>" (default: stated by the author of the call)')));
/** An amend that loosens a requirement says why: the history keeps it. */
export const weakenSchema = object({ reason: filled(MAX_PROSE, "why the limit is loosened: kept in the requirement's history") }, "loosening a requirement's limit (or retracting one that is not met) is refused without a reason");

export const allowance = object({
  label: filled(200, 'what may close the gap, such as "print tolerance, lid"'),
  mm: between(0, MAX_LIMIT_MM, "how far it may close the gap (mm)"),
  source: optional(nullable(filled(MAX_SOURCE, "where the number comes from"))),
});

export const clearanceParams = object({
  prose,
  source,
  a: bodyRef("one body, by name (recorded by the step that made it: a rename keeps the requirement)"),
  b: bodyRef("the other body"),
  a_faces: facesOf("a"),
  b_faces: facesOf("b"),
  along: optional(nullable(alongSchema)),
  min_mm: between(0, MAX_LIMIT_MM, "the smallest gap allowed after the allowances (mm; 0: touching is allowed, overlapping is not)"),
  max_mm: optional(nullable(between(0, MAX_LIMIT_MM, "the largest nominal gap allowed (mm): a fit band with min_mm"))),
  allowances: optional(nullable(array(allowance, { max: MAX_ALLOWANCES }, "what may close the gap in the worst case: the worst gap is the nominal gap less their sum"))),
  weaken: optional(nullable(weakenSchema)),
});

export const noOverlapParams = object({
  prose,
  source,
  a: bodyRef("one body, by name (recorded by the step that made it)"),
  b: bodyRef("the other body"),
  weaken: optional(nullable(weakenSchema)),
});

export const rationaleParams = object({ prose, source, weaken: optional(nullable(weakenSchema)) });

export const contactAddParams = object({
  a: bodyRef("one side: a body's name (recorded by the step that made it, so a rename keeps the pair)"),
  b: bodyRef("the other side"),
  reason: filled(MAX_REASON, 'why the two are meant to meet, such as "soldered to its pad"'),
});

export const contactRemoveParams = object({
  a: text(200, "one side as saved: a body's name now, or the name it was saved with when the body is gone"),
  b: text(200, "the other side"),
});

/** A requirement an export went out with unmet (requirements.ts UnmetRequirement). */
export const unmetRow = object({
  step: string("the requirement's step id"),
  prose: string(),
  status: oneOf(["fail", "conflict", "unknown"]),
  why: string(),
  margin_mm: nullable(number("how far the worst gap is above the minimum (negative: short); null when not measured")),
});

export const requirementListParams = object({ history: optional(nullable(flag("each requirement's amends that loosened it, with their reasons"))) });
export const contactListParams = object({});

export type ClearanceRequirementParams = Infer<typeof clearanceParams>;
export type NoOverlapRequirementParams = Infer<typeof noOverlapParams>;
export type FaceRef = Infer<typeof faceRef>;

export const REQUIREMENT_PARAMS = {
  "requirement.clearance": clearanceParams,
  "requirement.no_overlap": noOverlapParams,
  "requirement.rationale": rationaleParams,
} as const;
export type RequirementCommand = keyof typeof REQUIREMENT_PARAMS;
export const REQUIREMENT_COMMANDS = Object.keys(REQUIREMENT_PARAMS) as RequirementCommand[];
export const isRequirementCommand = (id: string): id is RequirementCommand => id in REQUIREMENT_PARAMS;

export const CONTACT_PARAMS = {
  "assembly.intended_contact.add": contactAddParams,
  "assembly.intended_contact.remove": contactRemoveParams,
} as const;
export type ContactCommand = keyof typeof CONTACT_PARAMS;
export const isContactCommand = (id: string): id is ContactCommand => id in CONTACT_PARAMS;

/** The keys each command takes (cadops.ts KEYS). */
export const REQUIREMENT_KEYS = Object.fromEntries([...Object.entries(REQUIREMENT_PARAMS), ...Object.entries(CONTACT_PARAMS)].map(([id, s]) => [id, Object.keys(s.properties)])) as Record<RequirementCommand | ContactCommand, string[]>;
