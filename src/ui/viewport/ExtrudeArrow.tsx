// The Extrude dialog's arrow and value box on the canvas (ui-egui canvas.rs draw, drag_arrow_to, arrow, value_box; the
// rules are in dialogs/extrudeArrow.ts): the arrow in `manipulator` blue, `accent` with an 8 px ring at its tip while
// the pointer is on it or drags it, a 2 px stem with an 11 px head, a 3.5 px dot on its base, and for Symmetric a second
// arrow the other way. The value box holds the dialog's Distance: typing there is typing in the dialog, Enter applies
// and Esc cancels as from the dialog's own field (Dialogs.tsx dialogKeyAction).

import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { pickKey } from "../../sketch/profiles";
import { parseLength } from "../sketch/snap";
import { useStore } from "../store";
import { camera } from "./camera";
import { view } from "./view";
import { ARROW_STEM_REACH, ARROW_TIP, arrowOnScreen, DRAG_THRESHOLD_PX, dragTo, extrudeArrow, extrudeDialogSketch, pressGap, reversedByDoubleClick, valueBoxRect, type ArrowGeometry, type ExtrudeDialog, type Rect } from "../dialogs/extrudeArrow";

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

/**
 * The arrow one drags, at its tip or its stem (drag_arrow_to), with its hover and its drag. Both live and die with it:
 * removed mid-drag or under the pointer (Enter or Esc from the value box, OK computing, a distance that stops reading),
 * it never hears its pointerup or pointerleave, and the next Extrude dialog's arrow starts afresh rather than dragging
 * on a hover with no button held.
 */
function Grip({ geom, bs, ts, dialog, onDragged }: { geom: ArrowGeometry; bs: P; ts: P; dialog: ExtrudeDialog; onDragged: (distance: string) => void }) {
  const [hot, setHot] = useState(false);
  const drag = useRef<{ pointerId: number; gap: number; x0: number; y0: number; moved: boolean } | null>(null);
  const local = (e: React.PointerEvent): P => {
    const r = (e.currentTarget as SVGGElement).ownerSVGElement!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation(); // the viewport's own click or orbit does not start
    const p = local(e);
    // Pressed on the stem, the arrow keeps its length until the pointer moves, then moves with it (#1740).
    drag.current = { pointerId: e.pointerId, gap: pressGap(geom, p), x0: p.x, y0: p.y, moved: false };
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    // Without a drag the move goes on to the viewport, which takes the hover off the profile under the arrow.
    const g = drag.current;
    if (!g || g.pointerId !== e.pointerId) return;
    e.stopPropagation();
    // The button went up where no release reached the arrow: the drag is over, and a hover drags nothing.
    if ((e.buttons & 1) === 0) {
      drag.current = null;
      // The capture goes too: a browser releases it only on a release or a cancel, neither of which came, and a capture
      // left behind would send the next press anywhere in the viewport to the arrow.
      const el = e.currentTarget as Element;
      if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
      return;
    }
    const p = local(e);
    if (!g.moved && Math.hypot(p.x - g.x0, p.y - g.y0) <= DRAG_THRESHOLD_PX) return;
    g.moved = true;
    // Ctrl/Cmd, or Alt, drags free of the round steps (prefs.rs manipulator_free_held). Looking straight along the
    // arrow there is nothing to drag.
    const text = dragTo(geom, g.gap, p, e.ctrlKey || e.metaKey || e.altKey);
    if (text !== null && text !== dialog.distance) onDragged(text);
  };
  const onPointerUp = (e: React.PointerEvent) => {
    if (drag.current?.pointerId !== e.pointerId) return;
    e.stopPropagation();
    drag.current = null;
  };
  const onDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    const patch = reversedByDoubleClick(dialog);
    if (patch) useStore.getState().patchDialog(patch);
  };

  const active = hot || drag.current !== null;
  const color = active ? "var(--accent)" : "var(--manipulator)";
  return (
    <>
      <Arrow a={bs} b={ts} color={color} />
      {active && <circle cx={ts.x} cy={ts.y} r={8} fill="none" stroke={color} strokeWidth={1.5} />}
      <g
        className="extrude-grip"
        style={{ cursor: "grab" }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        // The browser took the pointer away without a release (the window lost focus mid-drag): the drag ends, as the
        // viewport's own gesture does (Viewport.tsx onLostPointerCapture).
        onLostPointerCapture={onPointerUp}
        onPointerEnter={() => setHot(true)}
        onPointerLeave={() => setHot(false)}
        // A press here keeps the keyboard in the value box.
        onMouseDown={(e) => e.preventDefault()}
        onDoubleClick={onDoubleClick}
      >
        {/* Round caps: a press within the stem's reach of the base takes the arrow too (to_segment's distance to the
            segment), so a press on the base dot never reaches the region under it. */}
        <line x1={bs.x} y1={bs.y} x2={ts.x} y2={ts.y} stroke="transparent" strokeWidth={2 * ARROW_STEM_REACH} strokeLinecap="round" pointerEvents="stroke" />
        <rect x={ts.x - ARROW_TIP / 2} y={ts.y - ARROW_TIP / 2} width={ARROW_TIP} height={ARROW_TIP} fill="none" pointerEvents="all" />
      </g>
    </>
  );
}

type Layout = { size: { width: number; height: number }; dialog: Rect | null };

const sameRect = (a: Rect | null, b: Rect | null): boolean => a === b || (a !== null && b !== null && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height);
const sameLayout = (a: Layout, b: Layout): boolean => a.size.width === b.size.width && a.size.height === b.size.height && sameRect(a.dialog, b.dialog);

export function ExtrudeArrow() {
  const d = useStore((s) => s.dialog);
  const gen = useStore((s) => s.dialogGen);
  const busy = useStore((s) => s.busy);
  const snap = useStore((s) => s.snapshot);
  const preview = useStore((s) => s.preview);
  // The command window docks left while a sketch is open (Dialogs.tsx Frame): it moves without changing its size.
  const dialogLeft = snap?.state.activeSketch != null;
  // The arrow follows the camera (an orbit or a wheel zoom mid-drag) without the design changing.
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => camera.subscribe(tick), []);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  // The box's size and the command window's place (the box's place depends on both).
  const [layout, setLayout] = useState<Layout>({ size: { width: 132, height: 28 }, dialog: null });
  const selectAfterRender = useRef(false);

  const dialog = d?.kind === "extrude" ? d : null;
  // The arrow in the model changes with the dialog and the design, not with the camera: a camera frame reuses it.
  const sk = useMemo(() => (dialog && snap ? extrudeDialogSketch(dialog, preview?.snapshot.sketches ?? snap.sketches, snap.steps) : null), [dialog, snap, preview]);
  // While OK computes, the inputs hold what it computes: no arrow to drag, no box to type in (canvas.rs show).
  const geom = useMemo(() => (dialog && !busy ? extrudeArrow(dialog, sk, parseLength) : null), [dialog, sk, busy]);
  const shown = geom !== null;
  // The box takes the keyboard as the dialog opens and after each pick (canvas.rs take_focus).
  const focusKey = dialog && geom ? `${gen}|${dialog.profiles.map(pickKey).join(";")}` : null;
  useEffect(() => {
    if (focusKey === null || !input.current) return;
    input.current.focus();
    input.current.select();
  }, [focusKey]);
  useLayoutEffect(() => {
    // A drag changed the value: the whole text is selected again, so typing replaces it (value_box's select_all).
    if (!selectAfterRender.current || !input.current) return;
    selectAfterRender.current = false;
    input.current.focus();
    input.current.select();
  });
  // Measured as the box shows and whenever it, the viewport or the command window changes size, not on each camera
  // frame (measuring forces a layout).
  useLayoutEffect(() => {
    const el = box.current;
    const vpEl = el?.closest(".viewport");
    if (!el || !vpEl) return;
    const dlgEl = vpEl.querySelector(".dialog");
    const measure = () => {
      const vp = vpEl.getBoundingClientRect();
      const dlg = dlgEl?.getBoundingClientRect();
      const next: Layout = { size: { width: el.offsetWidth, height: el.offsetHeight }, dialog: dlg ? { left: dlg.left - vp.left, top: dlg.top - vp.top, width: dlg.width, height: dlg.height } : null };
      setLayout((prev) => (sameLayout(prev, next) ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    for (const x of [el, vpEl, dlgEl]) if (x) ro.observe(x);
    return () => ro.disconnect();
  }, [shown, gen, dialogLeft]);

  if (!dialog || !geom) return null;
  const { bs, ts, back } = arrowOnScreen(geom);
  const s = useStore.getState();
  const dragged = (distance: string) => {
    selectAfterRender.current = true;
    s.patchDialog({ distance });
  };
  // The box's own clicks are its own: a double-click selects a word, a right-click opens the text menu (Paste).
  const own = (e: React.SyntheticEvent) => e.stopPropagation();
  const at = valueBoxRect(ts, bs, layout.size, layout.dialog, { left: 0, top: 0, width: view.width, height: view.height });
  return (
    <>
      <svg className="extrude-arrow" style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
        {ts && <Grip geom={geom} bs={bs} ts={ts} dialog={dialog} onDragged={dragged} />}
        {back && <Arrow a={bs} b={back} color="var(--manipulator)" />}
        <circle cx={bs.x} cy={bs.y} r={3.5} fill="var(--manipulator)" stroke="#fff" strokeWidth={1} />
      </svg>
      <div ref={box} className="canvas-value" style={{ left: at.left, top: at.top }} onPointerDown={own} onDoubleClick={own} onContextMenu={own}>
        <span className="lbl">Distance</span>
        <input ref={input} type="text" value={dialog.distance} title="the extrude distance; drag the arrow to set it (Ctrl/Cmd or Alt: free of the round steps)" onChange={(e) => s.patchDialog({ distance: e.target.value })} />
      </div>
    </>
  );
}
