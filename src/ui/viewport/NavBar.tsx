// The bottom-centre navigation bar (ui-egui viewport.rs:3580-3672 at e9b1a077, the bar NuoCAD's shell keeps until the
// shell redesign): orbit, spin, pan, zoom, fit, look at, home, perspective, visual style and settings. Orbit, pan and
// zoom are sticky modes for the left button. Perspective, the style menu and the View menu the settings button opens
// behave as upstream's at 578451de (navigation_bar_view.rs; navMenus.ts).

import { useEffect, useState } from "react";
import { create } from "zustand";
import { Button } from "../components/ui/button.js";
import { Icon } from "../icons/Icon";
import { Menu } from "../shell/Menu";
import { SHOW_UNPORTED, unported } from "../unported";
import { useStore } from "../store";
import { camera } from "./camera";
import { designHome } from "./designViews";
import { displayMenuItems, PROJECTION_LOCKED, styleMenuItems, styleTip, toggleProjection } from "./navMenus";
import { MODE_ICON, modeTip, selectionMenuItems, useSelectionMenu } from "./selectMode";
import { useViewSettings } from "./viewSettings";

export type StickyMode = "orbit" | "pan" | "zoom" | null;

/** The nav bar's sticky mode: Esc ends it before anything else (keys.ts, upstream #4233). */
export const useNavMode = create<{ mode: StickyMode }>()(() => ({ mode: null }));

type OpenMenu = { readonly which: "style" | "display" | "select"; readonly anchor: HTMLElement };

export function NavBar({ mode, setMode }: { mode: StickyMode; setMode: (m: StickyMode) => void }) {
  const s = useStore.getState();
  const settings = useViewSettings();
  const picks = useSelectionMenu();
  const sketchOpen = useStore((st) => st.snapshot?.state.activeSketch != null);
  useStore((st) => st.hiddenGrid); // the Display menu's Grid shows the open sketch's
  // The projection the view is drawn with (lib.rs perspective_view): the button is lit by it, not by the setting.
  const drawnPerspective = useSyncedPerspective();
  const [open, setOpen] = useState<OpenMenu | null>(null);
  const toggle = (m: StickyMode) => setMode(mode === m ? null : m);
  const toggleMenu = (which: OpenMenu["which"], anchor: HTMLElement) => setOpen(open?.which === which ? null : { which, anchor });
  const btn = (icon: string, title: string, run: ((el: HTMLElement) => void) | null, opts: { active?: boolean; disabled?: string | null; opens?: OpenMenu["which"]; unported?: boolean } = {}) => (
    <Button
      key={icon}
      variant="unstyled"
      size="unstyled"
      {...(opts.opens ? { "aria-haspopup": "menu", "aria-expanded": open?.which === opts.opens } : {})}
      className={`${opts.active ? "active" : ""} ${opts.unported ? "unported" : ""}`.trim()}
      title={opts.disabled ?? (run ? title : `${title}\n${unported().control}`)}
      aria-label={title}
      aria-disabled={Boolean(opts.disabled) || !run}
      onClick={run && !opts.disabled ? (e) => run(e.currentTarget) : opts.unported ? () => s.say(`${title}: ${unported().control}`) : undefined}
    >
      <Icon id={icon} size={18} opacity={run && !opts.disabled ? 1 : 0.45} />
    </Button>
  );
  const menuAt = (anchor: HTMLElement, width: number) => {
    const r = anchor.getBoundingClientRect();
    // Above the bar, its bottom 6 px over it and its right edge at the button's (the View menu's pivot, viewport.rs
    // view_menu): the Menu opens upward from there, so it never covers the bar.
    return { x: Math.max(4, r.right - width), y: r.top - 6 };
  };
  return (
    <>
      <div className="navbar" onPointerDown={(e) => e.stopPropagation()}>
        {btn("orbit", "Orbit (left drag)", () => toggle("orbit"), { active: mode === "orbit" })}
        {SHOW_UNPORTED && btn("spin", "Continuous orbit", null, { unported: true })}
        {btn("pan", "Pan (left drag)", () => toggle("pan"), { active: mode === "pan" })}
        {btn("zoom", "Zoom (left drag)", () => toggle("zoom"), { active: mode === "zoom" })}
        {btn("fit", "Fit (F6)", () => s.requestFit())}
        {btn("lookat", "Look At the open sketch", () => s.requestLookAtSketch())}
        {btn("home", "Home view", () => camera.animateTo(designHome(camera.get())))}
        {btn("perspective", "Perspective / orthographic", () => toggleProjection(settings, sketchOpen), { active: drawnPerspective, disabled: sketchOpen ? PROJECTION_LOCKED : null })}
        {btn(MODE_ICON[picks.mode], modeTip(picks), (el) => toggleMenu("select", el), { active: open?.which === "select" || picks.mode !== "faces" || picks.off.size > 0, opens: "select" })}
        {btn("style", styleTip(settings), (el) => toggleMenu("style", el), { active: open?.which === "style", opens: "style" })}
        {btn("nav_settings", SHOW_UNPORTED ? "Display: graphics, grid, ground shadow, projection" : "Display: grid, projection", (el) => toggleMenu("display", el), { active: open?.which === "display", opens: "display" })}
      </div>
      {/* Beside the bar, not in it: the bar's transform would place a fixed menu against the bar, not the window. */}
      {open && (
        <Menu
          {...menuAt(open.anchor, open.which === "display" ? 300 : 200)}
          anchors={[open.anchor]}
          above
          items={open.which === "select" ? selectionMenuItems(picks) : open.which === "style" ? styleMenuItems(settings) : displayMenuItems(settings, sketchOpen)}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}

/** Whether the camera is drawn in perspective now, re-rendering when that changes (an orbit off a standard view in the
 *  "ortho on faces" mode changes it without a setting changing). */
function useSyncedPerspective(): boolean {
  const [perspective, setPerspective] = useState(() => camera.get().perspective);
  useEffect(() => {
    setPerspective(camera.get().perspective);
    return camera.subscribe(() => setPerspective(camera.get().perspective));
  }, []);
  return perspective;
}
