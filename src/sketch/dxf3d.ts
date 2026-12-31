// Adapted from solidcraft crates/io/src/dxf3d.rs (read_dxf_3d, spans_z) and solidcore/crates/cad-geom/src/placement3.rs
// (ocs_to_world, dxf_arc_pieces, bulge_midpoint, arc_extremes) at b01cd9515700fedc2f2bc2051b472dc93859d65e
// (crates/: MIT OR Apache-2.0, taken under MIT; solidcore/: Apache-2.0 only, rewritten here in TypeScript; see NOTICE and
// ATTRIBUTION.md).
//
// Whether a DXF drawing leaves one plane (upstream 4bcd94bf28 and its follow-ups). Upstream reads such a drawing into a 3D sketch with `three_d: true`; NuoCAD refuses
// that key, so only the question is ported: a flat insert of a drawing whose Z spreads says it was flattened.
//
// Read as upstream reads it: the ENTITIES section only (block contents are not expanded), LINE, POINT, LWPOLYLINE (at its
// elevation) and wire POLYLINEs, ARC and CIRCLE as their arcs; each in world coordinates through its extrusion direction,
// in millimetres by `$INSUNITS`. A drawing past upstream's entity cap is not judged (upstream's read fails, and the
// insert says nothing).

import { dxfPairs, dxfUnitsScale, type DxfPair } from "./dxfRead.js";

type V3 = readonly [number, number, number];

/** Upstream MAX_ENTITIES (crates/io/src/sketch2d.rs), the 3D reader's cap. */
const MAX_ENTITIES_3D = 1_000_000;

/** How far the Z of a drawing may spread, in millimetres, and still be on one plane (upstream spans_z's 1e-6). */
const FLAT_MM = 1e-6;

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const finite = (p: V3) => p.every(Number.isFinite);
const within = (a: V3, b: V3, tol: number) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= tol;

/** A number as Rust's f64 parser reads one (infinity and NaN included, which `finite` then drops); null otherwise. */
function f64(v: string): number | null {
  const t = v.trim();
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(t)) return Number(t);
  const m = /^([+-]?)(inf|infinity|nan)$/i.exec(t);
  if (!m) return null;
  return m[2]!.toLowerCase() === "nan" ? NaN : m[1] === "-" ? -Infinity : Infinity;
}

/** The first number in `code` of an entity's groups, 0 when it has none or it does not read (upstream num). */
function num(body: readonly DxfPair[], code: number): number {
  const g = body.find((q) => q.code === code);
  return (g && f64(g.value)) ?? 0;
}

/** Whether `flags` (a number cast to i64, as upstream's `as i64`) has any of `bits`. */
function has(flags: number, bits: number): boolean {
  const i = Number.isNaN(flags) ? 0n : BigInt.asIntN(64, BigInt(Math.trunc(Math.max(-(2 ** 63), Math.min(2 ** 63 - 1, flags)))));
  return (i & BigInt(bits)) !== 0n;
}

/** An entity's extrusion direction (groups 210, 220, 230), (0, 0, 1) when it has none. */
function extrusionOf(body: readonly DxfPair[]): V3 {
  return [210, 220, 230].some((c) => body.some((g) => g.code === c)) ? [num(body, 210), num(body, 220), num(body, 230)] : [0, 0, 1];
}

/** A point of an entity's object coordinate system in world coordinates (the DXF arbitrary axis algorithm). */
function ocsToWorld(p: V3, extrusion: V3): V3 {
  const len = Math.hypot(...extrusion);
  if (!(Number.isFinite(len) && len > 1e-12)) return p;
  const az = mul(extrusion, 1 / len);
  if (az[0] === 0 && az[1] === 0 && az[2] > 0) return p;
  // X axis: world Y crossed with the normal when it points mostly along Z, else world Z.
  const up: V3 = Math.abs(az[0]) < 1 / 64 && Math.abs(az[1]) < 1 / 64 ? [0, 1, 0] : [0, 0, 1];
  const x0 = cross(up, az);
  const ax = mul(x0, 1 / Math.hypot(...x0));
  const ay = cross(az, ax);
  return add(add(mul(ax, p[0]), mul(ay, p[1])), mul(az, p[2]));
}

/** A DXF arc's start, middle and end in world coordinates; an end at or below the start sweeps through 360. */
function arcThreePoints(center: V3, r: number, startDeg: number, endDeg: number, extrusion: V3): [V3, V3, V3] {
  const sweep = endDeg > startDeg ? endDeg - startDeg : endDeg - startDeg + 360;
  const at = (deg: number): V3 => {
    const t = (deg * Math.PI) / 180;
    return ocsToWorld([center[0] + r * Math.cos(t), center[1] + r * Math.sin(t), center[2]], extrusion);
  };
  return [at(startDeg), at(startDeg + sweep * 0.5), at(startDeg + sweep)];
}

/** An ARC or CIRCLE as three-point arcs: one, or two half arcs for a full turn. */
function dxfArcPieces(center: V3, r: number, startDeg: number, endDeg: number, extrusion: V3): [V3, V3, V3][] {
  const sweep = endDeg > startDeg ? endDeg - startDeg : endDeg - startDeg + 360;
  if (sweep >= 360 - 1e-9) return [arcThreePoints(center, r, startDeg, startDeg + 180, extrusion), arcThreePoints(center, r, startDeg + 180, startDeg + 360, extrusion)];
  return [arcThreePoints(center, r, startDeg, endDeg, extrusion)];
}

/** The middle of a bulged polyline segment from `from` to `to` (object coordinates, same z), in world coordinates. */
function bulgeMidpoint(from: V3, to: V3, bulge: number, extrusion: V3): V3 | null {
  const dx = to[0] - from[0], dy = to[1] - from[1];
  const chord = Math.hypot(dx, dy);
  if (Number.isNaN(chord) || chord <= 1e-12) return null;
  const sagitta = bulge * chord * 0.5;
  return ocsToWorld([(from[0] + to[0]) * 0.5 + (sagitta * dy) / chord, (from[1] + to[1]) * 0.5 - (sagitta * dx) / chord, from[2]], extrusion);
}

/** The circle through three points: centre, unit normal (the arc runs counter-clockwise about it) and radius; null when
 *  they coincide, are collinear, or give a radius a 3D sketch does not take. */
function circleOf(start: V3, through: V3, end: V3): { c: V3; n: V3 } | null {
  const b = sub(through, start), c = sub(end, start);
  const bb = dot(b, b), cc = dot(c, c);
  if (bb < 1e-18 || cc < 1e-18) return null;
  const n = cross(b, c);
  const nn = dot(n, n);
  if (nn < 1e-18 * bb * cc || !Number.isFinite(nn)) return null;
  const nb = cross(n, b), cn = cross(c, n);
  const k = 0.5 / nn;
  const center = add(start, mul(add(mul(nb, cc), mul(cn, bb)), k));
  const r = Math.hypot(...sub(start, center));
  return finite(center) && r > 1e-9 && r < 1e9 ? { c: center, n: mul(n, 1 / Math.sqrt(nn)) } : null;
}

/** An arc through three points as the reader keeps it: the arc's points that bound it (its ends and where X, Y or Z
 *  turns on it, upstream arc_extremes); its chord when the points make no arc; nothing when its ends meet. */
function arcBounds(arc: readonly [V3, V3, V3]): V3[] {
  const [start, through, end] = arc;
  const circle = circleOf(start, through, end);
  if (!circle) return within(start, end, 1e-12) ? [] : [start, end];
  const out: V3[] = [start, end];
  const u = sub(start, circle.c), v = cross(circle.n, u), w = sub(end, circle.c);
  const TAU = 2 * Math.PI;
  let sweep = Math.atan2(dot(cross(u, w), circle.n), dot(u, w));
  if (sweep <= 0) sweep += TAU;
  for (let axis = 0; axis < 3; axis++) {
    const t0 = Math.atan2(v[axis]!, u[axis]!);
    for (const half of [0, Math.PI]) {
      let t = t0 + half;
      while (t < 0) t += TAU;
      while (t >= TAU) t -= TAU;
      if (t < sweep) out.push(add(circle.c, add(mul(u, Math.cos(t)), mul(v, Math.sin(t)))));
    }
  }
  return out;
}

class TooMany extends Error {}

/** Whether the drawing leaves one plane: the Z of what upstream's 3D reader reads spreads over FLAT_MM (upstream
 *  read_dxf_3d(text).is_ok_and(spans_z(.., 1e-6))). `text` is ASCII DXF (a binary one already turned into its groups). */
export function dxfLeavesPlane(text: string): boolean {
  const groups = dxfPairs(text);
  let at = groups.findIndex((g, i) => g.code === 2 && g.value === "ENTITIES" && i > 0 && groups[i - 1]!.code === 0 && groups[i - 1]!.value === "SECTION");
  if (at < 0) return false;
  at++;
  let lo = Infinity, hi = -Infinity, entities = 0;
  const take = (pts: readonly V3[]) => {
    if (++entities > MAX_ENTITIES_3D) throw new TooMany();
    // NaN is passed over, as Rust's f64 min and max pass it over.
    for (const p of pts) if (!Number.isNaN(p[2])) (lo = Math.min(lo, p[2])), (hi = Math.max(hi, p[2]));
  };
  const nextEntity = (from: number) => {
    let i = from;
    while (i < groups.length && groups[i]!.code !== 0) i++;
    return i;
  };
  // A polyline's vertices (object coordinates, with the bulge of the segment that starts at each), as upstream's
  // polyline_pieces keeps them: one polyline without bulges, else its arcs and the straight runs between them.
  const polyline = (verts: readonly [V3, number][], closed: boolean, extrusion: V3) => {
    const world = (p: V3) => ocsToWorld(p, extrusion);
    const run = (pts: V3[]) => {
      const kept = pts.filter((p, i) => i === 0 || !within(pts[i - 1]!, p, 1e-12));
      if (kept.length >= 2) take(kept);
    };
    if (verts.every(([, b]) => b === 0 || !Number.isFinite(b))) {
      const pts = verts.map(([p]) => world(p));
      // A closed loop ends on its first point (which adds no Z).
      return run(closed && pts.length ? [...pts, pts[0]!] : pts);
    }
    let straight: V3[] = [];
    const segments = closed ? verts.length : Math.max(0, verts.length - 1);
    for (let i = 0; i < segments; i++) {
      const [from, bulge] = verts[i]!, to = verts[(i + 1) % verts.length]![0];
      const a = world(from), b = world(to);
      if (bulge !== 0 && Number.isFinite(bulge)) {
        run(straight), (straight = []);
        const m = bulgeMidpoint(from, to, bulge, extrusion);
        if (m && !within(a, b, 1e-12)) {
          const pts = arcBounds([a, m, b]);
          if (pts.length) take(pts);
        }
      } else {
        if (!straight.length || !within(straight[straight.length - 1]!, a, 1e-12)) straight.push(a);
        straight.push(b);
      }
    }
    run(straight);
  };
  try {
    while (at < groups.length) {
      const { code, value: name } = groups[at]!;
      if (code !== 0) {
        at++;
        continue;
      }
      if (name === "ENDSEC") break;
      const end = nextEntity(at + 1);
      const body = groups.slice(at + 1, end);
      at = end;
      // A hidden entity (group 60 of 1, upstream #37690); a hidden polyline's vertices are records of their own, which no
      // branch below reads.
      if (num(body, 60) === 1) continue;
      if (name === "LINE") {
        const a: V3 = [num(body, 10), num(body, 20), num(body, 30)], b: V3 = [num(body, 11), num(body, 21), num(body, 31)];
        if (finite(a) && finite(b) && !within(a, b, 1e-12)) take([a, b]);
      } else if (name === "POINT") {
        const p: V3 = [num(body, 10), num(body, 20), num(body, 30)];
        if (finite(p)) take([p]);
      } else if (name === "ARC" || name === "CIRCLE") {
        const c: V3 = [num(body, 10), num(body, 20), num(body, 30)], r = num(body, 40);
        if (finite(c) && Number.isFinite(r) && r > 1e-12) {
          const [from, to] = name === "ARC" ? [num(body, 50), num(body, 51)] : [0, 0];
          for (const arc of dxfArcPieces(c, r, from, to, extrusionOf(body))) {
            const pts = arcBounds(arc);
            if (pts.length) take(pts);
          }
        }
      } else if (name === "LWPOLYLINE") {
        const z = num(body, 38);
        const verts: [V3, number][] = [];
        let x: number | null = null;
        for (const { code: c, value: v } of body) {
          if (c === 10) x = f64(v);
          else if (c === 20) {
            const y = f64(v);
            if (x !== null && y !== null) verts.push([[x, y, z], 0]);
            x = null;
          } else if (c === 42) {
            const b = f64(v);
            if (verts.length && b !== null) verts[verts.length - 1]![1] = b;
          }
        }
        polyline(verts, has(num(body, 70), 1), extrusionOf(body));
      } else if (name === "POLYLINE") {
        const flags = num(body, 70);
        const three = has(flags, 8);
        // A 2D polyline's vertices are in its object coordinate system; a 3D one's are world points.
        const extrusion: V3 = three ? [0, 0, 1] : extrusionOf(body);
        const verts: [V3, number][] = [];
        while (at < groups.length && groups[at]!.value !== "SEQEND") {
          const vEnd = nextEntity(at + 1);
          if (groups[at]!.value === "VERTEX") {
            const v = groups.slice(at + 1, vEnd);
            // 16 is a spline frame control point, 128 a polyface face record.
            if (!has(num(v, 70), 16 | 128)) {
              const p: V3 = [num(v, 10), num(v, 20), num(v, 30)];
              // A 3D polyline has no bulge.
              if (finite(p)) verts.push([p, three ? 0 : num(v, 42)]);
            }
          }
          at = vEnd;
        }
        // Polygon and polyface meshes (16, 64) are surfaces, not wires.
        if (!has(flags, 16 | 64)) polyline(verts, has(flags, 1), extrusion);
      }
    }
  } catch (e) {
    if (e instanceof TooMany) return false;
    throw e;
  }
  return (hi - lo) * dxfUnitsScale(groups) > FLAT_MM;
}
