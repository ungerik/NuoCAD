// Unlimited-SVG's pipeline (src/compute/unlimitedSvg.ts; docs/plans/2026-12-13-plan-scans.md, P6): the pad the model card
// makes (Pillow's ImageOps.pad, its rounding included), the model's SVG taken out of its answer with its repeated ids
// renamed, the pad and scale undone, and the drawing placed on the canvas. The placement is checked end to end: a
// synthetic "model answer" whose marks sit at known pixels of the picture goes through the pipeline and
// sketch.insert_svg (called through PilotCadOps as the dialog's OK calls it), and every mark must land on the canvas
// where those pixels are drawn, on plain, turned, flipped, portrait, anchored and sheared canvases.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { CanvasView } from "../src/ops/canvas.js";
import { toWorld } from "../src/geom/frame.js";
import type { Frame, Vec2, Vec3 } from "../src/kernel/types.js";
import {
  apply,
  compose,
  cornersOn,
  dedupeIds,
  extractSvg,
  imageToModel,
  MODEL_VIEW_SIDE,
  modelToImage,
  padGeometry,
  paddingPicks,
  pixelOnCanvas,
  placeOnCanvas,
  readModelSvg,
  roundHalfEven,
  writeSvg,
  type ModelSvg,
} from "../src/compute/unlimitedSvg.js";
import { classifySvg, DEFAULT_FILTER, filteredSvg } from "../src/sketch/svgFilter.js";
import { agentCall } from "./agent-call.js";
import { kernel, meta, must, solver } from "./support.js";

/** A PNG header of w × h (canvas.test.ts's): enough for canvas.insert, which reads only the header. */
function png(w: number, h: number, salt = 0): Uint8Array {
  const b = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];
  for (const v of [w, h]) b.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
  b.push(8, 6, 0, 0, 0, 0, 0, 0, salt & 255);
  return new Uint8Array(b);
}

const VB = [0, 0, MODEL_VIEW_SIDE, MODEL_VIEW_SIDE] as const;

/** The pixels the marks sit at, as fractions of the picture: asymmetric, so a mirror or a turn would move them. */
const MARKS: readonly Vec2[] = [
  [0.2, 0.25],
  [0.8, 0.25],
  [0.5, 0.75],
  [0.1, 0.9],
];
/** A mark's half size, in picture pixels: 2% of the short side, so the filter's Tiny class (0.5% of the drawing's
 *  diagonal) keeps it. */
const half = (w: number, h: number) => 0.02 * Math.min(w, h);

/** A model answer for a w × h picture as the model writes it (1024 square for the padded 2048 one; seen 2026-12-13): a
 *  white background over the whole square, a square outline round each mark, and a stroke on the padding. Chatter
 *  round it, and an id written twice. */
function modelAnswer(w: number, h: number): string {
  const pad = padGeometry(w, h);
  const toModel = imageToModel(VB, pad, w, h);
  const k = half(w, h);
  const sq = (c: Vec2) => {
    const p = [apply(toModel, [c[0] - k, c[1] - k]), apply(toModel, [c[0] + k, c[1] - k]), apply(toModel, [c[0] + k, c[1] + k]), apply(toModel, [c[0] - k, c[1] + k])];
    return `M${p.map((q) => `${q[0]} ${q[1]}`).join(" L")} Z`;
  };
  const marks = MARKS.map(([u, v], i) => `<path id="${i === 1 ? "mark" : i === 2 ? "mark" : `m${i}`}" stroke="#000" fill="none" d="${sq([u * w, v * h])}"/>`).join("\n    ");
  // Wholly on the padding (only a picture that is not square has padding; then it sits in the first strip).
  const strip = w === h ? "" : w > h ? `<path stroke="#f00" fill="none" d="M100 2 L900 2"/>` : `<path stroke="#f00" fill="none" d="M2 100 L2 900"/>`;
  return `Sure! <svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024" stroke-width="2">
  <g id="background"><path fill="#fff" d="M0 0H1024V1024H0Z"/></g>
  <g id="marks">
    ${marks}
  </g>
  ${strip}
</svg> done`;
}

/** Each mark's corners in the picture's pixels. */
const markCorners = (w: number, h: number): Vec2[] => {
  const k = half(w, h);
  return MARKS.flatMap(([u, v]): Vec2[] => [[u * w - k, v * h - k], [u * w + k, v * h - k], [u * w + k, v * h + k], [u * w - k, v * h + k]]);
};

const run = (ops: PilotCadOps, id: string, params: Record<string, unknown>) => agentCall(ops, id, params, meta(ops, id)) as ReturnType<PilotCadOps["execute"]>;
const canvasOf = (ops: PilotCadOps, id: string): CanvasView => (ops.getState().canvases as CanvasView[]).find((c) => c.id === id)!;

/** Where picture pixel `p` is drawn in the world, by the canvas's world corners (the viewport's quad). */
function onPicture(c: Pick<CanvasView, "corners" | "pixels">, p: Vec2): Vec3 {
  const [bl, br, , tl] = c.corners;
  const s = p[0] / c.pixels[0], t = 1 - p[1] / c.pixels[1];
  return [0, 1, 2].map((k) => bl[k]! + (br[k]! - bl[k]!) * s + (tl[k]! - bl[k]!) * t) as unknown as Vec3;
}

/** The pipeline as the app runs it, then sketch.insert_svg into a new sketch on `frame` (the canvas's plane), with the
 *  padding picks applied as the Insert SVG dialog applies them: the sketch's points in the world. */
function insertOnCanvas(ops: PilotCadOps, c: Pick<CanvasView, "corners" | "pixels">, frame: Frame): { world: Vec3[]; mode: string } {
  const [w, h] = c.pixels;
  const m = readModelSvg(modelAnswer(w, h), w, h) as ModelSvg;
  expect("error" in m).toBe(false);
  const local = cornersOn(frame, c.corners);
  if ("error" in local) throw new Error(local.error);
  const placed = placeOnCanvas(m, local);
  const picks = paddingPicks(writeSvg(m), w, h);
  const text = filteredSvg(classifySvg(placed.text), { ...DEFAULT_FILTER, picks });
  const sketch = must(ops.sketch.create({ plane: { origin: frame.origin, x_dir: frame.xDir, y_dir: frame.yDir } }, meta(ops, "a sketch on the canvas"))).feature;
  const added = new Set(must(ops.execute("sketch.insert_svg", { text, ...placed.placement }, meta(ops, "Insert SVG"))).created?.points ?? []);
  const sk = ops.sketches().find((k) => k.stepId === sketch)!;
  return { world: sk.points.filter((p) => added.has(p.id)).map((p) => toWorld(sk.frame, p.pos)), mode: placed.mode };
}

/** Every mark corner has a sketch point within `tol` mm of where the canvas draws that pixel, and nothing else was
 *  inserted (the background and the padding stroke were left out). */
function expectOnPicture(c: Pick<CanvasView, "corners" | "pixels">, world: readonly Vec3[], tol = 1e-6): void {
  const want = markCorners(c.pixels[0], c.pixels[1]).map((p) => onPicture(c, p));
  expect(world).toHaveLength(want.length);
  for (const [i, q] of want.entries()) {
    const best = Math.min(...world.map((p) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])));
    expect(best, `mark corner ${i}`).toBeLessThan(tol);
  }
}

describe("the pad (Pillow ImageOps.pad)", () => {
  // Value: protects=where the picture lies in the square the model reads, to the pixel, as Pillow puts it (its round()
  // halves to even); fails_when=a half rounds up (a one-pixel shift of the whole drawing) or the long side is not 2048;
  // why_new=the pipeline is new; seam=padGeometry; no_claim=the pixels themselves (the browser draws them).
  it("puts the long side at 2048 and centres the other, rounding halves to even", () => {
    expect([0.5, 1.5, 2.5, -1.5, 2.4, 2.6].map(roundHalfEven)).toEqual([0, 2, 2, -2, 2, 3]);
    expect(padGeometry(2048, 2048)).toEqual({ side: 2048, dx: 0, dy: 0, dw: 2048, dh: 2048 });
    expect(padGeometry(1000, 500)).toEqual({ side: 2048, dx: 0, dy: 512, dw: 2048, dh: 1024 });
    // 2048 · 3 / 5 = 1228.8 → 1229; (2048 − 1229) / 2 = 409.5 → 410 (even), where rounding half up would agree; 2 / 3:
    // 1365.33 → 1365, (2048 − 1365) / 2 = 341.5 → 342.
    expect(padGeometry(5, 3)).toMatchObject({ dx: 0, dy: 410, dh: 1229 });
    expect(padGeometry(3, 2)).toMatchObject({ dy: 342, dh: 1365 });
    // (2048 − 1371) / 2 = 338.5 → 338: here half-even and half-up differ.
    expect(padGeometry(2048, 1371)).toMatchObject({ dy: 338, dh: 1371 });
    expect(padGeometry(500, 1000)).toEqual({ side: 2048, dx: 512, dy: 0, dw: 1024, dh: 2048 });
    // A sliver keeps a pixel.
    expect(padGeometry(100_000, 1).dh).toBe(1);
  });

  // Value: protects=undoing the pad and the scale: the model's units back to the picture's pixels, at any aspect;
  // fails_when=the offset is applied before the scale, or x and y share one factor; why_new=new; seam=modelToImage.
  it("maps the model's square back to the picture and forth, at several aspect ratios", () => {
    for (const [w, h] of [[640, 480], [480, 640], [1000, 1000], [4961, 3508], [3, 2], [7, 1000]] as const) {
      const pad = padGeometry(w, h);
      for (const vb of [VB, [0, 0, 2048, 2048], [-10, 5, 512, 512]] as const) {
        const there = modelToImage(vb, pad, w, h), back = imageToModel(vb, pad, w, h);
        for (const p of [[0, 0], [w, h], [w / 3, h / 7], [-5, h + 9]] as Vec2[]) {
          const q = apply(there, apply(back, p));
          expect(Math.hypot(q[0] - p[0], q[1] - p[1])).toBeLessThan(1e-9 * Math.max(w, h));
        }
        // The picture's corners in the model's units are the pad's corners.
        const tl = apply(back, [0, 0]), br = apply(back, [w, h]);
        expect(tl[0]).toBeCloseTo(vb[0] + (pad.dx * vb[2]) / 2048, 9);
        expect(br[1]).toBeCloseTo(vb[1] + ((pad.dy + pad.dh) * vb[3]) / 2048, 9);
      }
    }
    expect(compose([2, 0, 0, 3, 1, 1], [1, 0, 0, 1, 5, 7])).toEqual([2, 0, 0, 3, 11, 22]);
  });
});

describe("the model's answer", () => {
  // Value: protects=the card's post-processing (the first <svg…</svg> of the text) and the known quirk of repeated ids;
  // fails_when=chatter round the SVG reaches the dialog, or a repeated id is kept (a reference would hit the wrong one)
  // or a reference is renamed; why_new=new; seam=extractSvg, dedupeIds, readModelSvg.
  it("takes the SVG out of the text and renames repeated ids, references kept", () => {
    expect(extractSvg("x <svg a='1'><g/></svg> y <svg></svg>")).toBe("<svg a='1'><g/></svg>");
    expect(extractSvg("<svgfoo></svgfoo>")).toBeNull();
    const d = dedupeIds(`<svg><path id="a"/><path id="a"/><path id='a-2'/><path id="a"/><use href="#a"/><path data-id="a"/></svg>`);
    expect(d.renamed).toBe(2);
    expect(d.svg).toBe(`<svg><path id="a"/><path id="a-3"/><path id='a-2'/><path id="a-4"/><use href="#a"/><path data-id="a"/></svg>`);
    expect(readModelSvg("no drawing here", 10, 10)).toEqual({ error: "the model's answer holds no <svg> drawing" });
    expect(readModelSvg('<svg viewBox="0 0 1024 1024"><path d="M0 0', 10, 10)).toEqual({ error: expect.stringContaining("cut off") });
    const m = readModelSvg(modelAnswer(400, 300), 400, 300) as ModelSvg;
    expect(m.renamed).toBe(1);
    expect(m.carried).toEqual(['stroke-width="2"']);
    const text = writeSvg(m);
    expect(text).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 400 300">/);
    expect(classifySvg(text).error).toBeNull();
  });

  // Value: protects=the padding cropped away: what lies wholly on it, and the model's background fill, start switched
  // off in the dialog's filter, the drawing itself kept; fails_when=the background or a stroke on the grey is
  // inserted as geometry, or a mark is dropped; why_new=new; seam=paddingPicks.
  it("switches off the background and what lies on the padding", () => {
    for (const [w, h] of [[400, 300], [300, 400], [500, 500]] as const) {
      const m = readModelSvg(modelAnswer(w, h), w, h) as ModelSvg;
      const text = writeSvg(m);
      const c = classifySvg(text);
      const picks = paddingPicks(text, w, h);
      const off = Object.keys(picks).map(Number);
      expect(off.every((el) => picks[el] === false)).toBe(true);
      expect(off).toHaveLength(w === h ? 1 : 2); // the background, and the padding stroke when there is padding
      const kept = c.units.filter((u) => !off.includes(u.el));
      expect(kept).toHaveLength(MARKS.length);
    }
  });
});

describe("the drawing lands on the picture (sketch.insert_svg through PilotCadOps)", () => {
  const cases: { name: string; w: number; h: number; insert: Record<string, unknown> }[] = [
    { name: "plain, on XY", w: 400, h: 300, insert: { plane: "XY", center: [10, 5], width: 80 } },
    { name: "turned and flipped, on XZ moved along its normal", w: 400, h: 300, insert: { plane: "XZ", offset: 7, center: [-12, 30], width: 55, angle: 30, flip: true } },
    { name: "portrait, turned the other way, on YZ", w: 300, h: 500, insert: { plane: "YZ", center: [3, -4], width: 20, angle: -75 } },
    { name: "square, flipped, very small", w: 256, h: 256, insert: { plane: "XY", center: [0.5, 0.25], width: 0.75, angle: 181, flip: true } },
    { name: "a wide plan sheet, large", w: 4961, h: 3508, insert: { plane: "XY", center: [5000, -2000], width: 8410, angle: 1.5 } },
  ];
  for (const k of cases) {
    // Value: protects=the canvas's centre, width, angle, flip and plane carried into sketch.insert_svg's at, scale,
    // angle and the sketch's plane, so each mark lands on its pixel; fails_when=the y flip, the mirror, the turn's
    // direction or the pad's offset is wrong (a mark lands off the picture); why_new=new; seam=placeOnCanvas;
    // no_claim=what the model draws.
    it(`${k.name}: every mark within 1e-6 mm of its pixel`, () => {
      const ops = new PilotCadOps(kernel, solver);
      const asset = must(ops.addAsset(png(k.w, k.h))).asset;
      const id = must(run(ops, "canvas.insert", { path: asset, ...k.insert })).feature;
      const c = canvasOf(ops, id);
      const { world, mode } = insertOnCanvas(ops, c, c.frame);
      expect(mode).toBe("similar");
      expectOnPicture(c, world, 1e-6 * Math.max(1, c.width));
    });
  }

  // Value: protects=an anchored canvas, placed by its anchor sketch's points (Frame Sketch), is followed into that
  // sketch's plane; fails_when=the canvas's own placement is used instead of the anchor's frame; why_new=new;
  // seam=cornersOn with the anchor's frame.
  it("an anchored canvas (Frame Sketch): the marks land where its anchor draws it", () => {
    for (const flip of [false, true]) {
      const ops = new PilotCadOps(kernel, solver);
      const asset = must(ops.addAsset(png(400, 200))).asset;
      const id = must(run(ops, "canvas.insert", { path: asset, plane: "XZ", offset: 10, center: [20, 15], width: 20, angle: 30, flip })).feature;
      must(run(ops, "canvas.frame_sketch", { canvas: id }));
      const c = canvasOf(ops, id);
      expect(c.anchored).toBe(true);
      const { world } = insertOnCanvas(ops, c, c.frame);
      expectOnPicture(c, world);
    }
  });

  // Value: protects=a frame that is not a turned and scaled picture (an anchor's corners sheared or stretched): the
  // whole map goes into the text and the drawing still lands on the picture; fails_when=the similar placement is used
  // for a sheared frame (marks off by the shear); why_new=new; seam=placeOnCanvas's affine mode.
  it("a sheared, stretched frame: the whole map is written into the drawing", () => {
    const ops = new PilotCadOps(kernel, solver);
    const frame: Frame = { origin: [1, 2, 3], xDir: [0, 1, 0], yDir: [0, 0, 1], normal: [1, 0, 0] };
    const local: [Vec2, Vec2, Vec2, Vec2] = [[10, 10], [70, 18], [75, 60], [15, 52]];
    const c = { pixels: [300, 200] as const, corners: local.map((p) => toWorld(frame, p)) as unknown as CanvasView["corners"] };
    const { world, mode } = insertOnCanvas(ops, c, frame);
    expect(mode).toBe("affine");
    expectOnPicture(c, world);
    // The ghost's and the tests' map agrees with the canvas's quad.
    expect(pixelOnCanvas(local, 300, 200, [0, 200])).toEqual([10, 10]);
    expect(pixelOnCanvas(local, 300, 200, [0, 0])).toEqual([15, 52]);
  });

  // Value: protects=a canvas that is not on the open sketch's plane is refused rather than squashed onto it;
  // fails_when=the corners are projected; why_new=new; seam=cornersOn.
  it("refuses a sketch plane the canvas does not lie on", () => {
    const xy: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
    const corners = [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] as unknown as CanvasView["corners"];
    expect(cornersOn(xy, corners)).toEqual({ error: expect.stringContaining("does not lie on the plane") });
  });
});
