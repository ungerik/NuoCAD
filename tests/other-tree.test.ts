// The lines of Select Other's list (src/ui/viewport/otherTree.ts) against upstream's select_other.rs build_display_rows,
// spans_components, shows_filters and can_group_rows, read at solidcraft 0b976da3.

import { describe, expect, it } from "vitest";
import { chipsOf, linesOf, type Group, type TreeRow } from "../src/ui/viewport/otherTree.js";

const part = (name: string): Group => ({ key: `component:${name}`, name, kind: "component", place: [name] });
const body = (name: string): Group => ({ key: `body:${name}`, name, kind: "body" });
const face = (n: number, ...groups: Group[]): TreeRow => ({ label: `Face ${n} · ${groups.at(-1)!.name}`, short: `Face ${n}`, icon: "presspull", category: "faces", groups });
const whole = (...groups: Group[]): TreeRow => ({ label: `Body · ${groups.at(-1)!.name}`, short: groups.at(-1)!.name, icon: "body", category: "bodies", groups, own: true });
const plane: TreeRow = { label: "XY Plane", short: "XY Plane", icon: "plane", category: "construction", groups: [] };
const none = new Set<string>();
const text = (rows: TreeRow[], filter: Parameters<typeof linesOf>[1] = null, folded: ReadonlySet<string> = none) => linesOf(rows, filter, folded).map((l) => `${"  ".repeat(l.depth)}${l.label}${l.fold ? ` ${l.fold.open ? "-" : "+"}${l.fold.count}` : ""}`);

describe("the lines of Select Other's list", () => {
  it("are plain for one component, planes and several bodies included, and no chip or its filter applies", () => {
    const rows = [face(1, body("A")), whole(body("A")), face(2, body("B")), plane];
    expect(chipsOf(rows)).toEqual([]);
    expect(text(rows, "faces")).toEqual(["Face 1 · A", "Body · A", "Face 2 · B", "XY Plane"]);
    const inside = [face(1, part("P"), body("A")), whole(part("P"), body("A"))];
    expect(text(inside)).toEqual(["Face 1 · A", "Body · A"]);
  });

  it("are grouped by component and body once they belong to several, a body's own row heading its group", () => {
    const rows = [face(1, part("P"), part("Q"), body("A")), whole(part("P"), part("Q"), body("A")), face(2, body("B")), plane];
    expect(chipsOf(rows).map((c) => c.text)).toEqual(["All 4", "Faces 2", "Bodies 1", "Construction 1"]);
    expect(text(rows)).toEqual(["P -2", "  Q -2", "    A -1", "      Face 1", "B -1", "  Face 2", "XY Plane"]);
    expect(linesOf(rows, null, none)[2]).toMatchObject({ row: 1, tip: "Body · A" });
    expect(text(rows, null, new Set(["component:Q", "body:B"]))).toEqual(["P -2", "  Q +2", "B +1", "XY Plane"]);
  });

  it("show only the kind of the chip that is on", () => {
    const rows = [face(1, part("P"), body("A")), whole(part("P"), body("A")), face(2, body("B")), face(3, body("B")), whole(body("B"))];
    expect(text(rows, "bodies")).toEqual(["P -1", "  A", "B"]);
    expect(text(rows, "faces")).toEqual(["P -1", "  A -1", "    Face 1", "B -2", "  Face 2", "  Face 3"]);
    // One kind under the pointer: groups without chips.
    const faces = [face(1, part("P"), body("A")), face(2, body("B"))];
    expect(chipsOf(faces)).toEqual([]);
    expect(text(faces)).toEqual(["P -1", "  A -1", "    Face 1", "B -1", "  Face 2"]);
  });
});
