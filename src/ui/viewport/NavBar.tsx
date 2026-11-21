// The bottom-centre navigation bar (ui-egui viewport.rs:3580-3672): orbit, spin, pan, zoom, fit, look at, home,
// perspective, visual style and settings. Orbit, pan and zoom are sticky modes for the left button.

import { create } from "zustand";
import { Icon } from "../icons/Icon";
import { useStore } from "../store";
import { camera, HOME } from "./camera";

export type StickyMode = "orbit" | "pan" | "zoom" | null;

/** The nav bar's sticky mode: Esc ends it before anything else (keys.ts, upstream #4233). */
export const useNavMode = create<{ mode: StickyMode }>()(() => ({ mode: null }));

const NOT_YET = "not ported to NuoCAD yet";

export function NavBar({ mode, setMode }: { mode: StickyMode; setMode: (m: StickyMode) => void }) {
  const s = useStore.getState();
  const toggle = (m: StickyMode) => setMode(mode === m ? null : m);
  const btn = (icon: string, title: string, run: (() => void) | null, active = false) => (
    <button key={icon} className={active ? "active" : ""} title={run ? title : `${title}\n${NOT_YET}`} onClick={run ?? undefined} style={run ? undefined : { opacity: 0.45 }}>
      <Icon id={icon} size={18} />
    </button>
  );
  return (
    <div className="navbar" onPointerDown={(e) => e.stopPropagation()}>
      {btn("orbit", "Orbit (left drag)", () => toggle("orbit"), mode === "orbit")}
      {btn("spin", "Continuous orbit", null)}
      {btn("pan", "Pan (left drag)", () => toggle("pan"), mode === "pan")}
      {btn("zoom", "Zoom (left drag)", () => toggle("zoom"), mode === "zoom")}
      {btn("fit", "Fit (F6)", () => s.requestFit())}
      {btn("lookat", "Look At the open sketch", () => s.requestLookAtSketch())}
      {btn("home", "Home view", () => camera.animateTo({ ...camera.get(), ...HOME }))}
      {btn("perspective", "Perspective", null)}
      {btn("style", "Visual style", null)}
      {btn("nav_settings", "Display settings", null)}
    </div>
  );
}
