// What the selection tools draw over the view (ui-egui viewport.rs, the marquee's paint and the vertex dots;
// select_other.rs show): the box being dragged, filled lightly in its colour with a 1.2 px outline, solid for a window
// and dashed for a crossing; the dots of hovered and selected corners, which the scene draws none of; and Select Other's
// list. Upstream read at solidcraft 0b976da3 (ATTRIBUTION.md).

import { useEffect, useMemo, useReducer } from "react";
import type { Vec3 } from "../../kernel/types";
import { cutAway } from "../../view/section";
import { cutDesign, shownSection } from "../section/shown";
import { Menu, type MenuItem } from "../shell/Menu";
import { useStore, type Sel } from "../store";
import { useCadTokens } from "../theme/hooks";
import { useBox } from "./boxSelect";
import { camera } from "./camera";
import { chipsOf, linesOf } from "./otherTree";
import { toWorld } from "./scene";
import { chooseOther, chooseOtherPlace, closeSelectOther, filterOther, foldOther, hoverOther, useSelectOther } from "./selectOther";
import { toScreen } from "./view";

const OVER = { position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none" } as const;

export function BoxOverlay() {
  const { box, inSketch } = useBox();
  const t = useCadTokens();
  if (!box) return null;
  const color = inSketch ? "var(--sketch_accent)" : box.crossing ? t.box_crossing : t.box_window;
  const look = { fill: color, fillOpacity: 0.12, stroke: color, strokeWidth: 1.2, ...(box.crossing ? { strokeDasharray: "6 4" } : {}) };
  const { x0, y0, x1, y1 } = box.rect;
  return (
    <svg className="boxselect" data-crossing={box.crossing} style={OVER}>
      {box.lasso.length ? <polygon points={box.lasso.map((p) => `${p.x},${p.y}`).join(" ")} {...look} /> : <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} {...look} />}
    </svg>
  );
}

/** Where the corner or the finished sketch's point `sel` names stands; null for anything else. */
function cornerOf(sel: Sel | null): Vec3 | null {
  if (sel?.kind === "expoint") {
    const k = useStore.getState().snapshot?.sketches.find((q) => q.stepId === sel.sketch), p = k?.points.find((q) => q.id === sel.id);
    return p ? (toWorld(k!.frame, p.pos).toArray() as Vec3) : (k?.wires?.find((w) => w.id === sel.id)?.fit[0] ?? null);
  }
  if (sel?.kind !== "vertex") return null;
  const at = useStore.getState().snapshot?.bodies.find((b) => b.name === sel.body && b.placement === undefined)?.vertices?.[sel.index]?.point;
  return at && !cutAway(cutDesign(useStore.getState()), at) ? at : null;
}

export function CornerMarks() {
  const hover = useStore((s) => s.hover), selection = useStore((s) => s.selection), snap = useStore((s) => s.snapshot);
  const t = useCadTokens();
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const section = useStore(shownSection);
  const selected = useMemo(() => selection.map(cornerOf).filter((p) => p !== null), [selection, snap, section]);
  const lit = cornerOf(hover);
  const any = selected.length > 0 || lit !== null;
  useEffect(() => (any ? camera.subscribe(tick) : undefined), [any]);
  if (!any) return null;
  const dot = (p: Vec3, key: string, r: number, fill: string, stroke: string) => {
    const at = toScreen(p);
    return at && <circle key={key} cx={at.x} cy={at.y} r={r} fill={fill} stroke={stroke} strokeWidth={1.5} />;
  };
  return (
    <svg className="cornermarks" style={OVER}>
      {selected.map((p, i) => dot(p, `s${i}`, 4, t.sel_vertex, t.sel_edge))}
      {lit && dot(lit, "h", 4.5, t.hover_edge_halo, t.hover_edge)}
    </svg>
  );
}

export function SelectOther() {
  const list = useSelectOther((s) => s.list), dialog = useStore((s) => s.dialog !== null);
  // Kept while they are: the menu takes its keys again whenever its items change.
  const rows = list?.rows, total = list?.total ?? 0, filter = list?.filter ?? null, folded = list?.folded;
  const lines = useMemo(() => (rows && folded ? linesOf(rows, filter, folded) : []), [rows, filter, folded]);
  const head = useMemo((): MenuItem => {
    const chips = chipsOf(rows ?? []).map(({ category, text }) => ({ label: text, on: category === filter, run: () => filterOther(category) }));
    return { heading: rows && rows.length < total ? `SELECT OTHER · ${rows.length} / ${total}` : "SELECT OTHER", ...(chips.length ? { chips } : {}) };
  }, [rows, total, filter]);
  const items = useMemo((): MenuItem[] => {
    const tree = lines.some((l) => l.fold);
    return [
      head,
      ...lines.map(({ label, tip, icon, depth, row, group, fold }): MenuItem => {
        const place = dialog ? undefined : group?.place, toggle = fold && (() => foldOther(fold.key));
        return {
          label,
          icon,
          // The choice closes the list itself, once it has read the row.
          stay: true,
          ...(tip !== label ? { tip } : {}),
          ...(tree ? { depth } : {}),
          ...(fold ? { fold: { open: fold.open, count: fold.count, run: toggle! } } : {}),
          run: (add) => (row !== undefined ? chooseOther(row, add) : place ? chooseOtherPlace(place, add) : toggle?.()),
        };
      }),
    ];
  }, [head, lines, dialog]);
  if (!list) return null;
  const r = document.querySelector(".viewport")?.getBoundingClientRect();
  const light = (item: number) => {
    const line = lines[item - 1];
    hoverOther(line?.row ?? (dialog ? null : (line?.group?.place ?? null)));
  };
  return <Menu x={list.x + (r?.left ?? 0)} y={list.y + (r?.top ?? 0)} items={items} onClose={closeSelectOther} onLit={light} />;
}
