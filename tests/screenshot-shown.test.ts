// `isolate`, `hide`, `opacity` and `transparent` of one screenshot (src/view/shown.ts, src/view/render.ts; upstream
// #34022 and #33939), drawn in software: upstream's two boxes, one over the other
// (crates/mcp/src/tests.rs headless_screenshot_hides_isolates_and_fades_bodies_for_one_picture and the transparent shot,
// and crates/engine/src/view.rs a_render_hides_isolates_and_fades_bodies_for_that_picture_only at 0b976da3), and a
// component placed twice. The tab's side is in tests/browser-parity.test.ts.

import { beforeEach, describe, expect, it } from "vitest";
import { toolContext } from "../src/mcp/context.js";
import { callTool, type ToolResult } from "../src/mcp/tool.js";
import { renderRequest, viewTools } from "../src/mcp/view.js";
import { decodeOwnPng } from "../src/project/png.js";
import { recordCalls } from "../src/runtime/record.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { headlessViewEndpoint, snapshotOf } from "../src/view/headless.js";
import { layeredPixels, type EntityPixels } from "../src/view/labels.js";
import { planesInScene } from "../src/view/planes.js";
import { pictureScene } from "../src/view/shown.js";
import { sceneOfSnapshot } from "../src/view/scene.js";
import { kernel, solver } from "./support.js";

const box = (name: string, size: number, z: number) => ({ intent: name, call: { op: "execute", id: "solid.box", params: { length: size, width: size, height: 4, center: [0, 0, z], operation: "new", name } } });

/** The view tools over a runtime holding the design the calls make. */
function served(calls: readonly unknown[]) {
  const r = recordCalls(kernel, solver, { description: "bodies", calls } as Parameters<typeof recordCalls>[2]);
  if (!r.ok) throw new Error(r.what);
  const runtime = new CadRuntime(kernel, solver);
  const opened = runtime.handle({ kind: "open", log: r.log });
  if (opened.kind !== "opened" || !opened.ok) throw new Error("the design did not open");
  const base = toolContext(runtime);
  const tools = viewTools(headlessViewEndpoint(() => snapshotOf(base)));
  const call = (name: string, args: Record<string, unknown>) => callTool(tools, name, args, { ...base, session: "a" });
  /** Upstream's picture: 320 × 200 from the top, no grid nor axes. */
  const shoot = async (extra: Record<string, unknown>) => {
    const shot = await call("screenshot", { view: "top", width: 320, height: 200, grid: false, axes: false, ...extra });
    if (shot.isError) throw new Error(shot.text);
    const info = shot.structured as { labelled: { body: string; pixel: [number, number] }[]; unlabelled: { body: string }[]; hidden: { body: string; why: string }[] };
    return { png: shot.images![0]!.data, labelled: info.labelled.map((l) => l.body), unlabelled: info.unlabelled.map((l) => l.body), hidden: info.hidden.map((h) => h.body) };
  };
  return { call, shoot, snapshot: opened.snapshot, state: () => base.state() };
}
type Served = ReturnType<typeof served>;

const refused = (r: ToolResult) => (r.structured as { error: { code: string; what: string; recovery: string } }).error;
const pixel = (png: Uint8Array, x: number, y: number) => {
  const p = decodeOwnPng(png);
  return [...p.rgba.subarray(4 * (y * p.width + x), 4 * (y * p.width + x) + 4)];
};
const alphas = (png: Uint8Array) => decodeOwnPng(png).rgba.filter((_, i) => i % 4 === 3);

describe("a screenshot's own isolate, hide and opacity", () => {
  let d: Served;
  beforeEach(() => {
    d = served([box("Rear", 18, 0), box("Front", 30, 10)]);
  });

  it("show the part under another, for that picture only", async () => {
    const before = await d.state();
    const plain = await d.shoot({ labels: "bodies" });
    expect([plain.labelled, plain.hidden]).toEqual([["Front"], ["Rear"]]);
    // Without the cover, what is under it; what the picture was asked to leave out is not listed as hidden.
    const hidden = await d.shoot({ labels: "bodies", hide: ["Front"] });
    expect([hidden.labelled, hidden.hidden]).toEqual([["Rear"], []]);
    expect(hidden.png).not.toEqual(plain.png);
    const isolated = await d.shoot({ labels: "bodies", isolate: ["Rear"] });
    expect([isolated.labelled, isolated.hidden]).toEqual([["Rear"], []]);
    expect(isolated.png).toEqual(hidden.png);
    const faded = await d.shoot({ labels: "bodies", opacity: [{ percent: 25, bodies: ["Front"] }] });
    expect(faded.png).not.toEqual(plain.png);
    expect(faded.png).not.toEqual(hidden.png);
    // Seen through its cover: in the table, with no room beside the cover's label.
    expect([faded.labelled, faded.unlabelled, faded.hidden]).toEqual([["Front"], ["Rear"], []]);
    // A solid body still covers a faded one behind it.
    const under = await d.shoot({ labels: "bodies", opacity: [{ percent: 50, bodies: ["Rear"] }] });
    expect([under.labelled, under.unlabelled, under.hidden]).toEqual([["Front"], [], ["Rear"]]);
    // The next picture and the design are as before.
    expect((await d.shoot({ labels: "bodies" })).png).toEqual(plain.png);
    expect(await d.state()).toEqual(before);
  });

  it("frame the bodies the picture shows, not the design (#39831)", async () => {
    // A speck beside a large part: fitted, it is as large as in a design of its own.
    const far = { intent: "Far", call: { op: "execute", id: "solid.box", params: { length: 10, width: 10, height: 10, center: [900, 0, 0], operation: "new", name: "Far" } } };
    const both = served([box("Near", 20, 0), far]), alone = served([far]);
    const own = (await alone.shoot({})).png;
    expect((await both.shoot({ isolate: ["Far"] })).png).toEqual(own);
    expect((await both.shoot({ hide: ["Near"] })).png).toEqual(own);
    // "fit" keeps the direction; without a view the camera stays where it is.
    const kept = await both.shoot({ view: undefined, isolate: ["Far"] });
    expect(kept.png).toEqual(own);
    const whole = await both.shoot({});
    expect((await both.shoot({ view: undefined, isolate: ["Far"] })).png).not.toEqual(own);
    expect((await both.shoot({ view: "fit", isolate: ["Far"] })).png).toEqual(own);
    // Fading leaves nothing out, and the next view frames the design again.
    const faded = await both.shoot({ opacity: [{ percent: 100, bodies: ["Near"] }] });
    expect(faded.png).toEqual(whole.png);
    // A picture of nothing frames what the design would.
    await both.shoot({ hide: ["Near", "Far"] });
    expect((await both.shoot({ view: undefined })).png).toEqual(whole.png);
  });

  it("blend a faded body at its percentage over what is behind it", async () => {
    // The middle of the top faces, both flat and lit alike: at 25% over the same colour nothing changes there, beside
    // the rear box a quarter of the cover's colour over the background.
    // A view frames what a picture shows, so the later ones keep the first one's camera.
    const at = async (extra: Record<string, unknown>, x: number, y: number) => pixel((await d.shoot(extra)).png, x, y);
    const beside = [160 + 70, 100] as const; // on Front alone: 30 mm wide where Rear is 18
    const cover = await at({}, ...beside), back = await at({ view: undefined, hide: ["Front"] }, ...beside);
    expect(cover).not.toEqual(back);
    for (const percent of [25, 60]) {
      const got = await at({ opacity: [{ percent, bodies: ["Front"] }] }, ...beside);
      // Its top and, through it, its underside: each lets 1 - p of what is behind through.
      const through = (1 - percent / 100) ** 2;
      for (let k = 0; k < 3; k++) expect(got[k]! - cover[k]!, `${percent}% ${k}`).toBeCloseTo((back[k]! - cover[k]!) * through, -1);
    }
    // 100 is as the appearance says, 0 is not drawn, and the last word on a body counts.
    const plain = await d.shoot({}), gone = await d.shoot({ view: undefined, hide: ["Front"] });
    expect((await d.shoot({ opacity: [{ percent: 100, bodies: ["Front"] }] })).png).toEqual(plain.png);
    expect((await d.shoot({ opacity: [{ percent: 0, bodies: ["Front"] }] })).png).toEqual(gone.png);
    expect((await d.shoot({ opacity: [{ percent: 0, bodies: ["Front"] }, { percent: 100, bodies: ["Front"] }] })).png).toEqual(plain.png);
  });

  it("dims the edges of what is behind a faded body as its faces dim the rest", async () => {
    // Along the middle row, Rear's right edge under Front's top: at 95% it is all but gone.
    const darkest = async (extra: Record<string, unknown>) => {
      const png = (await d.shoot(extra)).png;
      return Math.min(...Array.from({ length: 21 }, (_, i) => pixel(png, 200 + i, 100)[0]!));
    };
    const cover = await darkest({}), open = await darkest({ view: undefined, hide: ["Front"] });
    expect(open).toBeLessThan(cover - 100);
    expect(cover - (await darkest({ opacity: [{ percent: 95, bodies: ["Front"] }] }))).toBeLessThan(5);
  });

  it("counts each faded body where it shows through the others, a sliver beside them or not", () => {
    // A stands behind B but for 3 pixels; a shared pass would count those alone.
    const pass = (counted: readonly { name: string }[]): EntityPixels[] =>
      counted.map((b) => ({ body: b.name, count: b.name === "A" && counted.length > 1 ? 3 : 500, anchor: [0, 0] as const }));
    expect(layeredPixels([{ name: "A" }, { name: "B" }], () => true, pass).map((p) => [p.body, p.count])).toEqual([["A", 500], ["B", 500]]);
    // More bodies than it draws one by one: all are found a few at a time, and a pass that sees nothing ends it.
    const many = Array.from({ length: 30 }, (_, i) => ({ name: `B${i}` }));
    const few = (counted: readonly { name: string }[]): EntityPixels[] => counted.slice(0, 10).map((b) => ({ body: b.name, count: 500, anchor: [0, 0] as const }));
    expect(new Set(layeredPixels(many, () => true, few).map((p) => p.body)).size).toBe(30);
    expect(layeredPixels(many, () => true, () => [])).toEqual([]);
  });

  it("keeps a construction plane's size when it leaves out a body the plane passes through", () => {
    const s = sceneOfSnapshot(d.snapshot);
    const plane = { id: "p", frame: { origin: [0, 0, 10], normal: [0, 0, 1], xDir: [1, 0, 0], yDir: [0, 1, 0] } } as unknown as Parameters<typeof planesInScene>[0][number];
    const extent = (x: typeof s) => planesInScene([plane], 1, x)[0]!.extent;
    expect(extent(s)[2]).toBeGreaterThan(14);
    expect(extent(pictureScene(s, { hide: { names: ["Front"], paths: [] } }) as typeof s)).toEqual(extent(s));
  });

  it("apply hide after isolate, and pick in the picture as it was drawn", async () => {
    const both = await d.shoot({ labels: "bodies", isolate: ["Rear", "Front"], hide: ["Front"] });
    expect([both.labelled, both.hidden]).toEqual([["Rear"], []]);
    const pick = async () => ((await d.call("view", { id: "view.pick", params: { pixels: [[160, 100]] } })).structured as { hits: ({ body: string } | null)[] }).hits[0]?.body;
    expect(await pick()).toBe("Rear");
    await d.shoot({});
    expect(await pick()).toBe("Front");
  });

  it("refuse a name that names nothing and what is no list, and leave the camera where it was", async () => {
    await d.call("view", { id: "view.apply", params: { view: "front" } });
    const missing = await d.call("screenshot", { view: "top", hide: ["Missing"] });
    expect(refused(missing)).toMatchObject({ code: "UnresolvedReference", what: "screenshot: `hide`: no body `Missing`", recovery: "name a body of the design: Rear, Front" });
    expect(((await d.call("view", { id: "view.state" })).structured as { agent: { camera: { pitch: number } } }).agent.camera.pitch).toBe(0);
    expect(refused(await d.call("screenshot", { isolate: [["nowhere"]] })).what).toContain("no occurrence at path");
    expect(refused(await d.call("screenshot", { opacity: [{ percent: 25, bodies: ["Nothing"] }] })).what).toContain("`opacity`");
    for (const [args, says] of [
      [{ hide: [] }, "hide must list"],
      [{ hide: "Front" }, "hide must list"],
      [{ hide: [1] }, "hide must list"],
      [{ isolate: ["Rear", ["s1"]] }, "not both"],
      [{ opacity: [25] }, "each opacity entry"],
      [{ opacity: [{ percent: 25, body: "Front" }] }, "each opacity entry"],
      [{ opacity: [{ percent: 25 }] }, "give bodies, paths or both"],
      [{ opacity: [{ percent: 12.5, bodies: ["Front"] }] }, "a whole number from 0 to 100"],
      [{ opacity: [{ percent: 101, bodies: ["Front"] }] }, "a whole number from 0 to 100"],
      [{ hide: ["Front"], source: "viewport" }, "the agent's own canvas"],
      [{ transparent: true, source: "viewport" }, "the agent's own canvas"],
      [{ transparent: true, labels: "bodies" }, "cannot be used together"],
      [{ transparent: "yes" }, "true or false"],
      [{ section: true }, "section must be false, a saved section's name"],
      [{ section: { plane: "XZ" }, source: "viewport" }, "the agent's own canvas"],
    ] as const) {
      const r = renderRequest(args, null);
      expect("structured" in r && refused(r), JSON.stringify(args)).toMatchObject({ code: "BadParams" });
      expect("structured" in r && refused(r).what, JSON.stringify(args)).toContain(says);
    }
    // A section's planes are checked where the picture is made.
    for (const section of [{ offset: 2 }, { plane: "XZ", at: "low" }, { plane: "XZ", slice: -1 }, { plane: "XZ", clear: true }, [], Array(7).fill({ plane: "XZ" })]) {
      expect(refused(await d.call("screenshot", { section })), JSON.stringify(section)).toMatchObject({ code: "BadParams", what: expect.stringContaining("it must be false, a saved section's name") });
    }
    // null is not given, as upstream reads it.
    expect(renderRequest({ hide: null, isolate: null, opacity: null, section: null }, null)).not.toHaveProperty("shown");
  });

  it("shows a body the user hid when it is isolated, and says the user hid it when the picture does not name it", () => {
    const s = { ...sceneOfSnapshot(d.snapshot), hiddenBodies: new Set(["Rear"]) };
    const names = (x: typeof s) => x.snapshot!.bodies.map((b) => b.name);
    const isolated = pictureScene(s, { isolate: { names: ["Rear"], paths: [] } });
    expect([names(isolated as typeof s), [...isolated.hiddenBodies], [...isolated.picture!.leftOut]]).toEqual([["Rear"], ["Front"], ["Front"]]);
    const hidden = pictureScene(s, { hide: { names: ["Front"], paths: [] } });
    expect([names(hidden as typeof s), [...hidden.hiddenBodies], [...hidden.picture!.leftOut]]).toEqual([[], ["Rear", "Front"], ["Front"]]);
    expect(pictureScene(s, undefined)).toBe(s);
  });
});

describe("the pieces of a split body in one picture", () => {
  it("are isolated, hidden and faded one by one", async () => {
    // Cut across at z = 0, the upper piece covers the lower one from the top.
    const d = served([box("Block", 20, 0), { intent: "in two", call: { op: "execute", id: "solid.split_body", params: { body: "Block", plane: { origin: [0, 0, 0], normal: [0, 0, 1] } } } }]);
    const plain = await d.shoot({ labels: "bodies" });
    expect([plain.labelled, plain.hidden]).toEqual([["Block"], ["Block (1)"]]);
    const under = await d.shoot({ labels: "bodies", hide: ["Block"] });
    expect([under.labelled, under.hidden]).toEqual([["Block (1)"], []]);
    expect((await d.shoot({ labels: "bodies", isolate: ["Block (1)"] })).png).toEqual(under.png);
    const faded = await d.shoot({ labels: "bodies", opacity: [{ percent: 25, bodies: ["Block"] }] });
    expect([[...faded.labelled, ...faded.unlabelled].sort(), faded.hidden]).toEqual([["Block", "Block (1)"], []]);
  });
});

describe("a component's places in one picture", () => {
  // Two placements of a block, 40 mm apart, and a plate of the design's own.
  const calls = [
    { intent: "plate", call: { op: "execute", id: "solid.box", params: { length: 10, width: 10, height: 4, corner: [0, 40, 0], operation: "new", name: "Plate" } } },
    { intent: "bracket", call: { op: "execute", id: "component.create", params: { name: "Bracket" } } },
    { intent: "block", call: { op: "execute", id: "solid.box", params: { length: 10, width: 10, height: 4, operation: "new", name: "Block" } } },
    { intent: "back", call: { op: "execute", id: "component.activate", params: { component: "root" } } },
    { intent: "again", call: { op: "execute", id: "occurrence.copy", params: { component: "Bracket", translate: [40, 0, 0] } } },
  ];

  it("a body's name means it at every place, its world name or a path one of them", () => {
    const d = served(calls);
    const s = sceneOfSnapshot(d.snapshot);
    const [first, second] = d.snapshot.state.instances!["Bracket" in d.snapshot.state.instances! ? "Bracket" : Object.keys(d.snapshot.state.instances!)[0]!]!.map((i) => [...i.path]);
    const drawn = (shown: Parameters<typeof pictureScene>[1]) => pictureScene(s, shown).snapshot!.bodies.map((b) => `${b.name}${b.placement ?? 0}`);
    const t = (names: string[], paths: string[][] = []) => ({ names, paths });
    expect(drawn({ opacity: [] })).toEqual(["Plate0", "Block0", "Block1"]);
    expect(drawn({ isolate: t(["Block"]) })).toEqual(["Block0", "Block1"]);
    expect(drawn({ isolate: t(["Block (Bracket:2)"]) })).toEqual(["Block1"]);
    expect(drawn({ hide: t(["Block (Bracket:2)"]) })).toEqual(["Plate0", "Block0"]);
    expect(drawn({ isolate: t([], [first!]) })).toEqual(["Block0"]);
    expect(drawn({ hide: t(["Plate"], [first!]) })).toEqual(["Block1"]);
    // A body's percentage and its place's multiply (upstream display_opacity_multiplies_down_the_placements).
    const p = pictureScene(s, { opacity: [{ percent: 50, bodies: ["Block"], paths: [second!] }] });
    expect([...p.picture!.faded].map(([b, o]) => [b.name, b.placement ?? 0, o])).toEqual([["Block", 0, 0.5], ["Block", 1, 0.25]]);
    // Seen at one place, it is not called hidden for the other.
    expect([...pictureScene(s, { hide: t([], [first!]) }).hiddenBodies]).toEqual([]);
  });

  it("a picture of a place with no body in it is picked in as it was drawn, empty; one whose names are all gone, as the design is", () => {
    const d = served([...calls, { intent: "empty", call: { op: "execute", id: "component.create", params: { name: "Empty" } } }, { intent: "back", call: { op: "execute", id: "component.activate", params: { component: "root" } } }]);
    const s = sceneOfSnapshot(d.snapshot);
    const empty = d.snapshot.state.occurrences!.find((o) => o.name.startsWith("Empty"))!.id;
    const picked = (shown: Parameters<typeof pictureScene>[1]) => pictureScene(s, shown, true).snapshot!.bodies.length;
    expect(picked({ isolate: { names: [], paths: [[empty]] } })).toBe(0);
    expect(picked({ isolate: { names: ["Renamed since"], paths: [] } })).toBe(3);
  });
});

describe("a transparent screenshot", () => {
  it("has clear pixels around the model, solid ones on it and see-through ones where a body is faded", async () => {
    const d = served([box("Rear", 18, 0), box("Front", 30, 10)]);
    const clear = await d.shoot({ transparent: true });
    const plain = await d.shoot({});
    expect(Math.min(...alphas(clear.png))).toBe(0);
    expect(Math.min(...alphas(plain.png))).toBe(255);
    expect(pixel(clear.png, 2, 2)).toEqual([0, 0, 0, 0]);
    // On the model the picture is the ordinary one's.
    expect(pixel(clear.png, 160, 100)).toEqual(pixel(plain.png, 160, 100));
    const faded = await d.shoot({ transparent: true, isolate: ["Front"], opacity: [{ percent: 25, bodies: ["Front"] }] });
    // Two sheets of a quarter each: 1 - 0.75².
    expect(pixel(faded.png, 160, 100)[3]! / 255).toBeCloseTo(1 - 0.75 ** 2, 1);
    // In the body's own colour, not mixed with a background's.
    const own = pixel(plain.png, 160, 100);
    pixel(faded.png, 160, 100).slice(0, 3).forEach((c, i) => expect(Math.abs(c - own[i]!)).toBeLessThanOrEqual(3));
    // The guides stay unless they are left out too.
    const guides = await d.shoot({ transparent: true, grid: true, axes: true });
    expect(alphas(guides.png).filter((a) => a > 0).length).toBeGreaterThan(alphas(clear.png).filter((a) => a > 0).length);
  });
});
