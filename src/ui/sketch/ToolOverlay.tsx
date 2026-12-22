// What a sketch tool draws, ported from ui-egui tools.rs preview (812-906) and sketch_dims.rs show (425-493): the shape
// being drawn as a 1.5 px `rubber_band` curve in the scene, the dashed inference guide, and over the canvas the cursor
// ring (r 3, r 6 when snapped) and the snap label at +(12,-24) for every tool, the coordinates at the pointer + (26,10)
// (readout.ts), the "H"/"V" hint of an axis-aligned line, the value boxes next to what they measure, and the Dimension tool's value box beside its text while
// the text follows the pointer, over it once a click pins it (dim_view.rs edit_box).

import { useEffect, useMemo, useRef } from "react";
import type { Vec2 } from "../../kernel/types";
import { useThree } from "@react-three/fiber";
import { escapeTwice } from "../actions";
import { useStore } from "../store";
import { useCadTokens } from "../theme/hooks";
import { camera, gridStep, halfHeight } from "../viewport/camera";
import { disposeMaterial, lineMaterial, segmentsWith, type LineStyle } from "../viewport/lines";
import type { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { useShallow } from "zustand/react/shallow";
import { toWorld } from "../viewport/scene";
import { pixelSize, view } from "../viewport/view";
import type { SketchModel } from "../../sketch/model";
import { axisAligned, boxesApart, centerArcSweep, dimensionBoxAt, live, lockedValue, polygonSides, roundedRadius, valueBoxAt, type Room } from "./dims";
import { draftView } from "./draft";
import { useDrawingLineType } from "./lineType";
import type { DimView } from "./annotate";
import { READOUT, readoutText } from "./readout";
import { lineBoxPositions, polygonBoxPositions } from "./boxPlacement";
import { arcPoints, arcThrough, asModel, type P2 } from "../../sketch/geom";
import { circle3Outline, polygonOutline, rectangle3Outline, roundedOutline, slotCentres, slotOutline, slotWidthAt, tangentArcOutline } from "./outlines";
import { extendEndAt, extendPreview, trimPiece } from "../../sketch/modify";
import { activeSketch, commitDimension, cycleBox, enterBoxes, offeredMidpoint, projector, setBox, setDimensionText, shownPoint, splineClosing, toolEscape, toSketch, TOOLS, useTool, type LiveDimension, type ToolState, clickThroughBox, sketchPointAt } from "./tools";
import { ellipseOutline, isSplineTool, splinePreview } from "./splineTool";
import { lineMidpoint } from "./midpoints";
import type { SketchView } from "../../ops/cadops";

/** What a preview needs besides the points: the polygon's sides, a typed slot width, the open sketch (a tangent arc's
 *  start curve) and the first click's snap. */
export interface PreviewContext {
  readonly sides: number;
  readonly width: number | null;
  readonly sketch: SketchModel | null;
  readonly startRef?: string;
  /** A rounded rectangle's typed radius. */
  readonly radius?: number | null;
  /** How far the cursor has gone round a centre-point arc's centre (ToolState.arcTurn): its sign is the arc's way. */
  readonly arcTurn?: number;
}

/** The shape the tool would draw for the current hover, as polylines in sketch coordinates. */
export function previewPolylines(cmd: string, pts: readonly P2[], e: P2 | null, ctx: PreviewContext = { sides: 6, width: null, sketch: null }): P2[][] {
  if (!e || !pts.length) return [];
  const a = pts.at(-1)!;
  const some = (x: P2[] | null): P2[][] => (x ? [x] : []);
  switch (cmd) {
    case "sketch.line": return [[a, e]];
    case "sketch.rectangle.two_point": return [[a, [e[0], a[1]], e, [a[0], e[1]], a]];
    case "sketch.rectangle.rounded": return some(roundedOutline(a, e, ctx.radius ?? roundedRadius(a, e)));
    case "sketch.rectangle.center": {
      const hx = Math.abs(e[0] - a[0]), hy = Math.abs(e[1] - a[1]);
      return [[[a[0] - hx, a[1] - hy], [a[0] + hx, a[1] - hy], [a[0] + hx, a[1] + hy], [a[0] - hx, a[1] + hy], [a[0] - hx, a[1] - hy]]];
    }
    case "sketch.rectangle.three_point": return pts.length === 1 ? [[a, e]] : some(rectangle3Outline(pts[0]!, pts[1]!, e));
    case "sketch.circle.center": return [arcPoints(a, Math.hypot(e[0] - a[0], e[1] - a[1]), 0, 2 * Math.PI)];
    case "sketch.circle.two_point": return [arcPoints([(a[0] + e[0]) / 2, (a[1] + e[1]) / 2], Math.hypot(e[0] - a[0], e[1] - a[1]) / 2, 0, 2 * Math.PI)];
    case "sketch.circle.three_point": return pts.length === 1 ? [[a, e]] : some(circle3Outline(pts[0]!, pts[1]!, e));
    case "sketch.polygon.inscribed":
    case "sketch.polygon.circumscribed":
    case "sketch.polygon.edge": return some(polygonOutline(cmd, a, e, ctx.sides));
    case "sketch.slot.center_to_center":
    case "sketch.slot.overall":
    case "sketch.slot.center_point": {
      if (pts.length === 1) return cmd === "sketch.slot.center_point" ? [[[2 * a[0] - e[0], 2 * a[1] - e[1]], e]] : [[a, e]];
      const w = ctx.width ?? slotWidthAt(pts[0]!, pts[1]!, e);
      const c = slotCentres(cmd, pts[0]!, pts[1]!, w);
      return c ? some(slotOutline(c[0], c[1], w)) : [];
    }
    case "sketch.ellipse": return pts.length === 1 ? [[a, e]] : some(ellipseOutline(pts[0]!, pts[1]!, e));
    case "sketch.line.midpoint": return [[[2 * a[0] - e[0], 2 * a[1] - e[1]], e]];
    case "sketch.arc.tangent": return ctx.sketch && ctx.startRef ? some(tangentArcOutline(ctx.sketch, ctx.startRef, e)) : [];
    case "sketch.arc.three_point": {
      if (pts.length === 1) return [[a, e]];
      return [arcThrough(pts[0]!, pts[1]!, e) ?? [pts[0]!, pts[1]!]];
    }
    case "sketch.arc.center_point": {
      const c = pts[0]!;
      if (pts.length === 1) return [[c, e]];
      const r = Math.hypot(a[0] - c[0], a[1] - c[1]);
      const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
      // The way the cursor went round the centre (tools.rs preview_curve, upstream a95f30f18 #6645).
      const sweep = centerArcSweep(c, a, e, ctx.arcTurn ?? 0);
      return [arcPoints(c, r, a0, a0 + sweep), [c, a]];
    }
    default: return [];
  }
}

/**
 * The midpoint rings a tool shows (tools.rs preview): Horizontal/Vertical, Coincident and Dimension ring the midpoint
 * offered under the cursor (Horizontal/Vertical's and Coincident's Shift midpoint as an 8 px accent ring labelled
 * "Midpoint", the Dimension tool's snap as a snapped hover's r 6 ring labelled "Mid") and the midpoints picked (6 px
 * accent rings), the Dimension tool's first snap included. Sketch coordinates.
 */
export function midpointRings(cmd: string | null, st: Pick<ToolState, "picks" | "midSnap" | "hoverMid">, sk: SketchView): { offered: P2 | null; picked: P2[] } {
  if (cmd !== "sketch.constraint.horizontal_vertical" && cmd !== "sketch.constraint.coincident" && cmd !== "sketch.dimension") return { offered: null, picked: [] };
  const picked = [...st.picks, ...(cmd === "sketch.dimension" && st.midSnap && st.picks.length === 1 ? [st.midSnap] : [])].flatMap((p) => {
    const m = p.startsWith("mid:") ? lineMidpoint(sk, p.slice(4)) : null;
    return m ? [m] : [];
  });
  return { offered: offeredMidpoint(st)?.at ?? null, picked };
}

/** The open sketch the Dimension tool's picks are lit on: while a value is typed, as its preview leaves it (upstream
 *  b6f1641750, tools.rs preview from dim_view preview_world: the picked line's highlight stayed where the line was while
 *  the sketch was drawn at the typed value), else as it is. */
export function pickedOn(sk: SketchView, dim: LiveDimension | null, previewed: readonly SketchView[] | undefined): SketchView {
  return (dim?.typed && previewed?.find((k) => k.stepId === sk.stepId)) || sk;
}

/** The tool state the preview draws from: the pointer and the hovered curve only for the tools whose preview follows them
 *  (Trim's piece, Extend's growth, a spline closing on its first point), so a move re-renders the preview only when what
 *  it draws can change. */
export function previewState(cmd: string | null) {
  const curve = cmd === "sketch.trim" || cmd === "sketch.extend" || (cmd !== null && isSplineTool(cmd));
  return (s: ToolState) => ({ pts: s.pts, hover: s.hover, history: s.history, boxes: s.boxes, picks: s.picks, trimPath: s.trimPath, trimRemoved: s.trimRemoved, hoverHit: curve ? s.hoverHit : null, cursorPx: curve ? s.cursorPx : null, arcTurn: s.arcTurn });
}

export function ToolPreview() {
  const cmd = useStore((s) => s.tool);
  const theme = useStore((s) => s.theme);
  const themeId = useStore((s) => s.themeId);
  const tok = useCadTokens();
  useStore((s) => s.snapshot);
  const st = useTool(useShallow(previewState(cmd)));
  const lineType = useDrawingLineType();
  const invalidate = useThree((s) => s.invalidate);
  // One material per line style for the tool's lifetime (P3: a material made and freed on every move freed its GL
  // program, and the next frame compiled it again); the lines' geometry is per move.
  const mats = useRef<{ key: string; byStyle: Map<string, LineMaterial> }>({ key: "", byStyle: new Map() });
  useEffect(() => () => mats.current.byStyle.forEach(disposeMaterial), []);
  const drawn = useRef(false);
  const sk = activeSketch();
  // Only the tangent arc's preview, Trim's removed piece and Extend's growth read the sketch as a model: built once per
  // sketch, not on every pointer move, and not at all for the other tools.
  const model = useMemo(() => (sk && (cmd === "sketch.arc.tangent" || cmd === "sketch.trim" || cmd === "sketch.extend") ? asModel(sk) : null), [sk, cmd]);
  const extendCache = useRef<{ model: SketchModel; id: string; atB: boolean | null; piece: Vec2[] | null } | null>(null);
  const lines = useMemo(() => {
    if (!sk || !cmd) return [];
    // Another tool or theme: the materials of the last one go.
    const matKey = `${cmd}|${theme}|${themeId}|${tok.rubber_band}|${tok.preview_sketch}|${tok.error}`;
    if (mats.current.key !== matKey) {
      mats.current.byStyle.forEach(disposeMaterial);
      mats.current = { key: matKey, byStyle: new Map() };
    }
    const byStyle = mats.current.byStyle;
    const lineSegments = (positions: number[], style: LineStyle) => {
      const key = `${style.color}|${style.width}|${style.opacity ?? 1}|${style.depthTest ?? true}|${style.dashed ? "dashed" : ""}`;
      let m = byStyle.get(key);
      if (!m) byStyle.set(key, (m = lineMaterial(style)));
      if (style.dashed) [m.dashSize, m.gapSize] = [style.dashed.dash, style.dashed.gap];
      return segmentsWith(positions, m);
    };
    const e = shownPoint(cmd, st);
    const out = [];
    const segs = (poly: readonly P2[]) => poly.slice(1).flatMap((p, i) => {
      const a = toWorld(sk.frame, poly[i]!), b = toWorld(sk.frame, p);
      return [a.x, a.y, a.z, b.x, b.y, b.z];
    });
    const boxes = [...st.history, ...st.boxes];
    const ctx: PreviewContext = { sides: polygonSides(boxes), width: lockedValue(boxes, "Width"), sketch: model, radius: lockedValue(boxes, "Radius"), arcTurn: st.arcTurn, ...(st.pts[0]?.ref ? { startRef: st.pts[0].ref } : {}) };
    const closing = isSplineTool(cmd) && st.cursorPx ? splineClosing(sk, cmd, st, st.cursorPx.x, st.cursorPx.y) : false;
    const shape = (isSplineTool(cmd) ? splinePreview(cmd, st.pts.map((p) => p.pos), e, closing) : previewPolylines(cmd, st.pts.map((p) => p.pos), e, ctx)).flatMap(segs);
    // A Trim drag shows the pieces letting go removes, then its path (sketch_tools.rs show: 4 px `error` at 0.8, the path
    // 1.5 px `sketch_accent`).
    if (cmd === "sketch.trim" && st.trimPath) {
      const pieces = st.trimRemoved.flatMap(segs);
      if (pieces.length) out.push(lineSegments(pieces, { color: tok.error, width: 4, opacity: 0.8, depthTest: false }));
      if (st.trimPath.length > 1) out.push(lineSegments(segs(st.trimPath), { color: tok.sketch_accent, width: 1.5, depthTest: false }));
    }
    // Trim shows the piece a click removes (tools.rs Trim hover, upstream trim_piece).
    const at = cmd === "sketch.trim" && !st.trimPath && st.hoverHit?.kind === "curve" && st.cursorPx ? toSketch(sk, st.cursorPx.x, st.cursorPx.y) : null;
    if (at && st.hoverHit && model) {
      try {
        const piece = trimPiece(model, st.hoverHit.id, at).flatMap((q, i, all) => (i ? segs([all[i - 1]!, q]) : []));
        if (piece.length) out.push(lineSegments(piece, { color: tok.error, width: 3, depthTest: false }));
      } catch {
        // A curve the last edit removed: nothing to show until the next move.
      }
    }
    // Extend shows the line or arc a click adds, or the way its end moves (sketch_tools.rs extend_preview_piece, in
    // preview_new at 2 px); a pending Shift pick of the two-curve form hides it.
    const reach = cmd === "sketch.extend" && !st.picks.length && st.hoverHit?.kind === "curve" && st.cursorPx ? toSketch(sk, st.cursorPx.x, st.cursorPx.y) : null;
    if (reach && st.hoverHit && model) {
      // Worked out once per sketch, curve and growing end (sketch_tools.rs ExtendPreviewCache), not on every move.
      const atB = extendEndAt(model, st.hoverHit.id, reach), c = extendCache.current;
      const hit = c && c.model === model && c.id === st.hoverHit.id && c.atB === atB;
      const grown = hit ? c.piece : extendPreview(model, st.hoverHit.id, reach);
      if (!hit) extendCache.current = { model, id: st.hoverHit.id, atB, piece: grown };
      if (grown) out.push(lineSegments(segs(grown), { color: tok.preview_new, width: 2, depthTest: false }));
    }
    // In Construction mode the shape is dashed as construction curves are (tools.rs paint_sketch_path with the mode).
    const minor = gridStep(halfHeight(camera.get())).minor;
    const dashed = lineType === 1 ? { dashed: { dash: 0.3 * minor, gap: 0.2 * minor } } : {};
    if (shape.length) out.push(lineSegments(shape, { color: tok.rubber_band, width: 1.5, depthTest: false, ...dashed }));
    // The inference guide: dashed 1 px rubber_band, dash 5 gap 4 (in pixels, so in sketch units here).
    const g = st.hover?.guide;
    if (g) {
      const px = (2 * halfHeight(camera.get())) / Math.max(1, view.height);
      out.push(lineSegments(segs([g[0], g[1]]), { color: tok.rubber_band, width: 1, depthTest: false, dashed: { dash: 5 * px, gap: 4 * px } }));
    }
    for (const l of out) l.renderOrder = 10;
    return out;
  }, [sk, model, cmd, st, theme, themeId, tok, lineType]);
  useEffect(() => {
    // Nothing drawn before or now (a tool with no preview): no frame to render.
    if (lines.length || drawn.current) invalidate();
    drawn.current = lines.length > 0;
    return () => lines.forEach((l) => l.geometry.dispose());
  }, [lines, invalidate]);
  return (
    <>
      {lines.map((l, i) => (
        <primitive key={i} object={l} />
      ))}
    </>
  );
}

/** Whether a snapped sketch point lies under (x, y), viewport pixels. */
function pointUnder(x: number, y: number): boolean {
  const sk = activeSketch();
  return Boolean(sk && sketchPointAt(sk, x, y, { ctrl: false, alt: false, shift: false }, null)?.pointId);
}

function ValueBox(props: { text: string; locked: boolean; focused: boolean; title: string; pos: { left: number; top: number }; onText: (t: string) => void; onFocus: () => void; onTab: (back: boolean) => void; onEnter: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (props.focused && ref.current && document.activeElement !== ref.current) {
      ref.current.focus();
      ref.current.select(); // the whole text selected, so typing replaces it (sketch_dims.rs:262-276)
      ref.current.scrollLeft = 0;
    }
  }, [props.focused]);
  const { left, top } = props.pos;
  return (
    <input
      ref={ref}
      className={`valuebox ${props.locked ? "locked" : ""}`}
      style={{ left, top }}
      value={props.text}
      title={props.title}
      onChange={(e) => {
        // The live value keeps rewriting the box, so the first keystroke in a box not yet typed in replaces its text
        // (upstream selects the whole text for the same effect).
        const v = e.target.value;
        props.onText(!props.locked && v.startsWith(props.text) ? v.slice(props.text.length) : v);
      }}
      onFocus={props.onFocus}
      onPointerDown={(e) => {
        e.stopPropagation();
        // On a sketch point the press is the tool's click there, not an edit of the box (#10600).
        const vp = (e.currentTarget as HTMLElement).closest(".viewport")?.getBoundingClientRect();
        if (vp && pointUnder(e.clientX - vp.left, e.clientY - vp.top)) {
          e.preventDefault();
          void clickThroughBox(e.clientX - vp.left, e.clientY - vp.top, { ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, shift: e.shiftKey });
        }
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Tab") {
          e.preventDefault();
          props.onTab(e.shiftKey);
        } else if (e.key === "Enter") props.onEnter();
        else if (e.key === "Escape") escapeTwice(e.timeStamp), toolEscape(); // counts towards a double Esc (keys.ts)
      }}
    />
  );
}

export function ToolOverlay() {
  const cmd = useStore((s) => s.tool);
  const st = useTool();
  useStore((s) => s.snapshot);
  const preview = useStore((s) => s.preview);
  const sk = activeSketch();
  if (!cmd || !sk || !st.cursorPx) return null;
  const scr = projector(sk);
  const at = (p: P2) => scr(p) ?? { x: 0, y: 0 };
  // The point a drawing tool would place, else the snapped point under the pointer (every tool shows it, tools.rs preview).
  const e = TOOLS[cmd]?.kind === "draw" ? shownPoint(cmd, st) : (st.hover?.pos ?? null);
  const cursor = e ? at(e) : st.cursorPx;
  const drawing = cmd !== "sketch.dimension" && !cmd.startsWith("sketch.constraint.");
  const ring = st.hover?.label ? 6 : 3;
  // The Dimension tool's draft, drawn by the sketch overlay: the ring stays off its text, so it never covers the value
  // being placed (pointer_ring_shown), and a pinned value box sits over it.
  const lit = pickedOn(sk, st.dim, preview?.snapshot.sketches);
  const draft = st.dim ? draftView(st.dim, scr, pixelSize(camera.get()), lit === sk ? undefined : lit) : null;
  const ringShown = e !== null && !(draft && overDraft(draft, cursor));
  // Line exactly horizontal or vertical: "H"/"V" 12 px off the segment's midpoint (tools.rs:885-895).
  let hv: React.ReactNode = null;
  const last = st.pts.at(-1)?.pos;
  if (cmd === "sketch.line" && last && e) {
    const aligned = axisAligned(last, e);
    if (aligned !== null) {
      const m = at([(last[0] + e[0]) / 2, (last[1] + e[1]) / 2]);
      hv = <div className="hvhint" style={{ left: m.x + (aligned ? 0 : 12), top: m.y - (aligned ? 24 : 6) }}>{aligned ? "H" : "V"}</div>;
    }
  }
  let boxes: React.ReactNode = null;
  const corner = TOOLS[cmd]?.kind === "corner";
  if ((drawing && e && st.pts.length) || (corner && st.pts.length)) {
    const px = (2 * halfHeight(camera.get())) / Math.max(1, view.height);
    const c = st.pts[0]!.pos;
    // A corner tool's boxes stack beside the corner it picked.
    const values = corner ? st.boxes.map((_, i): P2 => [c[0] + 30 * px, c[1] - (14 + 30 * i) * px]) : livePositions(cmd, st, e!);
    // Each box off the pointer, and none on another (sketch_dims.rs in_view, apart).
    const room = toolRoom(`${cmd}|${st.stage}|${st.pts.length}`);
    const positions = shapeBoxPositions(cmd, st, e!, at, room) ?? boxesApart(st.boxes.map((_, i) => (values[i] ? valueBoxAt(at(values[i]!), room, st.cursorPx) : null)), room);
    boxes = st.boxes.map((b, i) => {
      const pos = positions[i];
      if (!pos) return null;
      return (
        <ValueBox key={`${st.stage}-${i}`}
          text={b.text}
          locked={b.locked}
          focused={st.focus === i}
          title={b.label}
          pos={pos}
          onText={(t) => setBox(i, t)}
          onFocus={() => useTool.setState({ focus: i })}
          onTab={cycleBox}
          onEnter={() => void enterBoxes()}
        />
      );
    });
  }
  const dim = st.dim;
  const rings = midpointRings(cmd, st, lit);
  const mids = rings.picked.map(at);
  const offered = rings.offered ? at(rings.offered) : null;
  return (
    <>
      {(offered || mids.length > 0) && (
        <svg style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
          {/* tools.rs preview: Horizontal/Vertical's Shift midpoint gets the 8 px accent ring; the Dimension tool's "Mid"
          snap is an ordinary snapped hover (the r 6 rubber-band ring). */}
          {offered && cmd !== "sketch.dimension" && <circle cx={offered.x} cy={offered.y} r={8} fill="none" stroke="var(--accent)" strokeWidth={2} />}
          {mids.map((m, i) => (
            <circle key={i} cx={m.x} cy={m.y} r={6} fill="none" stroke="var(--accent)" strokeWidth={2} />
          ))}
        </svg>
      )}
      {offered && cmd !== "sketch.dimension" && (
        <div className="snaplabel" style={{ left: offered.x + 12, top: offered.y - 24 }}>
          Midpoint
        </div>
      )}
      {ringShown && (
        <svg style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
          <circle cx={cursor.x} cy={cursor.y} r={ring} fill="none" stroke="var(--rubber_band)" strokeWidth={1.5} />
        </svg>
      )}
      {/* The coordinates start READOUT from the pointer, clear of the arrow (tool_cursor.rs readout_at, upstream #9480). */}
      {e && (
        <div className="coords" style={{ left: st.cursorPx.x + READOUT.x, top: st.cursorPx.y + READOUT.y }}>
          {readoutText(e)}
        </div>
      )}
      {st.hover?.label && !(cmd === "sketch.constraint.horizontal_vertical" && offered) && (
        <div className="snaplabel" style={{ left: cursor.x + 12, top: cursor.y - 24 }}>
          {st.hover.label}
        </div>
      )}
      {hv}
      {boxes}
      {dim && <DimValueBox dim={dim} at={dim.pinned ? (draft?.at ?? (dim.at ? at(dim.at) : st.cursorPx)) : st.cursorPx} />}
    </>
  );
}

/** Whether the ring at `ring` is on the draft's text, grown by the ring's reach (6 px and half its 1.5 px stroke,
 *  tools.rs pointer_ring_shown, upstream #14467). */
function overDraft(draft: DimView, ring: { x: number; y: number }): boolean {
  const reach = 6 + 1.5 / 2;
  return Math.abs(ring.x - draft.at.x) <= draft.half.w + reach && Math.abs(ring.y - draft.at.y) <= draft.half.h + reach;
}

/** The Dimension tool's value: the same widget as the click-to-edit editor (`.dimeditor`, dim_view.rs edit_box), beside
 *  the pointer while the text follows it and over the text once a click pins it. It keeps the keyboard when a click pins
 *  the text, and its whole value stays selected until a key is typed, so typing replaces it. */
function DimValueBox({ dim, at }: { dim: LiveDimension; at: { x: number; y: number } }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || document.activeElement === el) return;
    el.focus();
    if (!dim.typed) el.select();
  }, [dim.pinned, dim.at, dim.typed]);
  const { left, top } = dimensionBoxAt(at, !dim.pinned, view);
  return (
    <input
      ref={ref}
      className="dimeditor"
      style={{ left, top }}
      value={dim.text}
      title="Dimension"
      onChange={(e) => {
        const v = e.target.value;
        setDimensionText(!dim.typed && v.startsWith(dim.text) ? v.slice(dim.text.length) : v);
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") void commitDimension();
        else if (e.key === "Escape") escapeTwice(e.timeStamp), toolEscape(); // counts towards a double Esc (keys.ts)
      }}
    />
  );
}

/** The Line and Polygon tools' boxes placed on screen clear of the shape and of each other (boxPlacement.ts, upstream
 *  7c4156c0d, ec526d2b3); null for the other tools, whose boxes follow dims.ts live. */
function shapeBoxPositions(cmd: string, st: ReturnType<typeof useTool.getState>, e: P2, at: (p: P2) => { x: number; y: number }, room: Room): ({ left: number; top: number } | null)[] | null {
  const a = st.pts.at(-1)?.pos;
  if (!a || !st.boxes.length) return null;
  if (cmd === "sketch.line" || (cmd === "sketch.line.midpoint" && st.pts.length === 1)) {
    const from: P2 = cmd === "sketch.line" ? a : [2 * a[0] - e[0], 2 * a[1] - e[1]];
    return lineBoxPositions(at(from), at(e), room).slice(0, st.boxes.length);
  }
  if (cmd.startsWith("sketch.polygon.") && st.pts.length === 1) {
    const ring = previewPolylines(cmd, [a], e, { sides: polygonSides([...st.history, ...st.boxes]), width: null, sketch: null })[0];
    if (!ring?.length) return null;
    const s = ring.map(at);
    const lo = { x: Math.min(...s.map((q) => q.x)), y: Math.min(...s.map((q) => q.y)) }, hi = { x: Math.max(...s.map((q) => q.x)), y: Math.max(...s.map((q) => q.y)) };
    return polygonBoxPositions(lo, hi, st.boxes.length, room);
  }
  return null;
}

/** The last room measured, and what it was measured for. */
let measured: { key: string; room: Room } | null = null;

/** The viewport less what floats over it, as the value boxes see it (dims.ts Room): the Sketch Palette, a docked
 *  dialog, the compass and the nav bar, measured in viewport pixels. Measuring forces a layout, and the overlay renders
 *  on every pointer move, so it is measured again only when `gesture` (the tool, its stage and its clicks), the view's
 *  size or the open dialog changed: what floats over the view does not move while the pointer draws in it. */
function toolRoom(gesture: string): Room {
  const { dialog, dialogGen } = useStore.getState();
  const key = `${gesture}|${view.width}x${view.height}|${dialog ? dialogGen : "-"}`;
  if (measured?.key === key) return measured.room;
  const vp = typeof document === "undefined" ? null : document.querySelector(".viewport");
  const r = vp?.getBoundingClientRect();
  const obstacles = vp && r ? [...vp.querySelectorAll(".palette, .dialog, .compass, .navbar")].map((el) => {
    const b = el.getBoundingClientRect();
    return { left: b.left - r.left, top: b.top - r.top, width: b.width, height: b.height };
  }) : [];
  const room = { width: view.width, height: view.height, obstacles };
  measured = { key, room };
  return room;
}

/** Where each value box sits (sketch coordinates), from dims.ts live. */
function livePositions(cmd: string, st: ReturnType<typeof useTool.getState>, e: P2): P2[] {
  const px = (2 * halfHeight(camera.get())) / Math.max(1, view.height);
  return live(cmd, st.pts.map((p) => p.pos), e, px).map((v) => v.at);
}
