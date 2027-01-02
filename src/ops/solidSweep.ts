// What a solid passes through as it is carried along (its swept volume), for solid.solid_sweep: slid, turned, screwed about
// an axis, or taken along a path without turning. Upstream: crates/engine/src/cmd/solid_sweep.rs and
// crates/doc/src/eval_solid_sweep.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under MIT; see
// NOTICE and ATTRIBUTION.md), whose kernel's own sweep (swept_volume) is not published: what is here is NuoCAD's.
//
// A slide and a turn are the kernel's carryBody. A path is a chain of them: a ball, and a solid of revolution upright along
// a path square to its axis, look the same however they turn about themselves, so carrying one round an arc is turning it
// about the arc's axis. A screw is put together here. Every point a body passes over goes in through a face that leads and
// out through one that trails, so what the body passes through is the body where it starts, the body where it ends, and what
// its flat faces sweep that no part of the motion runs along, wherever each point crosses one of those; that it does is
// checked on the result.

import { applyDir, applyPoint, mulMat, rotationMat, translationMat, type Mat34 } from "../geom/placement.js";
import { add, cross, dot, scale, sub, unit } from "../geom/vec3.js";
import type { Kernel } from "../kernel/kernel.js";
import type { BodyMotion } from "../kernel/generated/api.js";
import { KernelFailure, type Body, type Frame, type ProfileLoop, type ProfileSegment, type SpacePiece, type Topology, type Vec2, type Vec3 } from "../kernel/types.js";
import { rolesThrough } from "./bodyMotion.js";
import { roleParts } from "./roles.js";
import { pieceEnd, piecePoint, pieceStart, pieceTangent } from "../kernel/spacePath.js";

interface Solid {
  readonly body: Body;
  readonly topology: Topology;
}
interface AxisLine {
  readonly origin: Vec3;
  readonly direction: Vec3;
}
/** How a tool is carried. Angles are in degrees, right-handed about the axis, a negative one the other way. */
export type SweepMotion =
  | { readonly kind: "path"; readonly pieces: readonly SpacePiece[] }
  | { readonly kind: "slide"; readonly along: Vec3 }
  | { readonly kind: "turn"; readonly axis: AxisLine; readonly angle: number }
  | { readonly kind: "screw"; readonly axis: AxisLine; readonly angle: number; readonly pitch: number };

const refuse = (why: string, what: string) => new KernelFailure("sweep", why, what);

/** Everything `tool` passes through as it is carried by `motion`. Its faces keep their roles where it starts; `end:<role>` is
 *  such a face where the way ends, `swept:<role>` what its border sweeps. Along a path of several curves each role stands
 *  behind the curve it was carried along (`l1.swept:side`). */
export function sweptSolid(kernel: Kernel, tool: Solid, motion: SweepMotion): Solid {
  switch (motion.kind) {
    case "slide": return carried(kernel, tool, motion);
    case "turn": {
      const { axis, angle } = forward(motion);
      return carried(kernel, tool, { kind: "turn", axis, angle: Math.min(angle, 360) });
    }
    case "screw": return screwed(kernel, tool, forward(motion));
    case "path": return along(kernel, tool, motion.pieces);
  }
}

/** A body slid or turned, and seen to hold the body all the way: OCCT may answer with a sound solid that lacks a part. */
function carried(kernel: Kernel, tool: Solid, by: BodyMotion): Solid {
  const made = kernel.take({ op: "carryBody", source: tool, by });
  const skin = kernel.take({ op: "sampleFaces", body: tool.body, faces: "all", across: 3 }).flat().map((s) => s.at);
  const at = (s: number): Mat34 => (by.kind === "slide" ? translationMat(scale(by.along, s)) : rotationMat(by.axis.direction, (by.angle * s * Math.PI) / 180, by.axis.origin)!);
  const points = [0, 0.25, 0.5, 0.75, 1].map(at).flatMap((m) => skin.map((p) => applyPoint(m, p)));
  if (kernel.take({ op: "signedDistances", body: made.body, points }).some((d) => d.distance > LOST_MM)) throw refuse("the parts of the way could not be joined into one solid", by.kind === "slide" ? "a slide" : "a turn");
  return made;
}

/** A motion with its angle above 0: a negative one is the same about the axis the other way, a screw's rise too. */
function forward<M extends { readonly axis: AxisLine; readonly angle: number }>(m: M): M {
  const direction = unit(m.axis.direction);
  return { ...m, axis: { origin: m.axis.origin, direction: m.angle < 0 ? scale(direction, -1) : direction }, angle: Math.abs(m.angle) };
}

const named = (t: Topology, name: (role: string) => string): Topology => rolesThrough(t, (role) => roleParts(role).map(name).join("|"));
const roles = (t: Topology): string[] => {
  const out: string[] = [];
  for (const f of t.faces) out[f.index] = f.role;
  return out;
};

/** Solids that touch or overlap, made one: all at once, or one after another where OCCT loses a part of them that way. */
function joined(kernel: Kernel, parts: readonly Solid[], what: string): Solid {
  if (parts.length === 1) return parts[0]!;
  const volume = (body: Body) => kernel.take({ op: "measure", body }).volume_mm3 ?? 0;
  const most = parts.reduce((sum, p) => sum + volume(p.body), 0);
  const skins = parts.map((p) => kernel.take({ op: "sampleFaces", body: p.body, faces: "all", across: 3 }).flat().map((s) => s.at));
  // OCCT may answer with a sound solid that lacks one of the parts: each of them has to lie in what comes out.
  const whole = (body: Body, of: readonly Vec3[][]) => volume(body) <= most * (1 + 1e-6) && kernel.take({ op: "signedDistances", body, points: of.flat() }).every((d) => d.distance < LOST_MM);
  const join = (target: Solid, tools: readonly Solid[], skin: readonly Vec3[][]): Solid | null => {
    const made = kernel.take({ op: "boolean", operation: "join", target: { body: target.body, faceRoles: roles(target.topology) }, tools: tools.map(({ body, topology }) => ({ body, faceRoles: roles(topology) })) });
    return made.body && made.pieces === 1 && whole(made.body, skin) ? { body: made.body, topology: made.topology } : null;
  };
  const apart = (order: readonly number[]): Solid | null => {
    let now = parts[order[0]!]!, left = order.slice(1);
    const taken = [skins[order[0]!]!];
    while (left.length) {
      const next = left.find((k) => {
        const made = join(now, [parts[k]!], [...taken, skins[k]!]);
        if (made) now = made;
        return made !== null;
      });
      if (next === undefined) return null;
      taken.push(skins[next]!);
      left = left.filter((k) => k !== next);
    }
    return now;
  };
  const order = parts.map((_, k) => k), made = join(parts[0]!, parts.slice(1), skins) ?? apart(order) ?? apart([...order].reverse());
  if (!made) throw refuse("the parts of the way could not be joined into one solid", what);
  return made;
}

/** How far outside a joined solid a point of one of its parts may lie. */
const LOST_MM = 1e-3;

// ---- Along a path ----

/** `tool` carried so that its points follow `pieces` from where it stands, without turning. */
function along(kernel: Kernel, tool: Solid, pieces: readonly SpacePiece[]): Solid {
  const label = (i: number) => (pieces.length === 1 ? "" : `${pieces[i]!.curveId}${pieces.some((p, k) => k < i && p.curveId === pieces[i]!.curveId) ? `-${i + 1}` : ""}.`);
  const start = pieceStart(pieces[0]!), ball = ballOf(kernel, tool.body);
  if (ball) return ballAlong(kernel, tool, ball, pieces, label);
  let now: Solid | null = null;
  for (const [i, piece] of pieces.entries()) {
    const off = sub(pieceStart(piece), start);
    const here: Solid = Math.hypot(...off) < 1e-9 ? tool : placed(kernel, tool, translationMat(off));
    const part = alongPiece(kernel, here, piece), mine = { body: part.body, topology: named(part.topology, (r) => `${label(i)}${r}`) };
    now = now ? joined(kernel, [now, mine], `${pieces.length} curves`) : mine;
  }
  return now!;
}

function alongPiece(kernel: Kernel, tool: Solid, piece: SpacePiece): Solid {
  if (piece.kind === "line") return carried(kernel, tool, { kind: "slide", along: sub(piece.to, piece.from) });
  if (piece.kind === "bezier") throw refuse(`along curve ${piece.curveId}, which is no line or arc, goes a ball alone`, `curve ${piece.curveId}`);
  const normal = cross(piece.x, piece.y), turn = piece.end - piece.start, spin = spinPoint(kernel, tool.body, normal);
  if (!spin) throw refuse(`along an arc goes a ball, or a solid of revolution whose axis stands square to the arc's plane: the tool is neither for curve ${piece.curveId}`, `curve ${piece.curveId}`);
  // The tool's own middle follows the same arc, so it turns about the arc's centre moved as far as that is from the path.
  const origin = add(piece.center, sub(spin, pieceStart(piece)));
  return carried(kernel, tool, { kind: "turn", axis: { origin, direction: turn < 0 ? scale(normal, -1) : normal }, angle: Math.min(Math.abs(turn), 360) });
}

interface Ball {
  readonly center: Vec3;
  readonly radius: number;
}

/** A ball along a path: round tubes along the stretches that run smoothly on, and the ball where a stretch begins and ends. */
function ballAlong(kernel: Kernel, tool: Solid, { center, radius }: Ball, pieces: readonly SpacePiece[], label: (i: number) => string): Solid {
  const off = sub(center, pieceStart(pieces[0]!)), what = `a ball along ${pieces.length} curve${pieces.length === 1 ? "" : "s"}`;
  const way = pieces.map((p) => movedPiece(p, off)), closed = Math.hypot(...sub(pieceEnd(way.at(-1)!), center)) < 1e-6;
  const bends = (p: SpacePiece) => p.kind === "arc" && p.radius <= radius * (1 + 1e-9);
  const smooth = (a: SpacePiece, b: SpacePiece) => dot(unit(pieceTangent(a, 1)), unit(pieceTangent(b, 0))) > 1 - 1e-9;
  const stretches: number[][] = [];
  for (const [i, p] of way.entries()) {
    const last = stretches.at(-1), before = last && way[last.at(-1)!]!;
    if (last && before && !bends(before) && !bends(p) && smooth(before, p)) last.push(i);
    else stretches.push([i]);
  }
  const tube = (run: readonly number[]): Solid[] => {
    const own = run.map((i) => way[i]!), one = own[0]!;
    if (bends(one)) return tightBend(kernel, one as SpacePiece & { kind: "arc" }, radius, (r) => `${label(run[0]!)}${r}`);
    const at = pieceStart(one), section = { frame: squareFrame(at, unit(pieceTangent(one, 0))), outer: disc(radius, "swept"), holes: [], wallRole: { before: "", after: "" } };
    const path = { pieces: own }, flaws = kernel.take({ op: "checkSweep", section, path, orientation: "perpendicular" });
    // A stretch whose tube runs into itself is made curve by curve.
    if (run.length > 1 && (flaws.bend || flaws.intoItself)) return run.flatMap((i) => tube([i]));
    const made = kernel.take({ op: "sweepPath", section, path, orientation: "perpendicular" });
    // The walls come in the order of the path, numbered where there are several.
    return [{ body: made.body, topology: named(made.topology, (r) => (r.startsWith("swept") ? `${label(run[Number(/#(\d+)$/.exec(r)?.[1] ?? 1) - 1] ?? run[0]!)}swept` : `${label(run[0]!)}${r}`)) }];
  };
  const parts = stretches.map(tube);
  // The ball where the path starts and ends, and wherever it does not run on smoothly.
  const ball = (at: Vec3, name: (r: string) => string): Solid => {
    const there = placed(kernel, tool, translationMat(sub(at, center)));
    return { body: there.body, topology: named(there.topology, name) };
  };
  const ring = closed && parts.length === 1 && parts[0]!.length === 1 && smooth(way.at(-1)!, way[0]!);
  if (ring) return parts[0]![0]!;
  const balls: Solid[] = [tool];
  for (const [i, p] of way.entries()) {
    const next = way[i + 1];
    if (next ? !smooth(p, next) || bends(p) || bends(next) : !closed) balls.push(ball(pieceEnd(p), (r) => `${next ? label(i + 1) : `${label(i)}end:`}${r}`));
  }
  return joined(kernel, [...parts.flat(), ...balls], what);
}

/** What the middle disc of a ball sweeps round an arc tighter than the ball: the disc reaches over the arc's axis, and each
 *  side of it turns by itself. */
function tightBend(kernel: Kernel, arc: SpacePiece & { kind: "arc" }, r: number, name: (role: string) => string): Solid[] {
  const turn = arc.end - arc.start, normal = scale(cross(arc.x, arc.y), turn < 0 ? -1 : 1), out = unit(sub(pieceStart(arc), arc.center));
  const frame: Frame = { origin: arc.center, xDir: out, yDir: normal, normal: cross(out, normal) }, h = Math.sqrt(Math.max(r * r - arc.radius * arc.radius, 0));
  if (h < 1e-6) throw refuse(`curve ${arc.curveId} bends with the very radius of the ball: make one of the two a little larger`, `curve ${arc.curveId}`);
  const side = (far: 1 | -1): ProfileLoop => ({ segments: [
    { kind: "arc", from: [0, -h * far], to: [0, h * far], center: [arc.radius, 0], mid: [arc.radius + far * r, 0], ccw: true, curveId: "swept" },
    { kind: "line", from: [0, h * far], to: [0, -h * far], curveId: "axis" },
  ] });
  const angle = Math.min(Math.abs(turn), 360), sides: readonly (1 | -1)[] = angle < 360 ? [1, -1] : [1];
  return sides.map((far) => {
    const made = kernel.take({ op: "revolve", section: side(far), frame, axis: { origin: [0, 0], direction: [0, 1] }, angle });
    return { body: made.body, topology: named(made.topology, (role) => name(unsided(role))) };
  });
}

/** A piece of a path moved. */
function movedPiece(p: SpacePiece, by: Vec3): SpacePiece {
  if (p.kind === "line") return { ...p, from: add(p.from, by), to: add(p.to, by) };
  return p.kind === "arc" ? { ...p, center: add(p.center, by) } : { ...p, points: p.points.map((q) => add(q, by)) };
}

const placed = (kernel: Kernel, { body, topology }: Solid, m: Mat34): Solid => ({
  body: kernel.take({ op: "transform", body, matrix: m }),
  topology: {
    faces: topology.faces.map((f) => ({ ...f, center: applyPoint(m, f.center), normal: applyDir(m, f.normal) })),
    edges: topology.edges.map((e) => ({ ...e, midpoint: applyPoint(m, e.midpoint) })),
    ...(topology.vertices ? { vertices: topology.vertices.map((v) => ({ ...v, point: applyPoint(m, v.point) })) } : {}),
  },
});

const disc = (r: number, curveId: string): ProfileLoop => ({ segments: [{ kind: "circle", center: [0, 0], r, curveId }] });

function squareFrame(origin: Vec3, normal: Vec3): Frame {
  const xDir = unit(cross(Math.abs(normal[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], normal));
  return { origin, xDir, yDir: cross(normal, xDir), normal };
}

/** The whole ball a body is, or null. */
function ballOf(kernel: Kernel, body: Body): Ball | null {
  const forms = kernel.take({ op: "faceForms", body }), one = forms[0];
  return forms.length && forms.every((f) => f.kind === "sphere" && !f.reversed && f.center && one!.center && Math.hypot(...sub(f.center, one!.center)) < 1e-7) ? { center: one!.center!, radius: one!.radius! } : null;
}

/** A point on the axis of a solid of revolution whose axis runs along `way`, or null for another body. */
function spinPoint(kernel: Kernel, body: Body, way: Vec3): Vec3 | null {
  const w = unit(way), forms = kernel.take({ op: "faceForms", body }), on: Vec3[] = [];
  const parallel = (d: Vec3) => Math.abs(dot(unit(d), w)) > 1 - 1e-12;
  for (const f of forms) {
    if (f.kind === "plane") {
      if (!parallel(f.normal)) return null;
    } else if (f.center) on.push(f.center);
    else if (f.axis && parallel(f.axis.direction)) on.push(f.axis.origin);
    else return null;
  }
  const first = on[0];
  return first && on.every((p) => Math.hypot(...cross(sub(p, first), w)) < 1e-7) ? first : null;
}

// ---- Screws ----

/** Where a screw has every point after `t` radians. */
const screwAt = (axis: AxisLine, pitch: number, t: number): Mat34 => mulMat(translationMat(scale(axis.direction, (pitch * t) / (2 * Math.PI))), rotationMat(axis.direction, t, axis.origin)!);

function screwed(kernel: Kernel, tool: Solid, { axis, angle, pitch }: { axis: AxisLine; angle: number; pitch: number }): Solid {
  const total = (angle * Math.PI) / 180, what = `${angle / 360} turns, pitch ${pitch}`;
  const way = (p: Vec3): Vec3 => add(cross(axis.direction, sub(p, axis.origin)), scale(axis.direction, pitch / (2 * Math.PI)));
  const ball = ballOf(kernel, tool.body);
  if (ball) {
    const tube = kernel.take({ op: "screwSweep", section: disc(ball.radius, "swept"), frame: squareFrame(ball.center, unit(way(ball.center))), axis, pitch, turns: total / (2 * Math.PI) });
    const end = placed(kernel, tool, screwAt(axis, pitch, total));
    return joined(kernel, [tool, { body: tube.body, topology: named(tube.topology, unsided) }, { body: end.body, topology: named(end.topology, (r) => `end:${r}`) }], what);
  }
  // Where the body lies about the axis: the half-plane halfway through a turn of `first` that it wholly passes cuts what it
  // sweeps square, in one section all the way from there to as long before the end.
  const places = kernel.take({ op: "sampleFaces", body: tool.body, faces: "all", across: 9 }).flat().map((s) => s.at).concat((tool.topology.vertices ?? []).map((v) => v.point));
  const around = spanAbout(axis, places);
  const first = around ? around.width * 1.1 + 0.35 : 0;
  const steady = around !== null && first / 2 + around.width < Math.PI - 0.1 && total > first * 1.25;
  const part = screwPart(kernel, tool, axis, pitch, steady ? first : total, way, what);
  if (!steady) return part;
  const middle = around.middle + first / 2, out = (t: number): Vec3 => applyDir(rotationMat(axis.direction, t)!, around.zero);
  const normal = cross(axis.direction, out(middle));
  const { lumps, edges } = kernel.take({ op: "split", source: part, cuts: [{ tool: { kind: "plane", origin: axis.origin, normal }, role: CUT, refusal: null }] });
  const side = (key: string): Solid => {
    const own = lumps.filter((l) => l.key === key);
    if (!own.length) throw refuse("the sweep has no section square to its way", what);
    return kernel.take({ op: "joinLumps", lumps: own.map(({ body, faceRoles }) => ({ body, faceRoles })), edges });
  };
  const before = side("-"), after = side("+");
  const rest = total - first, frame: Frame = { origin: axis.origin, xDir: out(middle), yDir: axis.direction, normal: scale(normal, -1) };
  const sections = sectionsOf(kernel, before, frame);
  const runs = sections.map(({ loop, names }) => {
    const run = kernel.take({ op: "screwSweep", section: loop, frame, axis, pitch, turns: rest / (2 * Math.PI) });
    return { body: run.body, topology: named(run.topology, (r) => names.get(unsided(r)) ?? `run:${r}`) };
  });
  const last = placed(kernel, after, screwAt(axis, pitch, rest));
  return joined(kernel, [before, ...runs, last], what);
}

const CUT = "cut";
const unsided = (role: string): string => role.replace(/^side:/, "").replace(/#\d+$/, "");

/** How a body lies about an axis: the middle of the angle it takes up and that angle, from `zero`; null where it takes up half
 *  a turn or more, or comes to the axis. */
function spanAbout(axis: AxisLine, points: readonly Vec3[]): { readonly middle: number; readonly width: number; readonly zero: Vec3 } | null {
  const off = points.map((p) => sub(p, axis.origin)).map((d) => sub(d, scale(axis.direction, dot(d, axis.direction))));
  const sum = off.reduce((a, b) => add(a, unitOr(b)), [0, 0, 0] as Vec3);
  if (Math.hypot(...sum) < 1e-3 * off.length || off.some((d) => Math.hypot(...d) < 1e-6)) return null;
  const zero = unit(sum), side = cross(axis.direction, zero);
  const at = off.map((d) => Math.atan2(dot(d, side), dot(d, zero))), lo = Math.min(...at), hi = Math.max(...at);
  // A hole round the axis would lie on both sides of it.
  return hi - lo < Math.PI - 0.2 ? { middle: (lo + hi) / 2, width: hi - lo, zero } : null;
}
const unitOr = (d: Vec3): Vec3 => (Math.hypot(...d) < 1e-12 ? [0, 0, 0] : unit(d));

/** What `tool` passes through over a screw of `t` radians, made of what its flat faces sweep. */
function screwPart(kernel: Kernel, tool: Solid, axis: AxisLine, pitch: number, t: number, way: (p: Vec3) => Vec3, what: string): Solid {
  const forms = kernel.take({ op: "faceForms", body: tool.body }), samples = kernel.take({ op: "sampleFaces", body: tool.body, faces: "all", across: 9 });
  const role = roles(tool.topology);
  const parts: Solid[] = [], along: number[] = [], through: { at: Vec3; normal: Vec3 }[] = [];
  const draw = (solid: Solid, face: number, frame: Frame, role: string) => {
    for (const { loop, hole } of flatLoops(kernel, solid, face, frame)) {
      if (hole) throw refuse(`\u{ab}${role}\u{bb} has a hole, and what such a face sweeps in a screw is not known yet`, what);
      const made = kernel.take({ op: "screwSweep", section: loop, frame, axis, pitch, turns: t / (2 * Math.PI) });
      parts.push({ body: made.body, topology: named(made.topology, (r) => (r === "start" ? role : r === "end" ? `end:${role}` : `swept:${role}`)) });
    }
  };
  for (const [k, form] of forms.entries()) {
    const out = samples[k]!.map(({ at, normal }) => dot(unit(way(at)), normal)).concat(form.kind === "plane" ? cornersOf(kernel, tool.body, k).map((at) => dot(unit(way(at)), form.normal)) : []);
    if (out.every((x) => Math.abs(x) < 1e-9)) continue;
    if (form.kind === "plane" && (Math.min(...out) >= 1e-3 || Math.max(...out) <= -1e-3)) {
      draw(tool, k, squareFrame(form.at, form.normal), role[k]!);
      continue;
    }
    along.push(k);
    if (form.kind !== "plane") continue;
    // A flat face leads on one side of a line and trails on the other. What passes it close to that line goes in and out
    // through it, across the plane that stands on the face along the line.
    const g = cross(form.normal, axis.direction), far = (-pitch / (2 * Math.PI)) * dot(form.normal, axis.direction), long = Math.hypot(...g);
    if (long < 1e-9) continue;
    const plane = { at: add(axis.origin, scale(g, far / (long * long))), normal: unit(g) };
    if (!through.some((q) => Math.abs(dot(q.normal, plane.normal)) > 1 - 1e-9 && Math.abs(dot(sub(q.at, plane.at), plane.normal)) < 1e-6)) through.push(plane);
  }
  for (const { at, normal } of through) {
    const { lumps, edges } = kernel.take({ op: "split", source: { body: tool.body, topology: tool.topology }, cuts: [{ tool: { kind: "plane", origin: at, normal }, role: CUT, refusal: null }] });
    const own = lumps.filter((l) => l.key === "-");
    if (!own.length || own.length === lumps.length) continue;
    const half = kernel.take({ op: "joinLumps", lumps: own.map(({ body, faceRoles }) => ({ body, faceRoles })), edges }), frame = squareFrame(at, normal);
    for (const f of half.topology.faces) if (unsided(f.role) === CUT) draw(half, f.index, frame, CUT);
  }
  const first = along[0];
  const unknown = (k: number) => refuse(`\u{ab}${role[k]}\u{bb} runs along with the screw somewhere on it, and what it sweeps there is not known for its shape yet: a ball and a solid of flat faces go along a screw`, what);
  if (!parts.length) throw first === undefined ? refuse("the motion runs along every face of the tool", what) : unknown(first);
  // The walls that start on such a line touch the face they start on: the line has to be an edge of the body for OCCT to
  // join the two there.
  const lined = through.length ? kernel.take({ op: "splitFaces", source: tool, faces: along.filter((k) => forms[k]!.kind === "plane"), tools: through.map(({ at, normal }) => ({ kind: "plane" as const, origin: at, normal })) }) : tool;
  const end = placed(kernel, lined, screwAt(axis, pitch, t));
  const made = joined(kernel, [lined, ...parts, { body: end.body, topology: named(end.topology, (r) => `end:${r}`) }], what);
  // What the faces that run along with the motion in places sweep has to lie in what the others do.
  for (const k of along) {
    const seen = samples[k]!.flatMap(({ at, normal }) => [0.25, 0.5, 0.75].map((s) => applyPoint(screwAt(axis, pitch, t * s), sub(at, scale(normal, 1e-3)))));
    if (kernel.take({ op: "signedDistances", body: made.body, points: seen }).some((d) => d.distance > 1e-6)) throw unknown(k);
  }
  return made;
}

const cornersOf = (kernel: Kernel, body: Body, face: number): Vec3[] => kernel.take({ op: "edgeShapes", body }).flatMap((e) => (e.faces.includes(face) ? [e.start, e.mid, e.end] : []));

// ---- A flat face's outline ----

interface Loop {
  readonly loop: ProfileLoop;
  /** What lies beside each curve of it: the other face's role, by the curve's id. */
  readonly names: ReadonlyMap<string, string>;
  readonly hole: boolean;
}

/** The outlines of every face of `solid` that a cut left, drawn on `frame`. */
function sectionsOf(kernel: Kernel, solid: Solid, frame: Frame): Loop[] {
  const out = solid.topology.faces.filter((f) => f.role.replace(/#\d+$/, "") === CUT).flatMap((f) => flatLoops(kernel, solid, f.index, frame));
  if (!out.length || out.some((l) => l.hole)) throw refuse("the sweep's section is no plain outline", "a screw");
  return out;
}

/** The outlines of flat face `face`, drawn on `frame`, which lies in its plane: the outer one first. */
function flatLoops(kernel: Kernel, { body, topology }: Solid, face: number, frame: Frame): Loop[] {
  const role = roles(topology);
  const names = new Map<string, string>(), left: { readonly segments: ProfileSegment[]; readonly from: Vec2; readonly to: Vec2 }[] = [];
  const flat = (p: Vec3): Vec2 => [dot(sub(p, frame.origin), frame.xDir), dot(sub(p, frame.origin), frame.yDir)];
  for (const e of kernel.take({ op: "edgeShapes", body })) {
    if (!e.faces.includes(face)) continue;
    const pieces = kernel.take({ op: "edgePieces", body, at: e.mid });
    if (!pieces?.length) throw refuse("an edge of the tool has no curve to go by", "a screw");
    const beside = e.faces.find((f) => f !== face);
    const segments = pieces.map((piece, k) => {
      const curveId = `e${e.index}${k ? `_${k}` : ""}`;
      if (beside !== undefined) names.set(curveId, role[beside]!);
      return drawn(piece, flat, curveId);
    });
    left.push({ segments, from: endsOf(segments[0]!)[0], to: endsOf(segments.at(-1)!)[1] });
  }
  const near = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-5, loops: ProfileSegment[][] = [];
  while (left.length) {
    const first = left.pop()!, chain = [...first.segments];
    for (let at = first.to; !near(at, first.from) || chain.length === 0; ) {
      const k = left.findIndex((x) => near(x.from, at) || near(x.to, at));
      if (k < 0) throw refuse("the outline of a face of the tool does not close", "a screw");
      const [next] = left.splice(k, 1), back = !near(next!.from, at);
      chain.push(...(back ? next!.segments.map(reversed).reverse() : next!.segments));
      at = back ? next!.from : next!.to;
    }
    // The ends of curves that were cut differ in the last digits: each begins where the one before it ends.
    loops.push(chain.map((s, k) => startingAt(s, endsOf(chain[(k + chain.length - 1) % chain.length]!)[1])));
  }
  const size = (l: readonly ProfileSegment[]) => {
    const xs = l.flatMap((s) => pointsOf(s).map((p) => p[0]));
    return Math.max(...xs) - Math.min(...xs);
  };
  return loops.sort((a, b) => size(b) - size(a)).map((segments, k) => ({ loop: { segments }, names, hole: k > 0 }));
}

const endsOf = (s: ProfileSegment): readonly [Vec2, Vec2] => (s.kind === "circle" ? [[s.center[0] + s.r, s.center[1]], [s.center[0] + s.r, s.center[1]]] : [s.from, s.to]);
const pointsOf = (s: ProfileSegment): readonly Vec2[] => (s.kind === "circle" ? [[s.center[0] - s.r, s.center[1]], [s.center[0] + s.r, s.center[1]]] : s.kind === "arc" ? [s.from, s.mid, s.to] : s.kind === "bezier" ? s.pieces.flat() : [s.from, s.to]);

function reversed(s: ProfileSegment): ProfileSegment {
  switch (s.kind) {
    case "circle": return s;
    case "line": return { ...s, from: s.to, to: s.from };
    case "arc": return { ...s, from: s.to, to: s.from, ccw: !s.ccw };
    case "bezier": return { ...s, from: s.to, to: s.from, pieces: s.pieces.map((p) => [...p].reverse()).reverse(), ...(s.weights ? { weights: s.weights.map((w) => [...w].reverse()).reverse() } : {}) };
  }
}

function startingAt(s: ProfileSegment, at: Vec2): ProfileSegment {
  if (s.kind === "circle") return s;
  return s.kind === "bezier" ? { ...s, from: at, pieces: s.pieces.map((p, k) => (k ? p : [at, ...p.slice(1)])) } : { ...s, from: at };
}

/** A piece of an edge drawn on the plane it lies in. */
function drawn(piece: SpacePiece, flat: (p: Vec3) => Vec2, curveId: string): ProfileSegment {
  if (piece.kind === "line") return { kind: "line", from: flat(piece.from), to: flat(piece.to), curveId };
  if (piece.kind === "bezier") {
    const points = piece.points.map(flat);
    return { kind: "bezier", from: points[0]!, to: points.at(-1)!, pieces: [points], ...(piece.weights ? { weights: [piece.weights] } : {}), curveId };
  }
  const at = (t: number) => flat(piecePoint(piece, t)), center = flat(piece.center);
  if (Math.abs(Math.abs(piece.end - piece.start) - 360) < 1e-9) return { kind: "circle", center, r: piece.radius, curveId };
  const from = at(0), next = at(1e-3);
  const ccw = (from[0] - center[0]) * (next[1] - center[1]) - (from[1] - center[1]) * (next[0] - center[0]) > 0;
  return { kind: "arc", from, to: at(1), mid: at(0.5), center, ccw, curveId };
}
