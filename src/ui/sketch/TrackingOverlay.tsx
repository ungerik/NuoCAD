// The alignment guides (tracking.ts) over the viewport: 1 px dashed rubber_band lines (dash 5, gap 4) from each remembered
// reference to the pointer's foot on its axis, with a 4 px ring at the reference (inference.rs track_and_show).
// Upstream read at solidcraft 578451de (ATTRIBUTION.md).

import { useStore } from "../store";
import { prefs, snapSuppressed } from "../prefs";
import { EMPTY_TRACKING, track, useTracking } from "./tracking";
import { activeSketch, hidesLinked, projector, TOOLS, toSketch, type Mods } from "./tools";

/** The pointer moved to (x, y) over the viewport: the references and guides follow it. Snapping turned off (the "Hold to
 *  stop snapping" keys), a drag, no open sketch, or Center and midpoint guides off in Preferences clears them
 *  (inference.rs track_and_show). */
export function trackPointer(x: number, y: number, mods: Mods, dragging: boolean): void {
  const sk = activeSketch();
  const p = prefs();
  if (!sk || dragging || !p.sketch_tracking_guides || snapSuppressed(mods) || !useStore.getState().snap) {
    // The references stay while the sketch is open and no drag runs; nothing is set when nothing changes, so a held
    // Ctrl does not re-render the guides on every move.
    const cur = useTracking.getState();
    const tracking = sk && !dragging ? cur.tracking : EMPTY_TRACKING;
    if (cur.guides.length || tracking !== cur.tracking) useTracking.setState({ tracking, guides: [] });
    return;
  }
  const tool = useStore.getState().tool;
  // Guides from sketch points too (Preferences), while a drawing tool waits for a point.
  const points = p.sketch_tracking_points && tool !== null && TOOLS[tool]?.kind === "draw";
  const r = track(useTracking.getState().tracking, sk, projector(sk), { x, y }, toSketch(sk, x, y), points, hidesLinked(sk));
  const prev = useTracking.getState();
  if (r.guides.length || prev.guides.length || r.tracking.anchor !== prev.tracking.anchor || r.tracking.previous !== prev.tracking.previous) useTracking.setState(r);
}

/** The pointer left the viewport: the guides go, the references stay. */
export function trackLeave(): void {
  if (useTracking.getState().guides.length) useTracking.setState({ guides: [] });
}

export function TrackingOverlay() {
  const guides = useTracking((s) => s.guides);
  useStore((s) => s.snapshot);
  const sk = activeSketch();
  if (!sk || !guides.length) return null;
  const p = projector(sk);
  return (
    <svg style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
      {guides.map(([a, b], i) => {
        const sa = p(a), sb = p(b);
        if (!sa || !sb) return null;
        return (
          <g key={i} stroke="var(--rubber_band)" fill="none" strokeWidth={1}>
            <line x1={sa.x} y1={sa.y} x2={sb.x} y2={sb.y} strokeDasharray="5 4" />
            <circle cx={sa.x} cy={sa.y} r={4} />
          </g>
        );
      })}
    </svg>
  );
}
