// The desktop app's updates as the page shows them (docs/plans/2026-12-20-electron-edition.md, step EL5): the main
// process checks, downloads and installs (src/electron/updates.ts); the page tells it whether to check by itself
// (Preferences › General › Check for updates automatically), offers Help › Check for Updates and, once a version is
// downloaded, Restart to Update (or, where the app cannot replace itself, the new version's download), and says in the
// status bar when one is ready.
//
// Not offered to agents: an update is the installed app's, not the design's or the view's, and preferences have no MCP
// tool in either edition (TODOS.md, the electron-edition entry).

import { create } from "zustand";
import type { DesktopApi, UpdateState } from "../electron/api.js";
import { openTab, REPOSITORY } from "./about";
import { prefs, usePrefs } from "./prefs";
import type { MenuItem } from "./shell/Menu";
import { useStore } from "./store";

export const useUpdates = create<{ readonly state: UpdateState | null }>()(() => ({ state: null }));

/** The page a release has on GitHub. */
export function releaseUrl(version: string): string {
  return `${REPOSITORY}/releases/tag/v${version}`;
}

/** What the status bar says when the state moves on to `next`; null: nothing worth a word. */
export function updateNews(before: UpdateState | null, next: UpdateState): string | null {
  if (next.phase === before?.phase && next.version === before?.version) return null;
  const named = next.version ? `NuoCAD ${next.version}` : "A new NuoCAD";
  if (next.phase === "ready") return `${named} is ready: it installs when you quit, or now by Help › Restart to Update`;
  if (next.phase === "available") return next.version ? `${named} is out: Help › Download ${named}` : `${named} is out`;
  return null;
}

/** The answer Help › Check for Updates shows. */
export function checkAnswer(s: UpdateState): { text: string; error: boolean } {
  switch (s.phase) {
    case "none":
      return { text: "NuoCAD is up to date", error: false };
    case "downloading":
      return { text: `Downloading NuoCAD ${s.version ?? ""} (${s.percent ?? 0}%)`, error: false };
    case "ready":
    case "available":
      return { text: updateNews(null, s)!, error: false };
    case "error":
      return { text: `Check for Updates: ${s.message ?? "failed"}`, error: true };
    default:
      return { text: "Checking for updates…", error: false };
  }
}

/** The Help and NuoCAD menus' update items in the desktop app. */
export function updateMenuItems(d: DesktopApi | null, s: UpdateState | null): MenuItem[] {
  if (!d || !s || s.mode === "off") return [];
  const items: MenuItem[] = [
    {
      label: "Check for Updates",
      tip: "Ask GitHub Releases whether a newer NuoCAD is out",
      run: () =>
        void d.updates.check().then((now) => {
          const a = checkAnswer(now);
          useStore.getState().say(a.text, a.error);
        }),
    },
  ];
  if (s.phase === "ready" && s.mode === "install") items.push({ label: `Restart to Update${s.version ? ` (${s.version})` : ""}`, tip: "Quit NuoCAD, install the new version and start it again (a design with unsaved changes asks first)", run: () => d.updates.install() });
  if (s.phase === "available" && s.version) {
    const v = s.version;
    items.push({ label: `Download NuoCAD ${v}`, tip: "This build cannot replace itself: open the new version's downloads", run: () => openTab(releaseUrl(v)) });
  }
  return items;
}

/** Links the page to the main process's updates: the preference out, the state in (src/ui/main.tsx, in the desktop app). */
export function followUpdates(d: DesktopApi): void {
  d.updates.onState((next) => {
    const news = updateNews(useUpdates.getState().state, next);
    useUpdates.setState({ state: next });
    if (news) useStore.getState().say(news);
  });
  void d.updates.state().then((s) => s && useUpdates.setState({ state: s }));
  let told: boolean | null = null;
  const tell = () => {
    const auto = prefs().check_for_updates;
    if (auto !== told) (told = auto), d.updates.setAuto(auto);
  };
  tell();
  usePrefs.subscribe(tell);
}
