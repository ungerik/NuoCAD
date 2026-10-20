// The 3D scene: grid, origin, bodies and sketches, drawn as solidcraft draws them (receipts per part; colours from
// theme.ts). Objects are built imperatively and handed to react-three-fiber as primitives.

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import type { BodyMesh, Frame } from "../../kernel/types";
import type { SketchView } from "../../ops/cadops";
import type { BodyView } from "../../runtime/protocol";
import { useStore, type Sel } from "../store";
import { FIXED, THEMES, type Tokens } from "../theme";
import { back, camera, gridStep, halfHeight } from "./camera";
import { cssColor, disposeLine, lineSegments } from "./lines";
import { bodyMaterial, lifted, srgb } from "./materials";
import { planeCorners } from "./pick";
import { pixelSize } from "./view";

/** Every body material, so a camera move updates the view direction the lighting uses. */
const shaded = new Set<THREE.ShaderMaterial>();
function trackShaded(m: THREE.ShaderMaterial): THREE.ShaderMaterial {
  shaded.add(m);
  m.uniforms["viewDir"]!.value = new THREE.Vector3(...back(camera.get()));
  return m;
}
function untrack(m: THREE.Material): void {
  shaded.delete(m as THREE.ShaderMaterial);
  m.dispose();
}

function useTokens(): Tokens {
  return THEMES[useStore((s) => s.theme)];
}

/** Re-renders a component whenever the camera moves (for camera-dependent geometry), and keeps lights aimed. */
function useCameraTick(onChange: () => void): void {
  const invalidate = useThree((s) => s.invalidate);
  useEffect(
    () =>
      camera.subscribe(() => {
        const b = new THREE.Vector3(...back(camera.get()));
        for (const m of shaded) (m.uniforms["viewDir"]!.value as THREE.Vector3).copy(b);
        onChange();
        invalidate();
      }),
    [invalidate, onChange],
  );
}

// ---- grid (engine view.rs:191-202, ui-egui viewport.rs:750-792) ------------------------------------------------------

/** The ground grid on world XY, or on the open sketch's plane: minor 0.7 px, major 1 px, no fade, always behind. */
export function Grid({ frame }: { frame: Frame | null }) {
  const t = useTokens();
  const group = useRef<THREE.Group>(null);
  const keyRef = useRef("");
  const rebuild = useMemo(
    () => () => {
      const g = group.current;
      if (!g) return;
      const c = camera.get();
      const hh = halfHeight(c);
      const { minor, major } = gridStep(hh);
      const f = frame ?? { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
      // Centre: the camera target's foot on the plane, snapped to the major step (view.rs:364-367).
      const rel = new THREE.Vector3(...c.target).sub(new THREE.Vector3(...f.origin));
      const u0 = Math.round(rel.dot(new THREE.Vector3(...f.xDir)) / major) * major;
      const v0 = Math.round(rel.dot(new THREE.Vector3(...f.yDir)) / major) * major;
      const slant = Math.abs(new THREE.Vector3(...back(c)).dot(new THREE.Vector3(...f.normal)));
      const ext = Math.min(300 * minor, (Math.ceil((3 * hh) / major) * major) / Math.max(slant, 0.25));
      const n = Math.ceil(ext / minor);
      const key = `${minor}|${u0}|${v0}|${n}|${frame ? "s" : "w"}|${t.grid}`;
      if (key === keyRef.current) return;
      keyRef.current = key;
      const minorPos: number[] = [], majorPos: number[] = [];
      const P = (u: number, v: number) => {
        const o = f.origin, x = f.xDir, y = f.yDir;
        return [o[0] + u * x[0] + v * y[0], o[1] + u * x[1] + v * y[1], o[2] + u * x[2] + v * y[2]];
      };
      for (let i = -n; i <= n; i++) {
        const u = u0 + i * minor, v = v0 + i * minor;
        const isMajor = (k: number) => Math.abs(Math.round(k / major) * major - k) < minor * 1e-3;
        (isMajor(u) ? majorPos : minorPos).push(...P(u, v0 - n * minor), ...P(u, v0 + n * minor));
        (isMajor(v) ? majorPos : minorPos).push(...P(u0 - n * minor, v), ...P(u0 + n * minor, v));
      }
      for (const child of [...g.children]) {
        g.remove(child);
        (child as THREE.LineSegments).geometry.dispose();
        ((child as THREE.LineSegments).material as THREE.Material).dispose();
      }
      // Opaque on purpose: three.js draws transparent materials after every opaque one, which would put the grid over
      // the model. A 0.7 px minor line is the minor colour blended 70% over the background instead.
      const mk = (pos: number[], color: string, opacity: number) => {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
        const c = new THREE.Color(t.viewport_top).lerp(new THREE.Color(color), opacity);
        const mat = new THREE.LineBasicMaterial({ color: c, depthTest: false, depthWrite: false });
        const l = new THREE.LineSegments(geo, mat);
        l.renderOrder = -10; // drawn first: the model always hides it (gpu/view.rs:62-64)
        l.frustumCulled = false;
        return l;
      };
      g.add(mk(minorPos, t.grid, 0.7), mk(majorPos, t.grid_major, 1));
    },
    [frame, t],
  );
  useEffect(() => {
    keyRef.current = "";
    rebuild();
  }, [rebuild]);
  useCameraTick(rebuild);
  return <group ref={group} />;
}

// ---- origin (viewport.rs:960-2014, selection.rs:117-129) ---------------------------------------------------------------

/** Positive half-axes (solid to `size`, dashed to 1.8·size), the three plane squares, and the origin point. */
export function Origin({ xray, hover }: { xray: boolean; hover: Sel | null }) {
  const group = useRef<THREE.Group>(null);
  const dot = useRef<THREE.Sprite>(null);
  const built = useMemo(() => {
    const g = new THREE.Group();
    const axes: [string, number[]][] = [
      [FIXED.axis_x, [1, 0, 0]],
      [FIXED.axis_y, [0, 1, 0]],
      [FIXED.axis_z, [0, 0, 1]],
    ];
    const lines: LineSegments2[] = [];
    for (const [color, d] of axes) {
      const solid = lineSegments([0, 0, 0, d[0]!, d[1]!, d[2]!], { color, width: 2 });
      const dashed = lineSegments([d[0]!, d[1]!, d[2]!, 1.8 * d[0]!, 1.8 * d[1]!, 1.8 * d[2]!], { color, width: 1.5, dashed: { dash: 0.08, gap: 0.08 } });
      lines.push(solid, dashed);
      g.add(solid, dashed);
    }
    const planes = new Map<string, { fill: THREE.Mesh; edge: LineSegments2 }>();
    for (const name of ["XY", "XZ", "YZ"] as const) {
      const [a, b, c, d] = planeCorners(name, 1);
      const geo = new THREE.BufferGeometry().setFromPoints([a!, b!, c!, a!, c!, d!]);
      const { color, alpha } = cssColor(FIXED.origin_plane);
      const fill = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: alpha, side: THREE.DoubleSide, depthWrite: false }));
      const e = cssColor(FIXED.origin_plane_edge);
      const edge = lineSegments([a!, b!, b!, c!, c!, d!, d!, a!].flatMap((p) => [p.x, p.y, p.z]), { color: `#${e.color.getHexString()}`, width: 1.2, opacity: e.alpha });
      g.add(fill, edge);
      planes.set(name, { fill, edge });
      lines.push(edge);
    }
    return { g, lines, planes };
  }, []);
  useEffect(
    () => () => {
      for (const l of built.lines) disposeLine(l);
      for (const p of built.planes.values()) (p.fill.material as THREE.Material).dispose();
    },
    [built],
  );
  // During Create Sketch the planes draw through the model; hover lights a plane (viewport.rs:1987-1996).
  useEffect(() => {
    for (const [name, p] of built.planes) {
      const mat = p.fill.material as THREE.MeshBasicMaterial;
      const lit = hover?.kind === "plane" && hover.name === name;
      const c = cssColor(lit ? FIXED.origin_plane_hover : FIXED.origin_plane);
      mat.color.copy(c.color);
      mat.opacity = c.alpha;
      mat.depthTest = !xray;
      p.fill.renderOrder = xray ? 5 : 0;
      p.edge.material.depthTest = !xray;
      p.edge.renderOrder = xray ? 6 : 0;
    }
  }, [built, xray, hover]);
  const scale = useMemo(
    () => () => {
      const c = camera.get();
      const size = 0.15 * halfHeight(c); // origin_size: 7.5% of the view height
      group.current?.scale.setScalar(size);
      dot.current?.scale.setScalar(9 * pixelSize(c));
    },
    [],
  );
  useEffect(scale, [scale]);
  useCameraTick(scale);
  const dotTexture = useMemo(() => {
    const cv = document.createElement("canvas");
    cv.width = cv.height = 32;
    const ctx = cv.getContext("2d")!;
    ctx.fillStyle = "rgb(214,215,218)";
    ctx.strokeStyle = "rgb(110,110,110)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(16, 16, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    return new THREE.CanvasTexture(cv);
  }, []);
  return (
    <>
      <primitive ref={group} object={built.g} />
      <sprite ref={dot} renderOrder={7}>
        <spriteMaterial map={dotTexture} depthTest={false} />
      </sprite>
    </>
  );
}

// ---- bodies (viewport.rs:577-2211, viewport.wgsl) ----------------------------------------------------------------------

function bodyGeometry(mesh: BodyMesh): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(mesh.normals, 3));
  g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  return g;
}

function edgePositions(mesh: BodyMesh, only?: number): Float32Array {
  if (only === undefined) return mesh.lines;
  const e = mesh.edges[only];
  return e ? mesh.lines.slice(3 * e.start, 3 * (e.start + e.count)) : new Float32Array();
}

function faceGeometry(mesh: BodyMesh, k: number): THREE.BufferGeometry {
  const f = mesh.faces[k];
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(mesh.normals, 3));
  g.setIndex(new THREE.BufferAttribute(f ? mesh.indices.slice(f.start, f.start + f.count) : new Uint32Array(), 1));
  return g;
}

export type BodyTint = "normal" | "preview_new" | "preview_add";

/** One body: shaded faces and 1.3 px edges in `body_edge`, plus face and edge highlights for hover and selection. */
export function Body({ view, mesh, tint, hover, selection }: { view: BodyView; mesh: BodyMesh; tint: BodyTint; hover: Sel | null; selection: readonly Sel[] }) {
  const t = useTokens();
  const bodySelected = selection.some((s) => s.kind === "body" && s.body === view.name);
  const bodyHover = hover?.kind === "body" && hover.body === view.name;
  const baseCss = tint === "preview_new" ? t.preview_new : tint === "preview_add" ? t.preview_add : t.body;
  const geometry = useMemo(() => bodyGeometry(mesh), [mesh]);
  const material = useMemo(() => trackShaded(bodyMaterial({ base: srgb(baseCss) })), [baseCss]);
  useEffect(() => {
    // Selected body: lit fill (110,170,235); hovered body: +40 per channel (viewport.rs:2062-2069).
    material.uniforms["base"]!.value = bodySelected ? srgb(FIXED.body_selected) : bodyHover ? lifted(baseCss, FIXED.hover_face_lift) : srgb(baseCss);
  }, [material, bodySelected, bodyHover, baseCss]);
  const edges = useMemo(() => lineSegments(edgePositions(mesh), { color: t.body_edge, width: 1.3 }), [mesh, t.body_edge]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => untrack(material), [material]);
  useEffect(() => () => disposeLine(edges), [edges]);

  const faceSel = selection.filter((s) => s.kind === "face" && s.body === view.name).map((s) => (s as { index: number }).index);
  const faceHover = hover?.kind === "face" && hover.body === view.name ? hover.index : -1;
  const edgeSel = selection.filter((s) => s.kind === "edge" && s.body === view.name).map((s) => (s as { index: number }).index);
  const edgeHover = hover?.kind === "edge" && hover.body === view.name ? hover.index : -1;
  return (
    <group>
      <mesh geometry={geometry} material={material} />
      <primitive object={edges} />
      {faceSel.map((k) => (
        <FaceHighlight key={`fs${k}`} mesh={mesh} index={k} color={srgb(FIXED.sel_face)} lit={false} />
      ))}
      {faceHover >= 0 && !faceSel.includes(faceHover) && <FaceHighlight mesh={mesh} index={faceHover} color={lifted(baseCss, FIXED.hover_face_lift)} lit />}
      {edgeSel.map((k) => (
        <EdgeHighlight key={`es${k}`} mesh={mesh} index={k} kind="selected" />
      ))}
      {edgeHover >= 0 && !edgeSel.includes(edgeHover) && <EdgeHighlight mesh={mesh} index={edgeHover} kind="hover" />}
    </group>
  );
}

function FaceHighlight({ mesh, index, color, lit }: { mesh: BodyMesh; index: number; color: THREE.Vector3; lit: boolean }) {
  const geometry = useMemo(() => faceGeometry(mesh, index), [mesh, index]);
  // Pulled toward the eye so it wins over the body's own face (gpu/view.rs:1172-1184: bias -8, slope -1).
  const material = useMemo(() => trackShaded(bodyMaterial({ base: color, lit, offset: -1 })), [color, lit]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => untrack(material), [material]);
  return <mesh geometry={geometry} material={material} renderOrder={1} />;
}

/** Hover: black 2 px core in a light 5 px halo; selected: blue 3 px core in a 6 px rim (viewport.rs:2071-2077, 2201-2211). */
function EdgeHighlight({ mesh, index, kind }: { mesh: BodyMesh; index: number; kind: "hover" | "selected" }) {
  const lines = useMemo(() => {
    const pos = edgePositions(mesh, index);
    return kind === "hover"
      ? [lineSegments(pos, { color: FIXED.hover_halo, width: 5, depthTest: false }), lineSegments(pos, { color: "#000000", width: 2, depthTest: false })]
      : [lineSegments(pos, { color: FIXED.sel_edge_rim, width: 6, depthTest: false }), lineSegments(pos, { color: FIXED.sel_edge, width: 3, depthTest: false })];
  }, [mesh, index, kind]);
  useEffect(() => () => lines.forEach(disposeLine), [lines]);
  return (
    <>
      {lines.map((l, i) => (
        <primitive key={i} object={l} renderOrder={2 + i} />
      ))}
    </>
  );
}

// ---- sketches (viewport.rs:797-898, 3312-3340) -------------------------------------------------------------------------

export function toWorld(f: Frame, p: readonly [number, number]): THREE.Vector3 {
  return new THREE.Vector3(
    f.origin[0] + p[0] * f.xDir[0] + p[1] * f.yDir[0],
    f.origin[1] + p[0] * f.xDir[1] + p[1] * f.yDir[1],
    f.origin[2] + p[0] * f.xDir[2] + p[1] * f.yDir[2],
  );
}

/** Closed loops of a sketch as point-id rings, walked through line endpoints (the pilot's sketches are line loops). */
export function closedLoops(sk: SketchView): string[][] {
  const lines = sk.curves.filter((c) => !c.construction);
  const used = new Set<string>();
  const loops: string[][] = [];
  for (const first of lines) {
    if (used.has(first.id)) continue;
    const ring = [first.start];
    let at = first.end;
    used.add(first.id);
    let closed = false;
    for (let guard = 0; guard < lines.length; guard++) {
      if (at === first.start) {
        closed = true;
        break;
      }
      ring.push(at);
      const next = lines.find((l) => !used.has(l.id) && (l.start === at || l.end === at));
      if (!next) break;
      used.add(next.id);
      at = next.start === at ? next.end : next.start;
    }
    if (closed && ring.length >= 3) loops.push(ring);
  }
  return loops;
}

/** A sketch: 2 px curves (blue while edited and under-constrained, near-black/white when done), the profile fill, and
 *  5 px point squares while it is the open sketch. */
export function Sketch({ sketch, active }: { sketch: SketchView; active: boolean }) {
  const t = useTokens();
  const built = useMemo(() => {
    const pos = new Map(sketch.points.map((p) => [p.id, p.pos]));
    const segs: number[] = [];
    for (const c of sketch.curves) {
      const a = pos.get(c.start), b = pos.get(c.end);
      if (!a || !b) continue;
      const wa = toWorld(sketch.frame, a), wb = toWorld(sketch.frame, b);
      segs.push(wa.x, wa.y, wa.z, wb.x, wb.y, wb.z);
    }
    const curveColor = active ? t.sketch : t.sketch_fixed;
    const curves = lineSegments(segs, { color: curveColor, width: 2, depthTest: !active });
    curves.renderOrder = active ? 8 : 0;
    // Profile fill, lifted 0.01 along the normal (viewport.rs:797-807).
    const lift = new THREE.Vector3(...sketch.frame.normal).multiplyScalar(0.01);
    const fills: THREE.Mesh[] = [];
    for (const ring of closedLoops(sketch)) {
      const pts2 = ring.map((id) => new THREE.Vector2(...(pos.get(id) ?? [0, 0])));
      const tris = THREE.ShapeUtils.triangulateShape(pts2, []);
      const verts: number[] = [];
      for (const tri of tris) for (const i of tri) {
        const w = toWorld(sketch.frame, [pts2[i]!.x, pts2[i]!.y]).add(lift);
        verts.push(w.x, w.y, w.z);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
      const { color, alpha } = cssColor(t.profile_fill);
      fills.push(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: alpha, side: THREE.DoubleSide, depthWrite: false })));
    }
    let points: THREE.Points | null = null;
    if (active) {
      const pv: number[] = [];
      for (const p of sketch.points) {
        const w = toWorld(sketch.frame, p.pos);
        pv.push(w.x, w.y, w.z);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pv, 3));
      points = new THREE.Points(geo, new THREE.PointsMaterial({ color: new THREE.Color(t.sketch), size: 5 * (globalThis.devicePixelRatio ?? 1), sizeAttenuation: false, depthTest: false }));
      points.renderOrder = 9;
    }
    return { curves, fills, points };
  }, [sketch, active, t]);
  useEffect(
    () => () => {
      disposeLine(built.curves);
      for (const f of built.fills) {
        f.geometry.dispose();
        (f.material as THREE.Material).dispose();
      }
      built.points?.geometry.dispose();
    },
    [built],
  );
  return (
    <group>
      <primitive object={built.curves} />
      {built.fills.map((f, i) => (
        <primitive key={i} object={f} />
      ))}
      {built.points && <primitive object={built.points} />}
    </group>
  );
}

/** Keeps the frameloop running while the camera animates (frameloop "demand" otherwise). */
export function CameraAnimator() {
  useFrame(({ invalidate }) => {
    if (camera.tick()) invalidate();
  });
  return null;
}
