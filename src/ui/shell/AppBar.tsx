// The application bar, 34 px and dark in both themes (ui-egui toolbar.rs:285-440, documents.rs:368-516): the brand
// mark, the File menu, undo and redo, the Home and design tabs, and on the right Help, Preferences and the version.

import { useRef, useState } from "react";
import { disabledReason, start } from "../actions";
import { Icon } from "../icons/Icon";
import { useStore } from "../store";
import { FIXED } from "../theme";
import { Menu, type MenuItem } from "./Menu";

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
  const revision = useStore((s) => s.snapshot?.state.revision ?? 0);
  useStore((s) => s.snapshot); // undo/redo enabled state follows the document

  const fileItems: MenuItem[] = [
    { label: "New Design", key: "Ctrl+N", disabled: NOT_YET },
    { label: "Open…", key: "Ctrl+O", disabled: NOT_YET },
    { label: "Save", key: "Ctrl+S", disabled: NOT_YET },
    { label: "Save As…", disabled: NOT_YET },
    "sep",
    { label: "Export STEP…", disabled: NOT_YET },
    { label: "Save as mesh…", disabled: NOT_YET },
    "sep",
    { label: "Preferences…", key: "Ctrl+,", disabled: NOT_YET },
  ];
  const settingsItems: MenuItem[] = [
    { label: "Dark theme", checked: theme === "dark", run: () => setTheme("dark") },
    { label: "Light theme", checked: theme === "light", run: () => setTheme("light") },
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

  return (
    <div className="appbar">
      <Brand />
      <span className="wordmark">NuoCAD</span>
      <button ref={fileOpen} className={`file ${menu && menu.anchor === fileOpen.current ? "open" : ""}`} onClick={(e) => open(e, fileItems)}>
        File
      </button>
      <button className="iconbtn" style={{ left: 172 }} title="Undo (Ctrl+Z)" disabled={Boolean(disabledReason("edit.undo"))} onClick={() => void start("edit.undo")}>
        <Icon id="undo" size={16} dark />
      </button>
      <button className="iconbtn" style={{ left: 202 }} title="Redo (Ctrl+Y)" disabled={revision === 0} onClick={() => void start("edit.redo")}>
        <Icon id="redo" size={16} dark />
      </button>
      <div className="tabs" style={{ left: 240 }}>
        <div className="doctab home" title="The start page is not ported to NuoCAD yet">Home</div>
        <div className="doctab active">
          Untitled
          <span className="close" title="Closing a design is not ported to NuoCAD yet">×</span>
        </div>
      </div>
      <div className="right">
        <button className="rbtn" title="Help" onClick={(e) => open(e, helpItems)}>
          <Icon id="help" size={16} dark />
        </button>
        <button className="rbtn" title="Preferences (Ctrl+,)" onClick={(e) => open(e, settingsItems)}>
          <Icon id="settings" size={16} dark />
        </button>
        <span className="version">solidcraft UI port</span>
      </div>
      {menu && <Menu x={menu.x} y={menu.y} items={menu.items} anchor={menu.anchor} onClose={() => setMenu(null)} />}
    </div>
  );
}
