// INSERT CANVAS, EDIT CANVAS, CALIBRATE, STRAIGHTEN and TRACE REGION (dialogs/canvas.ts; upstream's canvas card, ui-egui
// browser_canvas.rs at 54dafd856a4c, Trace Region's region rows and shared tolerance slider at 0d753a90). Each draws
// what OK would land as the canvas's ghost in the viewport (the core's own transition run on a copy, so a locked or
// anchored canvas's refusal shows before OK), docks as the other dialogs do, and takes Enter and Esc as they do.
// Calibrate, Straighten and Trace Region take clicks on the image (viewport/canvasPick.ts).

import { useEffect, useMemo, type ReactNode } from "react";
import { canvasImage, shownPixels, type CanvasView } from "../../ops/canvas";
import { dropLocalImage, localImage, previewStep, useCanvasGhost, type CanvasGhost } from "../canvases";
import { canvasById, forgetMissingAssets } from "../canvasActions";
import { formatBare } from "../sketch/snap";
import { useStore } from "../store";
import { Frame } from "./Dialogs";
import {
  calibrateParams,
  editCanvasCalls,
  editCanvasIntent,
  insertCanvasCall,
  insertCanvasIntent,
  insertCanvasParams,
  insertGhost,
  placementOpen,
  pointsDistance,
  pointsHint,
  pointsPreview,
  resolutionOf,
  straightenParams,
  svgRasterizer,
  useInsertCanvasSource,
  type CalibrateCanvasState,
  type CanvasPlaneChoice,
  type EditCanvasState,
  type InsertCanvasState,
  type InsertImage,
  type StraightenCanvasState,
  removeTraceRegion,
  traceHint,
  traceParams,
  traceTolerance,
  type TraceCanvasState,
} from "./canvas";
import { clearTracePreview, traceRegionColor, updateTracePreview, useTracePreview } from "../canvasTracePreview";
import { DEFAULT_TRACE_TOLERANCE } from "../../ops/canvasTrace";
import { MAX_SIDE } from "../canvasSvg";
import { sketchName } from "../shell/features";

// The picked image goes when the dialog closes; so does any ghost a canvas dialog left.
useStore.subscribe((s, prev) => {
  if (prev.dialog?.kind === "insertCanvas" && s.dialog?.kind !== "insertCanvas") {
    const img = useInsertCanvasSource.getState().image;
    if (img?.state === "ready") dropLocalImage(img.key);
    useInsertCanvasSource.setState({ file: null, bytes: null, image: null });
  }
});

/** The ghost a dialog shows, cleared when it closes. */
function useGhost(ghost: CanvasGhost | null): void {
  const key = JSON.stringify(ghost);
  useEffect(() => useCanvasGhost.setState({ ghost }), [key]);
  useEffect(() => () => useCanvasGhost.setState({ ghost: null }), []);
}

function Field(props: { label: string; value: string; onChange: (v: string) => void; title: string; disabled?: string | null; placeholder?: string; autoFocus?: boolean }) {
  return (
    <>
      <span className="lbl">{props.label}</span>
      <input
        type="text"
        aria-label={props.label}
        value={props.value}
        placeholder={props.placeholder}
        disabled={Boolean(props.disabled)}
        title={props.disabled ?? props.title}
        autoFocus={props.autoFocus}
        onFocus={(e) => e.target.select()}
        onChange={(e) => props.onChange(e.target.value)}
      />
    </>
  );
}

function Check(props: { label: string; checked: boolean; onChange: (v: boolean) => void; title: string; disabled?: string | null }) {
  return (
    <>
      <span className="lbl">{props.label}</span>
      <input type="checkbox" aria-label={props.label} checked={props.checked} disabled={Boolean(props.disabled)} title={props.disabled ?? props.title} onChange={(e) => props.onChange(e.target.checked)} style={{ justifySelf: "start" }} />
    </>
  );
}

function Segments<T extends string>(props: { label: string; value: T; options: readonly (readonly [T, string, (string | undefined)?])[]; onChange: (v: T) => void }) {
  return (
    <>
      <span className="lbl">{props.label}</span>
      <div className="seg" role="group" aria-label={props.label}>
        {props.options.map(([v, text, disabled]) => (
          <button key={v} className="btn" aria-pressed={props.value === v} disabled={Boolean(disabled)} title={disabled} onClick={() => props.onChange(v)}>
            {text}
          </button>
        ))}
      </div>
    </>
  );
}

// ---- INSERT CANVAS --------------------------------------------------------------------------------------------------

export function InsertCanvasDialog({ d }: { d: InsertCanvasState }) {
  const s = useStore.getState();
  const bytes = useInsertCanvasSource((x) => x.bytes);
  const image = useInsertCanvasSource((x) => x.image);
  const sketchFrame = useStore((x) => x.snapshot?.sketches.find((k) => k.stepId === x.snapshot?.state.activeSketch)?.frame ?? null);
  const sketchOpen = sketchFrame !== null;
  const names = useStore((x) => x.snapshot?.state.canvases.map((c) => c.name).join("\n") ?? "");
  const side = d.svg ? resolutionOf(d) : null;

  // The image drawn: a PNG or JPEG as picked, an SVG drawn into a PNG at the Resolution (again when it changes).
  useEffect(() => {
    if (!bytes) return;
    const was = useInsertCanvasSource.getState().image;
    const swap = (image: InsertImage) => {
      const old = useInsertCanvasSource.getState().image;
      if (old?.state === "ready") dropLocalImage(old.key);
      useInsertCanvasSource.setState({ image });
    };
    if (!d.svg) {
      const info = canvasImage(bytes);
      // The picture's size as it shows: a photo's EXIF orientation applied (#19112), as the canvas will be shaped.
      swap("error" in info ? { state: "error", error: info.error } : { state: "ready", bytes, format: info.format, pixels: shownPixels(info), key: localImage(bytes), side: null });
      return;
    }
    if (side === null) return;
    if (was?.state === "ready" && was.side === side) return;
    let live = true;
    swap({ state: "drawing" });
    void svgRasterizer.draw(bytes, { side }).then((r) => {
      if (!live) return;
      swap(r.ok ? { state: "ready", bytes: r.png, format: "png", pixels: r.pixels, key: localImage(r.png), side } : { state: "error", error: r.error });
    });
    return () => {
      live = false;
    };
  }, [bytes, d.svg, side]);

  const params = useMemo(() => insertCanvasParams(d, sketchFrame, sketchOpen), [d, sketchFrame, sketchOpen]);
  useGhost(useMemo(() => insertGhost(d, image, sketchFrame), [d, image, sketchFrame]));
  useEffect(() => s.setDialogError(null), [JSON.stringify(params)]);

  const apply = async () => {
    if (typeof params === "string" || image?.state !== "ready" || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const added = await s.addAsset(image.bytes);
    if (useStore.getState().dialogGen !== gen) return;
    if (!added.ok) return s.setDialogError(added.error.what);
    forgetMissingAssets();
    const r = await s.mutate(insertCanvasCall(params, added.value.asset), insertCanvasIntent(d, params["width"] as number));
    if (!r.ok) return useStore.getState().dialogGen === gen ? s.setDialogError(r.error.what) : undefined;
    if (useStore.getState().dialogGen === gen) s.openDialog(null);
    if (r.result.canvas) s.select({ kind: "canvas", id: r.result.canvas });
  };
  const ok = { enabled: typeof params !== "string" && image?.state === "ready", run: () => void apply() };
  const patch = (p: Partial<InsertCanvasState>) => s.patchDialog(p);
  const planes: [CanvasPlaneChoice, string, (string | undefined)?][] = [["XY", "XY"], ["XZ", "XZ"], ["YZ", "YZ"], ["sketch", "Sketch", sketchOpen ? undefined : "no sketch is open"]];
  const free = (() => {
    const taken = new Set(names.split("\n"));
    for (let n = 1; ; n++) if (!taken.has(`Canvas${n}`)) return `Canvas${n}`;
  })();
  const sizeHint = image?.state === "ready" && typeof params !== "string" ? `${image.pixels[0]} × ${image.pixels[1]} px · ${formatBare(params["width"] as number)} × ${formatBare(((params["width"] as number) * image.pixels[1]) / image.pixels[0])} mm` : null;
  return (
    <Frame title="INSERT CANVAS" className="canvas-dialog" ok={ok}>
      <span className="lbl">File</span>
      <span className="file" title={d.file}>{d.file}</span>
      {d.svg && <Field label="Resolution" value={d.resolution} onChange={(v) => patch({ resolution: v })} title={`the drawn picture's longest side, in pixels (1 to ${MAX_SIDE})`} placeholder="1024" />}
      <Segments label="Plane" value={d.plane} options={planes} onChange={(plane) => patch({ plane })} />
      <Field label="Center X" value={d.x} onChange={(x) => patch({ x })} title="where the image's middle goes on its plane (mm)" />
      <Field label="Center Y" value={d.y} onChange={(y) => patch({ y })} title="where the image's middle goes on its plane (mm)" />
      <Field label="Width" value={d.width} onChange={(width) => patch({ width })} title="the image's width on its plane (mm); its height follows its shape" autoFocus />
      <Field label="Angle" value={d.angle} onChange={(angle) => patch({ angle })} title="turns the image about its middle (degrees)" />
      <Field label="Opacity" value={d.opacity} onChange={(opacity) => patch({ opacity })} title="0 is invisible, 1 opaque (or 0% to 100%)" />
      <Check label="Flip" checked={d.flip} onChange={(flip) => patch({ flip })} title="mirrors the image left to right" />
      <Field label="Name" value={d.name} onChange={(name) => patch({ name })} title="the canvas's name in the browser" placeholder={free} />
      <Check label="Frame in sketch" checked={d.frame} onChange={(frame) => patch({ frame })} title={sketchOpen ? "draws a construction rectangle around the image in the open sketch and ties the image to it, when the image lies on the sketch's plane" : "draws a construction rectangle around the image in a new sketch and ties the image to it, so dimensions place and size it"} />
      {sizeHint && <span className="hint full">{sizeHint}</span>}
      {d.frame && sketchOpen && d.plane !== "sketch" && <span className="hint full">Not on the open sketch's plane: it will not be framed.</span>}
      {image?.state === "drawing" && <span className="hint full">drawing the SVG…</span>}
      {image?.state === "error" && <div className="error full" role="alert">{image.error}</div>}
      {typeof params === "string" && <div className="error full" role="alert">{params}</div>}
    </Frame>
  );
}

// ---- EDIT CANVAS ----------------------------------------------------------------------------------------------------

export function EditCanvasDialog({ d }: { d: EditCanvasState }) {
  const s = useStore.getState();
  const v = useStore((x) => x.snapshot?.state.canvases.find((c) => c.id === d.canvas) ?? null);
  // The sketch as the browser names it (its given name, else SketchN by its place in the Sketches folder).
  const anchorSketch = useStore((x) => (v?.anchor && x.snapshot ? sketchName(x.snapshot, v.anchor.sketch) : null));
  // The canvas went (an undo took its insert back): the dialog closes.
  useEffect(() => {
    if (!v) s.openDialog(null);
  }, [v === null]);
  const calls = useMemo(() => (v ? editCanvasCalls(d, v) : "the canvas is gone"), [d, v]);
  const preview = useMemo(() => {
    if (!v || typeof calls === "string" || !calls.edit) return null;
    return previewStep(v, "canvas.edit", calls.edit);
  }, [v, calls]);
  useGhost(preview && "state" in preview && v ? { id: v.id, corners: preview.corners, opacity: preview.state.visible ? preview.state.opacity : 0 } : null);
  const problem = typeof calls === "string" ? calls : preview && "error" in preview ? preview.error : null;
  const apply = async () => {
    if (!v || typeof calls === "string" || problem || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const name = v.name;
    if (calls.edit) {
      const r = await s.mutate({ op: "execute", id: "canvas.edit", params: calls.edit }, editCanvasIntent(name, calls.edit, false));
      if (!r.ok) return useStore.getState().dialogGen === gen ? s.setDialogError(r.error.what) : undefined;
    }
    if (calls.frame) {
      const r = await s.mutate({ op: "execute", id: "canvas.frame_sketch", params: { canvas: v.id } }, editCanvasIntent(name, null, true));
      if (!r.ok) return useStore.getState().dialogGen === gen ? s.setDialogError(r.error.what) : undefined;
    }
    if (useStore.getState().dialogGen === gen) s.openDialog(null);
  };
  const ok = { enabled: typeof calls !== "string" && !problem && (calls.edit !== null || calls.frame), run: () => void apply() };
  const patch = (p: Partial<EditCanvasState>) => s.patchDialog(p);
  const moves = placementOpen(d) ? null : d.locked ? "locked: untick Locked to move it" : "its frame in the sketch places it: untick Follow to place it here";
  const anchorName = anchorSketch ?? "its sketch";
  return (
    <Frame title={`EDIT CANVAS: ${v?.name ?? ""}`} className="canvas-dialog" ok={ok}>
      <Check label="Follow a frame" checked={d.follow} onChange={(follow) => patch({ follow })} title="ties the image's corners to a construction rectangle in a sketch (Frame Sketch), so its dimensions place and size it" disabled={d.locked && !v?.anchor ? "locked: untick Locked first" : null} />
      {v?.anchor && d.follow && <span className="hint full">{`Its corners follow points of ${anchorName}: change that sketch to move or size it, or untick Follow.`}</span>}
      <Field label="Center X" value={d.x} onChange={(x) => patch({ x })} title="where the image's middle is on its plane (mm)" disabled={moves} />
      <Field label="Center Y" value={d.y} onChange={(y) => patch({ y })} title="where the image's middle is on its plane (mm)" disabled={moves} />
      <Field label="Width" value={d.width} onChange={(width) => patch({ width })} title="the image's width (mm); its height follows its shape" disabled={moves} />
      <Field label="Angle" value={d.angle} onChange={(angle) => patch({ angle })} title="turns the image about its middle (degrees)" disabled={moves} />
      <Field label="Opacity" value={d.opacity} onChange={(opacity) => patch({ opacity })} title="0 is invisible, 1 opaque (or 0% to 100%)" />
      <Check label="Flip" checked={d.flip} onChange={(flip) => patch({ flip })} title="mirrors the image left to right" disabled={d.locked ? "locked: untick Locked first" : null} />
      <Field label="Name" value={d.name} onChange={(name) => patch({ name })} title="the canvas's name in the browser" />
      <Check label="Visible" checked={d.visible} onChange={(visible) => patch({ visible })} title="shows or hides the image (the browser's eye)" />
      <Check label="Locked" checked={d.locked} onChange={(locked) => patch({ locked })} title="a locked canvas cannot be moved, calibrated, straightened, framed or deleted" />
      {problem && <div className="error full" role="alert">{problem}</div>}
    </Frame>
  );
}

// ---- CALIBRATE and STRAIGHTEN ---------------------------------------------------------------------------------------

function PointRow({ label, value, onChange, next }: { label: "A" | "B"; value: readonly [string, string]; onChange: (v: readonly [string, string]) => void; next: boolean }) {
  return (
    <>
      <span className={`lbl ${next ? "next" : ""}`} title={next ? "the next click on the image sets this point" : undefined}>{`Point ${label}${next ? " ◂" : ""}`}</span>
      <div className="pair">
        <input type="text" aria-label={`Point ${label} x`} value={value[0]} title="x on the canvas's plane (mm)" onFocus={(e) => e.target.select()} onChange={(e) => onChange([e.target.value, value[1]])} />
        <input type="text" aria-label={`Point ${label} y`} value={value[1]} title="y on the canvas's plane (mm)" onFocus={(e) => e.target.select()} onChange={(e) => onChange([value[0], e.target.value])} />
      </div>
    </>
  );
}

export function CanvasPointsDialog({ d }: { d: CalibrateCanvasState | StraightenCanvasState }) {
  const s = useStore.getState();
  const v = useStore((x) => x.snapshot?.state.canvases.find((c) => c.id === d.canvas) ?? null);
  useEffect(() => {
    if (!v) s.openDialog(null);
  }, [v === null]);
  const calibrate = d.kind === "calibrateCanvas";
  const params = calibrate ? calibrateParams(d) : straightenParams(d);
  const preview = useMemo(() => (v ? pointsPreview(d, v) : null), [d, v]);
  useGhost(preview && "ghost" in preview ? preview.ghost : null);
  const problem = preview && "error" in preview ? preview.error : null;
  const apply = async () => {
    if (!v || typeof params === "string" || problem || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const intent = calibrate ? `calibrate ${v.name}: A to B is ${(params as { distance: number }).distance} mm` : `straighten ${v.name}: A to B ${d.kind === "straightenCanvas" && d.direction !== "angle" ? d.direction : `at ${(params as { angle: number }).angle}°`}`;
    const r = await s.mutate({ op: "execute", id: calibrate ? "canvas.calibrate" : "canvas.straighten", params }, intent);
    if (!r.ok) return useStore.getState().dialogGen === gen ? s.setDialogError(r.error.what) : undefined;
    if (useStore.getState().dialogGen === gen) s.openDialog(null);
  };
  const ok = { enabled: typeof params !== "string" && !problem && v !== null, run: () => void apply() };
  const patch = (p: Partial<Omit<CalibrateCanvasState, "kind"> & Omit<StraightenCanvasState, "kind">>) => s.patchDialog(p as Partial<CalibrateCanvasState>);
  const now = pointsDistance(d);
  let rows: ReactNode;
  if (d.kind === "calibrateCanvas") {
    rows = (
      <>
        <span className="lbl">Now</span>
        <span title="the distance between A and B on the image as it is placed now">{now === null ? "—" : `${formatBare(now)} mm`}</span>
        <Field label="Distance" value={d.distance} onChange={(distance) => patch({ distance })} title="the true distance between A and B (mm): the image scales about A to match" />
      </>
    );
  } else {
    rows = (
      <>
        <Segments label="Edge direction" value={d.direction} options={[["horizontal", "Horizontal"], ["vertical", "Vertical"], ["angle", "Angle"]] as const} onChange={(direction) => patch({ direction })} />
        {d.direction === "angle" && <Field label="Angle" value={d.angle} onChange={(angle) => patch({ angle })} title="the direction the edge from A to B should take (degrees, -360 to 360)" />}
      </>
    );
  }
  return (
    <Frame title={`${calibrate ? "CALIBRATE" : "STRAIGHTEN"}: ${v?.name ?? ""}`} className="canvas-dialog" ok={ok} okLabel={calibrate ? "Calibrate" : "Straighten"}>
      <span className="hint full" role="status">{pointsHint(d)}</span>
      <PointRow label="A" value={d.a} next={d.next === "a"} onChange={(a) => patch({ a })} />
      <PointRow label="B" value={d.b} next={d.next === "b"} onChange={(b) => patch({ b })} />
      {rows}
      {(typeof params === "string" ? params : problem) && <div className="error full" role="alert">{typeof params === "string" ? params : problem}</div>}
    </Frame>
  );
}

// ---- TRACE REGION ---------------------------------------------------------------------------------------------------

export function TraceRegionDialog({ d }: { d: TraceCanvasState }) {
  const s = useStore.getState();
  const v = useStore((x) => x.snapshot?.state.canvases.find((c) => c.id === d.canvas) ?? null);
  const preview = useTracePreview((p) => p.preview);
  useEffect(() => {
    if (!v) s.openDialog(null);
  }, [v === null]);
  const corners = JSON.stringify(v?.corners ?? null);
  useEffect(() => {
    if (v) void updateTracePreview(d, v);
  }, [d.points, d.tolerance, corners]);
  useEffect(() => () => clearTracePreview(), []);
  const params = traceParams(d);
  const problem = typeof params === "string" ? (d.points.length ? params : null) : preview.state === "error" ? preview.error : null;
  const apply = async () => {
    if (!v || typeof params === "string" || problem || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const n = d.points.length;
    const r = await s.mutate({ op: "execute", id: "canvas.to_sketch", params }, `trace ${n === 1 ? "a region" : `${n} regions`} of ${v.name} into a sketch`);
    if (!r.ok) return useStore.getState().dialogGen === gen ? s.setDialogError(r.error.what) : undefined;
    if (useStore.getState().dialogGen === gen) s.openDialog(null);
  };
  const ok = { enabled: typeof params !== "string" && !problem && v !== null, run: () => void apply() };
  const patch = (p: Partial<TraceCanvasState>) => s.patchDialog(p);
  const tolerance = traceTolerance(d);
  const shown = tolerance === null ? "—" : `${tolerance.toFixed(2)} %`;
  const found = preview.state === "ready" ? `${preview.outlines} outline${preview.outlines === 1 ? "" : "s"}${preview.holes ? `, ${preview.holes} hole${preview.holes === 1 ? "" : "s"}` : ""}, ${preview.curves} curves` : preview.state === "loading" ? "reading the image…" : "—";
  return (
    <Frame title={`TRACE REGION: ${v?.name ?? ""}`} className="canvas-dialog" ok={ok} okLabel="Trace">
      <span className="hint full" role="status">{traceHint(d)}</span>
      {d.points.length > 0 && (
        <ul className="trace-regions full" aria-label="Regions">
          {d.points.map((_, i) => (
            <li key={i}>
              <span className="dot" style={{ background: traceRegionColor(i) }} aria-hidden="true" />
              <button type="button" className="btn" aria-pressed={d.active === i} title="highlight this region in the view" onClick={() => patch({ active: i })}>
                {`Region ${i + 1}`}
              </button>
              <span className="tol" title="the region's tolerance: the slider sets every region's">{shown}</span>
              <button type="button" className="btn remove" aria-label={`Remove Region ${i + 1}`} title="take this region out of the trace" onClick={() => {
                const next = removeTraceRegion(d, i);
                if (next) patch(next);
              }}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <span className="lbl">Tolerance</span>
      <div className="trace-tolerance">
        <input type="range" min={0} max={100} step={0.01} aria-label="Tolerance slider" value={tolerance ?? DEFAULT_TRACE_TOLERANCE} title="how far a pixel's colour may differ from the colour clicked and still join the region, for every region: 0 (the same colour) to 100 (any)" onChange={(e) => patch({ tolerance: e.target.value })} />
        <input type="text" aria-label="Tolerance" value={d.tolerance} title="how far a pixel's colour may differ from the colour clicked and still join the region, for every region: 0 (the same colour) to 100 (any)" onFocus={(e) => e.target.select()} onChange={(e) => patch({ tolerance: e.target.value })} />
      </div>
      <span className="lbl">Traces</span>
      <span title="what Trace would add to a new sketch">{found}</span>
      {problem && <div className="error full" role="alert">{problem}</div>}
    </Frame>
  );
}
