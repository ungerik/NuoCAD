// The one-time notice offering to make a smooth-scrolling mouse wheel zoom (ui-egui viewport.rs transient_messages, its
// wheel hint toast, upstream 0efc31d7 #16464, read at b01cd951; the state is wheelHint.ts). Two buttons, "Make the wheel
// zoom" (Always zoom) and "Don't ask again", and a close that does what the second does. It is drawn only while the
// window has the focus, and goes by itself 30 s after it was first drawn unless the pointer is on it (a ring around the
// close counts the time down); leaving it, or the window losing the focus with the pointer on it, starts the 30 s
// again. Time with the window away counts, as upstream's `due` keeps `since`: a notice whose 30 s ran out meanwhile does
// not come back. Drawn in NuoCAD's own style: upstream's toast is under its brand licence.

import { useEffect, useState } from "react";
import { Button } from "../components/ui/button.js";
import { usePrefs } from "../prefs";
import { actOnWheelHint, hideWheelHint, SHOW_MS, useWheelHint, wheelHintPending } from "./wheelHint";

/** Whether the window has the keyboard focus now, followed as it changes. */
function useWindowFocused(): boolean {
  const [focused, setFocused] = useState(() => typeof document === "undefined" || document.hasFocus());
  useEffect(() => {
    const on = () => setFocused(true);
    const off = () => setFocused(false);
    addEventListener("focus", on);
    addEventListener("blur", off);
    return () => (removeEventListener("focus", on), removeEventListener("blur", off));
  }, []);
  return focused;
}

export function WheelHintNotice() {
  const state = useWheelHint();
  usePrefs((p) => p.prefs.browser_scroll_wheel + String(p.prefs.browser_wheel_hint_dismissed));
  const focused = useWindowFocused();
  const pending = wheelHintPending(state);
  // The countdown starts when the notice is first drawn, and again each time the pointer leaves it.
  const [since, setSince] = useState<number | null>(null);
  const [hovered, setHovered] = useState(false);
  const elapsed = since === null || hovered ? 0 : performance.now() - since;
  const shown = pending && focused && elapsed < SHOW_MS;
  useEffect(() => {
    // Answered, timed out or started over: a later notice counts its own 30 s. Losing the focus keeps the count.
    if (!pending) return void (setSince(null), setHovered(false));
    // Hidden by the blur, the notice gets no pointerleave: the blur is the leave (upstream hit-tests the pointer each
    // frame), so the count restarts from it and a notice the pointer left meanwhile still goes.
    if (!focused) return void (hovered && (setHovered(false), setSince(performance.now())));
    if (hovered) return;
    if (since === null) return setSince(performance.now());
    const t = setTimeout(hideWheelHint, Math.max(0, SHOW_MS - (performance.now() - since)));
    return () => clearTimeout(t);
  }, [pending, focused, since, hovered]);
  if (!shown) return null;
  return (
    <div
      className="wheel-hint"
      role="status"
      // The notice's own presses, double-clicks and scrolls do not reach the view under it (Dialogs.tsx, ExtrudeArrow.tsx).
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => (setHovered(false), setSince(performance.now()))}
    >
      <span className="wheel-hint-dot" aria-hidden="true" />
      <span className="wheel-hint-text">Scrolling is panning the view. Using a mouse with a smooth-scroll wheel?</span>
      <Button variant="unstyled" size="unstyled" className="wheel-hint-btn primary" onClick={() => actOnWheelHint("zoom")}>
        Make the wheel zoom
      </Button>
      <Button variant="unstyled" size="unstyled" className="wheel-hint-btn" onClick={() => actOnWheelHint("dismiss")}>
        Don't ask again
      </Button>
      <Button variant="unstyled" size="unstyled" className="wheel-hint-close" aria-label="Close" title="Don't ask again" onClick={() => actOnWheelHint("dismiss")}>
        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
          <circle key={since ?? 0} className={`wheel-hint-ring ${hovered ? "held" : ""}`} cx="10" cy="10" r="8.5" pathLength="100" style={{ animationDuration: `${SHOW_MS}ms`, animationDelay: `${-elapsed}ms` }} />
          <path d="M7 7l6 6M13 7l-6 6" />
        </svg>
      </Button>
    </div>
  );
}
