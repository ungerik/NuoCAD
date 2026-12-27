// The Emboss dialog's handles on the canvas (the rules are in dialogs/embossHandles.ts): upstream's move marker and turn
// ring (ui-egui place_gizmo.rs show and place_gizmo/look.rs at solidcraft 0d753a90), and NuoCAD's own depth arrow, the
// Extrude arrow (ExtrudeArrow.tsx) at a tenth of its rate with its value box for the Depth.
//
// The marker is a white dot with four dashed arms, cased in the marker halo so it carries on a light body; pointed at,
// the outer dashes become arrowheads, and while it drags the arms run solid. The ring lies on the face about the marker,
// RING_PX across: at rest a dashed arc either side of its grip, a chevron outside the ring; pointed at, the whole dashed
// circle with the grip filled on it; while turning, a solid arc about the grip and the Angle beside it. While either
// drags, the box round the profiles is outlined in the preview's blue where it is built, and the other handle steps
// back. The arrow is drawn first, then the marker, then the ring, so the marker wins a press near the arrow's base
// (upstream draws its handles after the dialog's arrow). Each handle writes the dialog's fields, as typing does; the
// live preview follows them and nothing is built before OK.

import { useMemo, useState } from "react";
import { pickKey } from "../../sketch/profiles";
import { arrowOnScreen, extrudeDialogSketch, snapStep, valueBoxRect, type ArrowGeometry } from "../dialogs/extrudeArrow";
import { depthDragTo, embossArrow, embossOnto, embossPicked, footprint, gripAngle, HANDLE_REACH, markerPlace, moveTo, outward, pointerRingAngle, readout, ringPoint, ringRadius, turnTo } from "../dialogs/embossHandles";
import { keyNames } from "../prefs";
import { useStore } from "../store";
import { FIXED } from "../theme";
import { camera, dot, halfHeight, type V3 } from "./camera";
import { ArrowGrip, ownEvents, useCameraFrames, useCanvasValueBox } from "./ExtrudeArrow";
import { Grab, type P } from "./Grab";
import { pickAt } from "./pick";
import { cutDesign } from "../section/shown";
import { project, view } from "./view";
import { useViewSettings } from "./viewSettings";

const MOVE_TIP = "Drag to move the profiles across the model. Hold Alt or Ctrl to move them freely.";
const TURN_TIP = "Drag to turn the profiles in 5° steps. Hold Alt or Ctrl to turn them freely.";
const DEPTH_TIP = "Drag to set the depth, a tenth as fast as the arrow moves; past the face it turns Emboss into Deboss. Hold Alt or Ctrl to drag freely.";

// The look (look.rs): line widths, the casing's extra width, the dot, the arms' dashes and heads, the ring's dashes, the
// grip, and how much of itself a handle keeps while the other works (DIM).
const LINE = 2, CASE = 0.8, DOT_R = 3.9, ARM_FROM = 6, DASH = 5.5, GAP = 2.3, HEAD_LEN = 8.7, HEAD_HALF = 3.55;
const HEAD_BASE = ARM_FROM + DASH + GAP;
const RING_LINE = 1.6, RING_DASH = 4.5, ARC_HALF_DEG = 50, GRIP_LEN = 12, GRIP_HALF = 6, GRIP_OUT = 8;
const DIM = 0.25;
const ARMS: readonly P[] = [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }];

const pts = (ps: readonly P[]) => ps.map((p) => `${p.x},${p.y}`).join(" ");

/** The move marker (look.rs crosshair): a dot with four arms, each two dashes at rest; pointed at, the outer dash is an
 *  arrowhead; dragging, the inner dash runs solid into it. */
function Crosshair({ c, hot, dragging, alpha }: { c: P; hot: boolean; dragging: boolean; alpha: number }) {
  const at = (d: P, r: number): P => ({ x: c.x + d.x * r, y: c.y + d.y * r });
  const lines = ARMS.map((d) => [at(d, ARM_FROM), at(d, dragging ? HEAD_BASE : ARM_FROM + DASH)] as const);
  const heads = ARMS.map((d) => {
    const n = { x: -d.y, y: d.x }, base = at(d, HEAD_BASE), tip = at(d, HEAD_BASE + HEAD_LEN);
    return [{ x: base.x + n.x * HEAD_HALF, y: base.y + n.y * HEAD_HALF }, tip, { x: base.x - n.x * HEAD_HALF, y: base.y - n.y * HEAD_HALF }];
  });
  const outer = ARMS.map((d) => [at(d, HEAD_BASE), at(d, HEAD_BASE + DASH)] as const);
  const line = ([a, b]: readonly [P, P], k: number, color: string, width: number) => <line key={k} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={color} strokeWidth={width} />;
  return (
    <g className="emboss-marker-look" opacity={alpha}>
      {lines.map((l, k) => line(l, k, FIXED.handle_case, LINE + CASE))}
      {hot ? heads.map((h, k) => <polygon key={`h${k}`} points={pts(h)} fill={FIXED.handle_core} stroke={FIXED.handle_case} strokeWidth={CASE} strokeLinejoin="round" />) : outer.map((l, k) => line(l, 10 + k, FIXED.handle_case, LINE + CASE))}
      {lines.map((l, k) => line(l, 20 + k, FIXED.handle_core, LINE))}
      {!hot && outer.map((l, k) => line(l, 30 + k, FIXED.handle_core, LINE))}
      <circle cx={c.x} cy={c.y} r={DOT_R + CASE / 2} fill={FIXED.handle_case} />
      <circle cx={c.x} cy={c.y} r={DOT_R} fill={FIXED.handle_core} />
    </g>
  );
}

/** The turn ring (look.rs ring): `on(a, out, along)` is the screen point of the ring's plane at angle `a`, offset from
 *  the circle in px. */
function Ring({ on, grip, hot, turning, alpha }: { on: (a: number, out?: number, along?: number) => P; grip: number; hot: boolean; turning: boolean; alpha: number }) {
  const arc = (half: number) => {
    const n = Math.max(2, Math.ceil((2 * half) / 1.5));
    const h = (half * Math.PI) / 180;
    return pts(Array.from({ length: n + 1 }, (_, i) => on(grip - h + (2 * h * i) / n)));
  };
  const open = hot || turning;
  const ring = arc(open ? 180 : ARC_HALF_DEG);
  const out = open ? 0 : GRIP_OUT;
  const tip = on(grip, out), c1 = on(grip, out + GRIP_LEN, GRIP_HALF), c2 = on(grip, out + GRIP_LEN, -GRIP_HALF);
  return (
    <g className="emboss-ring-look" opacity={alpha} fill="none" strokeLinejoin="round">
      <polyline points={ring} stroke={FIXED.handle_case} strokeWidth={RING_LINE + CASE} strokeDasharray={`${RING_DASH} ${RING_DASH}`} />
      <polyline points={ring} stroke={FIXED.handle_core} strokeWidth={RING_LINE} strokeDasharray={`${RING_DASH} ${RING_DASH}`} />
      {turning && (
        <>
          <polyline points={arc(ARC_HALF_DEG)} stroke={FIXED.handle_case} strokeWidth={RING_LINE + CASE} />
          <polyline points={arc(ARC_HALF_DEG)} stroke={FIXED.handle_core} strokeWidth={RING_LINE} />
        </>
      )}
      {open ? (
        <polygon points={pts([c1, tip, c2])} fill={FIXED.handle_core} stroke={FIXED.handle_case} strokeWidth={CASE} />
      ) : (
        <>
          <polyline points={pts([c1, tip, c2])} stroke={FIXED.handle_case} strokeWidth={2 + CASE} />
          <polyline points={pts([c1, tip, c2])} stroke={FIXED.handle_core} strokeWidth={2} />
        </>
      )}
    </g>
  );
}

/** A square press area about a handle's centre (place_gizmo.rs hit_area). */
function HitSquare({ c }: { c: P }) {
  return <rect x={c.x - HANDLE_REACH} y={c.y - HANDLE_REACH} width={2 * HANDLE_REACH} height={2 * HANDLE_REACH} fill="none" pointerEvents="all" />;
}

/** The face under the viewport pixel `p` as the marker's drag takes it: committed bodies only, hidden ones left out, as
 *  a click on the dialog's Target Face picks. */
function faceUnder(p: P): { body: string; index: number; point: V3 } | null {
  const s = useStore.getState();
  if (!s.snapshot) return null;
  const { meshes, section } = cutDesign(s);
  const hit = pickAt(p.x, p.y, { bodies: s.snapshot.bodies, meshes, section, hidden: s.hiddenBodies, planeSize: 0, accept: new Set(["face"]), planesXray: false, wireframe: useViewSettings.getState().visualStyle === 2 });
  return hit?.sel.kind === "face" ? { body: hit.sel.body, index: hit.sel.index, point: [hit.point.x, hit.point.y, hit.point.z] } : null;
}

export function EmbossHandles() {
  const d = useStore((s) => s.dialog);
  const gen = useStore((s) => s.dialogGen);
  const busy = useStore((s) => s.busy);
  const snap = useStore((s) => s.snapshot);
  const preview = useStore((s) => s.preview);
  const meshes = useStore((s) => s.meshes);
  useCameraFrames();
  // The handle that drags, if one does: the box is outlined and the other handle steps back.
  const [working, setWorking] = useState<"move" | "turn" | null>(null);

  const dialog = d?.kind === "emboss" ? d : null;
  const face = dialog?.face ?? null;
  const sk = useMemo(() => (dialog && snap ? extrudeDialogSketch(dialog, preview?.snapshot.sketches ?? snap.sketches, snap.steps) : null), [dialog, snap, preview]);
  const onto = useMemo(() => (snap ? embossOnto({ face }, snap.bodies, meshes) : null), [face, snap, meshes]);
  // While OK computes, the inputs hold what it computes: no handles, no box (canvas.rs show).
  const picked = useMemo(() => (dialog && !busy ? embossPicked(dialog, sk, onto) : null), [dialog, sk, onto, busy]);
  const geom = useMemo(() => (picked && dialog ? embossArrow(picked, dialog) : null), [picked, dialog]);
  const focusKey = dialog && geom ? `${gen}|${dialog.profiles.map(pickKey).join(";")}` : null;
  const vb = useCanvasValueBox(geom !== null, focusKey);

  if (!dialog || !picked || !geom) return null;
  const place = markerPlace(picked)!; // the arrow stands on it
  const s = useStore.getState();
  const { bs, ts } = arrowOnScreen(geom);
  const out = outward(picked)!; // the arrow stands on it

  const onDepth = (press: { geom: ArrowGeometry; gap: number }, p: P, free: boolean) => {
    // The Type at the press is the way the arrow pointed then.
    const next = depthDragTo({ geom: press.geom, mode: dot(press.geom.n, out) >= 0 ? "emboss" : "deboss" }, press.gap, p, free);
    if (!next || (next.depth === dialog.depth && next.mode === dialog.mode)) return;
    vb.selectAfterDrag();
    s.patchDialog(next);
  };
  const onMove = (off: P, p: P, free: boolean) => {
    const next = moveTo(picked, dialog, faceUnder({ x: p.x - off.x, y: p.y - off.y }), snapStep(halfHeight(camera.get())), free);
    if (next && (next.offsetX !== dialog.offsetX || next.offsetY !== dialog.offsetY)) s.patchDialog(next);
  };

  // The ring: a fixed size on screen about the marker, lying on the face.
  const radius = ringRadius(place.at, place.n);
  const grip = gripAngle(picked, place.n);
  const on = (a: number, outPx = 0, along = 0) => ringPoint(place.at, place.n, radius!, a, outPx, along);
  const gs = radius === null ? null : on(grip);
  const onTurn = (press: { grab: number }, p: P, free: boolean) => {
    const a = pointerRingAngle(place.at, place.n, p);
    if (a === null) return;
    const angle = turnTo(picked, dialog.angle, place.n, a - press.grab, free);
    if (angle !== dialog.angle) s.patchDialog({ angle });
  };

  const box = working ? footprint(picked).map(project) : [];
  const at = valueBoxRect(ts, bs, vb.layout.size, vb.layout.dialog, { left: 0, top: 0, width: view.width, height: view.height });
  // The readout while turning: beside the grip, away from the ring's centre (look.rs angle_label).
  let label: { x: number; y: number; left: boolean } | null = null;
  if (working === "turn" && gs) {
    const dx = gs.x - bs.x, dy = gs.y - bs.y, l = Math.hypot(dx, dy) || 1;
    const k = GRIP_LEN + GRIP_OUT + 6;
    label = { x: gs.x + (dx / l) * k, y: gs.y + (dy / l) * k, left: dx < 0 };
  }
  const dragging = (which: "move" | "turn") => (now: boolean) => setWorking((w) => (now ? which : w === which ? null : w));
  return (
    <>
      <svg className="emboss-handles" style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
        {box.length >= 3 && <polygon className="emboss-footprint" points={pts(box)} fill="var(--preview_add)" fillOpacity={0.38} stroke="var(--manipulator)" strokeWidth={1.2} />}
        {ts && <ArrowGrip geom={geom} bs={bs} ts={ts} onDrag={onDepth} title={DEPTH_TIP} />}
        <Grab
          className="place-grip emboss-marker"
          cursor="move"
          title={MOVE_TIP}
          press={(p) => ({ x: p.x - bs.x, y: p.y - bs.y })}
          drag={onMove}
          onDragging={dragging("move")}
          look={(hot, moving) => <Crosshair c={bs} hot={hot} dragging={moving} alpha={working === "turn" ? DIM : 1} />}
        >
          <HitSquare c={bs} />
        </Grab>
        {gs && (
          <Grab
            className="place-grip emboss-ring"
            title={TURN_TIP}
            press={(p) => ({ grab: (pointerRingAngle(place.at, place.n, p) ?? grip) - grip })}
            drag={onTurn}
            onDragging={dragging("turn")}
            look={(hot, turning) => <Ring on={on} grip={grip} hot={hot} turning={turning} alpha={working === "move" ? DIM : 1} />}
          >
            <HitSquare c={gs} />
          </Grab>
        )}
      </svg>
      {label && (
        <div className="canvas-readout" style={{ left: label.x, top: label.y, transform: `translate(${label.left ? "-100%" : "0"}, -50%)` }}>
          {Math.round(readout(dialog.angle))}°
        </div>
      )}
      <div ref={vb.box} className="canvas-value" style={{ left: at.left, top: at.top }} {...ownEvents}>
        <span className="lbl">Depth</span>
        <input ref={vb.input} type="text" value={dialog.depth} title={keyNames("the emboss depth; drag the arrow to set it, a tenth as fast as the arrow moves (Ctrl/Cmd or Alt: free of the round steps)")} onChange={(e) => s.patchDialog({ depth: e.target.value })} />
      </div>
    </>
  );
}
