// The SVG fuzzer's inputs (plan P2, docs/plans/2026-12-13-plan-scans.md): a seeded PRNG, a grammar that writes random
// well-formed SVGs (each in two spellings that must read the same), mutations of a seed corpus, and insert params.
// tests/svg-fuzz.test.ts runs them; nothing here imports NuoCAD.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------------------------------------------------------------
// The PRNG.

/** mulberry32: a small, fast 32-bit generator; the same seed gives the same sequence on every engine. */
export class Rng {
  private s: number;

  constructor(seed: number) {
    this.s = seed >>> 0;
  }

  /** A float in [0, 1). */
  next(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** An integer in [lo, hi]. */
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }

  chance(p: number): boolean {
    return this.next() < p;
  }

  pick<T>(xs: readonly T[]): T {
    return xs[Math.floor(this.next() * xs.length)]!;
  }

  /** A number in [lo, hi] with at most three decimals, so every spelling of it reads back as the same double. */
  dec(lo: number, hi: number): number {
    return Math.round((lo + this.next() * (hi - lo)) * 1000) / 1000;
  }
}

/** The seed of case `i` of a run seeded `seed` (murmur3's finaliser), so one case can be run again on its own. */
export function caseSeed(seed: number, i: number): number {
  let h = (seed ^ Math.imul(i + 1, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

// ---------------------------------------------------------------------------------------------------------------------
// The grammar: an abstract document, written out twice.

interface PathCmd {
  /** The command letter; lower case is relative. */
  readonly c: string;
  /** Its argument sets: more than one is the implicit repeat ("L 1 2 3 4"). */
  readonly sets: readonly (readonly number[])[];
}
interface TfItem {
  readonly name: "matrix" | "translate" | "scale" | "rotate" | "skewX" | "skewY";
  readonly args: readonly number[];
}
/** An attribute value: text written as it is, or numbers, path data, a transform list or points, spelled per style. */
type Val = string | { readonly nums: readonly number[]; readonly unit?: string } | { readonly path: readonly PathCmd[] } | { readonly tf: readonly TfItem[] } | { readonly pts: readonly number[] };
type Kid = Node | { readonly text: string } | { readonly cdata: string };
interface Node {
  readonly name: string;
  readonly attrs: readonly (readonly [string, Val])[];
  readonly kids: readonly Kid[];
  /** Holds text: no whitespace, comments or PIs are written between its kids (they would split its text). */
  readonly textual?: boolean;
}

/** A spelling: `canonical` writes each number plainly, every command letter and every separator as a space; a varied one
 *  picks among the forms SVG allows for the same value. */
class Writer {
  constructor(private readonly rng: Rng | null) {}

  num(v: number): string {
    const r = this.rng;
    const plain = String(v);
    if (!r) return plain;
    const k = Math.round(v * 1000);
    switch (r.int(0, 6)) {
      case 0: return `${k}e-3`;
      case 1: return `${k}E-3`;
      case 2: return v > 0 ? `+${plain}` : plain;
      case 3: return Math.abs(v) < 1 && v !== 0 ? plain.replace("0.", ".") : plain;
      case 4: return Number.isInteger(v) ? `${plain}.0` : plain;
      case 5: return Number.isInteger(v) && v !== 0 && Math.abs(v) < 1e5 ? `${v / 10}e1` : plain;
      default: return plain;
    }
  }

  /** What goes between two numbers already spelled `a` and `b`. */
  sep(a: string, b: string): string {
    const r = this.rng;
    if (!r) return " ";
    const compact = b.startsWith("-") || (b.startsWith(".") && /[.eE]/.test(a));
    if (compact && r.chance(0.4)) return "";
    return r.pick([" ", ",", ", ", " , ", "\n", "\t", "  "]);
  }

  nums(vs: readonly number[]): string {
    let out = "";
    let prev = "";
    for (const v of vs) {
      const s = this.num(v);
      out += prev === "" ? s : this.sep(prev, s) + s;
      prev = s;
    }
    return out;
  }

  path(cmds: readonly PathCmd[]): string {
    const r = this.rng;
    let out = "";
    for (const { c, sets } of cmds) {
      if (c === "Z" || c === "z") {
        out += r ? r.pick(["Z", "z", " Z", " z ", "Z "]) : " Z";
        continue;
      }
      sets.forEach((args, i) => {
        // The implicit repeat: a varied spelling may leave the letter out of every set after the first (after a moveto,
        // the repeat is a lineto).
        const letter = i === 0 ? c : c === "M" ? "L" : c === "m" ? "l" : c;
        const repeat = i > 0 && r !== null && r.chance(0.6);
        out += repeat ? this.sep("0", "0") : `${out ? " " : ""}${letter}${r && r.chance(0.5) ? "" : " "}`;
        out += c === "A" || c === "a" ? this.arcArgs(args) : this.nums(args);
      });
    }
    return out;
  }

  /** An arc's seven numbers: its two flags may be written with nothing between them and the number after
   *  ("a1 1 0 011 1"), as SVG's grammar allows. */
  arcArgs(a: readonly number[]): string {
    const r = this.rng;
    const head = this.nums(a.slice(0, 3));
    const f1 = String(a[3]), f2 = String(a[4]);
    const tail = this.nums(a.slice(5));
    if (!r) return `${head} ${f1} ${f2} ${tail}`;
    const s = () => (r.chance(0.5) ? "" : this.sep("0", "0"));
    return `${head}${this.sep("0", "0")}${f1}${s()}${f2}${s()}${tail}`;
  }

  tf(items: readonly TfItem[]): string {
    const r = this.rng;
    return items
      .map((t) => {
        const args = this.nums(t.args);
        return r ? `${t.name}${r.chance(0.2) ? " " : ""}(${r.chance(0.3) ? " " : ""}${args}${r.chance(0.3) ? " " : ""})` : `${t.name}(${args})`;
      })
      .join(r ? r.pick([" ", ",", ", ", "", "\n"]) : " ");
  }

  value(v: Val): string {
    if (typeof v === "string") return v;
    if ("path" in v) return this.path(v.path);
    if ("tf" in v) return this.tf(v.tf);
    if ("pts" in v) return this.nums(v.pts);
    return this.nums(v.nums) + (v.unit ?? "");
  }

  /** An attribute's value escaped for its quotes, a varied spelling writing some spaces and commas as references. */
  attr(k: string, v: Val): string {
    const r = this.rng;
    let s = this.value(v).replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const q = r && r.chance(0.3) ? "'" : '"';
    s = q === '"' ? s.replace(/"/g, "&quot;") : s.replace(/'/g, "&apos;");
    if (r && r.chance(0.2)) s = s.replace(/ /g, () => (r.chance(0.3) ? r.pick(["&#32;", "&#x20;"]) : " ")).replace(/,/g, () => (r.chance(0.3) ? "&#44;" : ","));
    const eq = r && r.chance(0.15) ? r.pick([" = ", "= ", " ="]) : "=";
    return `${k}${eq}${q}${s}${q}`;
  }

  node(n: Node, indent: string): string {
    const r = this.rng;
    const attrs = n.attrs.map(([k, v]) => (r ? r.pick([" ", "\n" + indent + "   ", "  "]) : " ") + this.attr(k, v)).join("");
    if (!n.kids.length) return r && r.chance(0.2) ? `<${n.name}${attrs}></${n.name}>` : `<${n.name}${attrs}${r && r.chance(0.2) ? " " : ""}/>`;
    let body = "";
    for (const kid of n.kids) {
      if (!n.textual && r) {
        if (r.chance(0.1)) body += r.pick(["<!-- a comment -->", "<?pi data?>", "<!---->", "<![CDATA[ ]]>"]);
        body += r.chance(0.7) ? "\n" + indent + "  " : "";
      }
      if ("text" in kid) body += kid.text;
      else if ("cdata" in kid) body += `<![CDATA[${kid.cdata}]]>`;
      else body += this.node(kid, indent + "  ");
    }
    if (!n.textual && r && r.chance(0.7)) body += "\n" + indent;
    return `<${n.name}${attrs}>${body}</${n.name}>`;
  }
}

const UNITS = ["", "px", "mm", "cm", "in", "pt", "pc", "%", "em"] as const;
const PRESERVE = ["none", "xMidYMid meet", "xMinYMin slice", "xMaxYMax", "xMidYMid"] as const;
const STYLES = [
  "fill:none;stroke:#000000;stroke-width:0.5",
  "fill:#ff6600;fill-rule:evenodd;stroke:none",
  "display:inline;opacity:0.5",
  "stroke:red; stroke-dasharray: 2 1",
  "visibility:hidden",
  "display : none !important",
] as const;

interface DocState {
  ids: string[];
  elements: number;
}

/** A random document: the root, a prolog, and a tree of the elements and attributes the reader knows (and some it
 *  ignores). Small enough that the insert stays within the sketch's limits most of the time. */
function genDoc(r: Rng): { prolog: string; root: Node } {
  const st: DocState = { ids: [], elements: 0 };
  const rootAttrs: [string, Val][] = [["xmlns", "http://www.w3.org/2000/svg"]];
  if (r.chance(0.5)) rootAttrs.push(["xmlns:xlink", "http://www.w3.org/1999/xlink"]);
  const vb = r.chance(0.7);
  const size = (): Val => ({ nums: [r.dec(1, 300)], unit: r.pick(UNITS) });
  if (r.chance(0.7)) rootAttrs.push(["width", size()]);
  if (r.chance(0.7)) rootAttrs.push(["height", size()]);
  if (vb) rootAttrs.push(["viewBox", { nums: [r.dec(-50, 50), r.dec(-50, 50), r.chance(0.05) ? 0 : r.dec(1, 300), r.dec(1, 300)] }]);
  if (r.chance(0.3)) rootAttrs.push(["preserveAspectRatio", r.pick(PRESERVE)]);
  if (r.chance(0.2)) rootAttrs.push(["version", "1.1"]);
  const kids: Kid[] = [];
  const n = r.int(1, 6);
  for (let i = 0; i < n; i++) kids.push(genElement(r, st, 0));
  const prolog = [
    r.chance(0.3) ? '<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n' : "",
    r.chance(0.15) ? '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n' : "",
    r.chance(0.1) ? '<!DOCTYPE svg [<!ENTITY ns "http://www.w3.org/2000/svg"> <!ELEMENT svg ANY>]>\n' : "",
    r.chance(0.2) ? "<!-- Created by a generator -->\n" : "",
  ].join("");
  return { prolog, root: { name: r.chance(0.1) ? "svg:svg" : "svg", attrs: rootAttrs, kids } };
}

const coord = (r: Rng) => r.dec(-100, 100);

function genTransform(r: Rng): TfItem[] {
  const out: TfItem[] = [];
  const n = r.int(1, 3);
  for (let i = 0; i < n; i++) {
    switch (r.int(0, 5)) {
      case 0: out.push({ name: "translate", args: r.chance(0.3) ? [r.dec(-50, 50)] : [r.dec(-50, 50), r.dec(-50, 50)] }); break;
      case 1: {
        const s = () => r.pick([-1, 1]) * r.dec(0.1, 3);
        out.push({ name: "scale", args: r.chance(0.4) ? [s()] : [s(), s()] });
        break;
      }
      case 2: out.push({ name: "rotate", args: r.chance(0.5) ? [r.dec(-360, 360)] : [r.dec(-360, 360), coord(r), coord(r)] }); break;
      case 3: out.push({ name: "skewX", args: [r.dec(-60, 60)] }); break;
      case 4: out.push({ name: "skewY", args: [r.dec(-60, 60)] }); break;
      default: out.push({ name: "matrix", args: [r.dec(-2, 2), r.dec(-2, 2), r.dec(-2, 2), r.dec(-2, 2), r.dec(-50, 50), r.dec(-50, 50)] });
    }
  }
  return out;
}

/** Path data with every command, absolute and relative, with implicit repeats. */
function genPath(r: Rng): PathCmd[] {
  const cmds: PathCmd[] = [{ c: r.pick(["M", "m"]), sets: Array.from({ length: r.int(1, 3) }, () => [coord(r), coord(r)]) }];
  const n = r.int(1, 7);
  for (let i = 0; i < n; i++) {
    const up = r.pick(["L", "H", "V", "C", "S", "Q", "T", "A", "Z", "M"]);
    const c = r.chance(0.5) ? up.toLowerCase() : up;
    const rel = c !== up;
    const p = () => (rel ? r.dec(-30, 30) : coord(r));
    const set = (): number[] => {
      switch (up) {
        case "L": case "M": case "T": return [p(), p()];
        case "H": case "V": return [p()];
        case "C": return [p(), p(), p(), p(), p(), p()];
        case "S": case "Q": return [p(), p(), p(), p()];
        case "A": return [r.chance(0.05) ? 0 : r.dec(-60, 60), r.dec(0.5, 60), r.dec(-180, 180), r.int(0, 1), r.int(0, 1), p(), p()];
        default: return [];
      }
    };
    cmds.push({ c, sets: up === "Z" ? [] : Array.from({ length: r.chance(0.3) ? r.int(2, 3) : 1 }, set) });
  }
  return cmds;
}

const PRESENTATION: readonly (readonly [string, string])[] = [
  ["fill", "none"], ["stroke", "#000"], ["stroke-width", "0.35"], ["opacity", "0.8"], ["visibility", "visible"], ["fill-rule", "evenodd"], ["display", "inline"], ["display", "none"],
];

function decorate(r: Rng, attrs: [string, Val][]): void {
  if (r.chance(0.3)) attrs.push(["transform", { tf: genTransform(r) }]);
  if (r.chance(0.25)) attrs.push(["style", r.pick(STYLES)]);
  if (r.chance(0.25)) attrs.push(r.pick(PRESENTATION) as [string, string]);
}

function newId(st: DocState): string {
  const id = `e${st.ids.length + 1}`;
  st.ids.push(id);
  return id;
}

function genShape(r: Rng): Node {
  const attrs: [string, Val][] = [];
  const name = r.pick(["path", "path", "line", "rect", "circle", "ellipse", "polyline", "polygon"]);
  switch (name) {
    case "path": attrs.push(["d", { path: genPath(r) }]); break;
    case "line": attrs.push(["x1", { nums: [coord(r)] }], ["y1", { nums: [coord(r)] }], ["x2", { nums: [coord(r)] }], ["y2", { nums: [coord(r)] }]); break;
    case "rect":
      attrs.push(["x", { nums: [coord(r)] }], ["y", { nums: [coord(r)] }], ["width", { nums: [r.chance(0.1) ? r.dec(-10, 0) : r.dec(0.5, 80)] }], ["height", { nums: [r.dec(0.5, 80)] }]);
      if (r.chance(0.2)) attrs.push(["rx", { nums: [r.dec(0, 5)] }]);
      break;
    case "circle": attrs.push(["cx", { nums: [coord(r)] }], ["cy", { nums: [coord(r)] }], ["r", { nums: [r.chance(0.05) ? 0 : r.dec(0.5, 40)] }]); break;
    case "ellipse": attrs.push(["cx", { nums: [coord(r)] }], ["cy", { nums: [coord(r)] }], ["rx", { nums: [r.dec(0.5, 40)] }], ["ry", { nums: [r.dec(0.5, 40)] }]); break;
    default: attrs.push(["points", { pts: Array.from({ length: 2 * r.int(1, 6) + (r.chance(0.1) ? 1 : 0) }, () => coord(r)) }]);
  }
  decorate(r, attrs);
  return { name: r.chance(0.05) ? `svg:${name}` : name, attrs, kids: [] };
}

function genText(r: Rng): Node {
  const attrs: [string, Val][] = [["x", { nums: [coord(r)] }], ["y", { nums: [coord(r)] }]];
  if (r.chance(0.6)) attrs.push(["font-size", { nums: [r.dec(2, 30)], unit: r.pick(["", "px"]) }]);
  decorate(r, attrs);
  const kids: Kid[] = [];
  const parts = r.int(1, 3);
  for (let i = 0; i < parts; i++) {
    switch (r.int(0, 3)) {
      case 0: kids.push({ text: r.pick(["Kitchen", "A &amp; B", "&lt;10&gt;", "x &#956; y", "L&#x2011;1", "Room 1"]) }); break;
      case 1: kids.push({ name: "tspan", attrs: [["x", { nums: [coord(r)] }]], kids: [{ text: r.pick(["2.40 m", "&quot;q&quot;", "tspan"]) }], textual: true }); break;
      case 2: kids.push({ cdata: r.pick(["<raw> & text", "]]", "a]b"]) }); break;
      default: kids.push({ text: "plain" });
    }
  }
  return { name: "text", attrs, kids, textual: true };
}

function genElement(r: Rng, st: DocState, depth: number): Node {
  st.elements++;
  const roll = r.next();
  if (depth >= 3 || st.elements > 18 || roll < 0.45) return genShape(r);
  if (roll < 0.52) return genText(r);
  if (roll < 0.62 && st.ids.length) {
    // A reference to something defined (or, now and then, to nothing).
    const attrs: [string, Val][] = [[r.chance(0.5) ? "href" : "xlink:href", r.chance(0.9) ? `#${r.pick(st.ids)}` : "#missing"]];
    if (r.chance(0.5)) attrs.push(["x", { nums: [coord(r)] }], ["y", { nums: [coord(r)] }]);
    if (r.chance(0.3)) attrs.push(["width", r.chance(0.5) ? { nums: [r.dec(1, 100)] } : { nums: [r.dec(1, 100)], unit: "%" }], ["height", { nums: [r.dec(1, 100)] }]);
    decorate(r, attrs);
    return { name: "use", attrs, kids: [] };
  }
  if (roll < 0.72) {
    // Definitions: a shape, a group or a symbol, each with an id a later `use` may point at.
    const defs: Kid[] = [];
    for (let i = r.int(1, 3); i > 0; i--) {
      const which = r.int(0, 2);
      if (which === 0) {
        const s = genShape(r);
        defs.push({ ...s, attrs: [["id", newId(st)], ...s.attrs] });
      } else {
        const name = which === 1 ? "g" : "symbol";
        const attrs: [string, Val][] = [["id", newId(st)]];
        if (name === "symbol" && r.chance(0.7)) attrs.push(["viewBox", { nums: [r.dec(-10, 10), r.dec(-10, 10), r.chance(0.05) ? 0 : r.dec(1, 100), r.dec(1, 100)] }]);
        if (name === "symbol" && r.chance(0.3)) attrs.push(["preserveAspectRatio", r.pick(PRESERVE)]);
        const kids: Kid[] = [];
        for (let k = r.int(1, 2); k > 0; k--) kids.push(genElement(r, st, depth + 2));
        defs.push({ name, attrs, kids });
      }
    }
    return { name: "defs", attrs: [], kids: defs };
  }
  if (roll < 0.78) {
    // Containers the reader leaves out, and an image it never draws.
    const name = r.pick(["clipPath", "mask", "marker", "pattern", "image", "title", "desc"]);
    if (name === "image") return { name, attrs: [["width", { nums: [10] }], ["height", { nums: [10] }], ["href", "data:image/png;base64,iVBORw0KGgo="]], kids: [] };
    if (name === "title" || name === "desc") return { name, attrs: [], kids: [{ text: "A drawing &amp; its notes" }], textual: true };
    return { name, attrs: [["id", newId(st)]], kids: [genShape(r)] };
  }
  if (roll < 0.83) {
    // A nested svg element: a viewport of its own.
    const attrs: [string, Val][] = [["x", { nums: [coord(r)] }], ["y", { nums: [coord(r)] }], ["width", { nums: [r.dec(1, 100)] }], ["height", { nums: [r.dec(1, 100)] }]];
    if (r.chance(0.6)) attrs.push(["viewBox", { nums: [0, 0, r.dec(1, 100), r.dec(1, 100)] }]);
    return { name: "svg", attrs, kids: [genShape(r)] };
  }
  // A group: a layer (Inkscape's attributes), a transform, a style.
  const attrs: [string, Val][] = [];
  if (r.chance(0.3)) attrs.push(["id", newId(st)]);
  if (r.chance(0.2)) attrs.push(["inkscape:groupmode", "layer"], ["inkscape:label", r.pick(["Walls", "Doors", "Layer 1"])]);
  decorate(r, attrs);
  const kids: Kid[] = [];
  for (let k = r.int(1, 4); k > 0; k--) kids.push(genElement(r, st, depth + 1));
  return { name: "g", attrs, kids };
}

/** A random well-formed SVG in two spellings that must read the same: `text` written plainly, `variant` with the forms
 *  SVG allows for the same document (number formats, separators, implicit repeats, compact arc flags, quotes, character
 *  references, comments and line breaks between elements, empty elements written open and closed). */
export function genSvg(r: Rng): { text: string; variant: string } {
  const { prolog, root } = genDoc(r);
  return { text: prolog + new Writer(null).node(root, ""), variant: prolog + new Writer(new Rng(r.int(0, 2 ** 31))).node(root, "") };
}

// ---------------------------------------------------------------------------------------------------------------------
// The seed corpus and its mutations.

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Inputs of tests/svg-import.test.ts (upstream's reader tests). */
const INLINE_SEEDS = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="10mm" viewBox="0 0 20 10"><rect x="0" y="0" width="20" height="10"/></svg>',
  '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 100 50"><rect x="10" y="10" width="20" height="10"/></svg>',
  `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 100 50">
            <rect x="10" y="10" width="20" height="10"/>
            <circle cx="50" cy="25" r="5"/>
            <g transform="translate(70 0)"><path d="M0 0 C 10 0 10 10 20 10 Q 25 20 30 10 A 5 5 0 0 1 40 10 Z"/></g>
            <ellipse cx="80" cy="40" rx="6" ry="3"/>
        </svg>`,
  '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100mm" height="100mm" viewBox="0 0 100 100"><defs><path id="drawn" d="M0 0 L10 10"/><circle id="only_defined" cx="50" cy="50" r="5"/></defs><g transform="translate(10 20)"><use xlink:href="#drawn" x="20" y="30"/></g></svg>',
  '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100"><defs><symbol id="s" viewBox="0 0 10 10"><path d="M0 0 L10 0"/></symbol></defs><use href="#s" width="50%"/></svg>',
  '<svg viewBox="0 0 10 10"><g id="walls" stroke="red"><line x1="0" y1="0" x2="5" y2="0"/></g><defs><rect id="r" width="1" height="1"/></defs><use href="#r" x="2"/></svg>',
  '<svg viewBox="0 0 100 100" width="100mm" height="100mm"><ellipse transform="skewX(30)" cx="0" cy="0" rx="10" ry="5"/></svg>',
  `<svg xmlns="http://www.w3.org/2000/svg">
            <path d="M0 0 C0 5 12 4 11 -1 C10 -6 -1 -5 0 0 Z"/>
            <path d="M0 0 C-1 -5 10 -6 11 -1 C12 4 0 5 0 0 Z"/>
        </svg>`,
  '<svg width="40mm" height="40mm" viewBox="0 0 40 40"><path d="M0 0 H40 V40 H0 Z"/><text x="5" y="20" font-size="10">Hi</text></svg>',
  "<?xml version='1.0'?><!DOCTYPE svg [<!ENTITY x SYSTEM 'file:///etc/passwd'>]><svg>&x;</svg>",
];

/** The seed corpus: tests/svg-fuzz/corpus/*.svg (an Inkscape plan with layers, a logo with compound paths, a CAD export)
 *  and the reader tests' inputs. */
export function seedCorpus(): string[] {
  const dir = path.join(HERE, "corpus");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".svg")).sort();
  return [...files.map((f) => fs.readFileSync(path.join(dir, f), "utf8")), ...INLINE_SEEDS];
}

/** Numbers no drawing should carry. */
export const HOSTILE_NUMBERS = ["NaN", "nan", "Infinity", "-Infinity", "inf", "1e308", "-1e308", "1.7976931348623157e308", "1e309", "-0", "1e-320", "5e-324", "0", "-1", "-100", "1e-9", "9e15", "4294967296", "1e400", "-.0", "1e", "1e+", ".", "-", "1.2.3", "0x10"];
const TAGS = ["svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "tspan", "use", "defs", "symbol", "clipPath", "mask", "marker", "pattern", "image", "style", "x", "svg:g", "a:b:c", ""];
const CHARS = ["<", ">", "/", "=", '"', "'", "&", ";", "!", "?", "-", "[", "]", " ", "\n", "a", "é", "\u0000", "\ud800", "￿", "0", "9", ".", "e", "#", ":"];
const MARKUP = ["<!--", "-->", "<![CDATA[", "]]>", "<?", "?>", "<!DOCTYPE", "<!DOCTYPE svg [", "<!x>", "</", "/>", "<>", "&", "&#0;", "&#xD800;", "&#1114112;", "&unknown;", "&amp", "&#x;", "&#;"];
const TRANSFORMS = ["scale(1e308)", "scale(0)", "scale(-1e-320)", "matrix(0 0 0 0 0 0)", "matrix(1e308 1e308 1e308 1e308 0 0)", "rotate(NaN)", "rotate(1e308)", "skewX(90)", "skewY(-90)", "translate(1e308)", "translate(1e308 -1e308) scale(10)", "matrix(1 2 3)", "rotate(", "scale(1e200) scale(1e200)"];
const SIZES = ["0", "-5mm", "1e308in", "100%", "1em", "Infinity", "NaN", "1e-320mm", "10qq", "", " 5 mm "];
const VIEWBOXES = ["0 0 0 0", "0 0 -10 10", "0 0 1e308 1e308", "NaN NaN 1 1", "0 0 1e-320 1e-320", "", "0 0 10", "1e308 1e308 1 1", "-1e308 0 1e308 1"];

interface Match {
  readonly at: number;
  readonly text: string;
}
function matches(s: string, re: RegExp): Match[] {
  const out: Match[] = [];
  for (const m of s.matchAll(re)) out.push({ at: m.index, text: m[0] });
  return out;
}
const splice = (s: string, at: number, cut: number, put: string) => s.slice(0, at) + put + s.slice(at + cut);
/** Where a tag starts, or the end of the text. */
const tagStart = (r: Rng, s: string) => {
  const ts = matches(s, /<(?![!?])/g);
  return ts.length ? r.pick(ts).at : s.length;
};

/** The size of the heavy mutations (deep nesting, huge path data, many elements, reference fan-out): 1 in the default
 *  run, more with SVG_FUZZ_HEAVY. */
export interface MutationOptions {
  readonly heavy: number;
}

type Mutation = (r: Rng, s: string, corpus: readonly string[], o: MutationOptions) => string;

const MUTATIONS: readonly (readonly [string, number, Mutation])[] = [
  ["flip", 4, (r, s) => (s.length ? splice(s, r.int(0, s.length - 1), 1, r.pick(CHARS)) : r.pick(CHARS))],
  ["insert-char", 2, (r, s) => splice(s, r.int(0, s.length), 0, r.pick(CHARS))],
  [
    "truncate",
    3,
    (r, s) => {
      const at = matches(s, /[<>"'= /]/g);
      if (!at.length) return s.slice(0, r.int(0, s.length));
      const m = r.pick(at);
      return s.slice(0, m.at + r.int(0, 1));
    },
  ],
  [
    "dup-attr",
    2,
    (r, s) => {
      const at = matches(s, /\s[a-zA-Z:-]+\s*=\s*("[^"<]*"|'[^'<]*')/g);
      if (!at.length) return s;
      const m = r.pick(at);
      const copy = r.chance(0.5) ? m.text : m.text.replace(/("|')[^"']*("|')$/, `"${r.pick(HOSTILE_NUMBERS)}"`);
      return splice(s, m.at + m.text.length, 0, copy);
    },
  ],
  [
    "drop-attr",
    2,
    (r, s) => {
      const at = matches(s, /\s[a-zA-Z:-]+\s*=\s*("[^"<]*"|'[^'<]*')/g);
      if (!at.length) return s;
      const m = r.pick(at);
      return splice(s, m.at, m.text.length, "");
    },
  ],
  [
    "swap-tag",
    3,
    (r, s) => {
      const at = matches(s, /<\/?[a-zA-Z][\w:.-]*/g);
      if (!at.length) return s;
      const m = r.pick(at);
      const close = m.text.startsWith("</");
      return splice(s, m.at, m.text.length, (close ? "</" : "<") + r.pick(TAGS));
    },
  ],
  [
    "unclose",
    2,
    (r, s) => {
      const at = matches(s, /<\/[^>]*>|\/>/g);
      if (!at.length) return s;
      const m = r.pick(at);
      return m.text === "/>" ? splice(s, m.at, 1, "") : splice(s, m.at, m.text.length, "");
    },
  ],
  ["extra-close", 1, (r, s) => splice(s, tagStart(r, s), 0, r.pick(["</g>", "</svg>", "</x>", "</ g>"]))],
  ["markup", 2, (r, s) => splice(s, r.int(0, s.length), 0, r.pick(MARKUP))],
  [
    "hostile-number",
    5,
    (r, s) => {
      const at = matches(s, /[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/g);
      if (!at.length) return s;
      const m = r.pick(at);
      return splice(s, m.at, m.text.length, r.pick(HOSTILE_NUMBERS));
    },
  ],
  [
    "viewport",
    2,
    (r, s) => {
      const root = s.search(/<(svg|svg:svg)[\s/>]/);
      if (root < 0) return s;
      const attr = r.chance(0.5) ? `viewBox="${r.pick(VIEWBOXES)}"` : `${r.pick(["width", "height"])}="${r.pick(SIZES)}"`;
      return splice(s, root + 4, 0, ` ${attr} `);
    },
  ],
  [
    "transform",
    2,
    (r, s) => {
      const at = matches(s, /<(?:g|path|rect|circle|ellipse|line|use|text|polygon|polyline)(?=[\s/>])/g);
      if (!at.length) return s;
      const m = r.pick(at);
      return splice(s, m.at + m.text.length, 0, ` transform="${r.pick(TRANSFORMS)}"`);
    },
  ],
  [
    "splice",
    1,
    (r, s, corpus) => {
      const other = r.pick(corpus);
      const a = r.int(0, other.length), b = Math.min(other.length, a + r.int(1, 400));
      return splice(s, r.int(0, s.length), 0, other.slice(a, b));
    },
  ],
  [
    "nest",
    1,
    (r, s, _c, o) => {
      const n = Math.round(r.pick([10, 255, 256, 257, 300, 1000, 3000]) * o.heavy);
      const at = tagStart(r, s);
      return splice(s, at, 0, "<g>".repeat(n) + (r.chance(0.5) ? '<path d="M0 0 L1 1"/>' + "</g>".repeat(n) : ""));
    },
  ],
  [
    "huge-path",
    1,
    (r, s, _c, o) => {
      const n = Math.round(r.int(1000, 20_000) * o.heavy);
      const seg = r.pick(["l1 1", "l1,0 0,1", "c1 1 2 2 3 0", "a1 1 0 0 1 2 0", "h1v1", "q1 1 2 0", "L 1 1"]);
      return splice(s, tagStart(r, s), 0, `<path d="M0 0 ${(seg + " ").repeat(n)}"/>`);
    },
  ],
  [
    "many",
    1,
    (r, s, _c, o) => {
      const at = matches(s, /<(?:path|rect|circle|line|ellipse|polygon|polyline|use|g)\b[^<>]*\/>/g);
      const el = at.length ? r.pick(at).text : '<line x1="0" y1="0" x2="1" y2="1"/>';
      const n = Math.round(r.int(500, 20_000) * o.heavy);
      return splice(s, tagStart(r, s), 0, (el + (r.chance(0.5) ? "\n" : "")).repeat(Math.min(n, Math.floor(2_000_000 / Math.max(el.length, 1)))));
    },
  ],
  [
    "use-bomb",
    1,
    (r, s, _c, o) => {
      const levels = r.int(2, 8), fan = r.int(2, 10);
      let defs = `<g id="b0"><path d="M0 0 L1 ${r.int(1, 9)}"/>${"t<!---->".repeat(Math.round(r.int(0, 2000) * o.heavy))}</g>`;
      for (let l = 1; l <= levels; l++) defs += `<g id="b${l}">${`<use href="#b${l - 1}"/>`.repeat(fan)}</g>`;
      return splice(s, tagStart(r, s), 0, `<defs>${defs}</defs><use href="#b${levels}"/>`);
    },
  ],
  ["self-ref", 1, (r, s) => splice(s, tagStart(r, s), 0, r.pick(['<g id="x"><use href="#x"/></g><use href="#x"/>', '<use href="#y" id="y"/>', '<symbol id="z"><use href="#z"/></symbol><use href="#z"/>']))],
];
const TOTAL_WEIGHT = MUTATIONS.reduce((a, [, w]) => a + w, 0);

/** `s` with one to three mutations applied, and their names. */
export function mutate(r: Rng, s: string, corpus: readonly string[], o: MutationOptions): { text: string; label: string } {
  const names: string[] = [];
  let out = s;
  for (let k = r.int(1, 3); k > 0; k--) {
    let roll = r.next() * TOTAL_WEIGHT;
    const m = MUTATIONS.find(([, w]) => (roll -= w) < 0) ?? MUTATIONS[0]!;
    names.push(m[0]);
    out = m[2](r, out, corpus, o);
  }
  return { text: out, label: names.join("+") };
}

// ---------------------------------------------------------------------------------------------------------------------
// The insert's params.

/** Params for sketch.insert_svg besides `text`: usually none or a few sensible ones, now and then a hostile value. */
export function genParams(r: Rng): Record<string, unknown> {
  const p: Record<string, unknown> = {};
  if (r.chance(0.35)) return p;
  const hostile = () => r.pick<unknown>([0, -1, 1e308, -1e308, NaN, Infinity, "1", null, [], 1e7]);
  const maybe = (v: () => unknown) => (r.chance(0.05) ? hostile() : v());
  if (r.chance(0.3)) p["at"] = maybe(() => [r.dec(-500, 500), r.dec(-500, 500)]);
  const size = r.int(0, 3);
  if (size === 1) p["scale"] = maybe(() => r.pick([r.dec(0.01, 50), 1e-10, 2e6, -2]));
  if (size === 2) p["width"] = maybe(() => r.dec(0.5, 500));
  if (size === 3) p["height"] = maybe(() => r.dec(0.5, 500));
  if (r.chance(0.2)) p["dpi"] = maybe(() => r.pick([72, 90, 96, 300, 1, 10_000, r.dec(1, 600)]));
  if (r.chance(0.15)) p["size_from"] = r.pick(["geometry", "viewbox", "sheet"]);
  if (r.chance(0.25)) p["angle"] = maybe(() => r.pick([0, 90, -45, 180, r.dec(-720, 720)]));
  if (r.chance(0.2)) p["align"] = r.pick(["origin", "center", "left"]);
  if (r.chance(0.15)) p["tolerance"] = maybe(() => r.pick([1e-9, 1e-4, 0.01, 1, 10, 0, -1]));
  if (r.chance(0.2)) p["simplify"] = maybe(() => r.pick([0, 0.01, 0.05, 0.5, 5, 200, -1]));
  if (r.chance(0.15)) p["fixed"] = r.chance(0.9) ? r.chance(0.5) : "yes";
  return p;
}
