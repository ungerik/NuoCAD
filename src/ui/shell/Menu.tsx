// The shared list menu (ui-egui context_menu.rs:1553,1772-1837): 24 px rows with an icon, a label and a right-aligned
// shortcut, separators and headings; opens below-right of the anchor (or above it, `above`) and flips to stay in the
// window; Up/Down, Enter and Space, which nothing behind the menu sees; one row is lit at a time, by the pointer or the
// keys, and Enter or Space runs it only when the keys chose it (upstream #35471, which has Enter alone);
// Esc or a press outside closes it (a press on a button that opens it is left to that button, which toggles it).
// For assistive technology (upstream's AccessKit tree has the same roles): a `menu` of `menuitem` rows (a checked row
// is a `menuitemcheckbox`), the lit row its active descendant. The menu takes the keyboard focus while open; Tab closes
// it, as a menu does; closing gives the focus back to where it was. In a menu bar Left and Right go to the menu beside
// it (`onSide`), and a press on the menu's title dragged to a row picks that row (`pickOnRelease`). The buttons that open
// a menu say so themselves (aria-haspopup, and aria-expanded while it is open), from their first render on.

import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Kbd } from "../components/ui/display.js";
import { Icon } from "../icons/Icon";
import { keyNames } from "../prefs";
import { useStore } from "../store";
import { focusToRestore } from "./focus";
import { usePrefsWindow } from "../dialogs/prefsPages";
import { useDemos } from "../dialogs/demosState";
import { useMcpTutorial } from "../mcpTutorial";
import { useStorageDialog } from "../dialogs/storageState";

export type MenuItem =
  | "sep"
  /** `chips`: buttons in a line under it that change what the rows below list, one of them on; the menu stays open. */
  | { readonly heading: string; readonly chips?: readonly { readonly label: string; readonly on: boolean; readonly run: () => void }[] }
  | {
      readonly label: string;
      readonly icon?: string;
      readonly key?: string;
      /** The reason a disabled item cannot run (shown as its tooltip). */
      readonly disabled?: string | null;
      /** Dev-only unported placeholder reason: disables the row, highlights it with `.unported`, and reports on click. */
      readonly unported?: string;
      /** The item's tooltip, when it has more to say than its disabled reason (which is the tooltip otherwise). */
      readonly tip?: string;
      readonly checked?: boolean;
      /** The menu stays open after this row runs (upstream's View menu, close_on_pick false), showing the new state. */
      readonly stay?: boolean;
      /** In a tree: how deep the row is, and what folds the rows under it, with their count. */
      readonly depth?: number;
      readonly fold?: { readonly open: boolean; readonly count: number; readonly run: () => void };
      /** `add`: Shift or Ctrl/Cmd was held at the click (Select Other's rows add to the selection then). */
      readonly run?: (add?: boolean) => void;
    };

/** The keys an open menu takes for itself: nothing behind it (a dialog, the viewport's arrow keys) sees them. */
export const MENU_KEYS: ReadonlySet<string> = new Set(["Escape", "ArrowDown", "ArrowUp", "Enter", " "]);

/** The row Up or Down lights next among the enabled rows: from none lit, Down takes the first and Up the last. */
export function nextLit(enabled: readonly number[], lit: number, down: boolean): number | undefined {
  const at = enabled.indexOf(lit);
  if (at < 0) return down ? enabled[0] : enabled.at(-1);
  return enabled[(at + (down ? 1 : enabled.length - 1)) % enabled.length];
}

/** Whether a press on `target` closes the menu: outside it and outside every button that opens it (each toggles it). */
export function pressClosesMenu(target: Node, menu: Element | null, anchors: readonly (Element | null | undefined)[] = []): boolean {
  return !menu?.contains(target) && !anchors.some((a) => a?.contains(target));
}

/** Where a menu of size `w` × `h` opens for the point (x, y) in a `vw` × `vh` window: its top-left corner at the point,
 *  or with `above` its bottom-left corner there; moved in from the window's sides, and flipped to the point's other
 *  side when it would leave the window there. */
export function menuPosition(x: number, y: number, w: number, h: number, vw: number, vh: number, above = false): { x: number; y: number } {
  const left = Math.max(4, Math.min(x, vw - w - 4));
  if (above) return { x: left, y: y - h < 4 ? Math.min(y, Math.max(4, vh - h - 4)) : y - h };
  return { x: left, y: y + h > vh - 4 ? Math.max(4, y - h) : y };
}

/** How far a press on a menu's button may slip off it, in pixels, and still be a click: short of its first row's middle. */
const SLIP = 8;

/** `anchors`: the buttons that open this menu (a collapsed panel has two); a press on one is left to it. `above`: the
 *  menu's bottom edge is at `y`, so it opens upward from there (menuPosition). `onSide`: Left (-1) or Right (1) was
 *  pressed, for a menu that stands beside others in a menu bar. `pickOnRelease`: a mouse button pressed before the menu
 *  opened picks the row it is released over, and closes the menu when released outside it. Released where an anchor
 *  stands, or up to SLIP beside it, it does neither: a plain click ends there, also where a short window has the menu
 *  cover its button. `onLit`: the row that is lit changed, by the pointer or the keys (-1: none). */
export function Menu({ x, y, items, onClose, anchors, above = false, onSide, pickOnRelease = false, onLit }: { x: number; y: number; items: readonly MenuItem[]; onClose: () => void; anchors?: readonly (Element | null | undefined)[]; above?: boolean; onSide?: ((step: -1 | 1) => void) | undefined; pickOnRelease?: boolean; onLit?: (row: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [lit, setLit] = useState(-1);
  /** Whether the arrow keys lit the row, not the pointer resting on it. */
  const [chosen, setChosen] = useState(false);
  /** Whether the last press was on the menu itself: its click picks the row, not its release. */
  const pressedHere = useRef(false);
  const light = (row: number, byKeys: boolean) => {
    setLit(row);
    setChosen(byKeys);
    if (row !== lit) onLit?.(row);
  };
  const id = useId();

  // The menu has the focus while open, and gives it back when it closes.
  useEffect(() => {
    const before = document.activeElement;
    ref.current?.focus({ preventScroll: true });
    const menu = ref.current;
    return () => focusToRestore(before, document.activeElement, menu)?.focus({ preventScroll: true });
  }, []);

  // While open the menu has the keyboard: a held arrow stops turning the view (keys.ts).
  useEffect(() => useStore.getState().claimViewKeys(), []);

  // Preferences or the demo gallery opening (Ctrl+, or a menu item, the empty design's link) closes the menu: it would
  // go on taking Esc, the arrows and Enter behind the modal window.
  useEffect(() => usePrefsWindow.subscribe((s) => s.open && onClose()), [onClose]);
  useEffect(() => useDemos.subscribe((s) => s.open && onClose()), [onClose]);
  useEffect(() => useMcpTutorial.subscribe((s) => s.open && onClose()), [onClose]);
  useEffect(() => useStorageDialog.subscribe((s) => s.dialog !== null && onClose()), [onClose]);

  // The arrow keys can light a row below the fold of a long menu: it scrolls into view.
  useEffect(() => {
    if (lit >= 0) document.getElementById(`${id}-${lit}`)?.scrollIntoView?.({ block: "nearest" });
  }, [id, lit]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos(menuPosition(x, y, r.width, r.height, innerWidth, innerHeight, above));
  }, [x, y, above]);

  /** Whether a release ends a drag from the menu's button: the mouse button went down before the menu opened, and came up
   *  away from where the button stands. */
  const endsDrag = (e: Pick<PointerEvent, "pointerType" | "button" | "clientX" | "clientY">) =>
    pickOnRelease &&
    e.pointerType === "mouse" &&
    e.button === 0 &&
    !pressedHere.current &&
    !(anchors ?? []).some((a) => {
      const r = a?.getBoundingClientRect();
      return r !== undefined && e.clientX >= r.left - SLIP && e.clientX < r.right + SLIP && e.clientY >= r.top - SLIP && e.clientY < r.bottom + SLIP;
    });

  useEffect(() => {
    const up = (e: PointerEvent) => {
      if (endsDrag(e) && pressClosesMenu(e.target as Node, ref.current, anchors)) onClose();
    };
    addEventListener("pointerup", up, true);
    return () => removeEventListener("pointerup", up, true);
  });

  const adds = (e: { readonly shiftKey: boolean; readonly ctrlKey: boolean; readonly metaKey: boolean }) => e.shiftKey || e.ctrlKey || e.metaKey;
  /** What a click on a row does, or a release over it. `add`: Shift or Ctrl/Cmd was held. */
  const pick = (it: Exclude<MenuItem, "sep" | { readonly heading: string }>, add: boolean) => {
    if (it.unported) return useStore.getState().say(`${it.label}: ${it.unported}`);
    if (it.disabled) return;
    if (!it.stay) onClose();
    it.run?.(add);
  };

  useEffect(() => {
    const enabled = items.map((it, i) => (typeof it === "object" && "label" in it && !it.disabled && !it.unported ? i : -1)).filter((i) => i >= 0);
    const down = (e: PointerEvent) => {
      pressedHere.current = Boolean(ref.current?.contains(e.target as Node));
      if (pressClosesMenu(e.target as Node, ref.current, anchors)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Tab") return e.preventDefault(), e.stopPropagation(), onClose();
      if (onSide && (e.key === "ArrowLeft" || e.key === "ArrowRight")) return e.preventDefault(), e.stopPropagation(), onSide(e.key === "ArrowLeft" ? -1 : 1);
      if (!MENU_KEYS.has(e.key)) return;
      // A field that took the focus while the menu is open (the S box, a command key's dialog) gets its spaces.
      if (e.key === " " && (e.target as Partial<Element>).matches?.("input, textarea, select, [contenteditable]")) return;
      e.stopPropagation();
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const next = nextLit(enabled, lit, e.key === "ArrowDown");
        if (next !== undefined) light(next, true);
      } else {
        // Enter or Space: it would go on to press the button that gets the focus back when the menu closes.
        e.preventDefault();
        const it = chosen && !e.repeat ? items[lit] : undefined;
        if (typeof it === "object" && "label" in it && !it.disabled && !it.unported) {
          if (!it.stay) onClose();
          it.run?.();
        }
      }
    };
    addEventListener("pointerdown", down, true);
    addEventListener("keydown", key, true);
    return () => {
      removeEventListener("pointerdown", down, true);
      removeEventListener("keydown", key, true);
    };
  }, [items, lit, chosen, onClose, anchors, onSide]);

  return (
    // A press on the menu is the menu's: the viewport it opens in would take it as a click on the model (and close the
    // menu before the row's click lands).
    <div
      ref={ref}
      data-slot="menu-popup"
      className="menu"
      role="menu"
      tabIndex={-1}
      aria-activedescendant={lit >= 0 ? `${id}-${lit}` : undefined}
      style={{ left: pos.x, top: pos.y }}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onPointerLeave={() => light(-1, false)}
    >
      {items.map((it, i) => {
        if (it === "sep") return <div key={i} className="sep" role="separator" />;
        if ("heading" in it) {
          return (
            <Fragment key={i}>
              <div className="heading" role="presentation">{it.heading}</div>
              {it.chips && (
                <div className="chips" role="group" onPointerEnter={() => light(-1, false)}>
                  {it.chips.map((c) => <button key={c.label} type="button" tabIndex={-1} aria-pressed={c.on} onClick={c.run}>{c.label}</button>)}
                </div>
              )}
            </Fragment>
          );
        }
        const why = it.unported ?? it.disabled ?? null;
        return (
          <div
            key={i}
            id={`${id}-${i}`}
            role={it.checked === undefined ? "menuitem" : "menuitemcheckbox"}
            aria-checked={it.checked}
            aria-disabled={why ? true : undefined}
            aria-expanded={it.fold?.open}
            className={`row ${why ? "disabled" : ""} ${it.unported ? "unported" : ""} ${lit === i ? "lit" : ""}`}
            title={it.tip ?? why ?? undefined}
            onPointerEnter={() => light(why ? -1 : i, false)}
            // After a press held for seconds the browser no longer lets the page open a file picker or a tab: the menu
            // stays open then, and a click picks the row.
            onPointerUp={(e) => void (endsDrag(e) && navigator.userActivation?.isActive !== false && pick(it, adds(e)))}
            onClick={(e) => pick(it, adds(e))}
          >
            {it.depth !== undefined && (
              <span className="fold" style={{ marginLeft: Math.min(it.depth, 6) * 14 }} aria-hidden="true" onClick={(e) => it.fold && (e.stopPropagation(), it.fold.run())}>
                {it.fold && (it.fold.open ? "▾" : "▸")}
              </span>
            )}
            <span className="flex w-4 shrink-0 items-center justify-center text-primary" aria-hidden="true">
              {it.icon ? <Icon id={it.icon} size={16} opacity={why ? 0.5 : 1} /> : it.checked ? "✓" : null}
            </span>
            <span className="truncate">{it.label}</span>
            {it.fold && <span className="key">{it.fold.count}</span>}
            {it.key && <Kbd className="key">{keyNames(it.key)}</Kbd>}
          </div>
        );
      })}
    </div>
  );
}
