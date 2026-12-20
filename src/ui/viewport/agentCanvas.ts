// The agent's canvas (docs/plans/2026-12-18-agent-views.md, step V2): pictures of the scene the viewport draws, from a
// camera that is not the user's. The viewport's renderer draws them: the drawing buffer takes the picture's size, the
// scene is drawn from the agent's camera and copied onto a 2D canvas, and the buffer gets the user's size and frame back
// within the same task, so the browser never shows the agent's frame and the user's camera never moves. Drawing into
// the canvas, not a render target, keeps the colours the user sees: three.js leaves its output colour conversion out of
// render targets, which the line materials apply and the body shader does not.
//
// Known limits, each in the plan: the grid and the wireframe silhouettes are built for the user's camera, and the grid
// and the origin show as the user's switches show them; sketch glyphs (dimensions, constraints) are HTML overlays, in
// viewport pictures only.

import { useThree } from "@react-three/fiber";
import { useEffect } from "react";
import * as THREE from "three";
import { back, type OrbitCamera } from "./camera";
import { lineResolution, setLineResolution } from "./lines";
import { AGENT_VIEW_AXES, AGENT_VIEW_GRID, withViewDir } from "./scene";
import { cameraFor, view } from "./view";
import type { DisplayTessellation } from "../../kernel/types";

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

/** The viewport's background (styles.css .viewport: a gradient from --viewport_top to --viewport_bottom). */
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

/** What an entity shows in a picture: its visible pixels and where its label goes (picture pixels from the top left). */
export interface EntityPixels {
  readonly body: string;
  /** The face's or edge's index in the body; absent for a body. */
  readonly index?: number;
  readonly count: number;
  readonly anchor: readonly [number, number];
}

/** What the labels' pass counts: whole bodies, each face, or each edge (drawn 1 px wide, behind nothing in front). */
export type IdKind = "bodies" | "faces" | "edges";

export interface ModelOptions {
  readonly width: number;
  readonly height: number;
  readonly grid: boolean;
  readonly axes: boolean;
  /** Count each entity's visible pixels (the labels' pass), or not. */
  readonly ids: IdKind | null;
  /** A body's display mesh: the faces' and edges' passes draw from it. */
  readonly meshOf?: (body: string) => DisplayTessellation | undefined;
}

/** The scene drawn from `c` at width × height, and, when asked, each entity's visible pixels. */
export function drawModel(c: OrbitCamera, o: ModelOptions): { canvas: HTMLCanvasElement; pixels: EntityPixels[] | null } {
  const { gl, scene } = need();
  const cam = cameraFor(c, o.width, o.height);
  const size = gl.getSize(new THREE.Vector2());
  const dpr = gl.getPixelRatio();
  const res = lineResolution();
  const off: THREE.Object3D[] = [];
  scene.traverse((x) => {
    const k = x.userData["agentView"];
    if (x.visible && ((k === AGENT_VIEW_GRID && !o.grid) || (k === AGENT_VIEW_AXES && !o.axes))) off.push(x);
  });
  for (const x of off) x.visible = false;
  try {
    gl.setSize(o.width, o.height, false);
    setLineResolution(o.width * dpr, o.height * dpr);
    withViewDir(back(c), () => gl.render(scene, cam));
    const { canvas, ctx } = canvas2d(o.width, o.height);
    paintBackground(ctx, viewportElement(gl), o.width, o.height);
    ctx.drawImage(gl.domElement, 0, 0, gl.domElement.width, gl.domElement.height, 0, 0, o.width, o.height);
    return { canvas, pixels: o.ids ? entityPixels(gl, scene, cam, o.width, o.height, o.ids, o.meshOf ?? (() => undefined)) : null };
  } finally {
    for (const x of off) x.visible = true;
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

/** The visible pixels of each body, face or edge from `cam`: the entities drawn flat, entity k in id colour k, into a
 *  render target read back. Faces of the edges' pass are drawn into depth only, pushed back, so an edge in front shows
 *  and one behind a face does not. A label goes on the entity's pixel nearest the middle of its pixels. */
function entityPixels(gl: THREE.WebGLRenderer, scene: THREE.Scene, cam: THREE.Camera, w: number, h: number, kind: IdKind, meshOf: (body: string) => DisplayTessellation | undefined): EntityPixels[] {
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
  scene.traverseVisible((x) => {
    const name = x.userData["body"], geometry = x.userData["geometry"];
    if (typeof name !== "string" || !(geometry instanceof THREE.BufferGeometry)) return;
    if (kind === "bodies") {
      keys.push({ body: name });
      // A copy: disposing a geometry that shared the body's buffers would take them from the user's frame.
      const g = geometry.clone();
      const c = idColour(keys.length), cs = new Float32Array(g.attributes["position"]!.count * 3);
      for (let i = 0; i < cs.length; i += 3) cs.set(c, i);
      g.setAttribute("idc", new THREE.BufferAttribute(cs, 3));
      geometries.push(g);
      place(new THREE.Mesh(g, material), x);
      return;
    }
    const mesh = meshOf(name);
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
    for (const g of geometries) g.dispose();
  }
  const n = keys.length;
  // Rows come bottom first: y below is from the top.
  const idAt = (x: number, y: number) => {
    const i = ((h - 1 - y) * w + x) * 4;
    return px[i + 3]! > 0 ? px[i]! + 256 * px[i + 1]! + 65536 * px[i + 2]! : 0;
  };
  const count = new Float64Array(n + 1), sx = new Float64Array(n + 1), sy = new Float64Array(n + 1);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const k = idAt(x, y);
      if (k > 0 && k <= n) (count[k]!++, (sx[k]! += x), (sy[k]! += y));
    }
  const anchor = new Map<number, [number, number]>();
  const far = new Map<number, number>();
  for (let k = 1; k <= n; k++) {
    if (!count[k]) continue;
    const cx = Math.round(sx[k]! / count[k]!), cy = Math.round(sy[k]! / count[k]!);
    if (idAt(cx, cy) === k) anchor.set(k, [cx, cy]);
    else far.set(k, Infinity);
  }
  // An entity whose middle is not its own (a ring, an L, a curved edge): its pixel nearest the middle, all in one sweep.
  if (far.size)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const k = idAt(x, y);
        const best = far.get(k);
        if (best === undefined) continue;
        const d = (x - sx[k]! / count[k]!) ** 2 + (y - sy[k]! / count[k]!) ** 2;
        if (d < best) (far.set(k, d), anchor.set(k, [x, y]));
      }
  // An entity drawn twice (a preview over a body) counts once: the larger.
  const out = new Map<string, EntityPixels>();
  keys.forEach((key, i) => {
    const k = i + 1, a = anchor.get(k);
    const id = key.index === undefined ? key.body : `${key.body}\u0000${key.index}`;
    if (a && (out.get(id)?.count ?? 0) < count[k]!) out.set(id, { ...key, count: count[k]!, anchor: a });
  });
  return [...out.values()];
}

/** Writes `text` at `at` on a dark pill, and adds its box to `taken`; false, writing nothing, when it would overlap a
 *  label already written. */
export function writeLabel(ctx: CanvasRenderingContext2D, text: string, at: readonly [number, number], taken: { x: number; y: number; w: number; h: number }[]): boolean {
  ctx.font = "600 12px system-ui, -apple-system, sans-serif";
  const tw = Math.ceil(ctx.measureText(text).width);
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
const OVERLAY_SVGS = "svg.sketch-overlay, svg.canvas-points, svg.dragsnap, svg.emboss-handles, svg.extrude-arrow, svg.replay-pointer, svg.sketch-move-handles, svg.trace-region, .compass svg";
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
