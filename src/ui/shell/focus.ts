// Keyboard focus for the shell's popups (TODOS "Accessibility of the app shell"): a menu or dialog gives the focus
// back to where it was when it closes. Dialogs are not modal (the viewport takes picks while one is open, as upstream's
// do), so they take the focus only when nothing else has it, and Tab is free to leave them.

import { useEffect, type RefObject } from "react";

/** Where the focus goes back to when a popup closes: where it was before it opened, if that is still on the page and the
 *  focus is still the popup's (inside it, or lost to the body when the popup left the page). */
export function focusToRestore(before: Element | null, now: Element | null, popup: Element | null): HTMLElement | null {
  if (!(before instanceof HTMLElement) || !before.isConnected || before === document.body) return null;
  return now === null || now === document.body || Boolean(popup?.contains(now)) ? before : null;
}

/** A dialog's focus: it takes it on opening when nothing has it (so a screen reader reads the dialog, and Tab goes into
 *  its fields), and gives it back on closing. */
export function useDialogFocus(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const before = document.activeElement;
    const dialog = ref.current;
    if (before === null || before === document.body) dialog?.focus({ preventScroll: true });
    return () => focusToRestore(before, document.activeElement, dialog)?.focus({ preventScroll: true });
  }, []);
}
