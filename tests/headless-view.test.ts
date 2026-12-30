// The picture drawn without a browser (src/view/render.ts and src/view/font.ts, docs/plans/2026-12-18-agent-views.md
// step V4): the same labels the tab's WebGL picture gets for the same design and camera (a plate, a pin beside it and
// a guide line, the design the V3 live check used), picks at a label's pixel that land on its entity, bodies the user
// hid left out, the grid and origin, the label font's pills, and the view tools over it as nuocad-mcp serves them.

import { beforeAll, describe, expect, it } from "vitest";
import { decodeOwnPng, encodePng } from "../src/project/png.js";
import { recordCalls } from "../src/runtime/record.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import tokens from "../src/ui/generated/theme-tokens.json";
import * as theme from "../src/ui/theme.js";
import { PALETTE, PALETTE_LIGHT } from "../src/view/palette.js";
import { DEFAULT_CAMERA } from "../src/ui/viewport/camera.js";
import { labelAnswer, pickPixels } from "../src/view/answers.js";
import { turned } from "../src/view/cameras.js";
import { textWidth, writeLabel, type Box, type Rgba } from "../src/view/font.js";
import { screenFor } from "../src/view/project.js";
import { renderScene } from "../src/view/render.js";
import { sceneBounds, sceneOfSnapshot, type ViewScene } from "../src/view/scene.js";
import { SCENE_TOOL, SHOW_TOOL, viewTools, type LabelKind } from "../src/mcp/view.js";
import { toolContext } from "../src/mcp/context.js";
import { callTool, type ToolResult } from "../src/mcp/tool.js";
import { headlessViewEndpoint, snapshotOf, type HeadlessViewOptions } from "../src/view/headless.js";
import type { Snapshot } from "../src/runtime/protocol.js";
import { kernel, solver } from "./support.js";

const W = 960, H = 600;

let recordedLog: string;

function design(): Snapshot {
  const r = recordCalls(kernel, solver, {
    description: "plate, pin and a guide line",
    calls: [
      { intent: "plate sketch", call: { op: "sketch.create", params: { plane: "XY" } } },
      { intent: "plate outline", call: { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } } },
      { intent: "finish", call: { op: "sketch.finish", params: {} } },
      { intent: "plate", call: { op: "solid.extrude", params: { distance: 12, name: "Plate" } } },
      { intent: "pin sketch", call: { op: "sketch.create", params: { plane: "XY" } } },
      { intent: "pin outline", call: { op: "sketch.edit", command: "sketch.circle.center", params: { center: [60, 15], radius: 6 } } },
      { intent: "finish", call: { op: "sketch.finish", params: {} } },
      { intent: "pin", call: { op: "solid.extrude", params: { distance: 30, name: "Pin" } } },
      { intent: "guide sketch", call: { op: "sketch.create", params: { plane: "XY" } } },
      { intent: "guide line", call: { op: "sketch.edit", command: "sketch.line", params: { points: [[-20, -10], [80, -10]] } } },
      { intent: "finish", call: { op: "sketch.finish", params: {} } },
    ],
  });
  if (!r.ok) throw new Error(r.what);
  recordedLog = r.log;
  const opened = new CadRuntime(kernel, solver).handle({ kind: "open", log: r.log });
  if (opened.kind !== "opened" || !opened.ok) throw new Error("the design did not open");
  return opened.snapshot;
}

let snapshot: Snapshot;
beforeAll(() => {
  snapshot = design();
});

/** The picture from a standard view with `labels` written on it, as a headless view.render draws it. */
function picture(s: ViewScene, name: "iso" | "top", labels: LabelKind, perspective = false) {
  const c = turned({ ...DEFAULT_CAMERA, ...(perspective ? { perspective: true, fov: 0.7 } : {}) }, name, W / H, sceneBounds(s));
  const pic = renderScene(s, c, W, H, labels === "sketch" ? null : labels);
  const screen = screenFor(c, W, H);
  const taken: Box[] = [];
  const answer = labelAnswer(labels, s, pic.pixels, screen, (tag, at) => writeLabel(pic.img, tag, at, taken));
  return { ...pic, screen, answer };
}

const pixel = (img: Rgba, x: number, y: number) => [...img.data.subarray(4 * (y * img.width + x), 4 * (y * img.width + x) + 3)];
const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

describe("a picture drawn without a browser", () => {
  let s: ViewScene;
  beforeAll(() => {
    s = sceneOfSnapshot(snapshot);
  });

  it("numbers the faces seen from iso as the tab does, and a pick at a label's pixel lands on its face", () => {
    const { answer, screen } = picture(s, "iso", "faces");
    // Written largest first; numbered by body name, then index.
    expect(answer.labelled.map((l) => [l.label, l.body, l.index])).toEqual([
      ["F5", "Plate", 5],
      ["F1", "Pin", 0],
      ["F3", "Plate", 0],
      ["F4", "Plate", 1],
      ["F2", "Pin", 2],
    ]);
    expect(answer.unlabelled).toEqual([]);
    const hits = pickPixels(answer.labelled.map((l) => l.pixel), screen, s, sceneBounds(s));
    expect(hits.map((h) => h && [h.body, h.face])).toEqual(answer.labelled.map((l) => [l.body, l.index]));
  });

  it("labels the edges in sight and none of the plate's back corner", () => {
    const { answer } = picture(s, "iso", "edges");
    expect(answer.labelled).toHaveLength(11);
    const plate = answer.labelled.filter((l) => l.body === "Plate").map((l) => l.index);
    // Edges 4, 7 and 8 meet at the corner turned away from the iso camera; edge 10 shows a single pixel past the plate.
    for (const back of [4, 7, 8, 10]) expect(plate).not.toContain(back);
    expect(answer.labelled.filter((l) => l.body === "Pin").map((l) => l.index).sort()).toEqual([0, 1, 2]);
  });

  it("draws the background, the bodies and the sketch line in the theme's colours", () => {
    const { img, answer, screen } = picture(s, "top", "sketch");
    expect(answer.labelled.map((l) => [l.label, l.kind])).toEqual([["l1", "sketch_curve"]]);
    expect(pixel(img, 2, 2)).toEqual(hex(tokens.dark.viewport_top));
    // The guide line is y = -10, below the plate: a column through it, away from its label, crosses the line's colour.
    const line = answer.labelled[0]!.pixel;
    const column = Array.from({ length: 9 }, (_, k) => pixel(img, Math.round(line[0]) - 200, Math.round(line[1]) - 4 + k));
    expect(column.some((p) => p.every((v, i) => Math.abs(v - hex(tokens.dark.sketch_fixed)[i]!) < 40))).toBe(true);
    // The plate's top seen from above is a grey lit by the key light: brighter than the background, never coloured.
    const at = screen.toPixel([20, 15, 12])!;
    const top = pixel(img, Math.round(at.x), Math.round(at.y));
    expect(Math.max(...top) - Math.min(...top)).toBeLessThan(16);
    expect(top[0]!).toBeGreaterThan(hex(tokens.dark.viewport_top)[0]! + 40);
  });

  // Value: protects=a shown sketch is drawn through the bodies in front of it (upstream #34800), here as in the viewport;
  // fails_when=the picture an agent gets hides a sketch the user sees; why_new=solidcraft port at 0b976da3;
  // seam=renderScene over a recorded design, its guide line put under the plate.
  it("draws a shown sketch through the body over it", () => {
    const guide = s.snapshot!.sketches.at(-1)!;
    const under = { ...s, snapshot: { ...s.snapshot!, sketches: [...s.snapshot!.sketches.slice(0, -1), { ...guide, frame: { ...guide.frame, origin: [0, 25, 0] as const } }] } };
    const { img, screen } = picture(under, "top", "bodies");
    const at = screen.toPixel([30, 15, 0])!; // 12 mm below the plate's top, away from its label in the middle
    const column = Array.from({ length: 5 }, (_, k) => pixel(img, Math.round(at.x), Math.round(at.y) - 2 + k));
    expect(column.some((p) => p.every((v, i) => Math.abs(v - hex(tokens.dark.sketch_fixed)[i]!) < 40)), JSON.stringify(column)).toBe(true);
  });

  it("draws in perspective too, and encodes as a PNG the size asked for", () => {
    const { img, answer } = picture(s, "iso", "bodies", true);
    expect(answer.labelled.map((l) => l.label).sort()).toEqual(["Pin", "Plate"]);
    const png = decodeOwnPng(encodePng(img.data, img.width, img.height));
    expect([png.width, png.height]).toEqual([W, H]);
  });

  it("draws the grid and the origin when asked, and neither by default", () => {
    const c = turned(DEFAULT_CAMERA, "iso", W / H, sceneBounds(s));
    const bare = renderScene(s, c, W, H).img, full = renderScene(s, c, W, H, null, { grid: true, axes: true }).img;
    const bg = hex(tokens.dark.viewport_top);
    // A corner of the picture is background without the grid; with it, some pixels along the top row are grid lines.
    const top = (img: Rgba) => Array.from({ length: W }, (_, x) => pixel(img, x, 0));
    expect(top(bare).every((p) => p.every((v, i) => v === bg[i]))).toBe(true);
    expect(top(full).some((p) => p.some((v, i) => v !== bg[i]))).toBe(true);
    // The origin's point sits on the plate's corner, drawn over it.
    const o = screenFor(c, W, H).toPixel([0, 0, 0])!;
    expect(pixel(full, Math.round(o.x), Math.round(o.y))).toEqual([214, 215, 218]);
    expect(pixel(bare, Math.round(o.x), Math.round(o.y))).not.toEqual([214, 215, 218]);
  });

  it("leaves out a body the user hid", () => {
    const hidden = sceneOfSnapshot(snapshot, new Set(["Pin"]));
    const { answer } = picture(hidden, "iso", "bodies");
    expect(answer.labelled.map((l) => l.label)).toEqual(["Plate"]);
  });

  // Value: protects=agent parity for appearances: the picture an agent gets without a browser shows each body and face in
  // its look, as the tab draws it, so an agent sees the colour appearance.assign gave; fails_when=the software renderer
  // paints every body in the theme colour; why_new=looks reached only the tab's viewport; seam=renderScene over the
  // snapshot's BodyView.looks; no_claim=see-through faces' order (blended unsorted over what is behind them).
  it("draws the bodies in their looks", () => {
    const red = { name: "ABS - Red", color: "#ff0000", opacity: 1 };
    const painted = { ...snapshot, bodies: snapshot.bodies.map((b) => (b.name === "Plate" ? { ...b, looks: { body: red, faces: [] } } : b)) };
    const c = turned(DEFAULT_CAMERA, "top", W / H, sceneBounds(s));
    const at = screenFor(c, W, H).toPixel([20, 15, 12])!;
    const plain = pixel(renderScene(s, c, W, H).img, Math.round(at.x), Math.round(at.y));
    const coloured = pixel(renderScene(sceneOfSnapshot(painted), c, W, H).img, Math.round(at.x), Math.round(at.y));
    expect(coloured).not.toEqual(plain);
    expect(coloured[0]!).toBeGreaterThan(2 * Math.max(coloured[1]!, coloured[2]!));
  });
});

describe("the colours of a picture without a browser", () => {
  it("are the dark theme's, as the viewport draws them", () => {
    const { THEMES, FIXED } = theme;
    for (const k of ["viewport_top", "text", "body", "body_edge", "sketch", "sketch_fixed", "grid", "grid_major", "construction_geom"] as const) expect(PALETTE[k], k).toBe(THEMES.dark[k]);
    for (const k of ["axis_x", "axis_y", "axis_z", "origin_plane", "origin_plane_edge", "construction_plane", "agent", "agent_rim"] as const) expect(PALETTE[k], k).toBe(FIXED[k]);
  });

  it("are the light theme's for a live 3D view in a light client", () => {
    for (const [k, color] of Object.entries(PALETTE_LIGHT)) expect(color, k).toBe(theme.THEMES.light[k as keyof typeof PALETTE_LIGHT]);
  });
});

describe("the label font", () => {
  const blank = (w = 120, h = 40): Rgba => ({ data: new Uint8Array(w * h * 4), width: w, height: h });
  const lit = (img: Rgba) => {
    const on: number[] = [];
    for (let k = 0; k < img.width * img.height; k++) if (img.data[4 * k] === 255) on.push(k);
    return on;
  };

  it("refuses a pill over one already written and keeps a pill inside the picture", () => {
    const img = blank(), taken: Box[] = [];
    expect(writeLabel(img, "F1", [20, 20], taken)).toBe(true);
    expect(writeLabel(img, "F2", [30, 22], taken)).toBe(false);
    expect(taken).toHaveLength(1);
    expect(writeLabel(img, "E12", [119, 39], taken)).toBe(true);
    const last = taken[1]!;
    expect(last.x + last.w).toBeLessThanOrEqual(img.width);
    expect(last.y + last.h).toBeLessThanOrEqual(img.height);
    expect(last.w).toBe(textWidth("E12") + 10);
  });

  it("tells l from 1 and I, and draws a character outside ASCII as ?", () => {
    const drawn = (text: string) => {
      const img = blank();
      writeLabel(img, text, [60, 20], []);
      return lit(img);
    };
    expect(drawn("l")).not.toEqual(drawn("1"));
    expect(drawn("l")).not.toEqual(drawn("I"));
    expect(drawn("é")).toEqual(drawn("?"));
    expect(drawn(" ")).toEqual([]);
  });
});

describe("the view tools without a browser", () => {
  /** The tools over a runtime holding the design, as nuocad-mcp serves them; `session` names the MCP session. */
  function served(options: HeadlessViewOptions = {}) {
    const runtime = new CadRuntime(kernel, solver);
    const opened = runtime.handle({ kind: "open", log: recordedLog });
    if (opened.kind !== "opened" || !opened.ok) throw new Error("the design did not open");
    const base = toolContext(runtime);
    const endpoint = headlessViewEndpoint(() => snapshotOf(base), options);
    const tools = viewTools(endpoint);
    const call = (name: string, args: Record<string, unknown>, session = "a") => callTool(tools, name, args, { ...base, session });
    return { call, base };
  }
  const code = (r: ToolResult) => (r.structured as { error?: { code: string } }).error?.code;

  it("draw a labelled picture in software, and pick what a label names", async () => {
    const { call } = served();
    const shot = await call("screenshot", { view: "iso", labels: "faces" });
    expect(shot.isError).toBeUndefined();
    const picture = shot.structured as { renderer: string; width: number; height: number; labelled: { label: string; body: string; index: number; pixel: [number, number] }[] };
    expect([picture.renderer, picture.width, picture.height]).toEqual(["software", 960, 600]);
    expect(shot.images?.[0]?.mimeType).toBe("image/png");
    expect(decodeOwnPng(shot.images![0]!.data).width).toBe(960);
    expect(picture.labelled.map((l) => l.label)).toEqual(["F5", "F1", "F3", "F4", "F2"]);
    const f1 = picture.labelled[0]!;
    const pick = await call("view", { id: "view.pick", params: { pixels: [f1.pixel] } });
    expect((pick.structured as { hits: { body: string; face: number }[] }).hits[0]).toMatchObject({ body: f1.body, face: f1.index });
  });

  it("list everything under a pixel with through, nearest body first, as select.set takes it", async () => {
    const { call } = served();
    await call("screenshot", { view: "top", labels: "faces" });
    const at = { pixels: [[480, 300]] };
    const plain = (await call("view", { id: "view.pick", params: at })).structured as { hits: { body: string; face: number }[]; under?: unknown };
    expect(plain.under).toBeUndefined();
    const r = (await call("view", { id: "view.pick", params: { ...at, through: true } })).structured as { hits: unknown[]; under: { kind: string; body: string; index?: number; ref?: unknown }[][] };
    expect(r.hits).toEqual(plain.hits);
    expect(r.under).toHaveLength(1);
    const [items] = r.under, hit = plain.hits[0]!;
    // The body, the face the pixel shows, and the face behind it, which no plain pick from here reaches.
    const faces = items!.filter((x) => x.kind === "face" && x.body === hit.body);
    expect(items!.some((x) => x.kind === "body" && x.body === hit.body)).toBe(true);
    expect(faces[0]!.index).toBe(hit.face);
    expect(faces.length).toBeGreaterThanOrEqual(2);
    const behind = faces.at(-1)!;
    expect((await call("view", { id: "select.set", params: { items: [behind] } })).structured).toMatchObject({ selected: 1 });
    expect((await call("view", { id: "selection.get" })).structured).toMatchObject({ count: 1, items: [{ kind: "face", body: behind.body, index: behind.index }] });
    const none = (await call("view", { id: "view.pick", params: { pixels: [[2, 2]], through: true } })).structured as { under: unknown[][] };
    expect(none.under).toEqual([[]]);
  });

  it("cover what lies behind with the cut faces of the bodies the picture shows, no others", async () => {
    const { call } = served();
    // Seen along X, the plate lies behind the pin, whose cut face at x 60 covers it.
    const shoot = async (more: object) => (await call("screenshot", { labels: "faces", section: { plane: "YZ", at: 60 }, ...more })).structured as { labelled: { body: string; pixel: [number, number] }[] };
    await shoot({ view: "right" });
    const alone = await shoot({ hide: ["Pin"] }), pixels = [alone.labelled.find((l) => l.body === "Plate")!.pixel];
    const under = async () => {
      const r = (await call("view", { id: "view.pick", params: { pixels, through: true } })).structured as { hits: { body: string }[]; under: { body: string }[][] };
      return { hit: r.hits[0]!.body, under: [...new Set(r.under[0]!.map((x) => x.body))] };
    };
    expect(await under()).toEqual({ hit: "Plate", under: ["Pin", "Plate"] });
    await shoot({});
    expect(await under()).toEqual({ hit: "Pin", under: ["Pin"] });
  });

  it("keep a camera per session, which view.apply turns", async () => {
    const { call } = served();
    const moved = await call("view", { id: "view.apply", params: { view: "top" } }, "a");
    expect((moved.structured as { camera: { pitch: number } }).camera.pitch).toBeCloseTo(90, 1);
    const a = (await call("screenshot", { width: 320, height: 200 }, "a")).structured as { camera: { pitch: number } };
    const b = (await call("screenshot", { width: 320, height: 200 }, "b")).structured as { camera: { pitch: number } };
    expect(a.camera.pitch).toBeCloseTo(90, 1);
    expect(b.camera.pitch).not.toBeCloseTo(90, 1);
  });

  // Value: protects=upstream screenshot_takes_a_camera_by_its_eye_as_view_apply_does (crates/mcp/src/tests.rs at
  // 0b976da3, #33683): the picture by the eye is the picture by the angles; fails_when=the two forms differ by a sign;
  // why_new=solidcraft port at 0b976da3; seam=none.
  it("draw the same picture by the camera's eye as by its angles", async () => {
    const { call } = served();
    const shot = async (camera: Record<string, unknown>) => (await call("screenshot", { camera, width: 96, height: 64 })).images![0]!.data;
    const byAngles = await shot({ target: [20, 10, 5], yaw: 0, pitch: 0, distance: 150 });
    expect(await shot({ eye: [20, -140, 5], target: [20, 10, 5], up: [0, 0, 1] })).toEqual(byAngles);
    expect(await shot({ eye: [170, 10, 5], target: [20, 10, 5] })).not.toEqual(byAngles);
    await call("view", { id: "view.apply", params: { camera: { eye: [20, -140, 5], target: [20, 10, 5] } } });
    expect((await call("screenshot", { width: 96, height: 64 })).images![0]!.data).toEqual(byAngles);
  });

  it("refuse what needs someone looking, saying what to do instead", async () => {
    const { call } = served();
    const viewport = await call("screenshot", { source: "viewport" });
    expect(code(viewport)).toBe("Unavailable");
    expect(viewport.text).toContain("no one is looking");
    expect(code(await call("view", { id: "view.fit", params: { target: "user" } }))).toBe("Unavailable");
    // view.highlight lights for the live 3D view (show_design, V11), the one place a headless design is seen.
    const lit = await call("view", { id: "view.highlight", params: { refs: ["Plate"] } });
    expect(code(lit)).toBeUndefined();
    expect(lit.text).toContain("live 3D view");
    const early = await call("view", { id: "view.pick", params: { pixels: [[10, 10]] } }, "fresh");
    expect(code(early)).toBe("Disabled");
    expect(early.text).not.toContain("viewport");
    const state = (await call("view", { id: "view.state" })).structured as { user: unknown; bodies: string[] };
    expect(state.user).toBeNull();
    expect(state.bodies).toEqual(["Plate", "Pin"]);
  });

  it("give no scene and light nothing where the live 3D view is off, and still take pictures", async () => {
    const { call } = served({ liveView: false });
    for (const [name, args] of [[SHOW_TOOL, {}], [SCENE_TOOL, {}], ["view", { id: "view.highlight", params: { refs: ["Plate"] } }]] as const) expect(code(await call(name, args)), name).toBe("Unavailable");
    expect((await call("screenshot", { view: "iso" })).isError).toBeUndefined();
  });
});
