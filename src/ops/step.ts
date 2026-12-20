// STEP text (ISO 10303-21) as NuoCAD writes and reads it around the kernel's own writer and reader: the header an export
// carries, its strings encoded as the standard asks, and the names an import reads from the file.
//
// The header follows solidcraft crates/io/src/lib.rs (step_header, header_line) and crates/kernel-solidcore/src/step_out.rs
// (product_header) at b01cd9515700 (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): FILE_NAME names
// the file and carries the design's author and organization, FILE_DESCRIPTION its description (`NuoCAD model` when it has
// none), each header field one line. The time stamp is NuoCAD's (owner, 2026-12-20; upstream leaves it empty): the UTC
// time of the log entry the head is on, so the same revision gives the same bytes. OCCT writes the entities (src/kernel/replicad.ts writeStep); this module replaces OCCT's header and writes
// every character past ASCII as the standard's \X2\ or \X4\ escape (OCCT writes UTF-8 bytes, which edition 2 readers
// refuse).
//
// Product data, NuoCAD's (owner, 2026-12-20; upstream writes a product's name alone): PRODUCT.id is the part number,
// PRODUCT.name the name, PRODUCT.description the description and PRODUCT_DEFINITION_FORMATION.id the revision, written
// into OCCT's text (withProductData: replicad-opencascadejs binds no StepBasic product classes) and read from a file's
// text (readStepText's `root`, stepPartProperties).
//
// The names an import gives its bodies follow upstream's `names: auto` (crates/engine/src/cmd/file.rs insert_step at the
// same commit): a solid's own name where it is meaningful, else its product's, a placeholder (empty, a bare number, an
// exporter's "translator" or "Open CASCADE" name) giving way. OCCT's reader keeps no names, so they are read from the text
// by entity number, and the kernel says which entity each body came from (ReplicadKernel.readStep).

/** The most bodies one file.insert_step brings: the most steps a builder may generate (cadops.ts MAX_GENERATED_STEPS,
 *  held equal by tests/step-import.test.ts), so a larger file is refused with its count rather than the builder's limit. */
export const MAX_GENERATED_STEPS_IMPORT = 500;

/** How a header field is written: one line, each run of white space (line breaks too) one space (upstream header_line). */
export function headerLine(text: string | undefined): string {
  return (text ?? "").split(/\s+/u).filter(Boolean).join(" ");
}

/** A string as ISO 10303-21 writes it, quotes included: `'` doubled, `\` doubled, every character past printable ASCII as
 *  \X2\ (the Basic Multilingual Plane, four hex digits each) or \X4\ (eight), control characters as spaces. */
export function stepString(text: string): string {
  let out = "";
  let wide: string[] = [];
  let kind: 2 | 4 | 0 = 0;
  const flush = () => {
    if (kind) out += `\\X${kind}\\${wide.join("")}\\X0\\`;
    wide = [];
    kind = 0;
  };
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code >= 0x20 && code <= 0x7e) {
      flush();
      out += ch === "'" ? "''" : ch === "\\" ? "\\\\" : ch;
      continue;
    }
    if (code < 0x20 || code === 0x7f) {
      flush();
      out += " ";
      continue;
    }
    const k = code > 0xffff ? 4 : 2;
    if (kind !== k) flush();
    kind = k;
    wide.push(code.toString(16).toUpperCase().padStart(k === 4 ? 8 : 4, "0"));
  }
  flush();
  return `'${out}'`;
}

/** What an export's header names: the file's name, the design's author, organization and description. */
export interface StepHeaderFields {
  readonly fileName: string;
  /** FILE_NAME's time stamp, ISO 8601 (`2026-12-20T09:48:18Z`); empty when absent. */
  readonly timeStamp?: string | undefined;
  readonly author?: string | undefined;
  readonly organization?: string | undefined;
  readonly description?: string | undefined;
}

/** OCCT's STEP text with NuoCAD's header in place of OCCT's FILE_DESCRIPTION and FILE_NAME, and every character past ASCII
 *  outside the header escaped (stepString's \X2\ and \X4\). The FILE_SCHEMA OCCT wrote stays. */
export function withStepHeader(text: string, h: StepHeaderFields): string {
  const start = text.indexOf("HEADER;");
  const schema = text.indexOf("FILE_SCHEMA");
  if (start < 0 || schema < start) throw new Error("the kernel's STEP text has no header");
  const description = headerLine(h.description) || "NuoCAD model";
  const header =
    `HEADER;\nFILE_DESCRIPTION((${stepString(description)}),'2;1');\n` +
    `FILE_NAME(${stepString(headerLine(h.fileName))},${stepString(headerLine(h.timeStamp))},(${stepString(headerLine(h.author))}),(${stepString(headerLine(h.organization))}),'NuoCAD','NuoCAD','');\n`;
  return text.slice(0, start) + header + escapeWide(text.slice(schema));
}

/** What an export writes into its product (owner, 2026-12-20): the product's name, and its part number (PRODUCT.id; none:
 *  the name, as OCCT writes it), description and revision (PRODUCT_DEFINITION_FORMATION.id), each left empty when null. */
export interface StepProductFields {
  readonly name: string;
  readonly partNumber: string | null;
  readonly description: string | null;
  readonly revision: string | null;
}

/** OCCT's STEP text with the product named `d.name` carrying `d`'s part number, description and revision: its PRODUCT's
 *  id and description and its formations' ids rewritten, every other character kept. OCCT trims the name it writes and
 *  turns its line breaks and tabs into escapes, so when no product carries `d.name` as given, the file's top product
 *  (readStepText's `root`) is the one. */
export function withProductData(text: string, d: StepProductFields): string {
  const edits: { start: number; end: number; text: string }[] = [];
  const products = new Set<number>();
  const heads = [...instancesOf(text, /#(\d+)\s*=\s*PRODUCT\s*\(/uy)].filter((x) => x.args.length >= 4);
  const named = heads.some((x) => unquote(x.args[1]!) === d.name) ? d.name : readStepText(new TextEncoder().encode(text)).root?.name;
  for (const x of heads) {
    if (named === undefined || unquote(x.args[1]!) !== named) continue;
    products.add(x.id);
    const args = [stepString(d.partNumber ?? d.name), x.args[1]!, stepString(d.description ?? ""), ...x.args.slice(3)];
    edits.push({ start: x.open + 1, end: x.close, text: args.join(",") });
  }
  for (const x of instancesOf(text, /#(\d+)\s*=\s*PRODUCT_DEFINITION_FORMATION(?:_WITH_SPECIFIED_SOURCE)?\s*\(/uy)) {
    const of = /^\s*#(\d+)\s*$/u.exec(x.args[2] ?? "");
    if (!of || !products.has(Number(of[1]))) continue;
    edits.push({ start: x.open + 1, end: x.close, text: [stepString(d.revision ?? ""), ...x.args.slice(1)].join(",") });
  }
  let out = text;
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

/** A quoted STEP string's text (readStepString), or the parameter as it stands when it is no string. */
function unquote(param: string): string {
  const t = param.trim();
  return t.length >= 2 && t.startsWith("'") && t.endsWith("'") ? readStepString(t.slice(1, -1)) : t;
}

/** Where each instance starts: the first character after the file's start or a `;`, white space and comments skipped,
 *  outside strings (so a name holding `;#7=PRODUCT(` starts none). */
function* instanceStarts(text: string): Generator<number> {
  let atStart = true;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
      continue;
    }
    if (atStart) {
      if (c <= " ") continue;
      atStart = false;
      yield i;
    }
    if (c === "'") {
      for (i++; i < text.length; i++) if (text[i] === "'") { if (text[i + 1] === "'") i++; else break; }
    } else if (c === ";") atStart = true;
  }
}

/** Each instance whose head `head` matches where it starts (a sticky pattern ending at its open parenthesis, capturing
 *  its number): where its parameter list opens and closes, and its top-level parameters as written, strings and nested
 *  lists kept whole. */
function* instancesOf(text: string, head: RegExp): Generator<{ id: number; open: number; close: number; args: string[] }> {
  for (const at of instanceStarts(text)) {
    head.lastIndex = at;
    const m = head.exec(text);
    if (!m) continue;
    const open = at + m[0].length - 1;
    const args: string[] = [];
    let depth = 0;
    let from = open + 1;
    let close = -1;
    for (let i = open; i < text.length && close < 0; i++) {
      const c = text[i];
      if (c === "'") {
        for (i++; i < text.length; i++) if (text[i] === "'") { if (text[i + 1] === "'") i++; else break; }
      } else if (c === "(") depth++;
      else if (c === ")") {
        depth--;
        if (depth === 0) {
          args.push(text.slice(from, i));
          close = i;
        }
      } else if (c === "," && depth === 1) {
        args.push(text.slice(from, i));
        from = i + 1;
      } else if (c === ";") break;
    }
    if (close >= 0) yield { id: Number(m[1]), open, close, args };
  }
}

/** The longest part number, description or revision a STEP import takes from a file (upstream's former text limit). */
export const MAX_IMPORTED_TEXT_BYTES = 4096;

/** The part properties an import gives its component from the file's top product (owner, 2026-12-20): the part number
 *  from PRODUCT.id unless it is empty or the product's name (OCCT and many writers repeat the name there), the
 *  description unless empty or the name, the revision from the formation's id unless empty; a value that only says there
 *  is none (`None`, `N/A`, `-`, `Unknown`, and `ANY` for a revision) is left out, and so is one too long. */
export function stepPartProperties(root: StepProduct | null): { part_number?: string; description?: string; revision?: string } {
  if (!root) return {};
  const name = headerLine(root.name);
  // NuoCAD: a file is untrusted, so a value longer than MAX_IMPORTED_TEXT_BYTES is left out with the rest that says nothing.
  const none = (t: string) => !t || t.length > MAX_IMPORTED_TEXT_BYTES || new TextEncoder().encode(t).length > MAX_IMPORTED_TEXT_BYTES || /^(none|n\/a|-+|unknown|unnamed|undefined|null)$/iu.test(t);
  const out: { part_number?: string; description?: string; revision?: string } = {};
  const pn = headerLine(root.id);
  if (!none(pn) && pn !== name) out.part_number = pn;
  const description = root.description.trim();
  if (!none(description) && headerLine(description) !== name) out.description = description;
  const revision = headerLine(root.revision);
  if (!none(revision) && !/^any$/iu.test(revision)) out.revision = revision;
  return out;
}

/** Every character past ASCII in OCCT's text (it can stand only inside a string) written as an escape. */
function escapeWide(text: string): string {
  return text.replace(/[^\x00-\x7f]+/gu, (run) => stepString(run).slice(1, -1));
}

/** A string of a STEP file read back: `''` one quote, `\\` one backslash, the \X\hh, \X2\…\X0\ and \X4\…\X0\ escapes their
 *  characters, \S\c the upper half of ISO 8859-1, \P…\ (a code page switch) and line breaks dropped. `body` is the text
 *  between the quotes. */
export function readStepString(wrapped: string): string {
  // A writer's line wraps are no characters of the string (ISO 10303-21), and may fall inside an escape.
  const body = wrapped.replace(/[\r\n]/gu, "");
  let out = "";
  for (let i = 0; i < body.length; ) {
    const c = body[i]!;
    if (c === "'" && body[i + 1] === "'") {
      out += "'";
      i += 2;
      continue;
    }
    if (c !== "\\") {
      out += c;
      i++;
      continue;
    }
    if (body[i + 1] === "\\") {
      out += "\\";
      i += 2;
      continue;
    }
    const rest = body.slice(i);
    let m: RegExpExecArray | null;
    if ((m = /^\\X2\\((?:[0-9A-Fa-f]{4})*)\\X0\\/.exec(rest))) {
      for (let k = 0; k < m[1]!.length; k += 4) out += String.fromCharCode(parseInt(m[1]!.slice(k, k + 4), 16));
      i += m[0].length;
    } else if ((m = /^\\X4\\((?:[0-9A-Fa-f]{8})*)\\X0\\/.exec(rest))) {
      for (let k = 0; k < m[1]!.length; k += 8) out += String.fromCodePoint(Math.min(parseInt(m[1]!.slice(k, k + 8), 16), 0x10ffff));
      i += m[0].length;
    } else if ((m = /^\\X\\([0-9A-Fa-f]{2})/.exec(rest))) {
      out += String.fromCharCode(parseInt(m[1]!, 16));
      i += m[0].length;
    } else if ((m = /^\\S\\(.)/su.exec(rest))) {
      out += String.fromCharCode(m[1]!.charCodeAt(0) + 0x80);
      i += m[0].length;
    } else if ((m = /^\\P[A-I]\\/.exec(rest))) {
      i += m[0].length;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** What NuoCAD reads of a STEP file's text beside the kernel's shapes. */
export interface StepText {
  /** The names of the solids (MANIFOLD_SOLID_BREP, BREP_WITH_VOIDS, and AP242's TESSELLATED_SOLID, a mesh body), in the
   *  file's order of entity numbers: how many solids the file holds. */
  readonly solidNames: readonly string[];
  /** Each solid's and surface model's (SHELL_BASED_SURFACE_MODEL, and TESSELLATED_SHELL, a mesh surface) name by its
   *  entity number (`#n`): what names a body. */
  readonly named: ReadonlyMap<number, string>;
  /** Each PRODUCT's name, in the file's order. */
  readonly products: readonly string[];
  /** The file's top product: its one product, or the one product an assembly places no other in (no
   *  NEXT_ASSEMBLY_USAGE_OCCURRENCE names it as placed); null when there is none or more than one. */
  readonly root: StepProduct | null;
  /** The instances the file's colours are read from (stepPaint), by entity number, in the file's order: its styles and
   *  colours, and the solids', shells' and faces' lists that place a face; none when the file styles nothing. */
  readonly styling?: ReadonlyMap<number, StepInstance>;
}

/** A STEP product's data: PRODUCT.id, .name and .description, and the id of its PRODUCT_DEFINITION_FORMATION (its
 *  version; `""` when it has none), each read back as written. */
export interface StepProduct {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly revision: string;
}

/** An instance of the file as stepPaint reads it: its type, and its text from its number to its closing parenthesis. */
export interface StepInstance {
  readonly type: string;
  readonly text: string;
}

/** Instances a colour is found through (upstream step_in find_colour, find_transparency): the styled items, every style and
 *  colour entity (its name says so), and the lists that say which faces a solid or surface model has, in its order. */
const STYLING = /STYLE|COLOUR|FILL_AREA/u;
const PLACING = new Set(["MANIFOLD_SOLID_BREP", "BREP_WITH_VOIDS", "SHELL_BASED_SURFACE_MODEL", "CLOSED_SHELL", "OPEN_SHELL", "ORIENTED_CLOSED_SHELL", "ORIENTED_OPEN_SHELL", "ORIENTED_FACE"]);

/** The names a STEP file's text holds (StepText). A file that is not ISO 10303-21 text reads as none. Linear in the size. */
export function readStepText(bytes: Uint8Array): StepText {
  const text = new TextDecoder().decode(bytes);
  const solids: [number, string][] = [];
  const shells: [number, string][] = [];
  const products: [number, string][] = [];
  // The product structure: each PRODUCT's strings, each formation's product, each definition's formation, and the
  // definitions an assembly places (a NEXT_ASSEMBLY_USAGE_OCCURRENCE's related one).
  const productData = new Map<number, { id: string; name: string; description: string }>();
  const formations = new Map<number, { id: string; product: number }>();
  const definitions = new Map<number, number>();
  const placed = new Set<number>();
  // Colours are read only from a file that styles something: the face lists of a large file are not kept for nothing.
  const styled = text.includes("STYLED_ITEM");
  const styling = new Map<number, StepInstance>();
  // Each instance ends at a `;` outside a string; strings are read once, so a `;` or `(` inside one is no structure.
  let i = 0;
  const n = text.length;
  let start = 0;
  // Whether the instance since `start` holds anything but white space and comments (a comment before its name moves
  // `start` past it), kept as the text is read so a run of comments stays linear.
  let begun = false;
  let strings: string[] = [];
  // The `#n` references outside strings and comments, the instance's own number first when it has one.
  let refs: number[] = [];
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === 0x23) {
      begun = true;
      let j = i + 1;
      while (j < n && text.charCodeAt(j) >= 0x30 && text.charCodeAt(j) <= 0x39) j++;
      if (j > i + 1 && refs.length < 32) refs.push(Number(text.slice(i + 1, j)));
      i = j;
      continue;
    }
    if (c === 0x27) {
      begun = true;
      // A string: up to the quote that is not doubled.
      let j = i + 1;
      for (; j < n; j++) {
        if (text.charCodeAt(j) === 0x27) {
          if (text.charCodeAt(j + 1) === 0x27) j++;
          else break;
        }
      }
      if (strings.length < 32) strings.push(text.slice(i + 1, j));
      i = j + 1;
      continue;
    }
    if (c === 0x2f && text.charCodeAt(i + 1) === 0x2a) {
      // A comment /* … */; one before an instance's name is not part of its head.
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? n : end + 2;
      if (!begun) start = i;
      continue;
    }
    if (c === 0x3b) {
      const head = /^\s*(?:#(\d+)\s*=\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(text.slice(start, Math.min(start + 200, i)));
      if (head) {
        const type = head[2]!.toUpperCase();
        const id = head[1] === undefined ? -1 : Number(head[1]);
        if (styled && id >= 0 && (STYLING.test(type) || PLACING.has(type))) styling.set(id, { type, text: text.slice(start, i) });
        if (STRUCTURE.has(type) && id >= 0) {
          const params = head[1] === undefined ? refs : refs.slice(1);
          const s = (k: number) => (strings[k] === undefined ? "" : readStepString(strings[k]!));
          if (type === "PRODUCT") productData.set(id, { id: s(0), name: s(1), description: s(2) });
          else if (type === "PRODUCT_DEFINITION" || type === "PRODUCT_DEFINITION_WITH_ASSOCIATED_DOCUMENTS") {
            if (params[0] !== undefined) definitions.set(id, params[0]);
          } else if (type === "NEXT_ASSEMBLY_USAGE_OCCURRENCE") {
            if (params[1] !== undefined) placed.add(params[1]);
          } else if (params[0] !== undefined) formations.set(id, { id: s(0), product: params[0] });
        }
        const first = strings[0];
        if (first !== undefined) {
          if (type === "MANIFOLD_SOLID_BREP" || type === "BREP_WITH_VOIDS" || type === "TESSELLATED_SOLID") solids.push([id, readStepString(first)]);
          else if (type === "SHELL_BASED_SURFACE_MODEL" || type === "TESSELLATED_SHELL") shells.push([id, readStepString(first)]);
          else if (type === "PRODUCT") products.push([id, readStepString(strings[1] ?? first)]);
        }
      }
      strings = [];
      refs = [];
      start = i + 1;
      begun = false;
    } else if (c > 0x20) begun = true;
    i++;
  }
  const byId = (a: [number, string], b: [number, string]) => a[0] - b[0];
  const named = new Map([...solids, ...shells].filter(([id]) => id >= 0));
  return { solidNames: solids.sort(byId).map((x) => x[1]), named, products: products.sort(byId).map((x) => x[1]), root: rootProduct(productData, formations, definitions, placed), ...(styling.size ? { styling } : {}) };
}

/** The entities whose references readStepText follows to find the top product. */
const STRUCTURE = new Set(["PRODUCT", "PRODUCT_DEFINITION_FORMATION", "PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE", "PRODUCT_DEFINITION", "PRODUCT_DEFINITION_WITH_ASSOCIATED_DOCUMENTS", "NEXT_ASSEMBLY_USAGE_OCCURRENCE"]);

/** The one product no assembly places (StepText.root), with its formation's id (the first, by entity number) as its
 *  revision. */
function rootProduct(products: ReadonlyMap<number, { id: string; name: string; description: string }>, formations: ReadonlyMap<number, { id: string; product: number }>, definitions: ReadonlyMap<number, number>, placed: ReadonlySet<number>): StepProduct | null {
  const placedProducts = new Set<number>();
  for (const pd of placed) {
    const f = definitions.get(pd);
    const product = f === undefined ? undefined : formations.get(f)?.product;
    if (product !== undefined) placedProducts.add(product);
  }
  const roots = [...products.keys()].filter((p) => !placedProducts.has(p));
  if (roots.length !== 1) return null;
  const root = roots[0]!;
  const versions = [...formations].filter(([, f]) => f.product === root).sort((x, y) => x[0] - y[0]);
  return { ...products.get(root)!, revision: versions[0]?.[1].id ?? "" };
}

/** A parameter of an instance as stepPaint reads it: a reference `#n`, a string (its text between the quotes, unread), a
 *  number, a list, a typed value `NAME(…)`; an enumeration, `$` and `*` are null. */
type StepParam = { readonly ref: number } | { readonly str: string } | number | null | readonly StepParam[] | { readonly typed: string; readonly args: readonly StepParam[] };

/** The parameters of an instance's text (`#n = NAME(…)`); none when it is complex or not one. */
function stepParams(text: string): readonly StepParam[] {
  const open = /^\s*#\d+\s*=\s*[A-Za-z_][A-Za-z0-9_]*\s*\(/u.exec(text);
  if (!open) return [];
  let i = open[0].length;
  const list = (): StepParam[] => {
    const out: StepParam[] = [];
    for (;;) {
      while (i < text.length && /\s|,/u.test(text[i]!)) i++;
      if (i >= text.length) return out;
      const c = text[i]!;
      if (c === ")") {
        i++;
        return out;
      }
      out.push(value());
    }
  };
  const value = (): StepParam => {
    const c = text[i]!;
    if (c === "(") {
      i++;
      return list();
    }
    if (c === "'") {
      let j = i + 1;
      for (; j < text.length; j++) {
        if (text[j] === "'") {
          if (text[j + 1] === "'") j++;
          else break;
        }
      }
      const str = text.slice(i + 1, j);
      i = j + 1;
      return { str };
    }
    if (c === "#") {
      const m = /^#(\d+)/u.exec(text.slice(i, i + 24))!;
      i += m ? m[0].length : 1;
      return m ? { ref: Number(m[1]) } : null;
    }
    const m = /^(?:[A-Za-z_][A-Za-z0-9_]*\s*\(|\.[A-Za-z0-9_]*\.|[-+0-9.Ee]+|.)/u.exec(text.slice(i, i + 64))!;
    i += m[0].length;
    if (m[0].endsWith("(")) return { typed: m[0].slice(0, -1).trim().toUpperCase(), args: list() };
    const x = Number(m[0]);
    return /^[-+0-9.]/u.test(m[0]) && Number.isFinite(x) ? x : null;
  };
  return list();
}

const refOf = (p: StepParam | undefined): number | null => (p !== null && typeof p === "object" && "ref" in p ? p.ref : null);
const listOf = (p: StepParam | undefined): readonly StepParam[] => (Array.isArray(p) ? p : []);
const numberOf = (p: StepParam | undefined): number | null => (typeof p === "number" ? p : null);
const stringOf = (p: StepParam | undefined): string | null => (p !== null && typeof p === "object" && "str" in p ? p.str : null);

/** The most characters a colour name read from a file keeps (upstream COLOUR_NAME_MAX), as a look's name may have. */
export const COLOUR_NAME_MAX = 128;

/** A colour name read from a file (the text between its quotes), made safe to show and keep (upstream colour_name): its
 *  escapes read, control characters dropped, white space around it trimmed, at most COLOUR_NAME_MAX characters; null when
 *  nothing is left. */
export function colourName(raw: string): string | null {
  const name = [...readStepString(raw).replace(/\p{Cc}/gu, "").trim()].slice(0, COLOUR_NAME_MAX).join("").trimEnd();
  return name || null;
}

/** A colour a file gives a solid or a face: sRGB as `#rrggbb`, its opacity (1 opaque), and its name in the file. */
export interface StepColour {
  readonly color: string;
  readonly opacity: number;
  readonly name: string | null;
}

/** Curve, point and text styles colour edges, points and lettering, and a surface's boundary, silhouette or grid lines are
 *  curves drawn on it: none of their colours is the surface's (upstream #12291). */
const NOT_SURFACE = new Set(["CURVE_STYLE", "CURVE_STYLE_RENDERING", "POINT_STYLE", "SYMBOL_STYLE", "TEXT_STYLE", "NULL_STYLE", "SURFACE_STYLE_BOUNDARY", "SURFACE_STYLE_SILHOUETTE", "SURFACE_STYLE_SEGMENTATION_CURVE", "SURFACE_STYLE_CONTROL_GRID", "SURFACE_STYLE_PARAMETER_LINE"]);

/** The pre-defined colours of a STEP file, by name (upstream step_in find_colour); any other is white. */
const PRE_DEFINED: Readonly<Record<string, readonly [number, number, number]>> = { red: [1, 0, 0], green: [0, 1, 0], blue: [0, 0, 1], yellow: [1, 1, 0], magenta: [1, 0, 1], cyan: [0, 1, 1], black: [0, 0, 0], white: [1, 1, 1] };

/** What the file's styles give each item it styles (a solid, a surface model, a face), read once per StepText. */
const coloursRead = new WeakMap<StepText, ReadonlyMap<number, StepColour>>();
const paramsRead = new WeakMap<StepText, Map<number, readonly StepParam[]>>();

function paramsOf(t: StepText, id: number): { readonly type: string; readonly params: readonly StepParam[] } | null {
  const e = t.styling?.get(id);
  if (!e) return null;
  let cache = paramsRead.get(t);
  if (!cache) paramsRead.set(t, (cache = new Map()));
  let params = cache.get(id);
  if (!params) cache.set(id, (params = stepParams(e.text)));
  return { type: e.type, params };
}

/** The colours a file's styled items give the items they style (upstream step_in Reader: STYLED_ITEM and
 *  OVER_RIDING_STYLED_ITEM, the first that gives an item a colour giving it its colour, its name and its opacity). */
function stepColours(t: StepText): ReadonlyMap<number, StepColour> {
  const known = coloursRead.get(t);
  if (known) return known;
  // A bounded walk from a style list through the entities it refers to (upstream: at most 64 entities, a typed value's
  // references four lists deep), the last found first.
  const walk = (styles: StepParam | undefined, found: (type: string, params: readonly StepParam[]) => "stop" | "skip" | "go"): boolean => {
    const queue: number[] = [];
    const push = (p: StepParam, depth: number): void => {
      const r = refOf(p);
      if (r !== null) queue.push(r);
      else if (Array.isArray(p) && depth < 4) for (const x of p) push(x, depth + 1);
      else if (p !== null && typeof p === "object" && "typed" in p && depth < 4) for (const x of p.args) push(x, depth + 1);
    };
    for (const x of listOf(styles)) push(x, 0);
    const seen = new Set<number>();
    while (queue.length) {
      const id = queue.pop()!;
      if (seen.size > 64 || seen.has(id)) continue;
      seen.add(id);
      const e = paramsOf(t, id);
      if (!e) continue;
      const go = found(e.type, e.params);
      if (go === "stop") return true;
      if (go === "skip") continue;
      for (const p of e.params) push(p, 0);
    }
    return false;
  };
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  const hex = (rgb: readonly number[]) => `#${rgb.map((x) => Math.round(clamp(x) * 255).toString(16).padStart(2, "0")).join("")}`;
  const colours = new Map<number, { color: string; name: string | null }>();
  const opacities = new Map<number, number>();
  for (const [id, e] of t.styling ?? []) {
    if (e.type !== "STYLED_ITEM" && e.type !== "OVER_RIDING_STYLED_ITEM") continue;
    const p = paramsOf(t, id)!.params;
    const item = refOf(p[2]);
    if (item === null) continue;
    let colour: { color: string; name: string | null } | null = null;
    walk(p[1], (type, q) => {
      if (NOT_SURFACE.has(type)) return "skip";
      if (type === "COLOUR_RGB") {
        const rgb = [numberOf(q[1]), numberOf(q[2]), numberOf(q[3])];
        if (rgb.some((x) => x === null)) return "skip";
        const raw = stringOf(q[0]);
        colour = { color: hex(rgb as number[]), name: raw === null ? null : colourName(raw) };
        return "stop";
      }
      if (type === "DRAUGHTING_PRE_DEFINED_COLOUR") {
        const raw = stringOf(q[0]) ?? "";
        const named = readStepString(raw);
        colour = { color: hex(PRE_DEFINED[named] ?? [1, 1, 1]), name: colourName(raw) };
        return "stop";
      }
      return "go";
    });
    if (!colour) continue;
    if (!colours.has(item)) colours.set(item, colour);
    if (!opacities.has(item)) {
      let transparency: number | null = null;
      walk(p[1], (type, q) => {
        if (type === "SURFACE_STYLE_TRANSPARENT") {
          const x = numberOf(q[0]);
          if (x !== null && Number.isFinite(x)) transparency = clamp(x);
          return "stop";
        }
        return type === "COLOUR_RGB" ? "skip" : "go";
      });
      if (transparency !== null) opacities.set(item, clamp(1 - transparency));
    }
  }
  const out = new Map<number, StepColour>([...colours].map(([item, c]) => [item, { ...c, opacity: opacities.get(item) ?? 1 }]));
  coloursRead.set(t, out);
  return out;
}

/** The faces of a solid or surface model (`entity`), in its shells' order (the outer shell's first, then each void's): the
 *  order OCCT's reader builds them in. */
function stepFaces(t: StepText, entity: number): number[] {
  // A file is untrusted: an oriented shell that leads back to itself is read once.
  const seen = new Set<number>();
  const shellFaces = (id: number | null): number[] => {
    if (id === null || seen.has(id)) return [];
    seen.add(id);
    const e = paramsOf(t, id);
    if (!e) return [];
    if (e.type === "ORIENTED_CLOSED_SHELL" || e.type === "ORIENTED_OPEN_SHELL") return shellFaces(refOf(e.params[2]));
    if (e.type !== "CLOSED_SHELL" && e.type !== "OPEN_SHELL") return [];
    return listOf(e.params[1]).flatMap((f) => {
      const id = refOf(f);
      if (id === null) return [];
      const oriented = paramsOf(t, id);
      const face = oriented?.type === "ORIENTED_FACE" ? refOf(oriented.params[2]) : id;
      return face === null ? [] : [face];
    });
  };
  const e = paramsOf(t, entity);
  if (!e) return [];
  if (e.type === "MANIFOLD_SOLID_BREP") return shellFaces(refOf(e.params[1]));
  if (e.type === "BREP_WITH_VOIDS") return [...shellFaces(refOf(e.params[1])), ...listOf(e.params[2]).flatMap((v) => shellFaces(refOf(v)))];
  if (e.type === "SHELL_BASED_SURFACE_MODEL") return listOf(e.params[1]).flatMap((s) => shellFaces(refOf(s)));
  return [];
}

/** What the file paints one body with (upstream step_in dress_with): the colour of its solid or surface model (`entity`),
 *  and each face's own, by its index among the body's `faceCount` faces. A face is found by its place in the solid's shells,
 *  the order the kernel's reader keeps: where the file lists another number of faces than the body has (the reader healed
 *  or split some), no face is painted. Null when the file paints neither. */
export interface StepPaint {
  readonly body: StepColour | null;
  readonly faces: readonly (readonly [number, StepColour])[];
}

export function stepPaint(t: StepText, entity: number | null, faceCount: number): StepPaint | null {
  if (entity === null || !t.styling?.size) return null;
  const colours = stepColours(t);
  if (!colours.size) return null;
  const body = colours.get(entity) ?? null;
  const listed = stepFaces(t, entity);
  const faces = listed.length === faceCount ? listed.flatMap((f, k) => (colours.has(f) ? [[k, colours.get(f)!] as const] : [])) : [];
  return body || faces.length ? { body, faces } : null;
}

/** STEP text with each colour OCCT wrote as upstream's writer writes it: a COLOUR_RGB called by the first of `looks` of its
 *  colour (upstream writes a look's name with its colour, so an import calls it the same; a look called plain `Custom`
 *  names none). OCCT writes a colour that is one of the eight pre-defined ones as DRAUGHTING_PRE_DEFINED_COLOUR (measured
 *  2026-12-20: #ff0000 came out `'red'`), which an import would call by that name: it becomes a COLOUR_RGB too. */
export function withColourNames(text: string, looks: readonly { readonly name: string; readonly color: string }[]): string {
  const names = new Map<string, string>();
  for (const l of looks) {
    const name = l.name === "Custom" ? null : colourName(stepString(l.name).slice(1, -1));
    if (name && !names.has(l.color.toLowerCase())) names.set(l.color.toLowerCase(), name);
  }
  const hexOf = (rgb: readonly number[]) => `#${rgb.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, "0")).join("")}`;
  const named = (hex: string) => stepString(names.get(hex) ?? "");
  const num = "([-+0-9.Ee]+)";
  return text
    .replace(new RegExp(`COLOUR_RGB\\(\\s*''\\s*,\\s*${num}\\s*,\\s*${num}\\s*,\\s*${num}\\s*\\)`, "gu"), (whole, r: string, g: string, b: string) => {
      const hex = hexOf([r, g, b].map(Number));
      return names.has(hex) ? `COLOUR_RGB(${named(hex)},${r},${g},${b})` : whole;
    })
    .replace(/DRAUGHTING_PRE_DEFINED_COLOUR\(\s*'([a-z]+)'\s*\)/gu, (whole, colour: string) => {
      const rgb = PRE_DEFINED[colour];
      return rgb ? `COLOUR_RGB(${named(hexOf(rgb))},${rgb.map((x) => (x ? "1." : "0.")).join(",")})` : whole;
    });
}

/** The longest name an import gives a body before its ` 2`, ` 3`…, in UTF-16 units (a body's name is at most
 *  MAX_ID_CHARS, 200, of them). */
export const MAX_IMPORTED_NAME = 190;

/** A name cut to MAX_IMPORTED_NAME units, never inside a surrogate pair. */
function clip(name: string): string {
  if (name.length <= MAX_IMPORTED_NAME) return name;
  const cut = name.slice(0, MAX_IMPORTED_NAME);
  return (/[\uD800-\uDBFF]$/u.test(cut) ? cut.slice(0, -1) : cut).trimEnd();
}

/** Whether a name a file gives says nothing (upstream names: auto treats these as placeholders): empty, a bare number, an
 *  exporter's own name for a solid or product. */
export function placeholderName(name: string): boolean {
  const t = headerLine(name);
  return !t || /^\d+$/.test(t) || /translator|open cascade|^(solid|body|shell|part|product|none|unnamed|default)\s*\d*$/iu.test(t);
}

/** The names an import gives its bodies, one per body the kernel read (`entities`: the STEP entity each came from, null
 *  where the reader did not tell): the entity's own name where it says something, else the file's one product's, else
 *  `fallback`; each made unique against `taken` and the others with " 2", " 3". Paired by entity, never by position. */
export function stepBodyNames(text: StepText, entities: readonly (number | null)[], fallback: string, taken: ReadonlySet<string>): string[] {
  const products = [...new Set(text.products.map(headerLine).filter((p) => !placeholderName(p)))];
  const base = products.length === 1 ? products[0]! : fallback;
  const wanted = entities.map((id) => {
    const own = id === null ? undefined : text.named.get(id);
    return clip(own !== undefined && !placeholderName(own) ? headerLine(own) : base);
  });
  return uniqueBodyNames(wanted, taken);
}

/** `wanted` each made unique against `taken` and the ones before it with " 2", " 3"… (an import's body names). */
export function uniqueBodyNames(wanted: readonly string[], taken: ReadonlySet<string>): string[] {
  const used = new Set(taken);
  return wanted.map((w) => {
    let name = w;
    for (let k = 2; used.has(name); k++) name = `${w} ${k}`;
    used.add(name);
    return name;
  });
}

/** A name a file gives (a mesh's, an object's) as an import's body name: on one line, cut to MAX_IMPORTED_NAME. */
export function importedName(name: string): string {
  return clip(headerLine(name));
}
