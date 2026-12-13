// Trace Region over the viewport (docs/plans/2026-12-13-plan-scans.md, P5; upstream browser_canvas.rs paint_marks): the
// shapes picked as rings with a dot, numbered, and the outlines Trace would make (canvasTracePreview.ts) in the accent
// colour, on the plane the image is traced into.

import { useEffect, useReducer } from "react";
import { canvasById } from "../canvasActions";
import { useTracePreview } from "../canvasTracePreview";
import { useStore } from "../store";
import { camera } from "./camera";
import { toScreen } from "./view";
import type { Frame, Vec2, Vec3 } from "../../kernel/types";

const world = (f: Frame, p: Vec2): Vec3 => [f.origin[0] + p[0] * f.xDir[0] + p[1] * f.yDir[0], f.origin[1] + p[0] * f.xDir[1] + p[1] * f.yDir[1], f.origin[2] + p[0] * f.xDir[2] + p[1] * f.yDir[2]];

export function TraceRegionOverlay() {
  const d = useStore((s) => (s.dialog?.kind === "traceCanvas" ? s.dialog : null));
  const preview = useTracePreview((p) => p.preview);
  useStore((s) => s.snapshot);
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => camera.subscribe(tick), []);
  if (!d) return null;
  const v = canvasById(d.canvas);
  if (!v) return null;
  const at = (p: Vec2) => toScreen(world(v.frame, p));
  const lines = preview.state === "ready" && preview.canvas === v.id ? preview.lines : [];
  return (
    <svg className="trace-region" style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none" }} aria-hidden="true">
      {lines.map((l, i) => {
        const pts = l.map(at);
        if (pts.some((s) => s === null)) return null;
        return <polyline key={i} points={pts.map((s) => `${s!.x},${s!.y}`).join(" ")} fill="none" stroke="var(--accent)" strokeWidth={2} />;
      })}
      {d.points.map((p, i) => {
        const s = at([p[0], p[1]]);
        if (!s) return null;
        return (
          <g key={i}>
            <circle cx={s.x} cy={s.y} r={7} fill="none" stroke="var(--text)" strokeWidth={2} />
            <circle cx={s.x} cy={s.y} r={2} fill="var(--text)" />
            {d.points.length > 1 && <text x={s.x + 10} y={s.y - 10} fill="var(--text)" fontSize={12} fontWeight={600}>{i + 1}</text>}
          </g>
        );
      })}
    </svg>
  );
}
