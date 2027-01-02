// A selection as an agent reads it (docs/plans/2026-12-18-agent-views.md, step V3; upstream
// crates/engine/src/cmd/selection.rs selection.get and selection_context.rs at b01cd951): each item with the stable
// reference a command takes. The user's lives in the tab's store (src/ui/agent/selection.ts); without a tab the agent
// keeps one of its own (headless.ts).

import type { SelectionItem } from "../mcp/view.js";
import type { SketchView } from "../ops/cadops.js";
import { ROOT_COMPONENT } from "../log/document.js";
import { DATUM_ROLE } from "../ops/construct.js";
import type { BodyView, Snapshot } from "../runtime/protocol.js";
import { pickKey } from "../sketch/profiles.js";
import { bodiesIn, occurrenceAt, placeExists, placeLabel } from "./places.js";
import { datumOfSel } from "./refs.js";
import type { Sel } from "./sel.js";
import { hasPart, sketchNames } from "./sketchNames.js";
import type { ViewScene } from "./scene.js";

const SKETCH_KINDS = { skpoint: "sketch_point", skcurve: "sketch_curve", skcons: "sketch_constraint", skmid: "sketch_midpoint" } as const;

/** One selected item as an agent reads it. */
export function selectionItem(sel: Sel, s: ViewScene): SelectionItem {
  const body = (name: string): BodyView | undefined => s.snapshot?.bodies.find((b) => b.name === name);
  const sketch = (step: string): SketchView | undefined => s.snapshot?.sketches.find((k) => k.stepId === step);
  const nameOf = (step: string): string => (s.snapshot && sketchNames(s.snapshot).get(step)) ?? `sketch ${step}`;
  switch (sel.kind) {
    case "body": {
      const m = s.snapshot?.state.bodies.find((b) => b.name === sel.body)?.measures;
      return { kind: "body", label: sel.body, body: sel.body, visible: !s.hiddenBodies.has(sel.body), ...(m ? { volume_mm3: m.volume_mm3, bbox: m.bbox } : {}) };
    }
    case "face":
    case "edge":
    case "vertex": {
      const b = body(sel.body);
      const p = sel.kind === "face" ? b?.faces[sel.index] : sel.kind === "edge" ? b?.edges[sel.index] : b?.vertices?.[sel.index];
      const point = sel.kind === "vertex" ? (p as { point?: unknown } | undefined)?.point : undefined;
      return { kind: sel.kind, label: p?.label ?? `${sel.body} · ${sel.kind} ${sel.index}`, body: sel.body, index: sel.index, ref: p?.ref ?? null, ...(point ? { point } : {}), ...(p?.wall ? { wall: p.wall } : {}) };
    }
    case "feature": {
      const step = s.snapshot?.steps.find((x) => x.stepId === sel.step);
      return { kind: "feature", label: step ? `${step.command} ${sel.step}` : sel.step, step: sel.step, ...(step ? { command: step.command } : {}) };
    }
    case "sketch":
      return { kind: "sketch", label: `sketch ${sel.step}`, step: sel.step };
    case "skpoint":
    case "skcurve":
    case "skcons":
    case "skmid": {
      const sketch = s.snapshot?.state.activeSketch ?? null;
      const k: SketchView | undefined = sketch ? s.snapshot?.sketches.find((x) => x.stepId === sketch) : undefined;
      const entity =
        sel.kind === "skcurve" || sel.kind === "skmid" ? k?.curves.find((c) => c.id === sel.id)?.type
        : sel.kind === "skcons" ? k?.constraints.find((c) => c.id === sel.id)?.kind.kind
        : "point";
      const pos = sel.kind === "skpoint" ? k?.points.find((p) => p.id === sel.id)?.pos : undefined;
      return { kind: SKETCH_KINDS[sel.kind], label: `${sel.kind === "skmid" ? "midpoint of " : ""}${entity ?? "entity"} ${sel.id}`, id: sel.id, sketch, ...(entity ? { entity } : {}), ...(pos ? { position: pos } : {}) };
    }
    case "plane":
      return { kind: "plane", label: `${sel.name} plane`, name: sel.name };
    case "cplane":
    case "caxis":
    case "cpoint": {
      // By its step id, which `plane` of a sketch and the references of construct.* take.
      const kind = datumOfSel(sel.kind), of = { plane: s.snapshot?.planes, axis: s.snapshot?.axes, point: s.snapshot?.points }[kind];
      const name = of?.find((x) => x.id === sel.step)?.name ?? sel.step;
      return { kind, label: name, name, step: sel.step, ref: { step: sel.step, role: DATUM_ROLE[kind] }, visible: !s.hiddenPlanes?.has(sel.step) };
    }
    case "axis":
      return { kind: "axis", label: `${sel.name} axis`, name: sel.name };
    case "origin":
      return { kind: "origin", label: "origin" };
    case "canvas":
      return { kind: "canvas", label: `canvas ${sel.id}`, id: sel.id };
    case "component":
      return { kind: "component", label: `component ${sel.id}`, id: sel.id };
    case "occurrence": {
      const o = s.snapshot ? occurrenceAt(sel.path, s.snapshot) : undefined;
      return { kind: "occurrence", label: s.snapshot ? placeLabel(sel.path, s.snapshot) : sel.path.join("/"), path: sel.path, ...(o ? { name: o.name, component: o.component, grounded: o.grounded, bodies: bodiesIn(sel.path, s.snapshot!) } : {}) };
    }
    case "joint": {
      const j = s.snapshot?.state.joints?.find((x) => x.id === sel.id);
      return { kind: "joint", label: j?.name ?? `joint ${sel.id}`, id: sel.id, ...(j ? { name: j.name, joint_kind: j.kind, component: j.component } : {}) };
    }
    case "region": {
      const k = sketch(sel.sketch), p = k?.profiles[sel.index];
      return { kind: "profile", label: `profile ${sel.index + 1} of ${nameOf(sel.sketch)}`, sketch: sel.sketch, sketch_name: nameOf(sel.sketch), index: sel.index, ...(p ? { profile: p.pick, area_mm2: p.area } : {}) };
    }
    case "excurve":
    case "expoint": {
      const k = sketch(sel.sketch), curve = sel.kind === "excurve";
      const entity = curve ? (k?.curves.find((c) => c.id === sel.id)?.type ?? "wire") : "point", pos = curve ? undefined : k?.points.find((p) => p.id === sel.id)?.pos;
      return { kind: curve ? "sketch_curve" : "sketch_point", label: `${entity} ${sel.id} of ${nameOf(sel.sketch)}`, id: sel.id, sketch: sel.sketch, sketch_name: nameOf(sel.sketch), entity, ref: curve ? { sketch: sel.sketch, curve: sel.id } : { sketch: sel.sketch, point: sel.id }, ...(pos ? { position: pos } : {}) };
    }
  }
}

/** What of `selection`, made while `was` was shown, still stands in `now`. A face, edge or corner is an index into its
 *  body's mesh, and a rebuilt body (a new mesh id: undo, redo, an amend) numbers them anew, so the old index would light,
 *  and preselect for Fillet, another one. A body's first place stands for it (BodyView.placement). A retracted step
 *  (deleted, or gone with its sketch) is no longer selectable: Enter would edit it. The list itself when all of it stands,
 *  so who reads it sees no change. */
export function stillSelected(selection: readonly Sel[], was: Snapshot | null, now: Snapshot): readonly Sel[] {
  if (!selection.length) return selection;
  const bodies = new Set(now.bodies.map((b) => b.name));
  const steps = new Set(now.state.steps.flatMap((s) => (s.status === "retracted" ? [] : [s.stepId])));
  // Another sketch open now has ids of its own that read the same.
  const open = !was || was.state.activeSketch === now.state.activeSketch ? now.sketches.find((k) => k.stepId === now.state.activeSketch) : undefined;
  const skIds = new Set([...(open?.points ?? []), ...(open?.curves ?? []), ...(open?.constraints ?? []), ...(open?.wires ?? [])].map((x) => x.id));
  const canvases = new Set((now.state.canvases ?? []).map((c) => c.id));
  const components = new Set((now.state.components ?? []).map((c) => c.id));
  const meshes = (snap: Snapshot | null) => new Map((snap?.bodies ?? []).flatMap((b) => (b.placement === undefined ? [[b.name, b.meshId] as const] : [])));
  const meshOf = meshes(now), before = meshes(was);
  const left = selection.filter((x) =>
    x.kind === "body" ? bodies.has(x.body)
    : x.kind === "face" || x.kind === "edge" || x.kind === "vertex" ? meshOf.has(x.body) && meshOf.get(x.body) === before.get(x.body)
    : x.kind === "feature" || x.kind === "sketch" ? steps.has(x.step)
    : x.kind === "skpoint" || x.kind === "skcurve" || x.kind === "skcons" || x.kind === "skmid" ? skIds.has(x.id)
    : x.kind === "cplane" ? (now.planes ?? []).some((p) => p.id === x.step)
    : x.kind === "caxis" ? (now.axes ?? []).some((a) => a.id === x.step)
    : x.kind === "cpoint" ? (now.points ?? []).some((p) => p.id === x.step)
    : x.kind === "canvas" ? canvases.has(x.id)
    : x.kind === "component" ? x.id === ROOT_COMPONENT || components.has(x.id)
    : x.kind === "occurrence" ? placeExists(x.path, now)
    : x.kind === "joint" ? (now.state.joints ?? []).some((j) => j.id === x.id)
    : x.kind === "region" ? sameRegion(x, was, now)
    : x.kind === "excurve" ? hasPart(finished(now, x.sketch), "curve", x.id)
    : x.kind === "expoint" ? hasPart(finished(now, x.sketch), "point", x.id)
    : true,
  );
  return left.length === selection.length ? selection : left;
}

/** The finished sketch `step`. */
const finished = (now: Snapshot, step: string): SketchView | undefined => now.sketches.find((x) => x.stepId === step && x.finished);

/** A region is an index into its sketch's list: it stands while the same curves bound the region there. */
function sameRegion(x: Extract<Sel, { kind: "region" }>, was: Snapshot | null, now: Snapshot): boolean {
  const at = (snap: Snapshot | null) => snap && finished(snap, x.sketch)?.profiles[x.index]?.pick;
  const old = at(was), pick = at(now);
  return pick !== undefined && pick !== null && (!old || pickKey(old) === pickKey(pick));
}
