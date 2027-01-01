// Wavefront OBJ files from print tessellations (file.save_mesh `format: obj`): NuoCAD's own writer of what upstream's
// file.export gives the format for. One `o` per object, its points each once at 32-bit precision, in the unit a comment at
// the top names, since OBJ itself has none. Colours would need a second file (`.mtl`) beside it: a 3MF or GLB holds them.

import { STL_UNITS, type StlUnit } from "./stl.js";
import { f32Plain, indexed, type MeshObject } from "./threemf.js";

export function writeObj(objects: readonly MeshObject[], unit: StlUnit = "mm"): { text: string; triangles: number[] } {
  const lines = ["# NuoCAD", `# unit: ${unit}, Z up`], triangles: number[] = [];
  let first = 1;
  for (const o of objects) {
    const m = indexed(o.mesh, STL_UNITS[unit]), v = m.vertices, t = m.triangles;
    lines.push(`o ${o.name.replace(/[\s\p{Cc}]+/gu, " ").trim() || "body"}`);
    for (let i = 0; i < v.length; i += 3) lines.push(`v ${f32Plain(v[i]!)} ${f32Plain(v[i + 1]!)} ${f32Plain(v[i + 2]!)}`);
    for (let i = 0; i < t.length; i += 3) lines.push(`f ${first + t[i]!} ${first + t[i + 1]!} ${first + t[i + 2]!}`);
    first += v.length / 3;
    triangles.push(t.length / 3);
  }
  return { text: `${lines.join("\n")}\n`, triangles };
}
