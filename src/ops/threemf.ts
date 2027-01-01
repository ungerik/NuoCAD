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
// its body's component's, else the design's; owner, 2026-12-20).
// Colours (extensions plan AP2; upstream model_xml_parts_as and io mesh_object at b01cd9515700): when any body has a look,
// base material group 1 holds each object's colour (its look, or 0.7 grey when only its faces have one) and then one
// entry per face with a look of its own, `#RRGGBB` with `AA` = opacity·255 added when see-through; a coloured object
// carries `pid="1" pindex`, and the triangles of a face with a look `pid="1" p1`. Not written: the package thumbnail
// (upstream renders the design; the core has no renderer) and face tags (`3mf-tagged`). Objects that belong together
// (`objects: component`; upstream model_xml_parts at ca999a7d371d45aae4e5380d6d927442a1d949fd) are the components of one
// object, which is built once in their place. The metadata texts and the names are cleaned (src/ops/unicode.ts) and escaped so they read back as written,
// and the export warns about what it changed (xmlText says how this differs from upstream's esc).

import { zipSync } from "fflate";
import { STL_UNITS, type StlMesh, type StlUnit } from "./stl.js";
import { cleanNote, cleanText } from "./unicode.js";

/** The 3MF core specification's name for each unit an export may be written in (ST_Unit). */
export const THREEMF_UNITS: Readonly<Record<StlUnit, string>> = { mm: "millimeter", cm: "centimeter", m: "meter", in: "inch", ft: "foot" };

const CORE_NS = "http://schemas.microsoft.com/3dmanufacturing/core/2015/02";
const MODEL_REL = "http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel";
export const THREEMF_MODEL = "3D/3dmodel.model";

/** A colour as a 3MF base material takes it: `#rrggbb` and an opacity from 0 (clear) to 1. */
export interface MeshLook {
  readonly color: string;
  readonly opacity: number;
}

/** A body as a 3MF object: its name, its welded triangles in mm and the part number it is written with (none: left
 *  out); its look (absent: none of its own), the looks of its faces that have one, and each triangle's entry in
 *  `looks` + 1 (0: the object's own; absent: none). */
export interface MeshObject {
  readonly name: string;
  readonly mesh: StlMesh;
  readonly partnumber?: string | null;
  readonly look?: MeshLook | null;
  readonly looks?: readonly MeshLook[];
  readonly triLooks?: ArrayLike<number>;
}

/** Objects of a file that belong together, by their places in its list: one object with these as its parts. */
export interface MeshPart {
  readonly name: string;
  readonly members: readonly number[];
}

/** No look of its own, of a face or see-through (upstream MeshObject::plain). */
function plain(o: MeshObject): boolean {
  return !o.look && !o.looks?.length;
}

/** A look as a base material's displaycolor (upstream's `display`): `#RRGGBB`, with `AA` when see-through. */
export function displayColor(l: MeshLook): string {
  const rgb = l.color.slice(1, 7).toUpperCase();
  const t = 1 - Math.min(1, Math.max(0, l.opacity));
  return t > 0 ? `#${rgb}${Math.round((1 - t) * 255).toString(16).toUpperCase().padStart(2, "0")}` : `#${rgb}`;
}

/** Upstream's colour for an object whose faces alone have looks: 0.7 grey. */
const NO_LOOK: MeshLook = { color: "#b3b3b3", opacity: 1 };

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
export function indexed(m: StlMesh, mmPerUnit: number, triLooks?: ArrayLike<number>): { vertices: number[]; triangles: number[]; looks: number[] } {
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
  const looks: number[] = [];
  for (let t = 0; t + 2 < m.indices.length; t += 3) {
    const a = remap[m.indices[t]!], b = remap[m.indices[t + 1]!], c = remap[m.indices[t + 2]!];
    if (a === undefined || b === undefined || c === undefined || a === b || b === c || c === a) continue;
    triangles.push(a, b, c);
    looks.push(triLooks?.[t / 3] ?? 0);
  }
  return { vertices, triangles, looks };
}

/** The model part's XML for `objects` in `unit` with model `metadata` after `Application` (3MF metadata names and their
 *  text, upstream model_xml_with), how many triangles each object holds as written, and what cleanText changed in the
 *  metadata texts and the names (one warning a text). */
export function modelXml(objects: readonly MeshObject[], unit: StlUnit = "mm", metadata: readonly (readonly [string, string])[] = [], parts: readonly MeshPart[] = []): { xml: string; triangles: number[]; warnings: string[] } {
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
  const names = objects.map((o, k) => clean((t) => `the name of object ${k + 2} (${JSON.stringify([...t].slice(0, 60).join(""))})`, o.name));
  // Base material group 1: each object's own colour, then its faces' (upstream model_xml_parts_as).
  const colored = objects.some((o) => !plain(o));
  const first: number[] = [];
  if (colored) {
    x.push('  <basematerials id="1">');
    let n = 0;
    objects.forEach((o, k) => {
      first.push(n++);
      x.push(`   <base name="${xmlText(names[k]!, true)}" displaycolor="${displayColor(o.look ?? NO_LOOK)}"/>`);
      (o.looks ?? []).forEach((l, i) => {
        x.push(`   <base name="${xmlText(`${names[k]!} face ${i + 1}`, true)}" displaycolor="${displayColor(l)}"/>`);
        n++;
      });
    });
    x.push("  </basematerials>");
  }
  const counts: number[] = [];
  objects.forEach((o, k) => {
    const own = first[k] ?? 0;
    // An object with no colour of its own takes none, so it reads back as it was.
    const mat = colored && !plain(o) ? ` pid="1" pindex="${own}"` : "";
    const pn = o.partnumber ? clean((t) => `the part number of object ${k + 2} (${JSON.stringify([...t].slice(0, 60).join(""))})`, o.partnumber) : "";
    x.push(`  <object id="${k + 2}" type="model" name="${xmlText(names[k]!, true)}"${pn ? ` partnumber="${xmlText(pn, true)}"` : ""}${mat}>`, "   <mesh>", "    <vertices>");
    const { vertices, triangles, looks } = indexed(o.mesh, STL_UNITS[unit], o.triLooks);
    const faceLooks = o.looks?.length ?? 0;
    for (let i = 0; i < vertices.length; i += 3) x.push(`     <vertex x="${f32Plain(vertices[i]!)}" y="${f32Plain(vertices[i + 1]!)}" z="${f32Plain(vertices[i + 2]!)}"/>`);
    x.push("    </vertices>", "    <triangles>");
    for (let t = 0; t < triangles.length; t += 3) {
      const l = looks[t / 3]!;
      const p = colored && l > 0 && l <= faceLooks ? ` pid="1" p1="${own + l}"` : "";
      x.push(`     <triangle v1="${triangles[t]}" v2="${triangles[t + 1]}" v3="${triangles[t + 2]}"${p}/>`);
    }
    x.push("    </triangles>", "   </mesh>", "  </object>");
    counts.push(triangles.length / 3);
  });
  // A part after the objects it names, since a component refers back.
  parts.forEach((p, k) => {
    const id = objects.length + 2 + k, name = clean((t) => `the name of object ${id} (${JSON.stringify([...t].slice(0, 60).join(""))})`, p.name);
    x.push(`  <object id="${id}" type="model" name="${xmlText(name, true)}">`, "   <components>");
    for (const m of p.members) x.push(`    <component objectid="${m + 2}"/>`);
    x.push("   </components>", "  </object>");
  });
  x.push(" </resources>", " <build>");
  const inPart = new Set(parts.flatMap((p) => p.members));
  objects.forEach((_, k) => { if (!inPart.has(k)) x.push(`  <item objectid="${k + 2}"/>`); });
  parts.forEach((_, k) => x.push(`  <item objectid="${objects.length + 2 + k}"/>`));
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
export function write3mf(objects: readonly MeshObject[], unit: StlUnit = "mm", metadata: readonly (readonly [string, string])[] = [], parts: readonly MeshPart[] = []): { bytes: Uint8Array; triangles: number[]; warnings: string[] } {
  if (!objects.length) throw new Error("3MF: no bodies to write");
  const { xml, triangles, warnings } = modelXml(objects, unit, metadata, parts);
  const text = new TextEncoder();
  // The zip's earliest time (upstream zip::DateTime::default()), read in local time as fflate writes it.
  const mtime = new Date(1980, 0, 1);
  const bytes = zipSync(
    { "[Content_Types].xml": text.encode(CONTENT_TYPES), "_rels/.rels": text.encode(RELS), [THREEMF_MODEL]: text.encode(xml) },
    { level: 6, mtime },
  );
  return { bytes, triangles, warnings };
}
