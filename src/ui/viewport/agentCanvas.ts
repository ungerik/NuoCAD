// The agent's canvas (docs/plans/2026-12-18-agent-views.md, step V2): pictures of the scene the viewport draws, from a
// camera that is not the user's. The viewport's renderer draws them: the drawing buffer takes the picture's size, the
// scene is drawn from the agent's camera and copied onto a 2D canvas, and the buffer gets the user's size and frame back
// within the same task, so the browser never shows the agent's frame and the user's camera never moves. Drawing into
// the canvas, not a render target, keeps the colours the user sees: three.js leaves its output colour conversion out of
// render targets, which the line materials apply and the body shader does not.
//
// Known limits, each in the plan: the grid, the wireframe silhouettes and the squares of the origin and construction
// planes are built for the user's camera, and the grid and the origin show as the user's switches show them; sketch
// glyphs (dimensions, constraints) are HTML overlays, in viewport pictures only.

import { useThree } from "@react-three/fiber";
import { useEffect } from "react";
import * as THREE from "three";
import { back, type OrbitCamera } from "./camera";
import { lineResolution, setLineResolution } from "./lines";
import { AGENT_VIEW_AXES, AGENT_VIEW_GRID, bodyForPicture, withViewDir, type DrawnOn, type OwnObject } from "./scene";
import { capKey, capsForPicture } from "./SectionCaps";
import { cameraFor, holding, view } from "./view";
import { useViewSettings } from "./viewSettings";
import { useStore } from "../store";
import type { DisplayTessellation } from "../../kernel/types";
import { entityPixels, layeredPixels, type EntityPixels, type IdKind } from "../../view/labels";
import { sceneBounds, type PictureLooks, type ViewScene } from "../../view/scene";
import { textWidth } from "../../view/font";

interface Host {
  readonly gl: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
}

let host: Host | null = null;

/** Hands the viewport's renderer and scene to the agent's canvas: mounted inside the viewport's <Canvas>. */
export function AgentViewHost(): null {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  useEffect(() => {
    const h = { gl, scene };
    host = h;
    return () => void (host === h && (host = null));
  }, [gl, scene]);
  return null;
}

/** Whether the viewport is mounted, so pictures can be drawn. */
export function agentCanvasReady(): boolean {
  return host !== null;
}

function need(): Host {
  if (!host) throw new Error("the viewport is not mounted");
  return host;
}

/** The viewport's element, whose CSS background is the picture's. */
function viewportElement(gl: THREE.WebGLRenderer): HTMLElement | null {
  return gl.domElement.closest(".viewport") ?? gl.domElement.parentElement;
}

/** The viewport's background (src/ui/styles/viewport.css .viewport: a gradient from --viewport_top to --viewport_bottom). */
function paintBackground(ctx: CanvasRenderingContext2D, el: HTMLElement | null, w: number, h: number): void {
  const css = el ? getComputedStyle(el) : null;
  const top = css?.getPropertyValue("--viewport_top").trim() || "#2b2d31";
  const bottom = css?.getPropertyValue("--viewport_bottom").trim() || top;
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, top);
  g.addColorStop(1, bottom);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

function canvas2d(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no 2D canvas");
  return { canvas, ctx };
}

type MeshOf = (body: string, placement: number) => DisplayTessellation | undefined;

export interface ModelOptions {
  readonly width: number;
  readonly height: number;
  readonly grid: boolean;
  readonly axes: boolean;
  /** Count each entity's visible pixels (the labels' pass), or not. */
  readonly ids: IdKind | null;
  /** No background: clear pixels around the scene. */
  readonly transparent?: boolean;
  /** Hide construction chrome (origin, planes, canvases, sketches, tool previews, highlights) so only design bodies draw. */
  readonly cleanModel?: boolean;
  /** The bodies the picture shows, when it shows others than the viewport or fades some (view/shown.ts), or cuts them. */
  readonly shown?: ViewScene;
  /** The picture's section is not the one the viewport shows: every body is drawn for it. */
  readonly recut?: boolean;
  /** A body's display mesh where it stands (BodyView.placement): the faces' and edges' passes draw from it. */
  readonly meshOf?: MeshOf;
}

const placeKey = (body: string, placement: number) => `${placement} ${body}`;
/** Which of its component's places a body's object stands in. */
const placementOf = (x: THREE.Object3D) => (x.userData["placement"] as number | undefined) ?? 0;

/** Makes the viewport's scene show the bodies `s` does, as it does, until `restore` puts it back: the bodies it leaves out
 *  or fades are switched off, and those it fades or the user hid drawn for it; with `recut`, every body is, and what lies
 *  on the faces the view's section leaves gives way to what lies on those the picture's does (DrawnOn.cut). A body only an open dialog's preview has
 *  stays, unless others are isolated, and one the preview takes away stays away. What lies on bodies left out (DrawnOn)
 *  goes with them. `faded`: the objects of the faded ones. */
function showAs(scene: THREE.Scene, s: ViewScene, picture: PictureLooks, recut: boolean): { readonly faded: ReadonlySet<THREE.Object3D>; readonly restore: () => void } {
  const asked = new Map((s.snapshot?.bodies ?? []).filter((b) => !s.hiddenBodies.has(b.name)).map((b) => [placeKey(b.name, b.placement ?? 0), b]));
  const without = new Set([...picture.without].map((b) => placeKey(b.name, b.placement ?? 0)));
  const recuts: ((s: ViewScene) => OwnObject | null)[] = [];
  const off: THREE.Object3D[] = [], there = new Set<string>(), fading = new Set<string>();
  const hidden = useStore.getState().hiddenBodies;
  const isLeftOut = (key: string) => !asked.has(key) && (picture.isolated || without.has(key));
  scene.traverse((x) => {
    if (!x.visible) return;
    const { on, tint, cut } = x.userData as Partial<DrawnOn>;
    if (on) {
      const keys = on.map((b) => placeKey(b.body, b.placement));
      const isFaded = (key: string) => picture.faded.has(asked.get(key)!);
      if (recut && cut) recuts.push(cut);
      if ((recut && cut) || keys.every((key) => isLeftOut(key) || (tint && isFaded(key)))) off.push(x);
      return;
    }
    const name = x.userData["body"];
    if (typeof name !== "string") return;
    const key = placeKey(name, placementOf(x)), b = asked.get(key);
    if (b ? recut || picture.faded.has(b) : isLeftOut(key)) {
      off.push(x);
      if (b) fading.add(key);
    } else if (b) there.add(key);
  });
  const own: OwnObject[] = [];
  const faded = new Set<THREE.Object3D>();
  const restore = () => {
    for (const x of off) x.visible = true;
    for (const o of own) {
      scene.remove(o.object);
      o.free();
    }
  };
  try {
    const style = useViewSettings.getState().visualStyle;
    for (const [key, b] of asked) {
      const mesh = there.has(key) || !(fading.has(key) || hidden.has(b.name)) ? undefined : s.meshes.get(b.meshId);
      if (!mesh) continue;
      const opacity = picture.faded.get(b) ?? 1;
      const o = bodyForPicture(b, mesh, opacity, style);
      own.push(o);
      if (opacity < 1) faded.add(o.object);
      scene.add(o.object);
      const cut = recut || hidden.has(b.name) ? s.section?.bodies.get(b) : undefined;
      if (!cut || !s.section) continue;
      const caps = capsForPicture(b, cut, s.section.state.hatch ? (s.section.hatches.get(b) ?? 0) : null, style);
      own.push(caps);
      scene.add(caps.object);
    }
    for (const make of recuts) {
      const o = make(s);
      if (!o) continue;
      own.push(o);
      scene.add(o.object);
    }
  } catch (e) {
    restore();
    throw e;
  }
  for (const x of off) x.visible = false;
  return { faded, restore };
}

/** A picture that shows the bodies the viewport does. */
const AS_THE_VIEW: PictureLooks = { isolated: false, without: new Set(), leftOut: new Set(), faded: new Map() };

/** The scene drawn from `c` at width × height, and, when asked, each entity's visible pixels. */
export function drawModel(c: OrbitCamera, o: ModelOptions): { canvas: HTMLCanvasElement; pixels: EntityPixels[] | null } {
  const { gl, scene } = need();
  // The view's near and far planes leave out the bodies the user hid, which a picture that isolates them shows.
  const own = o.shown?.picture || o.recut ? o.shown : undefined;
  const box = own ? sceneBounds(own) : null;
  const cam = cameraFor(c, o.width, o.height, box ? holding(view.bounds, [box.min, box.max]) : view.bounds);
  const size = gl.getSize(new THREE.Vector2());
  const dpr = gl.getPixelRatio();
  const res = lineResolution();
  const off: THREE.Object3D[] = [];
  scene.traverse((x) => {
    const k = x.userData["agentView"];
    if (
      x.visible &&
      ((k === AGENT_VIEW_GRID && !o.grid) ||
        (k === AGENT_VIEW_AXES && !o.axes) ||
        (o.cleanModel && x.userData["previewChrome"] === true))
    ) {
      off.push(x);
    }
  });
  const shown = own ? showAs(scene, own, own.picture ?? AS_THE_VIEW, o.recut ?? false) : null;
  for (const x of off) x.visible = false;
  try {
    gl.setSize(o.width, o.height, false);
    setLineResolution(o.width * dpr, o.height * dpr);
    withViewDir(back(c), () => gl.render(scene, cam));
    const { canvas, ctx } = canvas2d(o.width, o.height);
    if (!o.transparent) paintBackground(ctx, viewportElement(gl), o.width, o.height);
    ctx.drawImage(gl.domElement, 0, 0, gl.domElement.width, gl.domElement.height, 0, 0, o.width, o.height);
    return { canvas, pixels: o.ids ? visiblePixels(gl, scene, cam, o.width, o.height, o.ids, o.meshOf ?? (() => undefined), shown?.faded ?? new Set()) : null };
  } finally {
    for (const x of off) x.visible = true;
    shown?.restore();
    gl.setSize(size.x, size.y, false);
    setLineResolution(res.w, res.h);
    // The user's frame again, before the browser shows the canvas.
    gl.render(scene, view.camera);
  }
}

// No colour conversion: an id arrives in the render target as written. Id k is its 24 bits in red, green and blue.
const ID_VERTEX = /* glsl */ `attribute vec3 idc; varying vec3 vId; void main() { vId = idc; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const ID_FRAGMENT = /* glsl */ `varying vec3 vId; void main() { gl_FragColor = vec4(vId, 1.0); }`;

const idColour = (k: number): [number, number, number] => [(k & 255) / 255, ((k >> 8) & 255) / 255, ((k >> 16) & 255) / 255];

/** A geometry of `positions` (xyz per vertex) whose every vertex carries the id colour `ids` gives it. */
function idGeometry(positions: number[], ids: number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  const c = new Float32Array(ids.length * 3);
  ids.forEach((k, i) => c.set(idColour(k), 3 * i));
  g.setAttribute("idc", new THREE.BufferAttribute(c, 3));
  return g;
}

/** A body's object in the scene. */
interface Drawn {
  readonly name: string;
  readonly geometry: THREE.BufferGeometry;
  readonly object: THREE.Object3D;
  /** The faces that close a section's cuts of it (sectionCap.ts). */
  readonly caps: readonly THREE.Mesh[];
}

/** The visible pixels of each body, face or edge the scene shows from `cam`, a `faded` one covering nothing. */
function visiblePixels(gl: THREE.WebGLRenderer, scene: THREE.Scene, cam: THREE.Camera, w: number, h: number, kind: IdKind, meshOf: MeshOf, faded: ReadonlySet<THREE.Object3D>): EntityPixels[] {
  const bodies: Drawn[] = [], caps = new Map<string, THREE.Mesh[]>();
  scene.traverseVisible((x) => {
    const of = x.userData["capOf"];
    if (typeof of === "string") caps.set(of, [...(caps.get(of) ?? []), x as THREE.Mesh]);
  });
  scene.traverseVisible((object) => {
    const name = object.userData["body"], geometry = object.userData["geometry"];
    if (typeof name === "string" && geometry instanceof THREE.BufferGeometry) bodies.push({ name, geometry, object, caps: caps.get(capKey(name, placementOf(object))) ?? [] });
  });
  return layeredPixels(bodies, (b) => faded.has(b.object), (counted, covering, capped) => idPass(gl, counted, covering, capped, cam, w, h, kind, meshOf));
}

/** The visible pixels of each body, face or edge of `bodies` from `cam`: the entities drawn flat, entity k in id colour k, into a
 *  render target read back. Faces of the edges' pass are drawn into depth only, pushed back, so an edge in front shows
 *  and one behind a face does not; the `covering` bodies are drawn so in every pass. A label goes on the entity's pixel nearest the middle of its pixels. */
function idPass(gl: THREE.WebGLRenderer, bodies: readonly Drawn[], covering: readonly Drawn[], capped: readonly Drawn[], cam: THREE.Camera, w: number, h: number, kind: IdKind, meshOf: MeshOf): EntityPixels[] {
  const keys: { body: string; index?: number }[] = [];
  const ids = new THREE.Scene();
  const geometries: THREE.BufferGeometry[] = [];
  const material = new THREE.ShaderMaterial({ vertexShader: ID_VERTEX, fragmentShader: ID_FRAGMENT, side: THREE.DoubleSide });
  const depthOnly = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  const place = (o: THREE.Object3D, x: THREE.Object3D) => {
    x.updateWorldMatrix(true, false);
    o.matrixAutoUpdate = false;
    o.matrix.copy(x.matrixWorld);
    ids.add(o);
  };
  // Before the counted ones, so the depth they leave is there; not pushed back, as those are drawn at their own depth.
  const covers = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
  const cover = (g: THREE.BufferGeometry, x: THREE.Object3D) => {
    const m = new THREE.Mesh(g, kind === "edges" ? depthOnly : covers);
    m.renderOrder = -1;
    place(m, x);
  };
  for (const b of covering) for (const m of [b, ...b.caps.map((c) => ({ geometry: c.geometry, object: c }))]) cover(m.geometry, m.object);
  for (const b of capped) for (const c of b.caps) cover(c.geometry, c);
  bodies.forEach(({ name, geometry, object: x, caps }) => {
    if (kind === "bodies") {
      keys.push({ body: name });
      // A copy: disposing a geometry that shared the body's buffers would take them from the user's frame.
      for (const own of [geometry, ...caps.map((c) => c.geometry)]) {
        const g = own.clone();
        const c = idColour(keys.length), cs = new Float32Array(g.attributes["position"]!.count * 3);
        for (let i = 0; i < cs.length; i += 3) cs.set(c, i);
        g.setAttribute("idc", new THREE.BufferAttribute(cs, 3));
        geometries.push(g);
        place(new THREE.Mesh(g, material), x);
      }
      return;
    }
    // A cut face is no face of its body and hides what is behind it.
    for (const c of caps) cover(c.geometry, c);
    const mesh = meshOf(name, placementOf(x));
    if (!mesh) return;
    const P = mesh.positions;
    if (kind === "faces") {
      const pos: number[] = [], id: number[] = [];
      mesh.faces.forEach((f, index) => {
        keys.push({ body: name, index });
        for (let i = f.start; i < f.start + f.count; i++) {
          const v = mesh.indices[i]!;
          pos.push(P[3 * v]!, P[3 * v + 1]!, P[3 * v + 2]!);
          id.push(keys.length);
        }
      });
      const g = idGeometry(pos, id);
      geometries.push(g);
      place(new THREE.Mesh(g, material), x);
      return;
    }
    place(new THREE.Mesh(geometry, depthOnly), x);
    const pos: number[] = [], id: number[] = [];
    mesh.edges.forEach((e, index) => {
      keys.push({ body: name, index });
      for (let i = e.start; i < e.start + e.count; i++) {
        pos.push(mesh.lines[3 * i]!, mesh.lines[3 * i + 1]!, mesh.lines[3 * i + 2]!);
        id.push(keys.length);
      }
    });
    const g = idGeometry(pos, id);
    geometries.push(g);
    const lines = new THREE.LineSegments(g, material);
    lines.renderOrder = 1;
    place(lines, x);
  });
  if (!keys.length) {
    material.dispose();
    depthOnly.dispose();
    covers.dispose();
    return [];
  }
  const target = new THREE.WebGLRenderTarget(w, h);
  const before = gl.getRenderTarget();
  const clear = gl.getClearColor(new THREE.Color());
  const clearAlpha = gl.getClearAlpha();
  const px = new Uint8Array(w * h * 4);
  try {
    gl.setRenderTarget(target);
    gl.setClearColor(0x000000, 0);
    gl.clear();
    gl.render(ids, cam);
    gl.readRenderTargetPixels(target, 0, 0, w, h, px);
  } finally {
    gl.setRenderTarget(before);
    gl.setClearColor(clear, clearAlpha);
    target.dispose();
    material.dispose();
    depthOnly.dispose();
    covers.dispose();
    for (const g of geometries) g.dispose();
  }
  // Rows come bottom first: y below is from the top.
  return entityPixels((x, y) => {
    const i = ((h - 1 - y) * w + x) * 4;
    return px[i + 3]! > 0 ? px[i]! + 256 * px[i + 1]! + 65536 * px[i + 2]! : 0;
  }, w, h, keys);
}

/** Writes `text` at `at` on a dark pill, and adds its box to `taken`; false, writing nothing, when it would overlap a
 *  label already written. The pill is as wide as the software renderer's (src/view/font.ts textWidth, 12 px a glyph),
 *  not the system font's text, so both renderers' pills collide alike and label the same entities (V5's parity test). */
export function writeLabel(ctx: CanvasRenderingContext2D, text: string, at: readonly [number, number], taken: { x: number; y: number; w: number; h: number }[]): boolean {
  ctx.font = "600 12px system-ui, -apple-system, sans-serif";
  const tw = textWidth(text);
  const box = { x: Math.round(at[0] - tw / 2 - 5), y: Math.round(at[1] - 9), w: tw + 10, h: 18 };
  box.x = Math.max(0, Math.min(ctx.canvas.width - box.w, box.x));
  box.y = Math.max(0, Math.min(ctx.canvas.height - box.h, box.y));
  if (taken.some((t) => box.x < t.x + t.w && t.x < box.x + box.w && box.y < t.y + t.h && t.y < box.y + box.h)) return false;
  taken.push(box);
  ctx.fillStyle = "rgba(20, 22, 26, 0.82)";
  ctx.beginPath();
  ctx.roundRect(box.x, box.y, box.w, box.h, 4);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.fillText(text, box.x + box.w / 2, box.y + box.h / 2 + 0.5);
  return true;
}

/** The SVG overlays drawn over the viewport (sketch geometry and glyphs, handles, the compass): HTML overlays (value
 *  boxes, dialogs, chips) are not drawn. */
const OVERLAY_SVGS = "svg.sketch-overlay, svg.canvas-points, svg.dragsnap, svg.emboss-handles, svg.extrude-arrow, svg.replay-pointer, svg.section-handles, svg.sketch-move-handles, svg.trace-region, .compass svg";
const SVG_STYLE = ["fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity", "stroke-dasharray", "stroke-linecap", "stroke-linejoin", "opacity", "visibility", "display", "font-family", "font-size", "font-weight", "font-style", "text-anchor", "dominant-baseline", "paint-order", "transform", "transform-origin"];

/** `svg` as a standalone image, its computed styles written onto each element (CSS variables and classes resolve). */
function svgImage(svg: SVGSVGElement, w: number, h: number): Promise<HTMLImageElement> {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const from = [svg, ...svg.querySelectorAll("*")], to = [copy, ...copy.querySelectorAll("*")];
  from.forEach((el, i) => {
    const css = getComputedStyle(el);
    const style = SVG_STYLE.map((p) => `${p}:${css.getPropertyValue(p)}`).join(";");
    (to[i] as Element).setAttribute("style", style);
  });
  copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  copy.setAttribute("width", String(w));
  copy.setAttribute("height", String(h));
  copy.style.setProperty("transform", "none");
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`;
  return img.decode().then(() => img);
}

/** What the user sees now: the canvas drawn again from the user's camera, the background and the SVG overlays, at the
 *  viewport's CSS size scaled to fit `max` on its long side. */
export async function drawViewport(max: number): Promise<HTMLCanvasElement> {
  const { gl, scene } = need();
  const el = viewportElement(gl);
  const vw = Math.max(1, Math.round(el?.clientWidth ?? view.width)), vh = Math.max(1, Math.round(el?.clientHeight ?? view.height));
  const k = Math.min(1, max / Math.max(vw, vh));
  const w = Math.max(1, Math.round(vw * k)), h = Math.max(1, Math.round(vh * k));
  const svgs: { img: HTMLImageElement; x: number; y: number; w: number; h: number }[] = [];
  if (el) {
    const box = el.getBoundingClientRect();
    for (const s of el.querySelectorAll<SVGSVGElement>(OVERLAY_SVGS)) {
      const r = s.getBoundingClientRect();
      if (r.width < 1 || r.height < 1 || getComputedStyle(s).display === "none") continue;
      try {
        svgs.push({ img: await svgImage(s, r.width, r.height), x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height });
      } catch {
        // An overlay that does not load as an image is left out.
      }
    }
  }
  // Drawn and copied in one task, after the awaits: the buffer holds the frame only until the browser shows it.
  const { canvas, ctx } = canvas2d(w, h);
  paintBackground(ctx, el, w, h);
  gl.render(scene, view.camera);
  ctx.drawImage(gl.domElement, 0, 0, gl.domElement.width, gl.domElement.height, 0, 0, w, h);
  for (const s of svgs) ctx.drawImage(s.img, s.x * k, s.y * k, s.w * k, s.h * k);
  return canvas;
}

/** A canvas as PNG bytes. */
export function pngOf(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? b.arrayBuffer().then((a) => resolve(new Uint8Array(a)), reject) : reject(new Error("the picture did not encode as PNG"))), "image/png"),
  );
}
