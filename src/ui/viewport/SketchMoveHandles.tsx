// Move/Copy's handles on the canvas (the rules are in dialogs/sketchMove.ts), ported from ui-egui canvas.rs
// (sketch_move_triad, sketch_move_drag, the value box beside the triad) and gizmo.rs (shapes, hit, show_with, arrow) at
// solidcraft b01cd951, where 270e96a7d8 put the triad on the sketch's x, y and normal and 7e99baf300 moved its value box
// and snap onto the shared handles. In the sketch plane: an arrow along the sketch's x and one along its y (each 110 px,
// in the X and Y colours), the square between them and the ball at the centre (both move in the plane), and the ring
// about the normal (in the Z colour) that turns. They stand where the move takes the pivot. A handle pointed at or
// dragged is drawn in the accent colour. Each drag writes the dialog's fields from their values at the press, snapped
// to a round step of the view (snap_step) and the turn to 5°, unless Alt or Ctrl/Cmd is held; the live preview follows
// and nothing is built before OK. The value box beside the triad holds the field of the arrow or ring last dragged.
// With Move Anchor on (sketch_move_ui.rs, 7e99baf300) the ring and the box go, and a drag moves the handles alone: an
// arrow along its axis on a tenth of the sketch grid (Snap on, no modifier), the square or the ball onto a line under
// the pointer (its ends and middle first) or across the plane; the staged geometry stays where it is.
//
// In a 3D sketch (canvas.rs sketch_move_triad with three_d) the handles also have the Z arrow along the sketch's normal
// and the XZ and YZ squares, the ball moves in the view's plane, and they stand Z Distance off the plane: they are the
// shared triad (Triad.tsx) on the sketch's x, y and normal. With Move Anchor on they are the plane's handles above,
// standing off the plane, as the anchor is a place in the plane. The 3D Manipulator (sketch_move_ui.rs triad, step W2 of
// docs/plans/2026-12-18-3d-sketches.md) shows the triad on the world's axes: X, Y and Z arrows, the three squares, the
// ball in the view's plane and, unless Move Anchor is on, the X, Y and Z rings; distances snap to a tenth of the sketch
// grid with Snap on, turns to 5°, and neither with Snap off (show_with_snap without a step). Its value box holds the
// distance or rotation of the arrow or ring last dragged. With Move Anchor on a drag moves the handles alone: the
// squares and the ball onto a line under the pointer, else by the drag (sketch_move_ui.rs drag).
//
// Not ported: the head-on arrow in the plane form without 3D (an arrow seen end-on drawn up and to the left: there the
// arrows are end-on only with the sketch seen edge-on, where nothing in it can be dragged); a press on a curve or point not yet picked that lies under a handle
// going to the pick (gizmo.rs give_way); the Tab key walking the box through the fields (move_box_tab); the classic
// preference that hides the handles (sketch_move_classic).

import { useMemo, useState } from "react";
import type { SketchView } from "../../ops/cadops";
import { clearOfDialog, snapStep } from "../dialogs/extrudeArrow";
import { anchorDragTarget, BOX_FIELDS, dragStart, placeAnchor, poseAt, poseOf, RING, SQUARE, STEM_FROM, translateDrag, TRIAD_LEN_PX, turnBetween, turnDrag, type DragStart, type SketchMoveDialogState } from "../dialogs/sketchMove";
import { anchorPatch3, BOX_FIELDS3, dragStart3, pose3At, pose3Of, ringDrag3, translateDrag3, type DragStart3 } from "../dialogs/sketchMove3d";
import { anchorStepNow, anchorUnder, anchorUnder3 } from "../sketch/moveDialog";
import { activeSketch, toSketch } from "../sketch/tools";
import { useStore } from "../store";
import { FIXED } from "../theme";
import { add, axes, camera, dot, halfHeight, type V3 } from "./camera";
import { Arrow, ownEvents, useCameraFrames, useCanvasValueBox } from "./ExtrudeArrow";
import { Grab, type P } from "./Grab";
import { Triad, type TriadChange, type TriadHandle } from "./Triad";
import { project, view } from "./view";

type Vec2 = readonly [number, number];
type Handle = "x" | "y" | "plane" | "ball" | "ring";

const TIPS: Readonly<Record<Handle, string>> = {
  x: "Drag to move along the sketch's x (with Move Anchor, the handles alone). Hold Alt or Ctrl to move freely.",
  y: "Drag to move along the sketch's y (with Move Anchor, the handles alone). Hold Alt or Ctrl to move freely.",
  plane: "Drag to move in the sketch (with Move Anchor, the handles alone, onto a line under the pointer). Hold Alt or Ctrl to move freely.",
  ball: "Drag to move in the sketch (with Move Anchor, the handles alone, onto a line under the pointer). Hold Alt or Ctrl to move freely.",
  ring: "Drag to turn in 5° steps. Hold Alt or Ctrl to turn freely.",
};

/** A sketch point in the world, `z` off the plane. */
export function world(sk: SketchView, q: Vec2, z = 0): V3 {
  const f = sk.frame;
  return add(add(add(f.origin, f.xDir, q[0]), f.yDir, q[1]), f.normal, z);
}

const WORLD: readonly [V3, V3, V3] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const AXIS_NAMES = ["X", "Y", "Z"] as const;

/** The 3D Manipulator's tips (the world triad). */
function tip3(h: TriadHandle, anchor: boolean): string {
  const alone = anchor ? " (with Move Anchor, the handles alone)" : "";
  if (h.kind === "axis") return `Drag to move along the world's ${AXIS_NAMES[h.i]}${alone}. Hold Alt or Ctrl to move freely.`;
  if (h.kind === "ring") return `Drag to turn about the world's ${AXIS_NAMES[h.i]} in 5° steps. Hold Alt or Ctrl to turn freely.`;
  const where = h.kind === "plane" ? `in the world's ${["YZ", "XZ", "XY"][h.i]} plane` : "in the view's plane";
  return `Drag to move ${where}${anchor ? " (with Move Anchor, the handles alone, onto a line under the pointer)" : ""}. Hold Alt or Ctrl to move freely.`;
}

/** The plane form's tips in a 3D sketch (the triad on the sketch's x, y and normal). */
function tipPlanar3d(h: TriadHandle): string {
  if (h.kind === "axis") return h.i === 2 ? "Drag to move along the sketch's normal, off its plane. Hold Alt or Ctrl to move freely." : TIPS[h.i === 0 ? "x" : "y"];
  if (h.kind === "ring") return TIPS.ring;
  if (h.kind === "plane" && h.i !== 2) return `Drag to move in the sketch's ${h.i === 0 ? "y" : "x"} and normal. Hold Alt or Ctrl to move freely.`;
  return h.kind === "ball" ? "Drag to move in the view's plane. Hold Alt or Ctrl to move freely." : TIPS.plane;
}

/** Millimetres per screen pixel about `p`, across the view (gizmo.rs mm_per_px). */
export function mmPerPx(p: V3): number | null {
  const a = project(p), b = project(add(p, axes(camera.get()).right));
  const px = Math.hypot(b.x - a.x, b.y - a.y);
  return px > 1e-9 ? 1 / px : null;
}

/** What a press on a handle keeps: the values then, the sketch point pressed and, for the ring, the turn so far. */
interface Press {
  readonly start: DragStart;
  readonly grab: Vec2;
  readonly at: Vec2;
  last: number;
  turned: number;
}

const pts = (ps: readonly P[]) => ps.map((p) => `${p.x},${p.y}`).join(" ");

export function SketchMoveHandles() {
  const d = useStore((s) => s.dialog);
  const gen = useStore((s) => s.dialogGen);
  const busy = useStore((s) => s.busy);
  const snap = useStore((s) => s.snapshot);
  useCameraFrames();
  const [working, setWorking] = useState<Handle | null>(null);

  const dialog = d?.kind === "sketchMove" ? d : null;
  // The committed sketch: the pivot and the move are measured in it.
  const sk = useMemo(() => (dialog && snap ? activeSketch() : null), [dialog, snap]);
  // While OK computes, the inputs hold what it computes: no handles, no box (canvas.rs show).
  const pose = dialog && sk && !busy ? (dialog.spatial ? pose3Of(dialog, sk) : poseOf(dialog, sk)) : null;
  const focusKey = dialog && typeof pose === "object" && pose ? `${gen}|${dialog.spatial ? "3d" : ""}|${dialog.entities.join(";")}` : null;
  const vb = useCanvasValueBox(focusKey !== null, focusKey);
  if (!dialog || !sk || !pose || typeof pose === "string") return null;

  const s = useStore.getState();
  const bounds = { left: 0, top: 0, width: view.width, height: view.height };
  const patch = (next: Partial<SketchMoveDialogState>) => {
    vb.selectAfterDrag();
    s.patchDialog(next as never);
  };
  /** The value box beside the triad at `ball`, clear of the handles and of the command window (canvas.rs value_box_with). */
  const valueBox = (ball: P, label: string, value: string, write: (text: string) => void) => {
    const box = clearOfDialog({ left: ball.x + TRIAD_LEN_PX + 16, top: ball.y - 12, ...vb.layout.size }, vb.layout.dialog, bounds);
    return (
      <div ref={vb.box} className="canvas-value" style={{ left: box.left, top: box.top, ...(dialog.anchor ? { display: "none" } : {}) }} {...ownEvents}>
        <span className="lbl">{label}</span>
        <input ref={vb.input} type="text" aria-label={`${label} (canvas)`} value={value} title="drag an arrow or a ring to set it" onChange={(e) => write(e.target.value)} />
      </div>
    );
  };

  // The 3D Manipulator: the world triad.
  if ("r" in pose) {
    const step = anchorStepNow(false);
    const change = (st: DragStart3, h: TriadHandle, ch: TriadChange, p: P, free: boolean) => {
      if (ch.kind === "rotate") return patch(ringDrag3(st, ch.axis, ch.angle));
      if (dialog.anchor) {
        const onLine = h.kind !== "axis" ? anchorUnder3(sk, p.x, p.y, free, false) : null;
        return void s.patchDialog(anchorPatch3(st.pose, onLine ?? add(pose3At(st.pose), ch.delta)) as never);
      }
      patch(translateDrag3(st, ch.delta, free ? 0 : step, free, h.kind === "axis" ? h.i : null));
    };
    const box = BOX_FIELDS3[dialog.field3]!;
    const center = pose3At(pose);
    return (
      <>
        <svg className="sketch-move-handles" style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
          <Triad<DragStart3> spec={{ center, frame: WORLD, axes: [true, true, true], rings: dialog.anchor ? [false, false, false] : [true, true, true] }} snap={step > 0 ? step : null} tip={(h) => tip3(h, dialog.anchor)} start={() => dragStart3(dialog, sk)} onChange={change} />
        </svg>
        {valueBox(project(center), box.label, dialog[box.key][box.i], (text) => {
          const next: [string, string, string] = [...dialog[box.key]];
          next[box.i] = text;
          s.patchDialog({ [box.key]: next } as never);
        })}
      </>
    );
  }

  const at = poseAt(pose);
  const z = pose.z ?? 0;
  const c = world(sk, at, z);
  // The plane form in a 3D sketch: the triad on the sketch's x, y and normal.
  if (dialog.threeD && !dialog.anchor) {
    const step = snapStep(halfHeight(camera.get()));
    const f = sk.frame;
    const change = (st: DragStart, h: TriadHandle, ch: TriadChange, _p: P, free: boolean) => {
      if (ch.kind === "rotate") return patch(turnDrag(st, (ch.angle * Math.PI) / 180, free));
      const moved = h.kind === "axis" ? [h.i === 0, h.i === 1, h.i === 2] : [true, true, true];
      patch(translateDrag(st, moved, [dot(ch.delta, f.xDir), dot(ch.delta, f.yDir), dot(ch.delta, f.normal)], step, free));
    };
    const field = BOX_FIELDS[dialog.field]!;
    return (
      <>
        <svg className="sketch-move-handles" style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
          <Triad<DragStart> spec={{ center: c, frame: [f.xDir, f.yDir, f.normal], axes: [true, true, true], rings: [false, false, true] }} snap={step} tip={tipPlanar3d} start={() => dragStart(dialog)} onChange={change} />
        </svg>
        {valueBox(project(c), field.label, dialog[field.key], (text) => s.patchDialog({ [field.key]: text } as never))}
      </>
    );
  }

  const perPx = mmPerPx(c);
  if (perPx === null) return null;
  const l = TRIAD_LEN_PX * perPx;
  const on = (u: number, v: number): P => project(world(sk, [at[0] + u * l, at[1] + v * l], z));
  const ball = project(c);

  const press = (p: P): Press | null => {
    const start = dragStart(dialog);
    const grab = toSketch(sk, p.x, p.y);
    if (!start || !grab) return null;
    return { start, grab, at, last: Math.atan2(grab[1] - at[1], grab[0] - at[0]), turned: 0 };
  };
  const move = (which: readonly [boolean, boolean]) => (st: Press | null, p: P, free: boolean) => {
    const q = st && toSketch(sk, p.x, p.y);
    if (!st || !q) return;
    const delta: Vec2 = [q[0] - st.grab[0], q[1] - st.grab[1]];
    if (!dialog.anchor) return patch(translateDrag(st.start, which, delta, snapStep(halfHeight(camera.get())), free));
    // Move Anchor: the handles alone, onto a line under the pointer when the square or the ball drags.
    const onLine = which[0] && which[1] ? anchorUnder(sk, p.x, p.y, free, false) : null;
    const next = placeAnchor(dialog, sk, anchorDragTarget(st.at, which, delta, anchorStepNow(free), free, onLine));
    if (next) s.patchDialog(next as never);
  };
  const turn = (st: Press | null, p: P, free: boolean) => {
    const q = st && toSketch(sk, p.x, p.y);
    if (!st || !q) return;
    const now = Math.atan2(q[1] - st.at[1], q[0] - st.at[0]);
    st.turned += turnBetween(st.last, now);
    st.last = now;
    patch(turnDrag(st.start, st.turned, free));
  };
  const dragging = (which: Handle) => (now: boolean) => setWorking((w) => (now ? which : w === which ? null : w));
  const color = (h: Handle, axis: string, hot: boolean) => (hot || working === h ? "var(--accent)" : axis);

  const ring = Array.from({ length: 65 }, (_, k) => {
    const t = (k / 64) * 2 * Math.PI;
    return on(RING * Math.cos(t), RING * Math.sin(t));
  });
  const square = [on(SQUARE[0], SQUARE[0]), on(SQUARE[1], SQUARE[0]), on(SQUARE[1], SQUARE[1]), on(SQUARE[0], SQUARE[1])];
  const arrow = (h: "x" | "y") => {
    const [a, b] = h === "x" ? [on(STEM_FROM, 0), on(1, 0)] : [on(0, STEM_FROM), on(0, 1)];
    return (
      <Grab key={h} className="move-grip" cursor="grab" title={TIPS[h]} press={press} drag={move(h === "x" ? [true, false] : [false, true])} onDragging={dragging(h)} look={(hot) => <Arrow a={a} b={b} color={color(h, h === "x" ? FIXED.axis_x : FIXED.axis_y, hot)} />}>
        <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="transparent" strokeWidth={12} strokeLinecap="round" pointerEvents="stroke" />
      </Grab>
    );
  };

  // The value box: beside the triad, clear of the handles and of the command window (canvas.rs value_box_with).
  const field = BOX_FIELDS[dialog.field]!;
  return (
    <>
      <svg className="sketch-move-handles" style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
        {!dialog.anchor && <Grab className="move-grip" title={TIPS.ring} press={press} drag={turn} onDragging={dragging("ring")} look={(hot) => <polyline points={pts(ring)} fill="none" stroke={color("ring", FIXED.axis_z, hot)} strokeWidth={hot || working === "ring" ? 3 : 1.8} />}>
          <polyline points={pts(ring)} fill="none" stroke="transparent" strokeWidth={10} pointerEvents="stroke" />
        </Grab>}
        <Grab
          className="move-grip"
          title={TIPS.plane}
          press={press}
          drag={move([true, true])}
          onDragging={dragging("plane")}
          look={(hot) => {
            const col = color("plane", FIXED.axis_z, hot);
            return <polygon points={pts(square)} fill={col} fillOpacity={hot || working === "plane" ? 0.7 : 0.35} stroke={col} strokeWidth={1} />;
          }}
        >
          <polygon points={pts(square)} fill="transparent" pointerEvents="all" />
        </Grab>
        {arrow("x")}
        {arrow("y")}
        <Grab className="move-grip" title={TIPS.ball} press={press} drag={move([true, true])} onDragging={dragging("ball")} look={(hot) => <circle cx={ball.x} cy={ball.y} r={6} fill={hot || working === "ball" ? "var(--accent)" : "rgb(235,235,235)"} stroke="rgb(60,60,60)" strokeWidth={1.5} />}>
          <circle cx={ball.x} cy={ball.y} r={9} fill="transparent" pointerEvents="all" />
        </Grab>
      </svg>
      {valueBox(ball, field.label, dialog[field.key], (text) => s.patchDialog({ [field.key]: text } as never))}
    </>
  );
}
