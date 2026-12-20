// STEP text (ISO 10303-21) as NuoCAD writes and reads it around the kernel's own writer and reader: the header an export
// carries, its strings encoded as the standard asks, and the names an import reads from the file.
//
// The header follows solidcraft crates/io/src/lib.rs (step_header, header_line) and crates/kernel-solidcore/src/step_out.rs
// (product_header) at b01cd9515700 (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): FILE_NAME names
// the file and carries the design's author and organization, FILE_DESCRIPTION its description (`NuoCAD model` when it has
// none), each header field one line; the time stamp is left empty, as upstream leaves it, so the same design gives the
// same bytes. OCCT writes the entities (src/kernel/replicad.ts writeStep); this module replaces OCCT's header and writes
// every character past ASCII as the standard's \X2\ or \X4\ escape (OCCT writes UTF-8 bytes, which edition 2 readers
// refuse).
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
    `FILE_NAME(${stepString(headerLine(h.fileName))},'',(${stepString(headerLine(h.author))}),(${stepString(headerLine(h.organization))}),'NuoCAD','NuoCAD','');\n`;
  return text.slice(0, start) + header + escapeWide(text.slice(schema));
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
}

/** The names a STEP file's text holds (StepText). A file that is not ISO 10303-21 text reads as none. Linear in the size. */
export function readStepText(bytes: Uint8Array): StepText {
  const text = new TextDecoder().decode(bytes);
  const solids: [number, string][] = [];
  const shells: [number, string][] = [];
  const products: [number, string][] = [];
  let system: string | null = null;
  // Each instance ends at a `;` outside a string; strings are read once, so a `;` or `(` inside one is no structure.
  let i = 0;
  const n = text.length;
  let start = 0;
  // Whether the instance since `start` holds anything but white space and comments (a comment before its name moves
  // `start` past it), kept as the text is read so a run of comments stays linear.
  let begun = false;
  let strings: string[] = [];
  while (i < n) {
    const c = text.charCodeAt(i);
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
      start = i + 1;
      begun = false;
    } else if (c > 0x20) begun = true;
    i++;
  }
  const byId = (a: [number, string], b: [number, string]) => a[0] - b[0];
  const named = new Map([...solids, ...shells].filter(([id]) => id >= 0));
  return { solidNames: solids.sort(byId).map((x) => x[1]), shellNames: shells.sort(byId).map((x) => x[1]), named, products: products.sort(byId).map((x) => x[1]), system };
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
