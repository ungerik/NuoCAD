// The desktop edition as the app sees it (docs/plans/2026-12-20-electron-edition.md, step EL2): whether this page runs
// in it (the preload's `window.nuocadDesktop`, src/electron/api.ts), and, in the web edition, where to download it.
//
// Downloads come from GitHub Releases (owner, 2026-12-20). An asset's name carries no version, so
// `releases/latest/download/<asset>` answers the file of the newest release that has them all: the desktop workflow
// marks a release as the latest only then (docs/release.md), so the link never answers 404 while CI still builds.

import { REPOSITORY } from "./about";
import type { DesktopApi } from "../electron/api.js";
import type { MenuItem } from "./shell/Menu";

export const RELEASES = `${REPOSITORY}/releases/latest`;

/** The release assets, by system: what electron-builder names them (scripts/electron-package.ts). */
export const DESKTOP_ASSETS = {
  mac: { file: "NuoCAD-mac-arm64.dmg", label: "macOS (Apple silicon)" },
  windows: { file: "NuoCAD-win-x64.exe", label: "Windows (x64)" },
  linux: { file: "NuoCAD-linux-x64.AppImage", label: "Linux (x64 AppImage)" },
} as const;
export type DesktopSystem = keyof typeof DESKTOP_ASSETS;

export function downloadUrl(system: DesktopSystem): string {
  return `${REPOSITORY}/releases/latest/download/${DESKTOP_ASSETS[system].file}`;
}

/** The desktop API when this page runs in the desktop edition, else null. */
export function desktop(w: { readonly nuocadDesktop?: DesktopApi } = globalThis as { nuocadDesktop?: DesktopApi }): DesktopApi | null {
  const d = w.nuocadDesktop;
  return d && d.edition === "desktop" ? d : null;
}

/** The end of the NuoCAD menu: Quit, in the desktop app only (a page in a browser has nothing to quit). Windows gives
 *  the native menu's own item no key, so none is named there. Agents get no tool for it: it ends the app, with their
 *  own link, and changes neither the design nor the view (TODOS.md, the electron-edition entry). */
export function quitMenuItems(d: DesktopApi | null): MenuItem[] {
  if (!d) return [];
  return ["sep", { label: "Quit NuoCAD", ...(d.platform === "win32" ? {} : { key: "Ctrl+Q" }), tip: "A design with unsaved changes asks first", run: () => d.quit() }];
}

/** The system a browser runs on, for its download, or null when the build would not run there (a phone, an
 *  unknown system). An Intel Mac cannot be told from Apple silicon in a browser: it gets the Apple silicon build, which
 *  the label names. */
export function visitorSystem(nav: { readonly userAgent: string; readonly userAgentData?: { readonly platform?: string; readonly mobile?: boolean } }): DesktopSystem | null {
  const hinted = nav.userAgentData?.platform?.toLowerCase();
  if (nav.userAgentData?.mobile) return null;
  const ua = nav.userAgent;
  if (/iPhone|iPad|iPod|Android/i.test(ua)) return null;
  if (hinted === "macos" || (!hinted && /Macintosh|Mac OS X/i.test(ua))) return "mac";
  if (hinted === "windows" || (!hinted && /Windows/i.test(ua))) return "windows";
  if (hinted === "chrome os" || /CrOS/.test(ua)) return null;
  if (hinted === "linux" || (!hinted && /Linux|X11/i.test(ua))) return "linux";
  return null;
}

/** The Help and NuoCAD menus' item and the About window's line for the visitor's download: the file for their system, or the
 *  release page when there is none for it. */
export function desktopDownload(nav: Parameters<typeof visitorSystem>[0]): { readonly url: string; readonly tip: string } {
  const system = visitorSystem(nav);
  return system ? { url: downloadUrl(system), tip: `${DESKTOP_ASSETS[system].label}, the newest release on GitHub` } : { url: RELEASES, tip: "The newest release on GitHub: macOS, Windows and Linux" };
}
