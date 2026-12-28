// How a body's looks are drawn (extensions plan, "Appearances"; upstream crates/ui-egui/src/viewport.rs:4443-4500 and
// crates/viewport/src/scene.rs:83-101 at b01cd951): each face in its own look, else the body's (its own or its
// component's), else the theme's body colour. A face whose opacity is under 0.999 is see-through: upstream's Glass class,
// drawn after the opaque faces, its far side first, without writing depth, at an alpha of at least 0.05. Pure: the
// viewport turns the groups into meshes.

import type { BodyLookView } from "../../ops/cadops";
import type { DisplayTessellation } from "../../kernel/types";
import type { MeshMaterial, TessellationPaint } from "../../mesh/paint";
import { drawnOpacity, MIN_ALPHA, SEE_THROUGH, seeThrough } from "../../ops/appearance";

/** Faces of one colour and opacity, as triangle indices into the body's mesh. */
export interface LookGroup {
  /** The CSS colour, `#rrggbb`. */
  readonly color: string;
  readonly opacity: number;
  readonly indices: Uint32Array;
}

// The opacity rule lives with the looks, so the headless renderer (src/view/render.ts) draws as this does without
// loading the UI.
export { SEE_THROUGH, MIN_ALPHA, drawnOpacity };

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
    return { color: g.color, opacity: g.opacity, indices: joined(g.parts) };
  });
}

/** Faces of one material their file gave them (src/mesh/paint.ts), as triangle indices into the body's mesh. */
export interface PaintGroup {
  readonly material: MeshMaterial;
  /** See-through somewhere: drawn as a see-through look is. */
  readonly glass: boolean;
  readonly indices: Uint32Array;
}

/** `fade`: how much of its opacity a picture leaves the body. */
export function paintGroups(mesh: DisplayTessellation, paint: TessellationPaint, fade = 1): PaintGroup[] {
  const parts = new Map<number, Uint32Array[]>();
  mesh.faces.forEach((f, k) => {
    const m = paint.faceMaterial[k]!, own = parts.get(m);
    const idx = mesh.indices.subarray(f.start, f.start + f.count);
    if (own) own.push(idx);
    else parts.set(m, [idx]);
  });
  return [...parts].map(([k, list]) => {
    const material = paint.materials[k]!;
    return { material, glass: seeThrough(material, fade), indices: joined(list) };
  });
}

function joined(parts: readonly Uint32Array[]): Uint32Array {
  const idx = new Uint32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) idx.set(p, at), (at += p.length);
  return idx;
}
