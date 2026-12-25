// PLY with faces (upstream crates/io/src/ply.rs read_ply_mesh, at b01cd9515700, MIT OR Apache-2.0, taken under MIT;
// see NOTICE and ATTRIBUTION.md): ASCII or binary in either byte order; the `vertex` element's x, y and z, and the
// `face` element's index list (`vertex_indices` or `vertex_index`), each face split into a triangle fan, or a
// concave one into triangles inside its outline (polygon.ts, upstream #37681). Colours,
// normals and every other element are read past and left out. A PLY without faces is a point cloud, which
// file.insert_mesh refuses.

import { beyondAFan } from "./polygon.js";
import { MAX_FILE_POINTS, MAX_FILE_TRIANGLES, MESH_READING, MeshReadError, type FileMesh } from "./types.js";

type Scalar = "int8" | "uint8" | "int16" | "uint16" | "int32" | "uint32" | "float32" | "float64";

const SCALARS: Record<string, Scalar> = {
  char: "int8", int8: "int8", uchar: "uint8", uint8: "uint8", short: "int16", int16: "int16", ushort: "uint16",
  uint16: "uint16", int: "int32", int32: "int32", uint: "uint32", uint32: "uint32", float: "float32",
  float32: "float32", double: "float64", float64: "float64",
};
const SIZE: Record<Scalar, number> = { int8: 1, uint8: 1, int16: 2, uint16: 2, int32: 4, uint32: 4, float32: 4, float64: 8 };

interface Property {
  readonly name: string;
  readonly type: Scalar;
  /** The count's type, for a list property. */
  readonly count?: Scalar;
}

interface Element {
  readonly name: string;
  readonly size: number;
  readonly properties: Property[];
}

export function isPly(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x70 && bytes[1] === 0x6c && bytes[2] === 0x79 && (bytes[3] === 0x0a || bytes[3] === 0x0d);
}

export function readPly(bytes: Uint8Array, name: string, reading = MESH_READING): FileMesh {
  // The header is ASCII and ends at the line "end_header".
  const headText = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(bytes.length, 64 * 1024)));
  const end = /end_header(?:\r\n|\r|\n)/.exec(headText);
  if (!isPly(bytes) || !end) throw new MeshReadError("not a PLY file: no `ply` header ending in end_header");
  const bodyStart = end.index + end[0].length;
  let format = "";
  const elements: Element[] = [];
  for (const line of headText.slice(0, end.index).split(/\r\n|\r|\n/)) {
    const w = line.trim().split(/\s+/);
    if (w[0] === "format") format = w[1] ?? "";
    else if (w[0] === "element") {
      const size = Number(w[2]);
      if (!Number.isSafeInteger(size) || size < 0) throw new MeshReadError(`PLY element ${w[1]} has no count`);
      elements.push({ name: w[1] ?? "", size, properties: [] });
    } else if (w[0] === "property") {
      const el = elements[elements.length - 1];
      if (!el) throw new MeshReadError("PLY property before any element");
      if (w[1] === "list") {
        const count = SCALARS[w[2] ?? ""], type = SCALARS[w[3] ?? ""];
        if (!count || !type) throw new MeshReadError(`PLY list property ${w[4]} has an unknown type`);
        el.properties.push({ name: w[4] ?? "", type, count });
      } else {
        const type = SCALARS[w[1] ?? ""];
        if (!type) throw new MeshReadError(`PLY property ${w[2]} has the unknown type ${w[1]}`);
        el.properties.push({ name: w[2] ?? "", type });
      }
    }
  }
  if (format !== "ascii" && format !== "binary_little_endian" && format !== "binary_big_endian") {
    throw new MeshReadError(`PLY format ${format || "(none)"} is not ascii, binary_little_endian or binary_big_endian`);
  }
  const vertexEl = elements.find((e) => e.name === "vertex");
  const faceEl = elements.find((e) => e.name === "face");
  if (!vertexEl) throw new MeshReadError("the PLY file has no vertex element");
  if (!faceEl || !faceEl.size) throw new MeshReadError("the PLY file has no faces: it is a point cloud, not a mesh");
  if (vertexEl.size > MAX_FILE_POINTS) throw new MeshReadError(`PLY with more than ${MAX_FILE_POINTS} vertices`);
  const xyz = ["x", "y", "z"].map((a) => vertexEl.properties.findIndex((p) => p.name === a && !p.count));
  if (xyz.some((i) => i < 0)) throw new MeshReadError("the PLY vertex element has no x, y and z");
  const listAt = faceEl.properties.findIndex((p) => (p.name === "vertex_indices" || p.name === "vertex_index") && p.count);
  if (listAt < 0) throw new MeshReadError("the PLY face element has no vertex_indices list");

  const positions = new Float64Array(3 * vertexEl.size);
  const triangles: number[] = [];
  // Each face of more than three corners: where its fan starts, and its corners. The faces may come before the vertices,
  // so concave ones are split once both are read.
  const fans: { at: number; corners: number[] }[] = [];
  const addFace = (corners: number[]) => {
    if (corners.length < 3 || corners.some((c) => !Number.isInteger(c) || c < 0 || c >= vertexEl.size)) throw new MeshReadError("a PLY face names a vertex the file does not have");
    if (reading >= 2 && corners.length > 3) fans.push({ at: triangles.length, corners });
    for (let k = 1; k + 1 < corners.length; k++) triangles.push(corners[0]!, corners[k]!, corners[k + 1]!);
    if (triangles.length / 3 > MAX_FILE_TRIANGLES) throw new MeshReadError(`PLY with more than ${MAX_FILE_TRIANGLES} triangles`);
  };

  if (format === "ascii") {
    const text = new TextDecoder().decode(bytes.subarray(bodyStart));
    const tokens = text.split(/\s+/).filter((t) => t.length);
    let at = 0;
    const next = (): number => {
      if (at >= tokens.length) throw new MeshReadError("the PLY file ends early");
      return Number(tokens[at++]);
    };
    for (const el of elements) {
      // An element without properties holds no bytes: its count alone could ask for any number of empty loops.
      if (!el.properties.length) continue;
      for (let i = 0; i < el.size; i++) {
        for (let k = 0; k < el.properties.length; k++) {
          const p = el.properties[k]!;
          if (p.count) {
            const n = next();
            if (!Number.isSafeInteger(n) || n < 0) throw new MeshReadError(`a PLY list has the length ${n}`);
            const list: number[] = [];
            for (let j = 0; j < n; j++) list.push(next());
            if (el === faceEl && k === listAt) addFace(list);
          } else {
            const v = next();
            if (el === vertexEl) {
              const axis = xyz.indexOf(k);
              if (axis >= 0) positions[3 * i + axis] = v;
            }
          }
        }
      }
    }
  } else {
    const little = format === "binary_little_endian";
    const view = new DataView(bytes.buffer, bytes.byteOffset + bodyStart, bytes.byteLength - bodyStart);
    let at = 0;
    const read = (t: Scalar): number => {
      if (at + SIZE[t] > view.byteLength) throw new MeshReadError("the PLY file ends early");
      let v: number;
      switch (t) {
        case "int8": v = view.getInt8(at); break;
        case "uint8": v = view.getUint8(at); break;
        case "int16": v = view.getInt16(at, little); break;
        case "uint16": v = view.getUint16(at, little); break;
        case "int32": v = view.getInt32(at, little); break;
        case "uint32": v = view.getUint32(at, little); break;
        case "float32": v = view.getFloat32(at, little); break;
        case "float64": v = view.getFloat64(at, little); break;
      }
      at += SIZE[t];
      return v;
    };
    for (const el of elements) {
      // An element without properties holds no bytes: its count alone could ask for any number of empty loops.
      if (!el.properties.length) continue;
      for (let i = 0; i < el.size; i++) {
        for (let k = 0; k < el.properties.length; k++) {
          const p = el.properties[k]!;
          if (p.count) {
            const n = read(p.count);
            // A negative or fractional length would move the cursor back or nowhere; past the end, the file ends early.
            if (!Number.isSafeInteger(n) || n < 0) throw new MeshReadError(`a PLY list has the length ${n}`);
            if (at + n * SIZE[p.type] > view.byteLength) throw new MeshReadError("the PLY file ends early");
            if (el === faceEl && k === listAt) {
              const list: number[] = [];
              for (let j = 0; j < n; j++) list.push(read(p.type));
              addFace(list);
            } else at += n * SIZE[p.type];
          } else {
            const v = read(p.type);
            if (el === vertexEl) {
              const axis = xyz.indexOf(k);
              if (axis >= 0) positions[3 * i + axis] = v;
            }
          }
        }
      }
    }
  }
  if (!positions.every((x) => Number.isFinite(x))) throw new MeshReadError("a PLY vertex has a coordinate that is not a finite number");
  for (const { at, corners } of fans) {
    const split = beyondAFan(corners.map((v) => [positions[3 * v]!, positions[3 * v + 1]!, positions[3 * v + 2]!]));
    split?.flat().forEach((k, i) => (triangles[at + i] = corners[k]!));
  }
  return { name, positions, triangles: Uint32Array.from(triangles) };
}
