// The joints in the view: a pictogram at each joint's place, the same size wherever it stands (upstream ui-egui
// joint_symbols.rs at solidcraft ca999a7d: a movement draws as what it does), in the error colour while the joint does not
// hold; a click selects it, a double-click edits it, a right-click opens its menu. Beside them the notice that names the
// joints an edit left open, with Solve Joints, and what stops a part that is dragged.

import { useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { applyDir, applyPoint, mulMat, type Mat34 } from "../../geom/placement";
import type { Vec3 } from "../../geom/types";
import { ROOT_COMPONENT } from "../../log/document";
import type { JointKind } from "../../ops/joints/solve";
import type { Snapshot } from "../../runtime/protocol";
import { editJoint, jointMenuItems, jointTitle, openNotice, placesOf, solveJoints, useJoints, type JointRow } from "../joints";
import { Menu, type MenuItem } from "../shell/Menu";
import { useStore } from "../store";
import { useIdlePointer } from "../sketch/readout";
import { camera } from "./camera";
import { moveOf, usePartDrag } from "./partDrag";
import { toScreen } from "./view";

const arc = (r: number, from: number, to: number): string => {
  const at = (deg: number) => `${(r * Math.cos((deg * Math.PI) / 180)).toFixed(2)} ${(-r * Math.sin((deg * Math.PI) / 180)).toFixed(2)}`;
  return `M ${at(from)} A ${r} ${r} 0 ${to - from > 180 ? 1 : 0} 0 ${at(to)}`;
};
/** The strokes of each kind in a box from -9 to 9, x along the direction of travel. */
const MARKS: Readonly<Record<JointKind, ReactNode>> = {
  rigid: <path d="M -8 2 H 8 M -6 7 L -3 2 M -1 7 L 2 2 M 4 7 L 7 2 M 0 2 V -7" />,
  revolute: <><path d={`${arc(7, 40, 340)} M 6.6 -2.4 L 6.6 2.4 L 2.2 1.6`} /><circle r="1.8" className="dot" /></>,
  slider: <path d="M -8 -2.5 H 8 M -5 -5.5 L -8 -2.5 L -5 0.5 M 5 -5.5 L 8 -2.5 L 5 0.5 M -8 5 H 8" />,
  cylindrical: <path d={`M -8 6 H 8 M -5.5 3.5 L -8 6 L -5.5 8.5 M 5.5 3.5 L 8 6 L 5.5 8.5 ${arc(5, -20, 200)} M -4.9 1.2 L -7 -1.6 M -4.9 1.2 L -2.2 -0.9`} />,
  pin_slot: <><path d="M -4 -4.5 H 4 A 4.5 4.5 0 0 1 4 4.5 H -4 A 4.5 4.5 0 0 1 -4 -4.5 Z" /><circle cx="-3.5" r="1.8" className="dot" /></>,
  planar: <path d="M -8 0 H 8 M -5.5 -2.5 L -8 0 L -5.5 2.5 M 5.5 -2.5 L 8 0 L 5.5 2.5 M 0 -8 V 8 M -2.5 -5.5 L 0 -8 L 2.5 -5.5 M -2.5 5.5 L 0 8 L 2.5 5.5" />,
  ball: <><path d={arc(7.5, 140, 400)} /><circle r="3.2" className="dot" /></>,
};

export interface Symbol {
  readonly key: string;
  readonly joint: JointRow;
  readonly at: { readonly x: number; readonly y: number };
  /** How far its travel is turned on screen, degrees. */
  readonly turn: number;
}
/** Where the joints' symbols are drawn: in every place their component stands in, with side a's part as it is carried. */
export function symbolsOf(snap: Snapshot, joints: readonly JointRow[], hidden: ReadonlySet<string>, moves: ReadonlyMap<string, Mat34> | null): Symbol[] {
  const ids = new Set((snap.state.joints ?? []).map((j) => j.id)), out: Symbol[] = [], taken: { x: number; y: number }[] = [];
  for (const j of joints) {
    if (!j.axis || hidden.has(j.joint) || !ids.has(j.joint)) continue;
    const heads = j.component === ROOT_COMPONENT ? [[]] : (snap.state.instances?.[j.component] ?? []).map((i) => i.path);
    placesOf(snap, j.component).forEach((w, k) => {
      const head = heads[k] ?? [], by = moves && j.a.path.length ? moveOf([...head, j.a.path[0]!], moves) : null, m = by ? mulMat(by, w) : w;
      const o = applyPoint(m, j.axis!.origin as Vec3), way = applyDir(m, (j.kind === "pin_slot" ? j.axis!.x : j.axis!.z) as Vec3), at = toScreen(o);
      if (!at) return;
      // Along the travel as it is seen; the others stay upright.
      const size = 1e-3 * Math.max(1, Math.hypot(...o)), to = j.kind === "slider" || j.kind === "cylindrical" || j.kind === "pin_slot" ? toScreen([o[0] + size * way[0], o[1] + size * way[1], o[2] + size * way[2]]) : null;
      const dx = to ? to.x - at.x : 0, dy = to ? to.y - at.y : 0;
      let turn = Math.hypot(dx, dy) > 1e-6 ? (Math.atan2(dy, dx) * 180) / Math.PI : 0;
      if (turn > 90) turn -= 180; else if (turn <= -90) turn += 180;
      // Joints that stand on one spot are drawn side by side.
      let x = at.x;
      while (taken.some((t) => Math.hypot(t.x - x, t.y - at.y) < 14)) x += 28;
      taken.push({ x, y: at.y });
      out.push({ key: `${j.joint}/${k}`, joint: j, at: { x, y: at.y }, turn });
    });
  }
  return out;
}

export function JointSymbols() {
  const snap = useStore((s) => s.snapshot), selection = useStore((s) => s.selection), hover = useStore((s) => s.hover), sketching = useStore((s) => s.snapshot?.state.activeSketch != null);
  const busy = useStore((s) => s.dialog !== null || s.tool !== null);
  const joints = useJoints((j) => j.joints), hidden = useJoints((j) => j.hidden), carry = usePartDrag((d) => d.carry);
  const [, tick] = useReducer((n: number) => n + 1, 0), [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null), press = useRef<{ x: number; y: number } | null>(null);
  const any = joints.length > 0;
  useEffect(() => (any ? camera.subscribe(tick) : undefined), [any]);
  if (!snap || !any || sketching) return null;
  const s = useStore.getState(), held = carry?.snap === snap ? carry : null;
  return (
    <>
      <svg className={`joint-symbols ${busy || held ? "through" : ""}`}>
        {symbolsOf(snap, joints, hidden, held?.moves ?? null).map(({ key, joint: j, at, turn }) => {
          const sel = { kind: "joint", id: j.joint } as const, selected = selection.some((x) => x.kind === "joint" && x.id === j.joint), lit = hover?.kind === "joint" && hover.id === j.joint;
          return (
            <g key={key} data-joint={j.joint} className={`joint-symbol ${j.state} ${selected ? "selected" : ""} ${lit ? "lit" : ""} ${held?.held.has(j.joint) ? "stops" : ""}`} transform={`translate(${at.x.toFixed(1)} ${at.y.toFixed(1)})`}
              // The left button is the symbol's; the others navigate from here as from anywhere, and the right one opens the menu
              // where it did not move.
              onPointerDown={(e) => { press.current = { x: e.clientX, y: e.clientY }; if (e.button === 0) e.stopPropagation(); }}
              onPointerMove={(e) => { if (!e.buttons) e.stopPropagation(); }}
              onPointerUp={(e) => {
                if (e.button !== 2 || !press.current || Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > 4) return;
                if (!selected) s.select(sel);
                setMenu({ x: e.clientX, y: e.clientY, items: [{ heading: j.name }, ...jointMenuItems(j)] });
              }}
              onPointerEnter={() => s.setHover(sel)}
              onPointerLeave={() => s.setHover(null)}
              onClick={(e) => (e.stopPropagation(), s.select(sel, e.shiftKey || e.ctrlKey || e.metaKey ? "toggle" : "replace"))}
              onDoubleClick={(e) => (e.stopPropagation(), void editJoint(j.joint))}
              onContextMenu={(e) => e.preventDefault()}>
              <title>{`${j.name}\n${jointTitle(j)}`}</title>
              <circle r="13" className="disc" />
              <g className="mark" transform={`rotate(${turn.toFixed(1)})`}>{MARKS[j.kind]}</g>
            </g>
          );
        })}
      </svg>
      {held?.note && <Note text={held.note} />}
      {menu && <Menu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </>
  );
}

/** What stops the dragged part, beside the pointer. */
function Note({ text }: { text: string }) {
  const at = useIdlePointer((p) => p.at);
  return at && <div className="joint-note" role="status" style={{ left: at.x + 16, top: at.y + 16 }}>{text}</div>;
}

/** Which joints do not hold, said until they do again or the notice is closed: an edit never moves a part by itself. */
export function JointsNotice() {
  const notice = useJoints(openNotice), dismissed = useJoints((j) => j.dismissed), solvable = useJoints((j) => j.joints.some((x) => x.state === "open")), hide = useStore((s) => s.dialog !== null || s.replay !== null || s.snapshot?.state.activeSketch != null);
  if (!notice || notice === dismissed || hide) return null;
  return (
    <div className="wheel-hint joints-notice" role="status" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <span className="wheel-hint-dot" aria-hidden="true" />
      <span className="wheel-hint-text">{notice}</span>
      {solvable && <button className="wheel-hint-btn primary" title="moves the parts so that their joints hold again" onClick={() => void solveJoints()}>Solve Joints</button>}
      <button className="wheel-hint-close" aria-label="Close" title="Close" onClick={() => useJoints.setState({ dismissed: notice })}>
        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M7 7l6 6M13 7l-6 6" /></svg>
      </button>
    </div>
  );
}
