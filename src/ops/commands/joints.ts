// The joints between placed parts and what moves parts by them: joint.create, joint.rigid_group, joint.delete, joint.list and
// joint.solve; occurrence.drag, component.unlock and component.capture_position; and NuoCAD's own component.positions,
// component.apply_position and component.delete_position. The ids shared with upstream are its
// (crates/engine/src/cmd/joints.rs, component.rs and component_drag.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd), their
// interfaces NuoCAD's own (docs/plans/2027-01-01-agent-command-interfaces.md): upstream's move the picture of an assembly until
// Capture Position keeps it, these say what they will move and where, and keep that alone. src/ops/joints/ does the work.

import { IDENTITY_MAT, MAX_PLACEMENT_DEPTH, mulMat } from "../../geom/placement.js";
import { JOINT_CREATE_COMMAND, JOINT_DELETE_COMMAND, MAX_ID_CHARS, POSITION_CAPTURE_COMMAND, POSITION_DELETE_COMMAND, ROOT_COMPONENT } from "../../log/document.js";
import { withContext } from "../agent/host.js";
import { targetOf } from "../agent/looked.js";
import { measured, worldOf } from "../entities.js";
import { badParams, fail, ok } from "../errors.js";
import { componentNameOf } from "../occurrences.js";
import { placedIn, positionNow } from "../joints/change.js";
import { assemblyOf, floating, heldWhy, jointScene, jointsNow, limitsOf, MAX_MOVING, occurrenceLabel, shown, statusOf, DEG } from "../joints/model.js";
import { freedoms, JOINT_KINDS, VALUES } from "../joints/solve.js";
import { defineCommand } from "../registry.js";
import { anyObject, array, flag, integer, literal, nullable, number, object, oneOf, openObject, optional, point3, real, record, string, text, tuple, union } from "../schema.js";

const MAX_LISTED = 1000;
const mutation = { revision: integer("the design's revision after the change"), feature: string("the entry the change is known by"), warnings: array(string()) };
const placement = (what: string) => union([text(200), array(text(200), { max: MAX_PLACEMENT_DEPTH })], "an occurrence's id or name (\"Bracket:2\"), its path of ids from the design down, or \"root\"", what);
const jointKey = text(MAX_ID_CHARS, "a joint, by its id or its name");
const component = (what: string) => text(MAX_ID_CHARS, `${what}, by id or name; "root" is the design itself`);
const matrix = (what: string) => array(number(), { min: 12, max: 12 }, `${what}: a row-major 3×4, a rotation and a translation in mm`);
const hold = optional(array(placement("a part"), { max: MAX_LISTED }, "parts that stay where they are for this call, as if grounded"));
const values = (what: string) => optional(array(object({ joint: jointKey, values: array(nullable(number()), { min: 1, max: 3 }, "as joint.list gives them, in that order: degrees and mm; null: free to follow") }), { max: MAX_LISTED }, what));
const KIND_WORDS = "rigid: nothing; revolute: turns about z; slider: slides along z; cylindrical: both; pin_slot: turns about z and slides along x; planar: slides along x and y and turns about z; ball: turns every way";
const limit = nullable(tuple([nullable(real("from")), nullable(real("to"))]), "[from, to], degrees or mm; null for an end that is open, or for no limit");
const moved = array(object({ occurrence: string("the placement's id"), name: string(), transform: matrix("where it stands now in its component"), moved_mm: number("how far its origin went"), turned_deg: number(), axis: optional(point3("the direction it turned about, in its component")) }), {}, "the placements that moved, each in every place its component stands in");
const freedom = (more: Record<string, never> = {}) => array(object({ occurrence: string(), name: string(), before: integer("ways it could go before: 6 for a part nothing holds, 0 for one that can't move"), after: integer("and now"), ...more }));

const side = (what: string) => object({
  occurrence: optional(placement("the part. Not needed where `on` names something that stands on one; \"root\", or a part that holds the other side's, is the component the joint is in, which never moves for it")),
  on: optional(targetOf("what the joint stands on, which it follows when the geometry changes: a flat face's middle and normal, a round face's or a circle's centre and axis, a straight edge's middle and direction, a sketch or a plane (its normal and X), an axis, a point")),
  frame: optional(object({ origin: optional(point3("default [0, 0, 0]")), z: point3("the joint's axis"), x: optional(point3("its first direction")) }, "a frame by its numbers, in the world, which stays where it is on the part")),
}, what);

export const jointCreate = defineCommand({
  id: JOINT_CREATE_COMMAND,
  effects: "mutating",
  runs: "entry",
  summary: "Joins two placed parts, so that one can only turn and slide on the other as the joint lets it; where they are, or with `bring` after one is brought to the other. With `joint` it changes one there is.",
  params: object({
    kind: optional(oneOf(JOINT_KINDS, `what may move. ${KIND_WORDS}. Needed for a new joint`)),
    a: optional(side("the first part, and the place of the joint on it: its frame's z is the joint's axis")),
    b: optional(side("the second part. With a place of its own it must meet a's, or be brought there; without one the joint is fixed on it where the parts are now")),
    z: optional(point3("the joint's axis, in the world, in place of what side a (else b) gives")),
    x: optional(point3("the direction a pin_slot slides along and a planar joint's first one, in the world; default side a's own")),
    limits: optional(array(limit, { min: 1, max: 3 }, "how far each of its values goes, in the order of `kind`: a new joint's values are 0 where the parts stand when it is made")),
    bring: optional(oneOf(["a", "b"], "the side to bring to the other, its part with it: two faces meet, two axes go the least way; what the joint leaves free stays as it is")),
    flip: optional(flag("with `bring`: the other way round. Default false")),
    name: optional(text(200, "its name; default its kind and a number")),
    joint: optional(text(MAX_ID_CHARS, "a joint there is, by id or name, to change: its kind, limits or name, or with `a` and `b` its place")),
  }),
  logged: object({ joints: array(anyObject("a joint (document.ts StoredJoint)"), { min: 1, max: MAX_LISTED }) }),
  result: openObject({
    ...mutation,
    joint: string("its id, which a rename keeps"),
    name: string(),
    kind: oneOf(JOINT_KINDS),
    component: string("the component whose placements it joins, by id: it holds wherever that one is placed"),
    values: array(number(), {}, "what its values are now, degrees and mm"),
    moved,
    freedom: freedom(),
    repeated: integer("how many of the component's joint equations say what others say already: more than before means this joint shares its work with others, as in a flat linkage"),
    replaced: flag(),
  }),
  supported: ["parts at any depth: the joint belongs to the deepest component that holds both, and moves that one's own placements", "faces and edges by {step, role}, found again after an edit", "loops", "one undo, with what `bring` moved"],
  rejected: ["two places that don't meet, without `bring`: the refusal says how far they are apart", "a face or an edge that no name leads to", "limits that leave out where the parts stand", "upstream's relations (parallel, point_on_line …), offsets, flips and expressions, and links between joints (gear, screw, cam)"],
  check: (p) => {
    const no = (at: string, expected: string, got: unknown) => badParams(JOINT_CREATE_COMMAND, at, expected, got);
    if (p.joint === undefined) for (const k of ["kind", "a", "b"] as const) if (p[k] === undefined) return no(`/${k}`, "given for a new joint (or `joint`, to change one there is)", undefined);
    if ((p.a === undefined) !== (p.b === undefined)) return no(p.a ? "/b" : "/a", "both sides, or neither to leave the joint where it is", undefined);
    for (const k of ["bring", "x", "z"] as const) if (p[k] !== undefined && !p.a) return no(`/${k}`, "absent without `a` and `b`", p[k]);
    if (p.flip !== undefined && !p.bring) return no("/flip", "absent without `bring`", p.flip);
    for (const [k, l] of (p.limits ?? []).entries()) if (l && l[0] !== null && l[1] !== null && !(l[0] <= l[1])) return no(`/limits/${k}`, "from, then to, which is not less", l);
    return null;
  },
});

export const jointRigidGroup = defineCommand({
  id: "joint.rigid_group",
  effects: "mutating",
  runs: "others",
  summary: "Holds placements of one component together as they stand: they move as one from now on.",
  params: object({ occurrences: array(placement("a placement"), { min: 2, max: MAX_LISTED }, "the placements, all in one component; the first is joined to each of the others") }),
  result: openObject({ ...mutation, component: string(), joints: array(object({ joint: string(), name: string(), a: string(), b: string() }), {}, "the rigid joints made"), already: array(string(), {}, "placements that were held to the others before"), freedom: freedom() }),
  supported: ["component.unlock, which releases them"],
  rejected: ["placements of different components: joint.create joins those"],
});

export const jointDelete = defineCommand({
  id: JOINT_DELETE_COMMAND,
  effects: "mutating",
  runs: "entry",
  summary: "Deletes joints. The parts stay where they are.",
  params: object({ joints: optional(array(jointKey, { min: 1, max: MAX_LISTED }, "the joints")), broken: optional(literal(true, "every joint that is broken, too: one whose part or face is gone")) }),
  logged: object({ joints: array(text(MAX_ID_CHARS), { min: 1, max: 100_000 }) }),
  result: openObject({ ...mutation, deleted: array(object({ joint: string(), name: string(), kind: string() })), left: integer("the joints there are still") }),
  check: (p) => (p.joints || p.broken ? null : badParams(JOINT_DELETE_COMMAND, "/joints", "the joints to delete, or `broken: true`", undefined)),
});

const gap = object({ mm: number(), deg: number() }, "how far its two frames are apart, in what the joint holds");
const sideRow = (what: string) => object({ occurrence: nullable(string(), "the placement it moves with; null: the component itself"), name: string(), path: array(string(), {}, "the occurrences from the joint's component down to what it stands on"), on: nullable(anyObject("what it stands on, as joint.create takes it"), "null: a frame fixed on the part") }, what);
const jointRow = object({
  joint: string("its id"),
  name: string(),
  kind: oneOf(JOINT_KINDS),
  component: string("the component whose placements it joins"),
  a: sideRow("side a"),
  b: sideRow("side b"),
  state: oneOf(["holds", "open", "broken"], "open: its parts stand where it does not hold or past its limits, as after an edit; broken: a part or what it stands on is gone"),
  why: optional(string("with open and broken")),
  gap: optional(gap),
  values: array(object({ name: string("turn, slide, slide_x or slide_y"), value: number("0 where the parts stood when the joint was made"), unit: oneOf(["deg", "mm"]), limits: nullable(array(nullable(number()), { min: 2, max: 2 })), at_limit: nullable(oneOf(["from", "to"])) })),
  limits: optional(array(nullable(array(nullable(number()), { min: 2, max: 2 })), {}, "of a broken joint, which has no values: the limits it keeps")),
  axis: optional(object({ origin: point3(), z: point3(), x: point3() }, "the joint's frame on side a, in its component's coordinates")),
});
export const jointList = defineCommand({
  id: "joint.list",
  effects: "read-only",
  summary: "The joints: what each joins, whether it holds where the parts stand now, its values and limits, and how many ways each part can still go.",
  params: object({
    component: optional(component("only joints of this component's placements")),
    joints: optional(array(jointKey, { min: 1, max: MAX_LISTED }, "only these")),
    occurrences: optional(array(text(200), { min: 1, max: MAX_LISTED }, "only joints at these placements, by id")),
    state: optional(oneOf(["holds", "open", "broken"], "only these")),
  }),
  result: object({
    revision: integer(),
    joints: array(jointRow),
    total: integer("all joints of the design"),
    parts: array(object({ component: string(), occurrence: string(), name: string(), free: integer("how many ways it can go where it stands: 6 for a part nothing holds. Limits are not counted"), held: nullable(oneOf(["grounded", "mirrored", "component"], "why it stays: a mirror follows its source; component: a rigid joint holds it to the component itself")), group: array(string(), {}, "the placements that rigid joints hold to it") }), {}, "the parts at these joints"),
    components: array(object({ component: string(), name: string(), free: integer("how many ways all its parts together can go"), repeated: integer("joint equations that say what others say already"), floating: array(array(string()), {}, "chains of parts joined to nothing that stays: each goes anywhere as one") })),
  }),
  supported: ["a design whose geometry changed since: the joints follow the faces they stand on, and the gap says by how much parts are off"],
  rejected: [`more than ${MAX_MOVING} parts that move at once, for what is free: -1`],
  read: (p, doc) => measured("joint.list", () => {
    const all = [...(doc.folded.joints?.values() ?? [])], nameOf = (c: string) => componentNameOf(doc.state, c);
    const no = (at: string, expected: string, got: unknown, candidates: readonly string[]) => fail(withContext(badParams("joint.list", at, expected, got), { candidates }));
    const wanted: (typeof all)[number][] = [];
    for (const [k, g] of (p.joints ?? []).entries()) { const j = all.find((x) => x.id === g) ?? all.find((x) => x.name === g); if (!j) return no(`/joints/${k}`, "a joint of the design, by id or name", g, all.map((x) => x.name)); wanted.push(j); }
    const of = p.component === undefined ? undefined : p.component === ROOT_COMPONENT || doc.state.components.has(p.component) ? p.component : [...doc.state.components.values()].find((c) => c.name === p.component)?.id;
    if (p.component !== undefined && of === undefined) return no("/component", "a component by id or name, or \"root\"", p.component, [ROOT_COMPONENT, ...[...doc.state.components.values()].map((c) => c.name)]);
    const s = jointScene(doc, all.length ? worldOf(doc) : { state: doc.state, bodies: new Map() }), now = jointsNow(s);
    const rows = now.filter((n) => (!p.joints || wanted.includes(n.joint)) && (of === undefined || n.joint.component === of) && (!p.occurrences || p.occurrences.some((o) => n.joint.a.path.includes(o) || n.joint.b.path.includes(o)))).map((n) => {
      const { joint: j, kind } = n, st = statusOf(s, n), ends = (x: typeof j.a) => ({ occurrence: x.path[0] ?? null, name: x.path.length ? occurrenceLabel(doc, x.path[0]!) : nameOf(j.component), path: [...x.path], on: x.ref ? { ...x.ref } : null });
      const at = "values" in st ? shown(kind, st.values) : [], limits = limitsOf(j), f = "frame" in n.a ? n.a.frame : null, pose = f && j.a.path.reduce<readonly number[] | null>((m, id) => { const o = doc.state.occurrences.get(id); return m && o ? mulMat(m, o.transform) : null; }, IDENTITY_MAT), w = f && pose ? mulMat(pose, f) : null;
      return {
        joint: j.id, name: j.name, kind, component: j.component, a: ends(j.a), b: ends(j.b), state: st.state,
        ...("why" in st ? { why: st.why } : {}),
        ...(st.state === "open" ? { gap: { mm: st.gap.mm, deg: st.gap.rad / DEG } } : {}),
        values: at.map((value, i) => { const l = limits[i], v = st as { values: readonly number[] }; return { name: VALUES[kind][i]!.name, value, unit: VALUES[kind][i]!.kind === "angle" ? "deg" as const : "mm" as const, limits: j.limits?.[i] ? [...j.limits[i]!] : null, at_limit: l && l[0] !== null && v.values[i]! <= l[0] + 1e-6 ? "from" as const : l && l[1] !== null && v.values[i]! >= l[1] - 1e-6 ? "to" as const : null }; }),
        ...(st.state === "broken" && j.limits ? { limits: j.limits.map((l) => (l ? [...l] : null)) } : {}),
        ...(w ? { axis: { origin: [w[3]!, w[7]!, w[11]!] as const, z: [w[2]!, w[6]!, w[10]!] as const, x: [w[0]!, w[4]!, w[8]!] as const } } : {}),
      };
    }).filter((r) => p.state === undefined || r.state === p.state);
    const at = new Set(rows.flatMap((r) => [r.a.occurrence, r.b.occurrence])), components = [...new Set(rows.map((r) => r.component))], parts: { component: string; occurrence: string; name: string; free: number; held: "grounded" | "mirrored" | "component" | null; group: string[] }[] = [], sums: { component: string; name: string; free: number; repeated: number; floating: string[][] }[] = [];
    for (const c of components) {
      const a = assemblyOf(s, c, now), many = a.m.held.filter((x) => !x).length > MAX_MOVING, f = many ? null : freedoms(a.m);
      for (const id of placedIn(s, c)) {
        const g = a.group.get(id);
        if (!g || !at.has(id)) continue;
        const own = heldWhy(doc, id, new Set());
        parts.push({ component: c, occurrence: id, name: occurrenceLabel(doc, id), free: g.body < 0 ? 0 : f ? f.each[g.body]! : -1, held: own === "held" ? null : (own ?? (g.body < 0 ? "component" : null)), group: [...a.group].filter(([o, x]) => o !== id && x.body === g.body).map(([o]) => o) });
      }
      sums.push({ component: c, name: nameOf(c), free: f ? f.all : -1, repeated: f ? f.repeated : -1, floating: floating(a).map((chain) => chain.flatMap((k) => a.members[k]!)) });
    }
    return ok({ revision: doc.revision, joints: rows, total: all.length, parts, components: sums });
  }),
});

const unsolved = array(object({ joint: string(), name: string(), state: oneOf(["open", "broken"]), why: string(), gap: optional(gap) }), {}, "joints that are left out because they are broken");
export const jointSolve = defineCommand({
  id: "joint.solve",
  effects: "mutating",
  runs: "others",
  summary: "Places the parts so that their joints hold, by the shortest way from where they are, and with the joint values asked for: after an edit moved a face a joint stands on, or to drive a joint.",
  params: object({
    component: optional(component("only the joints of this component; default all, the deepest first")),
    values: values("values that joints are to have; the others follow. An angle goes the short way to its value"),
    hold,
  }),
  result: openObject({
    ...mutation,
    moved,
    stayed: array(object({ occurrence: string(), name: string() }), {}, "the parts that stood still for a chain that is joined to nothing grounded"),
    joints: array(object({ joint: string(), name: string(), state: string(), values: array(number()) })),
    unsolved,
  }),
  supported: ["loops", "limits", "all or nothing, and one undo", "what stands already changes nothing"],
  rejected: ["values that the joints can't all have: the refusal names those that stay open", `more than ${MAX_MOVING} parts that move at once`],
});

const point = (what: string) => point3(`${what}, in the world, mm`);
export const occurrenceDrag = defineCommand({
  id: "occurrence.drag",
  effects: "mutating",
  runs: "others",
  summary: "Moves a placed part toward where it is asked to go as far as its joints, their limits and the grounded parts let it, with what hangs on it, and says what it did, what was left and what held it.",
  params: object({
    occurrence: placement("the part; its path where what it is in stands in several places"),
    at: optional(point("a point on the part, for `to`")),
    to: optional(point("where that point is to go; the part may turn on the way there")),
    along: optional(point3("with `to`: a direction in the world; the point may end anywhere on the line through `to` that runs this way, as what a view from there shows at one spot")),
    translate: optional(point3("instead: how far the whole part is to go, without turning, mm in the world")),
    rotate: optional(object({ origin: point("a point of the line"), axis: point3("its direction"), angle: real("degrees, right-handed; more than a full turn is one") }, "instead: a turn about a line of the world")),
    hold,
    exact: optional(flag("true: refuse, and move nothing, where the part can't get there; default false: go as near as it can")),
    from: optional(array(object({ occurrence: placement("a placement of its chain"), transform: matrix("where it stands in its component") }), { max: MAX_LISTED }, "with `at` and `to`: where the drag goes on from, as an earlier answer's `moved` gives it, for a part led along a way point by point; its joints hold there. `at` stays the point as the design has it, and `moved` counts from the design")),
  }),
  result: openObject({
    ...mutation,
    occurrence: string(),
    name: string(),
    reached: flag("whether it is where it was asked to go"),
    moved,
    actual: openObject({ moved_mm: number(), turned_deg: number(), axis: optional(point3()), point: optional(point3("where the point given is now")) }, "what the part itself did, in the world"),
    left: object({ mm: number("how far the point, or the part's origin, is from where it was to go"), deg: number("and how much of a turn is missing; 0 with `to`") }),
    held_by: array(object({ joint: string(), name: string(), kind: string(), limit: nullable(object({ value: string(), at: number(), limits: array(nullable(number())) }), "the value whose end it stands at, where that is why") }), {}, "where it was not reached: the joints that keep it from going on, the strongest first"),
    fixed: array(object({ occurrence: string(), name: string(), why: string("grounded, mirrored or held") }), {}, "the parts of its chain that stay"),
    from: optional(integer("how many placements it went on from elsewhere")),
    as_one: flag("true: its chain is joined to nothing that stays, and went as one, as it was"),
    also_moves: array(array(string()), {}, "further placements of the component it is in, where it moved as well"),
  }),
  supported: ["a part without joints, which goes all the way", "a mechanism with loops: each step on the way is a place where every joint holds", "`hold` for a part of a free chain that is to stay, so that the rest turns about it", "one undo for all that moved", "a way of many points as one change: each tried with `from` the one before, and the last one made (edit.try tries without changing anything)"],
  rejected: ["a grounded part, and one that rigid joints hold to one", "a chain with an open or broken joint: joint.solve first", "collisions, which it does not look at: inspect.interference does", `more than ${MAX_MOVING} parts that move at once`],
  check: (p) => {
    const ways = [p.at !== undefined || p.to !== undefined, p.translate !== undefined, p.rotate !== undefined].filter(Boolean).length;
    if (ways !== 1) return badParams("occurrence.drag", "/", "one way to say where it goes: `at` and `to`, `translate`, or `rotate`", Object.keys(p));
    if ((p.at === undefined) !== (p.to === undefined)) return badParams("occurrence.drag", p.at ? "/to" : "/at", "given with the other: the point of the part, and where it goes", undefined);
    if (p.along && !p.at) return badParams("occurrence.drag", "/along", "absent: only a point (`at` and `to`) is led to a line", p.along);
    if (p.from && !p.at) return badParams("occurrence.drag", "/from", "absent: only a drag of a point (`at` and `to`) goes on from an earlier one", p.from);
    return p.rotate && Math.abs(p.rotate.angle) > 3600 ? badParams("occurrence.drag", "/rotate/angle", "at most ten turns", p.rotate.angle) : null;
  },
});

export const componentUnlock = defineCommand({
  id: "component.unlock",
  effects: "mutating",
  runs: "others",
  summary: "Releases rigid joints between a component's placements, so that its parts move one by one again; says what each part can do then, in which placements. All other joints stay.",
  params: object({
    component: component("the component whose contents are to be released"),
    joints: optional(array(jointKey, { min: 1, max: MAX_LISTED }, "these rigid joints alone")),
    occurrences: optional(array(placement("a placement in it"), { min: 1, max: MAX_LISTED }, "the rigid joints at these placements alone; default, with no `joints` either, all of the component")),
  }),
  result: openObject({
    ...mutation,
    component: string(),
    released: array(object({ joint: string(), name: string(), a: nullable(string()), b: nullable(string()) })),
    kept: array(object({ joint: string(), name: string(), kind: string() }), {}, "the component's joints that stay"),
    freedom: array(object({ occurrence: string(), name: string(), before: integer(), after: integer("ways it can go now: 6 for a part nothing holds"), instances: array(array(string()), {}, "every place where it stands, as occurrence paths") }), {}, "the parts whose freedom changed"),
  }),
  supported: ["the parts stay where they are", "one undo"],
  rejected: ["joints that are not rigid: joint.delete", "rigid joints further down: name the component they are in"],
});

const transforms = array(object({ occurrence: placement("a placement in it"), transform: matrix("where it is to stand in the component") }), { max: MAX_LISTED }, "where placements are to stand; the others follow their joints, or stay");
export const componentCapturePosition = defineCommand({
  id: POSITION_CAPTURE_COMMAND,
  effects: "mutating",
  runs: "entry",
  summary: "Keeps a pose of a component's placements under a name: as they stand, or from the transforms and joint values given, once all joints are seen to hold in it.",
  params: object({
    name: text(200, "the pose's name, its component's own"),
    component: optional(component("the component whose own placements it is of; default the design")),
    placements: optional(transforms),
    values: values("values joints are to have in it"),
    hold,
    apply: optional(flag("true: put the parts there as well; default false: the parts stay where they are")),
    replace: optional(flag("true: in place of the pose of that name; default false, which refuses it")),
  }),
  logged: object({ name: text(200), component: text(MAX_ID_CHARS), placements: record(array(number(), { min: 12, max: 12 }), 100_000), joints: record(array(number(), { max: 3 }), 100_000) }),
  result: openObject({
    ...mutation,
    position: string("its name"),
    component: string(),
    moved: describeMoved("the placements that stand elsewhere in it than now"),
    applied: flag("whether the parts stand in it now"),
    values: array(object({ joint: string(), name: string(), values: array(number()) }), {}, "what every joint has in it"),
    placements: integer("how many placements it says the place of"),
    replaced: flag(),
  }),
  supported: ["the same pose again after the design was closed and opened: it is kept as numbers, not worked out anew", "a pose that is worked out and not applied"],
  rejected: ["transforms and values that the joints can't all have: nothing is kept, and the refusal names what stays open", "another place for a grounded part", "poses deeper down: each component keeps its own"],
});
function describeMoved(what: string) { return array(object({ occurrence: string(), name: string(), transform: matrix("where it stands in the pose"), moved_mm: number(), turned_deg: number(), axis: optional(point3()) }), {}, what); }

const poseKey = { name: text(200, "the pose's name"), component: optional(component("the component it is of; default the design")) };
export const componentApplyPosition = defineCommand({
  id: "component.apply_position",
  own: true,
  effects: "mutating",
  runs: "others",
  summary: "Puts a component's placements, or some of them, where a kept pose has them.",
  params: object({ ...poseKey, occurrences: optional(array(text(200), { min: 1, max: MAX_LISTED }, "these of its placements alone, by id or name (\"Bracket:2\"); the others stay where they are, but a mirror goes along with the one it mirrors. Default: all of them")) }),
  result: openObject({ ...mutation, position: string(), component: string(), moved, unknown: array(string(), {}, "placements made since, which the pose says nothing of: they stay") }),
  supported: ["one undo", "a pose the design stands in already, which changes nothing"],
  rejected: ["a pose that no longer fits, as component.positions says: a part is gone or grounded elsewhere, or a joint does not hold in it", "some of the placements where that would open a joint to one that stays"],
});

export const componentDeletePosition = defineCommand({
  id: POSITION_DELETE_COMMAND,
  own: true,
  effects: "mutating",
  runs: "entry",
  summary: "Deletes a kept pose. The parts stay where they are.",
  params: object(poseKey),
  logged: object({ name: text(200), component: text(MAX_ID_CHARS) }),
  result: openObject({ ...mutation, deleted: string(), component: string(), left: array(object({ name: string(), component: string() })) }),
});

export const componentPositions = defineCommand({
  id: "component.positions",
  own: true,
  effects: "read-only",
  summary: "The kept poses, each checked against the design as it is now: whether its parts are there and its joints hold in it, and whether the design stands in it.",
  params: object({ component: optional(component("only those of this component")) }),
  result: object({
    revision: integer(),
    positions: array(object({
      name: string(),
      component: string(),
      captured_at_revision: integer(),
      intent: string("why, as the call that kept it said"),
      status: oneOf(["valid", "stale"], "stale: it no longer fits, and component.apply_position refuses it"),
      why: array(string(), {}, "what no longer fits"),
      stands: flag("whether the parts stand in it now"),
      placements: array(object({ occurrence: string(), name: string(), transform: matrix("its place in the pose") })),
      values: array(object({ joint: string(), name: string(), values: array(number()) })),
      unknown: array(string(), {}, "placements made since"),
    })),
  }),
  read: (p, doc) => measured("component.positions", () => {
    const all = [...(doc.folded.positions?.values() ?? [])], of = p.component === undefined || p.component === ROOT_COMPONENT || doc.state.components.has(p.component) ? p.component : [...doc.state.components.values()].find((c) => c.name === p.component)?.id;
    if (p.component !== undefined && of === undefined) return fail(withContext(badParams("component.positions", "/component", "a component by id or name, or \"root\"", p.component), { candidates: [ROOT_COMPONENT, ...[...doc.state.components.values()].map((c) => c.name)] }));
    const s = jointScene(doc, doc.folded.joints?.size ? worldOf(doc) : { state: doc.state, bodies: new Map() });
    return ok({ revision: doc.revision, positions: all.filter((v) => of === undefined || v.component === of).map((v) => {
      const now = positionNow(s, v);
      return { name: v.name, component: v.component, captured_at_revision: v.revision, intent: v.intent, status: now.status, why: [...now.why], stands: now.stands, placements: Object.entries(v.placements).map(([o, m]) => ({ occurrence: o, name: occurrenceLabel(doc, o), transform: [...m] })), values: Object.entries(v.joints).map(([j, x]) => ({ joint: j, name: doc.folded.joints?.get(j)?.name ?? j, values: [...x] })), unknown: [...now.unknown] };
    }) });
  }),
});
