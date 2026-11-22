// The toolbar, 92 px (ui-egui toolbar.rs:645-1029, workspace.rs): the DESIGN workspace card, the tabs (SKETCH is
// prepended and selected while a sketch is open), and the panels built from the command registry with their promoted
// buttons and a dropdown of every command in the panel. Disabled commands say why in their tooltip.

import { prefs } from "../prefs";
import { useEffect, useRef, useState } from "react";
import { disabledReason, start } from "../actions";
import { COMMAND_HELP, panelCommands, promoted, SKETCH_PANELS, SOLID_PANELS, type Command } from "../commands";
import { Icon } from "../icons/Icon";
import { endTool, TOOLS } from "../sketch/tools";
import { useStore, type Dialog } from "../store";
import { Menu, type MenuItem } from "./Menu";
import { scrollSideways } from "./scroll";

/** A button's tooltip: its name and shortcut, or why it is disabled, with its written help below (command_help.rs). */
export function tooltip(c: Command, why: string | null): string {
  const tip = why ? `${c.label}\n${why}` : c.shortcut ? `${c.label}  (${c.shortcut})` : c.label;
  const help = COMMAND_HELP[c.id];
  return help ? `${tip}\n\n${help}` : tip;
}

/** The command each dialog belongs to (every dialog kind has one). */
const DIALOG_COMMAND: Readonly<Record<Dialog["kind"], string>> = { createSketch: "sketch.create", extrude: "solid.extrude", fillet: "solid.fillet", measure: "inspect.measure", sketchPattern: "sketch.pattern.rectangular", offset: "sketch.offset", redefine: "sketch.redefine", intersect: "sketch.intersect" };

function activeCommand(): string | null {
  const s = useStore.getState();
  return s.tool ?? (s.dialog?.kind === "sketchPattern" ? s.dialog.command : s.dialog ? DIALOG_COMMAND[s.dialog.kind] : null);
}

/** The running tool or dialog's command pressed again (its toolbar button or its shortcut) closes it, as Esc does
 *  (toolbar.rs end_running_command, upstream #18071), unless Preferences › Sketch turns that off for the button
 *  ("Clicking the running tool's button ends it", ribbon_click_ends_tool) or the key ("Pressing an active tool's
 *  shortcut again closes it", shortcut_again_ends_tool): the command then starts again. Returns whether it closed
 *  anything; an edit in flight keeps its dialog. */
export function endRunningCommand(id: string, by: "button" | "key"): boolean {
  const p = prefs();
  if (!(by === "button" ? p.ribbon_click_ends_tool : p.shortcut_again_ends_tool)) return false;
  if (activeCommand() !== id) return false;
  const s = useStore.getState();
  if (s.tool === id) endTool();
  else if (!s.busy) s.openDialog(null);
  return true;
}

function Button({ c, labelled }: { c: Command; labelled: boolean }) {
  useStore((s) => s.snapshot);
  const active = useStore(() => activeCommand()) === c.id;
  const why = disabledReason(c.id);
  return (
    <button
      className={`tbbtn ${labelled ? "labelled" : ""} ${why ? "disabled" : ""} ${active ? "active" : ""}`}
      title={tooltip(c, why)}
      aria-label={c.label}
      aria-disabled={why ? true : undefined}
      aria-pressed={Object.hasOwn(TOOLS, c.id) || Object.values(DIALOG_COMMAND).includes(c.id) ? active : undefined}
      onClick={() => void (endRunningCommand(c.id, "button") || start(c.id))}
    >
      {/* Upstream passes a disabled ink whose colour is ignored, so disabled icons are not dimmed (toolbar.rs:847-848);
          NuoCAD dims them, since most commands are not ported yet and the difference must be visible. */}
      <Icon id={c.icon} size={labelled ? 24 : 26} opacity={why ? 0.4 : 1} />
      {labelled && <span className="lbl">{c.label.replace(/^(2-Point|Center Diameter|3-Point|Center to Center|Inscribed|Fit Point) /, "")}</span>}
    </button>
  );
}

function Panel({ tab, name }: { tab: string; name: string }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const label = useRef<HTMLButtonElement>(null);
  const all = panelCommands(tab, name);
  const shown = promoted(tab, name);
  const labelled = tab === "SKETCH" && name === "CREATE";
  const items: MenuItem[] =
    name === "SELECT"
      ? [
          { heading: "Selection filter" },
          { label: "Select bodies (a face picks its body)", disabled: "the selection filter is not ported to NuoCAD yet" },
          { label: "Faces", checked: true, disabled: "the selection filter is not ported to NuoCAD yet" },
          { label: "Edges", checked: true, disabled: "the selection filter is not ported to NuoCAD yet" },
        ]
      : all.length
        ? all.map((c) => {
            const why = disabledReason(c.id);
            // A drop-down row's tooltip (command_help.rs row_tip): why it is disabled, and its help when it has some.
            const tip = COMMAND_HELP[c.id] ? (why ? `${why}\n\n${COMMAND_HELP[c.id]}` : tooltip(c, null)) : undefined;
            return { label: c.label, icon: c.icon, ...(c.shortcut ? { key: c.shortcut } : {}), disabled: why, ...(tip ? { tip } : {}), run: () => void start(c.id) };
          })
        : [{ label: "Not available yet", disabled: "no command of this panel is in the port scope yet" }]; // toolbar.rs: cmds.is_empty()
  return (
    <div className={`panel ${labelled ? "sketchcreate" : ""}`}>
      <div className="buttons">
        {shown.length ? shown.map((c) => <Button key={c.id} c={c} labelled={labelled} />) : <span className="dash">—</span>}
      </div>
      <button
        ref={label}
        className={`plabel ${all.length || name === "SELECT" ? "" : "empty"} ${name === "FINISH SKETCH" ? "finish" : ""}`}
        onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          setMenu(menu ? null : { x: r.left, y: r.bottom + 2 });
        }}
      >
        {name} <span className="caret">▼</span>
      </button>
      {menu && <Menu x={menu.x} y={menu.y} items={items} anchor={label.current} onClose={() => setMenu(null)} />}
    </div>
  );
}

export function Toolbar() {
  const tab = useStore((s) => s.tab);
  const sketching = useStore((s) => s.snapshot?.state.activeSketch != null);
  const [shown, setShown] = useState<"SOLID" | "SKETCH" | null>(null);
  // Every command that opens or closes a sketch selects its tab again (ui-egui lib.rs:754-759).
  useEffect(() => setShown(null), [tab]);
  const current = shown === "SKETCH" && !sketching ? "SOLID" : (shown ?? tab);
  const panels = current === "SKETCH" ? SKETCH_PANELS : SOLID_PANELS;
  return (
    <div className="toolbar">
      <div className="workspace" title="Change workspace (only DESIGN is in the port scope)">
        <Icon id="ws_design" size={26} />
        <span className="name">DESIGN ▾</span>
        <span className="sub">workspace</span>
      </div>
      <div className="tbtabs">
        {sketching && (
          <button className={`tbtab sketch ${current === "SKETCH" ? "active" : ""}`} onClick={() => setShown("SKETCH")}>
            SKETCH
          </button>
        )}
        <button className={`tbtab ${current === "SOLID" ? "active" : ""}`} onClick={() => setShown("SOLID")}>
          SOLID
        </button>
      </div>
      {/* Narrower than its panels the strip scrolls sideways, by the wheel too (upstream collapses panels: TODOS.md). */}
      <div className="panels" key={current} onWheel={scrollSideways}>
        {panels.map((p) => (
          <Panel key={p} tab={current} name={p} />
        ))}
      </div>
    </div>
  );
}
