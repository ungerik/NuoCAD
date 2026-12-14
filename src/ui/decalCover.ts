// The part of a body's face a picture on that face covers (ui-egui ref_images.rs `cover` and placed_canvases at
// 0d753a90, #25562): a picture lying on a face itself, upstream's decal (a canvas.decal, or a canvas.insert on a face
// with no offset), is part of the body's look, so the viewport draws only where the face is under it. A hole cut after
// it shows through, the part past the face's edge is not drawn, and it hides with its body and in Wireframe, which
// draws no faces. The one being edited, or whose points Calibrate or Straighten are picking, shows whole, so the edit
// stays in sight (#30270); so does one being edited that is moved off its face.
//
// The cover is the face's display triangles clipped to the picture's rectangle (Sutherland–Hodgman against the
// picture's own s, t square), each point with its place in the picture as its texture coordinate. The face is the one
// the canvas names when the body's faces still carry that name (BodyView.faces' refs); after a later step that renamed
// the body's faces, the flat faces lying in the picture's plane stand in for it. Pure; tests/ui-decal-cover.test.ts.

import type { DisplayTessellation, Frame, Vec3 } from "../kernel/types";
import type { EntityRef } from "../log/document";
import type { BodyView } from "../runtime/protocol";
import { flatFaceNormal } from "./viewport/pick";

/** Triangles on the face under a picture: xyz per point, and the point's place in the picture (s, t from 0 to 1 along
 *  its bottom and left edges), three points a triangle. */
export interface Cover {
  readonly positions: readonly number[];
  readonly uvs: readonly number[];
}

/** A face lies in the picture's plane when its normal is the plane's (float32 normals, as flatFaceNormal reads them)
 *  and its centre is this close to the plane, in mm (float32 positions of a model up to a few metres). */
const SAME_NORMAL = 1 - 1e-4;
const ON_PLANE_MM = 1e-3;

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The faces a picture on `face` (lying in `plane`) is drawn on: the body face that carries the name, else the flat faces
 *  of every body in the plane, facing its way. Hidden bodies give none. */
export function coverFaces(face: EntityRef, plane: Frame, bodies: readonly BodyView[], meshes: ReadonlyMap<string, DisplayTessellation>, hidden: ReadonlySet<string>): { mesh: DisplayTessellation; face: number }[] {
  const named = (r: unknown) => {
    const x = r as { step?: unknown; role?: unknown; index?: unknown } | null;
    return x?.step === face.step && (face.role !== undefined ? x.role === face.role : x.index === face.index);
  };
  for (const b of bodies) {
    const k = b.faces.findIndex((f) => named(f.ref));
    const mesh = meshes.get(b.meshId);
    if (k >= 0 && mesh) return hidden.has(b.name) ? [] : [{ mesh, face: k }];
  }
  const out: { mesh: DisplayTessellation; face: number }[] = [];
  for (const b of bodies) {
    const mesh = meshes.get(b.meshId);
    if (!mesh || hidden.has(b.name)) continue;
    mesh.faces.forEach((f, k) => {
      const n = flatFaceNormal(mesh, k);
      if (n && dot(n, plane.normal) > SAME_NORMAL && Math.abs(dot(sub(f.center, plane.origin), plane.normal)) < ON_PLANE_MM) out.push({ mesh, face: k });
    });
  }
  return out;
}

/** `polygon` (s, t points) clipped to 0 ≤ s ≤ 1, 0 ≤ t ≤ 1. */
function clipToSquare(polygon: [number, number][]): [number, number][] {
  let pts = polygon;
  const edges: [axis: 0 | 1, keep: (v: number) => boolean, at: number][] = [[0, (v) => v >= 0, 0], [0, (v) => v <= 1, 1], [1, (v) => v >= 0, 0], [1, (v) => v <= 1, 1]];
  for (const [axis, keep, at] of edges) {
    const out: [number, number][] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
      const ina = keep(a[axis]), inb = keep(b[axis]);
      if (ina) out.push(a);
      if (ina !== inb) {
        const k = (at - a[axis]) / (b[axis] - a[axis]);
        out.push([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]);
      }
    }
    pts = out;
    if (pts.length < 3) return [];
  }
  return pts;
}

/** The part of `faces` the picture with corners `corners` (bottom-left, bottom-right, top-right, top-left) covers. */
export function decalCover(corners: readonly [Vec3, Vec3, Vec3, Vec3], faces: readonly { mesh: DisplayTessellation; face: number }[]): Cover {
  const [bl, br, , tl] = corners;
  const u = sub(br, bl), v = sub(tl, bl);
  const uu = dot(u, u), vv = dot(v, v);
  const positions: number[] = [], uvs: number[] = [];
  if (uu <= 0 || vv <= 0) return { positions, uvs };
  for (const { mesh, face } of faces) {
    const f = mesh.faces[face];
    if (!f) continue;
    const at = (i: number): Vec3 => [mesh.positions[3 * i]!, mesh.positions[3 * i + 1]!, mesh.positions[3 * i + 2]!];
    for (let k = f.start; k + 2 < f.start + f.count; k += 3) {
      const tri: [number, number][] = [0, 1, 2].map((j) => {
        const d = sub(at(mesh.indices[k + j]!), bl);
        return [dot(d, u) / uu, dot(d, v) / vv];
      });
      const poly = clipToSquare(tri);
      // A fan from the first point: the clipped triangle is convex.
      for (let j = 1; j + 1 < poly.length; j++) {
        for (const [s, t] of [poly[0]!, poly[j]!, poly[j + 1]!]) {
          positions.push(bl[0] + u[0] * s + v[0] * t, bl[1] + u[1] * s + v[1] * t, bl[2] + u[2] * s + v[2] * t);
          uvs.push(s, t);
        }
      }
    }
  }
  return { positions, uvs };
}
