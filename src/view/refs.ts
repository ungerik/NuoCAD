// The entities an agent names, found in the design (docs/plans/2026-12-18-agent-views.md, step V3): view.fit
// frames them and view.highlight lights them. An agent names an entity as the commands and the label tables do: a body
// by its name, a face, edge or corner by its stable reference ({step, role}, or {step, index}), alone or under the key
// of its kind ({face: {step, role}}), a sketch by {sketch: step id}, construction geometry by its step id, its name, or
// {plane}, {axis} or {construct_point} with either.

import type { Vec3 } from "../kernel/types.js";
import { DATUM_ROLE, datumOfRole, type DatumKind } from "../ops/construct.js";
import { POSITIONAL_ROLE } from "../ops/roles.js";
import { fullRef, isObj, makersAt, resolveIn, type Built, type EntityKind, type Found } from "./names.js";
export type { Found } from "./names.js";
import { originSize, type OrbitCamera } from "./orbit.js";
import { planeQuad, planesInScene } from "./planes.js";
import { axisSpan } from "./datums.js";
import { sceneBounds, type ViewScene } from "./scene.js";

/** The kind of construction geometry a selection of that kind holds. */
export const datumOfSel = (kind: "cplane" | "caxis" | "cpoint"): DatumKind => (kind === "cplane" ? "plane" : kind === "caxis" ? "axis" : "point");

/** What `ref` names in the design now: none, one, or more (a role two bodies share). A reference of an earlier step finds
 *  the same face, edge or corner as the last step left it (names.ts), so what is lit stays lit while its body changes; one
 *  a later step cut away, or that no name tells apart for sure, finds nothing rather than a neighbour. `before`: what the
 *  steps had built (Snapshot.built) when the reference was given, for one that is kept: it stays on what it meant when an
 *  earlier step is edited and the pieces of a cut face are numbered anew. `only`: the kind meant, as an edge and a corner
 *  may have one role. */
export function resolveRef(ref: unknown, s: ViewScene, before?: Built, only?: EntityKind): Found[] {
  const snap = s.snapshot;
  return snap ? resolveIn(ref, { bodies: snap.bodies, sketches: snap.sketches.map((k) => k.stepId), planes: snap.planes ?? [], axes: snap.axes, points: snap.points, built: snap.built, steps: snap.state.steps }, before, only) : [];
}

/** What an agent lit (view.highlight): the refs as heldRefs holds them, and its note. */
export interface Marks {
  readonly refs: readonly unknown[];
  readonly note: string | null;
  /** The design they were lit in (Snapshot.design), where alone they show; absent: in any. */
  readonly design?: string;
  /** What the steps had built then (Snapshot.built), so the refs keep their meaning when an earlier step is edited
   *  (resolveRef). */
  readonly built?: Built;
}

/** `refs`, held (heldRefs), lit in the design `s` shows. */
export function marksIn(s: ViewScene, refs: readonly unknown[], note: string | null): Marks {
  const { design, built } = s.snapshot ?? {};
  return { refs, note, ...(design !== undefined ? { design } : {}), ...(built ? { built } : {}) };
}

/** What `m` names in the design `s` shows now (a ref that names nothing now is left out). Null when nothing is lit, or it
 *  was lit in another design, whose step ids may name something else here. */
export const litNow = (m: Marks | null, s: ViewScene): Found[] | null =>
  m && (m.design === undefined || m.design === s.snapshot?.design) ? m.refs.flatMap((r) => resolveRef(r, s, m.built)) : null;

/** `ref`, which names `found` now, as a highlight holds it: a body by the step that made it, and a sketch and construction
 *  geometry by theirs, so it stays on them when they are renamed, and never moves to another that takes the name or is called
 *  as the step was. A face, edge or corner by its role there and the body of the step that has it (heldRole): all of what an
 *  older reference names, however later steps divide it. By its full name on the body it is on now where `ref` has no role:
 *  its number there may come to be another's when a step is edited. */
export function heldRefs(ref: unknown, found: readonly Found[], s: ViewScene): unknown[] {
  const byRole = heldRole(ref, found, s);
  if (byRole) return byRole;
  const snap = s.snapshot!;
  const held = found.flatMap((f): unknown[] => {
    if (f.kind === "cplane" || f.kind === "caxis" || f.kind === "cpoint") return [{ step: f.step, role: DATUM_ROLE[datumOfSel(f.kind)] }];
    if (f.kind === "sketch") return [{ sketch: f.step }];
    const b = snap.bodies.find((x) => x.name === f.body)!;
    if (f.kind === "body") return [{ body: f.body, maker: b.maker }];
    const at = (f.kind === "face" ? b.faces : f.kind === "edge" ? b.edges : (b.vertices ?? []))[f.index]?.ref;
    const full = at && snap.built ? fullRef(at, f.kind, b, snap.built) : null;
    return full ? [{ [f.kind]: full }] : [];
  });
  return held.length < found.length ? [ref] : held;
}

/** `ref`, a face, edge or corner by its role at a step, with its kind and, as the step may have changed several bodies, the
 *  maker of each on which it names some of `found`. Null for any other reference, for a role by a place in a list, and where
 *  these do not find what `ref` did. */
function heldRole(ref: unknown, found: readonly Found[], s: ViewScene): unknown[] | null {
  const built = s.snapshot!.built, given = isObj(ref) ? (["face", "edge", "vertex"].map((kind) => ref[kind]).find(isObj) ?? ref) : {};
  const { step, role, maker } = given;
  if (!built || typeof step !== "string" || typeof role !== "string" || datumOfRole(role) || POSITIONAL_ROLE.test(role)) return null;
  const kinds = [...new Set(found.map((f) => f.kind))];
  const held = makersAt(step, built).filter((m) => maker === undefined || m === maker).flatMap((m) => kinds.map((kind) => {
    const by = { [kind]: { step, maker: m, role } };
    return { by, finds: resolveRef(by, s, built).map((f) => JSON.stringify(f)) };
  })).filter((h) => h.finds.length);
  const all = new Set(held.flatMap((h) => h.finds));
  return found.length === all.size && found.every((f) => all.has(JSON.stringify(f))) ? held.map((h) => h.by) : null;
}

/** Points that bound `f` in world space (mm). */
export function pointsOf(f: Found, s: ViewScene, c: OrbitCamera): Vec3[] {
  const snap = s.snapshot;
  if (!snap) return [];
  if (f.kind === "cplane") {
    const p = snap.planes?.find((x) => x.id === f.step);
    return p ? [...planeQuad(planesInScene([p], originSize(c), s)[0]!)] : [];
  }
  if (f.kind === "caxis") {
    const a = snap.axes?.find((x) => x.id === f.step);
    return a ? [...axisSpan(a, originSize(c), sceneBounds(s))] : [];
  }
  if (f.kind === "cpoint") {
    const p = snap.points?.find((x) => x.id === f.step);
    return p ? [p.at] : [];
  }
  if (f.kind === "sketch") {
    const k = snap.sketches.find((x) => x.stepId === f.step);
    if (!k) return [];
    const { origin: o, xDir: x, yDir: y } = k.frame;
    return k.points.map((p) => [o[0] + p.pos[0] * x[0] + p.pos[1] * y[0], o[1] + p.pos[0] * x[1] + p.pos[1] * y[1], o[2] + p.pos[0] * x[2] + p.pos[1] * y[2]] as Vec3);
  }
  if (f.kind === "body") {
    const m = snap.state.bodies.find((b) => b.name === f.body)?.measures;
    if (!m) return [];
    return [m.bbox.min, m.bbox.max];
  }
  const b = snap.bodies.find((x) => x.name === f.body);
  if (!b) return [];
  if (f.kind === "vertex") {
    const v = b.vertices?.[f.index];
    return v ? [v.point] : [];
  }
  const mesh = s.meshes.get(b.meshId);
  if (!mesh) return [];
  const at = (i: number): Vec3 => [mesh.positions[3 * i]!, mesh.positions[3 * i + 1]!, mesh.positions[3 * i + 2]!];
  if (f.kind === "face") {
    const r = mesh.faces[f.index];
    return r ? Array.from(mesh.indices.subarray(r.start, r.start + r.count), at) : [];
  }
  const e = mesh.edges[f.index];
  if (!e) return [];
  const out: Vec3[] = [];
  for (let i = e.start; i < e.start + e.count; i++) out.push([mesh.lines[3 * i]!, mesh.lines[3 * i + 1]!, mesh.lines[3 * i + 2]!]);
  return out;
}

/** The box around what `refs` names, seen from `c`, with how many it found and the refs it found nothing for. */
export function refsBounds(refs: readonly unknown[], s: ViewScene, c: OrbitCamera): { box: { min: Vec3; max: Vec3 } | null; found: number; missing: unknown[] } {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  let found = 0;
  const missing: unknown[] = [];
  for (const r of refs) {
    const fs = resolveRef(r, s);
    const pts = fs.flatMap((f) => pointsOf(f, s, c));
    if (!pts.length) {
      missing.push(r);
      continue;
    }
    found++;
    for (const p of pts) for (let i = 0; i < 3; i++) (min[i] = Math.min(min[i]!, p[i]!)), (max[i] = Math.max(max[i]!, p[i]!));
  }
  return { box: found ? { min: min as unknown as Vec3, max: max as unknown as Vec3 } : null, found, missing };
}
