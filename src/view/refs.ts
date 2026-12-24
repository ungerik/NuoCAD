// The entities an agent names, found in the design (docs/plans/2026-12-18-agent-views.md, step V3): view.fit
// frames them and view.highlight lights them. An agent names an entity as the commands and the label tables do: a body
// by its name, a face, edge or corner by its stable reference ({step, role}, or {step, index}), alone or under the key
// of its kind ({face: {step, role}}), a sketch by {sketch: step id}.

import type { Vec3 } from "../kernel/types.js";
import type { BodyView, PickRef } from "../runtime/protocol.js";
import { PLANE_ROLE } from "../ops/constructplane.js";
import { POSITIONAL_ROLE } from "../ops/roles.js";
import { followRef, fullRef, makersAt, refStands, roleGiven, type Built, type EntityKind } from "./names.js";
import { originSize, type OrbitCamera } from "./orbit.js";
import { planeQuad, planesInScene } from "./planes.js";
import type { ViewScene } from "./scene.js";

// A construction plane by its step id, its name, or {plane: step id or name}.

/** An entity found: as the viewport selects it (the store's `Sel` of these kinds). */
export type Found =
  | { readonly kind: "body"; readonly body: string }
  | { readonly kind: "face" | "edge" | "vertex"; readonly body: string; readonly index: number }
  | { readonly kind: "sketch"; readonly step: string }
  | { readonly kind: "cplane"; readonly step: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Whether `p` is the reference `r` names: the same step, and the same role (or, without one, the same index). */
function names(p: PickRef | undefined, r: Record<string, unknown>): boolean {
  if (!p?.ref || p.ref.step !== r["step"]) return false;
  return r["role"] !== undefined ? p.ref.role === r["role"] : r["index"] !== undefined && p.ref.index === r["index"];
}

/** The construction planes `name` is the step id of, else those called it (each component names its own). */
function planesNamed(name: string, s: ViewScene): Found[] {
  const planes = s.snapshot?.planes ?? [];
  const own = planes.filter((p) => p.id === name);
  return (own.length ? own : planes.filter((p) => p.name === name)).map((p) => ({ kind: "cplane", step: p.id }));
}

/** What `ref` names in the design now: none, one, or more (a role two bodies share). A reference of an earlier step finds
 *  the same face, edge or corner as the last step left it (names.ts), so what is lit stays lit while its body changes; one
 *  a later step cut away, or that no name tells apart for sure, finds nothing rather than a neighbour. `before`: what the
 *  steps had built (Snapshot.built) when the reference was given, for one that is kept: it stays on what it meant when an
 *  earlier step is edited and the pieces of a cut face are numbered anew. `only`: the kind meant, as an edge and a corner
 *  may have one role. */
export function resolveRef(ref: unknown, s: ViewScene, before?: Built, only?: EntityKind): Found[] {
  const snap = s.snapshot;
  if (!snap) return [];
  if (typeof ref === "string") {
    if (snap.bodies.some((b) => b.name === ref)) return [{ kind: "body", body: ref }];
    return snap.sketches.some((k) => k.stepId === ref) ? [{ kind: "sketch", step: ref }] : planesNamed(ref, s);
  }
  if (!isObj(ref)) return [];
  if (typeof ref["body"] === "string" && typeof ref["maker"] === "string") return snap.bodies.filter((b) => b.maker === ref["maker"] && b.placement === undefined).map((b) => ({ kind: "body", body: b.name }));
  if (typeof ref["body"] === "string" && Object.keys(ref).length === 1) return resolveRef(ref["body"], s).filter((f) => f.kind === "body");
  if (typeof ref["sketch"] === "string") return snap.sketches.some((k) => k.stepId === ref["sketch"]) ? [{ kind: "sketch", step: ref["sketch"] }] : [];
  if (typeof ref["plane"] === "string" && Object.keys(ref).length === 1) return planesNamed(ref["plane"], s);
  for (const kind of ["face", "edge", "vertex"] as const) if (isObj(ref[kind])) return resolveRef(ref[kind], s, before, kind).filter((f) => f.kind === kind);
  if (typeof ref["step"] !== "string") return [];
  if (ref["role"] === PLANE_ROLE) return planesNamed(ref["step"], s).filter((f) => f.kind === "cplane" && f.step === ref["step"]);
  // A component placed more than once lists its bodies once per place (step A1), each copy naming the same faces and
  // edges: a reference names them once, from the first place.
  const scan = (bodies: readonly BodyView[], is: (p: PickRef, b: BodyView, kind: EntityKind) => boolean): Found[] =>
    bodies.filter((b) => b.placement === undefined).flatMap((b) => ([["face", b.faces], ["edge", b.edges], ["vertex", b.vertices ?? []]] as const).flatMap(([kind, list]) => list.flatMap((p, index) => ((only === undefined || kind === only) && is(p, b, kind) ? [{ kind, body: b.name, index }] : []))));
  const { step, role } = ref as { readonly step: string; readonly role?: unknown };
  // Of a step that changed several bodies, the one meant (heldRefs), by the step that made it.
  const maker = typeof ref["maker"] === "string" ? ref["maker"] : undefined;
  const then = before ?? snap.built;
  const makers = (then ? makersAt(step, then) : []).filter((m) => maker === undefined || m === maker);
  // Named by the last step of its body, or by the first that made it so: found as it is. Not where the names of that step
  // have come to mean something else, nor on a body it did not change then.
  const same = !before || !snap.built || refStands(step, before, snap.built);
  const as = (p: PickRef | undefined, b: BodyView) => names(p, ref) && (maker === undefined || b.maker === maker) && (!before || !makers.length || makers.includes(b.maker));
  const exact = same ? scan(snap.bodies, as) : [];
  // Of a step that changed several bodies, the reference may be of any: each is looked for.
  if ((exact.length && makers.length <= 1) || !snap.built || typeof role !== "string") return exact;
  // A role its step never gave names nothing. (What an undone step gave is not known any more.)
  if (same && maker === undefined && !roleGiven(step, role, snap.state.steps)) return [];
  const is = followRef({ step, role, maker }, snap.bodies, snap.built, then);
  return is ? scan(snap.bodies, (p, b, kind) => (same && as(p, b)) || (p.ref !== null && is(b, p.ref, kind))) : exact;
}

/** Whether what was lit in `design` (Snapshot.design; absent: in any) is for the design `s` shows. In another one its step
 *  ids may name something else. */
export const litHere = (m: { readonly design?: string }, s: ViewScene): boolean => m.design === undefined || m.design === s.snapshot?.design;

/** `ref`, which names `found` now, as a highlight holds it: a body by the step that made it, and a sketch and a construction
 *  plane by theirs, so it stays on them when they are renamed, and never moves to another that takes the name or is called
 *  as the step was. A face, edge or corner by its role there and the body of the step that has it (heldRole): all of what an
 *  older reference names, however later steps divide it. By its full name on the body it is on now where `ref` has no role:
 *  its number there may come to be another's when a step is edited. */
export function heldRefs(ref: unknown, found: readonly Found[], s: ViewScene): unknown[] {
  const byRole = heldRole(ref, found, s);
  if (byRole) return byRole;
  const snap = s.snapshot!;
  const held = found.flatMap((f): unknown[] => {
    if (f.kind === "cplane") return [{ step: f.step, role: PLANE_ROLE }];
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
  if (!built || typeof step !== "string" || typeof role !== "string" || role === PLANE_ROLE || POSITIONAL_ROLE.test(role)) return null;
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
