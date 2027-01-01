// Dragging sketch geometry with no tool out (upstream's sketch drag: live sketch.drag frames, then sketch.drag_end): press
// on a point or curve of the open sketch and move past the click threshold. Each pointer move previews sketch.drag from
// the committed sketch, never an entry (design.md "Widget drags": the preview is the same replay path, so it cannot drift
// from what lands), and the release commits that call as one step, which Undo takes back. Esc while dragging drops the
// drag, and so does a tool or dialog opening mid-drag (it takes the gesture over). A grabbed entity that is part of
// the selection takes the selection's other points and curves along (`with`). A drag the constraints do not let move
// at all commits nothing: sketch.drag refuses it, whether or not a preview answered before the release. The dragged point
// (or a dragged line's ends) snaps to other geometry as it moves (dragSnap.ts, upstream drag_snap.rs), and letting go on a
// point, a midpoint or a curve adds that constraint in the drag's step (sketch.drag `constraint`, upstream drag_end's),
// so one Undo takes back both. The preview carries the constraint too, so it shows what the release lands.

import { create } from "zustand";
import type { OpCall } from "../../runtime/protocol";
import { curveEnds, ORIGIN } from "../../sketch/model";
import { snapSuppressed } from "../prefs";
import { onDesignLeft, sameSel, useStore } from "../store";
import { camera } from "../viewport/camera";
import { pixelSize } from "../viewport/view";
import { findDragSnap, movingPoints, pointLocked, releaseConstraint, type DragSnap } from "./dragSnap";
import { sketchSelAt } from "./SketchOverlay";
import type { SketchView } from "../../ops/cadops";
import type { SnapCurve } from "./snap";
import { snapCurves } from "./snapCurves";
import { activeSketch, hidesLinked, toSketch, type Mods } from "./tools";
import { pointAt, type P2 } from "../../sketch/geom";
import { heldMidpoint } from "./midpoints";
import { isWireId } from "./wires";
import { reloadOnHotUpdate } from "../hot";

/** The snap of the drag in progress, for the overlay (DragSnapOverlay): null when there is none. */
export const useDragSnap = create<{ snap: DragSnap | null }>()(() => ({ snap: null }));

interface Grab {
  readonly entity: string;
  /** Where the press was, on the sketch plane (sketch.drag `from`). */
  readonly from: P2;
  readonly with: readonly string[];
  readonly sketch: string;
  /** The pointer's last position on the sketch plane, once it moved. */
  last: P2 | null;
  /** The snap at `last`: the drag goes to `last` moved by its offset. */
  snap: DragSnap | null;
}

/** Modifier keys of a pointer move: the "Hold to stop snapping" keys (prefs.ts snapSuppressed) suppress the snap. */
type DragMods = Pick<Mods, "ctrl" | "alt"> & { readonly shift?: boolean };

let grab: Grab | null = null;

// A tool or dialog opening mid-drag takes the gesture over: the grab goes with its preview, so the release and Esc are
// the tool's. The tool sets its own preview after this.
useStore.subscribe((s, was) => {
  if (grab && ((s.tool && !was.tool) || (s.dialog && !was.dialog))) dragCancel();
});

onDesignLeft(() => void dragCancel());

/** A press with no tool out on a point or curve of the open sketch grabs it; a press on a dimension or constraint glyph,
 *  on the fixed origin or on nothing does not. Returns whether it grabbed. */
export function dragPress(x: number, y: number): boolean {
  grab = null;
  const s = useStore.getState();
  if (s.tool || s.dialog) return false;
  const sk = activeSketch();
  if (!sk) return false;
  const hit = sketchSelAt(sk, x, y);
  // A 3D curve or point is not dragged on the plane: moving one is sketch.move3d (step W3 of the 3D sketches plan).
  if (!hit || (hit.kind !== "skpoint" && hit.kind !== "skcurve" && hit.kind !== "skmid") || hit.id === ORIGIN || isWireId(sk, hit.id)) return false;
  const from = toSketch(sk, x, y);
  if (!from) return false;
  // A line's midpoint moves the point a MidPoint holds there, else the line (viewport.rs point_at_midpoint, #10510).
  const entity = hit.kind === "skmid" ? (heldMidpoint(sk, hit.id) ?? hit.id) : hit.id;
  const selected = s.selection.some((q) => sameSel(q, hit));
  const others = selected ? s.selection.flatMap((q) => ((q.kind === "skpoint" || q.kind === "skcurve" || q.kind === "skmid") && q.id !== entity && q.id !== hit.id && q.id !== ORIGIN ? [q.id] : [])) : [];
  grab = { entity, from, with: [...new Set(others)], sketch: sk.stepId, last: null, snap: null };
  return true;
}

/** The sketch.drag call for the grab with the pointer at `to`, the snap's offset added and its constraint let go on. */
export function dragCall(g: Pick<Grab, "entity" | "from" | "with" | "sketch">, to: P2, snap: DragSnap | null = null): OpCall {
  const at: P2 = snap ? [to[0] + snap.offset[0], to[1] + snap.offset[1]] : to;
  const constraint = releaseConstraint(snap);
  return { op: "sketch.edit", command: "sketch.drag", params: { entity: g.entity, from: [g.from[0], g.from[1]], to: [at[0], at[1]], ...(g.with.length ? { with: [...g.with] } : {}), ...(constraint ? { constraint } : {}), sketch: g.sketch } };
}

/**
 * The snap of a drag with the pointer at `to` (viewport.rs, the point drag's snap): the points the drag moves, where the
 * cursor's move puts them, against the committed sketch. A point grabbed goes to the cursor and the rest of a selection
 * slides with it; a line slides by the cursor's move from the press (src/sketch/drag.ts plan). None when a moving point
 * is locked, or with snapping suppressed.
 */
export function dragSnapAt(g: Pick<Grab, "entity" | "from" | "with">, to: P2, px: number, mods: DragMods): DragSnap | null {
  if (snapSuppressed(mods)) return null;
  const sk = activeSketch();
  if (!sk) return null;
  const { own, exclude, targets, curves, locked } = snapBasis(sk, [g.entity, ...g.with]);
  if (locked) return null;
  const start = pointAt(sk, g.entity) ?? g.from;
  const d: P2 = [to[0] - start[0], to[1] - start[1]];
  const moving = own.flatMap((id) => {
    const p = pointAt(sk, id);
    return p ? [[id, [p[0] + d[0], p[1] + d[1]] as P2] as const] : [];
  });
  return findDragSnap(targets, curves, moving, exclude, px);
}

/** What a drag's snap search needs of the committed sketch, kept while the sketch, the dragged entities and the
 *  Projected Geometries switch stay: the pointer moves many times per committed snapshot. */
let basis: { readonly sk: SketchView; readonly key: string; readonly own: string[]; readonly exclude: Set<string>; readonly targets: Pick<SketchView, "points" | "curves">; readonly curves: SnapCurve[]; readonly locked: boolean } | null = null;

function snapBasis(sk: SketchView, entities: readonly string[]): NonNullable<typeof basis> {
  // With Projected Geometries off the drag snaps to no hidden linked point or curve, as the tools' snaps do
  // (tools.ts sketchPointAt): letting go there would tie the point to geometry that is not shown.
  const hide = hidesLinked(sk);
  const key = `${hide}\n${entities.join("\n")}`;
  if (basis?.sk === sk && basis.key === key) return basis;
  const { own, exclude } = movingPoints(sk, entities);
  const targets = hide ? { points: sk.points.filter((p) => p.link === undefined), curves: sk.curves.filter((c) => c.link === undefined) } : sk;
  const shown = new Set(targets.curves.map((c) => c.id));
  // Letting an end go on a spline or an ellipse that its curve is tangent to elsewhere would move the touch to that end.
  const ending = new Set(sk.curves.filter((c) => curveEnds(c)?.some((p) => own.includes(p))).map((c) => c.id));
  const bent = new Set(sk.curves.filter((c) => c.type === "spline" || c.type === "ellipse").map((c) => c.id));
  const touched = new Set(sk.constraints.flatMap(({ kind: k }) => (k.kind !== "tangent" ? [] : ending.has(k.a) && bent.has(k.b) ? [k.b] : ending.has(k.b) && bent.has(k.a) ? [k.a] : [])));
  basis = { sk, key, own, exclude, targets, curves: snapCurves(sk).filter((c) => shown.has(c.id) && !touched.has(c.id)), locked: own.some((p) => pointLocked(sk, p)) };
  return basis;
}

/** A pointer move past the click threshold: preview the drag to the pointer, snapped. */
export function dragMove(x: number, y: number, mods: DragMods = { ctrl: false, alt: false }): void {
  const g = grab;
  if (!g) return;
  const sk = activeSketch();
  if (!sk || sk.stepId !== g.sketch) {
    dragCancel();
    return;
  }
  const to = toSketch(sk, x, y);
  if (!to) return;
  g.last = to;
  // Back where it was pressed: nothing is dragged, so the committed sketch shows.
  const back = atPress(g, to);
  const was = g.snap;
  g.snap = back ? null : dragSnapAt(g, to, pixelSize(camera.get()), mods);
  // Held on the same point or line middle, the drag lands where it did on the last move: its preview stands.
  if (was && g.snap && landsSame(was, g.snap)) return;
  useDragSnap.setState({ snap: g.snap });
  useStore.getState().requestPreview(back ? null : dragCall(g, to, g.snap));
}

/** Whether two snaps put the drag in the same place wherever the pointer is: on the same point or line middle. */
function landsSame(a: DragSnap, b: DragSnap): boolean {
  return a.point === b.point && (a.target.kind === "point" || a.target.kind === "mid") && a.target.kind === b.target.kind && a.target.id === (b.target as { id: string }).id;
}

/** Whether the pointer is back exactly where the press was: a drag there asks for no move. */
function atPress(g: Pick<Grab, "from">, to: P2): boolean {
  return to[0] === g.from[0] && to[1] === g.from[1];
}

/** The release of a drag that moved: commits it as one step (sketch.drag refuses one that moves nothing), then drops
 *  the preview, or renews it for a drag that started meanwhile. */
export async function dragRelease(): Promise<void> {
  const g = grab;
  grab = null;
  if (!g) return;
  basis = null;
  useDragSnap.setState({ snap: null });
  const s = useStore.getState();
  if (!g.last || atPress(g, g.last)) return s.requestPreview(null);
  const constraint = releaseConstraint(g.snap);
  const r = await s.mutate(dragCall(g, g.last, g.snap), `drag ${g.entity}${g.with.length ? ` with ${g.with.length} more selected` : ""}${constraint ? `, ${constraint.command.slice("sketch.constraint.".length)} on release` : ""}`);
  // A snap constraint the sketch could not take was dropped and the drag kept (upstream drag_end): say why.
  const why = r.ok ? r.result.dragged?.snap?.error : undefined;
  if (why) useStore.getState().say(`The drag landed without its snap: ${why}`, true);
  // A drag that started moving while this one landed previews again on the sketch as it now stands; a dialog opened
  // meanwhile owns the preview (openDialog cleared it and the dialog sets its own), so it is left alone. With a sketch
  // tool out the drag's preview still goes: tools draw their shapes over the scene (ToolOverlay), and the one use of the
  // store's preview, the Dimension tool's typed value (tools.ts setDimensionText, #11584), previews again on the next
  // keystroke if one was typed before the drag landed.
  const next = grab as Grab | null; // `grab` changes across the await
  const now = useStore.getState();
  if (now.dialog) return;
  now.requestPreview(next?.last && !atPress(next, next.last) ? dragCall(next, next.last, next.snap) : null);
}

/** Esc, or the sketch going away: drop the drag and its preview without committing. Returns whether there was one. */
export function dragCancel(): boolean {
  if (!grab) return false;
  grab = null;
  basis = null;
  useDragSnap.setState({ snap: null });
  useStore.getState().requestPreview(null);
  return true;
}

// It subscribes at load: a hot update reloads the page rather than subscribing twice (hot.ts).
reloadOnHotUpdate(import.meta.hot);
