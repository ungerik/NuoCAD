// The viewport's right-click menu over empty space (ui-egui context_menu.rs viewport_items): Create Sketch first, then a
// separator, as on a plane (upstream #3032); on empty space it is the toolbar's Create Sketch, which waits for the plane
// clicked next.
// Upstream read at solidcraft 578451de (ATTRIBUTION.md).

import { start } from "../actions";
import type { MenuItem } from "../shell/Menu";

/** What the empty-space items run that lives in the viewport (fitting the view, the home view, the origin's toggle). */
export interface EmptySpaceActions {
  readonly fit: () => void;
  readonly home: () => void;
  readonly showOrigin: boolean;
  readonly setShowOrigin: (on: boolean) => void;
}

export function emptySpaceItems(a: EmptySpaceActions): MenuItem[] {
  return [
    { label: "Create Sketch", icon: "sketch", run: () => void start("sketch.create") },
    "sep",
    { label: "Fit", icon: "fit", key: "F6", run: a.fit },
    { label: "Home View", icon: "home", run: a.home },
    "sep",
    { label: "Extrude", icon: "extrude", key: "E", run: () => void start("solid.extrude") },
    { label: "Fillet", icon: "fillet", key: "F", run: () => void start("solid.fillet") },
    "sep",
    { label: "Undo", key: "Ctrl+Z", run: () => void start("edit.undo") },
    { label: "Redo", key: "Ctrl+Y", run: () => void start("edit.redo") },
    "sep",
    { label: a.showOrigin ? "Hide Origin" : "Show Origin", run: () => a.setShowOrigin(!a.showOrigin) },
  ];
}
