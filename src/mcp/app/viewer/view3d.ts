// The live 3D view's scene (docs/plans/2026-12-18-agent-views.md, step V11): the design design_scene sends, drawn with
// three.js as the app's viewport draws it (bodies in their looks with dark edges, the sketches the viewport shows,
// construction planes), Z up; the agent's marks as AgentMarks.tsx draws them (faces tinted in the agent colour, edges a
// rimmed line, corners dots, sketch curves, plane outlines, the note beside them); and what the user clicks, picked as
// the viewport picks (a corner over an edge over a face, within a few pixels) and lit in the selection colour.

import {
  AmbientLight,
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  Float32BufferAttribute,
  GridHelper,
  Group,
  LineBasicMaterial,
  LineDashedMaterial,
  LineSegments,
  Material,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  OrthographicCamera,
  Points,
  PointsMaterial,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { bodyIn, float32Of, pickBody, pickCurve, pickedKey, pickedOn, pickPart, uint32Of, type SceneBody, type SceneFound, type Picked, type SceneMarks, type ScenePayload, type SceneSketch } from "../scene.js";
import { axisDashes, pointStar, type Segment } from "../../../view/datums.js";
import { PALETTE, PALETTE_LIGHT } from "../../../view/palette.js";
import { capMesh } from "../../../ui/viewport/sectionCap.js";

type V3 = readonly [number, number, number];

/** Where the shown construction axes and points are. */
const datumPoints = (data: ScenePayload | null): V3[] => [...(data?.axes ?? []).flatMap((a) => (a.hidden ? [] : [...a.ends])), ...(data?.points ?? []).flatMap((p) => (p.hidden ? [] : [p.at]))];
/** What sizes an axis's dashes and a point's star here, where the zoom does not: a fraction of what is drawn, about as the
 *  Home view has it. */
function datumSize(data: ScenePayload): number {
  const box = new Box3();
  if (data.bounds) box.set(new Vector3(...data.bounds.min), new Vector3(...data.bounds.max));
  else for (const p of datumPoints(data)) box.expandByPoint(new Vector3(...p));
  return Math.max(box.isEmpty() ? 0 : box.getSize(new Vector3()).length() / 4, 1);
}

/** The app's colours by its client's theme. */
const THEME = { dark: PALETTE, light: { ...PALETTE, ...PALETTE_LIGHT } } as const;
/** Those of the planes (PALETTE.construction_plane, origin_plane_edge) without their opacity, which three.js takes apart. */
const PLANE = "#f9b886";
const PLANE_EDGE = "#d68c54";
export const SELECTED = "#3d8bff";

interface DrawnBody {
  readonly body: SceneBody;
  readonly mesh: Mesh;
  readonly edges: LineSegments;
  /** The faces that close a section's cuts, and with them their outlines (`cut`). */
  readonly caps: readonly Mesh[];
  readonly cut: Group;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  readonly lines: Float32Array;
  readonly faceRanges: readonly (readonly [number, number])[];
  readonly edgeRanges: readonly (readonly [number, number])[];
}

const STANDARD: Record<string, V3> = {
  iso: [1, -1, 1],
  front: [0, -1, 0],
  back: [0, 1, 0],
  left: [-1, 0, 0],
  right: [1, 0, 0],
  top: [0, -1e-4, 1],
  bottom: [0, -1e-4, -1],
};
export const VIEWS = ["iso", "front", "back", "left", "right", "top", "bottom"] as const;

export class View3D {
  readonly renderer: WebGLRenderer;
  readonly camera: OrthographicCamera;
  readonly controls: OrbitControls;
  private readonly scene = new Scene();
  private readonly model = new Group();
  private readonly overlays = new Group();
  private readonly marksGroup = new Group();
  private readonly selectionGroup = new Group();
  private bodies: DrawnBody[] = [];
  private data: ScenePayload | null = null;
  private theme: "dark" | "light" = "dark";
  private readonly fatMaterials = new Set<LineMaterial>();
  /** What the user switched on and off, by the design (its steps' ids may be another's too): a replay may show another. */
  private readonly switched = new Map<string | undefined, Map<string, boolean>>();
  private noteAt: Vector3 | null = null;
  private width = 1;
  private height = 1;
  /** The marks and the picks drawn now, and their keys, to skip redrawing the same. */
  private marks: SceneMarks | null = null;
  private picks: readonly Picked[] = [];
  private marksKey = "";
  private selectionKey = "";
  /** Whether what is on the canvas is out of date (render). */
  private stale = true;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: false });
    this.renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio ?? 1, 2));
    this.camera = new OrthographicCamera(-1, 1, 1, -1, -1e6, 1e6);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(100, -100, 100);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.15;
    this.controls.screenSpacePanning = true;
    const redraw = () => (this.stale = true);
    this.controls.addEventListener("change", redraw);
    canvas.addEventListener("webglcontextrestored", redraw);
    this.scene.add(new AmbientLight(0xffffff, 1.1));
    // Lights fixed to the camera, their targets too (x right, y up, z toward the eye), as the app aims its lighting from
    // the view: a model far from the origin is lit as one on it.
    for (const [strength, x, y, z] of [[1.6, 0.35, 0.8, 1.2], [0.5, -1, -0.2, 0.6]] as const) {
      const light = new DirectionalLight(0xffffff, strength);
      light.position.set(x, y, z);
      this.camera.add(light, light.target);
    }
    this.scene.add(this.camera, this.model, this.overlays, this.marksGroup, this.selectionGroup);
  }

  setTheme(theme: "dark" | "light"): void {
    if (theme === this.theme) return;
    this.theme = theme;
    if (!this.data) return;
    this.load(this.data, false);
    this.setMarks(this.marks);
    this.setSelection(this.picks);
  }

  resize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.renderer.setSize(this.width, this.height, false);
    const aspect = this.width / this.height;
    const h = (this.camera.top - this.camera.bottom) / 2;
    this.camera.left = -h * aspect;
    this.camera.right = h * aspect;
    this.camera.updateProjectionMatrix();
    for (const m of this.fatMaterials) m.resolution.set(this.width, this.height);
    this.stale = true;
  }

  /** Draws `data` in place of what was drawn; `refit`: frames it (the first scene), else the camera stays. The marks and
   *  the picks name entities by index: the caller sets them again for the new meshes. */
  load(data: ScenePayload, refit: boolean): void {
    const before = this.data;
    this.data = data;
    const switched = this.shown();
    // It goes along with a body that another component takes in.
    for (const b of before && before.design === data.design ? before.bodies : []) {
      const shown = switched.get(placeKey(b)), now = shown !== undefined && bodyIn(b, before!, data);
      if (now) switched.set(placeKey(now), shown);
    }
    this.clear(this.model);
    this.clear(this.overlays);
    this.bodies = [];
    const t = THEME[this.theme];
    for (const b of data.bodies) {
      const m = data.meshes[b.meshId];
      if (!m) continue;
      const positions = float32Of(m.positions), normals = float32Of(m.normals), indices = uint32Of(m.indices), lines = float32Of(m.lines);
      const g = new BufferGeometry();
      g.setAttribute("position", new BufferAttribute(positions, 3));
      g.setAttribute("normal", new BufferAttribute(normals, 3));
      g.setIndex(new BufferAttribute(indices, 1));
      // One material per look: the body's, and each face's own (appearance.*), by groups over the faces' ranges.
      const materials: Material[] = [bodyMaterial(b.color, b.opacity)];
      const looks = new Map<number, number>();
      const made = new Map<string, number>();
      for (const [k, color, opacity] of b.faceLooks ?? []) {
        const key = `${color} ${opacity}`;
        if (!made.has(key)) made.set(key, materials.push(bodyMaterial(color, opacity)) - 1);
        looks.set(k, made.get(key)!);
      }
      // Faces side by side with one look are one group: each group is a draw of its own, on every frame.
      m.faces.forEach(([start, count], k) => {
        const look = looks.get(k) ?? 0, last = g.groups.at(-1);
        if (last && last.materialIndex === look && last.start + last.count === start) last.count += count;
        else g.addGroup(start, count, look);
      });
      const mesh = new Mesh(g, materials);
      const eg = new BufferGeometry();
      eg.setAttribute("position", new BufferAttribute(lines, 3));
      const edges = new LineSegments(eg, new LineBasicMaterial({ color: t.body_edge }));
      const visible = switched.get(placeKey(b)) ?? !b.hidden;
      const caps = capsOf(b, b.color, b.section?.hatch ?? null), cut = new Group();
      if (b.section) {
        const cg = new BufferGeometry();
        cg.setAttribute("position", new BufferAttribute(float32Of(b.section.lines), 3));
        cut.add(...caps, new LineSegments(cg, new LineBasicMaterial({ color: t.body_edge })));
      }
      mesh.visible = edges.visible = cut.visible = visible;
      this.model.add(mesh, edges, cut);
      this.bodies.push({ body: b, mesh, edges, caps, cut, positions, normals, indices, lines, faceRanges: m.faces, edgeRanges: m.edges });
    }
    for (const k of data.sketches) {
      for (const c of k.curves) {
        const pos = segmentsOf(c.points);
        if (!pos.length) continue;
        const g = new BufferGeometry();
        g.setAttribute("position", new Float32BufferAttribute(pos, 3));
        // The open sketch is drawn over the model, a finished one behind what covers it (scene.tsx Sketch).
        const look = { color: k.open ? t.sketch : t.sketch_fixed, depthTest: !k.open, transparent: k.open };
        const line = new LineSegments(g, c.construction ? new LineDashedMaterial({ ...look, dashSize: 2, gapSize: 1.5 }) : new LineBasicMaterial(look));
        if (c.construction) line.computeLineDistances();
        line.renderOrder = k.open ? 7 : 2;
        this.overlays.add(line);
      }
    }
    for (const p of data.planes) {
      if (p.hidden) continue;
      const [a, b, c, d] = p.quad;
      const g = new BufferGeometry();
      g.setAttribute("position", new Float32BufferAttribute([...a, ...b, ...c, ...a, ...c, ...d], 3));
      g.computeVertexNormals();
      const fill = new Mesh(g, new MeshStandardMaterial({ color: PLANE, transparent: true, opacity: 0.28, side: DoubleSide, depthWrite: false }));
      const og = new BufferGeometry();
      og.setAttribute("position", new Float32BufferAttribute(segmentsOf([a, b, c, d, a]), 3));
      this.overlays.add(fill, new LineSegments(og, new LineBasicMaterial({ color: PLANE_EDGE })));
    }
    const size = datumSize(data);
    for (const a of data.axes ?? []) if (!a.hidden) this.overlays.add(this.dashed(axisDashes(a.ends, size), t.construction_geom, true));
    for (const p of data.points ?? []) if (!p.hidden) this.overlays.add(this.dashed(pointStar(p.at, size), t.construction_geom, false));
    this.overlays.add(this.grid(data), this.axes(data));
    this.clear(this.marksGroup);
    this.clear(this.selectionGroup);
    this.marksKey = this.selectionKey = "";
    if (refit) this.standard("iso");
    else this.standBack();
    this.stale = true;
  }

  /** Construction geometry's lines: an axis behind what covers it, a point's star over the model. */
  private dashed(segments: readonly Segment[], color: string, depthTest: boolean): LineSegments {
    const g = new BufferGeometry();
    g.setAttribute("position", new Float32BufferAttribute(segments.flat(2), 3));
    const line = new LineSegments(g, new LineBasicMaterial({ color, depthTest, transparent: !depthTest }));
    if (!depthTest) line.renderOrder = 7;
    return line;
  }

  /** What the user switched on and off in the design drawn. */
  private shown(): Map<string, boolean> {
    let of = this.switched.get(this.data?.design);
    if (!of) this.switched.set(this.data?.design, (of = new Map()));
    return of;
  }

  /** The bodies, for the list, with whether each is shown. */
  bodyList(): { name: string; color: string; shown: boolean; hiddenInApp: boolean }[] {
    return this.bodies.map((d) => ({ name: pickBody(d.body).label, color: d.body.color, shown: d.mesh.visible, hiddenInApp: d.body.hidden }));
  }

  setShown(index: number, shown: boolean): void {
    const d = this.bodies[index];
    if (!d) return;
    this.shown().set(placeKey(d.body), shown);
    d.mesh.visible = d.edges.visible = d.cut.visible = shown;
    this.stale = true;
    // Neither a mark nor a pick on a hidden body is drawn: a click there meets what lies behind it.
    this.marksKey = this.selectionKey = "";
    this.setMarks(this.marks);
    this.setSelection(this.picks);
  }

  /** The box of what is shown, the drawn sketches too, or of the points given. Construction planes, which reach far past a
   *  model, count only where there is nothing else. */
  private box(points?: readonly V3[]): Box3 | null {
    const box = new Box3();
    if (points) for (const p of points) box.expandByPoint(new Vector3(...p));
    else {
      for (const d of this.bodies) if (d.mesh.visible) box.expandByObject(d.mesh);
      for (const k of this.data?.sketches ?? []) for (const c of k.curves) for (const p of c.points) box.expandByPoint(new Vector3(...p));
      if (box.isEmpty() && this.data?.bounds) box.set(new Vector3(...this.data.bounds.min), new Vector3(...this.data.bounds.max));
      if (box.isEmpty()) for (const p of this.data?.planes ?? []) if (!p.hidden) for (const q of p.quad) box.expandByPoint(new Vector3(...q));
      if (box.isEmpty()) for (const p of datumPoints(this.data)) box.expandByPoint(new Vector3(...p));
    }
    return box.isEmpty() ? null : box;
  }

  /** Turns to a standard view, fitted to what is shown. */
  standard(name: string): void {
    const dir = STANDARD[name] ?? STANDARD["iso"]!;
    this.fit(null, new Vector3(...dir).normalize());
  }

  /** The standard view the camera looks from, null once the user turned away from it. */
  facing(): (typeof VIEWS)[number] | null {
    const d = this.camera.position.clone().sub(this.controls.target).normalize();
    return VIEWS.find((v) => new Vector3(...STANDARD[v]!).normalize().dot(d) > 1 - 1e-6) ?? null;
  }

  /** Frames `points` (default: what is shown), from the camera's direction or `dir`. */
  fit(points: readonly V3[] | null, dir?: Vector3): void {
    const box = this.box(points ?? undefined) ?? new Box3(new Vector3(-50, -50, -50), new Vector3(50, 50, 50));
    const centre = box.getCenter(new Vector3());
    const radius = Math.max(box.getSize(new Vector3()).length() / 2, 1);
    // What is left of a drag's momentum ends here, so it does not turn the camera away from the view asked for.
    const damping = this.controls.enableDamping;
    this.controls.enableDamping = false;
    this.controls.update();
    this.controls.enableDamping = damping;
    const d = dir ?? this.camera.position.clone().sub(this.controls.target).normalize();
    this.controls.target.copy(centre);
    this.camera.position.copy(centre).add(d);
    const aspect = this.width / this.height;
    const h = radius * 1.15 * Math.max(1, 1 / aspect);
    this.camera.top = h;
    this.camera.bottom = -h;
    this.camera.left = -h * aspect;
    this.camera.right = h * aspect;
    this.camera.zoom = 1;
    this.standBack();
    this.controls.update();
    this.stale = true;
  }

  /** Puts the camera outside the whole model, along the direction it looks from. The picture of an orthographic camera
   *  does not depend on its distance, but a pick's ray starts at the camera: framed on one small edge, a camera close to
   *  it would stand inside the model and pick what lies behind the face the user sees. */
  private standBack(): void {
    const target = this.controls.target;
    const all = new Box3();
    if (this.data?.bounds) all.set(new Vector3(...this.data.bounds.min), new Vector3(...this.data.bounds.max));
    for (const b of this.bodies) all.expandByObject(b.mesh);
    for (const p of this.data?.planes ?? []) if (!p.hidden) for (const q of p.quad) all.expandByPoint(new Vector3(...q));
    for (const p of datumPoints(this.data)) all.expandByPoint(new Vector3(...p));
    const reach = all.isEmpty() ? 100 : all.getSize(new Vector3()).length() + all.distanceToPoint(target) + 10;
    const d = this.camera.position.clone().sub(target).normalize();
    this.camera.position.copy(target).addScaledVector(d, reach * 2);
    // The grid reaches past the model.
    this.camera.near = -reach * 4;
    this.camera.far = reach * 8;
    this.camera.updateProjectionMatrix();
  }

  /** The body `name` where a mark names it: in the first place its component stands, of those the user did not hide. */
  private firstPlace(name: string): DrawnBody | undefined {
    const places = this.bodies.filter((x) => x.body.name === name).sort((a, b) => (a.body.placement ?? 0) - (b.body.placement ?? 0));
    return places.find((x) => x.mesh.visible) ?? places[0];
  }

  /** Where `f` is drawn lit: a mark of the agent's (`mark`) in one place, as the app draws it, a pick in the place it was
   *  made at; nowhere on a body that is hidden. */
  private litOn(f: { readonly body: string; readonly path?: readonly string[] }, mark: boolean): DrawnBody[] {
    const first = mark ? this.firstPlace(f.body) : undefined;
    return (mark ? (first ? [first] : []) : this.bodies.filter((x) => pickedOn(f, x.body))).filter((x) => x.mesh.visible);
  }

  /** The curves a mark or a pick names, of a sketch a feature used up too: the agent lights those as well, as in the app. */
  private curvesOf(f: Extract<SceneFound | Picked, { readonly kind: "sketch" | "sketch_curve" }>): SceneSketch["curves"] {
    const step = f.kind === "sketch" ? f.step : f.sketch, is = (k: SceneSketch) => k.step === step;
    const k = this.data?.sketches.find(is) ?? this.data?.usedSketches.find(is);
    return (k?.curves ?? []).filter((c) => f.kind === "sketch" || c.id === f.id);
  }

  /** The points of what a mark or a pick names, in the world (refs.ts pointsOf); of a body's part, in the place `at`. */
  pointsOf(f: SceneFound | Picked, at?: DrawnBody): V3[] {
    if (f.kind === "sketch" || f.kind === "sketch_curve") return this.curvesOf(f).flatMap((c) => c.points);
    if (f.kind === "cplane") return [...(this.data?.planes.find((p) => p.id === f.step)?.quad ?? [])];
    if (f.kind === "caxis") return [...(this.data?.axes?.find((a) => a.id === f.step)?.ends ?? [])];
    if (f.kind === "cpoint") return (this.data?.points ?? []).filter((p) => p.id === f.step).map((p) => p.at);
    const d = at ?? this.firstPlace(f.body);
    if (!d) return [];
    const xyz = (a: Float32Array, i: number): V3 => [a[3 * i]!, a[3 * i + 1]!, a[3 * i + 2]!];
    if (f.kind === "body") {
      const b = new Box3().setFromBufferAttribute(d.mesh.geometry.getAttribute("position") as BufferAttribute);
      return [b.min.toArray() as unknown as V3, b.max.toArray() as unknown as V3];
    }
    if (f.kind === "vertex") {
      const v = d.body.vertices[f.index];
      return v && !v.cut ? [v.point] : [];
    }
    if (f.kind === "face") {
      const r = d.faceRanges[f.index];
      return r ? Array.from(d.indices.subarray(r[0], r[0] + r[1]), (i) => xyz(d.positions, i)) : [];
    }
    const r = d.edgeRanges[f.index];
    if (!r) return [];
    const out: V3[] = [];
    for (let i = r[0]; i < r[0] + r[1]; i++) out.push(xyz(d.lines, i));
    return out;
  }

  /** Draws the agent's marks (null: none), as AgentMarks.tsx draws them. */
  setMarks(marks: SceneMarks | null): void {
    this.marks = marks;
    const key = JSON.stringify(marks);
    if (key === this.marksKey) return;
    this.marksKey = key;
    this.stale = true;
    this.clear(this.marksGroup);
    this.noteAt = null;
    if (!marks?.found.length) return;
    this.drawLit(marks.found, true);
    const first = marks.found.find((f) => !("body" in f) || this.litOn(f, true).length), pts = first ? this.pointsOf(first) : [];
    if (marks.note && pts.length) this.noteAt = new Vector3(...[0, 1, 2].map((i) => pts.reduce((n, p) => n + p[i]!, 0) / pts.length) as [number, number, number]);
  }

  /** Draws the user's picks in the selection colour. */
  setSelection(picks: readonly Picked[]): void {
    this.picks = picks;
    const key = picks.map(pickedKey).join("|");
    if (key === this.selectionKey) return;
    this.selectionKey = key;
    this.stale = true;
    this.clear(this.selectionGroup);
    this.drawLit(picks, false);
  }

  /** Where the note goes on the canvas (CSS pixels), or null when there is none or it is behind the camera. */
  notePixel(): { x: number; y: number } | null {
    if (!this.noteAt) return null;
    const p = this.noteAt.clone().project(this.camera);
    if (p.z < -1 || p.z > 1) return null;
    return this.toPixel(p);
  }

  /** Where on the canvas (CSS pixels) the point `p` is, projected by the camera. */
  private toPixel(p: Vector3): { x: number; y: number } {
    return { x: ((p.x + 1) / 2) * this.width, y: ((1 - p.y) / 2) * this.height };
  }

  /** Draws `lit`: the agent's marks (`mark`) or the picks. The faces of one body are one mesh, as each has the vertices of
   *  the whole body, and a pick on a face that slots cut apart is some hundred pieces. */
  private drawLit(lit: readonly (SceneFound | Picked)[], mark: boolean): void {
    const into = mark ? this.marksGroup : this.selectionGroup, color = mark ? PALETTE.agent : SELECTED;
    const faces = new Map<DrawnBody, Set<number>>(), closed = new Set<DrawnBody>();
    for (const f of lit) {
      if (f.kind !== "face" && f.kind !== "body") {
        this.drawEntity(into, f, color, mark);
        continue;
      }
      for (const d of this.litOn(f, mark)) {
        let of = faces.get(d);
        if (!of) faces.set(d, (of = new Set()));
        for (const k of f.kind === "face" ? [f.index] : d.faceRanges.keys()) of.add(k);
        if (f.kind === "body") closed.add(d);
      }
    }
    for (const [d, of] of faces) into.add(this.tint(d, [...of], color));
    // A body lit is lit where it is cut, too.
    for (const d of closed) for (const cap of capsOf(d.body, color, null)) into.add(pulled(cap));
  }

  private drawEntity(into: Group, f: Exclude<SceneFound | Picked, { readonly kind: "face" | "body" }>, color: string, rim: boolean): void {
    const line = (pos: number[]) => {
      if (rim) into.add(this.fatLine(pos, PALETTE.agent_rim, 6, 8));
      into.add(this.fatLine(pos, color, rim ? 3 : 4, 9));
    };
    if (f.kind === "sketch" || f.kind === "sketch_curve") {
      const pos = this.curvesOf(f).flatMap((c) => segmentsOf(c.points));
      if (pos.length) line(pos);
      return;
    }
    if (f.kind === "cplane") {
      const q = this.pointsOf(f);
      if (q.length) line(segmentsOf([...q, q[0]!]));
      return;
    }
    if (f.kind === "caxis") {
      const q = this.pointsOf(f);
      if (q.length) line(q.flat());
      return;
    }
    if (f.kind === "cpoint") return this.dots(into, this.pointsOf(f), color, rim);
    const places = this.litOn(f, rim);
    if (f.kind === "edge") {
      const pos = places.flatMap((d) => this.pointsOf(f, d)).flat();
      if (pos.length) line(pos);
      return;
    }
    this.dots(into, places.flatMap((d) => this.pointsOf(f, d)), color, rim);
  }

  private dots(into: Group, pts: readonly V3[], color: string, rim: boolean): void {
    if (!pts.length) return;
    const g = new BufferGeometry();
    g.setAttribute("position", new Float32BufferAttribute(pts.flat(), 3));
    if (rim) {
      const halo = new Points(g, new PointsMaterial({ color: PALETTE.agent_rim, size: 15, sizeAttenuation: false, depthTest: false }));
      halo.renderOrder = 10;
      into.add(halo);
    }
    const dot = new Points(g, new PointsMaterial({ color, size: 11, sizeAttenuation: false, depthTest: false }));
    dot.renderOrder = 11;
    into.add(dot);
  }

  /** The faces `faces` of a body in `color`. */
  private tint(d: DrawnBody, faces: readonly number[], color: string): Mesh {
    const parts = faces.flatMap((k) => (d.faceRanges[k] ? [d.indices.subarray(d.faceRanges[k]![0], d.faceRanges[k]![0] + d.faceRanges[k]![1])] : []));
    const idx = new Uint32Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) idx.set(p, at), (at += p.length);
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(d.positions, 3));
    g.setAttribute("normal", new BufferAttribute(d.normals, 3));
    g.setIndex(new BufferAttribute(idx, 1));
    // Pulled toward the eye as the app's FacesTint is, so it wins over the body's own faces.
    const tint = new Mesh(g, new MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.05, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4, side: DoubleSide }));
    tint.renderOrder = 1;
    return tint;
  }

  private fatLine(pos: number[], color: string, width: number, order: number): LineSegments2 {
    const g = new LineSegmentsGeometry();
    g.setPositions(pos);
    const m = new LineMaterial({ color: new Color(color).getHex(), linewidth: width, depthTest: false, transparent: true });
    m.resolution.set(this.width, this.height);
    this.fatMaterials.add(m);
    const l = new LineSegments2(g, m);
    l.renderOrder = order;
    return l;
  }

  private grid(data: ScenePayload): Object3D {
    const b = data.bounds;
    const span = b ? Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], 10) : 100;
    const step = 10 ** Math.floor(Math.log10(span / 4));
    const size = Math.ceil((span * 2) / step) * step;
    const t = THEME[this.theme];
    const grid = new GridHelper(size, Math.round(size / step), new Color(t.grid_major), new Color(t.grid));
    grid.rotation.x = Math.PI / 2;
    if (b) grid.position.set(Math.round((b.min[0] + b.max[0]) / 2 / step) * step, Math.round((b.min[1] + b.max[1]) / 2 / step) * step, Math.min(0, b.min[2]));
    (grid.material as Material).depthWrite = false;
    grid.renderOrder = -1;
    return grid;
  }

  private axes(data: ScenePayload): Object3D {
    const b = data.bounds;
    const l = b ? Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) * 0.15 : 15;
    const g = new Group();
    for (const [dir, color] of [[[l, 0, 0], PALETTE.axis_x], [[0, l, 0], PALETTE.axis_y], [[0, 0, l], PALETTE.axis_z]] as const) {
      const lg = new BufferGeometry();
      lg.setAttribute("position", new Float32BufferAttribute([0, 0, 0, ...dir], 3));
      g.add(new LineSegments(lg, new LineBasicMaterial({ color })));
    }
    return g;
  }

  /** What the user clicked at (CSS pixels on the canvas): a sketch curve, a corner, an edge, a face (in that order, within
   *  a few pixels, none that a body covers), or nothing. `wholeBody`: the body of what was hit. */
  pick(x: number, y: number, wholeBody: boolean): Picked | null {
    // Panned far and turned, the camera may stand in the model.
    this.standBack();
    this.camera.updateMatrixWorld();
    const ndc = new Vector2((x / this.width) * 2 - 1, -(y / this.height) * 2 + 1);
    const ray = new Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const visible = this.bodies.filter((d) => d.mesh.visible);
    // A cut face hides what is behind it as any face does.
    const meshes = visible.flatMap((d) => [d.mesh, ...d.caps]);
    const hit = ray.intersectObjects(meshes, false)[0];
    const screen = (p: V3): OnScreen => {
      return { ...this.toPixel(new Vector3(...p).project(this.camera)), depth: new Vector3(...p).sub(ray.ray.origin).dot(ray.ray.direction), at: p };
    };
    // What lies far behind the face at the click is left out at once: a little of the model's size is far, since the click
    // is a few pixels beside what it means, where a face that leans away may be nearer.
    const slack = this.data?.bounds ? Math.hypot(...[0, 1, 2].map((i) => this.data!.bounds!.max[i]! - this.data!.bounds!.min[i]!)) * 0.004 + 1e-3 : 0.5;
    const seen = (depth: number) => !hit || depth <= hit.distance + slack;
    /** Whether a body covers the point `f` itself, which a sheet a millimetre thick does too. A body's edge runs within
     *  0.01 mm of its mesh (kernel tessellate); a sketch's curve is hidden by the thinnest cover, as it is drawn. Far from
     *  the origin the mesh is as fine as its 32-bit numbers: 0.03 mm at a kilometre. */
    const covered = (f: Near): boolean => {
      const eps = (f.p.kind === "sketch_curve" ? 1e-3 : 0.02) + 2e-7 * Math.max(...f.at.map(Math.abs));
      const origin = new Vector3(...f.at).addScaledVector(ray.ray.direction, -f.depth);
      return new Raycaster(origin, ray.ray.direction, 0, Math.max(0, f.depth - eps)).intersectObjects(meshes, false).length > 0;
    };
    /** The pick of `found` nearest the click that no body covers. */
    const nearestSeen = (found: Near[]): Picked | null => {
      const left = new Set(found);
      // Each look goes over every triangle: a click on a lattice of hidden edges ends after some.
      for (let i = 0; left.size && i < 32; i++) {
        const f = nearest([...left]);
        if (f.over || !covered(f)) return f.p;
        left.delete(f);
      }
      return null;
    };
    if (!wholeBody) {
      // Sketch curves first, where no face hides them; the open sketch's are drawn over the model.
      const curves: Near[] = [];
      for (const k of this.data?.sketches ?? [])
        for (const c of k.curves)
          for (let i = 0; i + 1 < c.points.length; i++) {
            const n = nearestOn(screen(c.points[i]!), screen(c.points[i + 1]!), x, y);
            if (n.d < 6 && (k.open || seen(n.depth))) curves.push({ ...n, over: k.open, p: pickCurve(k, c.id) });
          }
      const curve = nearestSeen(curves);
      if (curve) return curve;
      // The nearest corner, then the nearest edge, of the shown bodies, where no face hides them.
      const corners: Near[] = [];
      for (const d of visible)
        for (const [index, v] of d.body.vertices.entries()) {
          if (v.cut) continue;
          const s = screen(v.point);
          const dist = Math.hypot(s.x - x, s.y - y);
          if (dist < 7 && seen(s.depth)) corners.push({ d: dist, depth: s.depth, at: s.at, p: pickPart(d.body, "vertex", index) });
        }
      const corner = nearestSeen(corners);
      if (corner) return corner;
      const edges: Near[] = [];
      for (const d of visible)
        d.edgeRanges.forEach(([start, count], index) => {
          for (let i = start; i + 1 < start + count; i += 2) {
            const a = screen([d.lines[3 * i]!, d.lines[3 * i + 1]!, d.lines[3 * i + 2]!]), b = screen([d.lines[3 * i + 3]!, d.lines[3 * i + 4]!, d.lines[3 * i + 5]!]);
            const n = nearestOn(a, b, x, y);
            if (n.d < 5 && seen(n.depth)) edges.push({ ...n, p: pickPart(d.body, "edge", index) });
          }
        });
      const edge = nearestSeen(edges);
      if (edge) return edge;
    }
    if (!hit) return null;
    const d = visible.find((v) => v.mesh === hit.object || v.caps.some((c) => c === hit.object));
    if (!d) return null;
    // A cut face is the body's, and no face of it that a command could take.
    if (hit.object !== d.mesh) return pickBody(d.body);
    if (wholeBody || d.body.mesh) return pickBody(d.body);
    const tri = (hit.faceIndex ?? 0) * 3;
    const index = d.faceRanges.findIndex(([start, count]) => tri >= start && tri < start + count);
    return index < 0 ? pickBody(d.body) : pickPart(d.body, "face", index);
  }

  /** Draws when something changed since it last drew, and says whether it did: an open chat may show its view for hours. */
  render(): boolean {
    this.controls.update(); // goes on with a drag's momentum, and tells of a camera it moved
    if (!this.stale) return false;
    this.stale = false;
    this.renderer.render(this.scene, this.camera);
    return true;
  }

  private clear(g: Group): void {
    for (const o of [...g.children]) {
      g.remove(o);
      o.traverse((c) => {
        const m = c as Partial<Mesh>;
        m.geometry?.dispose();
        for (const mat of Array.isArray(m.material) ? m.material : m.material ? [m.material] : []) {
          if (mat instanceof LineMaterial) this.fatMaterials.delete(mat);
          mat.dispose();
        }
      });
    }
  }
}

/** The segments of a polyline, as LineSegments takes them. */
const segmentsOf = (points: readonly V3[]): number[] => points.slice(1).flatMap((p, i) => [...points[i]!, ...p]);

/** A body in one place: the step that made it, which a rename leaves alone, and the path to where it stands. Not the
 *  number of the place, which another copy may take. */
const placeKey = (b: SceneBody): string => JSON.stringify([b.maker, b.path]);

function bodyMaterial(color: string, opacity: number): MeshStandardMaterial {
  const see = opacity < 1;
  return new MeshStandardMaterial({ color, roughness: 0.62, metalness: 0.06, transparent: see, opacity, depthWrite: !see, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
}

/** The faces that close the cuts of `b`, in `color`, hatched as part `hatch` or plain (null). */
function capsOf(b: SceneBody, color: string, hatch: number | null): Mesh[] {
  const of = Number.parseInt(color.slice(1), 16), base = [(of >> 16) / 255, ((of >> 8) & 255) / 255, (of & 255) / 255] as const;
  return (b.section?.caps ?? []).map((c) => capMesh({ plane: c.plane, normal: c.normal, positions: float32Of(c.positions), indices: uint32Of(c.indices) }, base, hatch).mesh);
}

/** `cap` drawn before the one it lights, as a tint is before its face. */
function pulled(cap: Mesh): Mesh {
  Object.assign(cap.material as Material, { polygonOffsetFactor: -1, polygonOffsetUnits: -4 });
  cap.renderOrder = 1;
  return cap;
}

/** A point on the canvas (CSS pixels), its depth along the sight line, and where it is in the world. */
interface OnScreen {
  readonly x: number;
  readonly y: number;
  readonly depth: number;
  readonly at: V3;
}

/** What lies within a click's reach: how far from it in pixels, its point nearest the click, and the pick it makes. `over`:
 *  it is drawn over the bodies. */
interface Near {
  readonly d: number;
  readonly depth: number;
  readonly at: V3;
  readonly over?: boolean;
  readonly p: Picked;
}

/** The one of `found` (not empty) nearest the click. Where several show at one place (within a pixel), as a plate's front
 *  and back edges do seen from the front, the one before the others: beside the outline no face hides the ones behind. */
function nearest(found: readonly Near[]): Near {
  const least = found.reduce((n, f) => Math.min(n, f.d), Infinity);
  const before = (a: Near, b: Near) => (a.over !== b.over ? a.over === true : Math.abs(a.depth - b.depth) > 1e-3 ? a.depth < b.depth : a.d < b.d);
  return found.filter((f) => f.d <= least + 1).reduce((a, b) => (before(b, a) ? b : a));
}

/** The point of the segment a–b nearest (x, y) on the canvas, and how far from it in pixels. */
function nearestOn(a: OnScreen, b: OnScreen, x: number, y: number): { d: number; depth: number; at: V3 } {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l = dx * dx + dy * dy;
  const t = l > 0 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l)) : 0;
  return { d: Math.hypot(a.x + t * dx - x, a.y + t * dy - y), depth: a.depth + t * (b.depth - a.depth), at: [0, 1, 2].map((i) => a.at[i]! + t * (b.at[i]! - a.at[i]!)) as unknown as V3 };
}
