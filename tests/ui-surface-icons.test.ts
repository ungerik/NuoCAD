// The timeline's icons for the surface tools (src/ui/shell/features.ts ICON, upstream crates/ui-egui/src/timeline.rs
// icon_of at b01cd951): each resolves to an icon the app has (src/ui/assets/icons, or NuoCAD's own in
// src/ui/assets/icons-nuocad), not the placeholder. Upstream's law extension icon (extend_law) is under its brand
// licence and not vendored, so a law extension shows Surface Extend's (TODOS.md).
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { featureList } from "../src/ui/shell/features";
import { ICON_TABLES, resolveIcon } from "../src/ui/icons/render";

/** A snapshot of one step per command: what featureList reads of one. */
function snapshotOf(steps: { command: string; params?: Record<string, unknown> }[]): Parameters<typeof featureList>[0] {
  return {
    steps: steps.map((s, i) => ({ stepId: `s${i}`, command: s.command, params: s.params ?? {}, intent: s.command, retracted: false })),
    state: { steps: [] },
    sketches: [],
  } as never;
}

describe("surface tool icons", () => {
  // Value: protects=a Surface Match row shows upstream's icon (continuity), and every surface tool's icon is one the
  // app has; fails_when=an icon name has no alias or SVG,
  // so Icon.tsx draws the placeholder; why_new=the 2026-12-20 pre-landing review (surface.match drew the placeholder);
  // seam=featureList; no_claim=the drawing itself.
  it("shows upstream's icons, each one the app has", () => {
    const rows = featureList(snapshotOf([{ command: "surface.match" }, { command: "surface.extend", params: { mode: "law" } }, { command: "surface.extend", params: { mode: "natural" } }]));
    expect(rows.map((r) => r.icon)).toEqual(["continuity", "surface_extend", "surface_extend"]);
    // The masters Icon.tsx draws: every SVG under the vendored and NuoCAD's own icon folders, by name.
    const masters = new Set(["src/ui/assets/icons/svg", "src/ui/assets/icons-nuocad/svg"].flatMap((root) => readdirSync(root).flatMap((d) => readdirSync(join(root, d)).map((f) => f.replace(/\.svg$/, "")))));
    const known = (icon: string) => masters.has(resolveIcon(icon, ICON_TABLES).master);
    const tools = ["stitch", "unstitch", "reverse_normal", "offset", "patch", "trim", "untrim", "extend", "ruled", "blend", "boundary", "fillet", "chamfer", "fair", "match", "revolve", "sweep", "loft"];
    const all = featureList(snapshotOf([...tools.map((t) => ({ command: `surface.${t}` })), ...["revolve", "sweep", "loft", "split_body"].map((t) => ({ command: `solid.${t}` }))]));
    expect(all.at(-1)).toMatchObject({ name: "Split1", icon: "split_body" });
    expect(all.map((r) => r.icon).filter((i) => !known(i))).toEqual([]);
  });
});
