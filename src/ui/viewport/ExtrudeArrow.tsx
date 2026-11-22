// The Extrude dialog's arrow and value box on the canvas (ui-egui canvas.rs draw, drag_arrow_to, arrow, value_box; the
// rules are in dialogs/extrudeArrow.ts): the arrow in `manipulator` blue, `accent` with an 8 px ring at its tip while
// the pointer is on it or drags it, a 2 px stem with an 11 px head, a 3.5 px dot on its base, and for Symmetric a second
// arrow the other way. The value box holds the dialog's Distance: typing there is typing in the dialog, Enter applies
// and Esc cancels as from the dialog's own field (Dialogs.tsx dialogKeyAction).

import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { pickKey } from "../../sketch/profiles";
import { parseLength } from "../sketch/snap";
import { useStore } from "../store";
import { camera } from "./camera";
import { view } from "./view";
import { ARROW_STEM_REACH, ARROW_TIP, arrowOnScreen, DRAG_THRESHOLD_PX, dragTo, extrudeArrow, extrudeDialogSketch, pressGap, reversedByDoubleClick, valueBoxRect, type Rect } from "../dialogs/extrudeArrow";

type P = { x: number; y: number };

/** An arrow from `a` to `b` on screen (canvas.rs arrow): a 2 px stem and a filled head of 11 px, or 0.6 of a shorter
 *  arrow, 0.45 of its length to each side. */
function Arrow({ a, b, color }: { a: P; b: P; color: string }) {
  const vx = b.x - a.x, vy = b.y - a.y;
  const l = Math.hypot(vx, vy);
  if (l < 1) return null;
  const ux = vx / l, uy = vy / l, nx = -uy, ny = ux;
  const head = Math.min(11, l * 0.6);
  const w = head * 0.45;
  const pts = [[b.x, b.y], [b.x - ux * head + nx * w, b.y - uy * head + ny * w], [b.x - ux * head - nx * w, b.y - uy * head - ny * w]];
  return (
    <>
      <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={color} strokeWidth={2} />
      <polygon points={pts.map((p) => p.join(",")).join(" ")} fill={color} />
    </>
  );
}

export function ExtrudeArrow() {
  const d = useStore((s) => s.dialog);
  const gen = useStore((s) => s.dialogGen);
  const busy = useStore((s) => s.busy);
  const snap = useStore((s) => s.snapshot);
  const preview = useStore((s) => s.preview);
  // The arrow follows the camera (an orbit or a wheel zoom mid-drag) without the design changing.
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => camera.subscribe(tick), []);
  const [hot, setHot] = useState(false);
  const drag = useRef<{ pointerId: number; gap: number; x0: number; y0: number; moved: boolean } | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  // The box's size and the command window's place, measured after each layout (the box's place depends on both).
  const [layout, setLayout] = useState<{ size: { width: number; height: number }; dialog: Rect | null }>({ size: { width: 132, height: 28 }, dialog: null });
  const selectAfterRender = useRef(false);

  const dialog = d?.kind === "extrude" ? d : null;
  const sk = dialog && snap ? extrudeDialogSketch(dialog, preview?.snapshot.sketches ?? snap.sketches, snap.steps) : null;
  // While OK computes, the inputs hold what it computes: no arrow to drag, no box to type in (canvas.rs show).
  const geom = dialog && !busy ? extrudeArrow(dialog, sk, parseLength) : null;
  // The box takes the keyboard as the dialog opens and after each pick (canvas.rs take_focus).
  const focusKey = dialog && geom ? `${gen}|${dialog.profiles.map(pickKey).join(";")}` : null;
  useEffect(() => {
    if (focusKey === null || !input.current) return;
    input.current.focus();
    input.current.select();
  }, [focusKey]);
  useLayoutEffect(() => {
    // A drag changed the value: the whole text is selected again, so typing replaces it (value_box's select_all).
    if (selectAfterRender.current && input.current) {
      selectAfterRender.current = false;
      input.current.focus();
      input.current.select();
    }
    const el = box.current;
    if (!el) return;
    const vp = el.closest(".viewport")?.getBoundingClientRect();
    const dlg = el.closest(".viewport")?.querySelector(".dialog")?.getBoundingClientRect();
    const size = { width: el.offsetWidth, height: el.offsetHeight };
    const next = { size, dialog: vp && dlg ? { left: dlg.left - vp.left, top: dlg.top - vp.top, width: dlg.width, height: dlg.height } : null };
    if (JSON.stringify(next) !== JSON.stringify(layout)) setLayout(next);
  });

  if (!dialog || !geom) return null;
  const { bs, ts, back } = arrowOnScreen(geom);
  const local = (e: { clientX: number; clientY: number }): P => {
    const r = svg.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const s = useStore.getState();

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !ts) return;
    e.stopPropagation(); // the viewport's own click or orbit does not start
    const p = local(e);
    // Pressed on the stem, the arrow keeps its length until the pointer moves, then moves with it (#1740).
    drag.current = { pointerId: e.pointerId, gap: pressGap(geom, p), x0: p.x, y0: p.y, moved: false };
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    e.stopPropagation(); // over the arrow, the profile under it is not hovered
    const g = drag.current;
    if (!g || g.pointerId !== e.pointerId) return;
    const p = local(e);
    if (!g.moved && Math.hypot(p.x - g.x0, p.y - g.y0) <= DRAG_THRESHOLD_PX) return;
    g.moved = true;
    // Ctrl/Cmd, or Alt, drags free of the round steps (prefs.rs manipulator_free_held). Looking straight along the
    // arrow there is nothing to drag.
    const text = dragTo(geom, g.gap, p, e.ctrlKey || e.metaKey || e.altKey);
    if (text !== null && text !== dialog.distance) {
      selectAfterRender.current = true;
      s.patchDialog({ distance: text });
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    if (drag.current?.pointerId !== e.pointerId) return;
    e.stopPropagation();
    drag.current = null;
  };
  const onDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    const patch = reversedByDoubleClick(dialog);
    if (patch) s.patchDialog(patch);
  };

  const active = hot || drag.current !== null;
  const color = active ? "var(--accent)" : "var(--manipulator)";
  const at = valueBoxRect(ts, bs, layout.size, layout.dialog, { left: 0, top: 0, width: view.width, height: view.height });
  return (
    <>
      <svg ref={svg} className="extrude-arrow" style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
        {ts && <Arrow a={bs} b={ts} color={color} />}
        {ts && active && <circle cx={ts.x} cy={ts.y} r={8} fill="none" stroke={color} strokeWidth={1.5} />}
        {back && <Arrow a={bs} b={back} color="var(--manipulator)" />}
        <circle cx={bs.x} cy={bs.y} r={3.5} fill="var(--manipulator)" stroke="#fff" strokeWidth={1} />
        {ts && (
          <g
            style={{ cursor: "grab" }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onPointerEnter={() => setHot(true)}
            onPointerLeave={() => setHot(false)}
            // A press here keeps the keyboard in the value box.
            onMouseDown={(e) => e.preventDefault()}
            onDoubleClick={onDoubleClick}
          >
            <line x1={bs.x} y1={bs.y} x2={ts.x} y2={ts.y} stroke="transparent" strokeWidth={2 * ARROW_STEM_REACH} pointerEvents="stroke" />
            <rect x={ts.x - ARROW_TIP / 2} y={ts.y - ARROW_TIP / 2} width={ARROW_TIP} height={ARROW_TIP} fill="none" pointerEvents="all" />
          </g>
        )}
      </svg>
      <div ref={box} className="canvas-value" style={{ left: at.left, top: at.top }} onPointerDown={(e) => e.stopPropagation()}>
        <span className="lbl">Distance</span>
        <input ref={input} type="text" value={dialog.distance} title="the extrude distance; drag the arrow to set it (Ctrl/Cmd or Alt: free of the round steps)" onChange={(e) => s.patchDialog({ distance: e.target.value })} />
      </div>
    </>
  );
}
