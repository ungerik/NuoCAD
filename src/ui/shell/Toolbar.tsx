// The toolbar, 92 px (ui-egui toolbar.rs:645-1029, workspace.rs): the DESIGN workspace card, the tabs (SKETCH is
// prepended and selected while a sketch is open), and the panels built from the command registry with their promoted
// buttons and a dropdown of every command in the panel. Disabled commands say why in their tooltip. In a window too
// narrow for every button the panels shrink as upstream's do (toolbarFit.ts): Sketch > Create's labels go, panels hand
// buttons to their drop-down and collapse to one button, and the last panels go into a "»" menu.

import { prefs } from "../prefs";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AUTO_COMMANDS, DATUM_COMMANDS } from "../../ops/construct";
import { PRIMITIVES } from "../../ops/primitives";
import { disabledReason, start } from "../actions";
import { COMMAND_HELP, IMPLEMENTED, panelCommands, promoted, SKETCH_PANELS, SOLID_PANELS, type Command } from "../commands";
import { Button as UiButton } from "../components/ui/button.js";
import { Icon } from "../icons/Icon";
import { isPlaneDialog } from "../dialogs/planes";
import { endTool, TOOLS } from "../sketch/tools";
import { useStore, type Dialog } from "../store";
import { MODE_ICON, modeTip, selectionMenuItems, useSelectionMenu } from "../viewport/selectMode";
import { Menu, type MenuItem } from "./Menu";
import { SHOW_UNPORTED, unported } from "../unported";
import { fit, PANELS_LEFT, PANELS_RIGHT_MARGIN, planLabels, planWidth, type Plan } from "./toolbarFit";

/** A button's tooltip: its name and shortcut, or why it is disabled, with its written help below (command_help.rs). */
export function tooltip(c: Command, why: string | null): string {
  const tip = why ? `${c.label}\n${why}` : c.shortcut ? `${c.label}  (${c.shortcut})` : c.label;
  const help = COMMAND_HELP[c.id];
  return help ? `${tip}\n\n${help}` : tip;
}

/** The command each dialog belongs to (every dialog kind has one). */
const DIALOG_COMMAND: Readonly<Record<Dialog["kind"], string>> = {
  createSketch: "sketch.create",
  extrude: "solid.extrude",
  fillet: "solid.fillet",
  chamfer: "solid.chamfer",
  shell: "solid.shell",
  splitBody: "solid.split_body",
  combine: "solid.combine",
  emboss: "solid.emboss",
  engrave: "solid.engrave",
  pipe: "solid.pipe",
  sweep: "solid.sweep",
  coil: "solid.coil",
  // Its own command: activeCommand reads it from the dialog.
  primitive: "solid.box",
  // Its own command too: solid.rib or solid.web.
  rib: "solid.rib",
  thread: "solid.thread",
  hole: "solid.hole",
  measure: "inspect.measure",
  section: "inspect.section",
  sketchPattern: "sketch.pattern.rectangular",
  sketchMove: "sketch.move",
  offset: "sketch.offset",
  redefine: "sketch.redefine",
  intersect: "sketch.intersect",
  insertSvg: "sketch.insert_svg",
  insertCanvas: "canvas.insert",
  editCanvas: "canvas.edit",
  calibrateCanvas: "canvas.calibrate",
  straightenCanvas: "canvas.straighten",
  traceCanvas: "canvas.to_sketch",
  saveMesh: "file.save_mesh",
  insertMesh: "file.insert_mesh",
  interference: "inspect.interference",
  compareBodies: "inspect.compare",
  compareDesigns: "inspect.compare_designs",
  moveOccurrence: "occurrence.move",
  joint: "joint.create",
  rigidGroup: "joint.rigid_group",
  driveJoint: "joint.solve",
  capturePosition: "component.capture_position",
  moveBodies: "solid.move",
  mirrorBodies: "solid.mirror",
  // Its own command: activeCommand reads it from the dialog.
  solidPattern: "solid.pattern.rectangular",
  appearance: "appearance.assign",
  material: "material.assign",
  centerOfMass: "inspect.center_of_mass",
  updateLinks: "component.update_links",
  offsetPlane: "construct.plane.offset",
  anglePlane: "construct.plane.at_angle",
  // Its own command: activeCommand reads it from the dialog.
  datum: "construct.plane",
};

/** The commands whose button a dialog presses: every dialog kind's, Insert DXF's (Insert SVG's dialog with a DXF) and
 *  Decal's (Insert Canvas's card placing a decal). */
const DIALOG_COMMANDS: ReadonlySet<string> = new Set([...Object.values(DIALOG_COMMAND), ...PRIMITIVES, ...AUTO_COMMANDS, ...DATUM_COMMANDS, "solid.pattern.circular", "sketch.insert_dxf", "canvas.decal"]);

function activeCommand(): string | null {
  const s = useStore.getState();
  if (s.tool) return s.tool;
  const d = s.dialog;
  // Plane, Axis and Point stay pressed whichever way their Type row builds.
  if (isPlaneDialog(d) && d.tool) return d.tool;
  if (d?.kind === "datum" || d?.kind === "sketchPattern" || d?.kind === "solidPattern" || d?.kind === "primitive" || d?.kind === "rib") return d.command;
  if (d?.kind === "insertSvg" && d.format === "dxf") return "sketch.insert_dxf";
  if (d?.kind === "insertCanvas" && d.decal) return "canvas.decal";
  return d ? DIALOG_COMMAND[d.kind] : null;
}

/** The running tool or dialog's command pressed again (its toolbar button or its shortcut) closes it, as Esc does
 *  (toolbar.rs end_running_command, upstream #18071), unless Preferences › Sketch turns that off for the button
 *  ("Clicking the running tool's button ends it", ribbon_click_ends_tool) or the key ("Pressing an active tool's
 *  shortcut again closes it", shortcut_again_ends_tool): the command then starts again. Returns whether it closed
 *  anything; an edit in flight keeps its dialog. */
export function endRunningCommand(id: string, by: "button" | "key"): boolean {
  const p = prefs();
  if (!(by === "button" ? p.ribbon_click_ends_tool : p.shortcut_again_ends_tool)) return false;
  const s = useStore.getState();
  // The Design Properties window, a window beside the command dialog, closes as a running command does (toolbar.rs
  // design properties' `close`).
  if (id === "document.metadata" && s.properties) {
    if (!s.busy) s.openProperties(null); // an applied change in flight keeps its window, as a dialog's does
    return true;
  }
  // So does the Parameters window (toolbar.rs OpenWindow for parameters.change: params_dialog::close).
  if (id === "parameters.change" && s.parameters) {
    if (!s.busy) s.openParameters(null);
    return true;
  }
  if (activeCommand() !== id) return false;
  if (s.tool === id) endTool();
  else if (!s.busy) s.cancelDialog();
  return true;
}

function Button({ c, labelled, stride }: { c: Command; labelled: boolean; stride: number }) {
  useStore((s) => s.snapshot);
  const active = useStore(() => activeCommand()) === c.id;
  const why = disabledReason(c.id);
  const isUnported = SHOW_UNPORTED && !IMPLEMENTED.has(c.id);
  return (
    <UiButton
      variant="unstyled"
      size="unstyled"
      className={`tbbtn ${labelled ? "labelled" : ""} ${why ? "disabled" : ""} ${isUnported ? "unported" : ""} ${active ? "active" : ""}`}
      style={{ width: stride - 2 }}
      title={tooltip(c, why)}
      aria-label={c.label}
      aria-disabled={why ? true : undefined}
      aria-pressed={Object.hasOwn(TOOLS, c.id) || DIALOG_COMMANDS.has(c.id) ? active : undefined}
      onClick={() => void (endRunningCommand(c.id, "button") || start(c.id))}
    >
      {/* Upstream passes a disabled ink whose colour is ignored, so disabled icons are not dimmed (toolbar.rs:847-848);
          NuoCAD dims them, since most commands are not ported yet and the difference must be visible. */}
      <Icon id={c.icon} size={labelled ? 24 : 26} opacity={why ? 0.4 : 1} />
      {labelled && <span className="lbl" style={{ maxWidth: stride - 6 }}>{c.label.replace(/^(2-Point|Center Diameter|3-Point|Center to Center|Inscribed|Fit Point) /, "")}</span>}
    </UiButton>
  );
}

/** A panel's drop-down rows: every command of the panel (the buttons it shows too), or the selection mode and the pick filters. */
function panelItems(tab: string, name: string): MenuItem[] {
  const all = panelCommands(tab, name);
  return name === "SELECT"
      ? selectionMenuItems()
      : all.length
        ? all.map((c) => {
            const why = disabledReason(c.id);
            const isUnported = SHOW_UNPORTED && !IMPLEMENTED.has(c.id);
            // A drop-down row's tooltip (command_help.rs row_tip): why it is disabled, and its help when it has some.
            const tip = COMMAND_HELP[c.id] ? (why ? `${why}\n\n${COMMAND_HELP[c.id]}` : tooltip(c, null)) : undefined;
            return { label: c.label, icon: c.icon, ...(c.shortcut ? { key: c.shortcut } : {}), ...(isUnported ? { unported: why ?? unported().command } : { disabled: why }), ...(tip ? { tip } : {}), run: () => void start(c.id) };
          })
        : SHOW_UNPORTED
          ? [{ label: "Not available yet", unported: "no command of this panel is in the port scope yet" }] // toolbar.rs: cmds.is_empty()
          : [];
}

function Panel({ tab, name, plan }: { tab: string; name: string; plan: Plan }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const label = useRef<HTMLButtonElement>(null);
  const fold = useRef<HTMLButtonElement>(null);
  const all = panelCommands(tab, name);
  const promotedAll = promoted(tab, name);
  const shown = promotedAll.slice(0, plan.shown);
  const collapsed = plan.fit === "collapsed";
  // Sketch > Create's buttons carry their label while there is room for one.
  const labelled = tab === "SKETCH" && name === "CREATE" && planLabels(plan);
  const picks = useSelectionMenu(); // the SELECT panel's menu and button show it
  const select = name === "SELECT";
  const enabled = all.length > 0 || select;
  const isUnportedPanel = SHOW_UNPORTED && !select && all.every((c) => !IMPLEMENTED.has(c.id));
  const unportedPanelReason = isUnportedPanel ? unported().control : undefined;
  // Both the label and a collapsed panel's button open the drop-down below the label; either closes it again.
  const toggle = () => {
    const r = label.current!.getBoundingClientRect();
    setMenu(menu ? null : { x: r.left, y: r.bottom + 2 });
  };
  const count = Math.max(promotedAll.length, all.length);
  const first = promotedAll[0] ?? all[0];
  const opens = { "aria-haspopup": "menu", "aria-expanded": menu !== null } as const;
  return (
    <div className={`panel ${labelled ? "sketchcreate" : ""} ${collapsed ? "collapsed" : ""} ${isUnportedPanel ? "unported" : ""}`} style={{ width: planWidth(plan) }}>
      <div className="buttons">
        {select ? (
          <UiButton ref={fold} variant="unstyled" size="unstyled" className="tbbtn" title={modeTip(picks)} aria-label="Selection mode" {...opens} onClick={toggle}>
            <Icon id={MODE_ICON[picks.mode]} size={26} />
          </UiButton>
        ) : collapsed ? (
          // One button: the panel's first command's icon over a caret; it opens the drop-down of every command.
          <UiButton ref={fold} variant="unstyled" size="unstyled" className="tbbtn fold" title={unportedPanelReason ? `${name} (${count})\n${unportedPanelReason}` : `${name} (${count})`} aria-label={`${name} (${count})`} {...(enabled ? opens : {})} onClick={() => enabled && toggle()}>
            {first && <Icon id={first.icon} size={26} />}
            <span className="caret" aria-hidden="true">▼</span>
          </UiButton>
        ) : shown.length ? (
          shown.map((c) => <Button key={c.id} c={c} labelled={labelled} stride={plan.stride} />)
        ) : (
          <button type="button" className="dash" aria-disabled={Boolean(unportedPanelReason) || undefined} title={unportedPanelReason} onClick={() => unportedPanelReason && useStore.getState().say(`${name}: ${unportedPanelReason}`)}>—</button>
        )}
      </div>
      <UiButton
        ref={label}
        variant="unstyled"
        size="unstyled"
        className={`plabel ${enabled ? "" : "empty"} ${name === "FINISH SKETCH" ? "finish" : ""}`}
        style={{ maxWidth: planWidth(plan) - 6 }}
        title={unportedPanelReason}
        {...opens}
        onClick={toggle}
      >
        <span>{name}</span> <span className="caret" aria-hidden="true">▼</span>
      </UiButton>
      {menu && <Menu x={menu.x} y={menu.y} items={panelItems(tab, name)} anchors={[label.current, fold.current]} onClose={() => setMenu(null)} />}
    </div>
  );
}

/** The "»" menu: the panels that did not fit, each under its name (upstream nests them as submenus). */
function MoreMenu({ tab, panels }: { tab: string; panels: readonly string[] }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  useSelectionMenu(); // the SELECT panel may be among them
  const items = panels.flatMap((p, i): MenuItem[] => [...(i ? (["sep"] as const) : []), { heading: p }, ...panelItems(tab, p)]);
  return (
    <>
      <UiButton
        ref={button}
        variant="unstyled"
        size="unstyled"
        className="tbmore"
        title="More toolbar panels"
        aria-label="More toolbar panels"
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        onClick={() => {
          const r = button.current!.getBoundingClientRect();
          setMenu(menu ? null : { x: r.left, y: r.bottom + 2 });
        }}
      >
        »
      </UiButton>
      {menu && <Menu x={menu.x} y={menu.y} items={items} anchors={[button.current]} onClose={() => setMenu(null)} />}
    </>
  );
}

/** The toolbar's visible width, followed as the window resizes: the app's width when the toolbar's grid column is wider
 *  (another row's content can widen it past the window, and the app cuts it off). */
function useWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(() => (typeof innerWidth === "number" ? innerWidth : 1920));
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const app = el.parentElement;
    const read = () => setWidth(Math.min(el.getBoundingClientRect().width, app?.getBoundingClientRect().width || Infinity));
    read();
    if (typeof ResizeObserver === "undefined") {
      addEventListener("resize", read);
      return () => removeEventListener("resize", read);
    }
    const ro = new ResizeObserver(read);
    ro.observe(el);
    if (app) ro.observe(app);
    return () => ro.disconnect();
  }, []);
  return width;
}

/** The plan of each panel of a tab in a toolbar `width` px wide. */
export function toolbarPlans(tab: string, panels: readonly string[], width: number): Plan[] {
  const sizes = panels.map((p) => ({ buttons: promoted(tab, p).length, labelled: tab === "SKETCH" && p === "CREATE" }));
  return fit(sizes, width - PANELS_LEFT - PANELS_RIGHT_MARGIN);
}

export function Toolbar() {
  const tab = useStore((s) => s.tab);
  const sketching = useStore((s) => s.snapshot?.state.activeSketch != null);
  const [shown, setShown] = useState<"SOLID" | "SKETCH" | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const width = useWidth(bar);
  // Every command that opens or closes a sketch selects its tab again (ui-egui lib.rs:754-759).
  useEffect(() => setShown(null), [tab]);
  const current = shown === "SKETCH" && !sketching ? "SOLID" : (shown ?? tab);
  const panels = current === "SKETCH" ? SKETCH_PANELS : SOLID_PANELS;
  const plans = toolbarPlans(current, panels, width);
  const more = panels.filter((_, i) => plans[i]!.fit === "more");
  return (
    <div className="toolbar" ref={bar}>
      <div
        className="workspace"
        title={SHOW_UNPORTED ? unported().workspaces : undefined}
        onClick={SHOW_UNPORTED ? () => useStore.getState().say(unported().workspaces) : undefined}
      >
        <Icon id="ws_design" size={26} />
        <span className="name">
          DESIGN
          {SHOW_UNPORTED && <> <span className="unported" aria-disabled="true">▾</span></>}
        </span>
        <span className="sub">workspace</span>
      </div>
      <div className="tbtabs">
        {sketching && (
          <UiButton variant="unstyled" size="unstyled" className={`tbtab sketch ${current === "SKETCH" ? "active" : ""}`} onClick={() => setShown("SKETCH")}>
            SKETCH
          </UiButton>
        )}
        <UiButton variant="unstyled" size="unstyled" className={`tbtab ${current === "SOLID" ? "active" : ""}`} onClick={() => setShown("SOLID")}>
          SOLID
        </UiButton>
      </div>
      <div className="panels" key={current}>
        {panels.map((p, i) => (plans[i]!.fit === "more" ? null : <Panel key={p} tab={current} name={p} plan={plans[i]!} />))}
        {more.length > 0 && <MoreMenu tab={current} panels={more} />}
      </div>
    </div>
  );
}
