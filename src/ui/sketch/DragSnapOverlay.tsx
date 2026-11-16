// The snap of a sketch drag in progress, ported from ui-egui drag_snap.rs show: the dashed guides of lining up (1 px
// rubber_band, dash 5 gap 4), a 6 px accent ring on where the point goes and its label ("Pt", "Mid", "On") in an
// accent_soft chip at +(12, -24).

import { useEffect, useReducer } from "react";
import { useStore } from "../store";
import { camera } from "../viewport/camera";
import { useDragSnap } from "./drag";
import { snapLabel } from "./dragSnap";
import { activeSketch, projector } from "./tools";

export function DragSnapOverlay() {
  const snap = useDragSnap((s) => s.snap);
  useStore((s) => s.snapshot);
  // A wheel zoom mid-drag moves where the snap shows on screen before the pointer moves again.
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => camera.subscribe(tick), []);
  const sk = activeSketch();
  if (!snap || !sk) return null;
  const scr = projector(sk);
  const at = scr(snap.at);
  if (!at) return null;
  const label = snapLabel(snap);
  return (
    <>
      <svg className="dragsnap" style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
        {snap.guides.map(([a, b], i) => {
          const p = scr(a), q = scr(b);
          return p && q ? <line key={i} x1={p.x} y1={p.y} x2={q.x} y2={q.y} stroke="var(--rubber_band)" strokeWidth={1} strokeDasharray="5 4" /> : null;
        })}
        <circle cx={at.x} cy={at.y} r={6} fill="none" stroke="var(--accent)" strokeWidth={1.5} />
      </svg>
      {label && (
        <div className="snaplabel" style={{ left: at.x + 12, top: at.y - 24 }}>
          {label}
        </div>
      )}
    </>
  );
}
