// The Section Analysis dialog's handles in the view (upstream dialogs.rs section_gizmo and canvas.rs section_arrow): the
// arrow that sets Distance with its value box, the rings that turn the plane about its own axes with the ball between them
// that moves what they turn about, a slice's arrow from wall to wall, and the plane itself as a see-through square. Each
// writes the dialog's fields, which the cut in the view follows (shown.ts).

import { useRef, useState } from "react";
import { alongAt, arrowOnScreen, dragTo, pressGap, snapStep, valueBoxRect, type ArrowGeometry } from "../dialogs/extrudeArrow";
import { keyNames } from "../prefs";
import { useStore } from "../store";
import { add, axes, camera, dot, eye, halfHeight, sub, type V3 } from "../viewport/camera";
import { Arrow, ArrowGrip, ownEvents, useCameraFrames, useCanvasValueBox } from "../viewport/ExtrudeArrow";
import { Grab, type P } from "../viewport/Grab";
import { mmPerPx, Triad, type TriadChange, type TriadHandle } from "../viewport/Triad";
import { project, view } from "../viewport/view";
import type { Vec3 } from "../../kernel/types";
import { cross, len3, scale } from "../../geom/vec3";
import { isSectionDialog, ringDrag, sectionArrow, sectionCentre, sectionNumbers, sectionRings, sectionSquares, thicknessOf } from "./dialog";
import { dialogPreview } from "./shown";

/** Half the side of the square that shows a plane, of the view's half height (upstream). */
const SQUARE_SHARE = 0.4;
/** How far beside the distance arrow a slice's stands, and the least it shows of itself on each side (px). */
const SLICE_ASIDE_PX = 22;
const SLICE_MIN_PX = 20;

const pts = (ps: readonly P[]) => ps.map((p) => `${p.x},${p.y}`).join(" ");
const tip = (h: TriadHandle) =>
  h.kind === "ball" ? "Drag to move the point the plane turns about, within the plane." : `Drag to turn the plane about its ${h.i === 0 ? "x (X Angle)" : "y (Y Angle)"}; it holds at every 5°. Hold Alt or Ctrl to turn freely.`;

/** Where the view line through `q` meets the plane through `o`. */
function onto(q: V3, o: V3, n: V3): V3 | null {
  const c = camera.get(), dir = c.perspective ? sub(q, eye(c)) : axes(c).back, den = dot(dir, n);
  return Math.abs(den) < 1e-9 * Math.max(1, len3(dir)) ? null : add(q, dir, dot(sub(o, q), n) / den);
}

export function SectionHandles() {
  const d = useStore((s) => s.dialog);
  const gen = useStore((s) => s.dialogGen);
  const busy = useStore((s) => s.busy);
  const plane = useStore((s) => dialogPreview(s)?.plane ?? null);
  useCameraFrames();
  // The X Angle a ring's drag began at, and where the pointer is with the angle it comes to.
  const pressed = useRef<number | null>(null);
  const [turning, setTurning] = useState<{ readonly text: string; readonly at: P } | null>(null);

  const dialog = isSectionDialog(d) ? d : null;
  const centre = dialog && !busy ? sectionCentre(dialog, plane, camera.get().target) : null;
  const vb = useCanvasValueBox(centre !== null, dialog?.base ? `${gen}|${dialog.base.label}` : null);
  if (!dialog?.base || !plane || !centre) return null;
  const s = useStore.getState(), numbers = sectionNumbers(dialog), at = sectionArrow(dialog, centre);
  if (!at || typeof numbers === "string") return null;

  const arrow: ArrowGeometry = { ...at, symmetric: false };
  const { bs, ts } = arrowOnScreen(arrow);
  const onDrag = (press: { geom: ArrowGeometry; gap: number }, p: P, free: boolean) => {
    const distance = dragTo(press.geom, press.gap, p, free);
    if (distance === null || distance === dialog.distance) return;
    vb.selectAfterDrag();
    s.patchDialog({ distance });
  };

  interface Turn { readonly at: readonly [number, number]; readonly centre: Vec3 }
  const onTurn = (st: Turn, h: TriadHandle, ch: TriadChange, p: P, free: boolean) => {
    if (ch.kind === "rotate" && (ch.axis === 0 || ch.axis === 1)) {
      const patch = ringDrag(dialog, st.at, ch.axis, ch.angle, free, st.centre);
      setTurning({ text: (ch.axis === 0 ? patch.xAngle : patch.yAngle)!, at: p });
      return s.patchDialog(patch);
    }
    if (ch.kind !== "translate" || h.kind !== "ball") return;
    const pivot = onto(add(st.centre, ch.delta), centre, plane.normal);
    if (pivot) s.patchDialog({ pivot });
  };

  // A slice's arrow, from wall to wall, beside the distance's.
  const perPx = mmPerPx(centre);
  const slice = plane.slice === undefined || perPx === null ? null : (() => {
    const aside = cross(plane.normal, axes(camera.get()).back), l = len3(aside);
    const base = add(centre, l > 1e-6 ? scale(aside, 1 / l) : axes(camera.get()).right, SLICE_ASIDE_PX * perPx);
    const shown = Math.max(plane.slice / 2, SLICE_MIN_PX * perPx), ends = [shown, -shown].map((t) => project(add(base, plane.normal, t))) as [P, P];
    return { geom: { base, n: plane.normal, length: plane.slice / 2, symmetric: false } satisfies ArrowGeometry, middle: project(base), ends };
  })();
  const rings = sectionRings(dialog, pressed.current ?? numbers.x);
  const box = valueBoxRect(ts, bs, vb.layout.size, vb.layout.dialog, { left: 0, top: 0, width: view.width, height: view.height });
  return (
    <>
      <svg className="section-handles" style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
        {dialog.showPlanes && sectionSquares(plane, centre, SQUARE_SHARE * halfHeight(camera.get())).map((q, i) => (
          <polygon key={i} points={pts(q.map((c) => project(c)))} fill="var(--text)" fillOpacity={0.09} stroke="var(--text)" strokeOpacity={0.43} strokeWidth={1.2} />
        ))}
        <Triad
          spec={{ center: centre, frame: rings, axes: [false, false, false], rings: [true, true, false] }}
          snap={null}
          tip={tip}
          start={(): Turn => ({ at: [numbers.x, numbers.y], centre })}
          onDragging={(on) => {
            pressed.current = on ? numbers.x : null;
            if (!on) setTurning(null);
          }}
          onChange={onTurn}
        />
        {ts && <ArrowGrip geom={arrow} bs={bs} ts={ts} onDrag={onDrag} title="Drag to move the plane (Ctrl/Cmd or Alt: free of the round steps)" />}
        <circle cx={bs.x} cy={bs.y} r={3.5} fill="var(--manipulator)" stroke="#fff" strokeWidth={1} />
        {slice && (
          <Grab
            className="extrude-grip"
            title="Drag to set the slice's thickness (Ctrl/Cmd or Alt: free of the round steps)"
            press={(p) => {
              const t = alongAt(slice.geom, p) ?? 0;
              return { geom: slice.geom, side: Math.sign(t) || 1, gap: pressGap({ ...slice.geom, length: Math.abs(slice.geom.length!) }, p) };
            }}
            drag={(st, p, free) => {
              const t = alongAt(st.geom, p);
              if (t !== null) s.patchDialog({ thickness: thicknessOf(Math.max(0, st.side * t), snapStep(halfHeight(camera.get())), free) });
            }}
            look={(active) => slice.ends.map((e, i) => <Arrow key={i} a={slice.middle} b={e} color={active ? "var(--accent)" : "var(--manipulator)"} />)}
          >
            <line data-handle="slice" x1={slice.ends[0].x} y1={slice.ends[0].y} x2={slice.ends[1].x} y2={slice.ends[1].y} stroke="transparent" strokeWidth={14} strokeLinecap="round" pointerEvents="stroke" />
          </Grab>
        )}
      </svg>
      <div ref={vb.box} className="canvas-value" style={{ left: box.left, top: box.top }} {...ownEvents}>
        <span className="lbl">Distance</span>
        <input ref={vb.input} type="text" aria-label="Distance (canvas)" value={dialog.distance} title={keyNames("how far the cut moves into the part; drag the arrow to set it (Ctrl/Cmd or Alt: free of the round steps)")} onChange={(e) => s.patchDialog({ distance: e.target.value })} />
      </div>
      {turning && <div className="coords" style={{ left: turning.at.x + 16, top: turning.at.y + 12 }}>{turning.text}</div>}
    </>
  );
}
