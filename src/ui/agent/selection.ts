// The user's selection as an agent reads it (docs/plans/2026-12-18-agent-views.md, step V3; upstream
// crates/engine/src/cmd/selection.rs selection.get and selection_context.rs at b01cd951): each item with the stable
// reference a command takes. The selection lives in the tab's store, not the runtime, so the tab answers it. While a
// pick dialog is open its picks are the selection (the selection it took is held for its Cancel), and the answer names
// the dialog.

import { MAX_SELECTION_ITEMS, type SelectionAnswer, type SelectionItem } from "../../mcp/view.js";
import type { BodyView } from "../../runtime/protocol.js";
import type { SketchView } from "../../ops/cadops.js";
import { DATUM_ROLE } from "../../ops/construct.js";
import { datumOfSel } from "../../view/refs.js";
import { datumById } from "../planeActions.js";
import { useStore, type Sel } from "../store.js";

type Store = ReturnType<typeof useStore.getState>;

const SKETCH_KINDS = { skpoint: "sketch_point", skcurve: "sketch_curve", skcons: "sketch_constraint", skmid: "sketch_midpoint" } as const;

/** One selected item as an agent reads it. */
export function selectionItem(sel: Sel, s: Store): SelectionItem {
  const body = (name: string): BodyView | undefined => s.snapshot?.bodies.find((b) => b.name === name);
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
      const kind = datumOfSel(sel.kind), name = datumById(sel.step, s.snapshot)?.name ?? sel.step;
      return { kind, label: name, name, step: sel.step, ref: { step: sel.step, role: DATUM_ROLE[kind] }, visible: !s.hiddenPlanes.has(sel.step) };
    }
    case "axis":
      return { kind: "axis", label: `${sel.name} axis`, name: sel.name };
    case "origin":
      return { kind: "origin", label: "origin" };
    case "canvas":
      return { kind: "canvas", label: `canvas ${sel.id}`, id: sel.id };
    case "component":
      return { kind: "component", label: `component ${sel.id}`, id: sel.id };
  }
}

/** The user's selection now. */
export function selectionNow(s: Store = useStore.getState()): SelectionAnswer {
  return { count: s.selection.length, items: s.selection.slice(0, MAX_SELECTION_ITEMS).map((x) => selectionItem(x, s)), dialog: s.dialog?.kind ?? null };
}
