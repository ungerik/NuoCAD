import { Box, Focus, ScanEye, Hand, House, Orbit, Settings2, ZoomIn } from "lucide-react";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { encodePng } from "../../project/png.js";
import { renderScene } from "../../view/render.js";
import { labelledSketches } from "../../view/labels.js";
import { sceneBounds, type ViewScene } from "../../view/scene.js";
import { DEFAULT_NAVIGATION } from "./navigationDefaults.js";
import { CameraController, DEFAULT_CAMERA, fit, HOME, pan, zoomAt, type OrbitCamera } from "./camera.js";
import { Compass } from "./Compass.js";
import type { DesignViewerHandle, DesignViewerProps, ViewerSettings } from "./DesignViewer.js";
import { lookAtSketch } from "./lookAtSketch.js";
import { createWheelAction, standardView } from "./gestures.js";
import { arrowTurn, OrbitDrag, orbitDragTurn, orbitFlip, orbitStep, pressKind, type PressFacts } from "./navigation.js";
import { acceptedFov, DEFAULT_VIEW_SETTINGS, drawnCamera, VISUAL_STYLES, type VisualStyle } from "../../view/settings.js";

interface SurfaceProps extends Omit<DesignViewerProps, "snapshot" | "hiddenBodies"> {
  readonly scene: ViewScene;
}

const pixels = (size: number) => Number.isFinite(size) ? Math.max(1, Math.floor(size)) : 1;

export const ViewerSurface = forwardRef<DesignViewerHandle, SurfaceProps>(function ViewerSurface(
  { width: w = 640, height: h = 400, className, scene, initialCamera, initialSettings, navigation: overrides }, ref,
) {
  const width = pixels(w), height = pixels(h);
  const [settings, setSettings] = useState<ViewerSettings>(() => ({
    ...DEFAULT_VIEW_SETTINGS,
    showOrigin: false,
    perspective: initialCamera?.perspective ?? DEFAULT_VIEW_SETTINGS.perspective,
    ...initialSettings,
    perspectiveFov: acceptedFov(initialSettings?.perspectiveFov ?? initialCamera?.fov),
  }));
  const activeSketch = scene.snapshot?.sketches.find((sk) => sk.stepId === scene.snapshot?.state.activeSketch);
  const bounds = useMemo(() => sceneBounds(scene, undefined, labelledSketches(scene)), [scene]);
  const [controller] = useState(() => {
    const c = new CameraController();
    const start = drawnCamera(initialCamera ?? DEFAULT_CAMERA, settings, false, 0.01);
    c.set(!initialCamera && bounds ? fit(start, bounds.min, bounds.max, width / height) : start);
    return c;
  });
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<PressFacts["mode"]>(null);
  const [perspective, setPerspective] = useState(controller.get().perspective);
  const [displayOpen, setDisplayOpen] = useState(false);
  const navigation = useMemo(() => ({ ...DEFAULT_NAVIGATION, ...overrides }), [overrides]);
  const wheelAction = useMemo(createWheelAction, []);
  const dragRef = useRef<{
    readonly kind: "orbit" | "pan" | "zoom";
    readonly button: number;
    readonly flip: boolean;
    readonly orbit?: OrbitDrag;
    lastX: number;
    lastY: number;
    readonly pointerId: number;
  } | null>(null);

  const picture = useCallback((w: number, h: number, interactive: boolean) => {
    return renderScene(scene, controller.get(), w, h, null, {
      grid: settings.showGrid, axes: settings.showOrigin, visualStyle: settings.visualStyle, interactive,
    }).img;
  }, [scene, controller, settings]);

  const paint = useCallback((interactive: boolean) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const { width: w, height: h } = canvas;
    const img = picture(w, h, interactive);
    const frame = ctx.createImageData(w, h);
    frame.data.set(img.data);
    ctx.putImageData(frame, 0, 0);
  }, [picture]);

  useEffect(() => {
    controller.setProjection((c) => drawnCamera(c, settings, false, 0.01));
    setPerspective(controller.get().perspective);
    paint(false);
    // Coalesce pointer events into a frame. Once movement stops, redraw at capture quality.
    let raf = 0;
    let dirty = false;
    const tick = (now: number) => {
      controller.tick(now);
      paint(dirty);
      raf = dirty ? requestAnimationFrame(tick) : 0;
      dirty = false;
    };
    const off = controller.subscribe(() => {
      setPerspective(controller.get().perspective);
      dirty = true;
      if (!raf) raf = requestAnimationFrame(tick);
    });
    if (controller.goal() !== controller.get()) raf = requestAnimationFrame(tick);
    return () => {
      off();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [controller, settings, paint, width, height]);

  const doFit = useCallback(() => {
    const cur = controller.get();
    controller.animateTo(bounds ? fit(cur, bounds.min, bounds.max, width / height) : { ...cur, ...HOME });
  }, [controller, bounds, width, height]);

  useImperativeHandle(ref, () => ({
    async capturePng(w = width, h = height) {
      w = pixels(w);
      h = pixels(h);
      return encodePng(picture(w, h, false).data, w, h);
    },
    getCamera: () => controller.get(),
    getSettings: () => settings,
    fitView: doFit,
  }), [controller, settings, doFit, width, height, picture]);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    setDisplayOpen(false);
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
    const flip = orbitFlip(navigation.free_orbit_key, facts);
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
        navigation,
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

  // React delegates wheel events as passive. Handle them on this canvas so zoom never scrolls the host.
  useEffect(() => {
    const canvas = canvasRef.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const h = canvas.getBoundingClientRect().height || height;
      const action = wheelAction(e, e.timeStamp || performance.now(), navigation.browser_scroll_wheel);
      const cur = controller.get();
      if (action === "zoom") {
        const step = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
        controller.set(zoomAt(cur, Math.pow(1.0015, step), cur.target));
      } else if (action === "pan") {
        controller.set(pan(cur, -e.deltaX, -e.deltaY, h));
      } else {
        controller.set(orbitStep(cur, -e.deltaX, -e.deltaY, navigation, navigation.free_orbit));
      }
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [controller, navigation, height, wheelAction]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape" && displayOpen) {
      e.stopPropagation();
      setDisplayOpen(false);
      return;
    }
    if (e.target instanceof HTMLSelectElement || e.target instanceof HTMLInputElement) return;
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

  const toggleMode = (m: PressFacts["mode"]) => setMode((prev) => (prev === m ? null : m));

  const change = (patch: Partial<ViewerSettings>) => setSettings((s) => ({ ...s, ...patch }));
  return (
    <div
      ref={hostRef}
      className={`viewer-viewport ${className ?? ""}`}
      style={{ aspectRatio: `${width} / ${height}` }}
      tabIndex={0}
      role="group"
      aria-label="3D design viewer"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
      onBlur={(e) => { if (e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) setDisplayOpen(false); }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <canvas ref={canvasRef} width={width} height={height} className="viewer-canvas" />
      <Compass controller={controller} />
      <div className="viewer-navbar" onPointerDown={(e) => e.stopPropagation()}>
        {([["orbit", "Orbit (drag)", Orbit], ["pan", "Pan (middle drag)", Hand], ["zoom", "Zoom (wheel)", ZoomIn]] as const).map(([id, title, Icon]) => (
          <button key={id} type="button" className={mode === id ? "active" : ""} title={title} aria-pressed={mode === id} onClick={() => toggleMode(id)}>
            <Icon size={16} aria-hidden />
          </button>
        ))}
        <button type="button" title="Fit (F6)" onClick={doFit}><Focus size={16} aria-hidden /></button>
        {activeSketch && <button type="button" title="Look At the open sketch" onClick={() => controller.animateTo(lookAtSketch(controller.get(), activeSketch, width / height))}>
          <ScanEye size={16} aria-hidden />
        </button>}
        <button type="button" title="Home view" onClick={() => controller.animateTo({ ...controller.get(), ...HOME })}><House size={16} aria-hidden /></button>
        <button type="button" title="Perspective / orthographic" className={perspective ? "active" : ""} aria-pressed={perspective}
          onClick={() => change({ perspective: !perspective, autoOrthoFaces: false })}>
          <Box size={16} aria-hidden />
        </button>
        <button type="button" title="Display settings" aria-expanded={displayOpen} onClick={() => setDisplayOpen(!displayOpen)}>
          <Settings2 size={16} aria-hidden />
        </button>
      </div>
      {displayOpen && (
        <div className="viewer-display" onPointerDown={(e) => e.stopPropagation()}>
          <label>Visual style
            <select value={settings.visualStyle} onChange={(e) => change({ visualStyle: Number(e.target.value) as VisualStyle })}>
              {VISUAL_STYLES.map(({ id, label }, i) => <option key={id} value={i}>{label}</option>)}
            </select>
          </label>
          <label>Projection
            <select value={settings.autoOrthoFaces ? "auto" : settings.perspective ? "perspective" : "ortho"}
              onChange={(e) => change({ autoOrthoFaces: e.target.value === "auto", perspective: e.target.value === "perspective" })}>
              <option value="ortho">Orthographic</option>
              <option value="perspective">Perspective</option>
              <option value="auto">Perspective while orbiting, ortho on faces</option>
            </select>
          </label>
          <label>Field of view · {Math.round(settings.perspectiveFov * 180 / Math.PI)}°
            <input type="range" min={15} max={90} value={Math.round(settings.perspectiveFov * 180 / Math.PI)}
              onChange={(e) => change({ perspectiveFov: Number(e.target.value) * Math.PI / 180 })} />
          </label>
          <label><input type="checkbox" checked={settings.showGrid} onChange={(e) => change({ showGrid: e.target.checked })} /> Grid</label>
          <label><input type="checkbox" checked={settings.showOrigin} onChange={(e) => change({ showOrigin: e.target.checked })} /> Origin</label>
        </div>
      )}
    </div>
  );
});
