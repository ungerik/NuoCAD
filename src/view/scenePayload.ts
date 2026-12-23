// The live 3D view's scene (docs/plans/2026-12-18-agent-views.md, step V11): a ViewScene, as the tab's store and a
// headless runtime's snapshot both give it, turned into the plain JSON `design_scene` answers (src/mcp/app/scene.ts),
// and the agent's marks resolved as the app's AgentMarks.tsx resolves them. No DOM and no three.js, so the tab and a
// runtime with no tab answer with the same code.

import { arrayToBase64, type SceneAnswer, type SceneBody, type SceneFound, type SceneMarks, type ScenePayload, type ScenePlane, type SceneRef, type SceneSketch } from "../mcp/app/scene.js";
import { toWorld } from "../geom/frame.js";
import type { Vec3 } from "../kernel/types.js";
import type { BodyView, PickRef } from "../runtime/protocol.js";
import { consumedSketches } from "../ops/views.js";
import { curvePolyline } from "../sketch/geom.js";
import { turned } from "./cameras.js";
import { DEFAULT_CAMERA, originSize } from "./orbit.js";
import { PALETTE } from "./palette.js";
import { planeQuad, planesInScene } from "./planes.js";
import { resolveRef } from "./refs.js";
import { sceneBounds, type ViewScene } from "./scene.js";

/** What the agent lit: the refs it named, as answers.ts lightRefs keeps them, and its note (the tab's useAgentMarks; a headless runtime's own). */
export interface MarksState {
  readonly refs: readonly unknown[];
  readonly note: string | null;
}

const refOf = (p: PickRef | undefined): SceneRef => (p?.ref ? { step: p.ref.step, ...(p.ref.role !== undefined ? { role: p.ref.role } : {}), ...(p.ref.index !== undefined ? { index: p.ref.index } : {}) } : null);

/** A key that changes whenever what the scene draws does: the revision, every mesh and look, the sketches and planes, what
 *  is hidden, the open sketch. A revision and mesh ids alone do not tell two designs apart (each runtime counts its own
 *  from 1, and a design of sketches has no mesh), so the key also takes where the design lives, the bodies' steps and
 *  measures and the sketches' planes, points and curves. */
export function sceneKey(s: ViewScene, where: SceneAnswer["where"]): string {
  const snap = s.snapshot;
  if (!snap) return `${where}-empty`;
  const parts = [
    where,
    `r${snap.state.revision}`,
    snap.bodies.map((b) => `${b.name}:${b.step}:${b.maker}:${b.meshId}:${b.looks ? JSON.stringify(b.looks) : ""}`).join(","),
    JSON.stringify(snap.state.bodies.map((b) => b.measures)),
    [...s.hiddenBodies].sort().join(","),
    [...(s.hiddenPlanes ?? [])].sort().join(","),
    snap.state.activeSketch ?? "",
    JSON.stringify(snap.sketches.map((k) => [k.stepId, k.finished, k.frame, k.points.map((p) => [p.id, p.pos]), k.curves, k.wires])),
    JSON.stringify(snap.planes ?? []),
  ];
  // FNV-1a over the parts: a short key, since the view sends it back on every poll.
  let h = 0x811c9dc5;
  for (const ch of parts.join("|")) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return `r${snap.state.revision}-${h.toString(36)}`;
}

/** About how many characters the scene of one answer may take. Claude Code 2.1.354 gives a view no answer past
 *  10,485,760 characters, and the view would ask for the whole scene again and again, each time encoded on the main
 *  thread of the user's open app. The rest is left for the agent's marks. */
export const MAX_SCENE_CHARS = 9_000_000;

/** About how many characters each mesh of `bodies` takes, with the refs of its bodies, by its id. */
function meshChars(bodies: readonly BodyView[], meshes: ViewScene["meshes"]): Map<string, number> {
  const chars = new Map<string, number>();
  for (const b of bodies) {
    const m = meshes.get(b.meshId);
    // Base64 takes four characters for three bytes; a face, an edge or a corner about 120 for its ref, label and range.
    if (m) chars.set(b.meshId, (chars.get(b.meshId) ?? ((m.positions.length + m.normals.length + m.indices.length + m.lines.length) * 16) / 3) + (b.faces.length + b.edges.length + (b.vertices?.length ?? 0)) * 120);
  }
  return chars;
}

/** The box of what the view draws: sceneBounds, which takes a sketch by its points alone (a circle by its centre), with
 *  every curve of `sketches` in it. */
function drawnBounds(s: ViewScene, sketches: readonly SceneSketch[]): ScenePayload["bounds"] {
  const b = sceneBounds(s);
  const min = [...(b?.min ?? [Infinity, Infinity, Infinity])], max = [...(b?.max ?? [-Infinity, -Infinity, -Infinity])];
  for (const k of sketches) for (const c of k.curves) for (const p of c.points) for (let i = 0; i < 3; i++) (min[i] = Math.min(min[i]!, p[i]!)), (max[i] = Math.max(max[i]!, p[i]!));
  return min[0]! <= max[0]! ? { min: min as unknown as Vec3, max: max as unknown as Vec3 } : null;
}

/** The scene `s` draws: its bodies with their looks and refs, their meshes, the sketches the viewport shows and the
 *  construction planes, sized as the Home view of the design shows them. It takes about `max` characters: the bodies and
 *  sketches that do not fit are named alone, the largest first, and before them the sketches the viewport does not show. */
export function scenePayload(s: ViewScene, max = MAX_SCENE_CHARS): ScenePayload {
  const snap = s.snapshot;
  if (!snap) return { units: "mm", bounds: null, bodies: [], meshes: {}, sketches: [], usedSketches: [], planes: [], built: {} };
  const open = snap.state.activeSketch ?? null;
  // Those the viewport draws: the open one, and beside it every finished one no feature used up.
  const consumed = consumedSketches(snap.steps ?? []);
  const isShown = (k: (typeof snap.sketches)[number]) => k.stepId === open || (k.finished && !consumed.has(k.stepId));
  const drawn = (k: (typeof snap.sketches)[number]): SceneSketch => ({
    step: k.stepId,
    open: k.stepId === open,
    curves: [
      ...k.curves.map((c) => ({ id: c.id, construction: c.construction, points: curvePolyline(k, c).map((p) => toWorld(k.frame, p)) })),
      ...(k.wires ?? []).map((w) => ({ id: w.id, construction: false, points: w.pts.map((p) => [...p] as unknown as Vec3) })),
    ],
  });
  const sketches = snap.sketches.filter(isShown).map(drawn), usedSketches = snap.sketches.filter((k) => !isShown(k)).map(drawn);
  // Planes as the Home view of the design sizes them (the viewport sizes them by its zoom; the view keeps one size).
  const home = turned(DEFAULT_CAMERA, "home", 16 / 10, sceneBounds(s));
  const hiddenPlanes = s.hiddenPlanes ?? new Set<string>();
  const all = snap.planes ?? [];
  const planes: ScenePlane[] = planesInScene(all, originSize(home), s).map((p) => ({
    id: p.id,
    name: all.find((x) => x.id === p.id)?.name ?? p.id,
    quad: planeQuad(p).map((v) => [...v] as unknown as Vec3) as unknown as ScenePlane["quad"],
    hidden: hiddenPlanes.has(p.id),
  }));
  const built = snap.built ?? {};

  // The small ones first, so one large scan does not hide the rest.
  let room = max - JSON.stringify([planes, built]).length;
  const fit = new Set<string | SceneSketch>();
  const take = (sizes: readonly (readonly [string | SceneSketch, number])[]) => {
    for (const [x, chars] of [...sizes].sort((a, b) => a[1] - b[1])) if (chars <= room) (fit.add(x), (room -= chars));
  };
  const sized = (list: readonly SceneSketch[]) => list.map((k) => [k, JSON.stringify(k).length] as const);
  take([...meshChars(snap.bodies, s.meshes), ...sized(sketches)]);
  take(sized(usedSketches));

  const meshes: Record<string, ScenePayload["meshes"][string]> = {};
  const bodies: SceneBody[] = [];
  const omitted = new Set<string>();
  for (const b of snap.bodies) {
    const m = s.meshes.get(b.meshId);
    if (!m) continue;
    if (!fit.has(b.meshId)) {
      omitted.add(b.name);
      continue;
    }
    meshes[b.meshId] ??= {
      positions: arrayToBase64(m.positions),
      normals: arrayToBase64(m.normals),
      indices: arrayToBase64(m.indices),
      faces: m.faces.map((f) => [f.start, f.count] as const),
      lines: arrayToBase64(m.lines),
      edges: m.edges.map((e) => [e.start, e.count] as const),
    };
    const look = b.looks?.body ?? null;
    bodies.push({
      name: b.name,
      step: b.step,
      maker: b.maker,
      meshId: b.meshId,
      color: look?.color ?? PALETTE.body,
      opacity: look?.opacity ?? 1,
      ...(b.looks?.faces.length ? { faceLooks: b.looks.faces.map(([k, l]) => [k, l.color, l.opacity] as const) } : {}),
      hidden: s.hiddenBodies.has(b.name),
      ...(b.component !== undefined ? { component: b.component } : {}),
      ...(b.placement !== undefined ? { placement: b.placement } : {}),
      ...(b.mesh ? { mesh: true as const } : {}),
      faces: b.faces.map((p) => ({ ref: refOf(p), label: p.label })),
      edges: b.edges.map((p) => ({ ref: refOf(p), label: p.label })),
      vertices: (b.vertices ?? []).map((p) => ({ ref: refOf(p), label: p.label, point: [...p.point] as unknown as Vec3 })),
    });
  }
  for (const k of [...sketches, ...usedSketches]) if (!fit.has(k)) omitted.add(`sketch ${k.step}`);
  const fits = (k: SceneSketch) => fit.has(k);
  return { units: "mm", bounds: drawnBounds(s, [...sketches, ...usedSketches]), bodies, meshes, sketches: sketches.filter(fits), usedSketches: usedSketches.filter(fits), planes, ...(omitted.size ? { omitted: [...omitted] } : {}), built };
}

/** The marks as the view draws them: each ref resolved in the design as it is now (one that names nothing now draws
 *  nothing, as in the app). Null when nothing is lit. */
export function sceneMarks(m: MarksState | null, s: ViewScene): SceneMarks | null {
  if (!m) return null;
  const found: SceneFound[] = m.refs.flatMap((r) => resolveRef(r, s));
  return { refs: m.refs, note: m.note, found };
}

/** design_scene's answer for `s`: the scene unless `since` is its key, the marks, and whether changes are `unsaved`. */
export function sceneAnswer(s: ViewScene, marks: MarksState | null, since: string | null, where: SceneAnswer["where"], unsaved?: boolean): SceneAnswer {
  const key = sceneKey(s, where);
  return { key, revision: s.snapshot?.state.revision ?? 0, scene: since === key ? null : scenePayload(s), marks: sceneMarks(marks, s), where, ...(unsaved !== undefined ? { unsaved } : {}) };
}
