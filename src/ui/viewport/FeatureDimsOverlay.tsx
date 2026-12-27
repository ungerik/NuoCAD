// The clicked feature's dimensions over the model (featureDims.ts; ui-egui feature_dims.rs show and edit_box, browser.rs
// dims_overlay and sketch_shadow, upstream #6642, read at solidcraft 0b976da3, ATTRIBUTION.md): its sketch's dimensions as
// the open sketch draws its own, an extrude's distances as dimension lines whose arrowhead one drags, and its other values
// in a list. A click on any of them opens a box to type the value in. A hidden sketch shown by itself has its lines under
// its dimensions, faint. Colours: the dimension colour, the accent under the pointer and while dragged.

import { useEffect, useMemo, useRef, useState } from "react";
import type { SketchView } from "../../ops/cadops";
import { curvePolyline } from "../../sketch/geom";
import { usePrefs, type Prefs } from "../prefs";
import { useStore } from "../store";
import { layoutDimensions } from "../sketch/annotate";
import { dimensionBoxAt } from "../sketch/dims";
import { DimensionEditor, dimensionColour, DimShape, mmPerPx, startDimensionEdit, useDimEdit } from "../sketch/SketchOverlay";
import { projector } from "../sketch/tools";
import { ownEvents, useCameraFrames } from "./ExtrudeArrow";
import { applyValue, ARROW_PX, dragValue, editValue, endValueDrag, GRAB_PX, layoutValues, pressValue, startValueDrag, useFeatureDims, type Shown } from "./featureDims";
import { Grab } from "./Grab";
import { shownSketches } from "./planePick";
import { view } from "./view";

type P = { readonly x: number; readonly y: number };

/** A sketch dimension's box round its 13 px text (annotate.ts layoutDimensions): a character's width, the margin and half
 *  the height. */
const CHAR_PX = 7.6, PAD_PX = 3, HALF_H = 10;

const stop = (e: React.SyntheticEvent) => e.stopPropagation();

/** What takes a click on a value: the press starts no orbit or box, a double-click opens no window, and what lies under
 *  the value is not lit. */
const taken = (run: () => void) => ({
  onPointerDown: (e: React.PointerEvent) => e.button === 0 && stop(e),
  onPointerMove: (e: React.PointerEvent) => (stop(e), useStore.getState().setHover(null)),
  onDoubleClick: stop,
  onClick: run,
  style: { cursor: "pointer" },
  pointerEvents: "all" as const,
});

export function FeatureDimsOverlay() {
  const { feature, sketch, at, drag, edit, evaluated } = useFeatureDims();
  const snap = useStore((s) => s.snapshot);
  const pr = usePrefs((s) => s.prefs);
  useCameraFrames();
  if (!snap || (feature === null && sketch === null)) return null;
  const step = snap.steps.find((s) => s.stepId === feature && !s.retracted), sk = snap.sketches.find((k) => k.stepId === sketch);
  const values = step ? layoutValues(step, snap, { evaluated, at, live: drag }) : [];
  const editing = edit && values.find((v) => v.input.key === edit.key);
  return (
    <>
      <svg className="sketch-overlay feature-dims" style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
        {sk && step === undefined && !shownSketches().includes(sk) && <SketchShadow sk={sk} colour={dimensionColour(false, pr)} />}
        {sk && <SketchDims sk={sk} pr={pr} />}
        {values.map((v) => (
          <Value key={v.input.key} v={v} pr={pr} dragged={drag?.key === v.input.key} hidden={v === editing} />
        ))}
      </svg>
      {sk && <SketchDimEditor sk={sk} pr={pr} />}
      {editing && <ValueBox v={editing} text={edit.text} />}
    </>
  );
}

/** The dimensions of a finished sketch, each one's value taking a click. */
function SketchDims({ sk, pr }: { sk: SketchView; pr: Prefs }) {
  const edit = useDimEdit();
  const [hot, setHot] = useState<string | null>(null);
  const conflicting = new Set(sk.report.conflicting);
  return (
    <>
      {layoutDimensions(sk, projector(sk), mmPerPx(), pr).map((d) => (
        <g key={d.id} data-dimension={d.id}>
          <DimShape d={d} color={conflicting.has(d.id) ? "var(--error)" : hot === d.id ? "var(--accent)" : dimensionColour(d.driven, pr)} text={!(edit.sketch === sk.stepId && edit.id === d.id)} />
          <rect x={d.at.x - d.half.w} y={d.at.y - d.half.h} width={2 * d.half.w} height={2 * d.half.h} fill="none" {...taken(() => startDimensionEdit(d.id, sk.stepId))} onPointerEnter={() => setHot(d.id)} onPointerLeave={() => setHot(null)} />
        </g>
      ))}
    </>
  );
}

function SketchDimEditor({ sk, pr }: { sk: SketchView; pr: Prefs }) {
  const edit = useDimEdit();
  const d = edit.id !== null && edit.sketch === sk.stepId ? layoutDimensions(sk, projector(sk), mmPerPx(), pr).find((x) => x.id === edit.id) : undefined;
  return d ? <DimensionEditor at={dimensionBoxAt(d.at, false, view)} /> : null;
}

/** A hidden sketch's lines, faint like a shadow so that the model stays in front; construction and linked ones fainter. */
function SketchShadow({ sk, colour }: { sk: SketchView; colour: string }) {
  const lines = useMemo(() => sk.curves.map((c) => ({ id: c.id, reference: c.construction === true || c.link !== undefined, points: curvePolyline(sk, c) })), [sk]);
  const p = projector(sk);
  return (
    <g className="sketch-shadow" fill="none">
      {lines.map((l) => (
        <polyline key={l.id} points={l.points.map(p).flatMap((q) => (q ? [`${q.x},${q.y}`] : [])).join(" ")} stroke={l.reference ? "var(--sketch_construction)" : colour} strokeWidth={l.reference ? 1 : 1.5} strokeOpacity={l.reference ? 0.3 : 0.4} />
      ))}
    </g>
  );
}

/** Half the size of a value's box. */
const halfOf = (words: string, scale: number): { w: number; h: number } => ({ w: (words.length * CHAR_PX * scale) / 2 + PAD_PX, h: HALF_H * scale });

/** One of the feature's values: its dimension line with the arrowhead that drags it, or its row of the list. */
function Value({ v, pr, dragged, hidden }: { v: Shown; pr: Prefs; dragged: boolean; hidden: boolean }) {
  const [hot, setHot] = useState(false);
  const moved = useRef(false);
  const scale = pr.dimension_text_scale, half = halfOf(v.words, scale);
  const middle = { x: v.line ? v.at.x + half.w : v.at.x - half.w, y: v.at.y };
  const colour = hot || dragged ? "var(--accent)" : dimensionColour(false, pr);
  const open = () => editValue(v.input);
  const { line } = v;
  const behind = (by: number): P => ({ x: line!.tip.x - line!.toward.x * by, y: line!.tip.y - line!.toward.y * by });
  const head = () => {
    const back = behind(ARROW_PX), n = { x: -line!.toward.y, y: line!.toward.x }, w = ARROW_PX / 3;
    return [line!.tip, { x: back.x + n.x * w, y: back.y + n.y * w }, { x: back.x - n.x * w, y: back.y - n.y * w }].map((q) => `${q.x},${q.y}`).join(" ");
  };
  // An expression has no handle: a drag would replace the parameter it reads.
  const grip = line && v.input.text === null ? behind(ARROW_PX / 2) : null;
  return (
    <g data-value={v.input.key} onPointerEnter={() => setHot(true)} onPointerLeave={() => setHot(false)}>
      {line && (
        <g stroke={colour} fill={colour} strokeWidth={1}>
          {[...line.out, [line.start, line.tip] as const].map(([a, b], i) => (
            <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
          ))}
          <polygon points={head()} stroke="none" />
        </g>
      )}
      {!hidden && (
        <>
          <rect x={middle.x - half.w} y={middle.y - half.h} width={2 * half.w} height={2 * half.h} rx={2} className="dimbox" />
          <text x={middle.x} y={middle.y + 5 * scale} textAnchor="middle" className="dimtext" fill={colour} style={scale === 1 ? undefined : { fontSize: `${13 * scale}px` }}>
            {v.words}
          </text>
          <rect data-value-text={v.input.key} x={middle.x - half.w} y={middle.y - half.h} width={2 * half.w} height={2 * half.h} fill="none" {...taken(open)} />
        </>
      )}
      {grip && (
        <g
          // A pointer taken away without a release gives the drag up: only a release changes the value.
          onPointerCancelCapture={() => useFeatureDims.setState({ drag: null })}
          onLostPointerCaptureCapture={() => useFeatureDims.getState().drag?.done || useFeatureDims.setState({ drag: null })}
          onPointerDownCapture={() => (moved.current = false)}
          onClick={() => moved.current || open()}
        >
          <Grab
            className="value-grip"
            title={`${v.input.label}: drag to change it (Ctrl/Cmd or Alt: free of the round steps), or click to type it`}
            press={(p) => pressValue(v, p)}
            drag={dragValue}
            onDragging={(on) => {
              if (on) (moved.current = true), startValueDrag(v);
              else void endValueDrag();
            }}
            look={() => null}
          >
            {[grip, line!.tip].map((q, i) => (
              <circle key={i} data-value-grip={i === 0 ? v.input.key : undefined} cx={q.x} cy={q.y} r={GRAB_PX} fill="none" pointerEvents="all" />
            ))}
          </Grab>
        </g>
      )}
    </g>
  );
}

/** The box a click opened at a value: Enter changes it, Esc or a press elsewhere leaves it. */
function ValueBox({ v, text }: { v: Shown; text: string }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => (input.current?.focus(), input.current?.select()), [v.input.key]);
  const close = () => useFeatureDims.setState({ edit: null });
  const width = 150, left = Math.max(0, Math.min(view.width - width, v.line ? v.at.x : v.at.x - width));
  return (
    <div className="canvas-value feature-value" style={{ left, top: Math.max(0, Math.min(view.height - 30, v.at.y - 15)) }} {...ownEvents}>
      <span className="lbl">{v.input.label}</span>
      <input
        ref={input}
        type="text"
        value={text}
        aria-label={v.input.label}
        onChange={(e) => useFeatureDims.setState((s) => ({ edit: s.edit && { ...s.edit, text: e.target.value } }))}
        onBlur={close}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") void applyValue();
          else if (e.key === "Escape") close();
        }}
      />
    </div>
  );
}
