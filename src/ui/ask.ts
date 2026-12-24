// A line of text the page asks the person for (why a requirement not met is removed), in a window of its own: the
// browser's prompt() is not there in the desktop edition (Electron does not offer it), and the window looks the same in
// both editions. One question at a time: a new one cancels the one still open.

import { create } from "zustand";
import { reloadOnHotUpdate } from "./hot";
import { onDesignLeft } from "./store";

export interface AskState {
  /** The open question, each its own instance (`gen`), or none. */
  readonly question: { readonly text: string; readonly gen: number } | null;
}

export const useAsk = create<AskState>(() => ({ question: null }));

let pending: ((answer: string | null) => void) | null = null;
let gen = 0;

/** Asks `text` in the page's window: the line typed at OK, or null at Cancel (or when another question replaces it). */
export function askInPage(text: string): Promise<string | null> {
  pending?.(null);
  return new Promise((resolve) => {
    pending = resolve;
    useAsk.setState({ question: { text, gen: ++gen } });
  });
}

/** The window's OK (the line typed) or Cancel (null): answers the open question and closes the window. */
export function answerAsk(answer: string | null): void {
  const r = pending;
  pending = null;
  useAsk.setState({ question: null });
  r?.(answer);
}

// A question is about the design it was asked in.
onDesignLeft(() => {
  if (pending) answerAsk(null);
});
// It subscribes at load: a hot update reloads the page rather than subscribing twice (hot.ts).
reloadOnHotUpdate(import.meta.hot);
