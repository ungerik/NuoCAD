// INSERT SVG and INSERT DXF (ui-egui dialogs_insert_drawing.rs at 54dafd856a4c, its DXF half at 0d753a90, with NuoCAD's
// filter set; a DXF has no Resolution or Size from row, upstream #20240): the picked file's placement
// rows, the plane of a new sketch when none is open, the filter (classes, stroke colours, layers, picks) with a preview
// of the file in which what the filter leaves out is ghosted, and a ghost of the placed result on the sketch plane. The
// insert is worked out here (planUnplaced once per file, filter and the fields that change what is inserted, then
// placeCheck for X, Y, Scale and Angle, as upstream's preview_placement), so its warnings and size refusals show before
// OK. With no sketch open OK sends the plane picked, and the insert makes its sketch there in the same undo step
// (upstream's `plane`). OK sends the filtered text, so the log holds what was inserted; Cancel changes nothing.

import { useEffect, useMemo, useRef, useState } from "react";
import type { Frame as PlaneFrame, Vec2 } from "../../kernel/types";
import type { SvgInsertPlan } from "../../sketch/drawing";
import { filterRows, removedElements, setRow, togglePick, unitKept, type DrawingClassified, type FilterRow } from "../../sketch/svgFilter";
import { Button, Input } from "../components/ui/index.js";
import { activeSketch } from "../sketch/tools";
import { formatBare, parseLength } from "../sketch/snap";
import { useStore, type Dialog } from "../store";
import { lookAtOpenedSketch } from "../viewTurns";
import { Frame } from "./Dialogs";
import {
  afterMeasure,
  createCall,
  dialogName,
  filteredText,
  formatOfDialog,
  geomPolyline,
  insertCall,
  insertIntent,
  insertParams,
  LIMIT_FIX,
  measured,
  namedPlaneFrame,
  dpiOf,
  explicitFrame,
  isExplicitPlane,
  naturalSize,
  pathData,
  placeCheck,
  planUnplaced,
  plannedPolyline,
  scaleForSize,
  scaleOf,
  sizeText,
  useInsertGhost,
  useInsertSvgSource,
  type InsertPlane,
  type InsertSvgState,
  type Measure,
} from "./insertSvg";

/** Above this many elements the preview draws the kept and the removed drawing as one path each, and does not take
 *  clicks: thousands of hit targets would make every change slow. */
export const PREVIEW_MAX_UNITS = 2000;
/** The ghost on the sketch plane stops after this many segments (a drawing that big is refused anyway). */
const GHOST_MAX_SEGMENTS = 200_000;

export function InsertSvgDialog({ d }: { d: Extract<Dialog, { kind: "insertSvg" }> }) {
  const s = useStore.getState();
  const source = useInsertSvgSource((x) => x.source);
  const sketchId = useStore((x) => x.snapshot?.state.activeSketch ?? null);
  const sketch = useStore((x) => (sketchId ? (x.snapshot?.sketches.find((k) => k.stepId === sketchId) ?? null) : null));
  const c = source?.classified ?? null;
  const filtered = useMemo(() => (c ? filteredText(c, d.filter) : ""), [c, d.filter]);
  const format = formatOfDialog(d);
  const dxf = format === "dxf";
  const dpi = dpiOf(d);

  // The drawing measured (sketch.drawing_bounds with `fit`) for the text and dpi sent: the size rows and Auto read it.
  const [measure, setMeasure] = useState<Measure | null>(null);
  const asked = useRef(0);
  useEffect(() => {
    if (dpi === null || !c) return;
    const n = ++asked.current;
    void s.read("sketch.drawing_bounds", dxf ? { text: filtered, format: "dxf", fit: true } : { text: filtered, dpi, fit: true }).then((r) => {
      if (n !== asked.current) return; // a later change asked again
      const m: Measure = { text: filtered, dpi, bounds: r.ok ? (r.value as Measure["bounds"]) : null, error: r.ok ? null : r.error.what };
      setMeasure(m);
      const now = useStore.getState().dialog;
      if (now?.kind !== "insertSvg") return;
      const patch = afterMeasure(now, m);
      if (patch) s.patchDialog(patch);
    });
  }, [filtered, dpi, c]);
  const current = measured(measure, filtered, dpi) ? measure : null;

  const params = useMemo(() => insertParams(d, filtered, current), [d, filtered, current]);
  // Planned once per file, filter and the fields that change what is inserted; X, Y, Scale and Angle only move that plan
  // (upstream preview_placement), so typing them does not read and plan the file again.
  const ready = typeof params === "string" ? null : params;
  const unplaced = useMemo(
    () => (ready ? planUnplaced(ready, format) : null),
    [ready === null, filtered, format, ready?.dpi, ready?.size_from, ready?.align, ready?.simplify, ready?.tolerance],
  );
  const check = useMemo(() => (ready && unplaced ? placeCheck(unplaced, ready, sketch) : null), [unplaced, ready?.at?.[0], ready?.at?.[1], ready?.scale, ready?.angle, ready?.fixed, sketch]);
  const problem = c?.error ? `the file cannot be read: ${c.error}` : current?.error ? current.error : typeof params === "string" ? params : check && "error" in check ? check.error : null;
  const waiting = typeof params === "string" && params.endsWith("…");

  useEffect(() => s.setDialogError(null), [JSON.stringify(params), sketchId]);
  useInsertGhostOf(d.plane, sketch?.frame ?? null, check && "plan" in check ? check.plan : null);

  const apply = async () => {
    if (typeof params === "string" || !check || "error" in check || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const still = () => useStore.getState().dialogGen === gen;
    // With no sketch open the insert makes one on the plane picked (upstream's `plane`): one call, one undo step.
    const open = !!useStore.getState().snapshot?.state.activeSketch;
    if (!open && !d.plane) return s.setDialogError("pick a plane or a flat face for the new sketch");
    const r = await s.mutate(insertCall(params, open ? null : d.plane, format), insertIntent(d));
    if (!r.ok || !still()) return;
    if (r.result.created_sketch) lookAtOpenedSketch(r.result.created_sketch);
    s.openDialog(null);
    const w = r.result.warnings;
    if (w.length) s.say(`${dialogName(d)}: imported with ${w.length} warning${w.length === 1 ? "" : "s"}: ${w[0]}`);
  };
  const okEnabled = !!c && !c.error && typeof params !== "string" && !!check && "plan" in check && (sketchId !== null || d.plane !== null);

  const natural = naturalSize(d, current);
  const scale = scaleOf(d);
  const patch = (p: Partial<InsertSvgState>) => s.patchDialog(p);
  const warnings = check && "plan" in check ? check.plan.warnings : [];

  return (
    <Frame title={dialogName(d).toUpperCase()} className="insert-svg" ok={{ enabled: okEnabled, run: () => void apply() }}>
      <span className="lbl">File</span>
      <span className="file" title={d.file}>{d.file}</span>
      {sketchId === null && <PlaneRow d={d} />}
      <span className="lbl" id="isvg-placeby">Place by</span>
      <div className="seg" role="group" aria-labelledby="isvg-placeby">
        {(["center", "origin"] as const).map((a) => (
          <Button key={a} variant="unstyled" size="unstyled" className="btn" aria-pressed={d.align === a} title={a === "center" ? "the middle of the drawing goes to X, Y" : "the file's own origin goes to X, Y"} onClick={() => patch({ align: a })}>
            {a === "center" ? "Middle" : "File origin"}
          </Button>
        ))}
      </div>
      <Field label="X" value={d.x} onChange={(x) => patch({ x })} title="where the drawing goes on the sketch (mm)" />
      <Field label="Y" value={d.y} onChange={(y) => patch({ y })} title="where the drawing goes on the sketch (mm)" />
      {!dxf && <Field label="Resolution" value={d.dpi} onChange={(v) => patch({ dpi: v })} title="dots per inch the file's pixel units are read at (96 is the CSS pixel)" />}
      <SizeField label="Width" natural={natural?.[0] ?? null} scale={scale} onScale={(v) => patch({ scale: v })} />
      <SizeField label="Height" natural={natural?.[1] ?? null} scale={scale} onScale={(v) => patch({ scale: v })} />
      <Field label="Scale" value={d.scale} onChange={(v) => patch({ scale: v })} title="sketch millimetres per millimetre of the drawing" />
      <Field label="Angle" value={d.angle} onChange={(v) => patch({ angle: v })} title="turns the drawing about X, Y (degrees)" />
      <span className="lbl">Simplify</span>
      <div className="pair">
        <label title={current?.bounds?.auto_simplify === undefined ? "no distance makes this drawing fit the sketch's limits" : "the smallest distance at which the drawing fits the sketch's limits"}>
          <input type="checkbox" checked={d.auto === true} disabled={current?.bounds?.auto_simplify === undefined} onChange={(e) => patch(e.target.checked ? { auto: true, simplify: String(current?.bounds?.auto_simplify ?? 0) } : { auto: false })} /> Auto
        </label>
        <Input unstyled numeric type="text" aria-label="Simplify" value={d.auto === true && current?.bounds?.auto_simplify !== undefined ? formatBare(current.bounds.auto_simplify) : d.simplify} title="straight runs within this distance (mm) become one line; 0 keeps every point" onChange={(e) => patch({ simplify: e.target.value, auto: false })} />
      </div>
      {!dxf && (
        <>
          <span className="lbl">Size from</span>
          <select value={d.sizeFrom} title="what Width and Height measure: the drawn geometry or the file's sheet (viewBox)" onChange={(e) => patch({ sizeFrom: e.target.value as "geometry" | "viewbox" })}>
            <option value="geometry">Geometry</option>
            <option value="viewbox">Sheet</option>
          </select>
        </>
      )}
      <Field label="Tolerance" value={d.tolerance} placeholder="0.0001 mm" onChange={(v) => patch({ tolerance: v })} title="ends closer than this (mm) become one point; empty: the default" />
      <span className="lbl">Fixed</span>
      <label title="fixes every point the drawing adds, so the solver leaves the traced geometry where it is">
        <input type="checkbox" checked={d.fixed} onChange={(e) => patch({ fixed: e.target.checked })} /> Fix points
      </label>
      {c && <FilterPanel d={d} c={c} />}
      {c && <Preview d={d} c={c} />}
      {current?.bounds && <span className="hint full">{`${current.bounds.edges} edge${current.bounds.edges === 1 ? "" : "s"} · ${formatBare(current.bounds.width)} × ${formatBare(current.bounds.height)} mm at scale 1`}</span>}
      {warnings.map((w, i) => (
        <span key={i} className="hint full">{w}</span>
      ))}
      {problem && !waiting && <div className="error full" role="alert">{problem}</div>}
      {problem && !waiting && check && "error" in check && check.limit && <span className="hint full">{LIMIT_FIX}</span>}
      {waiting && <span className="hint full">{params}</span>}
    </Frame>
  );
}

function Field(props: { label: string; value: string; onChange: (v: string) => void; title: string; placeholder?: string }) {
  return (
    <>
      <span className="lbl">{props.label}</span>
      <Input unstyled numeric type="text" aria-label={props.label} value={props.value} placeholder={props.placeholder} title={props.title} onChange={(e) => props.onChange(e.target.value)} />
    </>
  );
}

/** Width or Height: the natural size at the scale; typing one sets Scale (upstream size rows). Waits for the measure. */
function SizeField(props: { label: string; natural: number | null; scale: number | null; onScale: (scale: string) => void }) {
  const [typing, setTyping] = useState<string | null>(null);
  const shown = typing ?? (props.natural === null ? "" : sizeText(props.natural, props.scale));
  return (
    <>
      <span className="lbl">{props.label}</span>
      <Input unstyled
        numeric
        type="text"
        aria-label={props.label}
        value={shown}
        disabled={props.natural === null}
        placeholder={props.natural === null ? "measuring…" : undefined}
        title={`the drawing's ${props.label.toLowerCase()} on the sketch (mm); typing it sets Scale`}
        onChange={(e) => {
          setTyping(e.target.value);
          const next = props.natural === null ? null : scaleForSize(e.target.value, props.natural);
          if (next !== null) props.onScale(next);
        }}
        onBlur={() => setTyping(null)}
      />
    </>
  );
}

/** With no sketch open: the plane the new sketch goes on, picked in the view or the browser, or one of the buttons. */
function PlaneRow({ d }: { d: InsertSvgState }) {
  const s = useStore.getState();
  return (
    <>
      <span className="lbl">New sketch on</span>
      <div className={`chip ${d.plane ? "filled" : ""} active`} title="click a plane or a flat face in the viewport, or a plane in the browser">
        <span>↖ {d.planeLabel ?? "Select"}</span>
      </div>
      <div className="full" style={{ display: "flex", gap: 6 }}>
        {(["XY", "XZ", "YZ"] as const).map((p) => (
          <Button key={p} variant="unstyled" size="unstyled" className="btn" style={{ minWidth: 40 }} aria-pressed={d.plane === p} onClick={() => s.patchDialog({ plane: p, planeLabel: `${p} plane` })}>
            {p}
          </Button>
        ))}
      </div>
    </>
  );
}

function FilterPanel({ d, c }: { d: InsertSvgState; c: DrawingClassified }) {
  const s = useStore.getState();
  const rows = useMemo(() => filterRows(c, d.filter), [c, d.filter]);
  const groups: [FilterRow["group"], string][] = [["class", "Leave out"], ["colour", c.format === "dxf" ? "Colours" : "Stroke colours"], ["layer", "Layers"]];
  const set = (key: string, on: boolean) => s.patchDialog({ filter: setRow(d.filter, key, on) });
  return (
    <div className="full svg-filter" role="group" aria-label="Filter">
      {groups.map(([g, title]) => {
        const these = rows.filter((r) => r.group === g);
        if (!these.length) return null;
        return (
          <fieldset key={g}>
            <legend>{title}</legend>
            {these.map((r) => (
              <label key={r.key} className={`row ${r.count ? "" : "empty"}`} title={r.help}>
                <input type="checkbox" checked={r.on} disabled={!r.switchable} onChange={(e) => set(r.key, e.target.checked)} />
                {r.swatch !== undefined && <span className="swatch" style={r.swatch ? { background: r.swatch } : undefined} aria-hidden="true" />}
                <span className="name">{r.label}</span>
                {r.key === "tiny" && <TinyField d={d} />}
                <span className="count cad-num tabular-nums">{r.count}</span>
              </label>
            ))}
          </fieldset>
        );
      })}
    </div>
  );
}

/** The Tiny row's threshold, in percent of the drawing's diagonal. */
function TinyField({ d }: { d: InsertSvgState }) {
  const [typing, setTyping] = useState<string | null>(null);
  const shown = typing ?? formatBare(d.filter.tiny * 100);
  return (
    <span className="tiny" onClick={(e) => e.preventDefault()}>
      <Input unstyled
        numeric
        type="text"
        aria-label="Tiny threshold (% of the diagonal)"
        title="elements smaller than this share of the drawing's diagonal count as tiny"
        value={shown}
        onChange={(e) => {
          setTyping(e.target.value);
          const v = parseLength(e.target.value);
          if (v !== null && v >= 0 && v <= 100) useStore.getState().patchDialog({ filter: { ...d.filter, tiny: v / 100 } });
        }}
        onBlur={() => setTyping(null)}
      />
      %
    </span>
  );
}

/** The file as read, what the filter keeps drawn in the text colour and what it leaves out ghosted; a click on an
 *  element keeps or removes it (a pick, which wins over the rows). */
function Preview({ d, c }: { d: InsertSvgState; c: DrawingClassified }) {
  const s = useStore.getState();
  const polys = useMemo(() => c.units.map((u) => u.pieces.map((i) => geomPolyline(c.geometry[i]!))), [c]);
  const kept = useMemo(() => c.units.map((u) => unitKept(c, u, d.filter)), [c, d.filter]);
  if (!c.bounds) return <span className="hint full">Nothing in this file draws a curve.</span>;
  const [lo, hi] = c.bounds;
  const pad = Math.max(hi[0] - lo[0], hi[1] - lo[1], 1e-6) * 0.03;
  const box = `${lo[0] - pad} ${-hi[1] - pad} ${hi[0] - lo[0] + 2 * pad} ${hi[1] - lo[1] + 2 * pad}`;
  const many = c.units.length > PREVIEW_MAX_UNITS;
  const removed = removedElements(c, d.filter).length;
  const picks = Object.keys(d.filter.picks).length;
  const drawn = c.units.length - removed;
  return (
    <div className="full svg-preview">
      <svg viewBox={box} role="img" aria-label={`preview: ${drawn} of ${c.units.length} elements kept`} preserveAspectRatio="xMidYMid meet">
        <g transform="scale(1,-1)">
          {many ? (
            <>
              <path className="gone" d={pathData(polys.filter((_, i) => !kept[i]).flat())} />
              <path className="kept" d={pathData(polys.filter((_, i) => kept[i]).flat())} />
            </>
          ) : (
            c.units.map((u, i) => {
              const data = pathData(polys[i]!);
              return (
                <g key={u.el} className={kept[i] ? "kept" : "gone"} onClick={() => s.patchDialog({ filter: togglePick(c, d.filter, u.el) })}>
                  <title>{`${u.kind === "shape" || c.format === "dxf" ? (c.elements[u.el]?.name ?? "shape") : u.kind}${u.classes.length ? ` (${u.classes.join(", ")})` : ""}: click to ${kept[i] ? "leave it out" : "keep it"}`}</title>
                  <path className="hit" d={data} />
                  <path d={data} />
                </g>
              );
            })
          )}
        </g>
      </svg>
      <div className="caption">
        <span>{`${drawn} of ${c.units.length} kept${picks ? ` · ${picks} picked` : ""}`}</span>
        {picks > 0 && (
          <Button variant="unstyled" size="unstyled" className="btn" onClick={() => s.patchDialog({ filter: { ...d.filter, picks: {} } })}>
            Reset picks
          </Button>
        )}
        {many && <span className="hint">{`over ${PREVIEW_MAX_UNITS} elements: use the rows to filter`}</span>}
      </div>
    </div>
  );
}

/** Writes the placed result's ghost for the viewport (InsertSvgGhost.tsx): on the open sketch's plane, an origin
 *  or construction plane's, or a picked face's (asked of the runtime with a dry run of sketch.create); cleared when the dialog closes. */
function useInsertGhostOf(plane: InsertPlane | null, open: PlaneFrame | null, plan: SvgInsertPlan | null) {
  const [faceFrame, setFaceFrame] = useState<{ key: string; frame: PlaneFrame | null } | null>(null);
  const faceKey = plane && typeof plane === "object" && "face" in plane ? JSON.stringify(plane.face) : null;
  useEffect(() => {
    if (open || !faceKey || !plane || typeof plane !== "object" || !("face" in plane)) return;
    const before = new Set(useStore.getState().snapshot?.sketches.map((k) => k.stepId));
    void useStore.getState().dryRun(createCall(plane)).then((r) => {
      const made = r?.kind === "preview" && r.ok ? r.preview.sketches.find((k) => !before.has(k.stepId)) : undefined;
      setFaceFrame({ key: faceKey, frame: made?.frame ?? null });
    });
  }, [faceKey, open !== null]);
  const explicit = isExplicitPlane(plane) ? JSON.stringify(plane) : null;
  const planeFrame = useMemo(() => (isExplicitPlane(plane) ? explicitFrame(plane) : null), [explicit]);
  const planes = useStore((x) => x.snapshot?.planes);
  const frame = open ?? (typeof plane === "string" ? namedPlaneFrame(plane, planes) : planeFrame ?? (faceFrame && faceFrame.key === faceKey ? faceFrame.frame : null));
  useEffect(() => {
    if (!frame || !plan) {
      useInsertGhost.setState({ ghost: null });
      return;
    }
    const polylines: Vec2[][] = [];
    let n = 0;
    for (const cv of plan.curves) {
      const line = plannedPolyline(plan, cv);
      n += line.length;
      if (n > GHOST_MAX_SEGMENTS) break;
      polylines.push(line);
    }
    useInsertGhost.setState({ ghost: { frame, polylines } });
  }, [frame, plan]);
  useEffect(() => () => useInsertGhost.setState({ ghost: null }), []);
}
