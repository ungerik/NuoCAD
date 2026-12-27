// Canvases, plan scans P3 (docs/plans/2026-12-13-plan-scans.md): canvas.insert, canvas.edit, canvas.frame_sketch,
// canvas.calibrate, canvas.straighten and canvas.delete, ported from solidcraft crates/engine/src/cmd/sketch_canvas.rs
// and crates/doc/src/canvas.rs at 54dafd856a4ca349dfce7ece7446447405a3a761. The cases are upstream's tests (names cited)
// called through PilotCadOps as an agent would, with upstream's values and the tolerances named; and NuoCAD's own: image
// headers that lie, the asset store, amend, a fresh replay of the log, and a save and reopen through the project file.

import { describe, expect, it } from "vitest";
import { PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import { canvasImage, frameCorners, imageInfo, isSvg, MAX_CANVAS_BYTES, MAX_CANVAS_PIXELS, straightenTurn, wrapAngle, type CanvasView } from "../src/ops/canvas.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { assetsOf, readDesignFile, writeProject, newProject } from "../src/project/container.js";
import { compareFingerprints, fingerprint } from "../src/ops/player.js";
import type { Vec2, Vec3 } from "../src/kernel/types.js";
import { cleanSvg, DEFAULT_SIDE, MAX_SIDE, prepareSvg, rasterSize, svgSize } from "../src/ui/canvasSvg.js";
import { agentCall } from "./agent-call.js";
import { box, kernel, meta, must, refused, solver } from "./support.js";

/** A PNG's header as upstream's tests write it (sketch_canvas.rs png): the signature, IHDR, its size, then a few bytes. */
function png(w: number, h: number, salt = 0): Uint8Array {
  const b = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];
  for (const v of [w, h]) b.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
  b.push(8, 6, 0, 0, 0, 0, 0, 0, salt & 255);
  return new Uint8Array(b);
}

/** Upstream's JPEG header (canvas.rs base64_round_trip_and_headers): an APP0 marker, then SOF0 of 200 × 100. */
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 100, 0, 200, 3, 0, 0, 0]);

const near = (a: Vec3, b: readonly number[], tol = 1e-6) => Math.hypot(a[0] - b[0]!, a[1] - b[1]!, a[2] - b[2]!) < tol;
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

function fresh(): PilotCadOps {
  return new PilotCadOps(kernel, solver);
}

/** An image asset in `ops` (PNG w × h): its name. */
function asset(ops: PilotCadOps, w: number, h: number, salt = 0): string {
  return must(ops.addAsset(png(w, h, salt))).asset;
}

const run = (ops: PilotCadOps, id: string, params: Record<string, unknown>) => agentCall(ops, id, params, meta(ops, id)) as ReturnType<PilotCadOps["execute"]>;
const insert = (ops: PilotCadOps, params: Record<string, unknown>): OpResult => must(run(ops, "canvas.insert", params));
const canvases = (ops: PilotCadOps): CanvasView[] => ops.getState().canvases as CanvasView[];
const canvas = (ops: PilotCadOps, id: string): CanvasView => canvases(ops).find((c) => c.id === id)!;

describe("image headers (upstream image_info)", () => {
  // Value: protects=the format and size an inserted image records, read from its header before any decode;
  // fails_when=a header field is read at the wrong offset or endianness, or a lying header is taken; why_new=upstream's
  // own cases plus truncated, zero-sized and oversized headers; seam=none; no_claim=decoding.
  it("reads a PNG's and a JPEG's size, as upstream's base64_round_trip_and_headers", () => {
    expect(imageInfo(png(640, 480))).toEqual({ format: "png", pixels: [640, 480], orientation: 1 });
    expect(imageInfo(JPEG)).toEqual({ format: "jpeg", pixels: [200, 100], orientation: 1 });
    expect(imageInfo(new TextEncoder().encode("nope"))).toBeNull();
  });

  it("refuses headers that are truncated, declare no size, or lie", () => {
    // 24 bytes is one short of what upstream reads (`len > 24`).
    expect(imageInfo(png(640, 480).slice(0, 24))).toBeNull();
    expect(imageInfo(png(0, 480))).toBeNull();
    expect(imageInfo(png(640, 0))).toBeNull();
    // A JPEG cut inside its SOF, one whose marker length runs past the end, one with no SOF, and one with fill bytes.
    expect(imageInfo(JPEG.slice(0, 15))).toBeNull();
    expect(imageInfo(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull();
    expect(imageInfo(new Uint8Array([0xff, 0xd8, 0xff, 0xd9, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull();
    expect(imageInfo(new Uint8Array([0xff, 0xd8, 0xff, 0xff, 0xff, 0xc2, 0, 11, 8, 0, 7, 0, 9, 3, 0, 0]))).toEqual({ format: "jpeg", pixels: [9, 7], orientation: 1 });
    expect(imageInfo(new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 0, 0, 9, 3, 0, 0]))).toBeNull();
    // Huge declared sizes are read, and the cap refuses them before anything decodes.
    expect(imageInfo(png(2 ** 31, 2 ** 31))).toEqual({ format: "png", pixels: [2 ** 31, 2 ** 31], orientation: 1 });
    expect(canvasImage(png(2 ** 31, 2 ** 31))).toEqual({ error: expect.stringContaining(`more than the ${MAX_CANVAS_PIXELS}`) });
    expect(canvasImage(new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0xff, 0xff, 0xff, 0xff, 3, 0, 0]))).toEqual({ error: expect.stringContaining("65535 × 65535") });
    expect(canvasImage(png(8192, 8192))).toEqual({ format: "png", pixels: [8192, 8192], orientation: 1, ext: "png" });
  });

  it("tells an SVG (upstream is_svg) and refuses it, a compressed one too, with what to do", () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    expect(isSvg(enc('﻿  <?xml version="1.0"?><!-- a > comment --><!DOCTYPE svg [ <!ENTITY x ">"> ]>\n<svg width="2"/>'))).toBe(true);
    expect(isSvg(enc('<svg:svg xmlns:svg="http://www.w3.org/2000/svg"/>'))).toBe(true);
    expect(isSvg(enc("<html><svg/></html>"))).toBe(false);
    expect(isSvg(enc("<svgfoo/>"))).toBe(false);
    expect(isSvg(new Uint8Array([0x1f, 0x8b, 8, 0]))).toBe(true);
    expect(isSvg(png(4, 4))).toBe(false);
    expect(canvasImage(enc('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>'))).toEqual({ error: expect.stringContaining("drawn into a PNG") });
    expect(canvasImage(new Uint8Array([0x1f, 0x8b, 8, 0]))).toEqual({ error: expect.stringContaining("SVGZ") });
  });

  // upstream an_image_over_the_cap_says_its_size_and_the_limit (#17922)
  it("says an oversized image's size and the limit", () => {
    const big = new Uint8Array(17 * 2 ** 20);
    big.set(png(10, 10));
    const r = canvasImage(big);
    expect("error" in r && r.error).toContain("17.0 MB");
    expect("error" in r && r.error).toContain("16.0 MB");
    expect("error" in r && r.error).toContain("smaller");
    expect(canvasImage(big.slice(0, MAX_CANVAS_BYTES))).toMatchObject({ format: "png" });
  });
});

describe("the asset store", () => {
  it("holds an image once per hash, names it by its bytes, and refuses what is no canvas image", () => {
    const ops = fresh();
    const a = must(ops.addAsset(png(40, 20)));
    expect(a.asset).toMatch(/^assets\/[0-9a-f]{64}\.png$/);
    expect(a).toMatchObject({ format: "png", pixels: [40, 20] });
    expect(must(ops.addAsset(png(40, 20))).asset).toBe(a.asset);
    expect(must(ops.addAsset(JPEG)).asset).toMatch(/\.jpg$/);
    expect(ops.assets.pick([a.asset, "assets/nope.png"]).size).toBe(1);
    expect(refused(ops.addAsset(new TextEncoder().encode("nope")), "BadParams").what).toContain("only PNG, JPEG and SVG");
    // The store keeps its own copy.
    const bytes = png(7, 7);
    const name = must(ops.addAsset(bytes)).asset;
    bytes.fill(0);
    expect(imageInfo(ops.assets.get(name)!)).toMatchObject({ pixels: [7, 7] });
    // An asset is not a step: the revision does not move.
    expect(ops.getState().revision).toBe(0);
  });
});

describe("canvas maths (upstream canvas.rs and sketch_canvas.rs)", () => {
  const c = (pixels: [number, number], flip: boolean) => ({ pixels, flip });
  // upstream a_frame_follows_its_bottom_edge_and_the_image_shape_or_its_top_corner
  it("a frame follows its bottom edge and the image's shape, or its top corner", () => {
    const bl: Vec2 = [10, 5], br: Vec2 = [10, 25];
    expect(frameCorners(c([200, 100], false), bl, br, null)).toEqual([bl, br, [0, 25], [0, 5]]);
    const tl: Vec2 = [-30, 5];
    expect(frameCorners(c([200, 100], false), bl, br, tl)).toEqual([bl, br, [-30, 25], tl]);
    expect(frameCorners(c([200, 100], true), bl, br, tl)).toEqual([br, bl, tl, [-30, 25]]);
    expect(frameCorners(c([200, 100], false), bl, bl, null)).toBeNull();
    expect(frameCorners(c([200, 100], false), bl, br, [10, 40])).toBeNull();
    expect(frameCorners(c([200, 100], false), bl, [Number.NaN, 0], null)).toBeNull();
  });

  // upstream straighten_turn_is_the_shorter_way
  it("Straighten turns the shorter way", () => {
    const deg = (a: number, b: number) => (straightenTurn((a * Math.PI) / 180, (b * Math.PI) / 180) * 180) / Math.PI;
    for (const [now, target, want] of [[0, 0, 0], [5, 0, -5], [185, 0, -5], [-175, 0, -5], [0, 90, 90], [0, -90, 90], [10, 100, 90], [1, 92, 91 - 180]] as const) {
      expect(Math.abs(deg(now, target) - want)).toBeLessThan(1e-9);
    }
    expect(wrapAngle(Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(wrapAngle(-Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(wrapAngle((3 * Math.PI) / 2)).toBeCloseTo(-Math.PI / 2, 12);
  });
});

describe("canvas.insert", () => {
  // upstream origin_plane_canvases_read_upright_from_their_named_views
  it("origin-plane canvases read upright from their named views, and reopen so", () => {
    for (const [name, right, up, normal] of [
      ["XY", [1, 0, 0], [0, 1, 0], [0, 0, 1]],
      ["YZ", [0, 1, 0], [0, 0, 1], [1, 0, 0]],
      ["XZ", [1, 0, 0], [0, 0, 1], [0, -1, 0]],
      ["front", [1, 0, 0], [0, 0, 1], [0, -1, 0]],
    ] as const) {
      const ops = fresh();
      insert(ops, { path: asset(ops, 40, 20), plane: name, width: 40, center: [3, 5] });
      const check = (o: PilotCadOps) => {
        const v = canvases(o)[0]!;
        const [bl, br, tr, tl] = v.corners;
        expect(near(sub(br, bl), right.map((x) => x * 40)), `${name}: text reads left to right`).toBe(true);
        expect(near(sub(tl, bl), up.map((x) => x * 20)), `${name}: the picture's top points up`).toBe(true);
        expect(near([(bl[0] + tr[0]) / 2, (bl[1] + tr[1]) / 2, (bl[2] + tr[2]) / 2], [0, 1, 2].map((i) => right[i]! * 3 + up[i]! * 5)), `${name}: centre`).toBe(true);
        expect(near(v.plane.normal, normal), `${name}: faces its named view`).toBe(true);
      };
      check(ops);
      // A fresh replay of the log, with no assets: the step recorded the image's size.
      check(PilotCadOps.fromEntries(kernel, solver, ops.entries().map((r) => r.entry)));
    }
  });

  // upstream front_canvases_keep_their_offset_pick_and_horizontal_flip_when_framed
  it("Front canvases keep their offset pick and horizontal flip when framed, and undo as one step", () => {
    for (const frame of [false, true]) {
      for (const flip of [false, true]) {
        const ops = fresh();
        const r = insert(ops, { path: asset(ops, 40, 20), plane: "XZ", offset: 7, at: [3, 7, 5], width: 40, flip, frame });
        const check = (o: PilotCadOps) => {
          const v = canvases(o)[0]!;
          expect(v.anchored).toBe(frame);
          const [bl, br, tr, tl] = v.corners;
          expect(near([(bl[0] + tr[0]) / 2, (bl[1] + tr[1]) / 2, (bl[2] + tr[2]) / 2], [3, 7, 5])).toBe(true);
          expect(near(sub(br, bl), [flip ? -40 : 40, 0, 0])).toBe(true);
          expect(near(sub(tl, bl), [0, 0, 20]), "horizontal mirroring never turns the image upside down").toBe(true);
        };
        check(ops);
        expect(r.frame !== undefined).toBe(frame);
        check(PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry)));
        must(ops.undo(meta(ops, "undo")));
        expect(canvases(ops)).toEqual([]);
        expect(ops.getState().steps.filter((s) => s.status !== "retracted"), "the frame is part of the same undo step").toEqual([]);
      }
    }
  });

  it("defaults: 100 mm wide, half opaque, Canvas1, Canvas2, at the plane's origin; replies with the image's size", () => {
    const ops = fresh();
    const a = asset(ops, 400, 200);
    const r = insert(ops, { path: a });
    expect(r).toMatchObject({ canvas: r.feature, name: "Canvas1", pixels: [400, 200] });
    expect(canvas(ops, r.feature)).toMatchObject({ width: 100, height: 50, opacity: 0.5, angle: 0, flip: false, visible: true, locked: false, anchor: null, asset: a, format: "png", center: [0, 0] });
    expect(insert(ops, { path: a, opacity: 7 }).name).toBe("Canvas2");
    expect(canvases(ops)[1]!.opacity).toBe(1);
  });

  it("refuses a path that is no asset of the design, `data`, `resolution`, a point on no face, a construction plane and a bad width or frame", () => {
    const ops = fresh();
    const a = asset(ops, 10, 10);
    expect(refused(run(ops, "canvas.insert", { path: "bm9wZQ==" }), "BadParams").what).toContain("asset.add");
    expect(refused(run(ops, "canvas.insert", { path: `assets/${"0".repeat(64)}.png` }), "BadParams").what).toContain("asset this design holds");
    expect(refused(run(ops, "canvas.insert", { data: "bm9wZQ==" }), "BadParams").what).toContain("absent");
    expect(refused(run(ops, "canvas.insert", { path: a, resolution: 300 }), "BadParams").what).toContain("PNG");
    // A face by a point needs a face there (canvas-decal.test.ts places on one); upstream's `fixed` copy of a face is not
    // ported, nor is a construction plane taken.
    expect(refused(run(ops, "canvas.insert", { path: a, plane: { face: [20, 15, 10] } }), "BadParams").what).toContain("no face of a body is at [20, 15, 10]");
    expect(refused(run(ops, "canvas.insert", { path: a, plane: { face: { step: "x", role: "top" }, fixed: true } }), "BadParams").what).toContain("{face: {step, role}}");
    expect(refused(run(ops, "canvas.insert", { path: a, plane: "Reference" }), "BadParams").what).toContain("a construction plane is not taken here yet");
    refused(run(ops, "canvas.insert", { path: a, plane: { face: { step: "x", role: "top" } } }), "UnresolvedReference");
    for (const width of [0, -1, 1e7, "wide"]) refused(run(ops, "canvas.insert", { path: a, width }), "BadParams");
    expect(refused(run(ops, "canvas.insert", { path: a, frame: "yes" }), "BadParams").what).toContain('true, false or "auto"');
    expect(ops.getState().revision).toBe(0);
  });
});

describe("canvas.edit, calibrate, straighten and delete", () => {
  // upstream a_locked_canvas_keeps_its_place_and_is_not_deleted
  it("a locked canvas keeps its place and is not deleted", () => {
    const ops = fresh();
    const a = asset(ops, 10, 10);
    const id = insert(ops, { path: a, width: 50 }).feature;
    insert(ops, { path: a });
    must(run(ops, "canvas.edit", { canvas: id, locked: true }));
    const locked = canvas(ops, id);
    expect(locked.locked).toBe(true);
    for (const p of [{ center: [5, 5] }, { width: 80 }, { angle: 30 }, { flip: true }, { locked: true, width: 80 }]) {
      expect(refused(run(ops, "canvas.edit", { canvas: id, ...p }), "BadParams").what).toContain("Canvas1 is locked");
    }
    refused(run(ops, "canvas.calibrate", { canvas: id, a: [0, 0], b: [10, 0], distance: 20 }), "BadParams");
    refused(run(ops, "canvas.straighten", { canvas: id, a: [0, 0], b: [10, 0], angle: 45 }), "BadParams");
    refused(run(ops, "canvas.delete", { canvas: id }), "BadParams");
    expect(canvas(ops, id)).toEqual(locked);
    must(run(ops, "canvas.edit", { canvas: id, opacity: 0.9, visible: false, name: "Blueprint" }));
    expect(canvas(ops, id)).toMatchObject({ locked: true, visible: false, name: "Blueprint", opacity: 0.9 });
    // Unlocking in the same call lets the move through.
    must(run(ops, "canvas.edit", { canvas: id, locked: false, width: 80 }));
    expect(canvas(ops, id)).toMatchObject({ locked: false, width: 80 });
    expect(must(run(ops, "canvas.delete", { canvas: "Blueprint" })).deleted).toBe(id);
    expect(canvases(ops).map((c) => c.name)).toEqual(["Canvas2"]);
  });

  // upstream canvas_insert_edit_calibrate_save
  it("insert, calibrate, edit, delete and undo", () => {
    const ops = fresh();
    const id = insert(ops, { path: asset(ops, 400, 200), plane: "XZ", width: 80 }).feature;
    expect(canvas(ops, id)).toMatchObject({ pixels: [400, 200] });
    expect(Math.abs(canvas(ops, id).height - 40)).toBeLessThan(1e-12);
    // Two points 20 apart on the image are really 50 apart: scaled about a.
    const r = must(run(ops, "canvas.calibrate", { canvas: id, a: [0, 0], b: [20, 0], distance: 50 }));
    expect(Math.abs(r.width! - 200)).toBeLessThan(1e-9);
    expect(Math.abs(canvas(ops, id).width - 200)).toBeLessThan(1e-9);
    must(run(ops, "canvas.edit", { canvas: "Canvas1", opacity: 0.8, angle: 90 }));
    expect(canvas(ops, id)).toMatchObject({ opacity: 0.8, angle: 90 });
    must(run(ops, "canvas.delete", { canvas: id }));
    expect(canvases(ops)).toEqual([]);
    must(ops.undo(meta(ops, "undo")));
    expect(canvases(ops)).toHaveLength(1);
    // Calibrate scales about a: a centre 10 from a goes 20 from it when doubled.
    const two = fresh();
    const k = insert(two, { path: asset(two, 10, 10), width: 10, center: [10, 0] }).feature;
    must(run(two, "canvas.calibrate", { canvas: k, a: [0, 0], b: { x: 5, y: 0 }, distance: 10 }));
    expect(canvas(two, k)).toMatchObject({ width: 20, center: [20, 0] });
    expect(refused(run(two, "canvas.calibrate", { canvas: k, a: [1, 1], b: [1, 1], distance: 3 }), "BadParams").what).toContain("the points must differ");
    expect(refused(run(two, "canvas.calibrate", { canvas: k, a: [0, 0], b: [1, 1], distance: 0 }), "BadParams").what).toContain("/distance");
  });

  /** Where image point (s, t) (its share along the bottom and left edges) is on the plane, and back (upstream on_image,
   *  at_image). */
  const onImage = (v: CanvasView, p: Vec2): [number, number] => {
    const [bl, br, , tl] = v.corners;
    const u = [br[0] - bl[0], br[1] - bl[1]], w = [tl[0] - bl[0], tl[1] - bl[1]], q = [p[0] - bl[0], p[1] - bl[1]];
    return [(q[0]! * u[0]! + q[1]! * u[1]!) / (u[0]! ** 2 + u[1]! ** 2), (q[0]! * w[0]! + q[1]! * w[1]!) / (w[0]! ** 2 + w[1]! ** 2)];
  };
  const atImage = (v: CanvasView, [s, t]: [number, number]): Vec2 => {
    const [bl, br, , tl] = v.corners;
    return [bl[0] + (br[0] - bl[0]) * s + (tl[0] - bl[0]) * t, bl[1] + (br[1] - bl[1]) * s + (tl[1] - bl[1]) * t];
  };

  // upstream canvas_straighten_turns_a_drawn_line_to_the_asked_direction (#11989)
  it("Straighten turns a drawn line to the asked direction, about its first point, the shorter way", () => {
    const tilt = (5 * Math.PI) / 180;
    const cases: [boolean, Vec2, number, number | undefined, number][] = [
      [false, [3, -4], tilt, undefined, -5],
      [false, [3, -4], Math.PI + tilt, undefined, -5],
      [false, [-10, 6], (80 * Math.PI) / 180, 90, 10],
      [false, [-10, 6], (-80 * Math.PI) / 180, 90, -10],
      [false, [0, 0], tilt, 30, 25],
      [false, [0, 0], tilt, -150, 25],
      [true, [7, 2], -tilt, 0, 5],
    ];
    for (const [flip, a, dir, target, turned] of cases) {
      const ops = fresh();
      const id = insert(ops, { path: asset(ops, 400, 200), width: 80, center: [10, 5], angle: 12, flip }).feature;
      const before = canvas(ops, id);
      const b: Vec2 = [a[0] + Math.cos(dir) * 25, a[1] + Math.sin(dir) * 25];
      const ia = onImage(before, a), ib = onImage(before, b);
      const r = must(run(ops, "canvas.straighten", { canvas: "Canvas1", a, b, ...(target !== undefined ? { angle: target } : {}) }));
      const after = canvas(ops, id);
      expect(Math.abs(r.turned! - turned)).toBeLessThan(1e-9);
      expect(Math.abs(r.angle! - (12 + turned))).toBeLessThan(1e-9);
      expect(Math.abs(after.angle - (12 + turned))).toBeLessThan(1e-9);
      expect([after.width, after.flip]).toEqual([before.width, before.flip]);
      const na = atImage(after, ia), nb = atImage(after, ib);
      expect(Math.hypot(na[0] - a[0], na[1] - a[1])).toBeLessThan(1e-9);
      expect(Math.abs(Math.hypot(nb[0] - na[0], nb[1] - na[1]) - 25)).toBeLessThan(1e-9);
      const want = ((target ?? 0) * Math.PI) / 180;
      expect(Math.abs((nb[0] - na[0]) * Math.sin(want) - (nb[1] - na[1]) * Math.cos(want))).toBeLessThan(1e-9);
    }
  });

  // upstream canvas_straighten_refuses_bad_input_and_is_one_undo_step
  it("Straighten refuses bad input, keeps its angle in (-180, 180], and is one undo step", () => {
    const ops = fresh();
    insert(ops, { path: asset(ops, 400, 200), width: 80 });
    const before = canvases(ops);
    for (const p of [
      { canvas: "Canvas1", a: [1, 1], b: [1, 1] },
      { canvas: "Canvas1", a: [0, 0], b: [1, 1], angle: "level" },
      { canvas: "Canvas1", a: [0, 0], b: [1, 1], angle: 1e300 },
      { canvas: "Canvas1", a: [0, 0] },
      { canvas: "Canvas9", a: [0, 0], b: [1, 1] },
      { a: [0, 0], b: [1, 1] },
    ]) {
      expect(run(ops, "canvas.straighten", p).ok, JSON.stringify(p)).toBe(false);
      expect(canvases(ops)).toEqual(before);
    }
    must(run(ops, "canvas.straighten", { canvas: "Canvas1", a: [0, 0], b: [10, 1], angle: null }));
    expect(canvases(ops)).not.toEqual(before);
    for (let i = 0; i < 40; i++) {
      must(run(ops, "canvas.straighten", { canvas: "Canvas1", a: [0, 0], b: [1, 0], angle: 89 }));
      const angle = canvases(ops)[0]!.angle;
      expect(angle > -180 - 1e-9 && angle <= 180 + 1e-9).toBe(true);
    }
    for (let i = 0; i < 41; i++) must(ops.undo(meta(ops, "undo")));
    expect(canvases(ops)).toEqual(before);
  });
});

describe("anchored canvases", () => {
  /** A finished sketch on XY with a 40 × 20 rectangle from the origin (its corner tied there) whose bottom is
   *  dimensioned: its corner point ids by position. */
  function sketchWithRectangle(ops: PilotCadOps) {
    const sketch = must(ops.sketch.create({ plane: "XY", name: "Frame" }, meta(ops, "a sketch"))).feature;
    const rect = must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 20] }, meta(ops, "a rectangle")));
    const view = ops.sketches().find((k) => k.stepId === sketch)!;
    const at = (x: number, y: number) => view.points.find((p) => p.id !== "origin" && Math.abs(p.pos[0] - x) < 1e-9 && Math.abs(p.pos[1] - y) < 1e-9)!.id;
    const bottom = view.curves.find((c) => c.type === "line" && rect.created!.curves.includes(c.id) && [c.start, c.end].includes(at(0, 0)) && [c.start, c.end].includes(at(40, 0)))!.id;
    const dim = must(ops.sketch.dimension({ entities: [bottom], value: 40 } as never, meta(ops, "the width")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    return { sketch, bl: at(0, 0), br: at(40, 0), tl: at(0, 20), dimension: dim.feature };
  }

  // upstream an_anchored_canvas_follows_its_sketch_points_and_their_parameters (a dimension's amend for its parameter)
  it("an anchored canvas follows its sketch's points after every solve; its own placement is refused until cleared", () => {
    const ops = fresh();
    const { sketch, bl, br, tl, dimension } = sketchWithRectangle(ops);
    const id = insert(ops, { path: asset(ops, 40, 20), plane: "XY", width: 10, name: "Pic" }).feature;
    // By the sketch's name: recorded as its step id, so a rename keeps it.
    must(run(ops, "canvas.edit", { canvas: id, anchor: { sketch: "Frame", bottom_left: bl, bottom_right: br, top_left: tl } }));
    expect(canvas(ops, id).anchor).toEqual({ sketch, bottom_left: bl, bottom_right: br, top_left: tl });
    let k = canvas(ops, id).corners;
    expect(near(k[0], [0, 0, 0]) && near(k[1], [40, 0, 0]) && near(k[2], [40, 20, 0]) && near(k[3], [0, 20, 0])).toBe(true);
    must(ops.amend(dimension, { value: 60 }, meta(ops, "wider")));
    k = canvas(ops, id).corners;
    expect(near(k[1], [60, 0, 0]) && near(k[2], [60, 20, 0]), "the image stretches with the sketch").toBe(true);
    must(ops.amend(sketch, { name: "Renamed" }, meta(ops, "rename the sketch")));
    expect(canvas(ops, id).anchored, "a rename keeps the anchor").toBe(true);
    for (const [cmd, p] of [
      ["canvas.edit", { canvas: id, center: [1, 1] }],
      ["canvas.calibrate", { canvas: id, a: [0, 0], b: [1, 0], distance: 2 }],
      ["canvas.straighten", { canvas: id, a: [0, 0], b: [1, 1] }],
    ] as const) {
      expect(refused(run(ops, cmd, p), "BadParams").what).toContain("follows points of a sketch");
    }
    for (const bad of [
      { sketch: "nope", bottom_left: "a", bottom_right: "b" },
      { sketch, bottom_left: bl, bottom_right: "nope" },
      { sketch, bottom_left: bl, bottom_right: bl },
      { sketch: 7 },
      7,
    ]) {
      expect(run(ops, "canvas.edit", { canvas: id, anchor: bad }).ok, JSON.stringify(bad)).toBe(false);
    }
    // The image is 2:1, so 30 mm high for 60 mm wide.
    must(run(ops, "canvas.edit", { canvas: id, anchor: { sketch, bottom_left: bl, bottom_right: br } }));
    expect(near(canvas(ops, id).corners[3], [0, 30, 0])).toBe(true);
    expect(refused(run(ops, "canvas.edit", { canvas: id, anchor: { sketch, bottom_left: bl, bottom_right: br }, center: [1, 1] }), "BadParams").what).toContain("give either");
    must(run(ops, "canvas.edit", { canvas: id, anchor: null, center: [1, 1] }));
    expect(canvas(ops, id)).toMatchObject({ anchor: null, anchored: false, center: [1, 1] });
  });

  // upstream frame_sketch_anchors_an_image_where_it_lies (on a plane: NuoCAD has no decals)
  it("Frame Sketch draws a construction rectangle around the image and anchors it where it lies", () => {
    for (const flip of [false, true]) {
      const ops = fresh();
      const id = insert(ops, { path: asset(ops, 40, 20), plane: "XZ", offset: 10, center: [20, 15], width: 20, angle: 30, flip }).feature;
      const before = canvas(ops, id).corners;
      const framed = must(run(ops, "canvas.frame_sketch", { canvas: id }));
      const c = canvas(ops, id);
      expect(c.anchor).toEqual({ sketch: framed.sketch, bottom_left: framed.bottom_left, bottom_right: framed.bottom_right, top_left: framed.top_left });
      expect(framed.name).toBe("Canvas1 frame");
      expect(c.anchored).toBe(true);
      c.corners.forEach((p, i) => expect(near(p, before[i]!), `flip ${flip}: corner ${i}`).toBe(true));
      const sk = ops.sketches().find((k) => k.stepId === framed.sketch)!;
      expect(sk.curves.filter((x) => x.construction)).toHaveLength(4);
      expect(ops.getState().activeSketch, "its new sketch is finished").toBeNull();
      expect(refused(run(ops, "canvas.frame_sketch", { canvas: id }), "BadParams").what).toContain("already follows a sketch");
      // A second frame of another canvas gets a free name.
      const other = insert(ops, { path: asset(ops, 40, 20), name: "Canvas1" }).feature;
      expect(must(run(ops, "canvas.frame_sketch", { canvas: other })).name).toBe("Canvas1 frame (2)");
      // One undo takes the frame back: sketch, rectangle, finish and anchor.
      must(ops.undo(meta(ops, "undo")));
      expect(canvas(ops, other).anchor).toBeNull();
    }
  });

  // upstream an_image_framed_in_the_open_sketch_follows_its_constraints_and_dimensions
  it("an image framed in the open sketch follows its constraints and dimensions; off its plane it is refused", () => {
    const ops = fresh();
    const sketch = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch"))).feature;
    must(ops.sketch.line({ points: [[-50, -50], [-40, -45]] }, meta(ops, "a line")));
    const curves = () => ops.sketches().find((k) => k.stepId === sketch)!.curves.length;
    const n = curves();
    const a = asset(ops, 40, 20);
    // Placed near the origin: NuoCAD's solver (planegcs) pulls a 3-point rectangle's corner far onto the origin only by
    // shrinking a side (it then refuses the coincidence), where upstream's moves the rectangle; a pull of half a millimetre
    // shows the same thing, the image following its corner.
    const r = insert(ops, { path: a, plane: "XY", center: [10.5, 5.5], width: 20, frame: true });
    const id = r.feature;
    expect(r.frame?.sketch).toBe(sketch);
    expect(ops.getState().activeSketch, "the sketch stays open").toBe(sketch);
    expect(curves()).toBe(n + 4);
    let k = canvas(ops, id).corners;
    expect(near(k[0], [0.5, 0.5, 0]) && near(k[2], [20.5, 10.5, 0]), "the image stays where it was put").toBe(true);
    const { bottom_left: bl, bottom_right: br } = r.frame!;
    must(ops.sketch.constraintCoincident({ a: bl, b: "origin" } as never, meta(ops, "corner on the origin")));
    k = canvas(ops, id).corners;
    expect(near(k[0], [0, 0, 0]), "its corner is on the sketch's origin").toBe(true);
    const view = ops.sketches().find((s) => s.stepId === sketch)!;
    const bottom = view.curves.find((c) => c.type === "line" && [c.start, c.end].includes(bl) && [c.start, c.end].includes(br))!.id;
    must(ops.sketch.dimension({ entities: [bottom], value: 30 } as never, meta(ops, "30 wide")));
    k = canvas(ops, id).corners;
    expect(near(k[0], [0, 0, 0]) && Math.abs(Math.hypot(...sub(k[1], k[0])) - 30) < 1e-6, "the dimension stretches it").toBe(true);
    expect(ops.getState().activeSketch).toBe(sketch);
    for (let i = 0; i < 3; i++) must(ops.undo(meta(ops, "undo")));
    expect(canvases(ops)).toEqual([]);
    expect(curves()).toBe(n);
    // An image already on the open sketch's plane: Frame Sketch draws into that sketch.
    const free = insert(ops, { path: a, plane: "XY", width: 20 }).feature;
    const framed = must(run(ops, "canvas.frame_sketch", { canvas: free }));
    expect(framed.sketch).toBe(sketch);
    expect(curves()).toBe(n + 4);
    // Off its plane: refused, with no image left behind.
    const revision = ops.getState().revision;
    expect(refused(run(ops, "canvas.insert", { path: a, plane: "XZ", width: 20, frame: true }), "BadParams").what).toContain("does not lie on the plane");
    expect(ops.getState().revision).toBe(revision);
    expect(canvases(ops)).toHaveLength(1);
    // "auto": off the open sketch's plane the image is placed free, on it the image is framed there.
    expect(insert(ops, { path: a, plane: "XZ", width: 20, frame: "auto" }).frame).toBeUndefined();
    expect(insert(ops, { path: a, plane: "XY", center: [80, 20], width: 20, frame: "auto" }).frame?.sketch).toBe(sketch);
  });

  // upstream an_image_framed_inside_an_outline_fills_it
  it("an image framed inside an outline fills it", () => {
    const ops = fresh();
    const sketch = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [50, 50] }, meta(ops, "a square")));
    const n = ops.sketches().find((k) => k.stepId === sketch)!.curves.length;
    const r = insert(ops, { path: asset(ops, 40, 40), plane: "XY", center: [20, 30], width: 100, frame: true });
    expect(r.frame?.sketch).toBe(sketch);
    expect(ops.sketches().find((k) => k.stepId === sketch)!.curves.length, "no rectangle of its own").toBe(n);
    const k = canvas(ops, r.feature).corners;
    expect(near(k[0], [0, 0, 0]) && near(k[1], [50, 0, 0]) && near(k[2], [50, 50, 0]) && near(k[3], [0, 50, 0])).toBe(true);
  });
});

describe("canvases on faces (upstream canvases_on_faces_follow_geometry_edits_and_reopen)", () => {
  // Value: protects=a canvas on a body's face lies on the face and follows it when the body is changed under it, through
  // undo, redo and a fresh replay; fails_when=the face is read once and frozen, the offset moves the wrong way, a curved
  // or unknown face lands as a failed step, or the face's index is recorded instead of its role; why_new=plan scans P4
  // (canvas UI port): the Canvas tool places on faces; seam=replay.ts locateFace; no_claim=upstream's `fixed` faces.
  /** Upstream's Block (40 × 30, 10 high) with Face on its top and Offset 2 mm above it; NuoCAD has no parameters, so
   *  the height changes by an amend of the extrude. */
  function block(ops: PilotCadOps) {
    const made = box(ops, { p1: [40, 30], distance: 10, name: "Block" }).extrude;
    const top = { face: { step: made.feature, role: "top" } };
    const face = insert(ops, { path: asset(ops, 40, 20), plane: top, name: "Face", width: 20 }).feature;
    const offset = insert(ops, { path: asset(ops, 40, 20, 1), plane: top, offset: 2, name: "Offset", width: 20 }).feature;
    return { block: made.feature, face, offset };
  }
  const zs = (ops: PilotCadOps) => Object.fromEntries(canvases(ops).map((c) => [c.name, c.corners.map((k) => k[2])]));

  it("lies on the face, centred inside it, and follows the face through an amend, undo, redo and a fresh replay", () => {
    const ops = fresh();
    const { block: made, face } = block(ops);
    expect(zs(ops)).toEqual({ Face: [10, 10, 10, 10], Offset: [12, 12, 12, 12] });
    // Upstream's default centre on a picked face is the point picked; NuoCAD's face reference has none: a point inside
    // the face (the image covers the top's middle here).
    const c = canvas(ops, face);
    expect(c.plane.normal).toEqual([0, 0, 1]);
    expect(near(c.corners[0], [10, 10, 10]) && near(c.corners[2], [30, 20, 10])).toBe(true);
    must(ops.amend(made, { distance: 14 }, meta(ops, "taller")));
    expect(zs(ops)).toEqual({ Face: [14, 14, 14, 14], Offset: [16, 16, 16, 16] });
    must(ops.undo(meta(ops, "back")));
    expect(zs(ops)["Face"]).toEqual([10, 10, 10, 10]);
    must(ops.redo(meta(ops, "again")));
    expect(zs(ops)["Face"]).toEqual([14, 14, 14, 14]);
    const again = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((r) => r.entry));
    expect(canvases(again)).toEqual(canvases(ops));
  });

  it("an image on a side face reads upright, takes `at` for its centre, and records a face picked by index as its role", () => {
    const ops = fresh();
    const made = box(ops, { p1: [40, 30], distance: 10, name: "Block" }).extrude;
    const side = made.faces!.find((f) => f.role.startsWith("side"))!;
    const id = insert(ops, { path: asset(ops, 40, 20), plane: { face: { step: made.feature, index: side.index } }, at: [5, 0, 5], width: 10 }).feature;
    const logged = ops.entries().map((r) => r.entry).find((e) => e.kind === "op" && e.stepId === id);
    expect(logged?.kind === "op" && logged.params).toMatchObject({ plane: { face: { step: made.feature, role: side.role } } });
    const c = canvas(ops, id);
    // A wall's frame has its y axis up (faceFrame: x horizontal), so the picture's top is up.
    expect(c.plane.yDir).toEqual([0, 0, 1]);
    const mid = c.corners.reduce<Vec3>((m, k) => [m[0] + k[0] / 4, m[1] + k[1] / 4, m[2] + k[2] / 4], [0, 0, 0]);
    expect(near(mid, [5, 0, 5])).toBe(true);
  });

  it("refuses a curved face and a face its step does not have, and a canvas whose face goes is a conflict", () => {
    const ops = fresh();
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 5 } as never, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const rod = must(ops.solid.extrude({ distance: 10, name: "Rod" }, meta(ops, "a rod")));
    const wall = rod.faces!.find((f) => f.role.startsWith("side"))!.role;
    const a = asset(ops, 40, 20);
    const revision = ops.getState().revision;
    expect(refused(run(ops, "canvas.insert", { path: a, plane: { face: { step: rod.feature, role: wall } } }), "BadParams").what).toContain("curved");
    refused(run(ops, "canvas.insert", { path: a, plane: { face: { step: rod.feature, role: "nope" } } }), "UnresolvedReference");
    expect(ops.getState().revision).toBe(revision);
    const on = insert(ops, { path: a, plane: { face: { step: rod.feature, role: "top" } }, width: 4 }).feature;
    must(ops.retract(rod.feature, meta(ops, "no rod")));
    const step = ops.getState().steps.find((s) => s.stepId === on)!;
    expect(step.status).toBe("conflict");
    expect(canvases(ops)).toEqual([]);
  });
});

describe("selection.delete of canvases (upstream delete.rs `canvases`)", () => {
  // Value: protects=Delete with canvases selected removes them as one undo step and keeps a locked one, saying why, as
  // upstream's selection.delete does; fails_when=the canvases land as separate undo steps, a locked canvas goes or the
  // whole call is refused for it, or a key NuoCAD cannot delete yet is dropped silently; why_new=plan scans P4 (canvas UI
  // port); seam=cadops.ts deleteSelection; no_claim=features, bodies and sketch entities (not ported in selection.delete).
  it("deletes the canvases named as one step, a locked one kept with its reason; dry_run changes nothing", () => {
    const ops = fresh();
    const a = asset(ops, 40, 20);
    const one = insert(ops, { path: a }).feature, two = insert(ops, { path: a }).feature;
    const kept = insert(ops, { path: a, name: "Kept" }).feature;
    must(run(ops, "canvas.edit", { canvas: kept, locked: true }));
    const revision = ops.getState().revision;
    // Upstream's app sends the empty lists with it (delete.rs selection_params).
    const params = { canvases: [one, "Canvas2", "Kept", one], items: [], occurrences: [], joints: [], all_bodies: false };
    const dry = must(run(ops, "selection.delete", { ...params, dry_run: true }));
    expect(dry).toMatchObject({ deleted: [], deleted_canvases: [one, two], skipped: ["Kept is locked; unlock it first"], would_fail: [] });
    expect(ops.getState().revision).toBe(revision);
    const r = must(run(ops, "selection.delete", params));
    expect(r).toMatchObject({ deleted_canvases: [one, two], skipped: ["Kept is locked; unlock it first"] });
    expect(canvases(ops).map((c) => c.name)).toEqual(["Kept"]);
    expect(ops.getState().steps.filter((s) => s.command === "canvas.delete")).toHaveLength(2);
    must(ops.undo(meta(ops, "both back")));
    expect(canvases(ops).map((c) => c.name)).toEqual(["Canvas1", "Canvas2", "Kept"]);
  });

  it("refuses a locked canvas alone, an unknown one, and anything it cannot delete yet", () => {
    const ops = fresh();
    const kept = insert(ops, { path: asset(ops, 40, 20), name: "Kept" }).feature;
    must(run(ops, "canvas.edit", { canvas: kept, locked: true }));
    const revision = ops.getState().revision;
    expect(refused(run(ops, "selection.delete", { canvases: ["Kept"] }), "BadParams").what).toBe("selection.delete: Kept is locked; unlock it first");
    expect(refused(run(ops, "selection.delete", { canvases: ["Gone"] }), "BadParams").what).toContain("no canvas `Gone`");
    expect(refused(run(ops, "selection.delete", {}), "BadParams").what).toContain("nothing to delete");
    expect(refused(run(ops, "selection.delete", { items: [{ type: "feature", id: 1 }] }), "BadParams").what).toContain("retract");
    expect(refused(run(ops, "selection.delete", { all_bodies: true }), "BadParams").what).toContain("canvases only");
    refused(run(ops, "selection.delete", { canvases: "Kept" }), "BadParams");
    refused(run(ops, "selection.delete", { faces: [] }), "BadParams");
    expect(ops.getState().revision).toBe(revision);
  });
});

describe("canvas steps in the log", () => {
  /** A design with every canvas command, two images, an anchor and a rename. */
  function design(ops: PilotCadOps) {
    const a = asset(ops, 400, 200), b = must(ops.addAsset(JPEG)).asset;
    const one = insert(ops, { path: a, plane: "YZ", width: 80, center: [5, 5] }).feature;
    const two = insert(ops, { path: b, plane: "XY", width: 30, name: "Photo" }).feature;
    must(run(ops, "canvas.calibrate", { canvas: one, a: [0, 0], b: [20, 0], distance: 30 }));
    must(run(ops, "canvas.straighten", { canvas: one, a: [0, 0], b: [10, 1] }));
    must(run(ops, "canvas.edit", { canvas: "Photo", opacity: 0.25, name: "Plan" }));
    must(run(ops, "canvas.frame_sketch", { canvas: two }));
    must(run(ops, "canvas.delete", { canvas: one }));
    must(ops.undo(meta(ops, "keep the first canvas")));
    return { a, b, one, two };
  }

  it("builds no geometry: a fresh replay without assets shows the same canvases, and the fingerprint compares them", () => {
    const ops = fresh();
    design(ops);
    expect(ops.getState().bodies).toEqual([]);
    const again = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((r) => r.entry));
    expect(canvases(again)).toEqual(canvases(ops));
    expect(compareFingerprints(fingerprint(ops), fingerprint(again))).toEqual([]);
    expect(fingerprint(ops).canvases).toHaveLength(2);
    expect(fingerprint(fresh())).not.toHaveProperty("canvases");
    // A moved canvas is named by the comparison.
    must(run(ops, "canvas.edit", { canvas: "Plan", visible: false }));
    expect(compareFingerprints(fingerprint(again), fingerprint(ops)).join("\n")).toContain("canvases");
  });

  it("amends as other steps do: an insert's width and image, refused when the step would fail", () => {
    const ops = fresh();
    const { one, two } = design(ops);
    const wide = canvas(ops, one).width;
    must(ops.amend(one, { width: 10 }, meta(ops, "narrower")));
    // Calibrate scales by 30/20 and runs again after the amend.
    expect(Math.abs(canvas(ops, one).width - 15)).toBeLessThan(1e-9);
    expect(wide).not.toBe(15);
    const c = asset(ops, 10, 30);
    must(ops.amend(one, { path: c }, meta(ops, "another picture")));
    expect(canvas(ops, one)).toMatchObject({ asset: c, pixels: [10, 30] });
    expect(Math.abs(canvas(ops, one).height - 45)).toBeLessThan(1e-9);
    expect(refused(ops.amend(one, { path: `assets/${"1".repeat(64)}.png` }, meta(ops, "a missing picture")), "BadParams").what).toContain("asset");
    expect(refused(ops.amend(one, { frame: true }, meta(ops, "frame it")), "BadParams").what).toContain("canvas.frame_sketch");
    const frameStep = ops.getState().steps.find((s) => s.command === "canvas.frame_sketch")!.stepId;
    refused(ops.amend(frameStep, { name: "x" }, meta(ops, "rename the frame")), "BadParams");
    // The edit that renamed Photo, amended to move it while its frame's anchor holds it: refused.
    const edit = ops.getState().steps.find((s) => s.command === "canvas.edit")!.stepId;
    must(ops.amend(edit, { opacity: 0.75 }, meta(ops, "more opaque")));
    expect(canvas(ops, two).opacity).toBe(0.75);
    refused(ops.amend(edit, { canvas: one }, meta(ops, "another canvas")), "BadParams");
    const lock = must(run(ops, "canvas.edit", { canvas: one, locked: true }));
    const straighten = ops.getState().steps.find((s) => s.command === "canvas.straighten")!.stepId;
    void lock;
    // An amend of the straighten before the lock still lands (the lock comes after it).
    must(ops.amend(straighten, { angle: 10 }, meta(ops, "ten degrees")));
  });

  // Value: protects=a canvas's image survives save and Open through the project file, a bare log opens with
  // E_ASSET_MISSING, and Open keeps an asset only under the name its bytes hash to; fails_when=the assets are not saved
  // beside the log, or AssetStore.load stops checking the hash and a swapped picture shows under the canvas's name;
  // why_new=canvases are the first assets (plan scans P3); seam=CadRuntime open, log and asset requests;
  // no_claim=container.ts's own hash check when it reads a .nuocad (covered by the project file tests).
  it("saves its images in the project file and opens them again; a bare log opens with a warning", () => {
    const rt = new CadRuntime(kernel, solver);
    const added = rt.handle({ kind: "asset.add", bytes: png(400, 200) });
    expect(added).toMatchObject({ kind: "asset.added", ok: true, asset: { format: "png", pixels: [400, 200] } });
    const name = added.kind === "asset.added" && added.ok ? added.asset.asset : "";
    const refusedAdd = rt.handle({ kind: "asset.add", bytes: new TextEncoder().encode("<svg/>") });
    expect(refusedAdd).toMatchObject({ kind: "asset.added", ok: false });
    const m = rt.handle({ kind: "mutate", mutation: { call: { op: "execute", id: "canvas.insert", params: { path: name, width: 40, plane: "XZ" } }, intent: "a reference photo", expectedRevision: 0 } });
    expect(m).toMatchObject({ kind: "mutated", ok: true });
    const snap = m.kind === "mutated" ? m.snapshot : null;
    expect(snap?.state.canvases).toHaveLength(1);
    expect(snap?.state.canvases[0]).toMatchObject({ asset: name, width: 40, height: 20 });
    const saved = rt.handle({ kind: "log" });
    if (saved.kind !== "log") throw new Error(saved.kind);
    expect(Object.keys(saved.assets)).toEqual([name]);
    const file = writeProject({ ...newProject(saved.log), files: new Map(Object.entries(saved.assets)) });
    const read = readDesignFile(file);
    if (!read.ok) throw new Error(read.what);
    const other = new CadRuntime(kernel, solver);
    const opened = other.handle({ kind: "open", log: read.project.log, assets: assetsOf(read.project) });
    expect(opened).toMatchObject({ kind: "opened", ok: true, warnings: [] });
    expect(opened.kind === "opened" && opened.ok && opened.snapshot.state.canvases).toEqual(snap?.state.canvases);
    const bytes = other.handle({ kind: "asset", name });
    expect(bytes.kind === "asset" && bytes.ok && imageInfo(bytes.bytes)).toEqual({ format: "png", pixels: [400, 200], orientation: 1 });
    expect(other.handle({ kind: "asset", name: "assets/nope.png" })).toMatchObject({ kind: "asset", ok: false });
    // The same asset added again is held once, and saved once.
    expect(other.handle({ kind: "asset.add", bytes: png(400, 200) })).toMatchObject({ ok: true, asset: { asset: name } });
    // A bare log (no assets) still opens, its canvases drawn without an image.
    const bare = new CadRuntime(kernel, solver).handle({ kind: "open", log: saved.log });
    expect(bare).toMatchObject({ kind: "opened", ok: true });
    expect(bare.kind === "opened" && bare.ok && bare.warnings.join(" ")).toContain("E_ASSET_MISSING");
    expect(bare.kind === "opened" && bare.ok && bare.snapshot.state.canvases).toEqual(snap?.state.canvases);
    // Assets handed to Open are kept only under the name their bytes hash to: another picture under the canvas's name,
    // and a name outside assets/<sha256>.<ext>, are left out with a warning each, and the canvas reads as missing its
    // image rather than showing the wrong one (AssetStore.load; a regression that skips the hash check fails here).
    const swapped = new CadRuntime(kernel, solver);
    const tampered = swapped.handle({ kind: "open", log: saved.log, assets: { [name]: png(400, 200, 7), "plan.png": png(400, 200) } });
    expect(tampered).toMatchObject({ kind: "opened", ok: true });
    const said = tampered.kind === "opened" && tampered.ok ? tampered.warnings.join("\n") : "";
    expect(said).toContain(`asset ${name} is not named by its bytes' SHA-256`);
    expect(said).toContain("asset plan.png is not named by its bytes' SHA-256");
    expect(said).toContain(`E_ASSET_MISSING: asset ${name}`);
    expect(swapped.handle({ kind: "asset", name })).toMatchObject({ kind: "asset", ok: false });
    expect(tampered.kind === "opened" && tampered.ok && tampered.snapshot.state.canvases).toEqual(snap?.state.canvases);
    // A design with no canvases saves no assets.
    expect(new CadRuntime(kernel, solver).handle({ kind: "log" })).toMatchObject({ assets: {} });
  });

  // Value: protects=a watched file's replay (a demo, Watch Recording) shows its canvases' images: replay.begin takes the
  // file's assets and the client that replays reads them, while another client keeps the open design's; the open
  // design's own replay shows its own; fails_when=the player builds its prefixes without assets, or `asset` answers from
  // the open design during a replay, so a demo's canvas is drawn blank; why_new=/code-review of the feature demos
  // (2026-12-16): canvas demos played without their images; seam=CadRuntime replay.begin and asset; no_claim=the drawing.
  it("replays a watched file with its canvases' images", () => {
    const made = new CadRuntime(kernel, solver);
    const added = made.handle({ kind: "asset.add", bytes: png(400, 200) });
    const name = added.kind === "asset.added" && added.ok ? added.asset.asset : "";
    made.handle({ kind: "mutate", mutation: { call: { op: "execute", id: "canvas.insert", params: { path: name, width: 40, plane: "XZ" } }, intent: "a reference photo", expectedRevision: 0 } });
    const saved = made.handle({ kind: "log" });
    if (saved.kind !== "log") throw new Error(saved.kind);

    const rt = new CadRuntime(kernel, solver);
    const me = rt.connect(() => {});
    const other = rt.connect(() => {});
    expect(rt.handle({ kind: "replay.begin", log: saved.log, assets: saved.assets }, me)).toMatchObject({ kind: "replay.begun", ok: true, warnings: [] });
    expect(rt.handle({ kind: "replay.show", history: "everything", upTo: 1 }, me)).toMatchObject({ ok: true });
    expect(rt.handle({ kind: "asset", name }, me)).toMatchObject({ kind: "asset", ok: true });
    expect(rt.handle({ kind: "asset", name }, other)).toMatchObject({ kind: "asset", ok: false }); // the open design has none
    rt.handle({ kind: "replay.end" }, me);
    // Without them it still replays, and says the canvas has no image.
    const bare = rt.handle({ kind: "replay.begin", log: saved.log }, me);
    expect(bare.kind === "replay.begun" && bare.ok && bare.warnings.join(" ")).toContain(`E_ASSET_MISSING: asset ${name}`);
    rt.handle({ kind: "replay.end" }, me);
    // The open design's own replay shows the images it holds.
    expect(made.handle({ kind: "replay.begin" })).toMatchObject({ ok: true });
    made.handle({ kind: "replay.show", history: "everything", upTo: 1 });
    expect(made.handle({ kind: "asset", name })).toMatchObject({ kind: "asset", ok: true });
  });
});

describe("an SVG drawn into a PNG (src/ui/canvasSvg.ts, upstream canvas_svg.rs)", () => {
  const SQUARES = '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20" viewBox="0 0 40 20"><rect width="20" height="20" fill="#ff0000"/></svg>';
  const bytes = (s: string) => new TextEncoder().encode(s);

  // an_svg_becomes_a_png_of_its_shape_and_colours: a 2:1 drawing becomes a 2:1 picture, its longest side as asked.
  it("keeps the drawing's shape at the side asked, 1024 by default and 4096 at most", () => {
    expect(svgSize(SQUARES)).toEqual({ width: 40, height: 20 });
    expect(rasterSize({ width: 40, height: 20 }, 200)).toEqual([200, 100]);
    expect(rasterSize({ width: 40, height: 20 })).toEqual([DEFAULT_SIDE, DEFAULT_SIDE / 2]);
    expect(rasterSize({ width: 40, height: 20 }, 1e6)).toEqual([MAX_SIDE, MAX_SIDE / 2]);
    expect(rasterSize({ width: 1, height: 1e6 }, 100)).toEqual([1, 100]);
    const p = prepareSvg(bytes(SQUARES), 200);
    expect(p.ok && p.pixels).toEqual([200, 100]);
    expect(p.ok && p.svg).toContain('viewBox="0 0 40 20" width="200" height="100" preserveAspectRatio="none"');
  });

  it("reads sizes as resvg does: units at 96 dpi, a missing side from the viewBox's shape, else 100", () => {
    expect(svgSize('<svg width="10mm" height="1in"/>')).toEqual({ width: (10 * 96) / 25.4, height: 96 });
    expect(svgSize('<svg viewBox="0 0 30 10"/>')).toEqual({ width: 30, height: 10 });
    expect(svgSize('<svg width="60" viewBox="0 0 30 10"/>')).toEqual({ width: 60, height: 20 });
    expect(svgSize("<svg/>")).toEqual({ width: 100, height: 100 });
    expect(svgSize('<svg width="0" height="10"/>')).toBeNull();
    expect(svgSize("<html/>")).toBeNull();
    // Without a viewBox the drawing gets one, so it scales with the picture's size.
    const p = prepareSvg(bytes('<svg width="40" height="20"><rect width="40" height="20"/></svg>'), 80);
    expect(p.ok && p.svg).toContain('viewBox="0 0 40 20" width="80" height="40"');
  });

  it("refuses what upstream refuses: SVGZ, a document that is not an SVG, an SVG with no size", () => {
    expect(prepareSvg(new Uint8Array([0x1f, 0x8b, 8, 0]))).toEqual({ ok: false, error: "a compressed SVG (SVGZ) cannot be inserted: save it as a plain SVG" });
    expect(prepareSvg(bytes("<html><body>no drawing</body></html>"))).toMatchObject({ ok: false, error: expect.stringContaining("cannot be read") });
    expect(prepareSvg(bytes('<svg width="-5" height="5"/>'))).toEqual({ ok: false, error: "the SVG has no size" });
  });

  // an_image_naming_a_file_draws_nothing: nothing outside the file is read; NuoCAD also strips what could run.
  it("takes out scripts, handlers, foreignObject, the DOCTYPE and references past the file", () => {
    const dirty = `<!DOCTYPE svg [ <!ENTITY a "x"> ]>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" onload="alert(1)" width="10" height="10">
  <script>alert(2)</script><svg:script href="evil.js"/>
  <foreignObject><iframe src="https://example.com"/></foreignObject>
  <style>@import url(https://example.com/a.css); rect { fill: url(#g); background: url('file:///etc/passwd') }</style>
  <image href="/etc/passwd"/><image xlink:href='https://example.com/x.png'/>
  <image href="data:image/png;base64,AAAA"/><use href="#g" onclick="x()"/>
</svg>`;
    const clean = cleanSvg(dirty);
    for (const bad of ["DOCTYPE", "ENTITY", "alert", "script", "evil", "foreignObject", "iframe", "@import", "example.com", "passwd", "onclick", "onload"]) {
      expect(clean, bad).not.toContain(bad);
    }
    expect(clean).toContain('href="data:image/png;base64,AAAA"');
    expect(clean).toContain('href="#g"');
    expect(clean).toContain("url(#g)");
    expect(svgSize(clean)).toEqual({ width: 10, height: 10 });
  });

  // Review findings: the DOCTYPE pattern backtracked exponentially on brackets in quotes (40 pairs ran for minutes), and
  // the script, url( and comment patterns scanned to the end for each start that does not close (quadratic). The bound
  // is generous: each case below took seconds or more before; it takes milliseconds now.
  it("cleans a crafted DOCTYPE and runs of unclosed tags in time linear in their length", () => {
    const doctype = `<!DOCTYPE ${'"[]"'.repeat(40)}'['><svg width='10' height='10'/>`;
    expect(isSvg(bytes(doctype))).toBe(true);
    expect(cleanSvg(doctype)).toBe("<svg width='10' height='10'/>");
    const head = '<svg width="10" height="10">';
    for (const run of ["<script", "<svg:script>", "<foreignObject", "url(", "<!--"]) {
      const text = head + run.repeat(50_000);
      const t0 = performance.now();
      const p = prepareSvg(bytes(text), 10);
      expect(performance.now() - t0, run).toBeLessThan(1000);
      expect(p.ok && p.pixels, run).toEqual([10, 10]);
    }
    // What does not close stays as it was: the browser refuses the file, as it did.
    expect(cleanSvg(head + "<script".repeat(3))).toBe(head + "<script".repeat(3));
    expect(cleanSvg(head + "<svg:script>".repeat(3))).toBe(head);
  });
});
