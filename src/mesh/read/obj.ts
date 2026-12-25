// Wavefront OBJ (upstream crates/io/src/obj.rs read_obj, at b01cd9515700, MIT OR Apache-2.0, taken under MIT; see
// NOTICE and ATTRIBUTION.md): `v` points and `f` polygons, split into triangle fans, or for a concave one into triangles
// inside its outline (polygon.ts); `o` starts an object (a body), and
// `g` does too while no `o` has named one. An object with no faces yet takes a new name instead of starting another.
// The name is the rest of the line, a `#` in it included, control characters as spaces. Indices count from 1, a
// negative one back from the last point read. A data line that ends in a backslash goes on in the next one (upstream
// #35807). A line that cannot be read is left out and counted in a warning, and so are the elements that are no faces:
// lines, points and free-form curves and surfaces (upstream #34876).
//
// Not ported: normals and smoothing groups (`vn`, `s`) and the fan diagonals, which only shade (NuoCAD shades a mesh
// by its creases, src/mesh/display.ts).

import { beyondAFan } from "./polygon.js";
import { MAX_FILE_POINTS, MAX_FILE_TRIANGLES, MESH_READING, MeshReadError, type FileMesh } from "./types.js";

function index(token: string, len: number): number | null {
  if (!/^-?\d+$/.test(token)) return null;
  const value = Number(token);
  const i = value < 0 ? len + value : value - 1;
  return i >= 0 && i < len ? i : null;
}

/** The file's lines, a data line (a vertex, normal, texture coordinate or element) that ends in a backslash joined with
 *  the lines it continues on, one space where each backslash was. A backslash in a comment continues nothing, and a name
 *  may end in one. */
function* linesOf(text: string, joined: boolean): Generator<string> {
  const bare = (line: string) => (line.split("#")[0] ?? "").trimEnd();
  let open: string | null = null;
  for (const raw of text.split(/\r?\n|\r/)) {
    if (!joined) {
      yield raw;
      continue;
    }
    if (open === null && !raw.includes("\\")) {
      yield raw;
      continue;
    }
    const line = bare(raw);
    const goesOn = line.endsWith("\\") && (open !== null || /^\s*(?:v|vn|vt|vp|f|l|p)\s/u.test(line));
    if (goesOn) open = `${open ?? ""}${line.slice(0, -1)} `;
    else if (open !== null) {
      yield open + line;
      open = null;
    } else yield raw;
  }
  if (open !== null) yield open;
}

export function readObj(bytes: Uint8Array, defaultName: string, reading = MESH_READING): { meshes: FileMesh[]; warnings: string[] } {
  const text = new TextDecoder().decode(bytes);
  const points: number[] = [];
  const objects: { name: string; polygons: { corners: number[]; split: [number, number, number][] | null }[] }[] = [{ name: defaultName, polygons: [] }];
  let bad = 0, triangles = 0, namedByO = false, faces = 0;
  // The elements that are no faces.
  let polylines = 0, dots = 0, freeForm = 0;
  const at3 = (v: number) => [points[3 * v]!, points[3 * v + 1]!, points[3 * v + 2]!] as const;
  for (const raw of linesOf(text, reading >= 2)) {
    const line = (raw.split("#")[0] ?? "").trim();
    const words = line.split(/\s+/);
    switch (words[0]) {
      case "v": {
        const c = words.slice(1, 4).map(Number);
        if (c.length === 3 && c.every((x) => Number.isFinite(x))) points.push(c[0]!, c[1]!, c[2]!);
        else {
          // Keep the numbering: later faces count points by position.
          points.push(NaN, NaN, NaN);
          bad++;
        }
        if (points.length / 3 > MAX_FILE_POINTS) throw new MeshReadError(`OBJ with more than ${MAX_FILE_POINTS} vertices`);
        break;
      }
      case "o":
      case "g": {
        const isO = words[0] === "o";
        const m = /^\s*[og]\s(.*)$/s.exec(raw);
        const name = m ? m[1]!.replace(/\p{Cc}/gu, " ").trim() : "";
        if (!name || (!isO && namedByO)) break;
        namedByO ||= isO;
        const last = objects[objects.length - 1]!;
        if (!last.polygons.length) last.name = name;
        else objects.push({ name, polygons: [] });
        break;
      }
      case "f": {
        faces++;
        const corners = words.slice(1).map((tok) => index(tok.split("/")[0] ?? "", points.length / 3));
        if (corners.length >= 3 && corners.every((c) => c !== null && Number.isFinite(points[3 * c]!))) {
          triangles += corners.length - 2;
          if (triangles > MAX_FILE_TRIANGLES) throw new MeshReadError(`OBJ with more than ${MAX_FILE_TRIANGLES} triangles`);
          const split = reading >= 2 && corners.length > 3 ? beyondAFan((corners as number[]).map(at3)) : null;
          objects[objects.length - 1]!.polygons.push({ corners: corners as number[], split });
        } else bad++;
        break;
      }
      case "l":
        polylines++;
        break;
      case "p":
        dots++;
        break;
      case "curv":
      case "curv2":
      case "surf":
        freeForm++;
        break;
    }
  }
  const warnings = bad ? [`${bad} vertex or face line(s) could not be read and were left out`] : [];
  for (const [count, what] of [[polylines, "line (l)"], [dots, "point (p)"], [freeForm, "free-form curve or surface (curv, curv2, surf)"]] as const) {
    if (count) warnings.push(`${count} ${what} element(s) are not faces and were left out`);
  }
  const meshes: FileMesh[] = [];
  for (const o of objects) {
    if (!o.polygons.length) continue;
    // Each object keeps only its own points.
    const local = new Map<number, number>();
    const pos: number[] = [];
    const tri: number[] = [];
    const at = (v: number) => {
      let w = local.get(v);
      if (w === undefined) {
        local.set(v, (w = pos.length / 3));
        pos.push(points[3 * v]!, points[3 * v + 1]!, points[3 * v + 2]!);
      }
      return w;
    };
    for (const { corners: p, split } of o.polygons) {
      if (split) for (const t of split) for (const k of t) tri.push(at(p[k]!));
      else for (let k = 1; k + 1 < p.length; k++) tri.push(at(p[0]!), at(p[k]!), at(p[k + 1]!));
    }
    meshes.push({ name: o.name, positions: Float64Array.from(pos), triangles: Uint32Array.from(tri) });
  }
  if (!meshes.length) {
    // Faces that were all left out are not a file without faces: say what was wrong with them.
    throw new MeshReadError(faces && bad
      ? `OBJ has no usable faces: ${bad} vertex or face line(s) could not be read (a coordinate is not a finite number, or a face has fewer than three corners or names a vertex the file does not have)`
      : "OBJ has no faces");
  }
  return { meshes, warnings };
}
