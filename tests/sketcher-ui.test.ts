// The sketch tools behaving as upstream's do (package 7 of the "Sketch by hand" milestone): what a person sees and
// clicks in the sketcher, driven through the store and the tool state machine as the viewport drives them.

import { describe, expect, it } from "vitest";
import { useStore } from "../src/ui/store.js";
import { emptySpaceItems } from "../src/ui/viewport/menus.js";
import { connected } from "./ui-support.js";

/** The labels of a menu, separators as "-". */
function labels(items: ReturnType<typeof emptySpaceItems>): string[] {
  return items.map((i) => (i === "sep" ? "-" : "label" in i ? i.label : i.heading));
}

describe("the right-click menu over empty space", () => {
  // Value: protects=upstream a8051760 (#3032): empty space leads with Create Sketch, then a separator, offered once, and
  // it starts the toolbar's Create Sketch, which waits for a plane; fails_when=the item is missing, not first, or opens
  // a sketch on a plane nobody picked; why_new=package 7 (small UI ports); seam=the menu's item list.
  it("leads with Create Sketch, which waits for the plane clicked next", async () => {
    await connected();
    const items = emptySpaceItems({ fit: () => {}, home: () => {}, showOrigin: false, setShowOrigin: () => {} });
    const names = labels(items);
    expect(names.slice(0, 3)).toEqual(["Create Sketch", "-", "Fit"]);
    expect(names.filter((l) => l === "Create Sketch")).toHaveLength(1);
    const create = items[0] as { run: () => void };
    create.run();
    await new Promise((r) => setTimeout(r, 0));
    expect(useStore.getState().dialog?.kind).toBe("createSketch");
    expect(useStore.getState().snapshot?.state.activeSketch ?? null).toBeNull();
  });
});
