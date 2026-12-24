// Vectorize with Unlimited-SVG (docs/plans/2026-12-13-plan-scans.md, P6): a canvas's picture redrawn as SVG by the model,
// through the provider chosen in Preferences › Compute, then the Insert SVG dialog opened with that SVG, placed on the
// picture, its filter ready. A progress window shows the time and what the provider says, and cancels.
//
// The log records what Insert SVG inserts (the SVG text, the placement), never the model call: a replay or a reopen
// never calls the model. The progress window is not a store dialog, so no session track records it.
//
// The pixel work is the browser's: the picture is decoded (orientation as the viewport shows it), its transparent
// pixels put on white, scaled so its long side is 2048 and centred on the 2048 × 2048 grey square the model card pads
// with (compute/unlimitedSvg.ts padGeometry gives where), then written as PNG.

import { create } from "zustand";
import type { Frame } from "../kernel/types";
import type { CanvasView } from "../ops/canvas";
import { isComputeError, type ComputeErrorCode } from "../compute/errors";
import type { ComputeHost, Progress } from "../compute/types";
import { cornersOn, MODEL_SIDE, padGeometry, paddingPicks, PAD_GREY, placeOnCanvas, readModelSvg, writeSvg } from "../compute/unlimitedSvg";
import { DEFAULT_FILTER } from "../sketch/svgFilter";
import { canvasAssets, canvasById } from "./canvasActions";
import { computeHost, computeSettings, computeUnready, shownError } from "./compute";
import { newInsertSvgDialog, type InsertSvgState } from "./dialogs/insertSvg";
import { reloadOnHotUpdate } from "./hot";
import { onDesignLeft, useStore } from "./store";

export interface VectorizeState {
  readonly open: boolean;
  readonly canvas: string | null;
  readonly name: string;
  /** What runs it ("HF Space akhaliq/…"). */
  readonly host: string;
  /** "setup": no provider is ready (the window links to Preferences › Compute). */
  readonly stage: "setup" | "preparing" | "running" | "failed";
  readonly progress: Progress | null;
  readonly startedAt: number;
  readonly error: { readonly code: ComputeErrorCode | "other"; readonly text: string } | null;
}

const CLOSED: VectorizeState = { open: false, canvas: null, name: "", host: "", stage: "preparing", progress: null, startedAt: 0, error: null };

export const useVectorize = create<VectorizeState>(() => CLOSED);

/** A picture ready for the model: the padded PNG and the picture's own size in pixels. */
export interface PreparedImage {
  readonly png: Uint8Array;
  readonly width: number;
  readonly height: number;
}

export type ImagePreparer = (bytes: Uint8Array) => Promise<PreparedImage>;

/** Draws the picture as the model card pads it, with the browser's canvas (OffscreenCanvas where there is one). */
export const prepareWithCanvas: ImagePreparer = async (bytes) => {
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]), { imageOrientation: "from-image" });
  try {
    const { width, height } = bitmap;
    const g = padGeometry(width, height);
    const off = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(MODEL_SIDE, MODEL_SIDE) : null;
    const el = off ? null : Object.assign(document.createElement("canvas"), { width: MODEL_SIDE, height: MODEL_SIDE });
    const ctx = (off ? off.getContext("2d") : el!.getContext("2d")) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!ctx) throw new Error("this browser cannot draw the picture (no 2D canvas)");
    ctx.fillStyle = `rgb(${PAD_GREY.join(",")})`;
    ctx.fillRect(0, 0, MODEL_SIDE, MODEL_SIDE);
    // Transparent pixels on white, as the card's flatten_alpha, then the picture scaled into its place.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(g.dx, g.dy, g.dw, g.dh);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, g.dx, g.dy, g.dw, g.dh);
    const blob = off ? await off.convertToBlob({ type: "image/png" }) : await new Promise<Blob>((ok, no) => el!.toBlob((b) => (b ? ok(b) : no(new Error("the picture could not be written as PNG"))), "image/png"));
    return { png: new Uint8Array(await blob.arrayBuffer()), width, height };
  } finally {
    bitmap.close();
  }
};

let preparer: ImagePreparer = prepareWithCanvas;
/** The pixel work, replaced by a test (happy-dom has no canvas). */
export function setImagePreparer(p: ImagePreparer | null): void {
  preparer = p ?? prepareWithCanvas;
}

let hostOverride: (() => ComputeHost | null) | null = null;
/** The host the flow runs on, replaced by a test with a fake provider. */
export function setVectorizeHost(h: (() => ComputeHost | null) | null): void {
  hostOverride = h;
}

let running: AbortController | null = null;

/** Cancel in the progress window: the provider's call is aborted (a bridge job deleted), and the window closes. */
export function cancelVectorize(): void {
  running?.abort();
  running = null;
  useVectorize.setState(CLOSED);
}

/** Closes the window after a failure, or the setup message. */
export function closeVectorize(): void {
  if (useVectorize.getState().stage === "running" || useVectorize.getState().stage === "preparing") return cancelVectorize();
  useVectorize.setState(CLOSED);
}

onDesignLeft(closeVectorize);
// It subscribes at load: a hot update reloads the page rather than subscribing twice (hot.ts).
reloadOnHotUpdate(import.meta.hot);

/** The explicit plane sketch.create takes for a canvas's plane. */
export function planeOf(f: Frame): { origin: readonly number[]; x_dir: readonly number[]; y_dir: readonly number[] } {
  return { origin: [...f.origin], x_dir: [...f.xDir], y_dir: [...f.yDir] };
}

/** A number for a dialog field, at full precision (the fields take what they show: three decimals would move the
 *  drawing off the picture by micrometres per metre of turn). */
const exact = (v: number): string => {
  const r = Number(v.toPrecision(12));
  return Object.is(r, -0) ? "0" : String(r);
};

/** The Insert SVG dialog for the model's answer on canvas `v`: the SVG placed on the picture, in the open sketch (when
 *  the canvas lies on its plane) or a new sketch on the canvas's plane, the padding's leftovers switched off. */
export function vectorizedDialog(v: CanvasView, answer: string, width: number, height: number, openSketch: { readonly frame: Frame } | null): InsertSvgState | { readonly error: string } {
  const m = readModelSvg(answer, width, height);
  if ("error" in m) return { error: m.error };
  const target = openSketch?.frame ?? v.frame;
  const local = cornersOn(target, v.corners);
  if ("error" in local) return { error: local.error };
  const placed = placeOnCanvas(m, local);
  const picks = paddingPicks(writeSvg(m), width, height);
  const file = `${v.name} (Unlimited-SVG).svg`;
  const d = newInsertSvgDialog(file, placed.text);
  const p = placed.placement;
  return {
    ...d,
    plane: openSketch ? d.plane : planeOf(v.frame),
    planeLabel: openSketch ? d.planeLabel : `${v.name}'s plane`,
    align: p.align,
    x: exact(p.at[0]),
    y: exact(p.at[1]),
    scale: exact(p.scale),
    angle: exact(p.angle),
    sizeFrom: p.size_from === "viewbox" ? "viewbox" : "geometry",
    ...(p.dpi !== undefined ? { dpi: String(p.dpi) } : {}),
    filter: { ...DEFAULT_FILTER, picks },
  };
}

/** Vectorize with Unlimited-SVG… on canvas `id`. */
export async function vectorizeCanvas(id: string): Promise<void> {
  const s = useStore.getState();
  const v = canvasById(id);
  if (!v) return;
  if (useVectorize.getState().open && useVectorize.getState().stage !== "failed" && useVectorize.getState().stage !== "setup") return;
  const settings = computeSettings();
  const host = hostOverride ? hostOverride() : computeUnready(settings) ? null : computeHost(settings);
  if (!host) {
    useVectorize.setState({ ...CLOSED, open: true, canvas: id, name: v.name, stage: "setup", error: { code: "not_configured", text: computeUnready(settings) ?? "No compute provider is set up." } });
    return;
  }
  const ctl = new AbortController();
  running?.abort();
  running = ctl;
  const mine = () => running === ctl;
  useVectorize.setState({ ...CLOSED, open: true, canvas: id, name: v.name, host: host.describe(), stage: "preparing", startedAt: Date.now(), progress: { phase: "upload", message: "Preparing the picture…" } });
  const fail = (e: unknown) => {
    if (!mine()) return;
    running = null;
    const code = isComputeError(e) ? e.code : "other";
    if (code === "cancelled") return useVectorize.setState(CLOSED);
    useVectorize.setState({ stage: "failed", error: { code, text: shownError(e, settings) } });
  };
  try {
    const bytes = await canvasAssets.bytes(v.asset);
    if (!bytes) throw new Error(`the design does not hold ${v.name}'s image: open the file with its assets, or insert the image again`);
    const image = await preparer(bytes);
    if (!mine()) return;
    useVectorize.setState({ stage: "running" });
    const out = await host.run(
      { kind: "svg.vectorize", input: { image: image.png, temperature: settings.temperature } },
      { signal: ctl.signal, onProgress: (p) => mine() && useVectorize.setState({ progress: p }) },
    );
    if (!mine()) return;
    // The canvas as it is now (it may have moved meanwhile), and the sketch open now.
    const now = canvasById(id);
    if (!now) throw new Error(`${v.name} was deleted meanwhile`);
    const st = useStore.getState().snapshot?.state;
    const open = st?.activeSketch ? (useStore.getState().snapshot?.sketches.find((k) => k.stepId === st.activeSketch) ?? null) : null;
    const d = vectorizedDialog(now, out.svg, image.width, image.height, open);
    if ("error" in d) throw new Error(d.error);
    running = null;
    useVectorize.setState(CLOSED);
    s.openDialog(d);
    const secs = Math.round(out.meta.elapsedMs / 1000);
    s.say(`Unlimited-SVG drew ${v.name} in ${secs} s${out.meta.takes > 1 ? ` (${out.meta.takes} calls)` : ""}: check the filter, then OK inserts it`);
  } catch (e) {
    fail(e);
  }
}

/** "1:05" for 65 seconds. */
export function elapsedText(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}
