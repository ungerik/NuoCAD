// Mounts the NuoCAD app into an element of the page: the theme, the connection to the CAD runtime, the session track,
// and the React tree. The app's own entry (main.tsx) and an embedding app (the package's `nuocad/ui`) both call it.
// The app's state is one store per page, so one NuoCAD is mounted at a time.

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { Transport } from "../runtime/client.js";
import { App } from "./App.js";
import { useStore } from "./store.js";
import { THEMES, type ThemeName } from "./theme.js";
import { recorder } from "./track.js";

export interface MountOptions {
  /** The CAD runtime's end of the protocol: a Worker running `serveRuntime` (`nuocad/worker`), or any transport with
   *  the same shape. */
  readonly runtime: Transport | Worker;
  /** The colour theme; default dark, as upstream starts. */
  readonly theme?: ThemeName;
}

export interface MountedNuoCAD {
  /** Resolves once the connection attempt ended: the runtime answered its first snapshot, or it did not start, which
   *  the app shows with its reason (it does not reject). */
  readonly ready: Promise<void>;
  /** Removes the app from the element and puts the theme properties and data-theme of the page root back as they were
   *  before the mount. The runtime keeps running: the host owns it (and terminates a Worker itself), and may mount NuoCAD
   *  on it again. */
  unmount(): void;
}

let mounted = false;
/** The runtime the page's app state belongs to: the store holds its design, its file, its queued edits and its replay,
 *  so the app mounts again only on that runtime (one whose state the store does not hold would be shown another's). */
let pageRuntime: MountOptions["runtime"] | null = null;
/** What applyTheme (theme.ts) sets on the page root: the tokens as custom properties, color-scheme and accent-color. */
const THEME_PROPERTIES = [...new Set([...Object.keys(THEMES.dark), ...Object.keys(THEMES.light)].map((k) => `--${k}`)), "color-scheme", "accent-color"];

/** Renders NuoCAD into `element`, which it fills (give it a size). Throws when NuoCAD is mounted already, and when it is
 *  mounted again on another runtime than the first (reload the page to use another runtime). */
export function mountNuoCAD(element: HTMLElement, options: MountOptions): MountedNuoCAD {
  if (mounted) throw new Error("NuoCAD is mounted already: unmount it first (the app keeps one state per page)");
  if (pageRuntime !== null && pageRuntime !== options.runtime) {
    throw new Error("NuoCAD mounts again only on the runtime it was first mounted on: the app's state holds that runtime's design (reload the page to use another runtime)");
  }
  const root = createRoot(element); // throws for an element that cannot hold the app, before anything is claimed
  mounted = true;
  pageRuntime = options.runtime;
  let unmounted = false;
  // The theme goes on the page's root element (theme.ts applyTheme); unmount puts back what was there before, for those
  // properties only, so the host's own inline styles stay as the host left them.
  const page = document.documentElement;
  const pageProperties = THEME_PROPERTIES.map((name) => [name, page.style.getPropertyValue(name), page.style.getPropertyPriority(name)] as const);
  const pageTheme = page.dataset["theme"];
  // Through the store, so the viewport, icons and overlays (which read the store's theme) match the stylesheet.
  useStore.getState().setTheme(options.theme ?? "dark");
  // The session track records from the first snapshot on (src/ui/track.ts), unless the app was removed meanwhile.
  const ready = useStore
    .getState()
    .connect(options.runtime as unknown as Transport)
    .then(() => {
      if (!unmounted) recorder.start();
    });
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  return {
    ready,
    unmount() {
      if (unmounted) return;
      unmounted = true;
      recorder.dispose(); // its store and camera subscriptions would outlive the app
      root.unmount();
      for (const [name, value, priority] of pageProperties) {
        if (value === "") page.style.removeProperty(name);
        else page.style.setProperty(name, value, priority);
      }
      if (page.getAttribute("style") === "") page.removeAttribute("style");
      if (pageTheme === undefined) delete page.dataset["theme"];
      else page.dataset["theme"] = pageTheme;
      mounted = false;
    },
  };
}
