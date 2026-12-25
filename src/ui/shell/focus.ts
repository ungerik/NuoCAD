// Keyboard focus for the shell's popups (TODOS "Accessibility of the app shell"): a menu or dialog gives the focus
// back to where it was when it closes. Dialogs are not modal (the viewport takes picks while one is open, as upstream's
// do), so they take the focus only from nothing or from a button, and Tab is free to leave them.

import { useEffect, type RefObject } from "react";

/** The class a window beside the command dialog carries (Dialogs.tsx Frame): the app's own keys (keys.ts) leave a key
 *  pressed in it alone, as they leave a field's. */
export const WINDOW_CLASS = "dialog-window";

/** The class of the Sketch Report window, which stands beside the tools: with the focus in it the arrow keys leave the
 *  view alone (keys.ts), and every other key still reaches the app. */
export const REPORT_CLASS = "report-window";

/** Where the focus goes back to when a popup closes: where it was before it opened, if that is still on the page and the
 *  focus is still the popup's (inside it, or lost to the body when the popup left the page). */
export function focusToRestore(before: Element | null, now: Element | null, popup: Element | null): HTMLElement | null {
  if (!(before instanceof HTMLElement) || !before.isConnected || before === document.body) return null;
  return now === null || now === document.body || Boolean(popup?.contains(now)) ? before : null;
}

/** Whether a dialog opening takes the focus from `el`: from nothing, and from a button, which holds it only because it
 *  was pressed (the toolbar button or the menu's opener that started the command; a browser focuses a clicked button).
 *  A field keeps it (a value box on the canvas). */
function dialogTakesFocus(el: Element | null): boolean {
  return el === null || el === document.body || el instanceof HTMLButtonElement;
}

/** A dialog's focus while it is `open`: it takes it on opening (dialogTakesFocus; so a screen reader reads the dialog, Tab goes into its
 *  fields, and Esc and Enter reach it), and gives it back on closing. */
export function useDialogFocus(ref: RefObject<HTMLElement | null>, open = true): void {
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement;
    const dialog = ref.current;
    if (dialogTakesFocus(before)) dialog?.focus({ preventScroll: true });
    return () => focusToRestore(before, document.activeElement, dialog)?.focus({ preventScroll: true });
  }, [open]);
}
