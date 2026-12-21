// INSERT CANVAS, EDIT CANVAS, CALIBRATE, STRAIGHTEN and TRACE REGION (dialogs/canvas.ts; upstream's canvas card and image
// placement, ui-egui browser_canvas.rs and sketch_tools.rs at 0d753a90, Trace Region's region rows and shared tolerance
// slider). Insert Canvas waits for the click that places the image (the viewport draws it under the pointer); the Edit
// card shows each change at once and lands them as one step when it closes (canvasActions.ts); the others draw what OK
// would land as the canvas's ghost (the core's own transition run on a copy, so a locked or anchored canvas's refusal
// shows first). Each docks as the other dialogs do and takes Esc as they do. Calibrate, Straighten and Trace Region take
// clicks on the image (viewport/canvasPick.ts).

import { useEffect, useMemo, type ReactNode } from "react";
import { canvasImage, shownPixels } from "../../ops/canvas";
import { DEFAULT_CANVAS_WIDTH } from "../../ops/canvasops";
import { dropLocalImage, localImage, useCanvasGhost, type CanvasGhost } from "../canvases";
import { Button, Input } from "../components/ui/index.js";
import { setPref } from "../prefs";
import { formatBare } from "../sketch/snap";
import { useStore } from "../store";
import { Frame } from "./Dialogs";
import {
  calibrateParams,
  editPreview,
  followCall,
  newEditCanvasDialog,
  parseOpacity,
  placementGhost,
  placementOpen,
  PLACE_HINT,
  DECAL_HINT,
  insertCanvasTitle,
  pointsDistance,
  pointsHint,
  pointsPreview,
  resolutionOf,
  straightenParams,
  svgRasterizer,
  useCanvasPlacement,
  useInsertCanvasSource,
  type CalibrateCanvasState,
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
import { reloadOnHotUpdate } from "../hot";

// The picked image and the place under the pointer go when the card closes.
useStore.subscribe((s, prev) => {
  if (prev.dialog?.kind === "insertCanvas" && s.dialog?.kind !== "insertCanvas") {
    const img = useInsertCanvasSource.getState().image;
    if (img?.state === "ready") dropLocalImage(img.key);
    useInsertCanvasSource.setState({ file: null, bytes: null, image: null });
    useCanvasPlacement.setState({ target: null });
  }
});

/** The ghost a dialog shows, cleared when it closes. */
function useGhost(ghost: CanvasGhost | null): void {
  const key = JSON.stringify(ghost);
  useEffect(() => useCanvasGhost.setState({ ghost }), [key]);
  useEffect(() => () => useCanvasGhost.setState({ ghost: null }), []);
}

function Field(props: { label: string; value: string; onChange: (v: string) => void; title: string; disabled?: string | null; placeholder?: string; autoFocus?: boolean; numeric?: boolean }) {
  return (
    <>
      <span className="lbl">{props.label}</span>
      <Input unstyled
        type="text"
        numeric={props.numeric}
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
          <Button key={v} variant="unstyled" size="unstyled" className="btn" aria-pressed={props.value === v} disabled={Boolean(disabled)} title={disabled} onClick={() => props.onChange(v)}>
            {text}
          </Button>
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
  const target = useCanvasPlacement((x) => x.target);
  const sketchOpen = useStore((x) => x.snapshot?.state.activeSketch != null);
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

  // The image under the pointer, where a click would place it (NuoCAD's own: upstream lights the plane or face only).
  useGhost(useMemo(() => placementGhost(target, image, d.decal), [target, image, d.decal]));
  const patch = (p: Partial<InsertCanvasState>) => s.patchDialog(p);
  // Upstream keeps the choice for the next image (prefs frame_images_in_sketch, set from the tool's palette).
  const frame = (on: boolean) => {
    setPref("frame_images_in_sketch", on);
    patch({ frame: on });
  };
  const where = target === null ? (d.decal ? DECAL_HINT : PLACE_HINT) : "refused" in target ? target.refused : `Click to place it on ${target.label}`;
  const sizeHint = image?.state === "ready" ? `${image.pixels[0]} × ${image.pixels[1]} px · ${formatBare(DEFAULT_CANVAS_WIDTH)} × ${formatBare((DEFAULT_CANVAS_WIDTH * image.pixels[1]) / image.pixels[0])} mm` : null;
  return (
    <Frame title={insertCanvasTitle(d).toUpperCase()} className="canvas-dialog">
      <span className="hint full" role="status">{where}</span>
      <span className="lbl">File</span>
      <span className="file" title={d.file}>{d.file}</span>
      {d.svg && <Field label="Resolution" numeric value={d.resolution} onChange={(v) => patch({ resolution: v })} title={`the drawn picture's longest side, in pixels (1 to ${MAX_SIDE})`} placeholder="1024" />}
      <Check label="Frame in sketch" checked={d.frame} onChange={frame} title={sketchOpen ? "Frame the image in the sketch: a construction rectangle around it in the open sketch places and sizes it, when it lies on the sketch's plane" : "Frame the image in the sketch: a construction rectangle around it in a new sketch places and sizes it"} />
      {sizeHint && <span className="hint full">{sizeHint}</span>}
      {image?.state === "drawing" && <span className="hint full">drawing the SVG…</span>}
      {image?.state === "error" && <div className="error full" role="alert">{image.error}</div>}
    </Frame>
  );
}

// ---- EDIT CANVAS ----------------------------------------------------------------------------------------------------

export function EditCanvasDialog({ d }: { d: EditCanvasState }) {
  const s = useStore.getState();
  const v = useStore((x) => x.snapshot?.state.canvases.find((c) => c.id === d.canvas) ?? null);
  // The sketch as the browser names it (its given name, else SketchN by its place in the Sketches folder).
  const anchorSketch = useStore((x) => (v?.anchor && x.snapshot ? sketchName(x.snapshot, v.anchor.sketch) : null));
  // The canvas went (an undo took its insert back): the card closes.
  useEffect(() => {
    if (!v) s.openDialog(null);
  }, [v === null]);
  const preview = useMemo(() => (v ? editPreview(d, v) : null), [d, v]);
  // Each change shows at once; the card lands them as one step when it closes (canvasActions.ts).
  useGhost(preview?.ghost ?? null);
  const problem = preview?.problem ?? null;
  const patch = (p: Partial<EditCanvasState>) => s.patchDialog(p);
  // Ticking Follow frames the canvas at once (upstream), with the card's changes so far, as one step; the card then
  // shows the canvas as framed. Unticking it frees the canvas with the card's other changes when it closes.
  const follow = async (on: boolean) => {
    if (!v || useStore.getState().busy) return;
    if (!on || v.anchor) return patch({ follow: on });
    const call = followCall(d, v);
    if (typeof call === "string") return s.setDialogError(call);
    const gen = useStore.getState().dialogGen;
    const r = await s.mutate(call.call, call.intent);
    if (useStore.getState().dialogGen !== gen) return;
    if (!r.ok) return s.setDialogError(r.error.what);
    const now = useStore.getState().snapshot?.state.canvases.find((c) => c.id === v.id);
    if (now) patch(newEditCanvasDialog(now));
  };
  const editSketch = () => {
    const sketch = v?.anchor?.sketch;
    if (!sketch) return;
    s.openDialog(null);
    void import("../shell/Browser").then((m) => m.editFeature(sketch));
  };
  const opacity = parseOpacity(d.opacity) ?? v?.opacity ?? 0;
  const anchored = Boolean(d.follow && v?.anchor);
  const moves = placementOpen(d) ? null : d.locked ? "locked: untick Locked to move it" : "its frame in the sketch places it: untick Follow to place it here";
  const anchorName = anchorSketch ?? "its sketch";
  return (
    <Frame title={`EDIT CANVAS: ${v?.name ?? ""}`} className="canvas-dialog" cancelLabel="Close">
      <Check label="Follow a frame" checked={d.follow} onChange={(on) => void follow(on)} title="ties the image's corners to a construction rectangle in a sketch (Frame Sketch), so its dimensions place and size it" disabled={d.locked && !v?.anchor ? "locked: untick Locked first" : null} />
      {anchored ? (
        <>
          <span className="hint full">{`Its corners follow points of ${anchorName}: change that sketch to move or size it, or untick Follow.`}</span>
          <span className="lbl" />
          <Button type="button" variant="unstyled" size="unstyled" className="btn" style={{ justifySelf: "start" }} title={`opens ${anchorName} to change the frame that places the image`} onClick={editSketch}>
            Edit Sketch
          </Button>
        </>
      ) : (
        <>
          <Field label="Center X" numeric value={d.x} onChange={(x) => patch({ x })} title="where the image's middle is on its plane (mm); a drag in the view moves it too" disabled={moves} />
          <Field label="Center Y" numeric value={d.y} onChange={(y) => patch({ y })} title="where the image's middle is on its plane (mm); a drag in the view moves it too" disabled={moves} />
          <Field label="Width" numeric value={d.width} onChange={(width) => patch({ width })} title="the image's width (mm); its height follows its shape" disabled={moves} />
          <Field label="Angle" numeric value={d.angle} onChange={(angle) => patch({ angle })} title="turns the image about its middle (degrees)" disabled={moves} />
        </>
      )}
      <span className="lbl">Opacity</span>
      <div className="pair opacity">
        <input type="range" aria-label="Opacity slider" min={0} max={1} step={0.01} value={opacity} title="0 is invisible, 1 opaque" onChange={(e) => patch({ opacity: formatBare(Number(e.target.value)) })} />
        <Input unstyled type="text" numeric aria-label="Opacity" value={d.opacity} title="0 is invisible, 1 opaque (or 0% to 100%)" onFocus={(e) => e.target.select()} onChange={(e) => patch({ opacity: e.target.value })} />
      </div>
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
        <Input unstyled type="text" numeric aria-label={`Point ${label} x`} value={value[0]} title="x on the canvas's plane (mm)" onFocus={(e) => e.target.select()} onChange={(e) => onChange([e.target.value, value[1]])} />
        <Input unstyled type="text" numeric aria-label={`Point ${label} y`} value={value[1]} title="y on the canvas's plane (mm)" onFocus={(e) => e.target.select()} onChange={(e) => onChange([value[0], e.target.value])} />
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
        <span className="cad-num tabular-nums" title="the distance between A and B on the image as it is placed now">{now === null ? "—" : `${formatBare(now)} mm`}</span>
        <Field label="Distance" numeric value={d.distance} onChange={(distance) => patch({ distance })} title="the true distance between A and B (mm): the image scales about A to match" />
      </>
    );
  } else {
    rows = (
      <>
        <Segments label="Edge direction" value={d.direction} options={[["horizontal", "Horizontal"], ["vertical", "Vertical"], ["angle", "Angle"]] as const} onChange={(direction) => patch({ direction })} />
        {d.direction === "angle" && <Field label="Angle" numeric value={d.angle} onChange={(angle) => patch({ angle })} title="the direction the edge from A to B should take (degrees, -360 to 360)" />}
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
              <Button type="button" variant="unstyled" size="unstyled" className="btn" aria-pressed={d.active === i} title="highlight this region in the view" onClick={() => patch({ active: i })}>
                {`Region ${i + 1}`}
              </Button>
              <span className="tol cad-num tabular-nums" title="the region's tolerance: the slider sets every region's">{shown}</span>
              <Button type="button" variant="unstyled" size="unstyled" className="btn remove" aria-label={`Remove Region ${i + 1}`} title="take this region out of the trace" onClick={() => {
                const next = removeTraceRegion(d, i);
                if (next) patch(next);
              }}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      <span className="lbl">Tolerance</span>
      <div className="trace-tolerance">
        <input type="range" min={0} max={100} step={0.01} aria-label="Tolerance slider" value={tolerance ?? DEFAULT_TRACE_TOLERANCE} title="how far a pixel's colour may differ from the colour clicked and still join the region, for every region: 0 (the same colour) to 100 (any)" onChange={(e) => patch({ tolerance: e.target.value })} />
        <Input unstyled type="text" numeric aria-label="Tolerance" value={d.tolerance} title="how far a pixel's colour may differ from the colour clicked and still join the region, for every region: 0 (the same colour) to 100 (any)" onFocus={(e) => e.target.select()} onChange={(e) => patch({ tolerance: e.target.value })} />
      </div>
      <span className="lbl">Traces</span>
      <span title="what Trace would add to a new sketch">{found}</span>
      {problem && <div className="error full" role="alert">{problem}</div>}
    </Frame>
  );
}

// It subscribes at load: a hot update reloads the page rather than subscribing twice (hot.ts).
reloadOnHotUpdate(import.meta.hot);
