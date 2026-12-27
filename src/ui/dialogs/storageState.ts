// Modal state and save-back hooks for SaveDialog / LoadDialog (src/ui/storage.ts), kept in a leaf module
// (like demosState.ts) so keys.ts, voice.ts, Menu.tsx, Viewport.tsx, and file.ts never create a circular import.

import { create } from "zustand";

export const useStorageDialog = create<{ readonly dialog: "save" | "load" | null }>()(() => ({ dialog: null }));

export interface StorageHooks {
  saveCurrent(): Promise<boolean | null>;
  clearCurrent(): void;
  /** The preview picture for a Save without the dialog (applyAutoPreview): undefined keeps the design's. */
  freshPreview(): Promise<Uint8Array | null | undefined>;
  /** Opens the Save or Load dialog (File > Save As… and Open…). */
  openDialog(kind: "save" | "load"): void;
}

let hooks: StorageHooks | null = null;

export function registerStorageHooks(next: StorageHooks | null): void {
  hooks = next;
}

export function getStorageHooks(): StorageHooks | null {
  return hooks;
}
