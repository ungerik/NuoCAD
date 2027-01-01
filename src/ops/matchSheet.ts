// A face that surface.match rebuilt, put back among the other faces of its sheet (upstream #36298): each other face stays
// the face it was, and every edge the rebuilt face shared with one of them is shared again wherever the rebuilt face's
// boundary still runs along it. Where it does not (the matched edge itself was shared, or a side the match rebuilds has left
// the edge or got shorter than it), the other face stays where it is with a free edge there, and a note says so. Nothing is
// refused for it.
//
// Ported from solidcraft at ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT; see NOTICE and ATTRIBUTION.md):
// crates/kernel-solidcore/src/match_sheet.rs, and what surrounds it in matchsurf.rs. It is built from requests the kernel has (unstitch, match, stitch, split and reads of faces and edges).

import { bezierPoint } from "../geom/bezier.js";
import { add, dist3, dot, sub } from "../geom/vec3.js";
import type { Kernel } from "../kernel/kernel.js";
import { KernelFailure, type Body, type EdgeTopology, type NamedBody, type PatchContinuity, type SpacePiece, type Topology, type Vec3 } from "../kernel/types.js";

/** Where the faces joined to the rebuilt one no longer face as they did (upstream TURNED). */
export const TURNED = "the faces joined to the rebuilt one were turned over with it, so that the sheet faces one way: an Offset or a Thicken made on one of them goes to its other side";

/** Where the rebuilt face does not face as the target does (upstream AGAINST, without the matches it names that were saved
 *  before a match followed a reversed target: NuoCAD has none). */
export const AGAINST = "the rebuilt face faces the other way than the target (as it does where the match closes the sheet, whose faces then all face outwards): an Offset or a Thicken made on it goes to its other side";

export const CROSSES = "the rebuilt face crosses or ends on another face of the body";

/** `n` faces next to the rebuilt one that are no longer joined to it all along the edges they shared. */
export function cameApart(n: number): string {
  return n === 1
    ? "the rebuilt face is no longer joined to a face next to it all along the edge they shared: that face stays in the body, open there"
    : `the rebuilt face is no longer joined to ${n} faces next to it all along the edges they shared: those faces stay in the body, open there`;
}

/** Points read along an edge. */
const STATIONS = 32;
/** How near the rebuilt face an edge it keeps runs (mm): as near as the kernel takes one for the edge it was. */
const KEPT_MM = 1e-3;


export interface Matched {
  readonly body: Body;
  readonly topology: Topology;
  /** What the user should know of the faces beside the rebuilt one. */
  readonly notes: readonly string[];
}

/** An edge of a body: its middle and its curve, exact, and the faces that use it, one twice where both sides of the edge
 *  are its own. */
interface Edge {
  readonly mid: Vec3;
  readonly faces: readonly number[];
  readonly open: boolean;
  readonly pieces: () => readonly SpacePiece[];
}

function edgesOf(kernel: Kernel, body: Body, topology: EdgeTopology = kernel.take({ op: "edgeTopology", body })): Edge[] {
  const uses = new Array<number>(topology.edges.length).fill(0);
  for (const f of topology.faces) for (const loop of f.loops) for (const e of loop) uses[e]!++;
  return kernel.take({ op: "topology", body }).edges.map((e, k) => {
    let pieces: readonly SpacePiece[] | undefined;
    return { mid: e.midpoint, faces: topology.edges[k]!.faces, open: uses[k] === 1, pieces: () => (pieces ??= kernel.take({ op: "edgePieces", body, at: e.midpoint }) ?? []) };
  });
}

/** The faces of a body reached from `from` over the edges they share, itself among them. */
function connected(edges: readonly Edge[], from: number): Set<number> {
  const out = new Set([from]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const e of edges)
      if (e.faces.some((f) => out.has(f)))
        for (const f of e.faces) if (!out.has(f)) (out.add(f), (grew = true));
  }
  return out;
}

function pointAt(piece: SpacePiece, t: number): Vec3 {
  if (piece.kind === "line") return add(piece.from, sub(piece.to, piece.from), t);
  if (piece.kind === "bezier") return bezierPoint(piece.points, piece.weights, t);
  const angle = ((piece.start + (piece.end - piece.start) * t) * Math.PI) / 180;
  return add(add(piece.center, piece.x, piece.radius * Math.cos(angle)), piece.y, piece.radius * Math.sin(angle));
}

/** Points along an edge, its ends left out: a face that only touches the edge at a corner holds none of them. */
const stations = (edge: Edge): Vec3[] => {
  const pieces = edge.pieces(), each = Math.max(2, Math.ceil(STATIONS / Math.max(1, pieces.length)));
  return pieces.flatMap((p) => Array.from({ length: each }, (_, k) => pointAt(p, (k + 0.5) / each)));
};

/** How far `p` lies from an edge: the nearest of the points read along it, then by halving between its neighbours. */
function offEdge(edge: Edge, p: Vec3): number {
  let best = Infinity;
  for (const piece of edge.pieces()) {
    const far = (t: number) => dist3(pointAt(piece, t), p);
    let at = 0;
    for (let k = 0; k <= STATIONS; k++) if (far(k / STATIONS) < far(at)) at = k / STATIONS;
    let lo = Math.max(0, at - 1 / STATIONS), hi = Math.min(1, at + 1 / STATIONS);
    for (let k = 0; k < 60; k++) {
      const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3;
      if (far(a) <= far(b)) hi = b;
      else lo = a;
    }
    best = Math.min(best, far((lo + hi) / 2), far(at));
  }
  return best;
}

const runsAlong = (edges: readonly Edge[], p: Vec3, tol: number) => edges.some((e) => offEdge(e, p) <= tol);

/** Whether two faces face opposite ways at the point of each nearest `p`; false where one has no way there. */
function oppose(kernel: Kernel, a: readonly [Body, number], b: readonly [Body, number], p: Vec3): boolean {
  const n = kernel.take({ op: "faceNearest", body: a[0], face: a[1], at: p })?.normal, m = kernel.take({ op: "faceNearest", body: b[0], face: b[1], at: p })?.normal;
  return n !== undefined && m !== undefined && dot(n, m) < 0;
}

/** Upstream's `ends`: whether a failure ends the match (the work was stopped, or nothing more can be built). Any other only
 *  costs the sheet what it was for, which a note says: the rebuilt face and the faces beside it are made by then. */
function ends(e: unknown): boolean {
  const kind = e instanceof KernelFailure ? e.failure?.kind.type : "crashed";
  return kind === "crashed" || kind === "stopped" || kind === "outOfMemory";
}
const reason = (e: unknown) => (e as KernelFailure).detail;

/** Face `face` of the surface body `sheet` rebuilt to meet `target`'s edges (the kernel's matchSurface), and with
 *  `keepOthers` the body's other faces beside it, each with its name. The face is matched taken out of the sheet: the side it
 *  keeps goes on as the face itself did, not as another face that shares the edge does. */
export function matchInSheet(kernel: Kernel, sheet: NamedBody, face: number, target: NamedBody, edges: readonly Vec3[], order: PatchContinuity, keepOthers: boolean): Matched {
  if (sheet.topology.faces.length < 2) return { ...kernel.take({ op: "matchSurface", source: sheet, face, target, edges, order }), notes: [] };
  const { taken } = kernel.take({ op: "unstitch", source: sheet, faces: [face] });
  if (!keepOthers) return { ...kernel.take({ op: "matchSurface", source: { body: taken.body, topology: { ...taken.topology, edges: sheet.topology.edges } }, face: 0, target, edges, order }), notes: [] };
  return putBack(kernel, sheet, face, kernel.take({ op: "matchSurface", source: taken, face: 0, target, edges, order }));
}

/** `made`, face `face` of `sheet` rebuilt, in its place among the sheet's other faces (upstream put_back). Those its shared
 *  edges connected to it are sewn to it; the others shared no edge with it and are put beside it unsewn, as they were. */
function putBack(kernel: Kernel, sheet: NamedBody, face: number, made: NamedBody): Matched {
  const was = edgesOf(kernel, sheet.body), count = sheet.topology.faces.length;
  const all = Array.from({ length: count }, (_, k) => k);
  const group = connected(was, face);
  const beside = group.size < count ? [kernel.take({ op: "unstitch", source: sheet, faces: [...group] }).rest!] : [];
  const near = [...new Set(was.filter((e) => e.faces.includes(face)).flatMap((e) => e.faces))].filter((f) => f !== face);
  const shared = (g: number) => was.filter((e) => e.faces.includes(face) && e.faces.includes(g));
  const notes: string[] = [];
  let out: NamedBody, joined = false, reach = 0;
  if (group.size === 1) out = sideBySide(kernel, [made, ...beside]);
  else {
    const own = kernel.take({ op: "unstitch", source: sheet, faces: all.filter((f) => f === face || !group.has(f)) }).rest!;
    reach = reachOf(kernel, sheet.body, face, made.body, near.map((g) => [g, shared(g)] as const));
    try {
      const sewn = kernel.take({ op: "stitch", parts: [made, own], tolerance: reach, countSeams: false, staysSurface: true });
      if (!holdsOnce(sewn.topology, [made, own])) throw new KernelFailure("match", "the sewn sheet does not hold every face once", "stitch");
      out = turned(kernel, sheet, made, sewn);
      if (beside.length) out = sideBySide(kernel, [out, ...beside]);
      joined = true;
    } catch (e) {
      if (ends(e)) throw e;
      notes.push(`the rebuilt face could not be joined to the faces next to it (${reason(e)}): they stay in the body, apart from it`);
      out = sideBySide(kernel, [made, own, ...beside]);
    }
  }
  const is = edgesOf(kernel, out.body);
  const roleOf = new Map(sheet.topology.faces.map((f) => [f.index, f.role]));
  const place = new Map(out.topology.faces.map((f) => [f.role, f.index]));
  const nowOf = (f: number) => place.get(roleOf.get(f)!)!;
  const now = nowOf(face);
  // Upstream parted: an edge of a face next to the rebuilt one that lies on an edge the two shared, and that the rebuilt
  // face does not use.
  const left = new Map<number, Edge[]>();
  if (joined) {
    for (const g of near) {
      const old = shared(g), at = nowOf(g);
      const open = is.filter((e) => e.faces.includes(at) && !e.faces.includes(now) && e.pieces().length > 0 && stations(e).every((p) => runsAlong(old, p, reach)));
      if (open.length) left.set(at, open);
    }
    if (left.size) notes.push(cameApart(left.size));
  }
  try {
    if (crosses(kernel, out, now, is, left, Math.max(reach, defaultReach(kernel, out.body)))) notes.push(CROSSES);
  } catch (e) {
    if (ends(e)) throw e;
    notes.push(`whether the rebuilt face crosses the body's other faces could not be checked (${reason(e)})`);
  }
  const against = (f: number, from: readonly [Body, number]) => oppose(kernel, [out.body, nowOf(f)], from, kernel.take({ op: "faceInside", body: from[0], face: from[1] })!);
  const joinedTo = near.filter((g) => is.some((e) => e.faces.includes(now) && e.faces.includes(nowOf(g))));
  if (joinedTo.some((g) => against(g, [sheet.body, g]))) notes.push(TURNED);
  if (against(face, [made.body, 0])) notes.push(AGAINST);
  return { body: out.body, topology: namedAsBefore(sheet.topology, was, out, is, Math.max(reach, 1e-6)), notes };
}

/** The distance a stitch sews at when it is told none (the kernel's own rule). */
function defaultReach(kernel: Kernel, body: Body): number {
  const { min, max } = kernel.take({ op: "measure", body }).bbox;
  return dist3(min, max) * 1e-6 + 1e-6;
}

/** How far apart edges are sewn: twice the most a face lies off an edge it shares, in the sheet as it was, or the rebuilt
 *  face off an edge it still runs along; at least twice what a cut face is cut again at. */
function reachOf(kernel: Kernel, sheet: Body, face: number, made: Body, near: readonly (readonly [number, readonly Edge[]])[]): number {
  let most = defaultReach(kernel, sheet);
  const off = (body: Body, f: number, p: Vec3) => dist3(kernel.take({ op: "faceNearest", body, face: f, at: p })!.at, p);
  for (const [g, edges] of near)
    for (const e of edges) {
      const at = stations(e), kept = Math.max(...at.map((p) => off(made, 0, p)));
      most = Math.max(most, ...at.map((p) => Math.max(off(sheet, face, p), off(sheet, g, p))), kept <= KEPT_MM ? kept : 0);
    }
  return 2 * most;
}

const holdsOnce = (t: Topology, pieces: readonly NamedBody[]): boolean => {
  const want = pieces.flatMap((p) => p.topology.faces.map((f) => f.role)).sort();
  return t.faces.length === want.length && t.faces.map((f) => f.role).sort().every((r, k) => r === want[k]);
};

/** Pieces of a body as they are, none sewn to another. */
function sideBySide(kernel: Kernel, pieces: readonly NamedBody[]): NamedBody {
  if (pieces.length === 1) return pieces[0]!;
  const named = pieces.flatMap((p) => p.topology.edges.map((e) => ({ at: e.midpoint, role: e.role })));
  return kernel.take({ op: "joinLumps", lumps: pieces.map((p) => ({ body: p.body, faceRoles: [...p.topology.faces].sort((a, b) => a.index - b.index).map((f) => f.role) })), edges: { named, within: 1e-6 } });
}

/** The sewn faces turned so that the rebuilt one faces as the match made it, those joined to it with it, and a sheet that
 *  came apart from it as it did before. One that closed faces outwards. */
function turned(kernel: Kernel, sheet: NamedBody, made: NamedBody, sewn: NamedBody): NamedBody {
  const edges = edgesOf(kernel, sewn.body), rebuilt = made.topology.faces[0]!.role;
  const before = new Map(sheet.topology.faces.map((f) => [f.role, f.index]));
  const over: number[] = [], seen = new Set<number>();
  // The rebuilt face's own sheet first: which of its faces tells the sheet's side matters only there.
  for (const f of [...sewn.topology.faces].sort((a, b) => Number(b.role === rebuilt) - Number(a.role === rebuilt))) {
    if (seen.has(f.index)) continue;
    const group = connected(edges, f.index);
    for (const g of group) seen.add(g);
    if (!edges.some((e) => e.open && group.has(e.faces[0]!))) continue;
    const from = f.role === rebuilt ? ([made.body, 0] as const) : ([sheet.body, before.get(f.role)!] as const);
    if (oppose(kernel, [sewn.body, f.index], from, kernel.take({ op: "faceInside", body: from[0], face: from[1] })!)) over.push(...group);
  }
  return over.length ? kernel.take({ op: "reverseFaces", source: sewn, faces: over }) : sewn;
}

/** Whether the rebuilt face `now` of `out` crosses another face of the body or ends on one, but along the edges it shares
 *  with it and those it left (`left`): upstream's imprint of each on the other, here a split of each by the other. */
function crosses(kernel: Kernel, out: NamedBody, now: number, edges: readonly Edge[], left: ReadonlyMap<number, readonly Edge[]>, tol: number): boolean {
  const others = out.topology.faces.map((f) => f.index).filter((f) => f !== now);
  const near = new Set(edges.filter((e) => e.faces.includes(now)).flatMap((e) => e.faces));
  const far = others.filter((f) => !near.has(f));
  const met = far.length && kernel.take({ op: "distance", a: out.body, b: out.body, aFaces: [now], bFaces: far }).distance <= tol ? far.filter((f) => kernel.take({ op: "distance", a: out.body, b: out.body, aFaces: [now], bFaces: [f] }).distance <= tol) : [];
  const alone = (f: number): NamedBody => (out.topology.faces.length === 1 ? out : kernel.take({ op: "unstitch", source: out, faces: [f] }).taken);
  let rebuilt: NamedBody | undefined;
  for (const g of [...others.filter((f) => near.has(f)), ...met]) {
    if (kernel.take({ op: "facesShare", a: out.body, face: now, b: out.body, other: g }) !== null) return true;
    const along = [...edges.filter((e) => e.faces.includes(now) && e.faces.includes(g)), ...(left.get(g) ?? [])];
    const clear = (p: Vec3) => !runsAlong(along, p, tol);
    // The boundary of each where it lies on the other.
    for (const [a, b] of [[now, g], [g, now]] as const)
      for (const e of edges) {
        if (!e.faces.includes(a) || along.includes(e)) continue;
        if (stations(e).some((p) => clear(p) && dist3(kernel.take({ op: "faceNearest", body: out.body, face: b, at: p })!.at, p) <= tol)) return true;
      }
    const cuts = [cutBy(kernel, (rebuilt ??= alone(now)), out.body, g), cutBy(kernel, alone(g), out.body, now)];
    if (cuts.some((c) => c !== "ends" && c.some(clear))) return true;
    // A curve inside both that ends inside both: one that ends inside only one of them is the other's own boundary, read above.
    if (cuts.every((c) => c === "ends")) return true;
  }
  return false;
}

/** Points on the curves face `g` of `tool` cuts the one face of `piece` along, or `ends` where such a curve ends inside it. */
function cutBy(kernel: Kernel, piece: NamedBody, tool: Body, g: number): Vec3[] | "ends" {
  const own = new Set(piece.topology.edges.map((e) => e.midpoint.join()));
  try {
    const { edges } = kernel.take({ op: "split", source: piece, cuts: [{ tool: { kind: "faces", body: tool, faces: [g] }, role: "cut", refusal: null }] });
    return edges.named.filter((e) => e.role.startsWith("cut:") && !own.has(e.at.join())).map((e) => e.at);
  } catch (e) {
    if (e instanceof KernelFailure && e.detail === "the cut ends inside the body") return "ends";
    throw e;
  }
}

/** The names of the matched sheet's edges and corners kept where they still are: the kernel numbers names that repeat by
 *  where they lie, new ones among them, so an edge no step touched could take another's name. An edge is the one it was
 *  where it lies along it between the same faces, a corner where it is in place between the same faces. */
function namedAsBefore(sheet: Topology, was: readonly Edge[], out: NamedBody, is: readonly Edge[], tol: number): Topology {
  const roles = (t: Topology) => new Map(t.faces.map((f) => [f.index, f.role]));
  const between = (e: Edge, of: ReadonlyMap<number, string>) => e.faces.map((f) => of.get(f)!).sort().join("|");
  const old = roles(sheet), now = roles(out.topology);
  const at = (edges: readonly Edge[], mid: Vec3) => edges.find((e) => dist3(e.mid, mid) <= 1e-6);
  const before = sheet.edges.flatMap((e) => {
    const edge = at(was, e.midpoint);
    return edge ? [{ role: e.role, edge, faces: between(edge, old) }] : [];
  });
  const edges = renamed(out.topology.edges, (e) => {
    const edge = at(is, e.midpoint);
    if (!edge) return [];
    const same = before.filter((b) => b.faces === between(edge, now) && b.edge.open === edge.open);
    return [same.find((b) => dist3(b.edge.mid, edge.mid) <= tol), same.find((b) => offEdge(b.edge, edge.mid) <= tol)];
  });
  const corners = out.topology.vertices && renamed(out.topology.vertices, (v) => [sheet.vertices?.find((b) => unnumbered(b.role) === unnumbered(v.role) && dist3(b.point, v.point) <= tol)]);
  return { faces: out.topology.faces, edges, ...(corners ? { vertices: corners } : {}) };
}

const unnumbered = (role: string) => role.replace(/#\d+$/, "");

/** `items` with the role of what each was before (`had`, the likeliest first), and a name of their own for the others. */
function renamed<T extends { readonly index: number; readonly role: string }>(items: readonly T[], had: (item: T) => readonly ({ readonly role: string } | undefined)[]): T[] {
  const found = items.map(had), role = new Map<T, string>(), used = new Set<string>();
  for (let k = 0; k < Math.max(0, ...found.map((f) => f.length)); k++)
    items.forEach((x, i) => {
      const r = found[i]![k]?.role;
      if (r !== undefined && !role.has(x) && !used.has(r)) (role.set(x, r), used.add(r));
    });
  const kept = items.filter((x) => !role.has(x));
  for (const x of kept) {
    const base = unnumbered(x.role);
    let r = used.has(x.role) ? base : x.role;
    for (let n = 2; used.has(r) || (r !== x.role && kept.some((y) => y.role === r)); n++) r = `${base}#${n}`;
    role.set(x, r), used.add(r);
  }
  const byRole = items.map((x) => ({ ...x, role: role.get(x)! })).sort((a, b) => (a.role < b.role ? -1 : a.role > b.role ? 1 : 0));
  return byRole.map((x, index) => ({ ...x, index }));
}
