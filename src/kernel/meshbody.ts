// A mesh body as the kernel holds it (step M2 of docs/plans/2026-11-18-extensions-mesh-assemblies.md): a `Body` whose
// geometry is a triangle mesh (src/mesh/trimesh.ts), not an OCCT shape. The kernel measures, tessellates and counts the
// open edges of one from its triangles; every operation on exact geometry (fillet, booleans, faces and edges, distances,
// sections) refuses it with upstream's words (crates/kernel-solidcore/src/body.rs require_brep, at b01cd9515700, MIT OR
// Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md). Its kind, `MeshBody` (closed) or `MeshSurface`, is
// computed once when the body is made, since a body never changes.

import { KernelFailure, type Body, type Tessellation, type TessellationFor, type TessellationPurpose, type Vec3 } from "./types.js";
import { displayMesh } from "../mesh/display.js";
import { measureMesh, meshDefects, meshKind, triangleCount, type MeshDefects, type MeshKind, type TriMesh } from "../mesh/trimesh.js";

export interface MeshBody extends Body {
  readonly mesh: TriMesh;
  readonly kind: MeshKind;
  readonly defects: MeshDefects;
}

export function meshBody(mesh: TriMesh): MeshBody {
  const defects = meshDefects(mesh);
  return { __brand: "Body", mesh, kind: meshKind(mesh, defects), defects } as MeshBody;
}

export function isMeshBody(body: Body | null | undefined): body is MeshBody {
  return !!body && (body as Partial<MeshBody>).mesh !== undefined;
}

/** Why `what` cannot take a mesh body (upstream's require_brep wording). */
export function meshRefusal(what: string): string {
  return `${what} needs a solid body; mesh bodies can only be moved, measured and exported`;
}

/** Throws the kernel's refusal of a mesh body for operation `op`. */
export function refuseMesh(op: string, body: MeshBody): never {
  throw new KernelFailure(op, meshRefusal(op), `a mesh ${body.kind === "body" ? "body" : "surface"} of ${triangleCount(body.mesh)} triangles`);
}

/** A mesh body's display tessellation is its own triangles split at the creases; its print mesh is its triangles, which
 *  must be closed. */
export function tessellateMesh<P extends TessellationPurpose>(body: MeshBody, purpose: P, tolerance: number): TessellationFor<P> {
  if (purpose === "display") return displayMesh(body.mesh) as TessellationFor<P>;
  if (body.kind !== "body") {
    throw new KernelFailure("tessellate", `the body is a mesh surface (${body.defects.open} open edges, ${body.defects.overShared} edges run twice the same way): it encloses no volume, so it has no closed print mesh`, `print, tolerance ${tolerance}`);
  }
  const { positions, indices } = body.mesh;
  const { min, max } = measureMesh(body.mesh).bbox;
  const center: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const print: Tessellation = { purpose: "print", positions: Float32Array.from(positions), indices: Uint32Array.from(indices), faces: [{ start: 0, count: indices.length, center }] };
  return print as TessellationFor<P>;
}
