// The Insert SVG dialog's filter set (plan scans P1, src/sketch/svgFilter.ts; NuoCAD's own, upstream has no filter):
// the classes each element is sorted into, the rows and picks, and the text the dialog sends to sketch.insert_svg. The
// filter's contract is checked on the fuzz corpus (tests/svg-fuzz/corpus/ and the reader tests' inputs) and on generated
// and mutated SVGs: the text it writes always reads, with every class on it inserts what the file inserts, and with any
// rows and picks it draws exactly the geometry of the elements it keeps.

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { planSvgInsert } from "../src/sketch/drawing.js";
import { DrawingError, readSvgDrawing, svgElements, type DrawingGeom } from "../src/sketch/svg.js";
import {
  attrValueSpan,
  classifySvg,
  colourKey,
  DEFAULT_FILTER,
  FILTER_CLASSES,
  filterRows,
  filteredSvg,
  filterSvgText,
  hatchSegments,
  HATCH_MIN_RUN,
  removedElements,
  setRow,
  togglePick,
  unitKept,
  type FilterSettings,
  type SvgClassified,
} from "../src/sketch/svgFilter.js";
import { genSvg, mutate, Rng, seedCorpus } from "./svg-fuzz/generators.js";

/** Geometry without the element indices, which shift when elements are cut out. */
const shapes = (g: readonly DrawingGeom[]) => g.map(({ source: _s, via: _v, ...rest }) => rest);

/** The classes and pick state of the element with id `id`. */
function unitById(c: SvgClassified, id: string) {
  const u = c.units.find((x) => c.elements[x.el]!.attrs["id"] === id);
  if (!u) throw new Error(`no unit ${id}`);
  return u;
}

/** Every switchable row on. */
function allOn(c: SvgClassified): FilterSettings {
  return filterRows(c, DEFAULT_FILTER).reduce((f, r) => setRow(f, r.key, true), DEFAULT_FILTER);
}

/** The geometry of the units `f` keeps, in the file's order (what the filtered text must draw). */
function keptGeometry(c: SvgClassified, f: FilterSettings): DrawingGeom[] {
  const keep = new Set(c.units.filter((u) => unitKept(c, u, f)).flatMap((u) => u.pieces));
  return c.geometry.filter((_, k) => keep.has(k));
}

/** The filter's contract on one file and setting: the text reads, and draws exactly the kept units' geometry. */
function checkFiltered(c: SvgClassified, f: FilterSettings, label: string): string {
  const out = filteredSvg(c, f);
  expect(svgElements(out).error, label).toBeUndefined();
  expect(shapes(readSvgDrawing(out).geometry), label).toEqual(shapes(keptGeometry(c, f)));
  return out;
}

const SAMPLE = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="100mm" height="100mm" viewBox="0 0 100 100">
 <defs>
  <path id="unused" d="M0 0 L10 10" stroke="#000"/>
  <path id="cell" d="M0 0 h5 v5 z" stroke="#000" fill="none"/>
  <pattern id="hatch" width="4" height="4"><path id="pat" d="M0 4 L4 0" stroke="#000"/></pattern>
 </defs>
 <g id="layer1" inkscape:label="Walls" stroke="#000" fill="none">
  <rect id="frame" x="0" y="0" width="100" height="100"/>
  <path id="red" d="M10 10 L 90 10" stroke="red"/>
 </g>
 <g id="dims" stroke="#00f" fill="none">
  <line id="dimline" x1="10" y1="50" x2="90" y2="50"/>
  <polygon id="arrow" points="10,50 12,49.5 12,50.5" fill="#00f"/>
  <line id="tick" x1="89.6" y1="49.6" x2="90.4" y2="50.4"/>
 </g>
 <g class="hatching" stroke="#000">
  <line id="h1" x1="40" y1="60" x2="48" y2="60"/><line id="h2" x1="40" y1="62" x2="48" y2="62"/>
  <line id="h3" x1="40" y1="64" x2="48" y2="64"/><line id="h4" x1="40" y1="66" x2="48" y2="66"/>
  <line id="h5" x1="40" y1="68" x2="48" y2="68"/>
 </g>
 <text id="label" x="5" y="95">Label <tspan>two</tspan></text>
 <image id="photo" href="photo.png" width="10" height="10"/>
 <circle id="dot" cx="50" cy="80" r="0.2" stroke="#000" fill="none"/>
 <rect id="solid" x="20" y="20" width="10" height="10" fill="#888"/>
 <path id="none" d="M60 30 h10" stroke="#000" style="fill:none; display:none"/>
 <path id="invisible" d="M60 32 h10" stroke="#000" visibility="hidden"/>
 <path id="clear" d="M60 35 h10" stroke="#000" opacity="0"/>
 <use id="placed" href="#cell" x="70" y="20"/>
 <rect id="patterned" x="80" y="80" width="10" height="10" fill="url(#hatch)"/>
</svg>`;

describe("the classes (svgFilter.ts classifySvg)", () => {
  // Value: protects=every class of the plan's table sorts the elements it describes, an element in several classes is in
  // each; fails_when=a heuristic stops finding its element or starts catching one it should not; why_new=the filter set
  // is NuoCAD's own (plan scans P1); seam=none; no_claim=CSS style sheets (not read).
  it("sorts each element into the classes the plan names", () => {
    const c = classifySvg(SAMPLE);
    expect(c.error).toBeNull();
    const cls = (id: string) => unitById(c, id).classes;
    expect(cls("label")).toEqual(["text", "fill"]);
    expect(cls("photo")).toEqual(["images"]);
    expect(cls("unused")).toEqual(["hidden"]);
    expect(cls("pat")).toEqual(["hidden"]);
    expect(cls("none")).toContain("hidden");
    expect(cls("invisible")).toContain("hidden");
    expect(cls("clear")).toContain("hidden");
    expect(cls("solid")).toEqual(["fill"]);
    expect(cls("patterned")).toEqual(["fill", "hatching"]);
    for (const h of ["h1", "h2", "h3", "h4", "h5"]) expect(cls(h)).toEqual(["hatching"]);
    expect(cls("arrow")).toEqual(["arrows"]);
    expect(cls("tick")).toEqual(["arrows"]);
    expect(cls("dimline")).toEqual([]);
    expect(cls("frame")).toEqual([]);
    expect(cls("placed")).toEqual([]);
    // The element a `use` draws is part of that `use`, not an element of its own.
    expect(c.units.some((u) => c.elements[u.el]!.attrs["id"] === "cell")).toBe(false);
    expect(unitById(c, "placed").pieces.length).toBe(3);
    // Tiny follows the size set: the 0.4 mm dot is under 0.5% of the 141 mm diagonal, the 2 mm arrow is not.
    const rows = filterRows(c, DEFAULT_FILTER);
    expect(rows.find((r) => r.key === "tiny")!.count).toBe(1);
    expect(filterRows(c, { ...DEFAULT_FILTER, tiny: 0.02 }).find((r) => r.key === "tiny")!.count).toBe(3); // the dot, the arrow and the tick (a text has no size)
  });

  it("names stroke colours and layers, most used colour first", () => {
    const c = classifySvg(SAMPLE);
    expect(unitById(c, "red").colour).toBe("#ff0000");
    expect(unitById(c, "frame").colour).toBe("#000000");
    expect(unitById(c, "arrow").colour).toBe("#0000ff");
    expect(unitById(c, "solid").colour).toBeNull();
    expect(unitById(c, "placed").colour).toBe("#000000"); // the target's own stroke
    expect(c.layers.map((l) => l.name)).toEqual(["Walls", "dims", "hatching"]);
    const rows = filterRows(c, DEFAULT_FILTER);
    expect(rows.filter((r) => r.group === "colour").map((r) => [r.label, r.swatch])).toEqual([
      ["#000000", "#000000"],
      ["#0000ff", "#0000ff"],
      ["#ff0000", "#ff0000"],
    ]);
    expect(rows.filter((r) => r.group === "layer").map((r) => [r.label, r.count])).toEqual([["Walls", 2], ["dims", 3], ["hatching", 5]]);
    expect(rows.filter((r) => r.group === "class").map((r) => [r.key, r.on, r.switchable])).toEqual(FILTER_CLASSES.map((k) => [k.key, k.on, k.switchable]));
  });

  it("spells colours one way", () => {
    expect(colourKey("#ABC")).toBe("#aabbcc");
    expect(colourKey("#AABBCCDD")).toBe("#aabbcc");
    expect(colourKey("rgb(255, 0, 10)")).toBe("#ff000a");
    expect(colourKey("rgb(100%,0%,50%)")).toBe("#ff0080");
    expect(colourKey("Black")).toBe("#000000");
    expect(colourKey("currentColor", "#123456")).toBe("#123456");
    expect(colourKey("url(#grad)")).toBe("url(#grad)");
  });

  // Value: protects=hatch runs need HATCH_MIN_RUN even gaps side by side; fails_when=three lines or a ladder of uneven
  // gaps counts as hatching; seam=hatchSegments; no_claim=hatching drawn as one long zig-zag path.
  it("finds hatching only in runs of even, parallel lines side by side", () => {
    const seg = (y: number, x0 = 0, x1 = 5) => ({ a: [x0, y] as const, b: [x1, y] as const, unit: 0 });
    const even = Array.from({ length: HATCH_MIN_RUN }, (_, i) => seg(i * 2));
    expect(hatchSegments(even, 100).size).toBe(HATCH_MIN_RUN);
    expect(hatchSegments(even.slice(1), 100).size).toBe(0);
    expect(hatchSegments([seg(0), seg(1), seg(3), seg(7), seg(15)], 100).size).toBe(0);
    // Not beside each other: the same heights far apart along the direction.
    expect(hatchSegments([seg(0), seg(2, 20, 25), seg(4), seg(6, 20, 25)], 100).size).toBe(0);
    // A turned run; and two pieces on one line (a hatch cut by a hole) stay one line of the run.
    const turned = even.map((s) => ({ ...s, a: [s.a[1], s.a[0]] as const, b: [s.b[1], s.b[0]] as const }));
    expect(hatchSegments([...turned, seg(0, 7, 9)], 100).size).toBe(HATCH_MIN_RUN);
    expect(hatchSegments([...even, seg(0, 7, 9)], 100).size).toBe(HATCH_MIN_RUN + 1);
  });

  it("reports a file it cannot read, with its elements", () => {
    const c = classifySvg('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 L1 1"/></g></svg>');
    expect(c.error).toMatch(/expected `<\/svg>`, but `<\/g>` was found/);
    expect(c.geometry).toEqual([]);
    expect(c.elements.length).toBe(2);
  });
});

describe("rows and picks", () => {
  it("leaves an element out when any class it is in is off, and keeps it when all are on", () => {
    const c = classifySvg(SAMPLE);
    const kept = (f: FilterSettings, id: string) => unitKept(c, unitById(c, id), f);
    expect(kept(DEFAULT_FILTER, "solid")).toBe(true);
    expect(kept(DEFAULT_FILTER, "label")).toBe(false);
    expect(kept(DEFAULT_FILTER, "arrow")).toBe(false);
    const red = setRow(DEFAULT_FILTER, "colour:#ff0000", false);
    expect(kept(red, "red")).toBe(false);
    expect(kept(red, "frame")).toBe(true);
    // Text on, Fill only off: the label is in both and goes.
    expect(kept(setRow(setRow(DEFAULT_FILTER, "text", true), "fill", false), "label")).toBe(false);
    const walls = setRow(DEFAULT_FILTER, `layer:${c.layers[0]!.el}`, false);
    expect(kept(walls, "frame")).toBe(false);
    expect(kept(walls, "dimline")).toBe(true);
    // Images cannot be switched on.
    expect(setRow(DEFAULT_FILTER, "images", true)).toBe(DEFAULT_FILTER);
    expect(kept(allOn(c), "photo")).toBe(false);
  });

  // Value: protects=a click in the preview toggles one element and wins over its classes; a pick that agrees with the
  // classes is dropped; fails_when=a picked element follows a class switched later, or a second click leaves a stale pick;
  // seam=togglePick; no_claim=the preview's hit test (tests/ui-insert-svg.test.ts).
  it("lets a pick win over the classes and drops one that agrees with them", () => {
    const c = classifySvg(SAMPLE);
    const arrow = unitById(c, "arrow"), frame = unitById(c, "frame");
    let f = togglePick(c, DEFAULT_FILTER, arrow.el);
    expect(f.picks).toEqual({ [arrow.el]: true });
    expect(unitKept(c, arrow, f)).toBe(true);
    f = togglePick(c, f, frame.el);
    expect(unitKept(c, frame, f)).toBe(false);
    // The classes change underneath: the picks hold.
    f = setRow(setRow(f, "arrows", true), `layer:${c.layers[0]!.el}`, true);
    expect(unitKept(c, arrow, f)).toBe(true);
    expect(unitKept(c, frame, f)).toBe(false);
    // Clicked again it goes; a third click keeps it, which the classes do now, so its pick goes.
    f = togglePick(c, f, arrow.el);
    expect(unitKept(c, arrow, f)).toBe(false);
    f = togglePick(c, f, arrow.el);
    expect(f.picks).toEqual({ [frame.el]: false });
    expect(togglePick(c, f, unitById(c, "photo").el)).toBe(f);
  });
});

describe("the text sent (filterSvgText)", () => {
  // Value: protects=whole elements go by their spans, nested ones with their parent, and nothing else of the file
  // changes; fails_when=a cut leaves half a tag or drops a neighbour; seam=filterSvgText; no_claim=none.
  it("cuts whole elements and keeps the rest of the file as written", () => {
    const text = '<svg xmlns="http://www.w3.org/2000/svg"><!-- keep --><g id="a"><path id="p" d="M0 0 L1 1"/><g id="b"><circle r="1"/></g></g><rect width="2" height="2"/></svg>';
    const els = svgElements(text).elements;
    const idx = (id: string) => els.findIndex((e) => e.attrs["id"] === id);
    expect(filterSvgText(text, els, new Set([idx("b")]))).toBe('<svg xmlns="http://www.w3.org/2000/svg"><!-- keep --><g id="a"><path id="p" d="M0 0 L1 1"/></g><rect width="2" height="2"/></svg>');
    // A parent and its child both left out: cut once.
    expect(filterSvgText(text, els, new Set([idx("a"), idx("p"), idx("b")]))).toBe('<svg xmlns="http://www.w3.org/2000/svg"><!-- keep --><rect width="2" height="2"/></svg>');
    expect(filterSvgText(text, els, new Set())).toBe(text);
  });

  // Value: protects=a kept `use` still draws its target when the target is cut out (a visible element reused elsewhere),
  // or something inside it is; references in the copy follow; fails_when=the reused shape vanishes from every `use` with
  // the element, or a chain through two references loses its end; seam=filterSvgText's copies; no_claim=namespaces
  // declared below the root.
  it("keeps what a kept use draws when its target is cut out", () => {
    const text = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 100" width="100" height="100">
      <g id="part"><path id="body" d="M0 0 h10 v10 h-10 z"/><circle id="hole" cx="5" cy="5" r="1"/></g>
      <use id="u1" xlink:href="#part" x="50"/>
      <g id="pair"><use id="inner" href='#part' y="20"/></g>
      <use id="u2" href=" #pair " x="20" y="50"/>
    </svg>`;
    const c = classifySvg(text);
    const hole = unitById(c, "hole").el;
    const f = togglePick(c, DEFAULT_FILTER, hole);
    const out = checkFiltered(c, f, "the hole cut");
    expect(out).toContain('<defs><g id="nuocad-kept-');
    expect(out).not.toMatch(/<g id="part"><path id="body" d="M0 0 h10 v10 h-10 z"\/><circle/);
    // The whole part cut: the uses draw it still.
    const g = togglePick(c, togglePick(c, DEFAULT_FILTER, unitById(c, "body").el), hole);
    checkFiltered(c, g, "the part cut");
    // A use cut: its drawing goes, the others stay.
    checkFiltered(c, togglePick(c, DEFAULT_FILTER, unitById(c, "u2").el), "u2 cut");
  });

  it("finds an attribute's value as the reader reads it", () => {
    const text = `<use  a:href = '#x' href="#y" id=z data-href="#w"/>`;
    const at = attrValueSpan(text, 0, "href")!;
    expect(text.slice(at[0], at[1])).toBe("#x");
    expect(attrValueSpan(text, 0, "id")).toBeNull(); // an unquoted value is skipped, as the reader skips it
    expect(attrValueSpan('<g a="1>2" id="k">', 0, "id")).toEqual([15, 16]);
  });
});

/** The corpus: the fuzzer's seed files (tests/svg-fuzz/corpus/ and the reader tests' inputs) that read. */
function readable(texts: readonly string[]): string[] {
  return texts.filter((t) => {
    try {
      readSvgDrawing(t);
      return svgElements(t).error === undefined;
    } catch (e) {
      if (e instanceof DrawingError) return false;
      throw e;
    }
  });
}

/** A random setting: each row flipped at a coin toss, a few picks, a Tiny size. */
function randomFilter(r: Rng, c: SvgClassified): FilterSettings {
  let f: FilterSettings = { ...DEFAULT_FILTER, tiny: r.pick([0, 0.005, 0.05, 0.3]) };
  for (const row of filterRows(c, f)) if (r.chance(0.4)) f = setRow(f, row.key, !row.on);
  for (const u of c.units) if (r.chance(0.15)) f = togglePick(c, f, u.el);
  return f;
}

describe("the filter on the fuzz corpus", () => {
  const corpus = readable(seedCorpus());

  it("has the corpus files to work on", () => {
    expect(corpus.length).toBeGreaterThan(10);
    for (const name of ["inkscape-plan", "cad-export", "logo"]) expect(corpus).toContain(fs.readFileSync(new URL(`./svg-fuzz/corpus/${name}.svg`, import.meta.url), "utf8"));
  });

  // Value: protects=the plan's promise that with every class on the dialog inserts what the file inserts; fails_when=a
  // class row cannot be switched back on, or the filter changes a file it should leave whole; seam=none; no_claim=images
  // (never geometry, always left out: the insert is the same).
  it("inserts what the file inserts with every class on", () => {
    for (const text of corpus) {
      const c = classifySvg(text);
      const out = filteredSvg(c, allOn(c));
      expect(svgElements(out).error).toBeUndefined();
      expect(shapes(readSvgDrawing(out).geometry)).toEqual(shapes(readSvgDrawing(text).geometry));
      let want: unknown, got: unknown;
      try {
        want = planSvgInsert({ text });
      } catch (e) {
        want = (e as Error).message;
      }
      try {
        got = planSvgInsert({ text: out });
      } catch (e) {
        got = (e as Error).message;
      }
      expect(got).toEqual(want);
    }
  });

  it("writes text that reads and draws exactly what it keeps, whatever is switched", () => {
    const r = new Rng(20261213);
    for (const text of corpus) {
      const c = classifySvg(text);
      checkFiltered(c, DEFAULT_FILTER, "defaults");
      for (let k = 0; k < 6; k++) checkFiltered(c, randomFilter(r, c), `random ${k}`);
    }
  });

  it("does the same for generated and mutated SVGs", () => {
    const r = new Rng(77);
    const files = readable([
      ...Array.from({ length: 80 }, () => genSvg(r).text),
      ...Array.from({ length: 80 }, () => mutate(r, r.pick(corpus), corpus, { heavy: 0 }).text),
    ]).filter((t) => t.length < 200_000);
    expect(files.length).toBeGreaterThan(60);
    for (const text of files) {
      const c = classifySvg(text);
      checkFiltered(c, allOn(c), "all on");
      for (let k = 0; k < 3; k++) checkFiltered(c, randomFilter(r, c), `random ${k}`);
    }
  });

  // Value: protects=the defaults on real files: Inkscape's hidden Dimensions layer and its labels, a CAD export's
  // arrowheads and its text, a logo's clip path; fails_when=a default leaves the clutter in or takes the outlines out;
  // seam=none; no_claim=files outside the corpus.
  it("leaves the clutter of the corpus files out by default", () => {
    const named = (n: string) => classifySvg(fs.readFileSync(new URL(`./svg-fuzz/corpus/${n}.svg`, import.meta.url), "utf8"));
    const plan = named("inkscape-plan");
    expect(plan.layers.map((l) => l.name)).toEqual(["Walls", "Furniture", "Dimensions", "Labels"]);
    const planOut = removedElements(plan, DEFAULT_FILTER).map((el) => plan.elements[el]!.name);
    expect(planOut.sort()).toEqual(["path", "path", "path", "text", "text"]);
    expect(readSvgDrawing(filteredSvg(plan, DEFAULT_FILTER)).geometry.filter((g) => g.kind === "text")).toEqual([]);
    const cad = named("cad-export");
    expect(filterRows(cad, DEFAULT_FILTER).find((r) => r.key === "arrows")!.count).toBe(2);
    expect(cad.layers.map((l) => l.name)).toEqual(["0", "DIMENSIONS", "CENTERLINES"]);
    const cadKinds = shapes(readSvgDrawing(filteredSvg(cad, DEFAULT_FILTER)).geometry).map((g) => g.kind);
    expect(cadKinds.filter((k) => k === "circle").length).toBe(4);
    expect(cadKinds).not.toContain("text");
    const logo = named("logo");
    expect(removedElements(logo, DEFAULT_FILTER).map((el) => logo.elements[el]!.name)).toEqual(["circle"]); // the clip path's
    expect(logo.units.filter((u) => u.kind === "use").length).toBe(8);
  });
});
