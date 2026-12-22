// Shared check for whether any app-level modal window is currently open (Preferences, Demos, About, MCP Tutorial,
// the storage Save and Open dialogs).
// Used by early capture-phase listeners (keys.ts, voice.ts) so shortcuts and voice recording never run behind a modal.

import { useAbout } from "./about";
import { useDemos } from "./dialogs/demosState";
import { usePrefsWindow } from "./dialogs/prefsPages";
import { useMcpTutorial } from "./mcpTutorial";
import { useStorageDialog } from "./dialogs/storageState";

export function anyModalOpen(): boolean {
  return (
    usePrefsWindow.getState().open ||
    useDemos.getState().open ||
    useAbout.getState().open ||
    useMcpTutorial.getState().open ||
    useStorageDialog.getState().dialog !== null
  );
}
