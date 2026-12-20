// STL, binary or ASCII (upstream crates/io/src/lib.rs read_stl, at b01cd9515700, MIT OR Apache-2.0, taken under MIT;
// see NOTICE and ATTRIBUTION.md): binary when the file's size matches the triangle count in its header (some binary
// files start with "solid" too), ASCII when the text starts with "solid" and has facets. Facet normals are ignored: the
// winding gives the orientation. A triangle with a coordinate that is not finite or at 1e9 or past is left out. Every
// triangle has its own three points; the import welds them.

import { MAX_FILE_TRIANGLES, MeshReadError, type FileMesh } from "./types.js";

export function isBinaryStl(bytes: Uint8Array): boolean {
  if (bytes.length < 84) return false;
  const n = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true);
  return bytes.length === 84 + n * 50;
}

/** A binary STL whose header leaves the triangle count 0 (as some writers do; readStl counts the triangles there) and
 *  whose size is a whole number of triangles: text has no zero bytes there, so no text file is taken for one. */
export function isBinaryStlWithoutCount(bytes: Uint8Array): boolean {
  if (bytes.length < 84 + 50 || (bytes.length - 84) % 50 !== 0) return false;
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true) === 0;
}

export function isAsciiStl(bytes: Uint8Array): boolean {
  if (isBinaryStl(bytes)) return false;
  const head = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 512)));
  if (!head.trimStart().startsWith("solid")) return false;
  return new TextDecoder().decode(bytes).includes("facet");
}

const ok = (x: number) => Number.isFinite(x) && Math.abs(x) < 1e9;

export function readStl(bytes: Uint8Array, name: string): FileMesh {
  let positions: Float64Array;
  if (isAsciiStl(bytes)) {
    const points: number[] = [];
    const text = new TextDecoder().decode(bytes);
    let corner: number[] = [];
    for (const line of text.split(/\r?\n|\r/)) {
      const words = line.trim().split(/\s+/);
      if (words[0] === "vertex") {
        const v = words.slice(1).map(Number).filter((x) => !Number.isNaN(x));
        // Rust's f32 parse: the text rounds to a float32.
        if (v.length === 3) corner.push(Math.fround(v[0]!), Math.fround(v[1]!), Math.fround(v[2]!));
      } else if (words[0] === "endfacet") {
        // Each facet takes exactly its three vertices (a bad vertex drops the facet).
        if (corner.length === 9 && corner.every(ok)) points.push(...corner);
        corner = [];
        if (points.length / 9 > MAX_FILE_TRIANGLES) throw new MeshReadError(`STL with more than ${MAX_FILE_TRIANGLES} triangles`);
      }
    }
    positions = Float64Array.from(points);
  } else {
    if (bytes.length < 84) throw new MeshReadError("short STL");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let n = view.getUint32(80, true);
    // A wrong count in the header (some writers leave 0): use the triangles that are there.
    const room = Math.floor((bytes.length - 84) / 50);
    if (n === 0 || n > room) n = room;
    if (n === 0) throw new MeshReadError("STL has no triangles");
    if (n > MAX_FILE_TRIANGLES) throw new MeshReadError(`STL with ${n} triangles (limit ${MAX_FILE_TRIANGLES})`);
    const out = new Float64Array(9 * n);
    let kept = 0;
    for (let i = 0; i < n; i++) {
      // The facet normal (the first 12 bytes) is ignored.
      const o = 84 + i * 50 + 12;
      let good = true;
      for (let k = 0; k < 9; k++) {
        const x = view.getFloat32(o + 4 * k, true);
        out[9 * kept + k] = x;
        good &&= ok(x);
      }
      if (good) kept++;
    }
    positions = out.slice(0, 9 * kept);
  }
  const triangles = new Uint32Array(positions.length / 3).map((_, i) => i);
  return { name, positions, triangles };
}
