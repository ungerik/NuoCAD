// A handle on the canvas overlay one presses and drags (the Extrude and Emboss arrows, the Emboss marker and ring): its
// hover, its press, its drag past the threshold and its end, however the pointer leaves. Each handle says what a press
// keeps and what a drag writes; the look is drawn from whether the pointer is on it or presses it.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { DRAG_THRESHOLD_PX } from "../dialogs/extrudeArrow";
import { keyNames } from "../prefs";

export type P = { x: number; y: number };

/**
 * The handle: `look` is drawn under `children`, the transparent shapes that take the pointer. `press` keeps what the
 * drag needs from the press (a gap to the handle, the value at the press); `drag` writes each move past the threshold,
 * free of the round steps with Ctrl/Cmd or Alt held (prefs.rs manipulator_free_held). `onDragging` hears a drag start
 * and end, removal mid-drag included.
 *
 * The hover and the drag live and die with the handle: removed mid-drag or under the pointer (Enter or Esc from a value
 * box, OK computing), it never hears its pointerup or pointerleave, and the next dialog's handle starts afresh rather
 * than dragging on a hover with no button held.
 */
export function Grab<S>({ className, cursor = "grab", title, press, drag, onDoubleClick, onDragging, look, children }: {
  className: string;
  cursor?: string;
  title?: string;
  press: (p: P) => S;
  drag: (state: S, p: P, free: boolean) => void;
  onDoubleClick?: () => void;
  onDragging?: (dragging: boolean) => void;
  look: (active: boolean, dragging: boolean) => ReactNode;
  children: ReactNode;
}) {
  const [hot, setHot] = useState(false);
  const [dragging, setDragging] = useState(false);
  const held = useRef<{ pointerId: number; state: S; x0: number; y0: number; moved: boolean } | null>(null);
  const told = useRef(onDragging);
  told.current = onDragging;
  // Removed mid-drag: the owner hears the drag end.
  useEffect(() => () => void (held.current?.moved && told.current?.(false)), []);
  const local = (e: React.PointerEvent): P => {
    const r = (e.currentTarget as SVGGElement).ownerSVGElement!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const end = () => {
    const was = held.current?.moved === true;
    held.current = null;
    if (was) {
      setDragging(false);
      onDragging?.(false);
    }
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation(); // the viewport's own click or orbit does not start
    const p = local(e);
    held.current = { pointerId: e.pointerId, state: press(p), x0: p.x, y0: p.y, moved: false };
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    // Without a drag the move goes on to the viewport, which takes the hover off what is under the handle.
    const g = held.current;
    if (!g || g.pointerId !== e.pointerId) return;
    e.stopPropagation();
    // The button went up where no release reached the handle: the drag is over, and a hover drags nothing.
    if ((e.buttons & 1) === 0) {
      end();
      // The capture goes too: a browser releases it only on a release or a cancel, neither of which came, and a capture
      // left behind would send the next press anywhere in the viewport to the handle.
      const el = e.currentTarget as Element;
      if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
      return;
    }
    const p = local(e);
    if (!g.moved && Math.hypot(p.x - g.x0, p.y - g.y0) <= DRAG_THRESHOLD_PX) return;
    if (!g.moved) {
      g.moved = true;
      setDragging(true);
      onDragging?.(true);
    }
    drag(g.state, p, e.ctrlKey || e.metaKey || e.altKey);
  };
  const onPointerUp = (e: React.PointerEvent) => {
    if (held.current?.pointerId !== e.pointerId) return;
    e.stopPropagation();
    end();
  };

  return (
    <>
      {look(hot || held.current !== null, dragging)}
      <g
        className={className}
        style={{ cursor: dragging ? "grabbing" : cursor }}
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
        onDoubleClick={(e) => {
          e.stopPropagation();
          onDoubleClick?.();
        }}
      >
        {title && <title>{keyNames(title)}</title>}
        {children}
      </g>
    </>
  );
}
