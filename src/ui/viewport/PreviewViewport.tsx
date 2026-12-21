// Live 3D preview viewport for the Save dialog (docs/plans/2026-12-21-file-storage.md, Decision D5):
//
// Shows a live 3D window initialized to the current viewport camera state, with the usual viewport manipulation
// widgets (Compass + Orbit/Pan/Zoom/Fit/Home/Perspective controls), keyboard and mouse bindings (drag orbit/pan/zoom,
// wheel zoom, arrow-key orbit, Ctrl+arrows pan, Ctrl+1..7 standard views, F6 fit, Home, Esc clears sticky nav mode),
// and NO construction chrome (no toolbar, browser, timeline, command line, origin, grid, sketch overlays, highlights,
// or picking). Renders directly from the mounted viewport's scene via `drawModel(..., { cleanModel: true })` (no second
// WebGL context) and falls back to the full camera-aware software renderer (`renderScene` + `encodeMaxPng`) in headless
// environments.

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { DisplayTessellation } from "../../kernel/types";
import { encodeMaxPng, recompressPngMax } from "../../project/png";
import type { Snapshot } from "../../runtime/protocol";
import { THUMB_HEIGHT, THUMB_WIDTH } from "../../runtime/thumbnail";
import { renderScene } from "../../view/render";
import { sceneOfSnapshot, type ViewScene } from "../../view/scene";
import { Icon } from "../icons/Icon";
import { prefs } from "../prefs";
import { useStore } from "../store";
import { agentCanvasReady, drawModel } from "./agentCanvas";
import { CameraController, camera as mainCamera, fit, HOME, pan, zoomAt, type OrbitCamera } from "./camera";
import { Compass } from "./Compass";
import { standardView, wheelAction } from "./gestures";
import { arrowTurn, OrbitDrag, orbitDragTurn, orbitFlip, orbitStep, pressKind, type PressFacts } from "./navigation";
import type { StickyMode } from "./NavBar";
import { drawnCamera, useViewSettings } from "./viewSettings";

export interface PreviewViewportHandle {
  /** Captures the currently framed 3D preview as max-compressed PNG bytes (default 640×400). */
  capturePng(width?: number, height?: number): Promise<Uint8Array | null>;
  /** Returns the current orbit camera state of the preview window. */
  getCamera(): OrbitCamera;
  /** Fits the preview camera to the visible design bodies. */
  fitView(): void;
}

export interface PreviewViewportProps {
  readonly width?: number;
  readonly height?: number;
  readonly className?: string;
}

function modelBounds(): { readonly min: [number, number, number]; readonly max: [number, number, number] } | null {
  const s = useStore.getState();
  const bodies = (s.snapshot?.bodies ?? []).filter((b) => !s.hiddenBodies.has(b.name));
  let x0 = Infinity, y0 = Infinity, z0 = Infinity;
  let x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (const b of bodies) {
    const m = s.meshes.get(b.meshId);
    if (!m) continue;
    for (let i = 0; i < m.positions.length; i += 3) {
      const x = m.positions[i]!, y = m.positions[i + 1]!, z = m.positions[i + 2]!;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (z < z0) z0 = z;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
      if (z > z1) z1 = z;
    }
  }
  return x0 <= x1 ? { min: [x0, y0, z0], max: [x1, y1, z1] } : null;
}

/** Builds a clean software `ViewScene` of all visible bodies (with appearances, no sketches/chrome). */
function buildSoftwareScene(): ViewScene | null {
  const s = useStore.getState();
  if (!s.snapshot) return null;
  const visibleBodies = s.snapshot.bodies.filter((b) => !s.hiddenBodies.has(b.name));
  if (visibleBodies.length === 0) return null;
  const meshes: Record<string, DisplayTessellation> = {};
  for (const b of visibleBodies) {
    const m = s.meshes.get(b.meshId);
    if (m) meshes[b.meshId] = m;
  }
  if (Object.keys(meshes).length === 0) return null;
  const snap: Snapshot = { ...s.snapshot, bodies: visibleBodies, sketches: [], meshes };
  return sceneOfSnapshot(snap);
}

async function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array | null> {
  // Prefer direct RGBA pixel read + encodeMaxPng (adaptive row filters + RGB stripping + zlib level 9) over
  // canvas.toBlob("image/png"), which uses fast/weak zlib compression in browsers.
  const ctx = canvas.getContext("2d");
  if (ctx && typeof ctx.getImageData === "function" && canvas.width > 0 && canvas.height > 0) {
    try {
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      return encodeMaxPng(new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength), canvas.width, canvas.height);
    } catch {
      // Fall through to toBlob
    }
  }
  if (typeof canvas.toBlob === "function") {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (blob) return recompressPngMax(new Uint8Array(await blob.arrayBuffer()));
  }
  return null;
}

export const PreviewViewport = forwardRef<PreviewViewportHandle, PreviewViewportProps>(function PreviewViewport(
  { width = 480, height = 300, className },
  ref,
) {
  const perspectiveRef = useRef<boolean>(mainCamera.get().perspective);
  const controller = useMemo(() => {
    const c = new CameraController();
    // Apply the same projection rule as the main viewport (honoring perspectiveFov and minimum eye distance).
    c.setProjection((cam) => {
      const vs = useViewSettings.getState();
      return drawnCamera(cam, { ...vs, perspective: perspectiveRef.current, autoOrthoFaces: false }, false, 0.01);
    });
    // Initialize to the live viewport's current camera state (Decision D5).
    c.set({ ...mainCamera.get() });
    return c;
  }, []);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<StickyMode>(null);
  const [perspective, setPerspective] = useState<boolean>(() => controller.get().perspective);
  const dragRef = useRef<{
    readonly kind: "orbit" | "pan" | "zoom";
    readonly button: number;
    readonly flip: boolean;
    readonly orbit?: OrbitDrag;
    lastX: number;
    lastY: number;
    readonly pointerId: number;
  } | null>(null);

  const paint = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    if (agentCanvasReady()) {
      try {
        const drawn = drawModel(controller.get(), { width: w, height: h, grid: false, axes: false, ids: null, cleanModel: true });
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(drawn.canvas, 0, 0, w, h);
        return;
      } catch {
        // Fall through to software preview
      }
    }
    const scene = buildSoftwareScene();
    if (scene && typeof ImageData === "function" && typeof ctx.putImageData === "function") {
      try {
        const { img } = renderScene(scene, controller.get(), w, h, null, { grid: false, axes: false });
        const clamped = new Uint8ClampedArray(img.data.length);
        clamped.set(img.data);
        ctx.putImageData(new ImageData(clamped, w, h), 0, 0);
        return;
      } catch {
        // Fall through to neutral backdrop
      }
    }
    ctx.fillStyle = "#2b2d31";
    ctx.fillRect(0, 0, w, h);
  }, [controller]);

  useEffect(() => {
    paint();
    let raf = 0;
    const tick = (now: number) => {
      if (controller.tick(now)) raf = requestAnimationFrame(tick);
      else raf = 0;
    };
    const off = controller.subscribe(() => {
      setPerspective(controller.get().perspective);
      paint();
      if (!raf && typeof requestAnimationFrame === "function") raf = requestAnimationFrame(tick);
    });
    return () => {
      off();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [controller, paint]);

  const doFit = useCallback(() => {
    const bounds = modelBounds();
    if (!bounds) {
      controller.animateTo({ ...controller.get(), ...HOME });
      return;
    }
    const aspect = width / Math.max(1, height);
    controller.animateTo(fit(controller.get(), bounds.min, bounds.max, aspect));
  }, [controller, width, height]);

  useImperativeHandle(
    ref,
    () => ({
      async capturePng(outW = THUMB_WIDTH, outH = THUMB_HEIGHT): Promise<Uint8Array | null> {
        const cam = controller.get();
        if (agentCanvasReady()) {
          try {
            const drawn = drawModel(cam, {
              width: outW,
              height: outH,
              grid: false,
              axes: false,
              ids: null,
              cleanModel: true,
            });
            const bytes = await canvasToPngBytes(drawn.canvas);
            if (bytes && bytes.length > 0) return bytes;
          } catch {
            // Fall through to software renderer
          }
        }
        const scene = buildSoftwareScene();
        if (!scene) return null;
        const { img } = renderScene(scene, cam, outW, outH, null, { grid: false, axes: false });
        return encodeMaxPng(img.data, outW, outH);
      },
      getCamera() {
        return controller.get();
      },
      fitView: doFit,
    }),
    [controller, doFit],
  );

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    hostRef.current?.focus({ preventScroll: true });
    const facts: PressFacts = {
      button: e.button,
      shift: e.shiftKey,
      ctrl: e.ctrlKey || e.metaKey,
      alt: e.altKey,
      mode,
      tool: false,
      traceRegion: false,
      empty: true,
    };
    const raw = pressKind(facts);
    // Left drag without sticky mode orbits in the preview window (no construction selection exists here).
    const kind: "orbit" | "pan" | "zoom" = raw === "orbit" || raw === "pan" || raw === "zoom" ? raw : "orbit";
    const flip = orbitFlip(prefs().free_orbit_key, facts);
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragRef.current = {
      kind,
      button: e.button,
      flip,
      ...(kind === "orbit" ? { orbit: new OrbitDrag() } : {}),
      lastX: e.clientX,
      lastY: e.clientY,
      pointerId: e.pointerId,
    };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.lastX;
    const dy = e.clientY - drag.lastY;
    drag.lastX = e.clientX;
    drag.lastY = e.clientY;
    if (dx === 0 && dy === 0) return;
    const rect = hostRef.current?.getBoundingClientRect();
    const w = rect?.width || width;
    const h = rect?.height || height;
    const cur = controller.get();
    if (drag.kind === "orbit" && drag.orbit) {
      const next = orbitDragTurn(
        drag.orbit,
        cur,
        { x: e.clientX - (rect?.left ?? 0), y: e.clientY - (rect?.top ?? 0), dx, dy },
        { button: drag.button, flip: drag.flip, shift: e.shiftKey },
        prefs(),
        w,
        h,
      );
      controller.set(next);
      drag.orbit.shownAs(controller.get());
    } else if (drag.kind === "pan") {
      controller.set(pan(cur, dx, dy, h));
    } else {
      const factor = Math.pow(1.01, dy);
      controller.set(zoomAt(cur, factor, cur.target));
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === e.pointerId) {
      dragRef.current = null;
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    }
  };

  const onWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const rect = hostRef.current?.getBoundingClientRect();
    const h = rect?.height || height;
    const p = prefs();
    const action = wheelAction(
      {
        deltaMode: e.deltaMode,
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
      },
      e.timeStamp || performance.now(),
      p.browser_scroll_wheel,
    );
    const cur = controller.get();
    if (action === "zoom") {
      const step = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      const factor = Math.pow(1.0015, step);
      controller.set(zoomAt(cur, factor, cur.target));
    } else if (action === "pan") {
      controller.set(pan(cur, -e.deltaX, -e.deltaY, h));
    } else {
      controller.set(orbitStep(cur, -e.deltaX, -e.deltaY, p, p.free_orbit));
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape" && mode !== null) {
      e.preventDefault();
      e.stopPropagation();
      setMode(null);
      return;
    }
    if (e.key === "F6") {
      e.preventDefault();
      e.stopPropagation();
      doFit();
      return;
    }
    if (e.key === "Home") {
      e.preventDefault();
      e.stopPropagation();
      controller.animateTo({ ...controller.get(), ...HOME });
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && !e.altKey && /^[1-7]$/.test(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) controller.animateTo(standardView(controller.goal(), Number(e.key) - 1));
      return;
    }
    if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      if (mod) {
        // Match main viewport `src/ui/keys.ts` Ctrl+Arrow pan sign convention.
        const step = Math.max(12, 0.1 * height);
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        controller.set(pan(controller.get(), dx, dy, height));
      } else {
        const deg = e.shiftKey ? 90 : 15;
        controller.animateTo(arrowTurn(controller.goal(), e.key, deg));
      }
    }
  };

  const toggleMode = (m: StickyMode) => setMode((prev) => (prev === m ? null : m));

  const togglePerspective = () => {
    perspectiveRef.current = !perspectiveRef.current;
    controller.reproject();
  };

  return (
    <div
      ref={hostRef}
      className={`preview-viewport ${className ?? ""}`}
      tabIndex={0}
      aria-label="Live 3D preview viewport"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onWheel={onWheel}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      <canvas ref={canvasRef} width={width} height={height} className="preview-canvas" />
      <Compass controller={controller} />
      <div className="preview-navbar" onPointerDown={(e) => e.stopPropagation()}>
        <button type="button" className={mode === "orbit" ? "active" : ""} title="Orbit (drag)" onClick={() => toggleMode("orbit")}>
          <Icon id="orbit" size={16} />
        </button>
        <button type="button" className={mode === "pan" ? "active" : ""} title="Pan (middle drag)" onClick={() => toggleMode("pan")}>
          <Icon id="pan" size={16} />
        </button>
        <button type="button" className={mode === "zoom" ? "active" : ""} title="Zoom (wheel)" onClick={() => toggleMode("zoom")}>
          <Icon id="zoom" size={16} />
        </button>
        <button type="button" title="Fit (F6)" onClick={doFit}>
          <Icon id="fit" size={16} />
        </button>
        <button type="button" title="Home view" onClick={() => controller.animateTo({ ...controller.get(), ...HOME })}>
          <Icon id="home" size={16} />
        </button>
        <button
          type="button"
          className={perspective ? "active" : ""}
          title="Perspective / orthographic"
          onClick={togglePerspective}
        >
          <Icon id="perspective" size={16} />
        </button>
      </div>
    </div>
  );
});
