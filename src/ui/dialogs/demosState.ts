// The demo gallery's state (src/ui/demos.ts), apart from it so the app's keys and the voice note key can see the
// window is open without importing the replay.

import { create } from "zustand";
import type { Demo } from "../demos";

export const useDemos = create<{ readonly list: readonly Demo[]; readonly open: boolean }>()(() => ({ list: [], open: false }));

export function openDemos(): void {
  useDemos.setState({ open: true });
}

export function closeDemos(): void {
  useDemos.setState({ open: false });
}
