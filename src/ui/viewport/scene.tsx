// The 3D scene: grid, origin, bodies and sketches, drawn as solidcraft draws them (receipts per part; colours from
// theme.ts). Objects are built imperatively and handed to react-three-fiber as primitives.

import { useFrame, useThree } from "@react-three/fiber";
import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import type { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import type { DisplayTessellation, Frame } from "../../kernel/types";
import type { SketchView } from "../../ops/cadops";
import type { BodyView } from "../../runtime/protocol";
import { useStore, type Sel } from "../store";
import { activeCadTokens, FIXED, THEMES, type Tokens } from "../theme";
import { useCadTokens } from "../theme/hooks";
import { back, camera, dot as dotV, eye, fovOf, gridStep, halfHeight, originSize } from "./camera";
import { cssColor, disposeLine, disposeMaterial, lineMaterial, lineSegments, segmentsWith, type LineStyle } from "./lines";
import { candidatesOf, silhouetteSegments } from "../../view/silhouette.js";
import { styleDraws, type VisualStyle } from "./viewSettings";
import type { BodyTint } from "./previewLook";
import { shownPaint, type TessellationPaint } from "../../mesh/paint";
import { textureFor, texturesThere, usePaintColor, usePaints } from "../paints";
import { bodyMaterial, lifted, paintMaterial, srgb } from "./materials";
import { lookGroups, paintGroups, type LookGroup, type PaintGroup } from "./looks";
import { curvePolyline } from "../../sketch/geom";
import { gridLayout, gridSegments } from "../../view/grid";
import type { ViewScene } from "../../view/scene";
import { conflictHeld } from "../sketch/annotate";
import { planeCorners } from "./pick";
import { pixelSize, view } from "./view";

/** Every body material, so a camera move updates the view direction the lighting uses. */
const shaded = new Set<THREE.ShaderMaterial>();
function trackShaded(m: THREE.ShaderMaterial): THREE.ShaderMaterial {
  shaded.add(m);
  m.uniforms["viewDir"]!.value = new THREE.Vector3(...back(camera.get()));
  return m;
}
/** Runs `draw` with the body lighting aimed from `dir` (the agent's camera), then aims it back at the view's camera. */
export function withViewDir<T>(dir: readonly [number, number, number], draw: () => T): T {
  for (const m of shaded) (m.uniforms["viewDir"]!.value as THREE.Vector3).set(dir[0], dir[1], dir[2]);
  try {
    return draw();
  } finally {
    const b = new THREE.Vector3(...back(camera.get()));
    for (const m of shaded) (m.uniforms["viewDir"]!.value as THREE.Vector3).copy(b);
  }
}

/** What the agent's canvas finds in the scene (agentCanvas.ts): the grid and the origin, to leave out on request, and
 *  each body's group: its name, which of its component's places it stands in, and its face geometry for the labels' pass. */
export const AGENT_VIEW_GRID = "grid";
export const AGENT_VIEW_AXES = "axes";

/** `userData` of what is drawn on bodies apart from their own objects (an agent's marks, a decal): the bodies it lies on,
 *  so a picture that leaves them all out leaves it out too. `tint`: it covers their faces, and goes with one that is
 *  faded as well, which it would show solid. `cut`: it is drawn as the view's section leaves the bodies, so a picture cut
 *  otherwise shows what this makes of that picture's scene instead: nothing, where the picture leaves nothing of it. */
export interface DrawnOn {
  readonly on: readonly { readonly body: string; readonly placement: number }[];
  readonly tint?: true;
  readonly cut?: (s: ViewScene) => OwnObject | null;
}

/** An object one picture shows, made for it; `free` it when the picture is drawn. */
export interface OwnObject {
  readonly object: THREE.Object3D;
  readonly free: () => void;
}

function untrack(m: THREE.Material): void {
  shaded.delete(m as THREE.ShaderMaterial);
  m.dispose();
}

function useTokens(): Tokens {
  return useCadTokens();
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
      // The layout and lines are the view core's, which a picture without a browser draws them from too.
      const layout = gridLayout(camera.get(), frame);
      const key = `${layout.minor}|${layout.u0}|${layout.v0}|${layout.n}|${frame ? "s" : "w"}|${t.grid}`;
      if (key === keyRef.current) return;
      keyRef.current = key;
      const { minor: minorPos, major: majorPos } = gridSegments(layout);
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
  // The Grid switch unmounts it: free its lines then, as a rebuild does.
  useEffect(() => {
    const g = group.current;
    return () => {
      for (const child of [...(g?.children ?? [])]) {
        g!.remove(child);
        (child as THREE.LineSegments).geometry.dispose();
        ((child as THREE.LineSegments).material as THREE.Material).dispose();
      }
    };
  }, []);
  useCameraTick(rebuild);
  return <group ref={group} userData={{ agentView: AGENT_VIEW_GRID }} />;
}

// ---- origin (viewport.rs:960-2014, selection.rs:117-129) ---------------------------------------------------------------

/** Positive half-axes (solid to `size`, dashed to 1.8·size), the three plane squares, and the origin point. */
export function Origin({ xray, hover }: { xray: boolean; hover: Sel | null }) {
  // Split Body's planes stay lit, as its construction planes do (ConstructionPlanes.tsx).
  const cuts = useStore((s) => (s.dialog?.kind === "splitBody" ? s.dialog.tools : undefined));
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
      const fill = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: alpha, side: THREE.DoubleSide, forceSinglePass: true, depthWrite: false }));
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
      const lit = (hover?.kind === "plane" && hover.name === name) || cuts?.some((t) => t.kind === "plane" && t.value === name);
      const c = cssColor(lit ? FIXED.origin_plane_hover : FIXED.origin_plane);
      mat.color.copy(c.color);
      mat.opacity = c.alpha;
      mat.depthTest = !xray;
      p.fill.renderOrder = xray ? 5 : 0;
      p.edge.material.depthTest = !xray;
      p.edge.renderOrder = xray ? 6 : 0;
    }
  }, [built, xray, hover, cuts]);
  const scale = useMemo(
    () => () => {
      const c = camera.get();
      group.current?.scale.setScalar(originSize(c));
      // 9 px on screen: in perspective at the origin's depth, which is not the target's.
      const depth = Math.max(1e-9, dotV(eye(c), back(c)));
      dot.current?.scale.setScalar(9 * (c.perspective ? (2 * depth * Math.tan(fovOf(c) / 2)) / Math.max(1, view.height) : pixelSize(c)));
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
    <group userData={{ agentView: AGENT_VIEW_AXES }}>
      <primitive ref={group} object={built.g} />
      <sprite ref={dot} renderOrder={7}>
        <spriteMaterial map={dotTexture} depthTest={false} />
      </sprite>
    </group>
  );
}

// ---- bodies (viewport.rs:577-2211, viewport.wgsl) ----------------------------------------------------------------------

function bodyGeometry(mesh: DisplayTessellation): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(mesh.normals, 3));
  g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  return g;
}

export function edgePositions(mesh: DisplayTessellation, only?: number): Float32Array {
  if (only === undefined) return mesh.lines;
  const e = mesh.edges[only];
  return e ? mesh.lines.slice(3 * e.start, 3 * (e.start + e.count)) : new Float32Array();
}

/** One face's triangles, with the stretch of the body's vertices they use: the whole body's would be sent to the graphics
 *  card again for every face the pointer crosses. */
export function faceGeometry(mesh: Pick<DisplayTessellation, "positions" | "normals" | "indices" | "faces">, k: number): THREE.BufferGeometry {
  const f = mesh.faces[k];
  const own = f ? mesh.indices.slice(f.start, f.start + f.count) : new Uint32Array();
  let lo = own.length ? Infinity : 0, hi = -1;
  for (const i of own) (lo = Math.min(lo, i)), (hi = Math.max(hi, i));
  for (let i = 0; i < own.length; i++) own[i]! -= lo;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(mesh.positions.subarray(3 * lo, 3 * (hi + 1)), 3));
  g.setAttribute("normal", new THREE.BufferAttribute(mesh.normals.subarray(3 * lo, 3 * (hi + 1)), 3));
  g.setIndex(new THREE.BufferAttribute(own, 1));
  return g;
}

/** A body's edges, behind the model only: the depth test passes where a face is nearer than the edge. Pulled toward the
 *  eye by more than the faces are pushed back, so a visible edge (at its own depth, or its face's) never passes by
 *  roundoff. Opaque, `text` at 35% over the body's colour (upstream blends it translucent over the faces it shows
 *  through): a translucent fat line doubles its alpha where a curve's short segments overlap, beading every circle. */
function hiddenEdgeLines(edgePos: Float32Array, baseCss: string, ink: string): LineSegments2 {
  const c = srgb(baseCss).lerp(srgb(ink), 0.35).multiplyScalar(255).round();
  const l = lineSegments(edgePos, { color: `rgb(${c.x},${c.y},${c.z})`, width: 1 });
  l.material.depthFunc = THREE.GreaterDepth;
  l.material.depthWrite = false;
  l.material.polygonOffset = true;
  l.material.polygonOffsetFactor = -2;
  l.material.polygonOffsetUnits = -16;
  return l;
}

export type { BodyTint } from "./previewLook";

/**
 * One body in a visual style (viewport.rs body_scene), plus face and edge highlights for hover and selection:
 * shaded faces with 1.3 px edges in `body_edge` (Shaded with edges); the faces alone (Shaded); the edges and the
 * outlines of curved faces in `text`, no faces (Wireframe: a lit body still shows, as upstream draws a whole lit body
 * from its faces); or shaded with edges, and the edges behind the model 1 px in `text` at 35% (Shaded with hidden
 * edges). That `text` is the appearance's baseline ink (THEMES), not the theme's: a palette changes the interface's text,
 * never the model's edges (decision 2 of docs/plans/2026-12-21-t3-ui-stack-and-themes.md; a theme's `cad` section has no
 * key for it).
 *
 * Drawn again only when its own props change, so a hover costs the bodies it leaves and enters, not every body: the
 * viewport gives each the `hover` on it and nothing of another's, and `selection` as one list until it changes. `whole`:
 * the placement it is drawn in is selected or under the pointer.
 */
export const Body = memo(function Body({ view, mesh, tint, added, hover, selection, whole, style = 0 }: { view: BodyView; mesh: DisplayTessellation; tint: BodyTint; added?: readonly number[] | undefined; hover: Sel | null; selection: readonly Sel[]; whole?: "selected" | "hover" | undefined; style?: VisualStyle }) {
  const t = useTokens();
  const ink = THEMES[useStore((s) => s.theme)].text;
  const draws = styleDraws(style);
  const bodySelected = whole === "selected" || selection.some((s) => s.kind === "body" && s.body === view.name);
  const bodyHover = whole === "hover" || hover?.kind === "body" && hover.body === view.name;
  const baseCss = tint === "preview_new" ? t.preview_new : tint === "preview_add" ? t.preview_add : t.body;
  const geometry = useMemo(() => bodyGeometry(mesh), [mesh]);
  const material = useMemo(() => trackShaded(bodyMaterial({ base: srgb(baseCss) })), [baseCss]);
  useEffect(() => {
    // Selected body: lit fill (110,170,235); hovered body: +40 per channel (viewport.rs:2062-2069).
    material.uniforms["base"]!.value = bodySelected ? srgb(FIXED.body_selected) : bodyHover ? lifted(baseCss, FIXED.hover_face_lift) : srgb(baseCss);
  }, [material, bodySelected, bodyHover, baseCss]);
  const edgeColor = draws.faces ? t.body_edge : ink;
  // The edges' segment pairs, shared by the visible and the hidden pass.
  const edgePos = useMemo(() => (draws.edges ? edgePositions(mesh) : null), [mesh, draws.edges]);
  const edges = useMemo(() => (edgePos ? lineSegments(edgePos, { color: edgeColor, width: 1.3 }) : null), [edgePos, edgeColor]);
  const hiddenEdges = useMemo(() => {
    return draws.hiddenEdges && edgePos ? hiddenEdgeLines(edgePos, baseCss, ink) : null;
  }, [edgePos, ink, baseCss, draws.hiddenEdges]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => untrack(material), [material]);
  useEffect(() => () => void (edges && disposeLine(edges)), [edges]);
  useEffect(() => () => void (hiddenEdges && disposeLine(hiddenEdges)), [hiddenEdges]);

  // What its file painted it with (src/mesh/paint.ts) stays on under the highlights, which wash over it: a textured model
  // that turned one flat blue would lose what tells its parts apart.
  const paint = useMemo(() => (tint === "normal" ? shownPaint(mesh, view.looks) : null), [mesh, view.looks, tint]);
  // The design's looks (looks.ts): a selected or hovered body is drawn whole in its highlight, and a preview's tint wins,
  // as upstream's selection and preview override looks.
  const groups = useMemo(() => (tint === "normal" && !paint ? lookGroups(mesh, view.looks, baseCss) : null), [mesh, view.looks, baseCss, tint, paint]);
  const looked = groups !== null && !bodySelected && !bodyHover;
  const faceSel = selection.filter((s) => s.kind === "face" && s.body === view.name).map((s) => (s as { index: number }).index);
  const faceHover = hover?.kind === "face" && hover.body === view.name ? hover.index : -1;
  const hoverCss = usePaintColor(view, faceHover >= 0 && paint ? mesh : undefined, faceHover) ?? baseCss;
  const edgeSel = selection.filter((s) => s.kind === "edge" && s.body === view.name).map((s) => (s as { index: number }).index);
  const edgeHover = hover?.kind === "edge" && hover.body === view.name ? hover.index : -1;
  return (
    <group userData={{ body: view.name, placement: view.placement ?? 0, geometry }}>
      {(draws.faces || bodySelected || bodyHover) && !looked && !paint && <mesh geometry={geometry} material={material} />}
      {(draws.faces || bodySelected || bodyHover) && paint && <PaintMeshes mesh={mesh} paint={paint} lit={bodySelected ? "selected" : bodyHover ? "hover" : null} />}
      {draws.faces && looked && <LookMeshes mesh={mesh} groups={groups!} />}
      {/* With hidden edges: after every body's faces (opaque objects draw in render order), whose depth the hidden pass
          tests against, and the visible edges after it, covering what roundoff lets through at their joints. */}
      {edges && <primitive object={edges} renderOrder={hiddenEdges ? 2 : 0} />}
      {/* After the face highlights (renderOrder 1), which hide nothing behind them from it either. */}
      {hiddenEdges && <primitive object={hiddenEdges} renderOrder={1.5} />}
      {!draws.faces && <Silhouettes mesh={mesh} color={ink} />}
      {/* The faces a previewed feature adds to the body it changes, shaded in the added colour (preview.rs tint_new). */}
      {draws.faces && added && added.length > 0 && <FacesTint mesh={mesh} faces={added} color={t.preview_add} />}
      {faceSel.map((k) => (
        <FaceHighlight key={`fs${k}`} mesh={mesh} index={k} color={srgb(FIXED.sel_face)} lit={false} />
      ))}
      {faceHover >= 0 && !faceSel.includes(faceHover) && <FaceHighlight mesh={mesh} index={faceHover} color={lifted(hoverCss, FIXED.hover_face_lift)} lit />}
      {edgeSel.map((k) => (
        <EdgeHighlight key={`es${k}`} mesh={mesh} index={k} kind="selected" />
      ))}
      {edgeHover >= 0 && !edgeSel.includes(edgeHover) && <EdgeHighlight mesh={mesh} index={edgeHover} kind="hover" />}
    </group>
  );
});

/** A committed body's face hovered while a preview stands in for that body (hover.ts): lit as Body lights a hovered face,
 *  in the colour of the body drawn there, over the preview. */
export function FaceHover({ mesh, index, tint }: { mesh: DisplayTessellation; index: number; tint: BodyTint }) {
  const t = useTokens();
  const baseCss = tint === "preview_new" ? t.preview_new : tint === "preview_add" ? t.preview_add : t.body;
  const color = useMemo(() => lifted(baseCss, FIXED.hover_face_lift), [baseCss]);
  return <FaceHighlight mesh={mesh} index={index} color={color} lit />;
}

/** The Wireframe outlines of a body's curved faces from where the camera is (viewport.rs refresh_wireframe): worked out
 *  at most once a drawn frame, and only when the view they depend on moved (an orthographic pan or zoom keeps them), into
 *  one line object whose geometry is swapped and whose material is kept. */
function Silhouettes({ mesh, color }: { mesh: DisplayTessellation; color: string }) {
  const group = useRef<THREE.Group>(null);
  const invalidate = useThree((s) => s.invalidate);
  const material = useMemo(() => lineMaterial({ color, width: 1.3 }), [color]);
  const drawn = useRef<{ key: string; line: LineSegments2 | null }>({ key: "", line: null });
  const dirty = useRef(true);
  const markDirty = useCallback(() => void (dirty.current = true), []);
  const drop = useCallback(() => {
    const d = drawn.current;
    if (d.line) {
      d.line.removeFromParent();
      d.line.geometry.dispose();
    }
    drawn.current = { key: "", line: null };
  }, []);
  useEffect(() => {
    dirty.current = true;
    invalidate();
    return drop;
  }, [mesh, material, invalidate, drop]);
  useEffect(() => () => disposeMaterial(material), [material]);
  useCameraTick(markDirty);
  useFrame(() => {
    const g = group.current;
    if (!dirty.current || !g) return;
    dirty.current = false;
    const c = camera.get();
    const v = c.perspective ? { eye: eye(c) } : { towardEye: back(c) };
    const key = "eye" in v ? `e${v.eye.join(",")}` : `d${v.towardEye.join(",")}`;
    if (key === drawn.current.key) return;
    drop();
    drawn.current.key = key;
    const segs = silhouetteSegments(candidatesOf(mesh), v);
    if (!segs.length) return;
    const l = segmentsWith(segs, material);
    l.frustumCulled = false;
    g.add(l);
    drawn.current.line = l;
  });
  return <group ref={group} />;
}

/** A body's faces in their looks (looks.ts): an opaque group as the body's faces are drawn; a see-through one after every
 *  opaque face, its far side first, then its near side, neither writing depth (upstream's Glass class, sorted, without
 *  order-independent transparency). */
function LookMeshes({ mesh, groups }: { mesh: DisplayTessellation; groups: readonly LookGroup[] }) {
  const parts = useMemo(() => lookParts(mesh, groups), [mesh, groups]);
  useEffect(() => () => freeParts(parts), [parts]);
  return (
    <>
      {parts.flatMap((p, i) => p.materials.map((m, j) => <mesh key={`${i}-${j}`} geometry={p.geo} material={m} renderOrder={lookOrder(p, j)} />))}
    </>
  );
}

/** How much of a painted body the highlight covers. */
const WASH = { selected: 0.55, hover: 0.16 } as const;

/** A body's faces in the materials its file gave them: see-through ones as LookMeshes draws a see-through look. */
function PaintMeshes({ mesh, paint, lit }: { mesh: DisplayTessellation; paint: TessellationPaint; lit: "selected" | "hover" | null }) {
  const there = usePaints(() => texturesThere(paint));
  const shapes = useMemo(() => paintShapes(mesh, paint), [mesh, paint]);
  // Made again as an image arrives, which `there` tells.
  const parts = useMemo(() => shapes.map((s) => ({ ...s, materials: paintMaterials(s, paint) })), [shapes, paint, there]);
  useEffect(() => () => shapes.forEach((s) => s.geo.dispose()), [shapes]);
  useEffect(() => () => parts.forEach((p) => p.materials.forEach(untrack)), [parts]);
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    const c = lit === "selected" ? srgb(FIXED.body_selected) : new THREE.Vector3(1, 1, 1);
    for (const p of parts) for (const m of p.materials) (m.uniforms["wash"]!.value as THREE.Vector4).set(c.x, c.y, c.z, lit ? WASH[lit] : 0);
    invalidate();
  }, [parts, lit, invalidate]);
  return (
    <>
      {parts.flatMap((p, i) => p.materials.map((m, j) => <mesh key={`${i}-${j}`} geometry={p.geo} material={m} renderOrder={lookOrder(p, j)} />))}
    </>
  );
}

/** The faces of one of a paint's materials. */
interface PaintShape extends Omit<PaintGroup, "indices"> {
  readonly geo: THREE.BufferGeometry;
}

function paintShapes(mesh: DisplayTessellation, paint: TessellationPaint, fade = 1): PaintShape[] {
  // One copy of each on the graphics card for all the materials' parts.
  const position = new THREE.BufferAttribute(mesh.positions, 3), normal = new THREE.BufferAttribute(mesh.normals, 3);
  const uvs = paint.uvs && new THREE.BufferAttribute(paint.uvs, 2), colors = paint.colors && new THREE.BufferAttribute(paint.colors, 3, true);
  return paintGroups(mesh, paint, fade).map(({ material, glass, indices }) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", position);
    geo.setAttribute("normal", normal);
    if (uvs) geo.setAttribute("paintUv", uvs);
    if (colors) geo.setAttribute("paintColor", colors);
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    return { material, glass, geo };
  });
}

function paintMaterials({ material, glass }: PaintShape, paint: TessellationPaint, fade = 1): THREE.ShaderMaterial[] {
  const has = { uvs: paint.uvs !== undefined, colors: paint.colors !== undefined };
  return (glass ? [THREE.BackSide, THREE.FrontSide] : [THREE.DoubleSide]).map((side) => {
    const m = trackShaded(paintMaterial(material, has, textureFor(paint), fade));
    m.side = side;
    return m;
  });
}

/** The faces of one look, drawn once per material. */
interface LookPart {
  readonly geo: THREE.BufferGeometry;
  readonly materials: readonly THREE.ShaderMaterial[];
  readonly glass: boolean;
}

function lookParts(mesh: DisplayTessellation, groups: readonly LookGroup[]): LookPart[] {
  return groups.map((g) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(mesh.normals, 3));
    geo.setIndex(new THREE.BufferAttribute(g.indices, 1));
    const sides = g.opacity < 1 ? [THREE.BackSide, THREE.FrontSide] : [THREE.DoubleSide];
    const materials = sides.map((side) => {
      const m = trackShaded(bodyMaterial({ base: srgb(g.color), opacity: g.opacity }));
      m.side = side;
      return m;
    });
    return { geo, materials, glass: g.opacity < 1 };
  });
}

const lookOrder = (p: LookPart, j: number) => (p.glass ? 3 + j * 0.1 : 0);

function freeParts(parts: readonly LookPart[]): void {
  for (const p of parts) {
    p.geo.dispose();
    p.materials.forEach(untrack);
  }
}

/** A body as one picture of the agent's shows it and the viewport does not (agentCanvas.ts): faded to `opacity` of its
 *  appearance's, its edges with it, or solid though the user hid it. In the user's visual style, without the selection,
 *  and in Wireframe without the outlines of curved faces, which are worked out for the user's camera. `free` it after
 *  the picture. */
export function bodyForPicture(view: BodyView, mesh: DisplayTessellation, opacity: number, style: VisualStyle): { readonly object: THREE.Object3D; readonly free: () => void } {
  const { theme, themeId } = useStore.getState();
  const t = activeCadTokens(theme, themeId), ink = THEMES[theme].text;
  const draws = styleDraws(style);
  const geometry = bodyGeometry(mesh);
  const object = new THREE.Group();
  object.userData = { body: view.name, placement: view.placement ?? 0, geometry };
  const whole: LookGroup[] = [{ color: t.body, opacity: 1, indices: mesh.indices }];
  const paint = shownPaint(mesh, view.looks);
  const parts = draws.faces && paint ? paintShapes(mesh, paint, opacity).map((s) => ({ ...s, materials: paintMaterials(s, paint, opacity) })) : draws.faces ? lookParts(mesh, (lookGroups(mesh, view.looks, t.body) ?? whole).map((g) => ({ ...g, opacity: g.opacity * opacity }))) : [];
  for (const p of parts)
    p.materials.forEach((m, j) => {
      const x = new THREE.Mesh(p.geo, m);
      x.renderOrder = lookOrder(p, j);
      object.add(x);
    });
  const lines: LineSegments2[] = [];
  if (draws.edges) {
    const pos = edgePositions(mesh);
    const edges = lineSegments(pos, { color: draws.faces ? t.body_edge : ink, width: 1.3, opacity });
    edges.renderOrder = draws.hiddenEdges ? 2 : 0;
    // Where two of a curve's short segments overlap, only the first shows: see-through, both would (hiddenEdgeLines).
    if (opacity < 1) edges.material.depthFunc = THREE.LessDepth;
    lines.push(edges);
    // A faded body's edges behind show through its faces as they are.
    if (draws.hiddenEdges && opacity === 1) {
      const behind = hiddenEdgeLines(pos, t.body, ink);
      behind.renderOrder = 1.5;
      lines.push(behind);
    }
    object.add(...lines);
  }
  return {
    object,
    free: () => {
      geometry.dispose();
      freeParts(parts);
      lines.forEach(disposeLine);
    },
  };
}

/** Faces of a body drawn over it in one colour, shaded (a preview's added material). */
export function FacesTint({ mesh, faces, color }: { mesh: DisplayTessellation; faces: readonly number[]; color: string }) {
  const geometry = useMemo(() => tintGeometry(mesh, faces), [mesh, faces]);
  const material = useMemo(() => tintMaterial(color), [color]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => untrack(material), [material]);
  return <mesh geometry={geometry} material={material} renderOrder={TINT_ORDER} />;
}
/** Under the highlights. */
const TINT_ORDER = 0.5;

function tintGeometry(mesh: DisplayTessellation, faces: readonly number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(mesh.normals, 3));
  const parts = faces.flatMap((k) => (mesh.faces[k] ? [mesh.indices.subarray(mesh.faces[k]!.start, mesh.faces[k]!.start + mesh.faces[k]!.count)] : []));
  const idx = new Uint32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) idx.set(p, at), (at += p.length);
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}
/** Pulled toward the eye as a face highlight is, so it wins over the body's own faces. */
const tintMaterial = (color: string) => trackShaded(bodyMaterial({ base: srgb(color), lit: true, offset: -1 }));

/** FacesTint for one picture of the agent's (agentCanvas.ts), of the mesh that picture shows. */
export function tintForPicture(mesh: DisplayTessellation, faces: readonly number[], color: string): OwnObject {
  const geometry = tintGeometry(mesh, faces), material = tintMaterial(color), object = new THREE.Mesh(geometry, material);
  object.renderOrder = TINT_ORDER;
  return { object, free: () => (geometry.dispose(), untrack(material)) };
}

function FaceHighlight({ mesh, index, color, lit }: { mesh: DisplayTessellation; index: number; color: THREE.Vector3; lit: boolean }) {
  const geometry = useMemo(() => faceGeometry(mesh, index), [mesh, index]);
  // Pulled toward the eye so it wins over the body's own face (gpu/view.rs:1172-1184: bias -8, slope -1).
  const material = useMemo(() => trackShaded(bodyMaterial({ base: color, lit, offset: -1 })), [color, lit]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => untrack(material), [material]);
  return <mesh geometry={geometry} material={material} renderOrder={1} />;
}

const HOVER_PROFILE = "rgba(75,129,253,0.19)";
/** A see-through colour that hides nothing; `depthTest` false: seen through whatever is in front. */
function flatFill(css: string, depthTest = true): THREE.MeshBasicMaterial {
  const { color, alpha } = cssColor(css);
  return new THREE.MeshBasicMaterial({ color, transparent: true, opacity: alpha, side: THREE.DoubleSide, forceSinglePass: true, depthWrite: false, depthTest });
}

/** What a row of Select Other's list names, lit through what covers it (viewport.rs, select_other.rs hovered_face): a face,
 *  or of a hidden body, which is not drawn, all of it. An edge shows through as it is (EdgeHighlight). */
export function ThroughFaces({ mesh, index }: { mesh: DisplayTessellation; index: number | null }) {
  const geometry = useMemo(() => {
    if (index !== null) return faceGeometry(mesh, index);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
    g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
    return g;
  }, [mesh, index]);
  const material = useMemo(() => flatFill(HOVER_PROFILE, false), []);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => material.dispose(), [material]);
  return <mesh geometry={geometry} material={material} renderOrder={2} />;
}

/** Hover: black 2 px core in a light 5 px halo; selected: blue 3 px core in a 6 px rim (viewport.rs:2071-2077, 2201-2211). */
export function EdgeHighlight({ mesh, index, kind }: { mesh: DisplayTessellation; index: number; kind: "hover" | "selected" }) {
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

/** How a curve is lit: hovered 3 px (75,129,253), selected or picked 3.5 px (0,127,255) in a rim 3 px wider
 *  (viewport.rs:3312-3340, EdgeColours). */
export interface SketchLit {
  readonly hover: string | null;
  readonly selected: ReadonlySet<string>;
  /** Profiles (indices) under the pointer and picked: a dialog's, or selected. */
  readonly profileHover?: number | null;
  /** The hovered profile is lit through the bodies in front of it: its row in Select Other's list is under the pointer. */
  readonly through?: boolean;
  readonly profiles?: ReadonlySet<number>;
}

/**
 * A sketch (viewport.rs:797-898, 3312-3340): curves 2 px, in `sketch` blue while edited and not determined, in
 * `sketch_fixed` when the constraints determine them or the sketch is not being edited; construction curves 1.2 px
 * dashed in `construction`; every curve through the bodies in front of it; while edited, what a conflicting constraint holds in `error` (sketch_conflict, #7244); the profile fill (with holes) lifted 0.01 along the normal. Points, glyphs and dimensions
 * are drawn over the canvas (SketchOverlay).
 */
export const Sketch = memo(function Sketch({ sketch, active, lit }: { sketch: SketchView; active: boolean; lit?: SketchLit }) {
  const t = useTokens();
  const hiddenProjected = useStore((s) => s.hiddenProjected.has(sketch.stepId));
  // What the sketch alone decides: each curve's segments in space, and the look it has while nothing lights it.
  const curves = useMemo(() => {
    const determined = new Set(sketch.determined?.curves ?? []);
    const out: SketchCurveLines[] = [];
    // While the constraints conflict, what a failing constraint holds is drawn in the conflict colour (#7244).
    const conflict = active ? conflictHeld(sketch).curves : new Set<string>();
    for (const c of sketch.curves) {
      if (hiddenProjected && c.link !== undefined) continue;
      const failing = conflict.has(c.id) ? (c.construction ? "conflictConstruction" : "conflict") : null;
      // Linked reference geometry in sketch_projected (view.rs), dashed when it is construction.
      const projected = c.link !== undefined ? (c.construction ? "projected_construction" : "projected") : null;
      const look = failing ?? projected ?? (c.construction ? "construction" : !active || determined.has(c.id) || sketch.report.dof === 0 ? "fixed" : "free");
      out.push({ id: c.id, look, segments: segmentPairs(curvePolyline(sketch, c).map((p) => toWorld(sketch.frame, p).toArray())) });
    }
    // 3D curves (wires.ts): world points already, drawn as the sketch's own lines (view.rs sketch_lines at b01cd951),
    // in `sketch` while it is edited and `sketch_fixed` once finished; a 3D point has no line.
    for (const w of sketch.wires ?? []) out.push({ id: w.id, look: active ? "free" : "fixed", segments: segmentPairs(w.pts) });
    return out;
  }, [sketch, active, hiddenProjected]);
  const materials = useMemo(() => sketchMaterials(t), [t]);
  useEffect(() => () => materials.made.forEach(disposeMaterial), [materials]);
  const lines = useMemo(() => sketchLines(curves, materials, active, lit), [curves, materials, active, lit?.hover, lit?.selected]);
  useEffect(() => () => lines.forEach((l) => l.geometry.dispose()), [lines]);
  // Profile fill, lifted 0.01 along the normal (viewport.rs:797-807); hovered and picked profiles lit.
  const profiles = useMemo(() => {
    const lift = new THREE.Vector3(...sketch.frame.normal).multiplyScalar(0.01);
    return sketch.profiles.map((pr) => {
      const outer = pr.outer.map((p) => new THREE.Vector2(p[0], p[1]));
      const holes = pr.holes.map((h) => h.map((p) => new THREE.Vector2(p[0], p[1])));
      const all = [...outer, ...holes.flat()];
      const tris = THREE.ShapeUtils.triangulateShape(outer, holes);
      const verts: number[] = [];
      for (const tri of tris) for (const i of tri) {
        const w = toWorld(sketch.frame, [all[i]!.x, all[i]!.y]).add(lift);
        verts.push(w.x, w.y, w.z);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
      return geo;
    });
  }, [sketch]);
  useEffect(() => () => profiles.forEach((g) => g.dispose()), [profiles]);
  // Flat, so one pass draws them whole: three.js would draw a see-through two-sided material twice, its back sides first,
  // and look its shader up again for each.
  const fills = useMemo(() => {
    return { plain: flatFill(t.profile_fill), hovered: flatFill(HOVER_PROFILE), through: flatFill(HOVER_PROFILE, false), picked: flatFill("rgba(26,84,167,0.55)") };
  }, [t]);
  useEffect(() => () => Object.values(fills).forEach((m) => m.dispose()), [fills]);
  return (
    <group>
      {lines.map((l) => (
        <primitive key={l.uuid} object={l} />
      ))}
      {profiles.map((g, k) => (
        <mesh key={g.uuid} geometry={g} material={lit?.profileHover === k && lit.through ? fills.through : lit?.profiles?.has(k) ? fills.picked : lit?.profileHover === k ? fills.hovered : fills.plain} />
      ))}
    </group>
  );
});

/** How a sketch's curve is drawn: by what holds it, or lit; `rim` is what a selected one stands out by. */
type SketchLook = "free" | "fixed" | "construction" | "projected" | "projected_construction" | "conflict" | "conflictConstruction" | "hover" | "selected" | "rim";

/** A curve's segments in space, and the look it has while nothing lights it. */
export interface SketchCurveLines {
  readonly id: string;
  readonly look: SketchLook;
  readonly segments: readonly number[];
}

/** One material per look, kept while the curves in it change: a new one costs three.js a search for its shader. None is
 *  depth-tested: a shown sketch's curves are drawn through the bodies, the open one's and a finished one's alike
 *  (viewport.rs build_sketch_scene, upstream #34800). Its profile fill stays behind them. */
export function sketchMaterials(t: Tokens): { readonly made: ReadonlyMap<SketchLook, LineMaterial>; of(look: SketchLook): LineMaterial } {
  const styles: Record<SketchLook, LineStyle> = {
    free: { color: t.sketch, width: 2 },
    fixed: { color: t.sketch_fixed, width: 2 },
    construction: { color: t.sketch_construction, width: 1.2, dashed: { dash: 1, gap: 1 } },
    projected: { color: t.sketch_projected, width: 2 },
    projected_construction: { color: t.sketch_projected, width: 1.2, dashed: { dash: 1, gap: 1 } },
    conflict: { color: t.error, width: 2 },
    conflictConstruction: { color: t.error, width: 1.2, dashed: { dash: 1, gap: 1 } },
    hover: { color: FIXED.hover_profile_edge, width: 3 },
    selected: { color: FIXED.sel_edge, width: 3.5 },
    rim: { color: FIXED.sel_edge_rim, width: 6.5 },
  };
  const made = new Map<SketchLook, LineMaterial>();
  return {
    made,
    of(look) {
      let m = made.get(look);
      if (!m) made.set(look, (m = lineMaterial({ ...styles[look], depthTest: false })));
      return m;
    },
  };
}

/** The sketch's curves as line objects, one per look. A selected curve has a rim 3 px wider than itself, and every rim
 *  is drawn before any selected core, so that selected curves meet without a gap (viewport.rs EdgeColours::strokes,
 *  upstream #32067). A finished sketch is drawn after the bodies and under a lit edge (EdgeHighlight), which may lie on
 *  one of its curves; the open one is drawn over both. */
export function sketchLines(curves: readonly SketchCurveLines[], materials: Pick<ReturnType<typeof sketchMaterials>, "of">, active: boolean, lit?: SketchLit): LineSegments2[] {
  const looks = new Map<SketchLook, number[][]>();
  const add = (look: SketchLook, segments: readonly number[]) => {
    const of = looks.get(look);
    if (of) of.push(segments as number[]);
    else looks.set(look, [segments as number[]]);
  };
  for (const c of curves) {
    const look = lit?.hover === c.id ? "hover" : lit?.selected.has(c.id) ? "selected" : c.look;
    if (look === "selected") add("rim", c.segments);
    add(look, c.segments);
  }
  const minor = gridStep(halfHeight(camera.get())).minor;
  return [...looks].map(([look, segments]) => {
    const m = materials.of(look);
    if (m.dashed) (m.dashSize = 0.3 * minor), (m.gapSize = 0.2 * minor);
    const l = segmentsWith(segments.flat(), m);
    l.renderOrder = (active ? 8 : 1.8) + (look === "rim" ? 0.05 : look === "selected" ? 0.1 : 0);
    return l;
  });
}

/** A polyline's points as the segment pairs a line object draws. */
function segmentPairs(pts: readonly (readonly [number, number, number])[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < pts.length; i++) out.push(...pts[i - 1]!, ...pts[i]!);
  return out;
}

/** Keeps the frameloop running while the camera animates (frameloop "demand" otherwise). */
export function CameraAnimator() {
  useFrame(({ invalidate }) => {
    if (camera.tick()) invalidate();
  });
  return null;
}
