// STL, binary or ASCII (upstream crates/io/src/lib.rs read_stl, at b01cd9515700, MIT OR Apache-2.0, taken under MIT;
// see NOTICE and ATTRIBUTION.md): binary when the file's size matches the triangle count in its header (some binary
// files start with "solid" too), ASCII when the text starts with "solid" and has a line that starts with "facet", in
// any case, saved as UTF-8 or as UTF-16 with its byte order mark (upstream #35808). Facet normals are ignored: the
// winding gives the orientation. A triangle with a coordinate that is not finite or at 1e9 or past is left out, and so is
// an ASCII facet that is not three vertices or is never ended; a warning counts them (upstream #34817). Every triangle has
// its own three points; the import welds them.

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

/** The text of a file, read as UTF-16 when it starts with that byte order mark (Notepad's "Unicode", a PowerShell
 *  redirect), else as UTF-8. */
function decode(bytes: Uint8Array): string {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null;
  return new TextDecoder(utf16 ?? "utf-8").decode(bytes);
}

/** Only a line that starts with `facet` makes a file text: a binary header may say `solid facet`. */
export function isAsciiStl(bytes: Uint8Array): boolean {
  if (isBinaryStl(bytes)) return false;
  if (!/^\s*solid/iu.test(decode(bytes.subarray(0, Math.min(bytes.length, 512))))) return false;
  return /(?:^|[\n\r])[ \t\f\v]*facet(?:\s|$)/iu.test(decode(bytes));
}

const ok = (x: number) => Number.isFinite(x) && Math.abs(x) < 1e9;

export function readStl(bytes: Uint8Array, name: string): { mesh: FileMesh; warnings: string[] } {
  let positions: Float64Array;
  // Triangles read but unusable, and those a binary header counts that the file ends before.
  let unusable = 0, missing = 0;
  if (isAsciiStl(bytes)) {
    const points: number[] = [];
    const text = decode(bytes);
    let corner: number[] = [];
    // A facet has started and its `endfacet` has not come, whether or not its vertices could be read.
    let open = false;
    for (const line of text.split(/\r?\n|\r/)) {
      const words = line.trim().split(/\s+/);
      const keyword = words[0]!.toLowerCase();
      if (keyword === "vertex") {
        const v = words.slice(1).map(Number).filter((x) => !Number.isNaN(x));
        // Rust's f32 parse: the text rounds to a float32.
        if (v.length === 3) corner.push(Math.fround(v[0]!), Math.fround(v[1]!), Math.fround(v[2]!));
      } else if (keyword === "facet") {
        // One that starts again before it ended is left out; its vertices stay in `corner`, so the facet that follows is
        // left out with it.
        if (open) unusable++;
        open = true;
      } else if (keyword === "endfacet") {
        // Each facet takes exactly its three vertices (a bad vertex drops the facet).
        if (corner.length === 9 && corner.every(ok)) points.push(...corner);
        else unusable++;
        corner = [];
        open = false;
        if (points.length / 9 > MAX_FILE_TRIANGLES) throw new MeshReadError(`STL with more than ${MAX_FILE_TRIANGLES} triangles`);
      }
    }
    // The file ends inside a facet.
    if (open) unusable++;
    positions = Float64Array.from(points);
  } else {
    if (bytes.length < 84) throw new MeshReadError(`the file is ${bytes.length} byte(s), too short for an STL: a binary STL has an 84 byte header, and an ASCII one starts with \`solid\` and holds \`facet\` lines`);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let n = view.getUint32(80, true);
    // A wrong count in the header (some writers leave 0): use the triangles that are there.
    const room = Math.floor((bytes.length - 84) / 50);
    missing = Math.max(0, n - room);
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
      else unusable++;
    }
    positions = out.slice(0, 9 * kept);
  }
  const triangles = new Uint32Array(positions.length / 3).map((_, i) => i);
  const warnings: string[] = [];
  if (unusable) warnings.push(`${unusable} STL triangle(s) were left out: a coordinate is missing, not a number or out of range, or the facet is not three vertices or is never ended`);
  if (missing) warnings.push(`the STL ends early: its header counts ${missing} more triangle(s) than the file holds, and they are missing`);
  return { mesh: { name, positions, triangles }, warnings };
}
