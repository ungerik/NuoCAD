// The 3D viewport (ui-egui viewport.rs, navigation.rs): an orthographic orbit camera with Z up, the "fusion" mouse
// preset (wheel zooms at the cursor, middle drag pans, right drag orbits; nav-bar modes put orbit/pan/zoom on the left
// button), hover picking and clicks that select or feed the open dialog, and the overlays: axis compass, navigation
// bar, sketch status, status chip, the sketch tool's cursor and value boxes, docked dialogs and the sketch palette.

import { Canvas, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { BodyView } from "../../runtime/protocol";
import { createSketchOn, finishSketch, start } from "../actions";
import { DialogDock, SketchPalette } from "../dialogs/Dialogs";
import { Menu, type MenuItem } from "../shell/Menu";
import { RectRubberBand, RectToolOverlay } from "../sketch/RectTool";
import { rectClick, rectEscape, rectMove, rectPress } from "../sketch/rect";
import { sameSel, useStore, type EdgePick, type Sel } from "../store";
import { back, camera, fit, HOME, lookFrom, orbit, pan, zoomAt, type OrbitCamera, type V3 } from "./camera";
import { Compass } from "./Compass";
import { setLineResolution } from "./lines";
import { NavBar, type StickyMode } from "./NavBar";
import { pickAt, type Pick, type PickInput } from "./pick";
import { Body, CameraAnimator, Grid, Origin, Sketch, type BodyTint } from "./scene";
import { onPlane, syncCamera, view } from "./view";

(view.camera as THREE.OrthographicCamera & { manual?: boolean }).manual = true; // R3F must not resize its frustum

/** Hands react-three-fiber's invalidate to the camera controller and keeps the three.js camera in sync. */
function Sync() {
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    syncCamera(camera.get());
    return camera.subscribe(() => {
      syncCamera(camera.get());
      invalidate();
    });
  }, [invalidate]);
  return null;
}

function pickInput(): PickInput | null {
  const s = useStore.getState();
  if (!s.snapshot || s.tool) return null;
  const kinds: Sel["kind"][] =
    s.dialog?.kind === "createSketch" ? ["plane"]
    : s.dialog?.kind === "fillet" ? ["edge"]
    : s.dialog?.kind === "measure" ? ["face", "edge", "body"]
    : s.dialog ? []
    : ["edge", "face", "plane"];
  const showPlanes = s.showOrigin || s.dialog?.kind === "createSketch";
  return {
    bodies: s.snapshot.bodies,
    meshes: s.meshes,
    hidden: s.hiddenBodies,
    planeSize: showPlanes ? 0.15 * 0.4 * camera.get().distance : 0,
    accept: new Set(kinds),
    planesXray: s.dialog?.kind === "createSketch",
  };
}

/** A click into the open dialog's active input, or a selection (ui-egui viewport.rs:2561-2600, dialogs.rs:1066-1109). */
function clickPick(p: Pick | null, toggle: boolean): void {
  const s = useStore.getState();
  const d = s.dialog;
  if (d?.kind === "createSketch") {
    if (p?.sel.kind === "plane") void createSketchOn(p.sel.name);
    return;
  }
  if (d?.kind === "fillet") {
    if (p?.sel.kind !== "edge") return;
    const sel = p.sel;
    const view = s.snapshot?.bodies.find((b) => b.name === sel.body)?.edges[sel.index];
    if (!view?.ref) return s.say("Fillet: this edge has no stable reference yet (a fillet's own edges are not referencable in the pilot)", true);
    const ref = view.ref;
    const same = (e: EdgePick) => e.ref.step === ref.step && (e.ref.role ?? e.ref.index) === (ref.role ?? ref.index);
    const edges = d.edges.some(same) ? d.edges.filter((e) => !same(e)) : [...d.edges, { body: sel.body, index: sel.index, ref, label: view.label }];
    s.patchDialog({ edges });
    return;
  }
  if (d?.kind === "measure") {
    if (!p) return;
    const items = d.items.length >= 2 ? [p.sel] : [...d.items, p.sel]; // a third pick starts over (dialogs.rs:1069-1072)
    s.patchDialog({ items });
    return;
  }
  if (d) return;
  if (!p) return s.select(null);
  s.select(p.sel, toggle ? "toggle" : "replace");
}

function sceneBounds(): { min: V3; max: V3 } | null {
  const s = useStore.getState();
  const snap = s.snapshot;
  if (!snap) return null;
  const box = new THREE.Box3();
  for (const b of snap.state.bodies) {
    if (s.hiddenBodies.has(b.name)) continue;
    box.expandByPoint(new THREE.Vector3(...b.measures.bbox.min)).expandByPoint(new THREE.Vector3(...b.measures.bbox.max));
  }
  for (const k of snap.sketches) {
    for (const p of k.points) {
      const f = k.frame;
      box.expandByPoint(new THREE.Vector3(f.origin[0] + p.pos[0] * f.xDir[0] + p.pos[1] * f.yDir[0], f.origin[1] + p.pos[0] * f.xDir[1] + p.pos[1] * f.yDir[1], f.origin[2] + p.pos[0] * f.xDir[2] + p.pos[1] * f.yDir[2]));
    }
  }
  return box.isEmpty() ? null : { min: box.min.toArray() as unknown as V3, max: box.max.toArray() as unknown as V3 };
}

export function fitView(): void {
  const b = sceneBounds();
  const c = camera.get();
  camera.animateTo(b ? fit(c, b.min, b.max, view.width / Math.max(1, view.height)) : { ...c, target: [0, 0, 0], distance: 150 });
}

interface Drag {
  readonly kind: "orbit" | "pan" | "zoom" | "click";
  readonly button: number;
  readonly x0: number;
  readonly y0: number;
  lastX: number;
  lastY: number;
  readonly cam0: OrbitCamera;
  moved: boolean;
}

export function Viewport() {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [mode, setMode] = useState<StickyMode>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const snap = useStore((s) => s.snapshot);
  const preview = useStore((s) => s.preview);
  const meshes = useStore((s) => s.meshes);
  const dialog = useStore((s) => s.dialog);
  const hover = useStore((s) => s.hover);
  const selection = useStore((s) => s.selection);
  const hidden = useStore((s) => s.hiddenBodies);
  const showOrigin = useStore((s) => s.showOrigin);
  const status = useStore((s) => s.status);
  const lookReq = useStore((s) => s.lookAtSketch);
  const fitReq = useStore((s) => s.fitRequest);
  const ready = useStore((s) => s.ready);
  const startError = useStore((s) => s.startError);
  const [, setNow] = useState(0);

  // Canvas size → camera frustum and line widths.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      view.width = el.clientWidth;
      view.height = el.clientHeight;
      const dpr = globalThis.devicePixelRatio ?? 1;
      setLineResolution(view.width * dpr, view.height * dpr);
      camera.set(camera.get());
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Near/far follow what is drawn (camera.rs:285-292).
  useEffect(() => {
    const b = sceneBounds();
    view.sceneRadius = b ? Math.max(10, new THREE.Vector3(...b.max).distanceTo(new THREE.Vector3(...b.min)) / 2 + new THREE.Vector3(...b.max).add(new THREE.Vector3(...b.min)).multiplyScalar(0.5).distanceTo(new THREE.Vector3(...camera.get().target))) : 50;
    syncCamera(camera.get());
  }, [snap]);

  const activeFrame = useMemo(() => snap?.sketches.find((k) => k.stepId === snap.state.activeSketch)?.frame ?? null, [snap]);

  // Look at the open sketch: along its normal, the sketch's x axis to the right in top and bottom views
  // (dialogs.rs:3682-3695).
  useEffect(() => {
    if (!lookReq || !activeFrame) return;
    const cur = camera.get();
    const n = activeFrame.normal;
    const o = lookFrom(n, cur.yaw);
    if (Math.abs(n[2]) > 0.999) o.yaw = Math.atan2(-activeFrame.xDir[1], activeFrame.xDir[0]);
    camera.animateTo({ ...cur, ...o, target: activeFrame.origin });
  }, [lookReq]);

  useEffect(() => {
    if (fitReq) fitView();
  }, [fitReq]);

  // The status chip shows for 6 s (viewport.rs:2914-2931).
  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => setNow(Date.now()), 6100);
    return () => clearTimeout(t);
  }, [status]);

  // What is drawn: the preview's bodies while a dialog previews, else the committed ones.
  const bodies: { view: BodyView; tint: BodyTint }[] = useMemo(() => {
    const committed = snap?.bodies ?? [];
    if (!preview) return committed.map((v) => ({ view: v, tint: "normal" as const }));
    const byName = new Map(committed.map((b) => [b.name, b]));
    return preview.snapshot.bodies.map((v) => {
      const old = byName.get(v.name);
      return { view: v, tint: !old ? ("preview_new" as const) : old.meshId !== v.meshId ? ("preview_add" as const) : ("normal" as const) };
    });
  }, [snap, preview]);
  const meshOf = (id: string) => preview?.meshes.get(id) ?? meshes.get(id);
  // A dialog's picked items are highlighted like a selection (ui-egui lib.rs:1030-1038); a picked edge is found again
  // on each drawn body by its reference, so it stays lit on the preview's freshly meshed body.
  const lit: Sel[] = useMemo(() => {
    if (dialog?.kind === "measure") return [...dialog.items];
    if (dialog?.kind !== "fillet") return [];
    const out: Sel[] = [];
    for (const { view: b } of bodies) {
      b.edges.forEach((e, k) => {
        if (e.ref && dialog.edges.some((p) => p.ref.step === e.ref!.step && (p.ref.role ?? p.ref.index) === (e.ref!.role ?? e.ref!.index))) out.push({ kind: "edge", body: b.name, index: k });
      });
    }
    return out;
  }, [dialog, bodies]);
  const consumed = useMemo(() => new Set((snap?.steps ?? []).filter((s) => s.command === "solid.extrude" && !s.retracted).map((s) => String(s.params["sketch"]))), [snap]);
  const sketches = (preview?.snapshot.sketches ?? snap?.sketches ?? []).filter((k) => k.stepId === snap?.state.activeSketch || (k.finished && !consumed.has(k.stepId)));

  const local = (e: { clientX: number; clientY: number }) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    setMenu(null);
    const { x, y } = local(e);
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    const s = useStore.getState();
    let kind: Drag["kind"] = "click";
    if (e.button === 1) kind = e.shiftKey ? "orbit" : "pan";
    else if (e.button === 2) kind = "orbit";
    else if (e.button === 0 && mode) kind = mode;
    else if (e.button === 0 && (e.ctrlKey || e.metaKey) && !s.tool) kind = "orbit"; // Ctrl/Cmd + left drag orbits (navigation.rs:384-387)
    drag.current = { kind, button: e.button, x0: x, y0: y, lastX: x, lastY: y, cam0: camera.get(), moved: false };
    if (kind === "click" && s.tool) rectPress(x, y);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const { x, y } = local(e);
    const d = drag.current;
    const s = useStore.getState();
    if (d) {
      if (Math.hypot(x - d.x0, y - d.y0) > 4) d.moved = true;
      const dx = x - d.lastX, dy = y - d.lastY;
      d.lastX = x;
      d.lastY = y;
      if (d.kind === "orbit" && d.moved) camera.set(orbit(d.cam0, x - d.x0, y - d.y0));
      else if (d.kind === "pan") camera.set(pan(camera.get(), dx, dy, view.height));
      else if (d.kind === "zoom") camera.set(zoomAt(camera.get(), Math.exp(dy * 0.01), camera.get().target));
      else if (d.kind === "click" && s.tool) rectMove(x, y, { ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, shift: e.shiftKey });
      return;
    }
    if (s.tool) return rectMove(x, y, { ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, shift: e.shiftKey });
    const input = pickInput();
    s.setHover(input ? (pickAt(x, y, input)?.sel ?? null) : null);
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    const { x, y } = local(e);
    const s = useStore.getState();
    if (d.kind === "click" && d.button === 0) {
      if (s.tool) return void rectClick(x, y, d.moved);
      if (d.moved) return;
      const input = pickInput();
      clickPick(input ? pickAt(x, y, input) : null, e.shiftKey || e.ctrlKey || e.metaKey);
      return;
    }
    if (d.button === 2 && !d.moved) {
      if (s.tool) return rectEscape(); // right-click ends the pending shape (tools.rs:542-562)
      openContextMenu(e.clientX, e.clientY, x, y);
    }
  };

  const openContextMenu = (cx: number, cy: number, x: number, y: number) => {
    const s = useStore.getState();
    const input = pickInput();
    const p = input ? pickAt(x, y, input) : null;
    if (p && !s.selection.some((q) => sameSel(q, p.sel)) && p.sel.kind !== "plane") s.select(p.sel);
    const sketching = s.snapshot?.state.activeSketch != null;
    let items: MenuItem[];
    if (sketching) {
      items = [
        { label: "2-Point Rectangle", icon: "rect", key: "R", run: () => void start("sketch.rectangle.two_point") },
        "sep",
        { label: "Finish Sketch", icon: "finish", run: () => void finishSketch() },
        "sep",
        { label: "Undo", key: "Ctrl+Z", run: () => void start("edit.undo") },
        { label: "Redo", key: "Ctrl+Y", run: () => void start("edit.redo") },
      ];
    } else if (p?.sel.kind === "edge") {
      items = [
        { label: "Fillet", icon: "fillet", key: "F", run: () => void start("solid.fillet") },
        { label: "Chamfer", icon: "chamfer", disabled: "not ported to NuoCAD yet" },
        "sep",
        { label: "Measure", icon: "measure", key: "I", run: () => void start("inspect.measure") },
        "sep",
        { label: "Clear Selection", key: "Esc", run: () => s.select(null) },
      ];
    } else if (p?.sel.kind === "face") {
      items = [
        { label: "Create Sketch", icon: "sketch", disabled: "sketching on a face is not ported to NuoCAD yet" },
        { label: "Extrude", icon: "extrude", key: "E", disabled: "extruding a face is not ported to NuoCAD yet" },
        "sep",
        { label: "Measure", icon: "measure", key: "I", run: () => void start("inspect.measure") },
        "sep",
        { label: "Clear Selection", key: "Esc", run: () => s.select(null) },
      ];
    } else if (p?.sel.kind === "plane") {
      const name = p.sel.name;
      items = [{ label: "Create Sketch", icon: "sketch", run: () => void createSketchOn(name) }];
    } else {
      items = [
        { label: "Fit", icon: "fit", key: "F6", run: () => fitView() },
        { label: "Home View", icon: "home", run: () => camera.animateTo({ ...camera.get(), ...HOME }) },
        "sep",
        { label: "Extrude", icon: "extrude", key: "E", run: () => void start("solid.extrude") },
        { label: "Fillet", icon: "fillet", key: "F", run: () => void start("solid.fillet") },
        "sep",
        { label: "Undo", key: "Ctrl+Z", run: () => void start("edit.undo") },
        { label: "Redo", key: "Ctrl+Y", run: () => void start("edit.redo") },
        "sep",
        { label: s.showOrigin ? "Hide Origin" : "Show Origin", run: () => s.setShowOrigin(!s.showOrigin) },
      ];
    }
    setMenu({ x: cx, y: cy, items });
  };

  const onWheel = (e: React.WheelEvent) => {
    const { x, y } = local(e);
    const c = camera.get();
    // Anchor: the face under the cursor, else the cursor ray on the plane through the target (navigation.rs:132-145).
    const input = pickInput();
    const hit = input ? pickAt(x, y, { ...input, accept: new Set(["face"]), planeSize: 0 }) : null;
    const anchor: V3 = hit ? (hit.point.toArray() as unknown as V3) : (onPlane(x, y, c.target, back(c)) ?? c.target);
    const steps = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
    const factor = Math.exp(steps * (e.ctrlKey ? 0.01 : 0.0015)); // pinch arrives as a wheel with Ctrl
    camera.set(zoomAt(c, factor, anchor));
  };

  const sketchName = snap?.state.activeSketch ? `Sketch${(snap.sketches.findIndex((k) => k.stepId === snap.state.activeSketch) ?? 0) + 1}` : null;
  const statusVisible = status && Date.now() - status.at < 6000;

  return (
    <div
      ref={ref}
      className="viewport"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={() => useStore.getState().setHover(null)}
      onWheel={onWheel}
      onContextMenu={(e) => e.preventDefault()}
      style={{ cursor: mode ? "move" : undefined }}
    >
      <Canvas camera={view.camera} frameloop="demand" gl={{ antialias: true, alpha: true }} dpr={[1, 2]} style={{ position: "absolute", inset: 0 }}>
        <Sync />
        <CameraAnimator />
        <Grid frame={activeFrame} />
        {(showOrigin || dialog?.kind === "createSketch") && <Origin xray={dialog?.kind === "createSketch"} hover={hover} />}
        {bodies.map(({ view: b, tint }) => {
          const m = meshOf(b.meshId);
          return m && !hidden.has(b.name) ? <Body key={`${b.name}-${b.meshId}`} view={b} mesh={m} tint={tint} hover={hover} selection={lit.length ? [...selection, ...lit] : selection} /> : null;
        })}
        {sketches.map((k) => (
          <Sketch key={k.stepId + (k.stepId === snap?.state.activeSketch ? "-a" : "")} sketch={k} active={k.stepId === snap?.state.activeSketch} />
        ))}
        <RectRubberBand />
      </Canvas>
      <Compass />
      <NavBar mode={mode} setMode={setMode} />
      {sketchName && <div className="dof">{sketchName} — editing</div>}
      {statusVisible && (
        <div className={`overlay-chip ${status.error ? "error" : ""}`} title="Click for all messages of this session" onPointerDown={(e) => e.stopPropagation()} onClick={() => console.table(useStore.getState().messages)}>
          {status.text}
        </div>
      )}
      <RectToolOverlay />
      <SketchPalette />
      <DialogDock />
      {menu && <Menu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      {!ready && <div className={`startup ${startError ? "error" : ""}`}>{startError ?? "Starting the CAD runtime (OpenCascade and planegcs)…"}</div>}
    </div>
  );
}
