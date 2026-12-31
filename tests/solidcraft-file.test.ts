// Reading a solidcraft design file (src/solidcraftImport/file.ts): told from NuoCAD's own files by its contents, its blobs
// checked against their names, and hostile or damaged files refused with a reason.

import fs from "node:fs";
import path from "node:path";
import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { isSolidcraftFile, meshOfBlob, plyOf, readSolidcraftFile } from "../src/solidcraftImport/file.js";
import { sha256Bytes } from "../src/util/sha256.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (f: string) => new Uint8Array(fs.readFileSync(path.join(ROOT, f)));
const DOC = { format: "solidcraft/102", name: "part", features: [], params: [] };
const zip = (files: Record<string, string | Uint8Array>) => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === "string" ? strToU8(v) : v])));
const HEAD = JSON.stringify({ format: "solidcraft-container/1" });

describe("a solidcraft design file", () => {
  it("is told by its contents, whatever its name", () => {
    expect(isSolidcraftFile(read("tests/fixtures/solidcraft/bracket.sc"))).toBe(true);
    expect(isSolidcraftFile(strToU8(JSON.stringify(DOC)))).toBe(true);
    expect(isSolidcraftFile(read("tests/sessions/plate.nuocad")), "a NuoCAD project is a zip too").toBe(false);
    expect(isSolidcraftFile(strToU8('{"kind":"header","features":[]}\n{"kind":"op"}'))).toBe(false);
    for (const other of ["", "solid cube", "[1, 2]", '{"features": 3, "format": "solidcraft/9"}', '{"features": [], "format": "other/1"}']) expect(isSolidcraftFile(strToU8(other)), other).toBe(false);
  });

  it("gives its document, its format and what solidcraft computed from that very document", () => {
    const r = readSolidcraftFile(read("tests/fixtures/solidcraft/bracket.sc"));
    if (!r.ok) throw new Error(r.what);
    expect(r.file.format).toBe(102);
    expect(r.file.document["name"]).toBe("bracket");
    expect(r.file.cache?.bodies).toEqual(["Bracket", "Block"]);
    expect([...r.file.cache!.planes.keys()]).toEqual([1, 4]);

    const cache = (document: string) => JSON.stringify({ document, model: { sketches: [], states: [{ bodies: [0] }], model_bodies: [{ name: "Old" }] } });
    const body = JSON.stringify(DOC), at = (document: string) => readSolidcraftFile(zip({ "container.json": HEAD, "document.json": body, "cache/model.json": cache(document) }));
    const own = at(sha256Bytes(strToU8(body))), stale = at("0".repeat(64));
    expect(own.ok && own.file.cache?.bodies).toEqual(["Old"]);
    expect(stale.ok && stale.file.cache, "computed from another state of the document").toBeNull();
  });

  it("hands out a blob only when its contents match its name", () => {
    const step = strToU8("ISO-10303-21;"), name = `blobs/${sha256Bytes(step)}.step`, bad = `blobs/${"a".repeat(64)}.step`;
    const r = readSolidcraftFile(zip({ "container.json": HEAD, "document.json": JSON.stringify(DOC), [name]: step, [bad]: step }));
    if (!r.ok) throw new Error(r.what);
    expect(r.file.blob(name)).toEqual(step);
    expect(r.file.blob(bad)).toEqual({ what: expect.stringContaining("damaged") });
    expect(r.file.blob("../../etc/passwd")).toEqual({ what: expect.stringContaining("names no file") });
    expect(r.file.blob(`blobs/${"b".repeat(64)}.step`)).toEqual({ what: expect.stringContaining("holds no") });
  });

  it("is no NuoCAD project that keeps files called as solidcraft's are", () => {
    const project = unzipSync(read("tests/sessions/plate.nuocad"));
    expect(isSolidcraftFile(zipSync({ ...project, "document.json": strToU8(JSON.stringify(DOC)), "container.json": strToU8(HEAD) }))).toBe(false);
  });

  it("is refused when the part that says its version is damaged", () => {
    const bytes = zipSync({ "container.json": [strToU8(HEAD), { level: 0 }], "document.json": strToU8(JSON.stringify(DOC)) });
    const at = new TextDecoder("latin1").decode(bytes).indexOf("container/1");
    bytes[at] = 0x58;
    expect(readSolidcraftFile(bytes)).toEqual({ ok: false, what: expect.stringContaining("container.json") });
  });

  it("takes no list of bodies longer than the bodies it holds", () => {
    const document = JSON.stringify(DOC);
    const bodies = (of: unknown) => {
      const r = readSolidcraftFile(zip({ "container.json": HEAD, "document.json": document, "cache/model.json": JSON.stringify({ document: sha256Bytes(strToU8(document)), model: { sketches: [], states: [{ bodies: of }], model_bodies: [{ name: "A" }, { name: "B" }] } }) }));
      return r.ok && r.file.cache!.bodies;
    };
    expect(bodies([[0, 2]])).toEqual(["A", "B"]);
    for (const wrong of [[[0, 1e12]], [[0, 2], [0, 2]], [[5, 1]], ["x"], [[0, -1], 7]]) expect(bodies(wrong), JSON.stringify(wrong)).toBeNull();
  });

  it("refuses what is no design, saying why", () => {
    const refused = (bytes: Uint8Array) => {
      const r = readSolidcraftFile(bytes);
      return r.ok ? "read" : r.what;
    };
    expect(refused(strToU8("not json"))).toContain("no solidcraft design");
    expect(refused(zip({ "container.json": HEAD }))).toContain("document.json");
    expect(refused(zip({ "container.json": HEAD, "document.json": "[]" }))).toContain("not a solidcraft design document");
    expect(refused(read("tests/fixtures/solidcraft/bracket.sc").subarray(0, 20_000)), "cut off").not.toBe("read");
  });

  it("reads a mesh blob and writes it as PLY with every coordinate", () => {
    const mesh = new Uint8Array(24 + 9 * 8 + 3 * 4), v = new DataView(mesh.buffer);
    mesh.set(strToU8("SCMESH01"));
    v.setBigUint64(8, 9n, true);
    v.setBigUint64(16, 3n, true);
    [0, 0, 0, 1 / 3, 0, 0, 0, 2, 0].forEach((x, i) => v.setFloat64(24 + i * 8, x, true));
    [0, 1, 2].forEach((x, i) => v.setUint32(24 + 72 + i * 4, x, true));
    const m = meshOfBlob(mesh)!;
    expect(new TextDecoder().decode(plyOf(m.positions, m.triangles))).toContain(`\n${1 / 3} 0 0\n0 2 0\n3 0 1 2\n`);
    v.setUint32(24 + 72, 7, true);
    expect(meshOfBlob(mesh), "a triangle of a point that is not there").toBeNull();
    expect(meshOfBlob(mesh.subarray(0, 50))).toBeNull();
  });
});
