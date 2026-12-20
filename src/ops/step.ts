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
  /** The names of the solids (MANIFOLD_SOLID_BREP, BREP_WITH_VOIDS, and AP242's TESSELLATED_SOLID, a mesh body) and
   *  surface models (SHELL_BASED_SURFACE_MODEL, and TESSELLATED_SHELL, a mesh surface), each list in the file's order of
   *  entity numbers. */
  readonly solidNames: readonly string[];
  readonly shellNames: readonly string[];
  /** Each solid's and surface model's name by its entity number (`#n`). */
  readonly named: ReadonlyMap<number, string>;
  /** Each PRODUCT's name, in the file's order. */
  readonly products: readonly string[];
  /** FILE_NAME's originating system, when the header names one. */
  readonly system: string | null;
  /** The file's top product: its one product, or the one product an assembly places no other in (no
   *  NEXT_ASSEMBLY_USAGE_OCCURRENCE names it as placed); null when there is none or more than one. */
  readonly root: StepProduct | null;
}

/** A STEP product's data: PRODUCT.id, .name and .description, and the id of its PRODUCT_DEFINITION_FORMATION (its
 *  version; `""` when it has none), each read back as written. */
export interface StepProduct {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly revision: string;
}

/** The names a STEP file's text holds (StepText). A file that is not ISO 10303-21 text reads as none. Linear in the size. */
export function readStepText(bytes: Uint8Array): StepText {
  const text = new TextDecoder().decode(bytes);
  const solids: [number, string][] = [];
  const shells: [number, string][] = [];
  const products: [number, string][] = [];
  let system: string | null = null;
  // The product structure: each PRODUCT's strings, each formation's product, each definition's formation, and the
  // definitions an assembly places (a NEXT_ASSEMBLY_USAGE_OCCURRENCE's related one).
  const productData = new Map<number, { id: string; name: string; description: string }>();
  const formations = new Map<number, { id: string; product: number }>();
  const definitions = new Map<number, number>();
  const placed = new Set<number>();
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
          else if (type === "FILE_NAME" && system === null) {
            // FILE_NAME(name, time_stamp, (author…), (organization…), preprocessor, originating system, authorization): the
            // lists hold strings too, so the system is the second string from the end.
            const s = strings.length >= 3 ? readStepString(strings[strings.length - 2]!) : "";
            system = headerLine(s) || null;
          }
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
  return { solidNames: solids.sort(byId).map((x) => x[1]), shellNames: shells.sort(byId).map((x) => x[1]), named, products: products.sort(byId).map((x) => x[1]), system, root: rootProduct(productData, formations, definitions, placed) };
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
