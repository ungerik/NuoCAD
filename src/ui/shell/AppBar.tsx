// The application bar, 34 px and dark in both themes (ui-egui toolbar.rs:285-440, documents.rs:368-516): the brand
// mark, the File menu, undo and redo, the Home and design tabs, and on the right Help, Preferences and the version. The
// gear opens Preferences (toolbar.rs Settings, prefs::open_at page 0), as File › Preferences… and Ctrl+, do. NuoCAD's
// own: while Agent access is on, a chip says whether the agent link holds and what the agent is doing (upstream's
// Operations panel names the running command; docs/plans/2026-12-18-agent-views.md).

import { Palette } from "lucide-react";
import { useRef, useState } from "react";
import logo from "../assets/brand/logo.svg";
import { version } from "../../../package.json";
import { disabledReason, start } from "../actions";
import { BY_ID } from "../commands";
import type { HistoryStepView } from "../../ops/cadops";
import { Button } from "../components/ui/button.js";
import { Icon } from "../icons/Icon";
import { chooseAlsoSaveFolder, newDesign, openDesign, saveCopyWithoutSessions, saveDesign, watchRecording } from "../file";
import { usePrefs } from "../prefs";
import { startReplay } from "../replay";
import { openRevision, unsaved, useStore } from "../store";
import { effectiveThemeId, selectAppearance, selectTheme } from "../theme/hooks.js";
import { listThemes, useThemeRegistry } from "../theme/registry";
import { Menu, type MenuItem } from "./Menu";
import { unported } from "../unported";
import { MicButton } from "./VoicePanel";
import { openPreferences } from "../dialogs/prefsPages";
import { agentLinkText, desktopServerText, useAgent } from "../agent/agent";
import { useCompute } from "../compute";
import { openDemos, useDemos } from "../demos";
import { COPYRIGHT, legalMenuItems, openAbout, openTab, REPOSITORY, useAbout } from "../about";
import { desktop, desktopDownload } from "../desktop";
import { updateMenuItems, useUpdates } from "../updates";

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

/** The agent chip's look as inline `!important` styles, which beat every stylesheet rule: an imported theme's CSS may
 *  restyle the app (src/ui/theme/cssSanitizer.ts keeps it cosmetic), but never hide or blank this chip, the user's only
 *  sign that a local agent is linked. Its colours are fixed for the same reason (a theme's colours, `#ffffff00`
 *  included, would reach it through inheritance and the colour variables). */
const CHIP_PINNED: Readonly<Record<string, string>> = {
  display: "inline-flex",
  visibility: "visible",
  opacity: "1",
  color: "#f4f4f5",
  "background-color": "#262a33",
  "border-color": "#4b5263",
  "font-family": "system-ui, sans-serif",
  "letter-spacing": "normal",
  "word-spacing": "normal",
  "text-shadow": "none",
  "text-transform": "none",
};
const CHIP_TEXT_PINNED: Readonly<Record<string, string>> = {
  visibility: "visible",
  opacity: "1",
  color: "#f4f4f5",
  "font-family": "system-ui, sans-serif",
  "letter-spacing": "normal",
  "word-spacing": "normal",
  "text-shadow": "none",
};
/** The chip's dot by the link's state: linked, the agent at work (FIXED.agent's purple), not linked, or connecting. */
const CHIP_DOT = { linked: "#22c55e", busy: "#b84cf0", bad: "#ef4444", waiting: "#9ca3af" } as const;

function pinStyles(el: Element | null, styles: Readonly<Record<string, string>>): void {
  if (!(el instanceof HTMLElement)) return;
  for (const [name, value] of Object.entries(styles)) el.style.setProperty(name, value, "important");
}

/** Pins the chip, its label and its dot (CHIP_PINNED). */
function pinChip(chip: HTMLElement | null, dot: keyof typeof CHIP_DOT): void {
  if (!chip) return;
  pinStyles(chip, CHIP_PINNED);
  pinStyles(chip.querySelector(".what"), CHIP_TEXT_PINNED);
  pinStyles(chip.querySelector(".dot"), { visibility: "visible", opacity: "1", "background-color": CHIP_DOT[dot] });
}

/** Agent access's chip: the link's state, and the call the agent is making (its intent when it gave one). */
function AgentChip() {
  const on = useCompute((c) => c.settings.agentAccess);
  const { link, call, showing, server } = useAgent();
  if (!on) return null;
  if (server && server.state !== "listening") {
    const heard = desktopServerText(server);
    const label = server.state === "starting" ? "Agent…" : server.state === "taken" ? "Agent: port in use" : "Agent: not listening";
    return (
      <button ref={(el) => pinChip(el, server.state === "starting" ? "waiting" : "bad")} className={`agentchip ${server.state === "starting" ? "" : "bad"}`} title={`${heard.text} (Preferences › Compute › Agent access)`} onClick={() => openPreferences("Compute")}>
        <span className="dot" />
        <span className="what">{label}</span>
      </button>
    );
  }
  const said = agentLinkText(link);
  // While the agent moves the user's view, the chip says why (V3).
  const label = link.state === "linked" ? (showing ? `Agent: ${showing}` : call ? `Agent: ${call.intent ?? call.tool}` : "Agent") : link.state === "connecting" ? "Agent…" : "Agent: not linked";
  return (
    <Button
      ref={(el: HTMLButtonElement | null) => pinChip(el, link.state === "linked" ? (call ? "busy" : "linked") : link.state === "connecting" ? "waiting" : "bad")}
      variant="unstyled"
      size="unstyled"
      className={`agentchip ${link.state === "linked" ? (call ? "busy" : "linked") : link.state === "connecting" ? "" : "bad"}`}
      title={`${said.text} (Preferences › Compute › Agent access)`}
      onClick={() => openPreferences("Compute")}
    >
      <span className="dot" />
      <span className="what">{label}</span>
    </Button>
  );
}

type AppBarMenuKind = "file" | "help" | "theme";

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
    { label: "Open…", key: "Ctrl+O", run: () => void openDesign() },
    { label: "Save", key: "Ctrl+S", run: () => void saveDesign() },
    { label: "Save As…", key: "Ctrl+Shift+S", run: () => void saveDesign(true) },
    { label: "Save a Copy Without Sessions…", tip: "Save the design as a new file without the session tracks (the view, picks and dialogs of each sitting), for sharing; this design keeps its file", run: () => void saveCopyWithoutSessions() },
    { label: "Choose Folder for Also Save As…", tip: "The folder Save writes the design's Also save as exports in (Design Properties ticks STL, 3MF or STEP): the folder the design file is in, granted once while this page is open", run: () => void chooseAlsoSaveFolder() },
    "sep",
    { label: "Replay Construction", disabled: revision === 0 ? "nothing was built yet" : null, tip: "Play back how this design was built, step by step (the design is locked meanwhile)", run: () => void startReplay() },
    { label: "Watch Recording…", tip: "Play back a saved design's construction without closing this one", run: () => void watchRecording() },
    "sep",
    { label: "Update Links…", disabled: disabledReason("component.update_links"), tip: "The linked STEP files with their state (Linked, Changed, Missing, Unchecked): bring the changed ones in as one undo step, relink a file that moved, or break a link", run: () => void start("component.update_links") },
    { label: "Export STEP…", disabled: disabledReason("file.export_step"), tip: "Save the selected bodies (all when none is selected) as a STEP file, each an exact solid named after its body", run: () => void start("file.export_step") },
    { label: "Save as mesh…", disabled: disabledReason("file.save_mesh"), tip: "Save bodies as an STL (binary or ASCII) or a 3MF file, at a mesh quality and unit you choose", run: () => void start("file.save_mesh") },
    "sep",
    { label: "Change Parameters…", disabled: disabledReason("parameters.change"), tip: "The table of named values and expressions that drive the dimensions of the design: change a size in one place and every feature that uses it follows", run: () => void start("parameters.change") },
    { label: "Design Properties…", disabled: disabledReason("document.metadata"), tip: "The design's project, part number, revision, author, organization, description, material, finish and license; a 3MF export carries some of them", run: () => void start("document.metadata") },
    "sep",
    { label: "Preferences…", key: "Ctrl+,", run: () => openPreferences() },
  ];
  const helpItems: MenuItem[] = [
    { label: "Keyboard Shortcuts", disabled: unported().control },
    // The app's demo gallery: an embedding app without demos shows no such item.
    ...(demos ? [{ label: "Demos…", tip: "Watch how a part is built with each group of features, step by step; your design stays as it is", run: () => openDemos() }] : []),
    ...(import.meta.env.PROD && document.querySelector('link[rel="license"][href="./licences.txt"]')
      ? [{ label: "Licences and source", run: () => { window.open("./licences.txt", "_blank", "noopener"); } }]
      : []),
    { label: "Source on GitHub", tip: REPOSITORY, run: () => openTab(REPOSITORY) },
    // NuoCAD's desktop app, in the web edition only (src/ui/desktop.ts): the file for this system, from GitHub Releases.
    ...(downloads ? [{ label: "Download the Desktop App", tip: desktopDownload(navigator).tip, run: () => openTab(desktopDownload(navigator).url) }] : []),
    // The desktop app's updates (src/ui/updates.ts): Check for Updates, and Restart to Update once one is downloaded.
    ...updateMenuItems(desktop(), update),
    // The hosted site's legal notice and privacy policy (src/ui/about.ts): only the app's own entry sets them.
    ...legalMenuItems(legal),
    "sep",
    { label: "About NuoCAD", tip: "The version, the copyright and licence, and the source", run: () => openAbout() },
  ];
  // A second click on the button that opened a menu closes it.
  const open = (e: React.MouseEvent, kind: AppBarMenuKind) => {
    const anchor = e.currentTarget as HTMLElement;
    if (menu?.anchor === anchor) return setMenu(null);
    const r = anchor.getBoundingClientRect();
    setMenu({ kind, x: r.left, y: r.bottom + 2, anchor });
  };
  const activeMenuItems = menu ? (menu.kind === "file" ? fileItems : menu.kind === "help" ? helpItems : themeItems) : null;
  const fileOpen = useRef<HTMLButtonElement>(null);
  const themeBtn = useRef<HTMLButtonElement>(null);
  /** A button that opens a menu says so, and whether its menu is open. */
  const opens = (button: Element | null) => ({ "aria-haspopup": "menu", "aria-expanded": menu !== null && menu.anchor === button }) as const;
  const help = useRef<HTMLButtonElement>(null);

  return (
    <div className="appbar flex h-9 items-center gap-1.5 border-b border-toolbar-border bg-toolbar px-2.5 text-toolbar-foreground">
      <div className="flex items-center gap-1.5 shrink-0">
        <Brand />
        <span className="wordmark text-xs font-semibold tracking-tight text-foreground">NuoCAD</span>
      </div>
      <Button
        ref={fileOpen}
        variant="unstyled"
        size="unstyled"
        className={`file ${menu && menu.anchor === fileOpen.current ? "open" : ""}`}
        {...opens(fileOpen.current)}
        onClick={(e) => open(e, "file")}
      >
        File
      </Button>
      <div className="flex items-center gap-0.5 shrink-0">
        <Button
          variant="unstyled"
          size="unstyled"
          className="iconbtn"
          title={historyTip("Undo (Ctrl+Z)", next?.undo)}
          disabled={Boolean(disabledReason("edit.undo"))}
          onClick={() => void start("edit.undo")}
        >
          <Icon id="undo" size={16} dark={darkUi} />
        </Button>
        <Button
          variant="unstyled"
          size="unstyled"
          className="iconbtn"
          title={historyTip("Redo (Ctrl+Y)", next?.redo)}
          disabled={Boolean(disabledReason("edit.redo")) || revision === 0}
          onClick={() => void start("edit.redo")}
        >
          <Icon id="redo" size={16} dark={darkUi} />
        </Button>
      </div>
      <div className="tabs flex items-center gap-1 min-w-0 ml-1">
        <div className="doctab home" title={unported().startPage}>Home</div>
        <div className="doctab active" title={dirty ? `${doc.name}: changed since it was last saved` : doc.name}>
          <span className="truncate">{doc.name}</span>
          {dirty && <span className="dirty">•</span>}
          <span className="close" title={unported().closeDesign}>×</span>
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
        <Button variant="unstyled" size="unstyled" className="rbtn" title="Preferences (Ctrl+,)" onClick={() => (setMenu(null), openPreferences())}>
          <Icon id="settings" size={16} dark={darkUi} />
        </Button>
        <span className="version cad-num tabular-nums" title={`NuoCAD ${desktop() ? "desktop " : ""}${version} · ${COPYRIGHT}`}>v{version}</span>
      </div>
      {menu && activeMenuItems && <Menu x={menu.x} y={menu.y} items={activeMenuItems} anchors={[menu.anchor]} onClose={() => setMenu(null)} />}
    </div>
  );
}
