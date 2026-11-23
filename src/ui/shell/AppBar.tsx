// The application bar, 34 px and dark in both themes (ui-egui toolbar.rs:285-440, documents.rs:368-516): the brand
// mark, the File menu, undo and redo, the Home and design tabs, and on the right Help, Preferences and the version.

import { useRef, useState } from "react";
import { disabledReason, start } from "../actions";
import { Icon } from "../icons/Icon";
import { newDesign, openDesign, saveCopyWithoutSessions, saveDesign, watchRecording } from "../file";
import { startReplay } from "../replay";
import { openRevision, unsaved, useStore } from "../store";
import { FIXED } from "../theme";
import { Menu, type MenuItem } from "./Menu";
import { MicButton } from "./VoicePanel";
import { useVoice } from "../voice";

/** The SolidCraft-style brand mark drawn in code (assets/icons/ui/source/glyphs.rs:105-112): an isometric cube. */
function Brand() {
  const [light, mid, dark, edge] = FIXED.logo;
  return (
    <svg className="brand" viewBox="0 0 20 20">
      <path d="M10 1.5 L18 6 L10 10.5 L2 6 Z" fill={light} stroke={edge} strokeWidth="0.8" strokeLinejoin="round" />
      <path d="M2 6 L10 10.5 L10 19 L2 14.5 Z" fill={mid} stroke={edge} strokeWidth="0.8" strokeLinejoin="round" />
      <path d="M18 6 L10 10.5 L10 19 L18 14.5 Z" fill={dark} stroke={edge} strokeWidth="0.8" strokeLinejoin="round" />
    </svg>
  );
}

const NOT_YET = "not ported to NuoCAD yet";

export function AppBar() {
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[]; anchor: Element } | null>(null);
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  // The open design's, not the replay's prefix (which may be the empty design).
  const revision = useStore(openRevision);
  useStore((s) => s.snapshot); // undo/redo enabled state follows the document
  const doc = useStore((s) => s.doc);
  const dirty = useStore(unsaved);

  const fileItems: MenuItem[] = [
    { label: "New Design", key: "Ctrl+N", run: () => void newDesign() },
    { label: "Open…", key: "Ctrl+O", run: () => void openDesign() },
    { label: "Save", key: "Ctrl+S", run: () => void saveDesign() },
    { label: "Save As…", key: "Ctrl+Shift+S", run: () => void saveDesign(true) },
    { label: "Save a Copy Without Sessions…", tip: "Save the design as a new file without the session tracks (the view, picks and dialogs of each sitting), for sharing; this design keeps its file", run: () => void saveCopyWithoutSessions() },
    "sep",
    { label: "Replay Construction", disabled: revision === 0 ? "nothing was built yet" : null, tip: "Play back how this design was built, step by step (the design is locked meanwhile)", run: () => void startReplay() },
    { label: "Watch Recording…", tip: "Play back a saved design's construction without closing this one", run: () => void watchRecording() },
    "sep",
    { label: "Export STEP…", disabled: NOT_YET },
    { label: "Save as mesh…", disabled: NOT_YET },
    "sep",
    { label: "Preferences…", key: "Ctrl+,", disabled: NOT_YET },
  ];
  const settingsItems: MenuItem[] = [
    { label: "Dark theme", checked: theme === "dark", run: () => setTheme("dark") },
    { label: "Light theme", checked: theme === "light", run: () => setTheme("light") },
    "sep",
    { label: "Voice Notes…", tip: "The key and mouse button that record a voice note, and this design's notes", run: () => useVoice.setState({ panel: true }) },
  ];
  const helpItems: MenuItem[] = [
    { label: "Keyboard Shortcuts", disabled: NOT_YET },
    { label: "About NuoCAD", run: () => useStore.getState().say("NuoCAD: a browser CAD app whose UI and command vocabulary are ported from solidcraft (MIT)") },
  ];
  // A second click on the button that opened a menu closes it.
  const open = (e: React.MouseEvent, items: MenuItem[]) => {
    const anchor = e.currentTarget as HTMLElement;
    if (menu?.anchor === anchor) return setMenu(null);
    const r = anchor.getBoundingClientRect();
    setMenu({ x: r.left, y: r.bottom + 2, items, anchor });
  };
  const fileOpen = useRef<HTMLButtonElement>(null);
  /** A button that opens a menu says so, and whether its menu is open. */
  const opens = (button: Element | null) => ({ "aria-haspopup": "menu", "aria-expanded": menu !== null && menu.anchor === button }) as const;
  const help = useRef<HTMLButtonElement>(null);
  const settings = useRef<HTMLButtonElement>(null);

  return (
    <div className="appbar">
      <Brand />
      <span className="wordmark">NuoCAD</span>
      <button ref={fileOpen} className={`file ${menu && menu.anchor === fileOpen.current ? "open" : ""}`} {...opens(fileOpen.current)} onClick={(e) => open(e, fileItems)}>
        File
      </button>
      <button className="iconbtn" style={{ left: 172 }} title="Undo (Ctrl+Z)" disabled={Boolean(disabledReason("edit.undo"))} onClick={() => void start("edit.undo")}>
        <Icon id="undo" size={16} dark />
      </button>
      <button className="iconbtn" style={{ left: 202 }} title="Redo (Ctrl+Y)" disabled={Boolean(disabledReason("edit.redo")) || revision === 0} onClick={() => void start("edit.redo")}>
        <Icon id="redo" size={16} dark />
      </button>
      <div className="tabs" style={{ left: 240 }}>
        <div className="doctab home" title="The start page is not ported to NuoCAD yet">Home</div>
        <div className="doctab active" title={dirty ? `${doc.name}: changed since it was last saved` : doc.name}>
          {doc.name}
          {dirty && <span className="dirty">•</span>}
          <span className="close" title="Closing a design is not ported to NuoCAD yet">×</span>
        </div>
      </div>
      <div className="right">
        <MicButton />
        <button ref={help} className="rbtn" title="Help" {...opens(help.current)} onClick={(e) => open(e, helpItems)}>
          <Icon id="help" size={16} dark />
        </button>
        <button ref={settings} className="rbtn" title="Preferences (Ctrl+,)" {...opens(settings.current)} onClick={(e) => open(e, settingsItems)}>
          <Icon id="settings" size={16} dark />
        </button>
        <span className="version">solidcraft UI port</span>
      </div>
      {menu && <Menu x={menu.x} y={menu.y} items={menu.items} anchors={[menu.anchor]} onClose={() => setMenu(null)} />}
    </div>
  );
}
