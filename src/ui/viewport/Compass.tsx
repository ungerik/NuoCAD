// The axis compass at the top right ("signed axes", the default navigator; ui-egui viewport.rs:3429-3539, icons
// navigation.rs:144-163): 116 × 116 px, six tips 38 px from the centre drawn back to front, filled r 11 circles, a 2 px
// line for positive and 1 px for negative axes, tips pointing away dimmed to 55%; clicking a tip looks from that axis
// (again: from the opposite side); the home button sits at (cx−44, cy−44).

import { useEffect, useState } from "react";
import { House } from "lucide-react";
import { PALETTE } from "../../view/palette.js";
import { axes, camera as defaultCamera, dot, HOME, turnedTo, type CameraController, type OrbitCamera, type V3 } from "./camera";

const TIPS: { label: string; d: V3; color: string }[] = [
  { label: "X", d: [1, 0, 0], color: PALETTE.axis_x },
  { label: "-X", d: [-1, 0, 0], color: PALETTE.axis_x },
  { label: "Y", d: [0, 1, 0], color: PALETTE.axis_y },
  { label: "-Y", d: [0, -1, 0], color: PALETTE.axis_y },
  { label: "Z", d: [0, 0, 1], color: PALETTE.axis_z },
  { label: "-Z", d: [0, 0, -1], color: PALETTE.axis_z },
];

/** `home`: the camera turned to what Home is here (of the open design, designViews.ts). */
export function Compass({ controller = defaultCamera, home = (c) => ({ ...c, ...HOME }) }: { readonly controller?: CameraController; readonly home?: (c: OrbitCamera) => OrbitCamera } = {}) {
  const [, setTick] = useState(0);
  const [hover, setHover] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  useEffect(() => controller.subscribe(() => setTick((t) => t + 1)), [controller]);
  const c = controller.get();
  const { right, up, back } = axes(c);
  const cx = 58, cy = 58;
  const tips = TIPS.map((t) => ({ ...t, x: cx + dot(t.d, right) * 38, y: cy - dot(t.d, up) * 38, depth: dot(t.d, back) })).sort((a, b) => a.depth - b.depth);
  const look = (d: V3) => {
    const cur = controller.get();
    const already = dot(axes(cur).back, d) > 0.999;
    const target = already ? ([-d[0], -d[1], -d[2]] as V3) : d;
    // The shortest turn, squared to the axes (view_navigation.rs direction, camera.rs turned_to): an upright view stays
    // upright, a rolled one keeps how its screen is turned.
    controller.animateTo(turnedTo(cur, target, true));
  };
  return (
    <div className="compass" onPointerEnter={() => setOver(true)} onPointerLeave={() => (setOver(false), setHover(null))} onPointerDown={(e) => e.stopPropagation()}>
      <svg width="116" height="116">
        {over && <circle cx={cx} cy={cy} r={55} fill="var(--overlay)" />}
        {tips.map((t) => {
          const neg = t.label.startsWith("-");
          const lit = hover === t.label;
          const op = t.depth < -0.01 ? 0.55 : 1;
          return (
            <g key={t.label} opacity={op} style={{ cursor: "pointer" }} onPointerEnter={() => setHover(t.label)} onClick={() => look(t.d)}>
              <line x1={cx} y1={cy} x2={t.x} y2={t.y} stroke={t.color} strokeWidth={neg ? 1 : 2} />
              <circle cx={t.x} cy={t.y} r={11} fill={lit ? "var(--accent_soft)" : "var(--overlay)"} stroke={lit ? "var(--accent)" : t.color} strokeWidth={lit ? 2 : 1} />
              <text x={t.x} y={t.y + 4} textAnchor="middle" fontSize="11" fill={t.color} style={{ userSelect: "none" }}>
                {t.label}
              </text>
            </g>
          );
        })}
      </svg>
      <button
        type="button"
        title="Home"
        onClick={() => controller.animateTo(home(controller.get()))}
        style={{ position: "absolute", left: cx - 44 - 9, top: cy - 44 - 9, width: 18, height: 18, padding: 0, border: "none", borderRadius: 3, background: "var(--overlay)", display: "flex" }}
      >
        <House size={16} aria-hidden />
      </button>
    </div>
  );
}
