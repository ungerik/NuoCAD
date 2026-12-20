// 3MF packages from print tessellations (file.save_mesh `format: 3mf`; upstream crates/io/src/threemf.rs write_3mf,
// model_xml and indexed at 0d753a903ace19a2d8c0ddee6f98d845df70b223, MIT OR Apache-2.0, taken under MIT; see NOTICE and
// ATTRIBUTION.md): behaviour, not the Rust. A 3MF (3D Manufacturing Format, Core specification 1.3) is a zip holding
// `[Content_Types].xml`, `_rels/.rels` and the model part `3D/3dmodel.model`. As upstream writes it: one mesh object per
// body, named after it, ids from 2, one build item each; each object's vertices shared, merged where they are the same
// point at 32-bit precision (-0 merged with 0); a triangle two of whose corners merge left out; each coordinate printed
// as the shortest decimal that reads back as the same 32-bit float, without an exponent (Rust's `{}` of an f32); the
// parts deflated with the zip's 1980-01-01 time, so the same mesh gives the same bytes.
//
// Where NuoCAD differs: 3MF names its unit (`<model unit>`), so the coordinates are scaled to the unit asked for and the
// file says which it is (upstream writes millimetres only). The metadata is `Application` NuoCAD, then what the design
// properties give, as upstream's (src/ops/metadata.ts threemfMetadata: Title, Designer, Description, LicenseTerms), then
// NuoCAD's CreationDate and ModificationDate from the log; each object carries its part number (`partnumber`, NuoCAD's:
// its body's component's, else the design's; owner, 2026-12-20). Not
// written: colours (NuoCAD bodies have none yet), the package thumbnail (upstream renders the design; the
// core has no renderer), objects with parts (`objects: component`, which waits for components) and face tags
// (`3mf-tagged`). The metadata texts and the names are cleaned (src/ops/unicode.ts) and escaped so they read back as written,
// and the export warns about what it changed (xmlText says how this differs from upstream's esc).

import { zipSync } from "fflate";
import { STL_UNITS, type StlMesh, type StlUnit } from "./stl.js";
import { cleanNote, cleanText } from "./unicode.js";

/** The 3MF core specification's name for each unit an export may be written in (ST_Unit). */
export const THREEMF_UNITS: Readonly<Record<StlUnit, string>> = { mm: "millimeter", cm: "centimeter", m: "meter", in: "inch", ft: "foot" };

const CORE_NS = "http://schemas.microsoft.com/3dmanufacturing/core/2015/02";
const MODEL_REL = "http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel";
export const THREEMF_MODEL = "3D/3dmodel.model";

/** A body as a 3MF object: its name, its welded triangles in mm and the part number it is written with (none: left out). */
export interface MeshObject {
  readonly name: string;
  readonly mesh: StlMesh;
  readonly partnumber?: string | null;
}

/** `s` as XML element text, or as an attribute value with `attribute` (upstream esc): cleaned first (cleanText: what XML
 *  cannot hold written as U+FFFD, invisible characters left out), then the five special characters as entities and a
 *  carriage return as `&#13;`; in an attribute value tab and line feed as `&#9;` and `&#10;` too. A parser turns a raw
 *  carriage return into a line feed, and tab, line feed and carriage return in an attribute value into spaces (XML 1.0
 *  §2.11, §3.3.3); the references keep them. Element text keeps raw tab and line feed, so a multi-line text stays
 *  readable in the file and a clean text without a carriage return is written as upstream writes it. A caller that must
 *  say what changed runs cleanText itself (modelXml's warnings); cleaning again changes nothing.
 *
 *  Deviates from upstream on purpose, so the file reads back as written: upstream writes a carriage return, and in an
 *  attribute a tab or line feed, raw (they read back changed); it drops control characters other than tab, line feed and
 *  carriage return without a word, and writes U+FFFE, U+FFFF and zero-width and bidi characters. */
export function xmlText(s: string, attribute = false): string {
  let o = "";
  for (const c of cleanText(s).text) {
    if (c === "&") o += "&amp;";
    else if (c === "<") o += "&lt;";
    else if (c === ">") o += "&gt;";
    else if (c === '"') o += "&quot;";
    else if (c === "'") o += "&apos;";
    else if (c === "\r") o += "&#13;";
    else if (attribute && c === "\t") o += "&#9;";
    else if (attribute && c === "\n") o += "&#10;";
    else o += c;
  }
  return o;
}

/** A 32-bit float as the shortest decimal that reads back as it, written out without an exponent (Rust's `{}`: `40`,
 *  `-0.5`, `0.0000001`); 0 for either zero. */
export function f32Plain(x: number): string {
  if (x === 0) return "0";
  let shortest = x.toExponential();
  for (let p = 1; p <= 9; p++) {
    const s = x.toExponential(p - 1);
    if (Math.fround(Number(s)) === x) {
      shortest = s;
      break;
    }
  }
  const [mantissa, exp] = shortest.split("e") as [string, string];
  const negative = mantissa.startsWith("-");
  const digits = mantissa.replace(/^-/, "").replace(".", "");
  const e = Number(exp);
  let plain: string;
  if (e >= digits.length - 1) plain = digits + "0".repeat(e - (digits.length - 1));
  else if (e >= 0) plain = `${digits.slice(0, e + 1)}.${digits.slice(e + 1)}`;
  else plain = `0.${"0".repeat(-e - 1)}${digits}`;
  return negative ? `-${plain}` : plain;
}

/** An object's vertices at 32-bit precision scaled by 1/`mmPerUnit`, each point once, and its triangles over them, a
 *  triangle two of whose corners became one point left out (upstream indexed). */
function indexed(m: StlMesh, mmPerUnit: number): { vertices: number[]; triangles: number[] } {
  const k = 1 / mmPerUnit;
  const p = m.positions;
  const at = new Map<string, number>();
  const vertices: number[] = [];
  const remap: number[] = [];
  for (let i = 0; 3 * i + 2 < p.length; i++) {
    // `+ 0` turns -0 into 0, so both merge.
    const x = Math.fround(p[3 * i]! * k) + 0, y = Math.fround(p[3 * i + 1]! * k) + 0, z = Math.fround(p[3 * i + 2]! * k) + 0;
    const key = `${x} ${y} ${z}`;
    let v = at.get(key);
    if (v === undefined) {
      v = vertices.length / 3;
      at.set(key, v);
      vertices.push(x, y, z);
    }
    remap.push(v);
  }
  const triangles: number[] = [];
  for (let t = 0; t + 2 < m.indices.length; t += 3) {
    const a = remap[m.indices[t]!], b = remap[m.indices[t + 1]!], c = remap[m.indices[t + 2]!];
    if (a === undefined || b === undefined || c === undefined || a === b || b === c || c === a) continue;
    triangles.push(a, b, c);
  }
  return { vertices, triangles };
}

/** The model part's XML for `objects` in `unit` with model `metadata` after `Application` (3MF metadata names and their
 *  text, upstream model_xml_with), how many triangles each object holds as written, and what cleanText changed in the
 *  metadata texts and the names (one warning a text). */
export function modelXml(objects: readonly MeshObject[], unit: StlUnit = "mm", metadata: readonly (readonly [string, string])[] = []): { xml: string; triangles: number[]; warnings: string[] } {
  const x: string[] = [];
  x.push('<?xml version="1.0" encoding="UTF-8"?>');
  x.push(`<model unit="${THREEMF_UNITS[unit]}" xml:lang="en-US" xmlns="${CORE_NS}">`);
  x.push(' <metadata name="Application">NuoCAD</metadata>');
  const warnings: string[] = [];
  const clean = (field: (text: string) => string, s: string) => {
    const k = cleanText(s);
    const note = cleanNote(field(k.text), k);
    if (note) warnings.push(note);
    return k.text;
  };
  for (const [name, text] of metadata) x.push(` <metadata name="${xmlText(name, true)}">${xmlText(clean(() => name, text))}</metadata>`);
  x.push(" <resources>");
  const counts: number[] = [];
  objects.forEach((o, k) => {
    const name = clean((t) => `the name of object ${k + 2} (${JSON.stringify([...t].slice(0, 60).join(""))})`, o.name);
    const pn = o.partnumber ? clean((t) => `the part number of object ${k + 2} (${JSON.stringify([...t].slice(0, 60).join(""))})`, o.partnumber) : "";
    x.push(`  <object id="${k + 2}" type="model" name="${xmlText(name, true)}"${pn ? ` partnumber="${xmlText(pn, true)}"` : ""}>`, "   <mesh>", "    <vertices>");
    const { vertices, triangles } = indexed(o.mesh, STL_UNITS[unit]);
    for (let i = 0; i < vertices.length; i += 3) x.push(`     <vertex x="${f32Plain(vertices[i]!)}" y="${f32Plain(vertices[i + 1]!)}" z="${f32Plain(vertices[i + 2]!)}"/>`);
    x.push("    </vertices>", "    <triangles>");
    for (let t = 0; t < triangles.length; t += 3) x.push(`     <triangle v1="${triangles[t]}" v2="${triangles[t + 1]}" v3="${triangles[t + 2]}"/>`);
    x.push("    </triangles>", "   </mesh>", "  </object>");
    counts.push(triangles.length / 3);
  });
  x.push(" </resources>", " <build>");
  objects.forEach((_, k) => x.push(`  <item objectid="${k + 2}"/>`));
  x.push(" </build>", "</model>", "");
  return { xml: x.join("\n"), triangles: counts, warnings };
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>
`;
const RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/${THREEMF_MODEL}" Id="rel0" Type="${MODEL_REL}"/>
</Relationships>
`;

/** A 3MF package of `objects` in `unit` (one object and one build item per body) with model `metadata` (modelXml), how
 *  many triangles each object holds, and modelXml's warnings. Refused (an Error) for no objects, as upstream's write_3mf
 *  is. */
export function write3mf(objects: readonly MeshObject[], unit: StlUnit = "mm", metadata: readonly (readonly [string, string])[] = []): { bytes: Uint8Array; triangles: number[]; warnings: string[] } {
  if (!objects.length) throw new Error("3MF: no bodies to write");
  const { xml, triangles, warnings } = modelXml(objects, unit, metadata);
  const text = new TextEncoder();
  // The zip's earliest time (upstream zip::DateTime::default()), read in local time as fflate writes it.
  const mtime = new Date(1980, 0, 1);
  const bytes = zipSync(
    { "[Content_Types].xml": text.encode(CONTENT_TYPES), "_rels/.rels": text.encode(RELS), [THREEMF_MODEL]: text.encode(xml) },
    { level: 6, mtime },
  );
  return { bytes, triangles, warnings };
}
