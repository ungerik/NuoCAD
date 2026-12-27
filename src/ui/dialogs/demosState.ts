// The demo gallery's state (src/ui/demos.ts), apart from it so the app's keys and the voice note key can see the
// window is open without importing the replay.

import { create } from "zustand";
import type { Demo } from "../demos";
import type { Project } from "../../project/container";

/** What a replay watched with the banner plays: a demo of the gallery, or a design a link opened (src/ui/openLink.ts). */
export type Watched = Pick<Demo, "name" | "title" | "load">;

/** How it is watched, beyond the pace. */
export interface WatchOptions {
  /** Which words the banner uses: "Demo playing" or "Playing <name>". */
  readonly kind: "demo" | "design";
  /** Shown finished (or at the step `at`), not played. */
  readonly view?: boolean;
  /** Only the 3D view and what plays it, for presenting. */
  readonly bare?: boolean;
  /** Played again from the start after each end. */
  readonly loop?: boolean;
}

/** The gallery's demos, whether its window is open, and what the replay plays (with the project it was read from, which
 *  Take over cuts), until that replay ends. */
export const useDemos = create<{ readonly list: readonly Demo[]; readonly open: boolean; readonly playing: { readonly demo: Watched; readonly project: Project; readonly watch: WatchOptions } | null }>()(() => ({ list: [], open: false, playing: null }));

export function openDemos(): void {
  useDemos.setState({ open: true });
}

export function closeDemos(): void {
  useDemos.setState({ open: false });
}
