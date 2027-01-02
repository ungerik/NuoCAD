// The changes of a design's joints and poses: what joint.create, joint.rigid_group, joint.delete, joint.solve, occurrence.drag,
// component.capture_position, .apply_position, .delete_position and component.unlock do. Each works everything out first,
// then lands it as one change; what moves a part says which parts, and where to.

import { applyDir, applyPoint, axisAngleOf, IDENTITY_MAT, invertRigid, isPlacement, mulMat, tidyMat, translationMat, type Mat34 } from "../../geom/placement.js";
import { cross, dot, sub } from "../../geom/vec3.js";
import type { Vec3 } from "../../geom/types.js";
import { JOINT_CREATE_COMMAND, JOINT_DELETE_COMMAND, POSITION_CAPTURE_COMMAND, POSITION_DELETE_COMMAND, positionKey, ROOT_COMPONENT, type JointSide, type StoredJoint, type StoredPosition } from "../../log/document.js";
import { withContext, type AgentHost } from "../agent/host.js";
import { alignMotion, type AlignSide } from "../align.js";
import type { Meta, OpResult } from "../cadops.js";
import { worldOf } from "../entities.js";
import { badParams, disabled, fail, internal, ok, type ErrorBase, type Result } from "../errors.js";
import { componentNameOf, mirrorSpecOf, placementLabel, resolveOccurrence, samePath } from "../occurrences.js";
import { assemblyOf, atOf, DEG, floating, frameMat, heldWhy, jointScene, jointsNow, limitsOf, MAX_MOVING, movedBy, occurrenceLabel, opened, shown, statusOf, withMirrors, xOf, zOf, type Assembly, type JointNow, type JointScene } from "./model.js";
import { inWorld, placeOf, sideOf, turnedOver, type PlaceGiven, type SideFound, type SideGiven } from "./sides.js";
import { squared, turnBy, unitOf } from "./exact.js";
import { dragged, freedoms, gapOf, holds, HOLDS_MM, HOLDS_RAD, settled, VALUES, type Fixed, type Gap, type Goal, type JointKind, type ValueKind } from "./solve.js";

export const sceneNow = (h: AgentHost): JointScene => { const doc = { ...h.now(), replayer: h.replayer() }; return jointScene(doc, worldOf(doc)); };
const wrong = (id: string, pointer: string, expected: string, got: unknown, context: Record<string, unknown> = {}) => fail(withContext(badParams(id, pointer, expected, got), context));
const list = (words: readonly string[], most = 5): string => `${words.slice(0, most).join("; ")}${words.length > most ? ` and ${words.length - most} more` : ""}`;
const said = (g: Gap) => ({ mm: Math.round(g.mm * 1e9) / 1e9, deg: Math.round((g.rad / DEG) * 1e9) / 1e9 });
const pathLabel = (s: JointScene, path: readonly string[]): string => (path.length ? placementLabel(s.doc.state.occurrences, (c) => componentNameOf(s.doc.state, c), path) : "the design");

/** A joint by its id or its name. */
export function jointBy(h: AgentHost, id: string, given: string, pointer: string): { readonly joint: StoredJoint } | { readonly error: ErrorBase } {
  const all = h.now().folded.joints ?? new Map<string, StoredJoint>(), own = all.get(given), named = [...all.values()].filter((j) => j.name === given);
  if (own || named.length === 1) return { joint: own ?? named[0]! };
  return { error: withContext(badParams(id, pointer, all.size ? "a joint of the design, by its id or its name" : "a joint: the design has none", given), { candidates: [...all.values()].slice(0, 50).map((j) => ({ joint: j.id, name: j.name })) }) };
}

/** A component by its id or its name; "root" is the design. */
export function componentBy(h: AgentHost, id: string, given: string, pointer: string): { readonly component: string } | { readonly error: ErrorBase } {
  const { state } = h.now();
  if (given === ROOT_COMPONENT || state.components.has(given)) return { component: given };
  const named = [...state.components.values()].filter((c) => c.name === given);
  return named.length === 1 ? { component: named[0]!.id } : { error: withContext(badParams(id, pointer, named.length ? `one component: ${named.length} are called that, give the id` : "a component by id or name, or \"root\" for the design", given), { candidates: [ROOT_COMPONENT, ...[...state.components.values()].slice(0, 50).map((c) => c.name)] }) };
}

/* -------------------------------------------------------- what is free -------------------------------------------------------- */

/** How many ways each placement can still go, of a component's placements that `ids` lists: 6 for one nothing holds. */
export function freedomOf(s: JointScene, component: string, all: readonly JointNow[], ids: Iterable<string>): Map<string, number> {
  const a = assemblyOf(s, component, all), f = freedoms(a.m), out = new Map<string, number>();
  for (const id of ids) {
    const g = a.group.get(id);
    out.set(id, g ? (g.body < 0 ? 0 : f.each[g.body]!) : heldWhy(s.doc, id, new Set()) ? 0 : 6);
  }
  return out;
}
export const placedIn = (s: JointScene, component: string): string[] => [...s.doc.state.occurrences.values()].filter((o) => o.parent === component).map((o) => o.id);

/* ---------------------------------------------------------- what moves -------------------------------------------------------- */

const clean = (m: Mat34): Mat34 => tidyMat(squared(m));

/** The turn asked for, `t` of it. */
function turned(r: NonNullable<DragParams["rotate"]>, t: number): Mat34 {
  const m = turnBy(unitOf(r.axis), r.angle * DEG * t), o = r.origin;
  const at = [0, 1, 2].map((i) => o[i]! - (m[3 * i]! * o[0] + m[3 * i + 1]! * o[1] + m[3 * i + 2]! * o[2]));
  return [m[0]!, m[1]!, m[2]!, at[0]!, m[3]!, m[4]!, m[5]!, at[1]!, m[6]!, m[7]!, m[8]!, at[2]!];
}
/** A move as it is read: how far the origin went, and the turn about which line. */
function motionOf(from: Mat34, to: Mat34) {
  const turn = axisAngleOf(mulMat(to, invertRigid(from))), deg = turn.angleRad / DEG;
  return { moved_mm: Math.hypot(...sub(atOf(to), atOf(from))), turned_deg: Math.abs(deg) < 1e-9 ? 0 : deg, ...(Math.abs(deg) < 1e-9 ? {} : { axis: [...turn.axis] as [number, number, number] }) };
}
export const movedRows = (s: JointScene, moved: ReadonlyMap<string, Mat34>) =>
  [...withMirrors(s, moved)].map(([id, m]) => ({ occurrence: id, name: occurrenceLabel(s.doc, id), transform: [...clean(m)], ...motionOf(s.doc.state.occurrences.get(id)!.transform, m) }));

/** Why placements can't go where a command found they would: a joint that holds would open, as of a part that a mirror of one
 *  of them is joined to. */
function keepsJoints(s: JointScene, id: string, all: readonly JointNow[], moved: ReadonlyMap<string, Mat34>, what: string, recovery: string): ErrorBase | null {
  const lost = opened(s, all, moved);
  if (!lost.length) return null;
  const along = [...withMirrors(s, moved).keys()].filter((o) => !moved.has(o)).map((o) => occurrenceLabel(s.doc, o));
  return withContext(disabled(id, `${what} would open ${list(lost.map((l) => `${l.joint.name} (${l.why})`))}${along.length ? `: ${list(along)} ${along.length === 1 ? "is a mirror and goes" : "are mirrors and go"} along` : ""}`, recovery), { joints: lost.map((l) => l.joint.id) });
}

/** Why placements can't go where a command found they would: a mirror that the call says stays, by `hold` or by its placement,
 *  would go along. */
function keepsHeld(s: JointScene, id: string, hold: ReadonlySet<string>, moved: ReadonlyMap<string, Mat34>): ErrorBase | null {
  // One that `withMirrors` gives a place of its own goes there, whatever the call said of it.
  const along = hold.size ? [...withMirrors(s, moved, [1e-9, 1e-12])].filter(([o, m]) => hold.has(o) && m !== moved.get(o)).map(([o]) => o) : [];
  return along.length ? withContext(disabled(id, `${list(along.map((o) => occurrenceLabel(s.doc, o)))}, which the call says stays, would go along as a mirror of what moves`, "the call without it, or with what it mirrors held too"), { held: along }) : null;
}

/** Lands the placements, and then `more`, as one change. */
function land(h: AgentHost, id: string, meta: Meta, moved: ReadonlyMap<string, Mat34>, more?: (meta: Meta) => Result<OpResult>): Result<OpResult> {
  if (!moved.size) return more ? more(meta) : h.unchanged(meta);
  for (const [, m] of moved) if (!isPlacement(clean(m))) return fail(disabled(id, "a part would be placed out of range (within 1e9 mm)", "a smaller move"));
  const before = h.now().state;
  return h.unit(meta, (next) => {
    let last: Result<OpResult> = fail(internal("nothing moved"));
    for (const [occurrence, m] of moved) if (!(last = h.place(id, occurrence, clean(m), next())).ok) return last;
    if (more && !(last = more(next())).ok) return last;
    return last.ok ? ok(h.reply(meta, before, [...moved.keys()][0]!)) : last;
  });
}

/** Why placements can't go where a command would put them: a joint that holds would open. Null: none does. */
export function wouldOpen(h: AgentHost, id: string, moved: ReadonlyMap<string, Mat34>): ErrorBase | null {
  if (!h.now().folded.joints?.size) return null;
  const s = sceneNow(h), lost = opened(s, jointsNow(s), moved);
  return lost.length ? withContext(disabled(id, `it would open ${list(lost.map((l) => `${l.joint.name} (${l.why})`))}`, "occurrence.drag, which moves a part as its joints let it; joint.delete or component.unlock first; or keep_joints: false, which leaves the joints open for joint.solve to close"), { joints: lost.map((l) => ({ joint: l.joint.id, name: l.joint.name, why: l.why })) }) : null;
}
/** Why a placement can't go into another component: joints name it where it is. */
export function wouldLose(h: AgentHost, id: string, occurrence: string): ErrorBase | null {
  const on = [...(h.now().folded.joints?.values() ?? [])].filter((j) => j.a.path.includes(occurrence) || j.b.path.includes(occurrence));
  return on.length ? withContext(disabled(id, `it would break ${list(on.map((j) => j.name))}, which ${on.length === 1 ? "joins" : "join"} it where it is`, "joint.delete first; joint.create joins it anew where it goes"), { joints: on.map((j) => ({ joint: j.id, name: j.name })) }) : null;
}

const tooMany = (id: string, a: Assembly): ErrorBase | null => {
  const n = a.m.held.filter((x) => !x).length;
  return n > MAX_MOVING ? disabled(id, `${n} parts or rigid groups would move at once; at most ${MAX_MOVING} do`, "`hold` with parts that are to stay, or rigid joints between those that go together") : null;
};

/* ------------------------------------------------------- making and deleting -------------------------------------------------- */

export interface CreateParams {
  readonly kind?: JointKind;
  readonly a?: SideGiven;
  readonly b?: SideGiven;
  readonly z?: Vec3;
  readonly x?: Vec3;
  readonly limits?: readonly (readonly [number | null, number | null] | null)[];
  readonly bring?: "a" | "b";
  readonly flip?: boolean;
  readonly name?: string;
  readonly joint?: string;
}

const TITLE: Readonly<Record<JointKind, string>> = { rigid: "Rigid", revolute: "Revolute", slider: "Slider", cylindrical: "Cylindrical", pin_slot: "Pin slot", planar: "Planar", ball: "Ball" };
function freeName(h: AgentHost, kind: JointKind, more: readonly string[] = []): string {
  const taken = new Set([...[...(h.now().folded.joints?.values() ?? [])].map((j) => j.name), ...more]);
  let k = 1;
  while (taken.has(`${TITLE[kind]} ${k}`)) k++;
  return `${TITLE[kind]} ${k}`;
}

export function createJoint(h: AgentHost, p: CreateParams, meta: Meta): Result<OpResult> {
  const id = JOINT_CREATE_COMMAND, s = sceneNow(h), found = p.joint === undefined ? null : jointBy(h, id, p.joint, "/joint");
  if (found && "error" in found) return fail(found.error);
  const old = found?.joint ?? null, kind = p.kind ?? (old!.kind as JointKind), stepId = h.mintStep();
  const count = VALUES[kind].length;
  if (p.limits && p.limits.length !== count) return wrong(id, "/limits", count ? `${count}, one per value of a ${kind} joint (${VALUES[kind].map((v) => v.name).join(", ")})` : `absent: a ${kind} joint has no values`, p.limits);
  const name = p.name?.trim() ?? (old && !(Object.values(TITLE).some((t) => old.name.startsWith(`${t} `)) && kind !== old.kind) ? old.name : freeName(h, kind));
  if (!name) return wrong(id, "/name", "a name", p.name);
  const same = [...(h.now().folded.joints?.values() ?? [])].find((j) => j.name === name && j.id !== old?.id);
  if (same) return wrong(id, "/name", `a name no other joint has: ${same.id} is called that`, p.name);

  let joint: StoredJoint, moved = new Map<string, Mat34>();
  const limits = p.limits ? { limits: p.limits.map((l) => l && ([l[0], l[1]] as const)) } : old?.limits && kind === old.kind ? { limits: old.limits } : {};
  if (!p.a || !p.b) { const { limits: _had, ...rest } = old!; void _had; joint = { ...rest, name, kind, ...limits }; }
  else {
    const made = joinedAt(s, p, kind, p.a, p.b);
    if (!made.ok) return made;
    moved = made.value.moved;
    joint = { id: old?.id ?? h.mintStep(), name, kind, component: made.value.component, a: made.value.a, b: made.value.b, ...limits };
  }
  joint = JSON.parse(JSON.stringify(joint)) as StoredJoint;
  // Another name alone changes nothing that could hold or not: an open or broken joint takes one as well.
  const named = old !== null && Object.keys(p).every((k) => k === "joint" || k === "name" || p[k as keyof CreateParams] === undefined);
  const now = jointsNow(s, [joint])[0]!, st = statusOf(s, now, moved);
  if (named) { /* as it is */ }
  else if (st.state === "broken") return fail(disabled(id, `the joint would be broken: ${st.why}`, "sides that are there"));
  else if (!holds(st.gap)) return wrong(id, "/kind", `a kind whose frames meet where the parts are: as a ${kind} joint ${"why" in st ? st.why : ""}`, kind, { gap: said(st.gap) });
  else if (st.state === "open") return wrong(id, "/limits", `limits with the place the parts have now within them (a joint made now stands at 0): ${"why" in st ? st.why : ""}`, p.limits, { values: shown(kind, st.values) });
  const others = jointsNow(s).filter((n) => n.joint.id !== joint.id), lost = opened(s, others, moved);
  if (lost.length) return fail(withContext(disabled(id, `bringing ${p.bring} there would open ${list(lost.map((l) => l.joint.name))}`, "occurrence.drag first, which moves it with its joints, or `bring` with the other side"), { joints: lost.map((l) => l.joint.id) }));

  const ends = [...new Set([joint.a.path[0], joint.b.path[0]])].filter((x): x is string => x !== undefined), before = freedomOf(s, joint.component, jointsNow(s), ends);
  const r = land(h, id, meta, moved, (m) => h.appendOp(id, { joints: [joint] }, m, stepId, ROOT_COMPONENT));
  if (!r.ok) return r;
  const then = sceneNow(h), all = jointsNow(then), after = freedomOf(then, joint.component, all, ends);
  return ok({
    ...r.value,
    joint: joint.id,
    name,
    kind,
    component: joint.component,
    values: "values" in st ? shown(kind, st.values) : [],
    moved: movedRows(s, moved),
    freedom: ends.map((o) => ({ occurrence: o, name: occurrenceLabel(s.doc, o), before: before.get(o)!, after: after.get(o)! })),
    repeated: freedoms(assemblyOf(then, joint.component, all).m).repeated,
    replaced: old !== null,
  } as unknown as OpResult);
}

/** The two sides of a new joint where they are, or with `bring` where one is brought to. */
function joinedAt(s: JointScene, p: CreateParams, kind: JointKind, ga: SideGiven, gb: SideGiven): Result<{ component: string; a: JointSide; b: JointSide; moved: Map<string, Mat34> }> {
  const id = JOINT_CREATE_COMMAND, a = sideOf(s, id, ga, "/a"), b = sideOf(s, id, gb, "/b");
  if ("error" in a) return fail(a.error);
  if ("error" in b) return fail(b.error);
  let k = 0;
  while (k < a.path.length && a.path[k] === b.path[k]) k++;
  if (samePath(a.path, b.path)) return wrong(id, "/b", `a place on another part than side a: both are on ${pathLabel(s, a.path)}`, gb);
  const component = k === 0 ? ROOT_COMPONENT : s.doc.state.occurrences.get(a.path[k - 1]!)!.component, head = a.path.slice(0, k);
  const inside = head.length ? placeOf(s, id, head, "") : { world: IDENTITY_MAT };
  if ("error" in inside) return fail(inside.error);

  // The joint's frame in the world: a's place, else b's; turned as `z` and `x` say.
  const from = a.seat ? a : b.seat ? b : null;
  if (!from && kind !== "rigid") return wrong(id, "/a", "the place of the joint on one side or on both: `on` (a face, edge, sketch, plane, axis or point) or `frame`", ga);
  const seat = from ? inWorld(from) : a.world, directed = !from || from.seat!.directed;
  if (!directed && p.z === undefined && kind !== "ball" && kind !== "rigid") return wrong(id, "/z", `the way the joint's axis runs: what side ${from === a ? "a" : "b"} names has none of its own`, undefined);
  for (const key of ["z", "x"] as const) if (p[key] && !(Math.hypot(...p[key]!) > 1e-9)) return wrong(id, `/${key}`, "a direction that is not zero", p[key]);
  let frame = frameMat(atOf(seat), p.z ?? zOf(seat), p.x ?? xOf(seat));
  if (p.x && Math.hypot(...sub(p.x, zOf(frame).map((v) => v * dot(p.x!, zOf(frame))) as unknown as Vec3)) < 1e-9 * Math.hypot(...p.x)) return wrong(id, "/x", "a direction that does not run along the joint's axis", p.x);

  const moved = new Map<string, Mat34>(), both = a.seat && b.seat ? ([a, b] as const) : null;
  let motion: Mat34 | null = null;
  if (p.bring) {
    if (!both) return wrong(id, "/bring", "`on` or `frame` on both sides: one of the two is brought to the other", p.bring);
    const mover = p.bring === "a" ? a : b, stays = p.bring === "a" ? b : a, child = mover.path[k];
    if (child === undefined) return wrong(id, "/bring", `the other side: side ${p.bring} is the component that holds both, and stays`, p.bring);
    const why = heldWhy(s.doc, child, new Set());
    if (why) return fail(disabled(id, `${occurrenceLabel(s.doc, child)} is ${why === "mirrored" ? "a mirror and follows its source" : "grounded"}`, why === "mirrored" ? "`bring` with the other side" : "`bring` with the other side, or occurrence.ground with grounded: false first"));
    const side = (f: SideFound): AlignSide => ({ at: atOf(inWorld(f)), way: kind === "ball" || !f.seat!.directed ? null : zOf(inWorld(f)), round: true, flat: kind === "planar" });
    const x = side(mover), y = side(stays), along = kind === "slider" || kind === "cylindrical";
    // Two faces meet; an axis, which runs both ways, goes the least way.
    const meet = mover.seat!.faces && stays.seat!.faces, alike = !along && !meet && x.way && y.way ? dot(x.way, y.way) >= 0 : false;
    const r = alignMotion(x, y, { ...(along && x.way && y.way ? { coaxial: true } : {}), ...(x.way && y.way ? { flip: alike !== (p.flip ?? false) } : {}) });
    if (typeof r === "string") return wrong(id, "/bring", r, p.bring);
    motion = r;
    const back = mulMat(invertRigid(inside.world), mulMat(motion, inside.world));
    moved.set(child, clean(mulMat(back, s.doc.state.occurrences.get(child)!.transform)));
    if (mover === from) frame = mulMat(motion, frame);
  } else if (both && kind !== "rigid") {
    const own = inWorld(b), meets = b.seat!.directed ? (dot(zOf(own), zOf(frame)) < 0 ? turnedOver(own) : own) : frameMat(atOf(own), zOf(frame), xOf(frame));
    const gap = gapOf({ a: -1, b: -1, fa: frame, fb: meets, kind: kind === "slider" ? "cylindrical" : kind, limits: [] }, []);
    if (!holds(gap)) {
      const g = said(gap);
      return wrong(id, "/bring", `"a" or "b", the side to bring to the other: the two do not meet as a ${kind} joint has them (${[...(gap.mm > HOLDS_MM ? [`${g.mm} mm`] : []), ...(gap.rad > HOLDS_RAD ? [`${g.deg}°`] : [])].join(" and ")} apart). Or give one side alone, and the joint is made where the parts are`, p.bring, { gap: g });
    }
  }
  const kept = (f: SideFound, key: "a" | "b"): JointSide => {
    const world = motion && p.bring === key ? mulMat(motion, f.world) : f.world, at = mulMat(invertRigid(world), frame);
    return { path: f.path.slice(k), ...(f.ref ? { ref: f.ref, ...(f.maker !== undefined ? { maker: f.maker } : {}), was: [...f.seat!.frame] } : {}), at: [...at] };
  };
  return ok({ component, a: kept(a, "a"), b: kept(b, "b"), moved });
}

export function rigidGroup(h: AgentHost, p: { readonly occurrences: readonly PlaceGiven[]; readonly name?: string }, meta: Meta): Result<OpResult> {
  const id = "joint.rigid_group", s = sceneNow(h), all: (readonly string[])[] = [];
  for (const [k, o] of p.occurrences.entries()) {
    const at = placeOf(s, id, o, `/occurrences/${k}`);
    if ("error" in at) return fail(at.error);
    if (!at.path.length) return wrong(id, `/occurrences/${k}`, "a placement: the design itself is placed nowhere", o);
    if (all.some((x) => x.at(-1) === at.path.at(-1))) return wrong(id, `/occurrences/${k}`, `each placement once: ${pathLabel(s, at.path)} is listed twice`, o);
    if (all.length && !samePath(at.path.slice(0, -1), all[0]!.slice(0, -1))) return wrong(id, `/occurrences/${k}`, `placements of one component: ${pathLabel(s, at.path)} and ${pathLabel(s, all[0]!)} are in different ones. joint.create joins two that stand at different depths`, o);
    all.push(at.path);
  }
  const ids = all.map((x) => x.at(-1)!), component = s.doc.state.occurrences.get(ids[0]!)!.parent, now = jointsNow(s), a = assemblyOf(s, component, now);
  const group = (o: string) => a.group.get(o)?.body, together = new Set([group(ids[0]!)].filter((x) => x !== undefined)), joints: StoredJoint[] = [], already: string[] = [];
  const first = s.doc.state.occurrences.get(ids[0]!)!.transform;
  for (const o of ids.slice(1)) {
    const g = group(o);
    if (g !== undefined && together.has(g)) { already.push(o); continue; }
    if (g !== undefined) together.add(g);
    joints.push({ id: h.mintStep(), name: freeName(h, "rigid", joints.map((j) => j.name)), kind: "rigid", component, a: { path: [ids[0]!], at: [...IDENTITY_MAT] }, b: { path: [o], at: [...clean(mulMat(invertRigid(s.doc.state.occurrences.get(o)!.transform), first))] } });
  }
  const before = freedomOf(s, component, now, ids);
  const r = joints.length ? h.appendOp(JOINT_CREATE_COMMAND, { joints }, meta, h.mintStep(), ROOT_COMPONENT) : h.unchanged(meta);
  if (!r.ok) return r;
  const then = sceneNow(h), after = freedomOf(then, component, jointsNow(then), ids);
  return ok({ ...r.value, component, joints: joints.map((j) => ({ joint: j.id, name: j.name, a: ids[0]!, b: j.b.path[0]! })), already, freedom: ids.map((o) => ({ occurrence: o, name: occurrenceLabel(s.doc, o), before: before.get(o)!, after: after.get(o)! })) } as unknown as OpResult);
}

export function deleteJoints(h: AgentHost, p: { readonly joints?: readonly string[]; readonly broken?: boolean }, meta: Meta): Result<OpResult> {
  const id = JOINT_DELETE_COMMAND, gone = new Map<string, StoredJoint>();
  for (const [k, g] of (p.joints ?? []).entries()) {
    const j = jointBy(h, id, g, `/joints/${k}`);
    if ("error" in j) return fail(j.error);
    gone.set(j.joint.id, j.joint);
  }
  if (p.broken) { const s = sceneNow(h); for (const n of jointsNow(s)) if (statusOf(s, n).state === "broken") gone.set(n.joint.id, n.joint); }
  const r = gone.size ? h.appendOp(id, { joints: [...gone.keys()] }, meta, h.mintStep(), ROOT_COMPONENT) : h.unchanged(meta);
  return r.ok ? ok({ ...r.value, deleted: [...gone.values()].map((j) => ({ joint: j.id, name: j.name, kind: j.kind })), left: h.now().folded.joints?.size ?? 0 } as unknown as OpResult) : r;
}

export function unlockContents(h: AgentHost, p: { readonly component: string; readonly joints?: readonly string[]; readonly occurrences?: readonly PlaceGiven[] }, meta: Meta): Result<OpResult> {
  const id = "component.unlock", s = sceneNow(h), c = componentBy(h, id, p.component, "/component");
  if ("error" in c) return fail(c.error);
  const all = jointsNow(s), here = all.filter((n) => n.joint.component === c.component), rigid = here.filter((n) => n.kind === "rigid"), chosen = new Map<string, StoredJoint>();
  for (const [k, g] of (p.joints ?? []).entries()) {
    const j = jointBy(h, id, g, `/joints/${k}`);
    if ("error" in j) return fail(j.error);
    if (j.joint.component !== c.component) return wrong(id, `/joints/${k}`, `a joint of ${componentNameOf(s.doc.state, c.component)}: that one belongs to ${componentNameOf(s.doc.state, j.joint.component)}`, g);
    if (j.joint.kind !== "rigid") return wrong(id, `/joints/${k}`, `a rigid joint: ${j.joint.name} is a ${j.joint.kind} joint, which joint.delete takes away`, g);
    chosen.set(j.joint.id, j.joint);
  }
  const ids: string[] = [];
  for (const [k, g] of (p.occurrences ?? []).entries()) {
    const at = placeOf(s, id, g, `/occurrences/${k}`);
    if ("error" in at) return fail(at.error);
    const o = at.path.at(-1);
    if (o === undefined || s.doc.state.occurrences.get(o)!.parent !== c.component) return wrong(id, `/occurrences/${k}`, `a placement in ${componentNameOf(s.doc.state, c.component)}`, g);
    if (!rigid.some((n) => n.joint.a.path[0] === o || n.joint.b.path[0] === o)) return wrong(id, `/occurrences/${k}`, `a placement that a rigid joint holds: none is on ${occurrenceLabel(s.doc, o)}`, g);
    ids.push(o);
  }
  for (const n of rigid) if ((!p.joints && !p.occurrences) || ids.some((o) => n.joint.a.path[0] === o || n.joint.b.path[0] === o)) chosen.set(n.joint.id, n.joint);
  if (!chosen.size) return fail(disabled(id, `no rigid joint holds anything in ${componentNameOf(s.doc.state, c.component)}`, "joint.list, which shows the joints there are"));

  const parts = placedIn(s, c.component), before = freedomOf(s, c.component, all, parts);
  const r = h.appendOp(JOINT_DELETE_COMMAND, { joints: [...chosen.keys()] }, meta, h.mintStep(), ROOT_COMPONENT);
  if (!r.ok) return r;
  const then = sceneNow(h), after = freedomOf(then, c.component, jointsNow(then), parts), instances = c.component === ROOT_COMPONENT ? [[]] : (s.places.get(c.component) ?? []).map((i) => i.path);
  return ok({
    ...r.value,
    component: c.component,
    released: [...chosen.values()].map((j) => ({ joint: j.id, name: j.name, a: j.a.path[0] ?? null, b: j.b.path[0] ?? null })),
    kept: here.filter((n) => !chosen.has(n.joint.id)).map((n) => ({ joint: n.joint.id, name: n.joint.name, kind: n.kind })),
    freedom: parts.filter((o) => before.get(o) !== after.get(o)).map((o) => ({ occurrence: o, name: occurrenceLabel(s.doc, o), before: before.get(o)!, after: after.get(o)!, instances: instances.map((x) => [...x, o]) })),
  } as unknown as OpResult);
}

/* ----------------------------------------------------------- solving ---------------------------------------------------------- */

export interface ValueGiven { readonly joint: string; readonly values: readonly (number | null)[] }

/** The values a call asks joints to have, in the solver's units, by joint id; checked against their limits. */
function valuesAsked(h: AgentHost, id: string, given: readonly ValueGiven[] | undefined, pointer: string): Result<Map<string, readonly (number | null)[]>> {
  const out = new Map<string, readonly (number | null)[]>();
  for (const [k, v] of (given ?? []).entries()) {
    const at = `${pointer}/${k}`, found = jointBy(h, id, v.joint, `${at}/joint`);
    if ("error" in found) return fail(found.error);
    const { joint } = found, of = VALUES[joint.kind as JointKind], limits = limitsOf(joint);
    if (out.has(joint.id)) return wrong(id, `${at}/joint`, "each joint once", v.joint);
    if (!of.length) return wrong(id, `${at}/joint`, `a joint with values: a ${joint.kind} joint has none`, v.joint);
    if (v.values.length !== of.length) return wrong(id, `${at}/values`, `the ${of.length} value${of.length === 1 ? "" : "s"} of a ${joint.kind} joint: ${of.map((x) => `${x.name} (${x.kind === "angle" ? "degrees" : "mm"})`).join(", ")}; null for one that is free to follow`, v.values);
    const own = v.values.map((x, i) => x === null ? null : of[i]!.kind === "angle" ? x * DEG : x);
    for (const [i, x] of own.entries()) {
      const [lo, hi] = limits[i] ?? [null, null];
      if (x !== null && ((lo !== null && x < lo - HOLDS_RAD) || (hi !== null && x > hi + HOLDS_RAD))) return wrong(id, `${at}/values/${i}`, `a ${of[i]!.name} within the joint's limits, ${JSON.stringify(joint.limits![i])}`, v.values[i]);
    }
    out.set(joint.id, own);
  }
  return ok(out);
}

const states = (s: JointScene, all: readonly JointNow[], moved?: ReadonlyMap<string, Mat34>) => all.flatMap((n) => { const st = statusOf(s, n, moved); return st.state === "holds" ? [] : [{ joint: n.joint.id, name: n.joint.name, state: st.state, why: st.why, ...(st.state === "open" ? { gap: said(st.gap) } : {}) }]; });

/** Where a component's placements go so that its joints hold and have the values asked for, from `start` where that says, else
 *  from where they are. A chain that is joined to nothing that stays keeps its first part where it is. */
function posed(s: JointScene, id: string, component: string, all: readonly JointNow[], hold: ReadonlySet<string>, asked: ReadonlyMap<string, readonly (number | null)[]>, start?: ReadonlyMap<string, Mat34>): Result<{ moved: Map<string, Mat34>; kept: string[] }> {
  let a = assemblyOf(s, component, all, hold, undefined, start);
  const kept = floating(a).map((chain) => a.members[chain[0]!]![0]!);
  if (kept.length) a = assemblyOf(s, component, all, new Set([...hold, ...kept]), undefined, start);
  const many = tooMany(id, a);
  if (many) return fail(many);
  const at: Fixed[] = a.joints.flatMap((n, link) => (asked.get(n.joint.id) ?? []).flatMap((to, value) => (to === null ? [] : [{ link, value, to }])));
  const r = settled(a.m, at), moved = movedBy(s.doc, a, r.poses);
  for (const [o, m] of start ?? []) if (!moved.has(o) && !a.group.has(o)) moved.set(o, m);
  const along = keepsHeld(s, id, new Set([...hold].filter((o) => !start?.has(o))), moved);
  if (along) return fail(along);
  const here = all.filter((n) => n.joint.component === component), stand = withMirrors(s, moved), open = states(s, here, stand).filter((x) => x.state === "open");
  // A value the solver had no say in: of a joint between parts that rigid joints hold together.
  for (const n of r.ok && !open.length ? here : []) {
    const want = asked.get(n.joint.id), st = want && statusOf(s, n, stand);
    if (!want || !st) continue;
    if (st.state === "broken") return fail(withContext(disabled(id, `${n.joint.name} is broken and has no value: ${st.why}`, "joint.create with `joint`, or joint.delete"), { joint: n.joint.id }));
    const off = VALUES[n.kind].findIndex((v, i) => { const to = want[i]; return to !== null && to !== undefined && Math.abs(v.kind === "angle" ? Math.sin((st.values[i]! - to) / 2) * 2 : st.values[i]! - to) > (v.kind === "angle" ? 10 * HOLDS_RAD : 10 * HOLDS_MM); });
    if (off >= 0) return fail(withContext(disabled(id, `${n.joint.name} can't have the ${VALUES[n.kind][off]!.name} asked for: it stays at ${shown(n.kind, st.values)[off]}${a.joints.includes(n) ? "" : ", as rigid joints hold its two parts together"}`, "no value for it; or component.unlock or joint.delete for the rigid joint"), { joint: n.joint.id, values: shown(n.kind, st.values) }));
  }
  if (!r.ok || open.length) {
    const first = states(s, here, start).filter((x) => x.state === "open");
    return fail(withContext(disabled(id, `the joints of ${componentNameOf(s.doc.state, component)} can't all hold${at.length ? " with the values asked for" : ""} where ${hold.size || start?.size ? "what is given stays" : "the grounded parts are"}: ${open.length ? list(open.map((o) => `${o.name}: ${o.why}`)) : "the parts get stuck on the way to the values"}`, "other values, fewer of them in one call, fewer parts held, wider limits, or one joint less (joint.list says which equations repeat others)"), { open: open.length ? open : first, held: a.heldBy.flatMap((w, k) => (a.m.held[k] && w.occurrence ? [{ occurrence: w.occurrence, name: occurrenceLabel(s.doc, w.occurrence), why: w.why }] : [])) }));
  }
  return ok({ moved, kept });
}

/** The placements of a call's `hold`, by id. */
function heldBy(s: JointScene, id: string, given: readonly PlaceGiven[] | undefined): Result<Set<string>> {
  const out = new Set<string>();
  for (const [k, g] of (given ?? []).entries()) {
    const at = placeOf(s, id, g, `/hold/${k}`);
    if ("error" in at) return fail(at.error);
    if (!at.path.length) return wrong(id, `/hold/${k}`, "a placement: the design itself never moves", g);
    out.add(at.path.at(-1)!);
  }
  return ok(out);
}

export function solveJoints(h: AgentHost, p: { readonly component?: string; readonly values?: readonly ValueGiven[]; readonly hold?: readonly PlaceGiven[] }, meta: Meta): Result<OpResult> {
  const id = "joint.solve", s0 = sceneNow(h), joints = [...(h.now().folded.joints?.values() ?? [])];
  if (!joints.length) return fail(disabled(id, "the design has no joints", "joint.create makes one"));
  const only = p.component === undefined ? null : componentBy(h, id, p.component, "/component");
  if (only && "error" in only) return fail(only.error);
  const asked = valuesAsked(h, id, p.values, "/values");
  if (!asked.ok) return asked;
  const hold = heldBy(s0, id, p.hold);
  if (!hold.ok) return hold;
  // What stands deepest first: a joint may reach into a component further down.
  const depth = (c: string) => s0.places.get(c)?.[0]?.path.length ?? 0;
  const components = [...new Set(joints.map((j) => j.component))].filter((c) => !only || c === only.component).sort((x, y) => depth(y) - depth(x));
  const stray = [...asked.value.keys()].map((j) => joints.find((x) => x.id === j)!).find((j) => !components.includes(j.component));
  if (stray) return wrong(id, "/values", `joints of ${componentNameOf(s0.doc.state, only!.component)} alone: ${stray.name} belongs to ${componentNameOf(s0.doc.state, stray.component)}`, p.values);
  const moved = new Map<string, Mat34>(), kept: string[] = [];
  const done = (r: Result<OpResult>): Result<OpResult> => {
    if (!r.ok) return r;
    const s = sceneNow(h), all = jointsNow(s).filter((n) => components.includes(n.joint.component));
    return ok({ ...r.value, moved: movedRows(s0, moved), stayed: kept.map((o) => ({ occurrence: o, name: occurrenceLabel(s0.doc, o) })), joints: all.map((n) => { const st = statusOf(s, n); return { joint: n.joint.id, name: n.joint.name, state: st.state, values: "values" in st ? shown(n.kind, st.values) : [] }; }), unsolved: states(s, all) } as unknown as OpResult);
  };
  // Worked out for the first component before anything lands; each further one sees what the ones before it moved.
  if (components.length === 1) {
    const r = posed(s0, id, components[0]!, jointsNow(s0), hold.value, asked.value);
    if (!r.ok) return r;
    // Joints of other components reach in, and were not among those solved.
    const opens = keepsJoints(s0, id, jointsNow(s0), r.value.moved, "it", "without `component`, which solves the joints of all components together; or joint.delete");
    if (opens) return fail(opens);
    for (const [o, m] of r.value.moved) moved.set(o, m);
    kept.push(...r.value.kept);
    return done(land(h, id, meta, moved));
  }
  const before = h.now().state;
  const r = h.unit(meta, (next): Result<OpResult> => {
    let last: Result<OpResult> = h.unchanged(meta);
    for (const c of components) {
      const s = sceneNow(h), x = posed(s, id, c, jointsNow(s), hold.value, asked.value);
      if (!x.ok) return x;
      kept.push(...x.value.kept);
      for (const [o, m] of x.value.moved) { moved.set(o, m); last = h.place(id, o, clean(m), next()); if (!last.ok) return last; }
    }
    return moved.size ? ok(h.reply(meta, before, [...moved.keys()][0]!)) : last;
  });
  return done(r);
}

/* ---------------------------------------------------------- dragging ---------------------------------------------------------- */

export interface DragParams {
  readonly occurrence: PlaceGiven;
  readonly at?: Vec3;
  readonly to?: Vec3;
  /** The point may end anywhere on the line through `to` this way. */
  readonly along?: Vec3;
  readonly translate?: Vec3;
  readonly rotate?: { readonly origin: Vec3; readonly axis: Vec3; readonly angle: number };
  readonly hold?: readonly PlaceGiven[];
  readonly exact?: boolean;
  /** Where placements stand that the drag goes on from, as an earlier answer's `moved` has them; the others as in the design. */
  readonly from?: readonly { readonly occurrence: PlaceGiven; readonly transform: readonly number[] }[];
}

/** The most a part turns toward one goal: a longer turn goes through places between, so that it goes the way asked. */
const TURN = 45 * DEG;

/** What a drag comes to: the placements that go elsewhere than in the design, and what its answer says of it. */
interface Dragged { readonly moved: ReadonlyMap<string, Mat34>; readonly report: DragReport }
export interface DragReport {
  readonly occurrence: string;
  readonly name: string;
  readonly reached: boolean;
  readonly moved: ReturnType<typeof movedRows>;
  readonly left: ReturnType<typeof said>;
  readonly held_by: readonly { readonly joint: string; readonly name: string; readonly kind: JointKind; readonly limit: { readonly value: string; readonly at: number; readonly limits: readonly [number | null, number | null] } | null }[];
  readonly [more: string]: unknown;
}

export function dragOccurrence(h: AgentHost, p: DragParams, meta: Meta): Result<OpResult> {
  const s = sceneNow(h), r = dragIn(s, jointsNow(s), p);
  if (!r.ok) return r;
  const landed = land(h, "occurrence.drag", meta, r.value.moved);
  return landed.ok ? ok({ ...landed.value, ...r.value.report } as unknown as OpResult) : landed;
}

/** Where a drag would leave the parts, nothing changed. `all`: the joints as they are in `s`, found once for a drag's many steps. */
export function dragIn(s: JointScene, all: readonly JointNow[], p: DragParams): Result<Dragged> {
  const id = "occurrence.drag", { state } = s.doc, place = placeOf(s, id, p.occurrence, "/occurrence");
  if ("error" in place) return fail(place.error);
  const o = place.path.at(-1);
  if (o === undefined) return wrong(id, "/occurrence", "a placement: the design itself never moves", p.occurrence);
  const hold = heldBy(s, id, p.hold);
  if (!hold.ok) return hold;
  const component = state.occurrences.get(o)!.parent, head = place.path.slice(0, -1), inside = head.length ? placeOf(s, id, head, "") : { world: IDENTITY_MAT };
  if ("error" in inside) return fail(inside.error);
  const why = heldWhy(s.doc, o, hold.value), name = occurrenceLabel(s.doc, o);
  if (why) return fail(disabled(id, `${name} is ${why === "grounded" ? "grounded" : why === "held" ? "held by the call itself" : "a mirror and follows its source"}`, why === "grounded" ? "occurrence.ground with grounded: false first" : why === "held" ? "`hold` without it" : "a move of the occurrence it mirrors"));

  const begun = startOf(s, id, p, component, hold.value);
  if (!begun.ok) return begun;
  const from = begun.value, a = assemblyOf(s, component, all, hold.value, o, from), g = a.group.get(o)!;
  const stray = [...from.keys()].find((x) => !a.group.has(x));
  if (stray !== undefined) return wrong(id, "/from", `placements that go along with ${name}: ${occurrenceLabel(s.doc, stray)} is not in its chain of joints`, p.from);
  // A chain with a joint that is open has no place to start from.
  const wrongOnes = states(s, all.filter((n) => n.joint.component === component && [n.joint.a, n.joint.b].some((x) => { const i = x.path[0] === undefined ? undefined : a.group.get(x.path[0])?.body; return x.path[0] === o || (i !== undefined && i >= 0 && !a.m.held[i]); })), from);
  if (wrongOnes.length) return fail(withContext(disabled(id, `joints of its chain do not hold: ${list(wrongOnes.map((w) => `${w.name} is ${w.state} (${w.why})`))}`, "joint.solve, which closes an open one; joint.create with `joint`, or joint.delete, for a broken one"), { joints: wrongOnes }));
  if (g.body < 0 || a.m.held[g.body]) {
    const by = g.body < 0 ? null : a.heldBy[g.body]!;
    return fail(disabled(id, `rigid joints hold ${name} to ${by?.occurrence ? `${occurrenceLabel(s.doc, by.occurrence)}, which ${by.why === "grounded" ? "is grounded" : by.why === "held" ? "the call holds" : "is a mirror"}` : "the component it is in"}`, "component.unlock or joint.delete first"));
  }
  const many = tooMany(id, a);
  if (many) return fail(many);

  const back = invertRigid(inside.world), was = state.occurrences.get(o)!.transform, toOwn = (m: Mat34): Mat34 => mulMat(back, mulMat(m, inside.world));
  /** The whole move asked for, in the world, at the share `t` of it. */
  const motion = (t: number): Mat34 => p.rotate ? turned(p.rotate, t) : translationMat((p.translate ?? sub(p.to!, p.at!)).map((v) => v * t) as unknown as Vec3);
  if (p.rotate && !(Math.hypot(...p.rotate.axis) > 1e-9)) return wrong(id, "/rotate/axis", "a direction that is not zero", p.rotate.axis);
  if (p.along && !(Math.hypot(...p.along) > 1e-9)) return wrong(id, "/along", "a direction that is not zero", p.along);
  const across = p.along && squareTo(applyDir(back, p.along));
  /** What of a way counts where the point may be anywhere along a line: all but its part along it. */
  const counts = (v: Vec3): Vec3 => (across ? [0, 1, 2].map((i) => across[0][i]! * dot(across[0], v) + across[1][i]! * dot(across[1], v)) as unknown as Vec3 : v);
  const point = p.at && applyPoint(back, p.at), chain = floating(a).find((c) => c.includes(g.body));
  let poses = a.m.poses, left: Gap = { mm: 0, rad: 0 }, held: readonly { readonly link: number; readonly limit: number | null }[] = [];
  // The part as it stands in the design, which `at` and a whole move go by; the poses may be some way along already.
  const start = mulMat(was, invertRigid(g.in));
  if (chain) { const m = point ? translationMat(counts(sub(applyPoint(back, p.to!), applyPoint(mulMat(poses[g.body]!, invertRigid(start)), point)))) : toOwn(motion(1)); poses = poses.map((x, k) => (chain.includes(k) ? mulMat(m, x) : x)); }
  else {
    const goal = (t: number): Goal => point ? { body: g.body, point: applyPoint(invertRigid(start), point), to: applyPoint(mulMat(back, motion(t)), p.at!), ...(across ? { across } : {}) } : { body: g.body, pose: mulMat(toOwn(motion(t)), start) };
    const steps = p.rotate ? Math.max(1, Math.ceil(Math.abs(p.rotate.angle * DEG) / TURN)) : 1;
    for (let k = 1; k <= steps; k++) {
      const r = dragged({ ...a.m, poses }, goal(k / steps));
      if (!r.ok) return fail(internal("the joints held and then did not"));
      const still = r.poses.every((m, i) => m.every((v, j) => Math.abs(v - poses[i]![j]!) <= (j % 4 === 3 ? HOLDS_MM : HOLDS_RAD)));
      poses = r.poses;
      held = r.held;
      if (k < steps && still && r.left.rad > HOLDS_RAD) break;
    }
    left = leftOf(goal(1), poses[g.body]!);
  }
  const moved = movedBy(s.doc, a, poses), reached = left.mm <= HOLDS_MM && left.rad <= HOLDS_RAD, now = moved.get(o) ?? was;
  // A joint that stands at a limit is named for that alone.
  const links = held.filter((x) => x.limit !== null || !held.some((y) => y.link === x.link && y.limit !== null)).map(({ link, limit }) => {
    const n = a.joints[link]!, st = statusOf(s, n, moved), v = limit === null ? null : VALUES[n.kind][limit]!;
    return { joint: n.joint.id, name: n.joint.name, kind: n.kind, limit: v && "values" in st ? { value: v.name, at: shown(n.kind, st.values)[limit!]!, limits: n.joint.limits![limit!]! } : null };
  });
  const fixed = a.heldBy.flatMap((w, k) => (a.m.held[k] && w.occurrence ? [{ occurrence: w.occurrence, name: occurrenceLabel(s.doc, w.occurrence), why: w.why }] : [])), gap = said(left);
  const report = {
    occurrence: o,
    name,
    reached,
    moved: movedRows(s, moved),
    actual: { ...motionOf(mulMat(inside.world, was), mulMat(inside.world, now)), ...(p.at ? { point: [...applyPoint(mulMat(mulMat(inside.world, now), invertRigid(was)), applyPoint(back, p.at))] } : {}) },
    left: gap,
    held_by: links,
    fixed,
    ...(p.from ? { from: from.size } : {}),
    as_one: chain !== undefined && chain.length > 0 && a.joints.length > 0,
    also_moves: (s.places.get(component) ?? []).map((i) => i.path).filter((x) => component !== ROOT_COMPONENT && !samePath(x, head)).map((x) => [...x, o]),
  };
  if (p.exact && !reached) return fail(withContext(disabled(id, `${name} can't get there: ${[...(gap.mm ? [`${gap.mm} mm`] : []), ...(gap.deg ? [`${gap.deg}°`] : [])].join(" and ")} would be left${links.length ? `, held by ${list(links.map((l) => `${l.name}${l.limit ? ` (its ${l.limit.value} at its limit)` : ""}`))}` : ""}`, "another target; exact: false, which goes as far as the joints let it; or other joints or limits"), report));
  const opens = keepsHeld(s, id, hold.value, moved) ?? keepsJoints(s, id, all, moved, "it", "joint.delete first, or a drag of the whole part that holds it");
  if (opens) return fail(opens);
  return ok({ moved, report });
}

/** The places a drag goes on from, by placement. */
function startOf(s: JointScene, id: string, p: DragParams, component: string, hold: ReadonlySet<string>): Result<Map<string, Mat34>> {
  const out = new Map<string, Mat34>();
  for (const [k, f] of (p.from ?? []).entries()) {
    // By its id alone, as `moved` names it, also where the component stands in several places.
    const own = typeof f.occurrence === "string" && s.doc.state.occurrences.get(f.occurrence)?.parent === component ? { path: [f.occurrence] } : null;
    const at = own ?? placeOf(s, id, f.occurrence, `/from/${k}/occurrence`), o = "path" in at ? at.path.at(-1) : undefined;
    if ("error" in at) return fail(at.error);
    if (o === undefined || s.doc.state.occurrences.get(o)!.parent !== component) return wrong(id, `/from/${k}/occurrence`, `a placement in ${componentNameOf(s.doc.state, component)}, where the dragged one is`, f.occurrence);
    if (out.has(o)) return wrong(id, `/from/${k}/occurrence`, "each placement once", f.occurrence);
    if (!isPlacement(f.transform, 1e-6)) return wrong(id, `/from/${k}/transform`, "a rigid placement: 12 numbers, a rotation and a translation, row by row", f.transform);
    const why = heldWhy(s.doc, o, hold), to = clean(f.transform), was = s.doc.state.occurrences.get(o)!.transform;
    if (why === "mirrored") continue;
    if (why && to.some((v, i) => Math.abs(v - was[i]!) > (i % 4 === 3 ? HOLDS_MM : HOLDS_RAD))) return wrong(id, `/from/${k}/transform`, `where ${occurrenceLabel(s.doc, o)} stands: it is ${why === "grounded" ? "grounded" : "in `hold`"}`, f.transform, { transform: [...was] });
    if (!why) out.set(o, to);
  }
  return ok(out);
}

/** Two directions of length 1 square to `d` and to each other. */
function squareTo(d: Vec3): readonly [Vec3, Vec3] {
  const n = Math.hypot(...d), z = d.map((v) => v / n) as unknown as Vec3, k = z.map(Math.abs).indexOf(Math.min(...z.map(Math.abs))), e = [0, 1, 2].map((i) => (i === k ? 1 : 0)) as unknown as Vec3;
  const c = cross(z, e), m = Math.hypot(...c), x = c.map((v) => v / m) as unknown as Vec3;
  return [x, cross(z, x)];
}

function leftOf(goal: Goal, pose: Mat34): Gap {
  if ("point" in goal) { const off = sub(applyPoint(pose, goal.point), goal.to); return { mm: Math.hypot(...(goal.across ? goal.across.map((d) => dot(d, off)) : off)), rad: 0 }; }
  return { mm: Math.hypot(...sub(atOf(pose), atOf(goal.pose))), rad: axisAngleOf(mulMat(pose, invertRigid(goal.pose))).angleRad };
}

/* ------------------------------------------------------------ poses ----------------------------------------------------------- */

/** How near to where a part stands a place counts as the same one, written down with fewer digits: mm, and what its directions change by. */
const STANDS = [1e-6, 1e-8] as const;

export interface CaptureParams {
  readonly name: string;
  readonly component?: string;
  readonly placements?: readonly { readonly occurrence: PlaceGiven; readonly transform: readonly number[] }[];
  readonly values?: readonly ValueGiven[];
  readonly hold?: readonly PlaceGiven[];
  readonly apply?: boolean;
  readonly replace?: boolean;
}

export function capturePosition(h: AgentHost, p: CaptureParams, meta: Meta): Result<OpResult> {
  const id = POSITION_CAPTURE_COMMAND, s = sceneNow(h), name = p.name.trim(), c = componentBy(h, id, p.component ?? ROOT_COMPONENT, "/component");
  if ("error" in c) return fail(c.error);
  const { component } = c, there = s.doc.folded.positions?.get(positionKey(component, name)), parts = placedIn(s, component), called = componentNameOf(s.doc.state, component);
  if (!name) return wrong(id, "/name", "a name", p.name);
  if (there && !p.replace) return wrong(id, "/replace", `true, to keep this pose in place of "${name}", or another name`, p.replace);
  if (!parts.length) return fail(disabled(id, `${called} has no placements in it, so it has no pose`, "component.create or occurrence.copy, which place one"));
  const hold = heldBy(s, id, p.hold);
  if (!hold.ok) return hold;
  const start = new Map<string, Mat34>();
  for (const [k, g] of (p.placements ?? []).entries()) {
    const at = placeOf(s, id, g.occurrence, `/placements/${k}/occurrence`), o = "path" in at ? at.path.at(-1) : undefined;
    if ("error" in at) return fail(at.error);
    if (o === undefined || s.doc.state.occurrences.get(o)!.parent !== component) return wrong(id, `/placements/${k}/occurrence`, `a placement in ${called}`, g.occurrence);
    if (start.has(o)) return wrong(id, `/placements/${k}/occurrence`, "each placement once", g.occurrence);
    if (!isPlacement(g.transform, 1e-6)) return wrong(id, `/placements/${k}/transform`, "a rigid placement: 12 numbers, a rotation and a translation, row by row", g.transform);
    const why = heldWhy(s.doc, o, hold.value), to = clean(g.transform), was = s.doc.state.occurrences.get(o)!.transform;
    const off = (mm: number, turn: number) => to.some((v, i) => Math.abs(v - was[i]!) > (i % 4 === 3 ? mm : turn));
    if (why && off(HOLDS_MM, HOLDS_RAD)) return wrong(id, `/placements/${k}/transform`, `where ${occurrenceLabel(s.doc, o)} stands: it is ${why === "grounded" ? "grounded" : why === "held" ? "in `hold`" : "a mirror and follows its source"}`, g.transform, { transform: [...was] });
    // Given where it stands, as rounded to eight digits, a part stays there to the last one; so does one that may not move.
    start.set(o, !why && off(...STANDS) ? to : was);
  }
  const asked = valuesAsked(h, id, p.values, "/values");
  if (!asked.ok) return asked;
  const all = jointsNow(s), here = all.filter((n) => n.joint.component === component), broken = states(s, here).filter((x) => x.state === "broken");
  for (const j of asked.value.keys()) if (!here.some((n) => n.joint.id === j)) return wrong(id, "/values", `joints of ${called}: ${s.doc.folded.joints!.get(j)!.name} belongs to another component`, p.values);
  if (broken.length) return fail(withContext(disabled(id, `joints of ${called} are broken: ${list(broken.map((b) => `${b.name} (${b.why})`))}`, "joint.create with `joint`, or joint.delete"), { joints: broken }));
  const solved = here.length ? posed(s, id, component, all, new Set([...hold.value, ...start.keys()]), asked.value, start) : ok({ moved: start, kept: [] });
  if (!solved.ok) return solved;
  const moved = new Map([...solved.value.moved].filter(([o, m]) => m !== s.doc.state.occurrences.get(o)!.transform)), stand = withMirrors(s, moved), placements = Object.fromEntries(parts.map((o) => [o, [...clean(stand.get(o) ?? s.doc.state.occurrences.get(o)!.transform)]]));
  const at = new Map(Object.entries(placements)), joints = Object.fromEntries(here.map((n) => { const st = statusOf(s, n, at); return [n.joint.id, "values" in st ? shown(n.kind, st.values) : []]; }));
  // A pose that is not applied may yet be one that breaks something further out: said, since it would be refused later.
  const stays = new Set([...hold.value, ...[...start.keys()].filter((o) => heldWhy(s.doc, o, hold.value) === "mirrored")]);
  const opens = keepsHeld(s, id, stays, moved) ?? keepsJoints(s, id, all, moved, "the pose", "another pose, or joint.delete first");
  if (opens) return fail(opens);
  const r = land(h, id, meta, p.apply ? moved : new Map(), (m) => h.appendOp(id, { name, component, placements, joints }, m, h.mintStep(), ROOT_COMPONENT));
  return r.ok ? ok({ ...r.value, position: name, component, moved: movedRows(s, moved), applied: p.apply === true || moved.size === 0, values: here.map((n) => ({ joint: n.joint.id, name: n.joint.name, values: joints[n.joint.id]! })), placements: parts.length, replaced: there !== undefined } as unknown as OpResult) : r;
}

/** Whether a joint has the value it had: half a turn one way is half a turn the other way. */
const sameValue = (kind: ValueKind, now: number, had: number): boolean => Math.abs(now - had) <= 1e-4 || (kind === "angle" && Math.abs(Math.abs(now) - 180) <= 1e-4 && Math.abs(now + had) <= 1e-4);

export interface PositionNow {
  readonly status: "valid" | "stale";
  /** Whether the design stands in it. */
  readonly stands: boolean;
  readonly why: readonly string[];
  /** Placements made since, which it says nothing of. */
  readonly unknown: readonly string[];
  readonly moved: ReadonlyMap<string, Mat34>;
}
/** What a kept pose is worth in the design as it is now: whether its parts are there, its joints hold in it and have the values
 *  they had. */
export function positionNow(s: JointScene, v: StoredPosition): PositionNow {
  const why: string[] = [], mirrors: string[] = [], moved = new Map<string, Mat34>(), parts = placedIn(s, v.component);
  for (const [o, m] of Object.entries(v.placements)) {
    const now = s.doc.state.occurrences.get(o);
    if (!now || now.parent !== v.component) { why.push(`placement ${o} is gone`); continue; }
    const held = heldWhy(s.doc, o, new Set()), [mm, turn] = held ? [HOLDS_MM, HOLDS_RAD] : STANDS, there = !m.some((x, i) => Math.abs(x - now.transform[i]!) > (i % 4 === 3 ? mm : turn));
    // One that stands there now may go elsewhere with what it mirrors.
    if (held === "mirrored") mirrors.push(o);
    if (there || held === "mirrored") continue;
    if (held === "grounded") why.push(`${occurrenceLabel(s.doc, o)} is grounded elsewhere`);
    moved.set(o, m);
  }
  // Looked at as it would come out: what stands there but for rounding is not moved, and a mirror goes where the one it mirrors does.
  const stand = withMirrors(s, moved);
  for (const o of mirrors) if (v.placements[o]!.some((x, i) => Math.abs(x - (stand.get(o) ?? s.doc.state.occurrences.get(o)!.transform)[i]!) > (i % 4 === 3 ? HOLDS_MM : HOLDS_RAD))) why.push(`${occurrenceLabel(s.doc, o)} is a mirror, and what it mirrors stands elsewhere`);
  for (const n of jointsNow(s, [...(s.doc.folded.joints?.values() ?? [])].filter((j) => j.component === v.component))) {
    const st = statusOf(s, n, stand), had = v.joints[n.joint.id];
    if (st.state !== "holds") why.push(`${n.joint.name}: ${st.why}`);
    else if (had && shown(n.kind, st.values).some((x, i) => !sameValue(VALUES[n.kind][i]!.kind, x, had[i] ?? x))) why.push(`${n.joint.name} has other values there: its frames moved on the parts`);
  }
  return { status: why.length ? "stale" : "valid", stands: !moved.size, why, unknown: parts.filter((o) => !(o in v.placements)), moved };
}

export function positionBy(h: AgentHost, id: string, p: { readonly name: string; readonly component?: string }): { readonly position: StoredPosition } | { readonly error: ErrorBase } {
  const c = componentBy(h, id, p.component ?? ROOT_COMPONENT, "/component"), all = [...(h.now().folded.positions?.values() ?? [])];
  if ("error" in c) return c;
  const hit = h.now().folded.positions?.get(positionKey(c.component, p.name.trim()));
  return hit ? { position: hit } : { error: withContext(badParams(id, "/name", "a pose kept of that component", p.name), { candidates: all.map((x) => ({ name: x.name, component: x.component })) }) };
}

export function applyPosition(h: AgentHost, p: { readonly name: string; readonly component?: string; readonly occurrences?: readonly string[] }, meta: Meta): Result<OpResult> {
  const id = "component.apply_position", found = positionBy(h, id, p);
  if ("error" in found) return fail(found.error);
  const s = sceneNow(h), now = positionNow(s, found.position);
  if (now.status === "stale") return fail(withContext(disabled(id, `the pose no longer fits the design: ${list(now.why)}`, `component.capture_position with replace: true and the joint values it had, which works it out anew (${JSON.stringify(found.position.joints)})`), { why: now.why, values: found.position.joints }));
  // Some of the placements alone: the others stay where they are, so the pose's own joints are asked too.
  const { occurrences } = s.doc.state, chosen = new Map<string, number>();
  for (const [i, given] of (p.occurrences ?? []).entries()) {
    const o = resolveOccurrence(occurrences, (c) => componentNameOf(s.doc.state, c), given);
    if ("error" in o || !(o.id in found.position.placements)) return wrong(id, `/occurrences/${i}`, "error" in o ? `a placement: ${o.error}` : "a placement the pose holds: one of its component", given, { candidates: Object.keys(found.position.placements).slice(0, 50).map((x) => ({ occurrence: x, name: occurrenceLabel(s.doc, x) })) });
    if (!chosen.has(o.id)) chosen.set(o.id, i);
  }
  // A mirror goes where the one it mirrors does: that one is to be named, unless it stands there already.
  const mirrors = new Map(s.doc.folded.steps.flatMap((x) => { const m = occurrences.has(x.stepId) ? mirrorSpecOf(x.params) : null; return m ? [[x.stepId, m.of] as const] : []; }));
  for (const [o, i] of chosen) {
    let of = o;
    for (let k = 0; mirrors.has(of) && k <= mirrors.size; k++) of = mirrors.get(of)!;
    if (now.moved.has(of) && !chosen.has(of)) return wrong(id, `/occurrences/${i}`, `the placement it mirrors, ${occurrenceLabel(s.doc, of)}: a mirror goes where that one does`, p.occurrences![i], { mirrors: of });
  }
  const some = p.occurrences !== undefined, moved = some ? new Map([...now.moved].filter(([o]) => chosen.has(o))) : now.moved;
  const opens = keepsJoints(s, id, jointsNow(s), moved, "it", some ? "the placements those joints hold together, or the whole pose" : "joint.delete first");
  if (opens) return fail(opens);
  const r = land(h, id, meta, moved);
  return r.ok ? ok({ ...r.value, position: found.position.name, component: found.position.component, moved: movedRows(s, moved), unknown: now.unknown } as unknown as OpResult) : r;
}

export function deletePosition(h: AgentHost, p: { readonly name: string; readonly component?: string }, meta: Meta): Result<OpResult> {
  const id = POSITION_DELETE_COMMAND, found = positionBy(h, id, p);
  if ("error" in found) return fail(found.error);
  const { name, component } = found.position, r = h.appendOp(id, { name, component }, meta, h.mintStep(), ROOT_COMPONENT);
  return r.ok ? ok({ ...r.value, deleted: name, component, left: [...(h.now().folded.positions?.values() ?? [])].map((x) => ({ name: x.name, component: x.component })) } as unknown as OpResult) : r;
}
