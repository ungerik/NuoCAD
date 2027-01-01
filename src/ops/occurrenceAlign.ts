// What occurrence.align reads before it moves anything: the placements a call chooses, and where its two sides are in the
// world. Ported from solidcraft at ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under MIT; see
// NOTICE and ATTRIBUTION.md): crates/engine/src/cmd/component_align.rs (resolve_paths, world_pick). The motion itself is
// align.ts's, which solid.align uses too.

import { toWorld } from "../geom/frame.js";
import { applyPoint, IDENTITY_MAT, type Mat34 } from "../geom/placement.js";
import { dot, unit } from "../geom/vec3.js";
import type { Vec3 } from "../kernel/types.js";
import { ROOT_COMPONENT } from "../log/document.js";
import { pointById, resolvePoint } from "../sketch/model.js";
import { placedSide, type AlignSide } from "./align.js";
import { parseMirrorPlane } from "./bodyMotion.js";
import { PLANE_WORDS } from "./bodySteps.js";
import { badParams, type ErrorBase } from "./errors.js";
import { centreOf, edgeRows, faceRows, findEntity, worldOf, type Named, type World } from "./entities.js";
import { componentNameOf, componentWorld, pathWorld, samePath } from "./occurrences.js";
import { sketchOf, type ReadContext } from "./registry.js";
import { resolveFrame } from "./sketchplane.js";
import type { WorldBody } from "./worldBodies.js";

type Path = readonly string[];
type Doc = Pick<ReadContext, "state" | "folded" | "replayer" | "activeComponent">;
type Fail = { readonly error: ErrorBase };

const startsWith = (path: Path, head: Path) => path.length >= head.length && head.every((x, k) => path[k] === x);

/** The placements chosen, each once, without those another chosen one carries along; or null where two of them are one
 *  shared child, which can't be moved two ways at once. */
export function chosenPlacements(given: readonly Path[]): readonly Path[] | null {
  const once = given.filter((p, k) => given.findIndex((q) => samePath(p, q)) === k);
  const kept = once.filter((p) => !once.some((q) => q.length < p.length && startsWith(p, q)));
  return kept.some((p, k) => kept.some((q, j) => j < k && q.at(-1) === p.at(-1))) ? null : kept;
}

interface Side {
  readonly vertex?: { readonly step: string; readonly role: string };
  readonly edge?: Named;
  readonly face?: Named;
  readonly on?: string;
  readonly middle?: boolean;
  readonly plane?: unknown;
  readonly sketch?: string;
  readonly point?: string;
  readonly curve?: string;
  readonly frame?: { readonly origin?: Vec3; readonly z: Vec3; readonly x?: Vec3 };
  readonly path?: Path;
  readonly x?: Vec3;
}

/** One side of an occurrence.align where it is in the world. `moving`: the placements that move, which the from side is
 *  looked for on first, and the to side must not be on. */
export function worldSide(doc: Doc, id: string, key: "from" | "to", value: unknown, moving: readonly Path[], coaxial: boolean): AlignSide | Fail {
  const { state } = doc, pointer = `/${key}`;
  const no = (at: string, expected: string, got: unknown = value): Fail => ({ error: badParams(id, `${pointer}${at}`, expected, got) });
  if (value === "origin") return { at: [0, 0, 0], way: null };
  if (Array.isArray(value)) return { at: value as unknown as Vec3, way: null };
  const s = value as Side, x = s.x ? { x: s.x } : {};
  const moves = (path: Path) => moving.some((m) => startsWith(path, m));
  const stays = (path: Path): Fail | null => (key === "to" && moves(path) ? no("", "a target on what stays: this one is on a placement that moves") : null);
  /** Where component `c` stands by the side's `path`, or by its first placement. */
  const standing = (c: string): { world: Mat34; path: Path } | Fail => {
    if (s.path) {
      const at = pathWorld(state.occurrences, c, s.path);
      return "error" in at ? no("/path", at.error, s.path) : { world: at.world, path: s.path };
    }
    if (c === ROOT_COMPONENT) return { world: IDENTITY_MAT, path: [] };
    const path: string[] = [];
    for (let k = c; k !== ROOT_COMPONENT; ) {
      const o = [...state.occurrences.values()].find((p) => p.component === k);
      if (!o || path.length > 64) return no("", `a part that is placed: ${componentNameOf(state, c)} is placed nowhere`);
      path.unshift(o.id);
      k = o.parent;
    }
    return { world: componentWorld(state.occurrences, c), path };
  };
  const placed = (c: string, side: AlignSide): AlignSide | Fail => {
    const at = standing(c);
    if ("error" in at) return at;
    return stays(at.path) ?? { ...placedSide(at.world, side), ...x };
  };

  if (s.frame) {
    const own: AlignSide = { at: s.frame.origin ?? [0, 0, 0], way: s.frame.z, round: true, ...(s.frame.x ? { x: s.frame.x } : {}) };
    if (!s.path) return own;
    const o = state.occurrences.get(s.path.at(-1)!);
    return o ? placed(o.component, own) : no("/path", `a placement of the design: no occurrence ${s.path.at(-1)}`, s.path);
  }
  if (s.plane !== undefined) {
    const numbers = resolveFrame(s.plane), read = parseMirrorPlane(s.plane);
    if (numbers) {
      const own: AlignSide = { at: numbers.origin, way: numbers.normal, flat: true, x: numbers.xDir };
      // XY, XZ and YZ of a placement are its component's; a plane by its numbers is the world's.
      if (!s.path || typeof s.plane !== "string") return { ...own, ...x };
      const o = state.occurrences.get(s.path.at(-1)!);
      return o ? placed(o.component, own) : no("/path", `a placement of the design: no occurrence ${s.path.at(-1)}`, s.path);
    }
    if (read && "normal" in read) return { at: read.origin, way: unit(read.normal), flat: true, ...x };
    const within = s.path ? state.occurrences.get(s.path.at(-1)!)?.component : undefined, name = String(s.plane);
    const all = [...state.planes.values()], like = all.filter((p) => p.name === name);
    const plane = state.planes.get(name) ?? like.find((p) => p.component === (within ?? doc.activeComponent)) ?? (like.length === 1 ? like[0] : undefined);
    if (!plane) return no("/plane", like.length ? `a plane by its step id: ${like.length} are named so (${like.map((p) => p.stepId).join(", ")})` : `${PLANE_WORDS}; the construction planes: ${all.map((p) => `${p.name} (${p.stepId})`).join(", ") || "none yet"}`, s.plane);
    return placed(plane.component, { at: plane.frame.origin, way: plane.frame.normal, flat: true, x: plane.frame.xDir });
  }
  if (s.sketch !== undefined) {
    const within = s.path ? state.occurrences.get(s.path.at(-1)!)?.component : undefined;
    const sketch = state.sketches.get(sketchOf({ ...doc, activeComponent: within ?? doc.activeComponent }, s.sketch) ?? "");
    if (!sketch) return no("/sketch", "a sketch on the path: its sketch.create step id or its name", s.sketch);
    const m = sketch.model, curve = m.curves.find((c) => c.id === s.curve);
    if (s.curve !== undefined && !curve) return no("/curve", `a curve of the sketch (${m.curves.map((c) => c.id).slice(0, 20).join(", ")})`, s.curve);
    if (curve && !("center" in curve)) return no("/curve", "a circle, an arc or an ellipse", s.curve);
    const at = curve && "center" in curve ? curve.center : resolvePoint(m, s.point!);
    if (at === null) return no("/point", `a point of the sketch (${m.points.map((p) => p.id).slice(0, 20).join(", ")})`, s.point);
    return placed(sketch.component, { at: toWorld(sketch.frame, pointById(m, at).pos), way: sketch.frame.normal, round: true, x: sketch.frame.xDir });
  }

  // A corner, an edge or a face: of the placed bodies that have it, one that moves for `from`, one that stays for `to`.
  const all = worldOf(doc as ReadContext);
  if (s.on !== undefined && !all.bodies.has(s.on)) return no("/on", `a body as the reads name it (${[...all.bodies.keys()].slice(0, 20).join(", ")})`, s.on);
  const order = [...all.bodies].sort(([, a], [, b]) => Number(moves(b.path) === (key === "from")) - Number(moves(a.path) === (key === "from")));
  const world: World = { ...all, bodies: new Map(order) };
  const found = s.vertex ? cornerOn(doc, world, s.vertex, s.on) : entityOn(doc, world, id, s, pointer, coaxial);
  if ("error" in found) return found;
  if ("missing" in found) return no("/vertex", `a corner as its step names it now: ${found.missing}`, s.vertex);
  return stays(found.body.path) ?? { ...found.side, ...x };
}

type Found = { readonly body: WorldBody; readonly side: AlignSide };

/** The corner a step named, on the first of the bodies that still has it. */
function cornerOn(doc: Doc, world: World, ref: { readonly step: string; readonly role: string }, on: string | undefined): Found | { readonly missing: string } {
  const parts = world.state.parts.get(ref.step) ?? [];
  for (const b of on === undefined ? world.bodies.values() : [world.bodies.get(on)!]) {
    const part = parts.find((p) => p.maker === b.maker);
    const corner = part && doc.replayer.partAt(part, world.state.motions).topology.vertices?.find((v) => v.role === ref.role);
    if (!corner) continue;
    const near = doc.replayer.ask({ op: "topology", body: b.own }).vertices?.some((v) => v.point.every((c, k) => Math.abs(c - corner.point[k]!) <= 1e-6));
    if (near) return { body: b, side: { at: applyPoint(b.world, corner.point), way: null } };
  }
  return { missing: parts.length ? "no placed body has it" : "that step made or changed no body" };
}

function entityOn(doc: Doc, world: World, id: string, s: Side, pointer: string, coaxial: boolean): Found | Fail {
  const kind = s.face ? "face" as const : "edge" as const, n = (s.face ?? s.edge)!;
  const at = findEntity(doc as ReadContext, world, id, kind, n, `${pointer}/${kind}`, s.on);
  if ("error" in at) return at;
  const body = world.bodies.get(at.body)!;
  const no = (expected: string): Fail => ({ error: badParams(id, `${pointer}/${kind}`, expected, n) });
  const faces = faceRows(doc, world, at.body);
  if (kind === "face") {
    const form = faces[at.index]!.form, topology = doc.replayer.ask({ op: "topology", body: body.own }).faces.find((f) => f.index === at.index);
    const middle = topology ? centreOf(body, topology.center) : form.at;
    if (form.kind === "plane") return { body, side: { at: middle as Vec3, way: unit(form.normal as Vec3), flat: s.middle !== true } };
    if (!form.axis) return no("a flat face, or with `coaxial` a cylinder's or a cone's: that one is neither flat nor round");
    return coaxial ? { body, side: { at: form.axis.origin as Vec3, way: unit(form.axis.direction as Vec3), round: true } } : no("a flat face: name that one's round edge, or give coaxial: true to use its axis");
  }
  const shape = edgeRows(doc, world, at.body).find((e) => e.index === at.index)!.shape;
  if (shape.kind !== "circle" || !shape.axis) return { body, side: { at: shape.mid as Vec3, way: null } };
  const axis = unit(shape.axis.direction as Vec3);
  // It faces as the flat face it is the rim of does.
  const rim = shape.faces.map((k) => faces[k]?.form).find((f) => f?.kind === "plane" && Math.abs(dot(unit(f.normal as Vec3), axis)) > 1 - 1e-9);
  return rim ? { body, side: { at: shape.axis.origin as Vec3, way: unit(rim.normal as Vec3), round: true } } : no("a round edge of a flat face: that one lies between two curved faces and faces out of its body neither way");
}
