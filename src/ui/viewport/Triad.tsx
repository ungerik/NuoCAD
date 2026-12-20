// The move/rotate triad, ported from ui-egui gizmo.rs (Triad, shapes, show_with, along, on_plane, snap_plane,
// view_plane_basis) at solidcraft b01cd951, for Move/Copy's 3D Manipulator (the world's X, Y and Z) and its plane form
// in a 3D sketch (the sketch's x, y and normal). X, Y and Z arrows, the squares between two shown arrows, the rings
// about the shown ring axes and the centre ball, a constant size on screen, in the axis colours; a handle pointed at or
// dragged is drawn in the accent colour. An arrow pointing at the viewer is drawn up and to the left, and a drag on it
// reads its length at the view's scale. Each drag reports its change since the press: an arrow along its axis, a
// square in its plane, the ball in the plane of the two arrows shown or else the view's plane, all snapped to `snap`;
// a ring its turn about its axis, in 5° steps. Alt or Ctrl/Cmd held, or no `snap`, frees both.
//
// Not ported: two rings seen on top of each other giving the press to the nearer (here the one drawn last takes it),
// and gizmo.rs give_way.

import { useState } from "react";
import type { Vec3 } from "../../geom/types";
import { alongLine } from "../dialogs/extrudeArrow";
import { FIXED } from "../theme";
import { add, axes, camera, dot, sub, type V3 } from "./camera";
import { Arrow } from "./ExtrudeArrow";
import { Grab, type P } from "./Grab";
import { project, rayAt } from "./view";

export type Axis = 0 | 1 | 2;
export type TriadHandle = { readonly kind: "axis" | "plane" | "ring"; readonly i: Axis } | { readonly kind: "ball" };
export type TriadChange = { readonly kind: "translate"; readonly delta: Vec3 } | { readonly kind: "rotate"; readonly axis: Axis; readonly angle: number };

/** Where the triad is and which handles it shows (gizmo.rs Triad). */
export interface TriadSpec {
  readonly center: V3;
  /** Its X, Y and Z directions (unit, right-handed). */
  readonly frame: readonly [V3, V3, V3];
  /** Which arrows show (a square shows when both its arrows do). */
  readonly axes: readonly [boolean, boolean, boolean];
  /** Which rings show. */
  readonly rings: readonly [boolean, boolean, boolean];
}

/** The arrows' length on screen, px (gizmo.rs LEN_PX); the stem starts at STEM of it, the squares span SQUARE of it, the
 *  rings' radius is RING of it. */
export const LEN_PX = 110;
const STEM = 0.18;
const SQUARE: readonly [number, number] = [0.25, 0.45];
export const RING_SHARE = 0.62;
const TURN_STEP = (5 * Math.PI) / 180;
/** Where an arrow pointing at the viewer is drawn: up and to the left (gizmo.rs HEAD_ON). */
const HEAD_ON: P = { x: -Math.SQRT1_2, y: -Math.SQRT1_2 };
const AXIS_COLOURS = [FIXED.axis_x, FIXED.axis_y, FIXED.axis_z] as const;

/** Millimetres per screen pixel about `p`, across the view (gizmo.rs mm_per_px). */
export function mmPerPx(p: V3): number | null {
  const a = project(p), b = project(add(p, axes(camera.get()).right));
  const px = Math.hypot(b.x - a.x, b.y - a.y);
  return px > 1e-9 ? 1 / px : null;
}

/** The two directions a ring about axis `i` spans, right-handed (Triad::basis). */
export function ringBasis(t: TriadSpec, i: Axis): [V3, V3] {
  const [x, y, z] = t.frame;
  return i === 0 ? [y, z] : i === 1 ? [z, x] : [x, y];
}

/** The two arrows a square across axis `i` lies between (Triad::plane_axes). */
const planeAxes = (i: Axis): [Axis, Axis] => (i === 0 ? [1, 2] : i === 1 ? [2, 0] : [0, 1]);

function viewRay(p: P): { origin: Vec3; direction: Vec3 } {
  const r = rayAt(p.x, p.y);
  return { origin: [r.origin.x, r.origin.y, r.origin.z], direction: [r.direction.x, r.direction.y, r.direction.z] };
}

/** Where the view ray through `p` meets the plane through `o` with normal `n` (gizmo.rs on_plane). */
function onPlane(p: P, o: V3, n: V3): V3 | null {
  const r = viewRay(p);
  const den = dot(r.direction, n);
  if (Math.abs(den) < 1e-9) return null;
  return add(r.origin, r.direction, dot(sub(o, r.origin), n) / den);
}

const snapTo = (v: number, step: number, free: boolean): number => (free || step <= 0 ? v : Math.round(v / step) * step);

/** A drag in a plane on the step along each of its two directions (gizmo.rs snap_plane). */
export function snapPlane(d: V3, basis: readonly [V3, V3], step: number, free: boolean): V3 {
  if (free || step <= 0) return d;
  return add(add([0, 0, 0], basis[0], snapTo(dot(d, basis[0]), step, false)), basis[1], snapTo(dot(d, basis[1]), step, false));
}

/** The angle of `q` in a ring's plane (form_maths.rs ring_angle). */
const ringAngle = (q: V3, e1: V3, e2: V3): number => Math.atan2(dot(q, e2), dot(q, e1));

/** What a press keeps: the caller's values then, the handle's start (a point on the plane, a place along the axis, a
 *  head-on arrow's press) and a ring's turn so far. */
interface Press<S> {
  readonly start: S;
  /** The triad's centre at the press: the drag is measured from there while the triad follows it. */
  readonly center: V3;
  readonly grab: V3;
  readonly t0: number;
  readonly headOn: { readonly from: P; readonly scale: number } | null;
  last: number;
  turned: number;
}

const pts = (ps: readonly P[]) => ps.map((p) => `${p.x},${p.y}`).join(" ");
const key = (h: TriadHandle) => (h.kind === "ball" ? "ball" : `${h.kind}${h.i}`);

/**
 * The triad drawn over the viewport. `start` keeps the caller's values at a press (null: no drag); `onChange` hears each
 * move past the threshold with the change since the press. `snap` is the distances' step; null frees distances and
 * turns alike (upstream's show_with_snap without a step).
 */
export function Triad<S>({ spec, snap, tip, start, onChange }: {
  spec: TriadSpec;
  snap: number | null;
  tip: (h: TriadHandle) => string;
  start: () => S | null;
  onChange: (start: S, h: TriadHandle, change: TriadChange, p: P, free: boolean) => void;
}) {
  const [working, setWorking] = useState<string | null>(null);
  const perPx = mmPerPx(spec.center);
  if (perPx === null) return null;
  const l = LEN_PX * perPx;
  const c = spec.center;
  const ball = project(c);
  const at = (v: V3) => project(v);
  const hotColour = (h: TriadHandle, colour: string, hot: boolean) => (hot || working === key(h) ? "var(--accent)" : colour);
  const dragging = (h: TriadHandle) => (now: boolean) => setWorking((w) => (now ? key(h) : w === key(h) ? null : w));
  const camAxes = axes(camera.get());
  const shown = spec.axes.filter(Boolean).length;
  const missing = spec.axes.findIndex((on) => !on);
  // The ball moves in the plane of the two arrows shown (a flat sketch), else the view's (Triad::ball_normal).
  const ballNormal: V3 = shown === 2 ? spec.frame[missing as Axis] : camAxes.back;
  const ballBasis: [V3, V3] = shown === 2 ? [spec.frame[((missing + 1) % 3) as Axis], spec.frame[((missing + 2) % 3) as Axis]] : [camAxes.right, camAxes.up];
  const normalOf = (h: TriadHandle): V3 => (h.kind === "plane" || h.kind === "ring" ? spec.frame[h.i] : ballNormal);

  // The arrows, each drawn head-on when it is shorter than a sixth of its length on screen.
  const arrows = ([0, 1, 2] as const).filter((i) => spec.axes[i]).map((i) => {
    const a = at(add(c, spec.frame[i], STEM * l)), b = at(add(c, spec.frame[i], l));
    const headOn = Math.hypot(b.x - a.x, b.y - a.y) < (LEN_PX * 0.82) / 6;
    return headOn ? { i, a: { x: ball.x + HEAD_ON.x * STEM * LEN_PX, y: ball.y + HEAD_ON.y * STEM * LEN_PX }, b: { x: ball.x + HEAD_ON.x * LEN_PX, y: ball.y + HEAD_ON.y * LEN_PX }, headOn } : { i, a, b, headOn };
  });

  const press = (h: TriadHandle) => (p: P): Press<S> | null => {
    const s = start();
    if (s === null) return null;
    if (h.kind === "axis") {
      if (arrows.find((x) => x.i === h.i)?.headOn) return { start: s, center: c, grab: c, t0: 0, headOn: { from: p, scale: perPx }, last: 0, turned: 0 };
      const t0 = alongLine(viewRay(p), c, spec.frame[h.i]);
      return t0 === null ? null : { start: s, center: c, grab: c, t0, headOn: null, last: 0, turned: 0 };
    }
    const q = onPlane(p, c, normalOf(h));
    if (!q) return null;
    if (h.kind === "ring") {
      const [e1, e2] = ringBasis(spec, h.i);
      return { start: s, center: c, grab: c, t0: 0, headOn: null, last: ringAngle(sub(q, c), e1, e2), turned: 0 };
    }
    return { start: s, center: c, grab: q, t0: 0, headOn: null, last: 0, turned: 0 };
  };
  const drag = (h: TriadHandle) => (st: Press<S> | null, p: P, held: boolean) => {
    if (!st) return;
    const free = held || snap === null;
    const step = snap ?? 0;
    let change: TriadChange | null = null;
    if (h.kind === "axis") {
      const v = st.headOn ? ((p.x - st.headOn.from.x) * HEAD_ON.x + (p.y - st.headOn.from.y) * HEAD_ON.y) * st.headOn.scale : (alongLine(viewRay(p), st.center, spec.frame[h.i]) ?? st.t0) - st.t0;
      change = { kind: "translate", delta: add([0, 0, 0], spec.frame[h.i], snapTo(v, step, free)) };
    } else if (h.kind === "ring") {
      const q = onPlane(p, st.center, spec.frame[h.i]);
      if (q) {
        const [e1, e2] = ringBasis(spec, h.i);
        const th = ringAngle(sub(q, st.center), e1, e2);
        let d = th - st.last;
        while (d > Math.PI) d -= 2 * Math.PI;
        while (d < -Math.PI) d += 2 * Math.PI;
        st.turned += d;
        st.last = th;
      }
      change = { kind: "rotate", axis: h.i, angle: snapTo(st.turned, TURN_STEP, free) };
    } else {
      const q = onPlane(p, st.center, normalOf(h));
      const d: V3 = q ? sub(q, st.grab) : [0, 0, 0];
      const basis: [V3, V3] = h.kind === "plane" ? [spec.frame[((h.i + 1) % 3) as Axis], spec.frame[((h.i + 2) % 3) as Axis]] : ballBasis;
      change = { kind: "translate", delta: snapPlane(d, basis, step, free) };
    }
    onChange(st.start, h, change, p, held);
  };

  const rings = ([0, 1, 2] as const).filter((i) => spec.rings[i]).map((i) => {
    const [e1, e2] = ringBasis(spec, i);
    return { i, pts: Array.from({ length: 65 }, (_, k) => {
      const th = (k / 64) * 2 * Math.PI;
      return at(add(add(c, e1, RING_SHARE * l * Math.cos(th)), e2, RING_SHARE * l * Math.sin(th)));
    }) };
  });
  const squares = ([0, 1, 2] as const).filter((i) => planeAxes(i).every((a) => spec.axes[a])).map((i) => {
    const [e1, e2] = ringBasis(spec, i);
    const corner = (u: number, v: number) => at(add(add(c, e1, u * l), e2, v * l));
    return { i, pts: [corner(SQUARE[0], SQUARE[0]), corner(SQUARE[1], SQUARE[0]), corner(SQUARE[1], SQUARE[1]), corner(SQUARE[0], SQUARE[1])] };
  });
  const ballHandle: TriadHandle = { kind: "ball" };
  return (
    <>
      {rings.map(({ i, pts: ring }) => {
        const h: TriadHandle = { kind: "ring", i };
        return (
          <Grab key={key(h)} className="move-grip" title={tip(h)} press={press(h)} drag={drag(h)} onDragging={dragging(h)} look={(hot) => <polyline points={pts(ring)} fill="none" stroke={hotColour(h, AXIS_COLOURS[i], hot)} strokeWidth={hot || working === key(h) ? 3 : 1.8} />}>
            <polyline data-handle={key(h)} points={pts(ring)} fill="none" stroke="transparent" strokeWidth={10} pointerEvents="stroke" />
          </Grab>
        );
      })}
      {squares.map(({ i, pts: square }) => {
        const h: TriadHandle = { kind: "plane", i };
        return (
          <Grab
            key={key(h)}
            className="move-grip"
            title={tip(h)}
            press={press(h)}
            drag={drag(h)}
            onDragging={dragging(h)}
            look={(hot) => {
              const col = hotColour(h, AXIS_COLOURS[i], hot);
              return <polygon points={pts(square)} fill={col} fillOpacity={hot || working === key(h) ? 0.7 : 0.35} stroke={col} strokeWidth={1} />;
            }}
          >
            <polygon data-handle={key(h)} points={pts(square)} fill="transparent" pointerEvents="all" />
          </Grab>
        );
      })}
      {arrows.map(({ i, a, b }) => {
        const h: TriadHandle = { kind: "axis", i };
        return (
          <Grab key={key(h)} className="move-grip" title={tip(h)} press={press(h)} drag={drag(h)} onDragging={dragging(h)} look={(hot) => <Arrow a={a} b={b} color={hotColour(h, AXIS_COLOURS[i], hot)} />}>
            <line data-handle={key(h)} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="transparent" strokeWidth={12} strokeLinecap="round" pointerEvents="stroke" />
          </Grab>
        );
      })}
      <Grab className="move-grip" title={tip(ballHandle)} press={press(ballHandle)} drag={drag(ballHandle)} onDragging={dragging(ballHandle)} look={(hot) => <circle cx={ball.x} cy={ball.y} r={6} fill={hot || working === "ball" ? "var(--accent)" : "rgb(235,235,235)"} stroke="rgb(60,60,60)" strokeWidth={1.5} />}>
        <circle data-handle="ball" cx={ball.x} cy={ball.y} r={9} fill="transparent" pointerEvents="all" />
      </Grab>
    </>
  );
}
