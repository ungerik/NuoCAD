// Mounts the NuoCAD app into an element of the page: the theme, the connection to the CAD runtime, the session track,
// and the React tree. The app's own entry (main.tsx) and an embedding app (the package's `nuocad/ui`) both call it.
// The app's state is one store per page, so one NuoCAD is mounted at a time.

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { Transport } from "../runtime/client.js";
import { App } from "./App.js";
import { useStore } from "./store.js";
import type { ThemeName } from "./theme.js";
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
  /** Removes the app from the element and restores the page root's style and data-theme as they were before the mount.
   *  The runtime keeps running: the host owns it (and terminates a Worker itself), and may mount NuoCAD on it again. */
  unmount(): void;
}

let mounted = false;

/** Renders NuoCAD into `element`, which it fills (give it a size). Throws when NuoCAD is mounted already. */
export function mountNuoCAD(element: HTMLElement, options: MountOptions): MountedNuoCAD {
  if (mounted) throw new Error("NuoCAD is mounted already: unmount it first (the app keeps one state per page)");
  const root = createRoot(element); // throws for an element that cannot hold the app, before anything is claimed
  mounted = true;
  let unmounted = false;
  // The theme's tokens go on the page's root element (theme.ts applyTheme); unmount gives the host its own back.
  const page = document.documentElement;
  const pageStyle = page.getAttribute("style");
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
      if (pageStyle === null) page.removeAttribute("style");
      else page.setAttribute("style", pageStyle);
      if (pageTheme === undefined) delete page.dataset["theme"];
      else page.dataset["theme"] = pageTheme;
      mounted = false;
    },
  };
}
