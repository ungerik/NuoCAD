// The demo gallery's state (src/ui/demos.ts), apart from it so the app's keys and the voice note key can see the
// window is open without importing the replay.

import { create } from "zustand";
import type { Demo } from "../demos";
import type { Project } from "../../project/container";

/** The gallery's demos, whether its window is open, and the demo the replay plays (with the project it was read from,
 *  which Take over cuts), until that replay ends. */
export const useDemos = create<{ readonly list: readonly Demo[]; readonly open: boolean; readonly playing: { readonly demo: Demo; readonly project: Project } | null }>()(() => ({ list: [], open: false, playing: null }));

export function openDemos(): void {
  useDemos.setState({ open: true });
}

export function closeDemos(): void {
  useDemos.setState({ open: false });
}
