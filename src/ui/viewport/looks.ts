// How a body's looks are drawn (extensions plan, "Appearances"; upstream crates/ui-egui/src/viewport.rs:4443-4500 and
// crates/viewport/src/scene.rs:83-101 at b01cd951): each face in its own look, else the body's (its own or its
// component's), else the theme's body colour. A face whose opacity is under 0.999 is see-through: upstream's Glass class,
// drawn after the opaque faces, its far side first, without writing depth, at an alpha of at least 0.05. Pure: the
// viewport turns the groups into meshes.

import type { BodyLookView } from "../../ops/cadops";
import type { DisplayTessellation } from "../../kernel/types";

/** Faces of one colour and opacity, as triangle indices into the body's mesh. */
export interface LookGroup {
  /** The CSS colour, `#rrggbb`. */
  readonly color: string;
  readonly opacity: number;
  readonly indices: Uint32Array;
}

/** Upstream's threshold for the Glass class and its least alpha. */
export const SEE_THROUGH = 0.999;
export const MIN_ALPHA = 0.05;

/** A look's opacity as drawn: 1 when opaque enough, else at least MIN_ALPHA. */
export function drawnOpacity(opacity: number): number {
  return opacity >= SEE_THROUGH ? 1 : Math.max(opacity, MIN_ALPHA);
}

/**
 * The body's faces grouped by the colour and opacity each shows: `base` for a face with no look of its own when the body
 * has none (the theme's colour), in first-face order. Null when nothing of the design's looks is on the body: the caller
 * draws it whole, as before.
 */
export function lookGroups(mesh: DisplayTessellation, looks: BodyLookView | undefined, base: string): LookGroup[] | null {
  if (!looks || (!looks.body && !looks.faces.length)) return null;
  const own = new Map(looks.faces);
  const groups = new Map<string, { color: string; opacity: number; parts: Uint32Array[] }>();
  mesh.faces.forEach((f, k) => {
    const l = own.get(k) ?? looks.body;
    const color = l?.color ?? base, opacity = drawnOpacity(l?.opacity ?? 1);
    const key = `${color}|${opacity}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { color, opacity, parts: [] }));
    g.parts.push(mesh.indices.subarray(f.start, f.start + f.count));
  });
  return [...groups.values()].map((g) => {
    const idx = new Uint32Array(g.parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of g.parts) idx.set(p, at), (at += p.length);
    return { color: g.color, opacity: g.opacity, indices: idx };
  });
}
