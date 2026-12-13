// Trace Region over the viewport (docs/plans/2026-12-13-plan-scans.md, P5; upstream browser_canvas.rs at 0d753a90,
// trace_overlay and paint_marks): each region picked as a translucent fill in its row's colour, the highlighted one
// stronger and on top; the outlines Trace would make (canvasTracePreview.ts) in the accent colour; and the regions'
// points as numbered rings, the highlighted one in the accent colour. All on the plane the image is traced into.
// Upstream overlays each region's pixels; NuoCAD fills the outlines of each region's flood, which cover the same pixels.

import { useEffect, useReducer } from "react";
import { canvasById } from "../canvasActions";
import { traceRegionColor, useTracePreview } from "../canvasTracePreview";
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
  const ready = preview.state === "ready" && preview.canvas === v.id ? preview : null;
  const lines = ready?.lines ?? [];
  // A preview of other regions (a pick since) is not drawn: its rows would not match.
  const regions = ready && ready.regions.length === d.points.length ? ready.regions : [];
  const fill = (i: number) => {
    let path = "";
    for (const loop of regions[i] ?? []) {
      const pts = loop.map(at);
      if (pts.length < 3 || pts.some((s) => s === null)) continue;
      path += `M${pts.map((s) => `${s!.x},${s!.y}`).join("L")}Z`;
    }
    return path ? <path key={`r${i}`} className="trace-region-fill" d={path} fill={traceRegionColor(i)} fillOpacity={d.active === i ? 0.65 : 0.35} fillRule="evenodd" stroke="none" /> : null;
  };
  // The highlighted region last, so it wins where regions overlap.
  const order = regions.map((_, i) => i).filter((i) => i !== d.active);
  if (d.active !== null && d.active < regions.length) order.push(d.active);
  return (
    <svg className="trace-region" style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none" }} aria-hidden="true">
      {order.map(fill)}
      {lines.map((l, i) => {
        const pts = l.map(at);
        if (pts.some((s) => s === null)) return null;
        return <polyline key={i} points={pts.map((s) => `${s!.x},${s!.y}`).join(" ")} fill="none" stroke="var(--accent)" strokeWidth={2} />;
      })}
      {d.points.map((p, i) => {
        const s = at([p[0], p[1]]);
        if (!s) return null;
        const active = d.active === i;
        return (
          <g key={i}>
            <circle cx={s.x} cy={s.y} r={7} fill="none" stroke={active ? "var(--accent)" : "var(--sel_edge)"} strokeWidth={active ? 2 : 1.5} />
            <circle cx={s.x} cy={s.y} r={2.5} fill={active ? "var(--accent)" : "var(--sel_vertex)"} />
            <text x={s.x + 10} y={s.y - 10} fill={active ? "var(--accent)" : "var(--text)"} fontSize={12} fontWeight={600}>{i + 1}</text>
          </g>
        );
      })}
    </svg>
  );
}
