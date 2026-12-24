// The params of the appearance commands (upstream crates/engine/src/schema/appearance.rs at
// b01cd9515700fedc2f2bc2051b472dc93859d65e; appearance.ts has the rules the schemas cannot say). A light module (schemas
// only), so the UI's command list and describe_command read them without the kernel.

import { faceRef } from "./requirement-params.js";
import { array, bodyRef, count, describe, flag, nullable, number, object, optional, point3, string, text, tuple, union, type Infer } from "./schema.js";
import { MAX_FACE_SPOTS, MAX_LOOK_NAME } from "./appearance.js";

/** A colour as color_param reads it: `"#rrggbb"` (the `#` optional) or `[r, g, b]` of numbers 0–255. */
export const colorSchema = union([string(), tuple([number(), number(), number()])], '"#rrggbb" or [r, g, b] with values 0–255', 'a colour: "#rrggbb" or [r, g, b] with values 0–255');

/** One face of `faces`: a point on it, the point with the body it is on, or the face by the step and role naming it. */
export const faceSpot = union(
  [point3("a point on the face, [x, y, z] in mm"), object({ point: point3(), body: optional(bodyRef("the body the point is on")) }), faceRef],
  "a point [x, y, z], {point: [x, y, z], body}, or {step, role} (get_state lists faces' roles)",
  "a face: a point on it in mm, [x, y, z] or {point, body} to say which body, or {step, role} as a pick names it",
);

const targets = {
  bodies: optional(nullable(array(bodyRef("a body by name (bound to the step that made it: a rename keeps the look)"), { max: MAX_FACE_SPOTS }))),
  faces: optional(nullable(array(faceSpot, { max: MAX_FACE_SPOTS }, `faces, at most ${MAX_FACE_SPOTS}`))),
  body: optional(nullable(bodyRef("the body the `faces` points are on, for points that name none (default: a body with a face there)"))),
  components: optional(nullable(array(text(200, "a component by name or id"), { max: MAX_FACE_SPOTS }))),
};

export const assignParams = object({
  ...targets,
  appearance: optional(nullable(text(MAX_LOOK_NAME * 4, "a library appearance's name (appearance.library); with `color`, that colour under this name"))),
  color: optional(nullable(colorSchema)),
  opacity: optional(nullable(number("0 (clear) to 1 (opaque); default 1, or the appearance's own"))),
  name: optional(nullable(text(MAX_LOOK_NAME * 4, "a label for a copied look: needs `color`, not with `appearance`"))),
});

export const pasteParams = object(targets);

/** A saved look: a library name, or `{name, color, opacity}` as appearance.list reports it. */
export const lookSchema = union(
  [text(MAX_LOOK_NAME * 4), object({ name: optional(string()), color: optional(colorSchema), opacity: optional(number()), appearance: optional(string()) })],
  "a library name or a look {name, color, opacity}",
);

export const replaceParams = object({
  from: describe(lookSchema, "the look to replace: a library name, or {name, color, opacity} as appearance.list reports it"),
  to: describe(lookSchema, "the look it becomes: a library name, or {name, color, opacity}"),
  scope: optional(nullable(object({ bodies: optional(nullable(array(bodyRef(), { max: MAX_FACE_SPOTS }))), components: optional(nullable(array(text(200), { max: MAX_FACE_SPOTS }))) }, "only these bodies (with their faces) and components (default: every override)"))),
});

/** A target whose look a read resolves: a body, one face of it by index (as appearance.list counts them), or a component. */
export const chainTarget = union(
  [object({ body: bodyRef() }), object({ body: bodyRef(), face: count(0, 1_000_000, "the face's zero-based index") }), object({ component: text(200, "a component by name or id") })],
  "{body}, {body, face} or {component}",
  "what the look is taken from: {body}, one face of it by index as {body, face}, or {component}",
);

export const libraryParams = object({});
export const listParams = object({ body: optional(nullable(bodyRef("a body: the reply adds its resolved look and its faces'"))), active_only: optional(nullable(flag("only overrides whose body or component is in the design now (default false)"))) });
export const chainParams = object({ target: chainTarget });
export const copyParams = object({ target: chainTarget });
export const pickUpParams = object({ target: optional(nullable(chainTarget)) });
export const paintParams = object({
  appearance: optional(nullable(text(MAX_LOOK_NAME * 4, "a library appearance's name to paint with (appearance.library)"))),
  color: optional(nullable(colorSchema)),
  opacity: optional(nullable(number())),
  name: optional(nullable(text(MAX_LOOK_NAME * 4, "a label for the look: needs `color`, not with `appearance`"))),
  done: optional(nullable(flag("true ends the paint tool"))),
});
export const favoriteParams = object({ look: object({ appearance: optional(nullable(text(MAX_LOOK_NAME * 4))), color: optional(nullable(colorSchema)), opacity: optional(nullable(number())), name: optional(nullable(text(MAX_LOOK_NAME * 4))) }, "a look: a library `appearance`, or `color` with `opacity` and `name`"), favorite: flag("true to mark, false to unmark") });

export const APPEARANCE_PARAMS = {
  "appearance.assign": assignParams,
  "appearance.paste": pasteParams,
  "appearance.replace": replaceParams,
} as const;

/** The keys each logged appearance command takes (cadops.ts KEYS). */
export const APPEARANCE_KEYS = Object.fromEntries(Object.entries(APPEARANCE_PARAMS).map(([id, s]) => [id, Object.keys(s.properties)])) as Record<keyof typeof APPEARANCE_PARAMS, string[]>;

export type ChainTarget = Infer<typeof chainTarget>;
