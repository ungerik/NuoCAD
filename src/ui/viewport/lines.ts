// Screen-width lines (WebGL draws 1 px lines only; solidcraft's edges are 1.3 px, highlights 2–6 px). Every line
// material registers here so a resize updates its resolution.

import * as THREE from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";

const materials = new Set<LineMaterial>();
const resolution = new THREE.Vector2(1, 1);

/** The resolution the line materials measure widths in now. */
export function lineResolution(): { readonly w: number; readonly h: number } {
  return { w: resolution.x, h: resolution.y };
}

/** Device pixels (CSS size × devicePixelRatio), as the line shader measures widths. */
export function setLineResolution(w: number, h: number): void {
  resolution.set(w, h);
  for (const m of materials) m.resolution.set(w, h);
}

export interface LineStyle {
  readonly color: string;
  /** CSS pixels. */
  readonly width: number;
  readonly opacity?: number;
  readonly depthTest?: boolean;
  readonly dashed?: { dash: number; gap: number };
}

/** A CSS colour as a three.js colour and its alpha (`rgba(…)` carries one). */
export function cssColor(css: string): { color: THREE.Color; alpha: number } {
  const m = /rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)/.exec(css);
  if (m) return { color: new THREE.Color(`rgb(${m[1]},${m[2]},${m[3]})`), alpha: Number(m[4]) };
  return { color: new THREE.Color(css), alpha: 1 };
}

export function lineMaterial(style: LineStyle): LineMaterial {
  const { color, alpha } = cssColor(style.color);
  const opacity = (style.opacity ?? 1) * alpha;
  const m = new LineMaterial({
    color: color.getHex(),
    linewidth: style.width * (globalThis.devicePixelRatio ?? 1),
    transparent: opacity < 1,
    opacity,
    depthTest: style.depthTest ?? true,
    dashed: Boolean(style.dashed),
    ...(style.dashed ? { dashSize: style.dashed.dash, gapSize: style.dashed.gap } : {}),
  });
  m.resolution.copy(resolution);
  materials.add(m);
  return m;
}

/** A material that lines share (one per style, kept for as long as they draw), unregistered and freed. */
export function disposeMaterial(m: LineMaterial): void {
  materials.delete(m);
  m.dispose();
}

/** `positions` as the geometry's buffer: a Float32Array is drawn from as it is, not copied. */
function floats(positions: ArrayLike<number>): Float32Array {
  return positions instanceof Float32Array ? positions : Float32Array.from(positions);
}

/** Segment pairs as one fat-line object drawn with a material the caller keeps (and frees with disposeMaterial); free the
 *  object's geometry alone with `l.geometry.dispose()`. */
export function segmentsWith(positions: ArrayLike<number>, material: LineMaterial): LineSegments2 {
  const g = new LineSegmentsGeometry();
  g.setPositions(floats(positions));
  const l = new LineSegments2(g, material);
  if (material.dashed) l.computeLineDistances();
  return l;
}

export function disposeLine(l: LineSegments2): void {
  l.geometry.dispose();
  materials.delete(l.material);
  l.material.dispose();
}

/** Segment pairs (x,y,z, x,y,z, …) as one fat-line object. */
export function lineSegments(positions: ArrayLike<number>, style: LineStyle): LineSegments2 {
  const g = new LineSegmentsGeometry();
  g.setPositions(floats(positions));
  const l = new LineSegments2(g, lineMaterial(style));
  if (style.dashed) l.computeLineDistances();
  return l;
}
