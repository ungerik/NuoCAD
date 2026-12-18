// Calibrate's and Straighten's points over the viewport (browser_canvas.rs:1443-1491 at 54dafd856a4c): Point A and Point
// B as 7 px rings with a dot, labelled, the one the next click sets in the accent colour; the line from A to B, and while
// Straighten waits for B a 1.5 px accent line from A to the pointer; where a click would snap to a sketch point, a ring
// there.

import { useEffect, useReducer } from "react";
import { canvasById } from "../canvasActions";
import { useCanvasPointer } from "../canvases";
import { pointOf } from "../dialogs/canvas";
import { useStore } from "../store";
import { camera } from "./camera";
import { toScreen } from "./view";
import { toWorld } from "../../geom/frame";

export function CanvasPointsOverlay() {
  const d = useStore((s) => (s.dialog?.kind === "calibrateCanvas" || s.dialog?.kind === "straightenCanvas" ? s.dialog : null));
  const pointer = useCanvasPointer((p) => p.at);
  useStore((s) => s.snapshot);
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => camera.subscribe(tick), []);
  if (!d) return null;
  const v = canvasById(d.canvas);
  if (!v) return null;
  const at = (text: readonly [string, string]) => {
    const p = pointOf(text);
    return p ? toScreen(toWorld(v.plane, p)) : null;
  };
  const a = at(d.a), b = at(d.b);
  const here = pointer ? toScreen(pointer.world) : null;
  const rubber = d.kind === "straightenCanvas" && d.next === "b" && d.picked % 2 === 1;
  const marker = (p: { x: number; y: number } | null, label: string, next: boolean) =>
    p && (
      <g key={label}>
        <circle cx={p.x} cy={p.y} r={7} fill="none" stroke={next ? "var(--accent)" : "var(--text)"} strokeWidth={2} />
        <circle cx={p.x} cy={p.y} r={2} fill={next ? "var(--accent)" : "var(--text)"} />
        <text x={p.x + 10} y={p.y - 10} fill={next ? "var(--accent)" : "var(--text)"} fontSize={12} fontWeight={600}>
          {label}
        </text>
      </g>
    );
  return (
    <svg className="canvas-points" style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none" }} aria-hidden="true">
      {a && b && !rubber && <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="var(--text_dim)" strokeWidth={1} strokeDasharray="4 3" />}
      {a && here && rubber && <line x1={a.x} y1={a.y} x2={here.x} y2={here.y} stroke="var(--accent)" strokeWidth={1.5} />}
      {marker(a, "A", d.next === "a")}
      {marker(rubber ? null : b, "B", d.next === "b")}
      {here && pointer?.snapped && <circle cx={here.x} cy={here.y} r={6} fill="none" stroke="var(--sketch_projected)" strokeWidth={2} />}
    </svg>
  );
}
