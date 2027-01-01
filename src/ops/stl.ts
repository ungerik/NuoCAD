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

/** ASCII STL with a `solid` block for each entry of `solids` (upstream's `solids: face`: one a face, which a flow mesher
 *  takes as a patch by its name), the names made one word each and different from each other. Blocks without a triangle
 *  are left out. */
export function stlAsciiSolids(solids: readonly { readonly name: string; readonly mesh: StlMesh }[], unit: StlUnit = "mm"): { text: string; triangles: number; names: (string | null)[] } {
  const taken = new Set<string>(), blocks: string[] = [];
  let triangles = 0;
  const names = solids.map(({ name, mesh }) => {
    const word = [...name].map((c) => (/[!-~]/.test(c) ? c : "_")).join("") || "_";
    let own = word;
    for (let k = 2; taken.has(own); k++) own = `${word}_${k}`;
    const block = stlAscii([mesh], own, unit);
    if (!block.triangles) return null;
    taken.add(own);
    triangles += block.triangles;
    blocks.push(block.text);
    return own;
  });
  return { text: blocks.join(""), triangles, names };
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

export { fromBase64, toBase64 } from "../util/base64.js";

/** float32Loss's reason for a mesh none of whose triangles is written. */
export const NOTHING_WRITTEN = "every triangle collapses";

/**
 * Why `mesh`, a closed print mesh, is no closed solid once written at 32-bit float precision scaled by 1/`mmPerUnit`
 * (as stlBinary, stlAscii and write3mf write it: each coordinate rounded, a triangle two of whose corners round to one
 * point left out), or null when it still is one. NuoCAD's own: upstream writes such a mesh without a word. A 32-bit
 * float keeps about 7 significant digits, so a body thinner than that resolves this far from the origin flattens: its
 * sides' triangles collapse and its faces meet. Two signs are checked, on the corners welded where they round to one
 * point: an edge the triangles left on it do not run both ways equally often (an open edge), and a connected part whose
 * volume is within what the rounding can change it by (|volume| <= area * the largest rounding of a corner): a part
 * flattened onto itself, which keeps its edges paired.
 */
export function float32Loss(mesh: StlMesh, mmPerUnit: number): string | null {
  const k = 1 / mmPerUnit;
  const p = mesh.positions;
  const ids = new Map<string, number>();
  const at = new Int32Array(Math.floor(p.length / 3));
  const q: number[] = [];
  for (let i = 0; i < at.length; i++) {
    const x = Math.fround(p[3 * i]! * k) + 0, y = Math.fround(p[3 * i + 1]! * k) + 0, z = Math.fround(p[3 * i + 2]! * k) + 0;
    const key = `${x},${y},${z}`;
    let id = ids.get(key);
    if (id === undefined) {
      ids.set(key, (id = ids.size));
      q.push(x, y, z);
    }
    at[i] = id;
  }
  const n = ids.size;
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  // Each edge's balance, keyed by its lower then higher corner: +1 for a triangle running it low to high, -1 the other way.
  const balance = new Map<number, number>();
  const tris: number[] = [];
  const idx = mesh.indices;
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = at[idx[t]!]!, b = at[idx[t + 1]!]!, c = at[idx[t + 2]!]!;
    if (a === b || b === c || c === a) continue;
    tris.push(a, b, c);
    for (const [u, v] of [[a, b], [b, c], [c, a]] as const) {
      const key = u < v ? u * n + v : v * n + u;
      balance.set(key, (balance.get(key) ?? 0) + (u < v ? 1 : -1));
    }
    parent[root(b)] = root(a);
    parent[root(c)] = root(a);
  }
  if (!tris.length) return NOTHING_WRITTEN;
  let open = 0;
  for (const s of balance.values()) if (s !== 0) open++;
  if (open) return `${open} edges are left open`;
  // Each connected part's volume (about its root corner, so far from the origin little cancels), area and largest
  // coordinate.
  const parts = new Map<number, { volume: number; area: number; reach: number }>();
  for (let t = 0; t < tris.length; t += 3) {
    const r = root(tris[t]!);
    let part = parts.get(r);
    if (!part) parts.set(r, (part = { volume: 0, area: 0, reach: 0 }));
    const o = 3 * r, i = 3 * tris[t]!, j = 3 * tris[t + 1]!, l = 3 * tris[t + 2]!;
    const ax = q[i]! - q[o]!, ay = q[i + 1]! - q[o + 1]!, az = q[i + 2]! - q[o + 2]!;
    const bx = q[j]! - q[o]!, by = q[j + 1]! - q[o + 1]!, bz = q[j + 2]! - q[o + 2]!;
    const cx = q[l]! - q[o]!, cy = q[l + 1]! - q[o + 1]!, cz = q[l + 2]! - q[o + 2]!;
    part.volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
    part.area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    for (const v of [i, j, l]) part.reach = Math.max(part.reach, Math.abs(q[v]!), Math.abs(q[v + 1]!), Math.abs(q[v + 2]!));
  }
  for (const part of parts.values()) {
    // Half a 32-bit float's step at the part's largest coordinate, along each axis: how far rounding moves a corner.
    const step = part.reach > 0 ? 2 ** (Math.floor(Math.log2(part.reach)) - 24) * Math.sqrt(3) : 0;
    if (Math.abs(part.volume) <= part.area * step) return "a part of it is thinner than a 32-bit float resolves this far from the origin, and flattens";
  }
  return null;
}
