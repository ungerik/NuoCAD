// What a selection holds, for the app's store (src/ui/store.ts, which exports it on) and for a server with no app
// (headless.ts), whose type declarations may not reach the app's. No imports.

export type PlaneName = "XY" | "XZ" | "YZ";

/** What a click selects (ui-egui selection.rs, reduced to what the ported commands use). */
export type Sel =
  | { readonly kind: "body"; readonly body: string }
  | { readonly kind: "face"; readonly body: string; readonly index: number }
  | { readonly kind: "edge"; readonly body: string; readonly index: number }
  | { readonly kind: "feature"; readonly step: string }
  | { readonly kind: "plane"; readonly name: PlaneName }
  /** A construction plane, axis or point, by the construct.* step that made it. */
  | { readonly kind: "cplane"; readonly step: string }
  | { readonly kind: "caxis"; readonly step: string }
  | { readonly kind: "cpoint"; readonly step: string }
  /** A body's corner (Project's model vertices). */
  | { readonly kind: "vertex"; readonly body: string; readonly index: number }
  /** The origin point and its axes (browser rows), which Project takes. */
  | { readonly kind: "origin" }
  | { readonly kind: "axis"; readonly name: "X" | "Y" | "Z" }
  | { readonly kind: "sketch"; readonly step: string }
  /** Entities of the sketch being edited: points, curves, and constraints (glyphs and dimensions). */
  | { readonly kind: "skpoint"; readonly id: string }
  | { readonly kind: "skcurve"; readonly id: string }
  | { readonly kind: "skcons"; readonly id: string }
  /** The middle of a line of the sketch being edited, `id` the line's (upstream Sel::SketchMidpoint, #5159). */
  | { readonly kind: "skmid"; readonly id: string }
  /** A canvas (a reference image: its canvas.insert step id), picked in the browser or the viewport. */
  | { readonly kind: "canvas"; readonly id: string }
  /** A component in the browser tree (`"root"` or a component.create step id). */
  | { readonly kind: "component"; readonly id: string }
  /** One place a component stands in: the occurrence ids from the design down (upstream Sel::Occurrence). */
  | { readonly kind: "occurrence"; readonly path: readonly string[] }
  /** A joint between placed parts, by its id. */
  | { readonly kind: "joint"; readonly id: string }
  /** A closed region of a finished sketch, by its place in the sketch's list (upstream Sel::Profile). */
  | { readonly kind: "region"; readonly sketch: string; readonly index: number }
  /** A curve (or 3D wire) and a point of a finished sketch (upstream Sel::ExternalSketchCurve and ExternalSketchPoint). */
  | { readonly kind: "excurve"; readonly sketch: string; readonly id: string }
  | { readonly kind: "expoint"; readonly sketch: string; readonly id: string };
