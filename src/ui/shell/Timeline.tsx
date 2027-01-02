// The timeline, 40 px at the bottom (ui-egui timeline.rs:251-508): four playback buttons, the features as 28 px icon
// buttons with their states, and the history marker. Double-click edits a feature in its dialog (an amend), right-click
// opens its menu. What is behind the marker is faded, and the buttons and a drag of the marker roll the history (historyMarker.ts). Delete retracts the selected feature. While a dialog takes bodies, a click puts the whole step there. A plain vertical wheel scrolls the strip sideways (upstream #3356).

import { Fragment, useEffect, useRef, useState } from "react";
import { Button } from "../components/ui/button.js";
import { Icon } from "../icons/Icon";
import { editingStep, onDesignLeft, useStore } from "../store";
import { pickedSteps, pickStep } from "../dialogs/bodyPicks";
import { editFeature } from "./Browser";
import { featureList, type FeatureItem } from "./features";
import { featureMenuItems } from "./itemMenus";
import { Menu } from "./Menu";
import { pickFeature } from "../dialogs/featurePicks";
import { showFeatureDims } from "../viewport/featureDims";
import { scrollSideways } from "./scroll";
import { markerHeld, markerSlot, moveMarker, rollToSlot, type MarkerMove } from "./historyMarker";

function Play({ glyph, title, move, off }: { glyph: "first" | "back" | "forward" | "last"; title: string; move: MarkerMove; off: string | null }) {
  // Bars and triangles in the icon ink (assets/icons/ui/source/glyphs.rs:5-23).
  const tri = (dir: 1 | -1, x: number) => (dir === 1 ? `M${x} 6 L${x + 6} 11 L${x} 16 Z` : `M${x + 6} 6 L${x} 11 L${x + 6} 16 Z`);
  return (
    <Button
      variant="unstyled"
      size="unstyled"
      className="play"
      aria-label={title}
      disabled={off !== null}
      title={off === null ? title : `${title}\n${off}`}
      onClick={() => void moveMarker(move)}
    >
      <svg width="22" height="22" viewBox="0 0 22 22" fill="currentColor">
        {glyph === "first" && <><rect x="6" y="6" width="1.6" height="10" /><path d={tri(-1, 8.5)} /></>}
        {glyph === "back" && <path d={tri(-1, 8)} />}
        {glyph === "forward" && <path d={tri(1, 8)} />}
        {glyph === "last" && <><path d={tri(1, 7.5)} /><rect x="14.4" y="6" width="1.6" height="10" /></>}
      </svg>
    </Button>
  );
}

function tip(f: FeatureItem): string {
  const lines = [`${f.name}  (${f.command})`];
  if (f.rolledBack) lines.push("Behind the history marker: left out until the history is rolled forward");
  if (f.suppressed) lines.push("Suppressed: left out of what is built");
  if (f.error) lines.push(`Error: ${f.error}`);
  if (f.intent) lines.push(`Intent: ${f.intent}`);
  lines.push("Double-click to edit · right-click for more");
  return lines.join("\n");
}

export function Timeline() {
  const snap = useStore((s) => s.snapshot);
  const selection = useStore((s) => s.selection);
  const editing = useStore(editingStep);
  const lastEdited = useStore((s) => s.lastEdited);
  const dialog = useStore((s) => s.dialog);
  const picked = new Set(dialog?.kind === "solidPattern" && dialog.objects === "features" ? dialog.features.map((f) => f.step) : []);
  // The steps in the open dialog's body field: their items show as selected.
  const inField = new Set(pickedSteps(dialog));
  const [menu, setMenu] = useState<{ x: number; y: number; f: FeatureItem } | null>(null);
  useEffect(() => onDesignLeft(() => setMenu(null)), []);
  const features = snap ? featureList(snap) : [];
  const strip = useRef<HTMLDivElement>(null);
  // Where the marker is dragged to: the history rolls when it is let go, so that a drag is one undo step.
  const [drag, setDrag] = useState<number | null>(null);
  useEffect(() => onDesignLeft(() => setDrag(null)), []);
  const slot = markerSlot(features), held = markerHeld(snap), shown = Math.min(drag ?? slot, features.length);
  const atStart = "The history is at its start", atEnd = snap?.state.rolledBack ? null : "The history is at its end";
  const slotAt = (x: number) => [...strip.current!.querySelectorAll(".tlitem")].filter((el) => { const r = el.getBoundingClientRect(); return r.left + r.width / 2 < x; }).length;
  const marker = features.length > 0 && (
    <div
      className={`tlmarker ${held ? "held" : ""} ${drag !== null ? "dragging" : ""}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="History marker"
      title={`History marker\n${held ?? "Drag it to roll the history back or forward: new features go in at it"}`}
      onPointerDown={(e) => {
        if (held || e.button !== 0) return;
        e.preventDefault();
        setDrag(slot);
      }}
    />
  );
  // The marker moves to another place in the strip while it is dragged, so the window follows the pointer, not the marker.
  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const move = (e: PointerEvent) => setDrag(slotAt(e.clientX));
    const up = (e: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      const to = slotAt(e.clientX), items = featureList(useStore.getState().snapshot!);
      if (to === markerSlot(items)) return setDrag(null);
      void rollToSlot(items, to).finally(() => setDrag(null));
    };
    const stop = () => setDrag(null), key = (e: KeyboardEvent) => e.key === "Escape" && (e.stopPropagation(), stop());
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
    window.addEventListener("pointercancel", stop);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("keydown", key, true);
    };
  }, [dragging]);
  const s = useStore.getState();
  const selectStep = (step: string, toggle: boolean) => {
    s.select({ kind: "feature", step }, toggle ? "toggle" : "replace");
    if (!toggle) showFeatureDims({ kind: "feature", step });
  };

  return (
    <div className="timeline">
      <Play glyph="first" title="Roll back to the start" move="timeline.roll_to_start" off={held ?? (slot === 0 ? atStart : null)} />
      <Play glyph="back" title="Step back one feature" move="timeline.step_back" off={held ?? (slot === 0 ? atStart : null)} />
      <Play glyph="forward" title="Step forward one feature" move="timeline.step_forward" off={held ?? atEnd} />
      <Play glyph="last" title="Roll forward to the end" move="timeline.roll_to_end" off={held ?? atEnd} />
      <div className="strip" ref={strip} onWheel={scrollSideways}>
        {features.map((f, i) => {
          const broken = f.status === "failed" || f.status === "conflict" || f.status === "skipped";
          const selected = inField.has(f.step) || selection.some((x) => x.kind === "feature" && x.step === f.step) || picked.has(f.step);
          // The one open for editing is marked strongly, and once it closes the last one edited finely (upstream #33061).
          const edited = editing === f.step ? "editing" : editing === null && lastEdited === f.step ? "recent" : "";
          return (
            <Fragment key={f.step}>
            {i === shown && marker}
            <Button
              variant="unstyled"
              size="unstyled"
              className={`tlitem ${selected ? "selected" : ""} ${edited} ${broken ? "error" : ""} ${f.suppressed ? "suppressed" : ""} ${i >= shown ? "rolled-back" : ""}`}
              aria-current={edited === "editing" ? "step" : undefined}
              title={tip(f)}
              onClick={(e) => pickFeature(f.step, e.ctrlKey || e.metaKey) || pickStep(f.step) || selectStep(f.step, e.ctrlKey || e.metaKey)}
              onDoubleClick={() => void editFeature(f.step)}
              onContextMenu={(e) => {
                e.preventDefault();
                s.select({ kind: "feature", step: f.step });
                setMenu({ x: e.clientX, y: e.clientY, f });
              }}
            >
              <Icon id={f.icon} size={20} />
              {broken && <span className="badge" />}
            </Button>
            </Fragment>
          );
        })}
        {shown === features.length && marker}
      </div>
      {menu && <Menu x={menu.x} y={menu.y} items={featureMenuItems(menu.f)} onClose={() => setMenu(null)} />}
    </div>
  );
}
