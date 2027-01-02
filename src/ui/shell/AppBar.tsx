// The application bar, 34 px and dark in both themes (ui-egui toolbar.rs:285-440, documents.rs:368-516): the NuoCAD
// menu, the File menu, undo and redo, the Home and design tabs, and on the right Help, Preferences and the version. The
// gear opens Preferences (toolbar.rs Settings, prefs::open_at page 0), as NuoCAD › Preferences… and Ctrl+, do. NuoCAD's
// own: the brand mark and name open the application's menu, ordered as macOS orders one (About, updates, Preferences,
// help, Quit), where upstream's mark does nothing and Preferences stands in File; and while Agent access is on, a chip
// says whether the agent link holds and what the agent is doing (upstream's Operations panel names the running command;
// docs/plans/2026-12-18-agent-views.md).

import { Palette } from "lucide-react";
import { useRef, useState } from "react";
import logo from "../assets/brand/logo.svg";
import { version } from "../../version.js";
import { disabledReason, start } from "../actions";
import { BY_ID } from "../commands";
import type { HistoryStepView } from "../../ops/cadops";
import { Button } from "../components/ui/button.js";
import { Icon } from "../icons/Icon";
import { chooseAlsoSaveFolder, loadCommand, newDesign, saveAsCommand, saveCommand, saveCopyWithoutSessions, watchRecording } from "../file";
// Registers the storage hooks that Open…, Save and Save As… use (src/ui/dialogs/storageState.ts).
import "../storage";
import { keyNames, setPref, usePrefs } from "../prefs";
import { startReplay } from "../replay";
import { openRevision, unsaved, useStore } from "../store";
import { openRecovery, useRecovery } from "../autosave";
import { effectiveThemeId, selectAppearance, selectTheme } from "../theme/hooks.js";
import { listThemes, useThemeRegistry } from "../theme/registry";
import { Menu, type MenuItem } from "./Menu";
import { SHOW_UNPORTED, unported } from "../unported";
import { MicButton } from "./VoicePanel";
import { openPreferences } from "../dialogs/prefsPages";
import { agentLinkText, desktopServerText, useAgent } from "../agent/agent";
import { useAgentAsk } from "../agent/ask";
import { useCompute } from "../compute";
import { chooseDemoDesign, openDemos, useDemos } from "../demos";
import { COPYRIGHT, legalMenuItems, openAbout, openTab, REPOSITORY, useAbout } from "../about";
import { desktop, desktopDownload, quitMenuItems } from "../desktop";
import { updateMenuItems, useUpdates } from "../updates";
import { openCopyLink, openOpenLink } from "../linkWindow";
import { openMcpTutorial } from "../mcpTutorial";
import { openFailureReport } from "../failureReport";
import { saveSolverReport } from "../solverReport";

/** NuoCAD's logo (src/ui/assets/brand/logo.svg, the favicon too): an extruded N on the accent tile. */
function Brand() {
  return <img className="brand" src={logo} alt="" draggable={false} />;
}

/** The Undo or Redo button's tooltip (toolbar.rs model_history_tip, upstream a9de4af40e): `base`, then on a line of its
 *  own the change the button would take back or bring back, named by its command's label as the timeline's commands
 *  name it (an amend is upstream's Edit Feature, a retract its Delete). `base` alone when there is none, or when the
 *  change has no label (a conflict's resolution, a command the catalogue does not name): an unnamed action is not
 *  guessed. */
export function historyTip(base: string, next: HistoryStepView | null | undefined): string {
  const id = next?.kind === "op" ? next.command : next?.kind === "amend" ? "timeline.edit" : next?.kind === "retract" ? "timeline.delete" : null;
  const name = id ? BY_ID.get(id)?.label?.trim() : undefined;
  return name ? `${base}\n${name}` : base;
}

/** Agent access's chip: the link's state, and the call the agent is making (its intent when it gave one). */
function AgentChip() {
  const on = useCompute((c) => c.settings.agentAccess);
  const { link, call, showing, server } = useAgent();
  const asks = useAgentAsk((a) => a.open !== null);
  if (!on) return null;
  if (server && server.state !== "listening") {
    const heard = desktopServerText(server);
    const label = server.state === "starting" ? "Agent…" : server.state === "taken" ? "Agent: port in use" : "Agent: not listening";
    return (
      <button className={`agentchip ${server.state === "starting" ? "" : "bad"}`} title={`${heard.text} (Preferences › Compute & MCP)`} onClick={() => openPreferences("Compute")}>
        <span className="dot" />
        <span className="what">{label}</span>
      </button>
    );
  }
  const said = agentLinkText(link);
  // While the agent moves the user's view, the chip says why (V3).
  const label = link.state === "linked" ? (asks ? "Agent: asks you" : showing ? `Agent: ${showing}` : call ? `Agent: ${call.intent ?? call.tool}` : "Agent") : link.state === "connecting" ? "Agent…" : "Agent: not linked";
  return (
    <Button
      variant="unstyled"
      size="unstyled"
      className={`agentchip ${link.state === "linked" ? (call ? "busy" : "linked") : link.state === "connecting" ? "" : "bad"}`}
      title={`${said.text} (Preferences › Compute & MCP)`}
      onClick={() => openPreferences("Compute")}
    >
      <span className="dot" />
      <span className="what">{label}</span>
    </Button>
  );
}

type AppBarMenuKind = "app" | "file" | "help" | "theme";

/** The menus that stand side by side at the left, as a menu bar: the mouse button's press opens one (or closes the
 *  open one), its release over a row picks that row, and with one open the pointer over the other's title or the Left and Right keys switch to it. */
const MENU_BAR = ["app", "file"] as const satisfies readonly AppBarMenuKind[];
type MenuBarKind = (typeof MENU_BAR)[number];
const inMenuBar = (kind: AppBarMenuKind | undefined): kind is MenuBarKind => (MENU_BAR as readonly (AppBarMenuKind | undefined)[]).includes(kind);

export function AppBar() {
  const [menu, setMenu] = useState<{ kind: AppBarMenuKind; x: number; y: number; anchor: Element } | null>(null);
  // The open design's, not the replay's prefix (which may be the empty design).
  const revision = useStore(openRevision);
  useStore((s) => s.snapshot); // undo/redo enabled state follows the document
  // A replay shows a prefix: its history is not what the buttons would change.
  const next = useStore((s) => (s.replay ? undefined : s.snapshot?.undoRedo));
  const doc = useStore((s) => s.doc);
  const dirty = useStore(unsaved);
  const demos = useDemos((d) => d.list.length > 0);
  const keepsCopies = useRecovery((r) => r.on);
  const legal = useAbout((a) => a.legal);
  const downloads = useAbout((a) => a.downloads);
  const update = useUpdates((u) => u.state);
  const activeAppearance = useStore((s) => s.theme);
  useStore((s) => s.themeId);
  const darkUi = activeAppearance === "dark";
  const prefs = usePrefs((s) => s.prefs);
  const prefTheme = prefs.theme;
  const activeThemeId = effectiveThemeId(prefs, activeAppearance);
  useThemeRegistry();

  const themeItems: MenuItem[] = [
    { heading: "Appearance" },
    { label: "Dark", checked: prefTheme === "dark", stay: true, run: () => selectAppearance("dark") },
    { label: "Light", checked: prefTheme === "light", stay: true, run: () => selectAppearance("light") },
    { label: "System", checked: prefTheme === "system", stay: true, run: () => selectAppearance("system") },
    "sep",
    { heading: "Color theme" },
    ...listThemes().map((t) => ({
      label: t.label,
      checked: activeThemeId === t.id,
      stay: true,
      run: () => selectTheme(t),
    })),
    "sep",
    { label: "Import or manage themes…", run: () => openPreferences("Appearance") },
  ];

  const fileItems: MenuItem[] = [
    { label: "New Design", key: "Ctrl+N", run: () => void newDesign() },
    { label: "Open…", key: "Ctrl+O", tip: "Open a design from the Browser Workspace, a local .nuocad file or project folder, GitHub, Dropbox, Google Drive, OneDrive or S3", run: () => void loadCommand() },
    ...(demos ? [{ label: "Open Demo Design…", tip: "Open the finished design of a demo as a new, unsaved design, without watching it being built", run: chooseDemoDesign }] : []),
    ...(keepsCopies ? [{ label: "Recover Unsaved Designs…", tip: "The designs with changes that were not saved when NuoCAD crashed or was closed", run: () => void openRecovery() }] : []),
    { label: "Save", key: "Ctrl+S", tip: "Save the design back to where it was loaded from or last saved; a design not saved yet opens Save As…", run: () => void saveCommand() },
    { label: "Save As…", key: "Ctrl+Shift+S", tip: "Choose where to save the design (Browser Workspace, a local .nuocad file or folder, GitHub, Dropbox, Google Drive, OneDrive or S3) and frame its preview picture", run: () => void saveAsCommand() },
    { label: "Save a Copy Without Sessions…", tip: "Save the design as a new file without the session tracks (the view, picks and dialogs of each sitting), for sharing; this design keeps its file", run: () => void saveCopyWithoutSessions() },
    { label: "Copy Link…", disabled: revision === 0 ? "nothing was built yet" : null, tip: "Make a link that holds this design: whoever opens it gets a copy to edit, a read-only view, or its construction played", run: () => openCopyLink() },
    { label: "Open Link…", tip: "Open a design from a NuoCAD link, or from the https:// address of a .nuocad file", run: () => openOpenLink() },
    { label: "Choose Folder for Export on Save…", tip: "Export on save (ticked per design in Design Properties: STL, 3MF or STEP) writes its files next to the design file. Choose the folder that contains the design file; the page keeps access to it while it is open", run: () => void chooseAlsoSaveFolder() },
    "sep",
    { label: "Replay Construction", disabled: revision === 0 ? "nothing was built yet" : null, tip: "Play back how this design was built, step by step (the design is locked meanwhile)", run: () => void startReplay() },
    { label: "Watch Recording…", tip: "Play back a saved design's construction without closing this one", run: () => void watchRecording() },
    "sep",
    { label: "Update Links…", disabled: disabledReason("component.update_links"), tip: "The linked STEP files and designs with their state (Linked, Changed, Missing, Unchecked): bring the changed ones in as one undo step, relink a file that moved, or break a link", run: () => void start("component.update_links") },
    { label: "Visible bodies only", checked: prefs.export_visible_only, stay: true, tip: "Ticked, Export STEP leaves hidden bodies out and Save as mesh starts with the bodies the view shows; kept as last ticked", run: () => setPref("export_visible_only", !prefs.export_visible_only) },
    { label: "Export STEP…", disabled: disabledReason("file.export_step"), tip: "Save the selected bodies (all when none is selected) as a STEP file, each an exact solid named after its body", run: () => void start("file.export_step") },
    { label: "Save as mesh…", disabled: disabledReason("file.save_mesh"), tip: "Save bodies as an STL (binary or ASCII) or a 3MF file, at a mesh quality and unit you choose", run: () => void start("file.save_mesh") },
    "sep",
    { label: "Change Parameters…", disabled: disabledReason("parameters.change"), tip: "The table of named values and expressions that drive the dimensions of the design: change a size in one place and every feature that uses it follows", run: () => void start("parameters.change") },
    { label: "Design Properties…", disabled: disabledReason("document.metadata"), tip: "The design's project, part number, revision, author, organization, description, material, finish and license; a 3MF export carries some of them", run: () => void start("document.metadata") },
  ];
  const about: MenuItem = { label: `About NuoCAD v${version}`, tip: "The version, the copyright and licence, and the source", run: () => openAbout() };
  // The desktop app's updates (src/ui/updates.ts): Check for Updates, and Restart to Update once one is downloaded.
  const updateItems = updateMenuItems(desktop(), update);
  const learnItems: MenuItem[] = [
    ...(SHOW_UNPORTED ? [{ label: "Keyboard Shortcuts", unported: unported().control }] : []),
    // The app's demo gallery: an embedding app without demos shows no such item.
    ...(demos ? [{ label: "Demos…", tip: "Watch how a part is built with each group of features, step by step; your design stays as it is", run: () => openDemos() }] : []),
    { label: "MCP Tutorial", tip: "Step-by-step guide to connecting Claude Code, Codex, Antigravity or another MCP agent to this edition of NuoCAD", run: () => void openMcpTutorial() },
    ...(import.meta.env.PROD && document.querySelector('link[rel="license"][href="./licences.txt"]')
      ? [{ label: "Licences and source", run: () => { window.open("./licences.txt", "_blank", "noopener"); } }]
      : []),
    { label: "Kernel Failure Report…", tip: "What the geometry kernel says of the change it refused last, or of the last step it could not build, and a file to report the fault with. NuoCAD sends it nowhere", run: () => void openFailureReport() },
    { label: "Save Sketch Solver Report…", tip: "After a crash of the sketch solver: save a file with the sketch it crashed on and what it was doing, to report the fault. NuoCAD sends it nowhere", run: () => void saveSolverReport() },
    { label: "Source on GitHub", tip: REPOSITORY, run: () => openTab(REPOSITORY) },
    // NuoCAD's desktop app, in the web edition only (src/ui/desktop.ts): the file for this system, from GitHub Releases.
    ...(downloads ? [{ label: "Download the Desktop App", tip: desktopDownload(navigator).tip, run: () => openTab(desktopDownload(navigator).url) }] : []),
  ];
  // The hosted site's legal notice and privacy policy (src/ui/about.ts): only the app's own entry sets them.
  const legalItems = legalMenuItems(legal);
  const helpItems: MenuItem[] = [...learnItems, ...updateItems, ...legalItems, "sep", about];
  const appItems: MenuItem[] = [
    about,
    ...updateItems,
    "sep",
    { label: "Preferences…", key: "Ctrl+,", run: () => openPreferences() },
    "sep",
    { heading: "Help" },
    ...learnItems,
    ...legalItems,
    ...quitMenuItems(desktop()),
  ];
  // A second click on the button that opened a menu closes it.
  const open = (e: React.MouseEvent, kind: AppBarMenuKind) => {
    const anchor = e.currentTarget as HTMLElement;
    if (menu?.anchor === anchor) return setMenu(null);
    show(kind, anchor);
  };
  const show = (kind: AppBarMenuKind, anchor: HTMLElement) => {
    const r = anchor.getBoundingClientRect();
    setMenu({ kind, x: r.left, y: r.bottom + 2, anchor });
  };
  const activeMenuItems = menu ? { app: appItems, file: fileItems, help: helpItems, theme: themeItems }[menu.kind] : null;
  const barButtons = { app: useRef<HTMLButtonElement>(null), file: useRef<HTMLButtonElement>(null) } satisfies Record<MenuBarKind, unknown>;
  /** Whether the mouse button's press opened or closed the menu already: the click that ends the press then does nothing. */
  const pressed = useRef(false);
  /** Goes from the open menu of the menu bar to `kind`'s. Its button takes the focus first, so closing the menu gives
   *  the focus back to the button of the menu that was open last. */
  const switchTo = (kind: MenuBarKind) => {
    const button = barButtons[kind].current;
    if (!button || !inMenuBar(menu?.kind) || menu?.kind === kind) return;
    button.focus({ preventScroll: true });
    show(kind, button);
  };
  const openKind = menu?.kind;
  const onSide = inMenuBar(openKind) ? (step: -1 | 1) => switchTo(MENU_BAR[(MENU_BAR.indexOf(openKind) + step + MENU_BAR.length) % MENU_BAR.length]!) : undefined;
  const themeBtn = useRef<HTMLButtonElement>(null);
  /** A button that opens a menu says so, and whether its menu is open. */
  const opens = (button: Element | null) => ({ "aria-haspopup": "menu", "aria-expanded": menu !== null && menu.anchor === button }) as const;
  const help = useRef<HTMLButtonElement>(null);
  /** A menu bar button's state and handlers. Only a mouse opens and closes on the press and switches by hovering: a finger or a pen
   *  enters a button by pressing it and may be about to scroll, so its click opens the menu. */
  const barButton = (kind: MenuBarKind) => ({
    ref: barButtons[kind],
    ...opens(barButtons[kind].current),
    onPointerEnter: (e: React.PointerEvent) => void (e.pointerType === "mouse" && switchTo(kind)),
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
      pressed.current = e.pointerType === "mouse" && e.button === 0;
      if (!pressed.current) return;
      if (menu?.kind === kind) return setMenu(null);
      // First, so the menu gives the focus back to its button.
      e.currentTarget.focus({ preventScroll: true });
      show(kind, e.currentTarget);
    },
    // The browser would move the focus from the menu the press opened to the button.
    onMouseDown: (e: React.MouseEvent) => e.preventDefault(),
    // A held Enter or Space that picked a row goes on repeating on the button, which has the focus again.
    onKeyDown: (e: React.KeyboardEvent) => void (e.repeat && (e.key === "Enter" || e.key === " ") && e.preventDefault()),
    onClick: (e: React.MouseEvent) => {
      // A click by the keyboard or assistive technology (detail 0) has no press of its own.
      if (e.detail > 0 && pressed.current) return void (pressed.current = false);
      // A finger's or a pen's press gave the button no focus (onMouseDown).
      (e.currentTarget as HTMLElement).focus({ preventScroll: true });
      open(e, kind);
    },
  });

  return (
    <div className="appbar flex h-9 items-center gap-1.5 border-b border-toolbar-border bg-toolbar px-2.5 text-toolbar-foreground">
      <Button
        variant="unstyled"
        size="unstyled"
        className={`appmenu ${menu?.kind === "app" ? "open" : ""}`}
        {...barButton("app")}
      >
        <Brand />
        <span className="wordmark">NuoCAD</span>
      </Button>
      <Button
        variant="unstyled"
        size="unstyled"
        className={`file ${menu?.kind === "file" ? "open" : ""}`}
        {...barButton("file")}
      >
        File
      </Button>
      <div className="flex items-center gap-0.5 shrink-0">
        <Button
          variant="unstyled"
          size="unstyled"
          className="iconbtn"
          title={historyTip(keyNames("Undo (Ctrl+Z)"), next?.undo)}
          disabled={Boolean(disabledReason("edit.undo"))}
          onClick={() => void start("edit.undo")}
        >
          <Icon id="undo" size={16} dark={darkUi} />
        </Button>
        <Button
          variant="unstyled"
          size="unstyled"
          className="iconbtn"
          title={historyTip(keyNames("Redo (Ctrl+Y)"), next?.redo)}
          disabled={Boolean(disabledReason("edit.redo")) || revision === 0}
          onClick={() => void start("edit.redo")}
        >
          <Icon id="redo" size={16} dark={darkUi} />
        </Button>
      </div>
      <div className="tabs flex items-center gap-1 min-w-0 ml-1">
        {SHOW_UNPORTED && (
          <button type="button" className="doctab home unported" aria-disabled="true" title={unported().startPage} onClick={() => useStore.getState().say(unported().startPage)}>
            Home
          </button>
        )}
        <div className="doctab active" title={dirty ? `${doc.name}: changed since it was last saved` : doc.name}>
          <span className="truncate">{doc.name}</span>
          {dirty && <span className="dirty">•</span>}
          {SHOW_UNPORTED && (
            <button type="button" className="close unported" aria-label="Close design" aria-disabled="true" title={unported().closeDesign} onClick={() => useStore.getState().say(unported().closeDesign)}>
              ×
            </button>
          )}
        </div>
      </div>
      <div className="right ml-auto flex items-center gap-1 shrink-0">
        <AgentChip />
        <MicButton />
        <Button
          ref={themeBtn}
          variant="unstyled"
          size="unstyled"
          className="rbtn"
          title="Switch UI theme"
          aria-label="Switch UI theme"
          {...opens(themeBtn.current)}
          onClick={(e) => open(e, "theme")}
        >
          <Palette className="size-3.5" />
        </Button>
        <Button ref={help} variant="unstyled" size="unstyled" className="rbtn" title="Help" {...opens(help.current)} onClick={(e) => open(e, "help")}>
          <Icon id="help" size={16} dark={darkUi} />
        </Button>
        <Button variant="unstyled" size="unstyled" className="rbtn" title={keyNames("Preferences (Ctrl+,)")} onClick={() => (setMenu(null), openPreferences())}>
          <Icon id="settings" size={16} dark={darkUi} />
        </Button>
        <span className="version cad-num tabular-nums" title={`NuoCAD ${desktop() ? "desktop " : ""}${version} · ${COPYRIGHT}`}>v{version}</span>
      </div>
      {menu && activeMenuItems && <Menu key={menu.kind} x={menu.x} y={menu.y} items={activeMenuItems} anchors={[menu.anchor]} onClose={() => setMenu(null)} onSide={onSide} pickOnRelease={inMenuBar(menu.kind)} />}
    </div>
  );
}
