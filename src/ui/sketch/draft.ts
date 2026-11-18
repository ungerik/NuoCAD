// The Dimension tool's draft as it is drawn (dim_view.rs show): laid out as a placed dimension is, its text where the
// tool has it and its value the typed one once that parses. The overlay draws it; the tool's ring stays off its text.

import type { SketchView } from "../../ops/cadops";
import { layoutDimensions, type DimView } from "./annotate";
import type { Projector } from "./geom";
import { shownDraft, type LiveDimension } from "./tools";

export function draftView(dim: LiveDimension, project: Projector, px: number): DimView | null {
  const d = shownDraft(dim);
  if (!d) return null;
  const sk: SketchView = { ...d.sketch, constraints: [d.constraint] };
  return layoutDimensions(sk, project, px)[0] ?? null;
}
