// The timeline, 40 px at the bottom (ui-egui timeline.rs:251-508): four playback buttons, the features as 28 px icon
// buttons with their states, and the history marker. Double-click edits a feature in its dialog (an amend), right-click
// opens its menu; Delete retracts the selected feature. While a dialog takes bodies, a click puts the whole step there. A plain vertical wheel scrolls the strip sideways (upstream #3356).

import { useEffect, useState } from "react";
import { Button } from "../components/ui/button.js";
import { Icon } from "../icons/Icon";
import { editingStep, onDesignLeft, useStore } from "../store";
import { pickedSteps, pickStep } from "../dialogs/bodyPicks";
import { editFeature } from "./Browser";
import { featureList, type FeatureItem } from "./features";
import { exportSketchDxf } from "../dxfExport";
import { Menu, type MenuItem } from "./Menu";
import { resetToolPending } from "../sketch/tools";
import { openRedefine } from "../actions";
import { deletePlane, planeById } from "../planeActions";
import { pickFeature } from "../dialogs/featurePicks";
import { scrollSideways } from "./scroll";
import { SHOW_UNPORTED, unported } from "../unported";

function Play({ glyph, title }: { glyph: "first" | "back" | "forward" | "last"; title: string }) {
  // Bars and triangles in the icon ink (assets/icons/ui/source/glyphs.rs:5-23).
  const tri = (dir: 1 | -1, x: number) => (dir === 1 ? `M${x} 6 L${x + 6} 11 L${x} 16 Z` : `M${x + 6} 6 L${x} 11 L${x + 6} 16 Z`);
  return (
    <Button
      variant="unstyled"
      size="unstyled"
      className="play unported"
      aria-label={title}
      aria-disabled="true"
      title={`${title}\n${unported().rollHistory}`}
      onClick={() => useStore.getState().say(`${title}: ${unported().rollHistory}`)}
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
  const s = useStore.getState();

  const menuItems = (f: FeatureItem): MenuItem[] => [
    { label: f.command === "sketch.create" ? "Edit Sketch" : "Edit Feature", run: () => void editFeature(f.step) },
    ...(f.command === "sketch.create" ? [{ label: "Redefine Sketch Plane", icon: "plane", run: () => openRedefine(f.step) } as MenuItem] : []),
    ...(f.command === "sketch.create" ? [{ label: "Export DXF…", run: () => void exportSketchDxf(f.step, f.name) } as MenuItem] : []),
    ...(SHOW_UNPORTED
      ? [
          { label: "Rename", unported: unported().renameFeature },
          { label: "Suppress Features", unported: unported().suppressFeatures },
          { label: "Roll History Marker Here", unported: unported().rollHistory },
        ]
      : []),
    "sep",
    ...(f.error ? [{ label: "Copy Error Message", run: () => void navigator.clipboard.writeText(f.error ?? "") } as MenuItem] : []),
    { label: "Delete", key: "Del", run: () => (resetToolPending(), void (planeById(f.step) ? deletePlane(f.step) : s.mutate({ op: "retract", stepId: f.step }, `delete ${f.name}`))) },
  ];

  return (
    <div className="timeline">
      {SHOW_UNPORTED && (
        <>
          <Play glyph="first" title="Roll back to the start" />
          <Play glyph="back" title="Step back one feature" />
          <Play glyph="forward" title="Step forward one feature" />
          <Play glyph="last" title="Play to the end" />
        </>
      )}
      <div className="strip" onWheel={scrollSideways}>
        {features.map((f) => {
          const broken = f.status === "failed" || f.status === "conflict" || f.status === "skipped";
          const selected = inField.has(f.step) || selection.some((x) => x.kind === "feature" && x.step === f.step) || picked.has(f.step);
          // The one open for editing is marked strongly, and once it closes the last one edited finely (upstream #33061).
          const edited = editing === f.step ? "editing" : editing === null && lastEdited === f.step ? "recent" : "";
          return (
            <Button key={f.step}
              variant="unstyled"
              size="unstyled"
              className={`tlitem ${selected ? "selected" : ""} ${edited} ${broken ? "error" : ""}`}
              aria-current={edited === "editing" ? "step" : undefined}
              title={tip(f)}
              onClick={(e) => pickFeature(f.step, e.ctrlKey || e.metaKey) || pickStep(f.step) || s.select({ kind: "feature", step: f.step }, e.ctrlKey || e.metaKey ? "toggle" : "replace")}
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
          );
        })}
        {SHOW_UNPORTED && (
          <div
            className="tlmarker unported"
            aria-disabled="true"
            title={`History marker\n${unported().rollHistory}`}
            onClick={() => s.say(`History marker: ${unported().rollHistory}`)}
          />
        )}
      </div>
      {menu && <Menu x={menu.x} y={menu.y} items={menuItems(menu.f)} onClose={() => setMenu(null)} />}
    </div>
  );
}
