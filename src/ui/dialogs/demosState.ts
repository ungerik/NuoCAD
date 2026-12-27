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

/** The gallery's demos, whether its window is open and what picking a demo does there (`watch`: Help › Demos… plays it;
 *  `open`: File › Open Demo Design… opens its finished design), and what the replay plays (with the project it was read
 *  from, which Take over cuts), until that replay ends. */
export const useDemos = create<{ readonly list: readonly Demo[]; readonly open: boolean; readonly mode: "watch" | "open"; readonly playing: { readonly demo: Watched; readonly project: Project; readonly watch: WatchOptions } | null }>()(() => ({ list: [], open: false, mode: "watch", playing: null }));

/** Help › Demos…: the gallery, to watch a demo. */
export function openDemos(): void {
  useDemos.setState({ open: true, mode: "watch" });
}

/** File › Open Demo Design…: the gallery, to open a demo's finished design without watching it. */
export function chooseDemoDesign(): void {
  useDemos.setState({ open: true, mode: "open" });
}

export function closeDemos(): void {
  useDemos.setState({ open: false });
}
