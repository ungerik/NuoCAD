// What the agent views look at (docs/plans/2026-12-18-agent-views.md): the design as a client draws it, with no DOM and
// no three.js, so the tab (from its store) and a headless runtime (from a snapshot, step V4) answer view requests with
// the same code. The app's store has this shape, so the tab passes its state as it is.

import type { PictureStyle } from "./pictureStyles.js";
import type { DisplayTessellation, Vec3 } from "../kernel/types.js";
import { toWorld } from "../geom/frame.js";
import type { SketchView } from "../ops/cadops.js";
import { curvePolyline } from "../sketch/geom.js";
import type { BodyView, Snapshot } from "../runtime/protocol.js";
import type { SectionState } from "../ops/section.js";
import type { PaintImages } from "./paintTextures.js";
import type { DrawnSection } from "./section.js";

export interface ViewScene {
  readonly snapshot: Pick<Snapshot, "state" | "steps" | "sketches" | "bodies" | "planes" | "axes" | "points" | "built" | "design" | "placements"> | null;
  /** The display meshes by id. */
  readonly meshes: ReadonlyMap<string, DisplayTessellation>;
  /** Bodies the user hid: not drawn, not picked. */
  readonly hiddenBodies: ReadonlySet<string>;
  /** Construction planes, axes and points the user hid, by step id. */
  readonly hiddenPlanes?: ReadonlySet<string>;
  /** One picture's own `isolate`, `hide` and `opacity` (shown.ts pictureScene): `snapshot.bodies` then holds what it
   *  draws alone. */
  readonly picture?: PictureLooks;
  /** What it is cut by in place of the design's own section (section.ts sceneSection): a picture's `section`, or an open
   *  dialog's preview. Null: by nothing. */
  readonly cut?: SectionState | null;
  /** The images of imported materials, for who draws or averages them without a graphics card (paintTextures.ts); absent:
   *  a material shows its plain colour. */
  readonly textures?: PaintImages;
  /** The Section Analysis its bodies are cut by (section.ts sectionedScene): `meshes` then holds them cut. */
  readonly section?: DrawnSection;
}

/** What one picture shows differently from the design. */
export interface PictureLooks {
  /** Bodies the picture leaves out at every place as asked, in `hiddenBodies` too. */
  readonly leftOut: ReadonlySet<string>;
  /** The design's drawn bodies the picture does not show. */
  readonly without: ReadonlySet<BodyView>;
  /** It shows what it was asked for and no other body (`isolate`). */
  readonly isolated: boolean;
  /** How opaque the bodies it fades are drawn, 0 to 1, times their appearance's own opacity. */
  readonly faded: ReadonlyMap<BodyView, number>;
  /** Drawn as edges alone, whatever the picture's style. */
  readonly wire?: ReadonlySet<BodyView>;
  readonly style?: PictureStyle;
  /** The sketches it draws in place of those the view shows, by step id. */
  readonly sketches?: ReadonlySet<string>;
  /** Lines and points drawn through the model. */
  readonly marks?: readonly { readonly color: string; readonly lines: readonly (readonly Vec3[])[]; readonly points: readonly Vec3[] }[];
}

export interface Bounds {
  readonly min: Vec3;
  readonly max: Vec3;
}

/** A scene of a snapshot that carries every mesh (a runtime's `snapshot` answer), nothing hidden. */
export function sceneOfSnapshot(snapshot: Snapshot, hiddenBodies: ReadonlySet<string> = new Set()): ViewScene {
  return { snapshot, meshes: new Map(Object.entries(snapshot.meshes)), hiddenBodies };
}

/** The box of what is drawn: the shown bodies (or only those of `only`), and the points of every sketch
 *  unless `only` is given; null for an empty design. The viewport frames and clips with it. Construction geometry is not in
 *  it, as upstream's view_bounds: the camera sizes them. Pass the visible sketches for a full fit including
 *  curve extents. Per-frame clipping uses the cheaper point bounds. */
export function sceneBounds(s: ViewScene, only?: ReadonlySet<string>, visibleSketches?: readonly SketchView[]): Bounds | null {
  const snap = s.snapshot;
  if (!snap) return null;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const add = (p: readonly number[]) => {
    for (let i = 0; i < 3; i++) (min[i] = Math.min(min[i]!, p[i]!)), (max[i] = Math.max(max[i]!, p[i]!));
  };
  for (const b of snap.state.bodies) {
    if (s.hiddenBodies.has(b.name) || (only && !only.has(b.name))) continue;
    add(b.measures.bbox.min);
    add(b.measures.bbox.max);
  }
  for (const k of only ? [] : visibleSketches ?? snap.sketches) {
    for (const w of k.wires ?? []) for (const p of w.pts) add(p);
    for (const p of k.points) add(toWorld(k.frame, p.pos));
    if (visibleSketches) for (const cv of k.curves) for (const p of curvePolyline(k, cv)) add(toWorld(k.frame, p));
  }
  return min[0]! <= max[0]! ? { min: min as unknown as Vec3, max: max as unknown as Vec3 } : null;
}

/** Half the diagonal of `b`, at least 10 (50 for an empty design): the model's size alone, for picking's depth slack. */
export function boundsRadius(b: Bounds | null): number {
  return b ? Math.max(Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) / 2, 10) : 50;
}
