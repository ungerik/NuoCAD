// What the desktop edition's preload gives the page (docs/plans/2026-12-20-electron-edition.md): `window.nuocadDesktop`,
// the one narrow API between the renderer and the main process (design.md "Local MCP in browser and Electron": Node
// integration off, context isolation and the sandbox on, IPC senders and payloads validated). Types and channel names
// only, no Electron: the preload, the main process and the app all import this file.

/** The IPC channels, each one way and named here only. */
export const CHANNELS = {
  /** renderer → main, once: the app mounted and its runtime answered (null) or did not start (why). */
  ready: "nuocad:ready",
  /** renderer → main: the open design's name and whether it has unsaved changes, for the window's title. */
  document: "nuocad:document",
} as const;

/** The longest design name the window's title takes. */
export const MAX_TITLE = 200;

export interface DesktopApi {
  readonly edition: "desktop";
  /** The app's version (package.json). */
  readonly version: string;
  /** The operating system: "darwin", "win32" or "linux". */
  readonly platform: string;
  /** The app mounted and its runtime answered its first snapshot (null), or did not start (why). */
  ready(problem: string | null): void;
  /** The open design's name and whether it has changes not saved: the window's title, and on macOS its edited mark. */
  document(name: string, edited: boolean): void;
}

declare global {
  interface Window {
    /** Set by the desktop edition's preload; absent in the browser. */
    readonly nuocadDesktop?: DesktopApi;
  }
}
