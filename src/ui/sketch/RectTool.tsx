// What the rectangle tool draws: the rubber band in the scene (1.5 px `rubber_band`, tools.rs:812-906), and over the
// canvas the cursor ring (r 3, r 6 when snapped), the coordinate label at +(10,10), the snap glyph at +(12,-24) and
// the Width / Height value boxes 20 px off their sides (sketch_dims.rs:187, 425-493).

import { useEffect, useMemo, useRef } from "react";
import { useThree } from "@react-three/fiber";
import { useStore } from "../store";
import { THEMES } from "../theme";
import { disposeLine, lineSegments } from "../viewport/lines";
import { toWorld } from "../viewport/scene";
import { project } from "../viewport/view";
import { activeSketch, cycleRectFocus, placeSecond, rectEscape, secondCorner, setRectValue, useRectTool } from "./rect";

export function RectRubberBand() {
  const tool = useStore((s) => s.tool);
  const theme = useStore((s) => s.theme);
  const st = useRectTool();
  const invalidate = useThree((s) => s.invalidate);
  const sk = activeSketch();
  const line = useMemo(() => {
    if (!sk || !tool?.first || !st.cursor) return null;
    const p1 = secondCorner(tool.first, st) ?? st.cursor;
    const [x0, y0] = tool.first, [x1, y1] = p1;
    const c = [toWorld(sk.frame, [x0, y0]), toWorld(sk.frame, [x1, y0]), toWorld(sk.frame, [x1, y1]), toWorld(sk.frame, [x0, y1])];
    const pos = [0, 1, 1, 2, 2, 3, 3, 0].flatMap((i) => [c[i]!.x, c[i]!.y, c[i]!.z]);
    const l = lineSegments(pos, { color: THEMES[theme].rubber_band, width: 1.5, depthTest: false });
    l.renderOrder = 10;
    return l;
  }, [sk, tool, st, theme]);
  useEffect(() => {
    invalidate();
    return () => {
      if (line) disposeLine(line);
    };
  }, [line, invalidate]);
  return line ? <primitive object={line} /> : null;
}

function ValueBox({ which, at }: { which: "width" | "height"; at: { x: number; y: number } }) {
  const st = useRectTool();
  const ref = useRef<HTMLInputElement>(null);
  const focused = st.focus === which;
  useEffect(() => {
    if (focused && ref.current && document.activeElement !== ref.current) {
      ref.current.focus();
      ref.current.select(); // the whole text selected, so typing replaces it (sketch_dims.rs:262-276)
    }
  }, [focused]);
  return (
    <input
      ref={ref}
      className={`valuebox ${st.locked[which] ? "locked" : ""}`}
      style={{ left: at.x - 34, top: at.y - 11 }}
      value={st[which]}
      title={which === "width" ? "Width" : "Height"}
      onChange={(e) => {
        // The live value keeps rewriting the box, so the first keystroke in a box not yet typed in replaces its text
        // (upstream selects the whole text for the same effect, sketch_dims.rs:262-276).
        const v = e.target.value, old = st[which];
        setRectValue(which, !st.locked[which] && v.startsWith(old) ? v.slice(old.length) : v);
      }}
      onFocus={() => useRectTool.setState({ focus: which })}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Tab") {
          e.preventDefault();
          cycleRectFocus(e.shiftKey);
        } else if (e.key === "Enter") void placeSecond();
        else if (e.key === "Escape") rectEscape();
      }}
    />
  );
}

export function RectToolOverlay() {
  const tool = useStore((s) => s.tool);
  const st = useRectTool();
  useStore((s) => s.snapshot);
  const sk = activeSketch();
  if (!tool || !sk || !st.cursorPx) return null;
  const ring = st.label ? 6 : 3;
  const cursorScreen = st.cursor ? project(toWorld(sk.frame, st.cursor).toArray() as [number, number, number]) : st.cursorPx;
  let boxes: React.ReactNode = null;
  if (tool.first && st.cursor) {
    const p1 = secondCorner(tool.first, st) ?? st.cursor;
    const [x0, y0] = tool.first, [x1, y1] = p1;
    const scr = (u: number, v: number) => project(toWorld(sk.frame, [u, v]).toArray() as [number, number, number]);
    const a = scr(x0, y0), b = scr(x1, y0), c = scr(x1, y1);
    const centre = scr((x0 + x1) / 2, (y0 + y1) / 2);
    // 20 px off the measured side, away from the rectangle's centre.
    const off = (m: { x: number; y: number }) => {
      const dx = m.x - centre.x, dy = m.y - centre.y, l = Math.hypot(dx, dy) || 1;
      return { x: m.x + (dx / l) * 20, y: m.y + (dy / l) * 20 };
    };
    boxes = (
      <>
        <ValueBox which="width" at={off({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })} />
        <ValueBox which="height" at={off({ x: (b.x + c.x) / 2, y: (b.y + c.y) / 2 })} />
      </>
    );
  }
  return (
    <>
      <svg style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
        <circle cx={cursorScreen.x} cy={cursorScreen.y} r={ring} fill="none" stroke="var(--rubber_band)" strokeWidth={1.5} />
      </svg>
      {st.cursor && (
        <div className="coords" style={{ left: cursorScreen.x + 10, top: cursorScreen.y + 10 }}>
          {st.cursor[0].toFixed(2)}, {st.cursor[1].toFixed(2)}
        </div>
      )}
      {st.label && (
        <div className="snaplabel" style={{ left: cursorScreen.x + 12, top: cursorScreen.y - 24 }}>
          {st.label}
        </div>
      )}
      {boxes}
    </>
  );
}
