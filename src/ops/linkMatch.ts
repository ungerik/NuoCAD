// Matching one read of a STEP file to another (step A3a of docs/plans/2026-11-18-extensions-mesh-assemblies.md, decision
// 55, "Matching bodies and faces when the file changes"): when an import's file changes (Update Links, Relink, an amend
// of its `path`), its parts, placements, bodies and faces are matched old to new by what they are, not numbered again in
// the new file's order, so a reference to a face found again is rebound to it and a sketch, fillet or hole on it stays
// there. Never silently the wrong entity (after brepjs's shapeRef, docs/cad-landscape.md "Topological naming: eleven
// answers"): every tier matches one to one, a best candidate must be clearly ahead of the second, and what is ambiguous
// or not found is left unmatched, so the reference stays a conflict the user answers by picking.
//
// Pure: the core (cadops.ts applyLinkUpdate) reads both files through the kernel and hands this module what it read
// (BodyDesc, FaceDesc); this module decides and the core writes the decisions as values.

import type { Vec3 } from "../kernel/types.js";

/** A face as the matching compares it: its role in its body (`f7`), its surface, area, centroid and normal (the
 *  topology's), the axis and radius of a surface of revolution, and the faces across its edges. */
export interface FaceDesc {
  readonly role: string;
  readonly type: string;
  readonly area: number;
  readonly center: Vec3;
  readonly normal: Vec3;
  readonly axis?: Vec3;
  readonly radius?: number;
  readonly neighbours: readonly string[];
}

/** A body of a read: its place in the file (1-based, the kernel's order), what it is, the name the file gives it, the
 *  part it belongs to (its product definition; null in a flat import), and its measures. */
export interface BodyDesc {
  readonly solid: number;
  readonly kind: "solid" | "surface" | "mesh";
  readonly name: string | null;
  readonly part: number | null;
  readonly volume: number | null;
  readonly area: number;
  readonly center: Vec3 | null;
  readonly bbox: { readonly min: Vec3; readonly max: Vec3 };
  readonly faces: number;
  readonly triangles: number | null;
}

/** A part of an assembly read: its product definition, name, part number and bodies (their `solid`s). */
export interface PartDesc {
  readonly product: number;
  readonly name: string;
  readonly number: string;
  readonly bodies: readonly number[];
}

/** A placement of a part: its usage (NEXT_ASSEMBLY_USAGE_OCCURRENCE), the part it places, its name in the file and where
 *  it stands in the file (the translation of its world placement, mm). */
export interface UseDesc {
  readonly usage: number;
  readonly child: number;
  readonly name: string;
  readonly at: Vec3;
}

/** The bands the matching works in, set by A3a's fixtures (the plan records them). */
export const MATCH = {
  /** Two bodies alike: each measure within this fraction (positions as a fraction of the old body's diagonal). */
  bodyBand: 0.25,
  /** "Clearly ahead": the second candidate's score at least this many times the best one's (plus `margin`). */
  clear: 1.5,
  margin: 0.05,
  /** The exact tier: positions within this fraction of the body's diagonal (at least `exactFloor` mm), areas and radii
   *  within this fraction, normals within `exactAngle` radians. */
  exact: 1e-6,
  exactFloor: 1e-7,
  exactAngle: 1e-6,
  /** The moved tier: a centroid within this fraction of the old body's diagonal, a normal or axis within `movedAngle`
   *  degrees, an area within `areaBand` and a radius within `radiusBand` (fractions of the old face's). */
  movedReach: 0.02,
  movedAngle: 10,
  areaBand: 0.5,
  radiusBand: 0.25,
  /** A placement found again: within this fraction of the whole file's diagonal of where it stood. */
  placementReach: 0.05,
} as const;

const dist = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const diagonal = (b: { readonly min: Vec3; readonly max: Vec3 }): number => Math.max(dist(b.min, b.max), 1e-9);
const rel = (a: number, b: number): number => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-12);
const angleDeg = (a: Vec3, b: Vec3, eitherSense: boolean): number => {
  const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const c = Math.min(1, Math.max(-1, eitherSense ? Math.abs(d) : d));
  return (Math.acos(c) * 180) / Math.PI;
};

/** Pairs keys of `a` with keys of `b` by score (lower is better, Infinity: no candidate), one to one: each taken pair is
 *  the mutual best and clearly ahead of the second on both sides. What has candidates but is not taken is ambiguous.
 *  `near` names the only `b`s worth scoring for an `a` (a spatial grid's), all of them by default. */
function pairUp<A, B>(as: readonly A[], bs: readonly B[], score: (a: A, b: B) => number, near?: (a: A) => Iterable<number>): { pairs: [A, B][]; ambiguous: Set<A> } {
  const pairs: [A, B][] = [];
  const ambiguous = new Set<A>();
  const all = bs.map((_, j) => j);
  // Each row's finite scores, and each column's, so a sparse candidate list costs what it holds.
  const rows = as.map((a) => {
    const row = new Map<number, number>();
    for (const j of near ? near(a) : all) {
      const v = score(a, bs[j]!);
      if (Number.isFinite(v)) row.set(j, v);
    }
    return row;
  });
  const columns = new Map<number, { i: number; v: number }[]>();
  rows.forEach((row, i) =>
    row.forEach((v, j) => {
      const column = columns.get(j);
      if (column) column.push({ i, v });
      else columns.set(j, [{ i, v }]);
    }),
  );
  const clearly = (best: number, second: number) => second >= best * MATCH.clear + MATCH.margin;
  for (let i = 0; i < as.length; i++) {
    let j = -1, best = Infinity, second = Infinity;
    for (const [k, v] of rows[i]!) {
      if (v < best) (second = best), (best = v), (j = k);
      else if (v < second) second = v;
    }
    if (j < 0) continue;
    let otherInColumn = Infinity;
    for (const c of columns.get(j)!) if (c.i !== i && c.v < otherInColumn) otherInColumn = c.v;
    if (otherInColumn < best || !clearly(best, second) || !clearly(best, otherInColumn)) {
      ambiguous.add(as[i]!);
      continue;
    }
    pairs.push([as[i]!, bs[j]!]);
  }
  return { pairs, ambiguous };
}

/** Faces by surface type and a cube of space `cell` mm wide: the faces of the same type within `cell` of a point are in
 *  its cube or the 26 around it. */
class FaceGrid {
  private readonly cells = new Map<string, number[]>();
  constructor(
    faces: readonly FaceDesc[],
    private readonly cell: number,
  ) {
    faces.forEach((f, i) => {
      const k = this.key(f.type, f.center, 0, 0, 0);
      const list = this.cells.get(k);
      if (list) list.push(i);
      else this.cells.set(k, [i]);
    });
  }
  private key(type: string, c: Vec3, dx: number, dy: number, dz: number): string {
    return `${type}\u0000${Math.floor(c[0] / this.cell) + dx},${Math.floor(c[1] / this.cell) + dy},${Math.floor(c[2] / this.cell) + dz}`;
  }
  *near(f: FaceDesc): Iterable<number> {
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) yield* this.cells.get(this.key(f.type, f.center, dx, dy, dz)) ?? [];
  }
}

/** How unlike two bodies are (0: alike), or Infinity when they are not of one kind or differ past the body band. */
export function bodyScore(o: BodyDesc, n: BodyDesc): number {
  if (o.kind !== n.kind) return Infinity;
  const d = diagonal(o.bbox);
  const box = Math.max(dist(o.bbox.min, n.bbox.min), dist(o.bbox.max, n.bbox.max)) / d;
  const parts = [rel(o.area, n.area), box];
  if (o.kind === "solid") parts.push(o.volume !== null && n.volume !== null ? rel(o.volume, n.volume) : 1, o.center && n.center ? dist(o.center, n.center) / d : 1);
  else if (o.kind === "surface") parts.push(rel(o.faces, n.faces));
  else parts.push(o.triangles !== null && n.triangles !== null ? rel(o.triangles, n.triangles) : 1);
  const s = Math.max(...parts);
  return s <= MATCH.bodyBand ? s : Infinity;
}

/** A name the matching may go by: one that is not empty and not a number alone. */
const meaningful = (name: string | null | undefined): name is string => !!name && name.trim() !== "" && !/^\s*\d+\s*$/u.test(name);

/** Pairs old and new things that carry a name exactly one of each carries. */
function byUniqueName<T>(old: readonly T[], neu: readonly T[], name: (x: T) => string | null | undefined, fits: (a: T, b: T) => boolean = () => true): [T, T][] {
  const count = (list: readonly T[]) => {
    const m = new Map<string, T[]>();
    for (const x of list) {
      const k = name(x);
      if (meaningful(k)) m.set(k, [...(m.get(k) ?? []), x]);
    }
    return m;
  };
  const a = count(old), b = count(neu);
  const out: [T, T][] = [];
  for (const [k, xs] of a) {
    const ys = b.get(k);
    if (xs.length === 1 && ys?.length === 1 && fits(xs[0]!, ys[0]!)) out.push([xs[0]!, ys[0]!]);
  }
  return out;
}

/** Old bodies to new by `solid`: by the file's solid name when exactly one old and one new body carry it, then by
 *  geometry (bodyScore), one to one and clearly ahead, then the one old body left with the one new body left of its kind. */
export function matchBodies(old: readonly BodyDesc[], neu: readonly BodyDesc[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const [o, n] of byUniqueName(old, neu, (b) => b.name, (a, b) => a.kind === b.kind)) out.set(o.solid, n.solid);
  const taken = () => new Set(out.values());
  let leftOld = old.filter((b) => !out.has(b.solid));
  let leftNew = neu.filter((b) => !taken().has(b.solid));
  for (const [o, n] of pairUp(leftOld, leftNew, bodyScore).pairs) out.set(o.solid, n.solid);
  leftOld = old.filter((b) => !out.has(b.solid));
  leftNew = neu.filter((b) => !taken().has(b.solid));
  // The only body of its kind left on both sides is the same body, changed: its faces are matched on their own tiers,
  // which never take a face that is not clearly the one.
  for (const kind of ["solid", "surface", "mesh"] as const) {
    const o = leftOld.filter((b) => b.kind === kind), n = leftNew.filter((b) => b.kind === kind);
    if (o.length === 1 && n.length === 1) out.set(o[0]!.solid, n[0]!.solid);
  }
  return out;
}

/** Old parts to new by product definition: by name, else by part number, when exactly one old and one new part carry it;
 *  then by the new part holding the matches of most of the old part's bodies, clearly ahead of the second. */
export function matchParts(old: readonly PartDesc[], neu: readonly PartDesc[], bodies: ReadonlyMap<number, number>): Map<number, number> {
  const out = new Map<number, number>();
  for (const [o, n] of byUniqueName(old, neu, (p) => p.name)) out.set(o.product, n.product);
  const left = () => [old.filter((p) => !out.has(p.product)), neu.filter((p) => ![...out.values()].includes(p.product))] as const;
  let [lo, ln] = left();
  for (const [o, n] of byUniqueName(lo, ln, (p) => p.number)) out.set(o.product, n.product);
  [lo, ln] = left();
  const votes = (o: PartDesc, n: PartDesc) => o.bodies.filter((b) => n.bodies.includes(bodies.get(b) ?? -1)).length;
  for (const [o, n] of pairUp(lo, ln, (o, n) => {
    const v = votes(o, n);
    // More votes is better: the score falls as the share of the old part's bodies found in the new part grows.
    return v === 0 || v * 2 < o.bodies.length ? Infinity : 1 - v / Math.max(o.bodies.length, 1);
  }).pairs) out.set(o.product, n.product);
  return out;
}

/** A matched part's placements, old usage to new: by the usage's name where it is unique among the part's placements,
 *  else each old placement takes the new one nearest to where it stood, within `reach` mm, one to one. */
export function matchUses(old: readonly UseDesc[], neu: readonly UseDesc[], reach: number): Map<number, number> {
  const out = new Map<number, number>();
  for (const [o, n] of byUniqueName(old, neu, (u) => u.name)) out.set(o.usage, n.usage);
  const lo = old.filter((u) => !out.has(u.usage));
  const ln = neu.filter((u) => ![...out.values()].includes(u.usage));
  const score = (o: UseDesc, n: UseDesc) => {
    const d = dist(o.at, n.at);
    return d <= reach ? d / Math.max(reach, 1e-9) : Infinity;
  };
  // Nearest first: each old placement takes the nearest new one left, so equally spaced copies match in place.
  const pairs = lo.flatMap((o) => ln.map((n) => ({ o, n, s: score(o, n) }))).filter((p) => Number.isFinite(p.s)).sort((a, b) => a.s - b.s);
  const used = new Set<number>();
  for (const { o, n } of pairs) {
    if (out.has(o.usage) || used.has(n.usage)) continue;
    out.set(o.usage, n.usage);
    used.add(n.usage);
  }
  return out;
}

/** How one body's faces matched: old role to new role, which of them moved (the moved tier), and what was not matched. */
export interface FaceMatch {
  readonly map: ReadonlyMap<string, string>;
  readonly moved: ReadonlySet<string>;
  readonly gone: readonly string[];
  readonly ambiguous: readonly string[];
  readonly added: readonly string[];
}

/** Whether two faces are the same within the kernel's tolerance (the exact tier). */
function sameFace(o: FaceDesc, n: FaceDesc, d: number): boolean {
  if (o.type !== n.type) return false;
  const reach = Math.max(d * MATCH.exact, MATCH.exactFloor);
  if (dist(o.center, n.center) > reach || rel(o.area, n.area) > MATCH.exact) return false;
  if ((o.radius === undefined) !== (n.radius === undefined) || (o.radius !== undefined && rel(o.radius, n.radius!) > MATCH.exact)) return false;
  if (o.axis && n.axis ? (angleDeg(o.axis, n.axis, true) * Math.PI) / 180 > MATCH.exactAngle : !!o.axis !== !!n.axis) return false;
  return (angleDeg(o.normal, n.normal, false) * Math.PI) / 180 <= MATCH.exactAngle || o.type !== "plane";
}

/** How unlike a moved face is (the moved tier's score), or Infinity past its bands. */
function movedScore(o: FaceDesc, n: FaceDesc, d: number, map: ReadonlyMap<string, string>): number {
  if (o.type !== n.type) return Infinity;
  const reach = d * MATCH.movedReach;
  const moved = dist(o.center, n.center);
  if (moved > reach) return Infinity;
  const area = rel(o.area, n.area);
  if (area > MATCH.areaBand) return Infinity;
  let turn = 0;
  if (o.axis && n.axis) turn = angleDeg(o.axis, n.axis, true);
  else if (o.type === "plane") turn = angleDeg(o.normal, n.normal, false);
  if (turn > MATCH.movedAngle) return Infinity;
  const radius = o.radius !== undefined && n.radius !== undefined ? rel(o.radius, n.radius) : 0;
  if (radius > MATCH.radiusBand) return Infinity;
  // The faces across its edges that matched already must lie across the new face's edges too.
  const known = o.neighbours.map((r) => map.get(r)).filter((r): r is string => r !== undefined);
  const agree = known.filter((r) => n.neighbours.includes(r)).length;
  if (known.length && agree < Math.max(1, Math.ceil(known.length / 2))) return Infinity;
  // A face none of whose neighbours matched yet (a body moved as a whole matches nothing exactly) is scored as one whose
  // neighbours all disagree: the clearly-ahead rule still holds it back between two faces alike.
  return moved / Math.max(reach, 1e-12) + turn / MATCH.movedAngle + area / MATCH.areaBand + radius / MATCH.radiusBand + (known.length ? (known.length - agree) / known.length : 1);
}

/** One body's faces, old to new, in the plan's tiers: exact (the same surface, area, centroid and normal, and no other
 *  face of either body alike), then moved (the same type, near, turned little, much the same area, its matched
 *  neighbours its neighbours; repeated while it finds more, as each match gives the next face neighbours), each one to
 *  one and clearly ahead. `diag` is the old body's bounding-box diagonal. */
export function matchFaces(old: readonly FaceDesc[], neu: readonly FaceDesc[], diag: number): FaceMatch {
  const map = new Map<string, string>();
  const moved = new Set<string>();
  const d = Math.max(diag, 1e-9);
  // Candidates come from a grid by type and place (the plan's "Cost"): the exact tier's reach is the kernel's tolerance,
  // the moved tier's a fiftieth of the body's diagonal.
  const exactCell = Math.max(d * MATCH.exact, MATCH.exactFloor);
  const newExact = new FaceGrid(neu, exactCell), oldExact = new FaceGrid(old, exactCell);
  for (const o of old) {
    const hits = [...newExact.near(o)].map((j) => neu[j]!).filter((n) => sameFace(o, n, d));
    if (hits.length !== 1) continue;
    const back = [...oldExact.near(hits[0]!)].map((j) => old[j]!).filter((x) => sameFace(x, hits[0]!, d));
    if (back.length === 1) map.set(o.role, hits[0]!.role);
  }
  let ambiguous = new Set<FaceDesc>();
  for (;;) {
    const taken = new Set(map.values());
    const lo = old.filter((o) => !map.has(o.role));
    const ln = neu.filter((n) => !taken.has(n.role));
    if (!lo.length || !ln.length) break;
    const grid = new FaceGrid(ln, d * MATCH.movedReach);
    const { pairs, ambiguous: a } = pairUp(lo, ln, (o, n) => movedScore(o, n, d, map), (o) => grid.near(o));
    ambiguous = a;
    if (!pairs.length) break;
    for (const [o, n] of pairs) map.set(o.role, n.role), moved.add(o.role);
  }
  const taken = new Set(map.values());
  return {
    map,
    moved,
    gone: old.filter((o) => !map.has(o.role) && !ambiguous.has(o)).map((o) => o.role),
    ambiguous: old.filter((o) => !map.has(o.role) && ambiguous.has(o)).map((o) => o.role),
    added: neu.filter((n) => !taken.has(n.role)).map((n) => n.role),
  };
}

/** A role of the import's body in the new file: a face's match, an edge's or a corner's when every face that names it
 *  matched and the old body had exactly one such edge (corner) and the new body has exactly one (no `#2` sibling); null
 *  when it does not follow. `moved`: one of its faces matched in the moved tier. */
export function mapImportRole(role: string, m: FaceMatch, oldRoles: ReadonlySet<string>, newRoles: ReadonlySet<string>): { role: string; moved: boolean } | null {
  if (role.includes("#") || role.startsWith("edge:")) return null;
  const parts = role.split("|");
  const mapped = parts.map((p) => m.map.get(p));
  if (mapped.some((p) => p === undefined)) return null;
  const moved = parts.some((p) => m.moved.has(p));
  if (parts.length === 1) return { role: mapped[0]!, moved };
  const next = (mapped as string[]).slice().sort().join("|");
  // Exactly one such edge (corner) on each side: a sibling `#2` names a second.
  if (!oldRoles.has(role) || oldRoles.has(`${role}#2`) || !newRoles.has(next) || newRoles.has(`${next}#2`)) return null;
  return { role: next, moved };
}
