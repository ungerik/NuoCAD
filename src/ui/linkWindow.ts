// The windows of design links (dialogs/LinkWindow.tsx, docs/plans/2026-12-27-design-links.md): a question with its
// buttons (unsaved changes, another site, a link that did not finish last time), what went wrong, and the notice that a
// linked design is still building. State only, so keys.ts sees that a window is open.

import { create } from "zustand";
import type { LinkOptions } from "../project/link";
import type { Demo } from "./demos";

export interface LinkChoice<T extends string = string> {
  readonly id: T;
  readonly label: string;
  /** The button Enter presses, drawn as the main one. */
  readonly primary?: boolean;
  /** Runs in the click itself: a tab opened later is a pop-up the browser blocks. */
  readonly now?: () => void;
}

export interface LinkQuestion {
  readonly title: string;
  readonly text: readonly string[];
  readonly choices: readonly LinkChoice[];
}

export interface LinkWindowState {
  readonly question: LinkQuestion | null;
  /** The linked design still building after BUILD_PATIENCE_MS: its name, for the notice with Stop. */
  readonly building: string | null;
}

export const useLinkWindow = create<LinkWindowState>(() => ({ question: null, building: null }));

let pending: ((id: string | null) => void) | null = null;

/** Asks with buttons; the one pressed, or null for Esc (or another question in its place). */
export function askLink<T extends string>(title: string, text: readonly string[], choices: readonly LinkChoice<T>[]): Promise<T | null> {
  pending?.(null);
  return new Promise((resolve) => {
    pending = resolve as (id: string | null) => void;
    useLinkWindow.setState({ question: { title, text, choices } });
  });
}

/** Says why a link did not open. */
export async function tellLink(title: string, ...text: string[]): Promise<void> {
  await askLink(title, text, [{ id: "ok", label: "OK", primary: true }]);
}

export function answerLink(id: string | null): void {
  const r = pending;
  pending = null;
  useLinkWindow.setState({ question: null });
  r?.(id);
}

/** Which window is open: Copy Link for the design (null) or a demo, or Open Link. `asked` counts the openings of Copy
 *  Link: one asked for while it is open (by an agent, after it changed the design) makes the link anew. */
export const useCopyLink = create<{ readonly open: "copy" | "open" | null; readonly demo: Demo | null; readonly options: LinkOptions; readonly asked: number }>(() => ({ open: null, demo: null, options: {}, asked: 0 }));

/** `options`: what the link says to begin with (an agent asked for it). */
export function openCopyLink(demo: Demo | null = null, options: LinkOptions = {}): void {
  useCopyLink.setState((s) => ({ open: "copy", demo, options, asked: s.asked + 1 }));
}
export function openOpenLink(): void {
  useCopyLink.setState({ open: "open", demo: null });
}
export function closeCopyLink(): void {
  useCopyLink.setState({ open: null, demo: null });
}
