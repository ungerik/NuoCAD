// How a picture may draw the bodies (screenshot's `style`), by upstream's names (crates/engine/src/cmd/view_navigation.rs
// view.visual_style at ca999a7d371d45aae4e5380d6d927442a1d949fd). The app's own viewport has the first four (settings.ts).
// No imports: the tool layer reads the names too.

export const PICTURE_STYLES = ["shaded_with_edges", "shaded", "wireframe", "shaded_with_hidden_edges", "shaded_with_sharp_edges", "shaded_with_faint_tangents"] as const;
export type PictureStyle = (typeof PICTURE_STYLES)[number];

export interface StyleDraws {
  readonly faces: boolean;
  readonly edges: boolean;
  /** Edges behind the model, faintly. */
  readonly hiddenEdges: boolean;
  /** Edges over which the surface runs on without a corner. */
  readonly tangents: "drawn" | "faint" | "left out";
}

export function pictureDraws(style: PictureStyle): StyleDraws {
  return {
    faces: style !== "wireframe",
    edges: style !== "shaded",
    hiddenEdges: style === "shaded_with_hidden_edges",
    tangents: style === "shaded_with_sharp_edges" ? "left out" : style === "shaded_with_faint_tangents" ? "faint" : "drawn",
  };
}
