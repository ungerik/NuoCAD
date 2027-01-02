// The live 3D view's scene (docs/plans/2026-12-18-agent-views.md, step V11): a ViewScene, as the tab's store and a
// headless runtime's snapshot both give it, turned into the plain JSON `design_scene` answers (src/mcp/app/scene.ts),
// and the agent's marks resolved as the app's AgentMarks.tsx resolves them. No DOM and no three.js, so the tab and a
// runtime with no tab answer with the same code.

import { arrayToBase64, placeLabel, type SceneAnswer, type SceneAxis, type SceneBody, type SceneCut, type SceneMarks, type SceneMesh, type SceneName, type ScenePayload, type ScenePlace, type ScenePlane, type ScenePoint, type SceneSketch } from "../mcp/app/scene.js";
import { toWorld } from "../geom/frame.js";
import { applyPoint } from "../geom/placement.js";
import type { DisplayTessellation, Vec3 } from "../kernel/types.js";
import { shownPaint } from "../mesh/paint.js";
import { drawnOpacity } from "../ops/appearance.js";
import type { PickRef, Snapshot } from "../runtime/protocol.js";
import { consumedSketches } from "../ops/views.js";
import { curvePolyline } from "../sketch/geom.js";
import { turned } from "./cameras.js";
import { digest, namesDigest, type Built, type BuiltBody } from "./names.js";
import { DEFAULT_CAMERA, originSize } from "./orbit.js";
import { axisSpan } from "./datums.js";
import { PALETTE } from "./palette.js";
import { plainPaint } from "./paintTextures.js";
import { meshBox, planeQuad, planesInScene } from "./planes.js";
import { litNow, type Marks } from "./refs.js";
import { sceneBounds, type ViewScene } from "./scene.js";
import { cutAway, sceneSection, sectionedScene, type CutBody } from "./section.js";

/** A key that changes whenever what the scene draws does: the revision, every mesh and look, the sketches and planes, what
 *  is hidden, the open sketch. A revision and mesh ids alone do not tell two designs apart (each runtime counts its own
 *  from 1, and a design of sketches has no mesh), so the key also takes where the design lives, the bodies' steps and
 *  measures and the sketches' planes, points and curves. */
export function sceneKey(s: ViewScene, where: SceneAnswer["where"]): string {
  const snap = s.snapshot;
  if (!snap) return `${where}-empty`;
  // As JSON, since a name may hold any character that would be put between two.
  const parts = JSON.stringify([
    where,
    snap.design,
    snap.state.revision,
    snap.state.rolledBack?.before.feature ?? null,
    snap.bodies.map((b) => [b.name, b.step, b.maker, b.meshId, b.looks]),
    snap.state.bodies.map((b) => b.measures),
    [...s.hiddenBodies].sort(),
    [...(s.hiddenPlanes ?? [])].sort(),
    snap.state.activeSketch,
    snap.state.activePath,
    snap.sketches.map((k) => [k.stepId, k.finished, k.frame, k.points.map((p) => [p.id, p.pos]), k.curves, k.wires]),
    snap.planes,
    snap.axes,
    snap.points,
    sceneSection(s),
  ]);
  // A short key, since the view sends it back on every poll.
  return `r${snap.state.revision}-${digest(parts)}`;
}

/** About how many characters the scene of one answer may take. Claude Code 2.1.354 gives a view no answer past
 *  10,485,760 characters, and the view would ask for the whole scene again and again, each time encoded on the main
 *  thread of the user's open app. The rest is left for the agent's marks. */
export const MAX_SCENE_CHARS = 9_000_000;

/** How many characters a mesh takes in the answer. */
function meshChars(m: DisplayTessellation): number {
  const range = (r: { readonly start: number; readonly count: number }) => `[${r.start},${r.count}],`.length;
  // Base64 takes four characters for three bytes.
  return ((m.positions.length + m.normals.length + m.indices.length + m.lines.length) * 16) / 3 + [...m.faces, ...m.edges].reduce((n, r) => n + range(r), 200);
}

/** `built` in about `max` characters. What takes the room is the names of the pieces that steps cut (BuiltBody.was): past
 *  `max` they go, the older steps' first, so a pick still follows the latest changes. */
function builtWithin(built: Built, max: number): Built {
  let room = max - JSON.stringify(built, (key, value: unknown) => (key === "was" ? undefined : value)).length;
  const out: Record<string, readonly BuiltBody[]> = { ...built };
  for (const step of Object.keys(built).reverse()) {
    out[step] = built[step]!.map((b) => {
      if (!b.was) return b;
      const chars = JSON.stringify(b.was).length;
      if (chars <= room) {
        room -= chars;
        return b;
      }
      const { was: _, ...rest } = b;
      return { ...rest, unsure: namesDigest(b.was) };
    });
  }
  return out;
}

/** The box of what the view draws: the shown bodies' meshes and every curve of `sketches`. Not sceneBounds, which takes a
 *  body where it was built, though its component stands elsewhere, and a sketch by its points alone: a circle by its
 *  centre, and an empty sketch by its origin. Null while nothing has a size, so the view does not frame a point and keep
 *  to it when the first curve comes. */
function drawnBounds(s: ViewScene, sketches: readonly SceneSketch[]): ScenePayload["bounds"] {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const add = (p: Vec3) => {
    for (let i = 0; i < 3; i++) (min[i] = Math.min(min[i]!, p[i]!)), (max[i] = Math.max(max[i]!, p[i]!));
  };
  for (const b of s.snapshot!.bodies) {
    const mesh = s.hiddenBodies.has(b.name) ? undefined : s.meshes.get(b.meshId), box = mesh && meshBox(mesh);
    if (box) add(box.min), add(box.max);
  }
  for (const k of sketches) for (const c of k.curves) for (const p of c.points) add(p);
  return max.some((x, i) => x > min[i]!) ? { min: min as unknown as Vec3, max: max as unknown as Vec3 } : null;
}

/** By a step and a kind, each role that the step gave to several, with the maker of the body a command takes it for: the
 *  first that has it (replay.ts partOf); null where that body has it twice, so nothing tells the two apart. */
export function rolesTaken(snap: Pick<Snapshot, "state">): (step: string, kind: "faces" | "edges" | "vertices") => ReadonlyMap<string, string | null> {
  const steps = new Map((snap.state.steps ?? []).map((x) => [x.stepId, x])), known = new Map<string, ReadonlyMap<string, string | null>>();
  return (step, kind) => {
    const key = `${kind} ${step}`, had = known.get(key);
    if (had) return had;
    const made = steps.get(step), makers = new Map<string, (string | null)[]>();
    for (const { maker, topology } of made?.bodies ?? (made?.topology ? [{ maker: null, topology: made.topology }] : [])) {
      for (const { role } of topology[kind] ?? []) void (makers.get(role)?.push(maker) ?? makers.set(role, [maker]));
    }
    const taken = new Map([...makers].flatMap(([role, [first, ...more]]) => (more.length ? [[role, more.includes(first!) ? null : first!] as const] : [])));
    known.set(key, taken);
    return taken;
  };
}

/** Per sketch, the step that drew each of its curves: an id that an undo freed is given again, to another curve. */
function curveSteps(snap: Pick<Snapshot, "steps" | "state">): Map<string, Map<string, string>> {
  const sketchOf = new Map((snap.steps ?? []).map((x) => [x.stepId, x.params["sketch"]]));
  const out = new Map<string, Map<string, string>>();
  for (const { stepId, status, sketch } of snap.state.steps ?? []) {
    const of = sketchOf.get(stepId);
    if (status !== "ok" || !sketch?.created || typeof of !== "string") continue;
    let drawn = out.get(of);
    if (!drawn) out.set(of, (drawn = new Map()));
    for (const id of [...sketch.created.curves, ...(sketch.created.wires ?? [])]) if (!drawn.has(id)) drawn.set(id, stepId);
  }
  return out;
}

/** What closes a body's cuts, as the answer takes it. */
const sceneCut = (c: CutBody, hatch: number | null): SceneCut => ({
  caps: c.caps.map((k) => ({ plane: k.plane, normal: k.normal, positions: arrayToBase64(k.positions), indices: arrayToBase64(k.indices) })),
  lines: arrayToBase64(c.lines),
  hatch,
});

const sceneMesh = (m: DisplayTessellation): SceneMesh => ({
  positions: arrayToBase64(m.positions),
  normals: arrayToBase64(m.normals),
  indices: arrayToBase64(m.indices),
  faces: m.faces.map((f) => [f.start, f.count] as const),
  lines: arrayToBase64(m.lines),
  edges: m.edges.map((e) => [e.start, e.count] as const),
});

/** The meshes of the last scene as it has them: a change leaves most of them alone, and encoding them is most of the work.
 *  Of the last scene only, as an undo keeps the meshes of earlier ones alive. */
let sent = new WeakMap<DisplayTessellation, SceneMesh>();

/** The scene `s` draws: its bodies with their looks and refs, their meshes, the sketches the viewport shows and the
 *  construction geometry, sized as the Home view of the design shows them. It takes about `max` characters: the bodies and
 *  sketches that do not fit are named alone, the largest first, and before them the sketches the viewport does not show. */
export function scenePayload(whole: ViewScene, max = MAX_SCENE_CHARS): ScenePayload {
  // Cut by the section on show; the box of the design stays that of all of it, so the view does not jump with a cut.
  const s = sectionedScene(whole), snap = s.snapshot;
  if (!snap) return { units: "mm", bounds: null, bodies: [], meshes: {}, sketches: [], usedSketches: [], planes: [], built: {} };
  const open = snap.state.activeSketch ?? null;
  // Those the viewport draws: the open one, and beside it every finished one no feature used up.
  const consumed = consumedSketches(snap.steps ?? []);
  const isShown = (k: (typeof snap.sketches)[number]) => k.stepId === open || (k.finished && !consumed.has(k.stepId));
  const steps = curveSteps(snap);
  const by = (sketch: string, id: string): { by?: string } => {
    const step = steps.get(sketch)?.get(id);
    return step !== undefined ? { by: step } : {};
  };
  const occurrences = new Map((snap.state.occurrences ?? []).map((o) => [o.id, o])), active = JSON.stringify(snap.state.activePath);
  const placesOf = (component: string | undefined) => (component !== undefined ? (snap.state.instances?.[component] ?? []) : []);
  /** Where something of `component` stands that is at the place `index` of it. */
  const placeOf = (component: string | undefined, index: number): ScenePlace => {
    const places = placesOf(component), path = places[index]?.path;
    const place = path && places.length > 1 ? { place: path.map((id) => occurrences.get(id)?.name ?? id).join("/") } : {};
    return { ...(component !== undefined ? { component } : {}), ...(path ? { path, ...place } : {}) };
  };
  /** The place a component's sketches are drawn at: the active one, else the first (cadops.ts displayPlacements). */
  const drawnAt = (component: string | undefined): number => Math.max(0, placesOf(component).findIndex((x) => JSON.stringify(x.path) === active));
  const drawn = (k: (typeof snap.sketches)[number]): SceneSketch => {
    // A snapshot has the frame of a sketch where its component is drawn, but its 3D curves where the component is built.
    const world = k.component !== undefined ? snap.placements?.[k.component]?.drawn : undefined;
    return {
      step: k.stepId,
      open: k.stepId === open,
      ...placeOf(k.component, drawnAt(k.component)),
      curves: [
        ...k.curves.map((c) => ({ id: c.id, ...by(k.stepId, c.id), construction: c.construction, points: curvePolyline(k, c).map((p) => toWorld(k.frame, p)) })),
        ...(k.wires ?? []).map((w) => ({ id: w.id, ...by(k.stepId, w.id), construction: false, points: w.pts.map((p) => (world ? applyPoint(world, p) : ([...p] as unknown as Vec3))) })),
      ],
    };
  };
  const sketches = snap.sketches.filter(isShown).map(drawn), usedSketches = snap.sketches.filter((k) => !isShown(k)).map(drawn);
  // Planes as the Home view of the design sizes them (the viewport sizes them by its zoom; the view keeps one size).
  const home = turned(DEFAULT_CAMERA, "home", 16 / 10, sceneBounds(whole), snap.state.viewFrame);
  const hiddenPlanes = s.hiddenPlanes ?? new Set<string>();
  const all = snap.planes ?? [];
  const planes: ScenePlane[] = planesInScene(all, originSize(home), s).map((p) => ({
    id: p.id,
    name: all.find((x) => x.id === p.id)?.name ?? p.id,
    quad: planeQuad(p).map((v) => [...v] as unknown as Vec3) as unknown as ScenePlane["quad"],
    hidden: hiddenPlanes.has(p.id),
  }));
  const axes: SceneAxis[] = (snap.axes ?? []).map((a) => ({ id: a.id, name: a.name, ends: axisSpan(a, originSize(home), sceneBounds(s)), hidden: hiddenPlanes.has(a.id) }));
  const points: ScenePoint[] = (snap.points ?? []).map((p) => ({ id: p.id, name: p.name, at: p.at, hidden: hiddenPlanes.has(p.id) }));
  const built = builtWithin(snap.built ?? {}, max / 4), taken = rolesTaken(snap);
  const drawnBodies = snap.bodies.filter((b) => s.meshes.has(b.meshId)).map((b): SceneBody => {
    const cut = s.section?.bodies.get(b);
    const mesh = s.meshes.get(b.meshId)!, own = shownPaint(mesh, b.looks);
    // The view draws no images: a painted body shows their mean colour on each face.
    const paint = own && plainPaint(mesh, own, s.textures);
    const faceLooks = paint ? paint.faces : (b.looks?.faces ?? []).map(([k, l]) => [k, l.color, l.opacity] as const);
    const look = paint ?? b.looks?.body ?? null, at = placeOf(b.component, b.placement ?? 0);
    const name = ({ ref, label }: PickRef, kind: "faces" | "edges" | "vertices"): SceneName => {
      const by = ref?.role !== undefined ? taken(ref.step, kind).get(ref.role) : undefined;
      return { ref, label: placeLabel(label, at), ...(by !== undefined && by !== b.maker ? { shared: true as const } : {}) };
    };
    return {
      name: b.name,
      step: b.step,
      maker: b.maker,
      meshId: b.meshId,
      color: look?.color ?? PALETTE.body,
      opacity: drawnOpacity(look?.opacity ?? 1),
      ...(faceLooks.length ? { faceLooks: faceLooks.map(([k, color, opacity]) => [k, color, drawnOpacity(opacity)] as const) } : {}),
      hidden: s.hiddenBodies.has(b.name),
      ...(b.placement !== undefined ? { placement: b.placement } : {}),
      ...at,
      ...(b.mesh ? { mesh: true as const } : {}),
      faces: b.faces.map((p) => name(p, "faces")),
      edges: b.edges.map((p) => name(p, "edges")),
      vertices: (b.vertices ?? []).map((p) => ({ ...name(p, "vertices"), point: [...p.point] as unknown as Vec3, ...(cutAway(s, p.point) ? { cut: true as const } : {}) })),
      ...(cut && s.section ? { section: sceneCut(cut, s.section.state.hatch ? (s.section.hatches.get(b) ?? 0) : null) } : {}),
    };
  });

  // The small ones first, so one large scan does not hide the rest.
  let room = max - JSON.stringify([planes, built, ...(axes.length ? [axes] : []), ...(points.length ? [points] : [])]).length;
  const fit = new Set<SceneBody | SceneSketch>();
  const fits = (x: SceneBody | SceneSketch) => fit.has(x);
  const take = (list: readonly (SceneBody | SceneSketch)[]) => {
    // A path twice more, for what `placedIn` says of it.
    const sized = list.map((x) => [x, JSON.stringify(x).length + (x.path ? 2 * JSON.stringify(x.path).length : 0) + ("meshId" in x ? meshChars(s.meshes.get(x.meshId)!) : 0)] as const);
    for (const [x, chars] of sized.sort((a, b) => a[1] - b[1])) if (chars <= room) (fit.add(x), (room -= chars));
  };
  take([...drawnBodies, ...sketches]);
  take(usedSketches);

  const bodies = drawnBodies.filter(fits), shownSketches = sketches.filter(fits);
  const meshes: Record<string, SceneMesh> = {}, before = sent;
  sent = new WeakMap();
  for (const { meshId } of bodies) {
    const m = s.meshes.get(meshId)!;
    sent.set(m, (meshes[meshId] ??= before.get(m) ?? sceneMesh(m)));
  }
  const omitted = [...new Set([...drawnBodies.filter((b) => !fits(b)).map((b) => b.name), ...[...sketches, ...usedSketches].filter((k) => !fits(k)).map((k) => `sketch ${k.step}`)])];
  return {
    units: "mm",
    ...(snap.design !== undefined ? { design: snap.design } : {}),
    bounds: drawnBounds(whole, [...sketches, ...usedSketches]),
    bodies,
    placedIn: Object.fromEntries([...bodies, ...shownSketches].flatMap((x) => x.path ?? []).flatMap((id) => (occurrences.has(id) ? [[id, occurrences.get(id)!.parent]] : []))),
    meshes,
    sketches: shownSketches,
    usedSketches: usedSketches.filter(fits),
    planes,
    ...(axes.length ? { axes } : {}),
    ...(points.length ? { points } : {}),
    ...(omitted.length ? { omitted } : {}),
    built,
  };
}

/** The marks as the view draws them: each ref resolved in the design as it is now (one that names nothing now draws
 *  nothing, as in the app). Null when nothing is lit, or it was lit in another design. */
export function sceneMarks(m: Marks | null, s: ViewScene): SceneMarks | null {
  const found = litNow(m, s);
  return m && found && { note: m.note, found };
}

/** The marks last answered, by the scene's key: a poll that finds nothing changed looks no ref up again, which takes a
 *  millisecond or two for each on a body of some hundred faces, on the main thread of the user's open app. */
const answered = new WeakMap<Marks, { readonly key: string; readonly marks: SceneMarks | null }>();

/** design_scene's answer for `s`: the scene unless `since` is its key, the marks, and whether changes are `unsaved`. */
export function sceneAnswer(s: ViewScene, marks: Marks | null, since: string | null, where: SceneAnswer["where"], unsaved?: boolean): SceneAnswer {
  const key = sceneKey(s, where);
  let lit = marks && answered.get(marks);
  if (marks && lit?.key !== key) answered.set(marks, (lit = { key, marks: sceneMarks(marks, s) }));
  return { key, revision: s.snapshot?.state.revision ?? 0, scene: since === key ? null : scenePayload(s), marks: lit?.marks ?? null, where, ...(unsaved !== undefined ? { unsaved } : {}) };
}
