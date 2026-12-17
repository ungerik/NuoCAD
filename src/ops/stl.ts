// STL files from print tessellations (file.save_mesh; upstream crates/io/src/lib.rs stl_binary and stl_ascii at
// 0d753a903ace19a2d8c0ddee6f98d845df70b223, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md):
// behaviour, not the Rust. Every body's triangles go into one solid; a triangle whose corners collapse at 32-bit float
// precision is left out, and the facet count in a binary file's header is the number written.
//
// Where NuoCAD differs: the coordinates are scaled to `units` (STL names no unit, so the unit is the caller's choice and
// is written into a binary file's header text), and an ASCII file prints each coordinate as the shortest decimal that
// reads back as the same 32-bit float, so the ASCII and the binary file of one export hold the same numbers (the print
// tessellation is 32-bit already; upstream prints its 64-bit mesh).

/** One body's welded triangles, as the print tessellation gives them: positions in mm, three indices per triangle. */
export interface StlMesh {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
}

/** The units an STL may be written in, with how many mm one of them is (upstream file.stl_to_step's units). */
export const STL_UNITS = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 } as const;
export type StlUnit = keyof typeof STL_UNITS;

/** A binary STL's size for `triangles` facets: an 80-byte header, a 4-byte count, 50 bytes per facet. */
export const binaryStlBytes = (triangles: number): number => 84 + 50 * triangles;

/** The facets of `meshes` at 32-bit precision, scaled by 1/`mmPerUnit`: each as its normal and three corners (12
 *  floats). A facet two of whose corners round to one point is left out. */
function facets(meshes: readonly StlMesh[], mmPerUnit: number): Float32Array {
  let n = 0;
  for (const m of meshes) n += Math.floor(m.indices.length / 3);
  const out = new Float32Array(n * 12);
  let o = 0;
  const k = 1 / mmPerUnit;
  for (const m of meshes) {
    const p = m.positions;
    const corner = (i: number, at: number) => {
      out[at] = p[3 * i]! * k;
      out[at + 1] = p[3 * i + 1]! * k;
      out[at + 2] = p[3 * i + 2]! * k;
    };
    for (let t = 0; t + 2 < m.indices.length; t += 3) {
      corner(m.indices[t]!, o + 3);
      corner(m.indices[t + 1]!, o + 6);
      corner(m.indices[t + 2]!, o + 9);
      const same = (a: number, b: number) => out[o + a] === out[o + b] && out[o + a + 1] === out[o + b + 1] && out[o + a + 2] === out[o + b + 2];
      if (same(3, 6) || same(6, 9) || same(9, 3)) continue;
      // The normal from the corners as written (upstream: (b - a) × (c - a), normalised, zero when it has no length).
      const ux = out[o + 6]! - out[o + 3]!, uy = out[o + 7]! - out[o + 4]!, uz = out[o + 8]! - out[o + 5]!;
      const vx = out[o + 9]! - out[o + 3]!, vy = out[o + 10]! - out[o + 4]!, vz = out[o + 11]! - out[o + 5]!;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      out[o] = len > 0 ? nx / len : 0;
      out[o + 1] = len > 0 ? ny / len : 0;
      out[o + 2] = len > 0 ? nz / len : 0;
      o += 12;
    }
  }
  return out.subarray(0, o);
}

/** The header text a binary STL starts with: printable ASCII, at most 80 bytes, never starting with `solid` (a reader
 *  would take the file for ASCII). */
export function stlHeader(name: string, unit: StlUnit): string {
  const suffix = ` units=${unit}`;
  return `NuoCAD STL ${asciiWord(name).slice(0, 80 - "NuoCAD STL ".length - suffix.length)}${suffix}`;
}

/** `raw` as one printable ASCII word (upstream stl_ascii keeps the ASCII graphic characters), "_" when none is left. */
export function asciiWord(raw: string): string {
  const word = [...raw].filter((c) => c >= "!" && c <= "~").join("");
  return word || "_";
}

/** A binary STL of `meshes` in `unit` (one solid), and how many facets it holds. */
export function stlBinary(meshes: readonly StlMesh[], name: string, unit: StlUnit = "mm"): { bytes: Uint8Array; triangles: number } {
  const f = facets(meshes, STL_UNITS[unit]);
  const triangles = f.length / 12;
  const bytes = new Uint8Array(binaryStlBytes(triangles));
  const header = stlHeader(name, unit);
  for (let i = 0; i < 80; i++) bytes[i] = i < header.length ? header.charCodeAt(i) : 0x20;
  const v = new DataView(bytes.buffer);
  v.setUint32(80, triangles, true);
  for (let t = 0, at = 84; t < triangles; t++, at += 50) {
    for (let k = 0; k < 12; k++) v.setFloat32(at + 4 * k, f[12 * t + k]!, true);
    // The two attribute bytes stay 0.
  }
  return { bytes, triangles };
}

/** An ASCII STL of `meshes` in `unit` (one solid named `name`, as one ASCII word), and how many facets it holds. */
export function stlAscii(meshes: readonly StlMesh[], name: string, unit: StlUnit = "mm"): { text: string; triangles: number } {
  const f = facets(meshes, STL_UNITS[unit]);
  const word = asciiWord(name);
  const lines: string[] = [`solid ${word}`];
  const xyz = (i: number) => `${f32Text(f[i]!)} ${f32Text(f[i + 1]!)} ${f32Text(f[i + 2]!)}`;
  for (let i = 0; i < f.length; i += 12) {
    lines.push(`  facet normal ${xyz(i)}`, "    outer loop", `      vertex ${xyz(i + 3)}`, `      vertex ${xyz(i + 6)}`, `      vertex ${xyz(i + 9)}`, "    endloop", "  endfacet");
  }
  lines.push(`endsolid ${word}`, "");
  return { text: lines.join("\n"), triangles: f.length / 12 };
}

/** A 32-bit float as the shortest decimal that reads back as it, in upstream's exponent form (`{:e}`: `4e1`, `-1.5e-1`). */
export function f32Text(x: number): string {
  if (x === 0) return Object.is(x, -0) ? "-0e0" : "0e0";
  let digits = x.toExponential();
  for (let p = 1; p <= 9; p++) {
    const s = x.toExponential(p - 1);
    if (Math.fround(Number(s)) === x) {
      digits = s;
      break;
    }
  }
  return digits.replace("e+", "e");
}

/** Bytes as standard base64 (padded), in chunks so a large file is not one huge argument list. */
export function toBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    if (binary.length >= 0x300000) {
      // Flush on a multiple of 3 bytes so the pieces join into one valid base64 text.
      const cut = binary.length - (binary.length % 3);
      parts.push(btoa(binary.slice(0, cut)));
      binary = binary.slice(cut);
    }
  }
  parts.push(btoa(binary));
  return parts.join("");
}

/** Standard base64 back to bytes (the app decodes file.save_mesh's binary `data` with it). */
export function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
