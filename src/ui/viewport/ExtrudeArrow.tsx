// The Extrude dialog's arrow and value box on the canvas (ui-egui canvas.rs draw, drag_arrow_to, arrow, value_box; the
// rules are in dialogs/extrudeArrow.ts): the arrow in `manipulator` blue, `accent` with an 8 px ring at its tip while
// the pointer is on it or drags it, a 2 px stem with an 11 px head, a 3.5 px dot on its base, and for Symmetric a second
// arrow the other way. The value box holds the dialog's Distance (To Offset for To Object; All's reach, read only):
// typing there is typing in the dialog, Enter applies and Esc cancels as from the dialog's own field (Dialogs.tsx
// dialogKeyAction). Two Sides draws the second arrow with a box of its own for Distance 2.

import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { pickKey } from "../../sketch/profiles";
import { parseLength } from "../sketch/snap";
import { keyNames } from "../prefs";
import { useStore } from "../store";
import { camera } from "./camera";
import { view } from "./view";
import { ARROW_STEM_REACH, ARROW_TIP, arrowOnScreen, draggedToOffset, dragTo, extrudeArrow, extrudeDialogSketch, pressGap, reversedByDoubleClick, secondArrow, valueBoxRect, type ArrowGeometry, type ArrowModel, type Rect } from "../dialogs/extrudeArrow";
import type { V3 } from "./camera";
import { Grab, type P } from "./Grab";

/** An arrow from `a` to `b` on screen (canvas.rs arrow): a 2 px stem and a filled head of 11 px, or 0.6 of a shorter
 *  arrow, 0.45 of its length to each side. */
export function Arrow({ a, b, color }: { a: P; b: P; color: string }) {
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
 * The arrow one drags, at its tip or its stem (drag_arrow_to), with its hover and its drag (Grab.tsx): `onDrag` gets the
 * arrow as it was at the press, the gap the press keeps (#1740: pressed on the stem, the arrow keeps its length until
 * the pointer moves, then moves with it), the pointer and whether the drag is free. Extrude's and Emboss's alike.
 */
export function ArrowGrip({ geom, bs, ts, onDrag, onDoubleClick, title }: { geom: ArrowGeometry; bs: P; ts: P; onDrag: (press: { geom: ArrowGeometry; gap: number }, p: P, free: boolean) => void; onDoubleClick?: () => void; title?: string }) {
  return (
    <Grab
      className="extrude-grip"
      {...(title ? { title } : {})}
      press={(p) => ({ geom, gap: pressGap(geom, p) })}
      drag={onDrag}
      {...(onDoubleClick ? { onDoubleClick } : {})}
      look={(active) => {
        const color = active ? "var(--accent)" : "var(--manipulator)";
        return (
          <>
            <Arrow a={bs} b={ts} color={color} />
            {active && <circle cx={ts.x} cy={ts.y} r={8} fill="none" stroke={color} strokeWidth={1.5} />}
          </>
        );
      }}
    >
      {/* Round caps: a press within the stem's reach of the base takes the arrow too (to_segment's distance to the
          segment), so a press on the base dot never reaches the region under it. */}
      <line x1={bs.x} y1={bs.y} x2={ts.x} y2={ts.y} stroke="transparent" strokeWidth={2 * ARROW_STEM_REACH} strokeLinecap="round" pointerEvents="stroke" />
      <rect x={ts.x - ARROW_TIP / 2} y={ts.y - ARROW_TIP / 2} width={ARROW_TIP} height={ARROW_TIP} fill="none" pointerEvents="all" />
    </Grab>
  );
}

type Layout = { size: { width: number; height: number }; dialog: Rect | null };

const sameRect = (a: Rect | null, b: Rect | null): boolean => a === b || (a !== null && b !== null && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height);
const sameLayout = (a: Layout, b: Layout): boolean => a.size.width === b.size.width && a.size.height === b.size.height && sameRect(a.dialog, b.dialog);

/**
 * The value box beside an arrow's tip (canvas.rs value_box): its element and its input, its size and the command
 * window's place, which its place depends on. It takes the keyboard whenever `focusKey` changes (as the dialog opens and
 * after each pick, canvas.rs take_focus), and `selectAfterDrag` selects its whole text after the next render, so typing
 * replaces what a drag wrote (value_box's select_all).
 */
export function useCanvasValueBox(shown: boolean, focusKey: string | null) {
  const gen = useStore((s) => s.dialogGen);
  // The command window docks left while a sketch is open (Dialogs.tsx Frame): it moves without changing its size.
  const dialogLeft = useStore((s) => s.snapshot?.state.activeSketch != null);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [layout, setLayout] = useState<Layout>({ size: { width: 132, height: 28 }, dialog: null });
  const selectAfterRender = useRef(false);
  useEffect(() => {
    if (focusKey === null || !input.current) return;
    input.current.focus();
    input.current.select();
  }, [focusKey]);
  useLayoutEffect(() => {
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
  return { box, input, layout, selectAfterDrag: () => void (selectAfterRender.current = true) };
}

/** Re-renders on each camera change: the overlays follow an orbit or a wheel zoom mid-drag without the design changing. */
export function useCameraFrames(): void {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => camera.subscribe(tick), []);
}

/** The value box's own clicks are its own: a double-click selects a word, a right-click opens the text menu (Paste). */
export const ownEvents = { onPointerDown: (e: React.SyntheticEvent) => e.stopPropagation(), onDoubleClick: (e: React.SyntheticEvent) => e.stopPropagation(), onContextMenu: (e: React.SyntheticEvent) => e.stopPropagation() };

/** What the arrows read from the design as the UI holds it: the bodies' boxes, and a point on the To object (a corner,
 *  or the centre of a face as its mesh has it). */
function arrowModel(d: { to?: { ref: object } | null } | null): ArrowModel {
  const s = useStore.getState();
  const bodies = (s.snapshot?.state.bodies ?? []).map((b) => b.measures.bbox);
  const to = d?.to?.ref as { face?: { step: string; role: string }; vertex?: { step: string; role: string } } | undefined;
  let toPoint: V3 | null = null;
  const same = (r: { step: string; role?: string } | null | undefined, x: { step: string; role: string } | undefined) => r && x && r.step === x.step && r.role === x.role;
  for (const b of s.snapshot?.bodies ?? []) {
    if (to?.vertex) {
      const v = b.vertices?.find((x) => same(x.ref, to.vertex));
      if (v) toPoint = v.point;
    } else if (to?.face) {
      const k = b.faces.findIndex((x) => same(x.ref, to.face));
      const c = k >= 0 ? s.meshes.get(b.meshId)?.faces[k]?.center : undefined;
      if (c) toPoint = c;
    }
    if (toPoint) break;
  }
  return { bodies, toPoint };
}

export function ExtrudeArrow() {
  const d = useStore((s) => s.dialog);
  const gen = useStore((s) => s.dialogGen);
  const busy = useStore((s) => s.busy);
  const snap = useStore((s) => s.snapshot);
  const preview = useStore((s) => s.preview);
  const meshes = useStore((s) => s.meshes);
  useCameraFrames();

  const dialog = d?.kind === "extrude" ? d : null;
  // The arrow in the model changes with the dialog and the design, not with the camera: a camera frame reuses it.
  const sk = useMemo(() => (dialog && snap ? extrudeDialogSketch(dialog, preview?.snapshot.sketches ?? snap.sketches, snap.steps) : null), [dialog, snap, preview]);
  // While OK computes, the inputs hold what it computes: no arrow to drag, no box to type in (canvas.rs show).
  const model = useMemo(() => arrowModel(dialog), [dialog, snap, meshes]);
  const geom = useMemo(() => (dialog && !busy ? extrudeArrow(dialog, sk, parseLength, model) : null), [dialog, sk, busy, model]);
  const geom2 = useMemo(() => (dialog && !busy ? secondArrow(dialog, geom, sk, parseLength, model) : null), [dialog, geom, sk, busy, model]);
  // The box takes the keyboard as the dialog opens and after each pick (canvas.rs take_focus).
  const focusKey = dialog && geom ? `${gen}|${dialog.profiles.map(pickKey).join(";")}` : null;
  const vb = useCanvasValueBox(geom !== null, focusKey);
  const vb2 = useCanvasValueBox(geom2 !== null, null);

  if (!dialog || !geom) return null;
  const { bs, ts, back } = arrowOnScreen(geom);
  const second = geom2 ? arrowOnScreen(geom2) : null;
  const s = useStore.getState();
  const onDrag = (press: { geom: ArrowGeometry; gap: number }, p: P, free: boolean) => {
    // Looking straight along the arrow there is nothing to drag.
    const text = dragTo(press.geom, press.gap, p, free);
    if (text === null) return;
    if (press.geom.kind === "to") {
      // To Object's arrow sets To Offset: the object stays where it is.
      const offset = draggedToOffset(press.geom, text);
      if (offset === null || offset === dialog.toOffset) return;
      vb.selectAfterDrag();
      return s.patchDialog({ toOffset: offset });
    }
    if (text === dialog.distance && press.geom.kind !== "all") return;
    vb.selectAfterDrag();
    // All's arrow dragged becomes a Distance of the dragged length (canvas.rs, the reach shown until then).
    s.patchDialog(press.geom.kind === "all" ? { extent: "distance", distance: text } : { distance: text });
  };
  const onDrag2 = (press: { geom: ArrowGeometry; gap: number }, p: P, free: boolean) => {
    const text = dragTo(press.geom, press.gap, p, free);
    if (text === null || (text === dialog.distance2 && press.geom.kind !== "all")) return;
    vb2.selectAfterDrag();
    s.patchDialog(press.geom.kind === "all" ? { extent2: "distance", distance2: text } : { distance2: text });
  };
  const reverse = () => {
    const patch = reversedByDoubleClick(dialog);
    if (patch) s.patchDialog(patch);
  };
  const bounds = { left: 0, top: 0, width: view.width, height: view.height };
  const at = valueBoxRect(ts, bs, vb.layout.size, vb.layout.dialog, bounds);
  const at2 = second ? valueBoxRect(second.ts, second.bs, vb2.layout.size, vb2.layout.dialog, bounds) : null;
  const box =
    geom.kind === "to" ? { label: "To Offset", value: dialog.toOffset ?? "", set: (v: string) => s.patchDialog({ toOffset: v }), title: "how far past the To object; drag the arrow to set it" }
    : geom.kind === "all" ? { label: "All", value: geom.length === null ? "" : `${Math.round(geom.length * 100) / 100} mm`, set: null, title: "through all: past every body; drag the arrow to give a distance instead" }
    : { label: "Distance", value: dialog.distance, set: (v: string) => s.patchDialog({ distance: v }), title: "the extrude distance; drag the arrow to set it (Ctrl/Cmd or Alt: free of the round steps)" };
  return (
    <>
      <svg className="extrude-arrow" style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
        {ts && <ArrowGrip geom={geom} bs={bs} ts={ts} onDrag={onDrag} onDoubleClick={reverse} />}
        {back && <Arrow a={bs} b={back} color="var(--manipulator)" />}
        {geom2 && second?.ts && <ArrowGrip geom={geom2} bs={second.bs} ts={second.ts} onDrag={onDrag2} title="the second side" />}
        <circle cx={bs.x} cy={bs.y} r={3.5} fill="var(--manipulator)" stroke="#fff" strokeWidth={1} />
      </svg>
      <div ref={vb.box} className="canvas-value" style={{ left: at.left, top: at.top }} {...ownEvents}>
        <span className="lbl">{box.label}</span>
        <input ref={vb.input} type="text" value={box.value} readOnly={!box.set} title={keyNames(box.title)} onChange={(e) => box.set?.(e.target.value)} />
      </div>
      {geom2 && at2 && (geom2.kind ?? "distance") === "distance" && (
        <div ref={vb2.box} className="canvas-value" style={{ left: at2.left, top: at2.top }} {...ownEvents}>
          <span className="lbl">Distance 2</span>
          <input ref={vb2.input} type="text" value={dialog.distance2 ?? ""} title="the second side's distance; drag its arrow to set it" onChange={(e) => s.patchDialog({ distance2: e.target.value })} />
        </div>
      )}
    </>
  );
}
