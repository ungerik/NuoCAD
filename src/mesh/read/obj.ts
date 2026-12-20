// Wavefront OBJ (upstream crates/io/src/obj.rs read_obj, at b01cd9515700, MIT OR Apache-2.0, taken under MIT; see
// NOTICE and ATTRIBUTION.md): `v` points and `f` polygons, split into triangle fans; `o` starts an object (a body), and
// `g` does too while no `o` has named one. An object with no faces yet takes a new name instead of starting another.
// The name is the rest of the line, a `#` in it included, control characters as spaces. Indices count from 1, a
// negative one back from the last point read. A line that cannot be read is left out and counted in a warning.
//
// Not ported: normals and smoothing groups (`vn`, `s`) and the fan diagonals, which only shade (NuoCAD shades a mesh
// by its creases, src/mesh/display.ts).

import { MAX_FILE_POINTS, MAX_FILE_TRIANGLES, MeshReadError, type FileMesh } from "./types.js";

function index(token: string, len: number): number | null {
  if (!/^-?\d+$/.test(token)) return null;
  const value = Number(token);
  const i = value < 0 ? len + value : value - 1;
  return i >= 0 && i < len ? i : null;
}

export function readObj(bytes: Uint8Array, defaultName: string): { meshes: FileMesh[]; warnings: string[] } {
  const text = new TextDecoder().decode(bytes);
  const points: number[] = [];
  const objects: { name: string; polygons: number[][] }[] = [{ name: defaultName, polygons: [] }];
  let bad = 0, triangles = 0, namedByO = false;
  for (const raw of text.split(/\r?\n|\r/)) {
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
        const corners = words.slice(1).map((tok) => index(tok.split("/")[0] ?? "", points.length / 3));
        if (corners.length >= 3 && corners.every((c) => c !== null && Number.isFinite(points[3 * c]!))) {
          triangles += corners.length - 2;
          if (triangles > MAX_FILE_TRIANGLES) throw new MeshReadError(`OBJ with more than ${MAX_FILE_TRIANGLES} triangles`);
          objects[objects.length - 1]!.polygons.push(corners as number[]);
        } else bad++;
        break;
      }
    }
  }
  const warnings = bad ? [`${bad} vertex or face line(s) could not be read and were left out`] : [];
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
    for (const p of o.polygons) for (let k = 1; k + 1 < p.length; k++) tri.push(at(p[0]!), at(p[k]!), at(p[k + 1]!));
    meshes.push({ name: o.name, positions: Float64Array.from(pos), triangles: Uint32Array.from(tri) });
  }
  return { meshes, warnings };
}
