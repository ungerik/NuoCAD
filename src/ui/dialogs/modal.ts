// What the app's modal windows (Preferences, About, the demos, the link windows…) have in common: while one is open the
// rest of the app is inert, so Tab and Shift+Tab stay in it and nothing behind it can be focused or pressed, and the
// focus goes back where it was when it closes.

import { useEffect, useRef, type RefObject } from "react";

/** The ref of a modal window's outermost element, which is modal while `open`. `opened` runs as it opens, with that
 *  element and what had the focus before; what it returns runs as it closes. The focus goes back unless `back` says no. */
export function useModalBackdrop(open: boolean, opened?: (own: HTMLElement, before: Element | null) => (() => void) | undefined, back: () => boolean = () => true): RefObject<HTMLDivElement | null> {
  const backdrop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const own = backdrop.current;
    if (!open || !own?.parentElement) return;
    const before = document.activeElement;
    const others = [...own.parentElement.children].filter((c) => c !== own && !c.hasAttribute("inert"));
    for (const c of others) c.setAttribute("inert", "");
    const closed = opened?.(own, before);
    return () => {
      closed?.();
      for (const c of others) c.removeAttribute("inert");
      if (back() && before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, [open]);
  return backdrop;
}

/** The keys while a modal window is open, before the app's own (capture): those do not run behind it. */
export function modalKeys(pressed: (e: KeyboardEvent) => void): () => void {
  const key = (e: KeyboardEvent) => {
    pressed(e);
    e.stopPropagation();
  };
  addEventListener("keydown", key, true);
  return () => removeEventListener("keydown", key, true);
}

/** A modal window that gives `first` the focus and that Esc closes. */
export function useModal(open: boolean, first: RefObject<HTMLElement | null>, close: () => void): RefObject<HTMLDivElement | null> {
  return useModalBackdrop(open, () => {
    first.current?.focus();
    return modalKeys((e) => {
      if (e.key === "Escape") e.preventDefault(), close();
    });
  });
}
