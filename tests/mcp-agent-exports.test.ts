// Exports as an agent asks for them (docs/plans/2027-01-01-shared-agent-operations.md): what upstream's file.export,
// file.export_stl and file.export_3mf do, through file.save_mesh and file.export_step. Every file is read back.

import { expect, it } from "vitest";
import { readMeshFile, type MeshFormat } from "../src/mesh/import.js";
import { fromBase64 } from "../src/util/base64.js";
import { strFromU8, unzipSync } from "fflate";
import { agentClient, type AgentClient, type Said } from "./agent-client.js";

const bytesOf = (r: Said) => (r["encoding"] === "base64" ? fromBase64(r["data"]) : new TextEncoder().encode(r["data"]));
const modelOf = (r: Said) => strFromU8(unzipSync(bytesOf(r))["3D/3dmodel.model"]!);

/** The file's meshes: name, box and volume, in the file's own unit. */
function back(r: Said, format: MeshFormat) {
  return readMeshFile(bytesOf(r), format, "file").meshes.map((m) => {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity], p = m.positions, t = m.triangles;
    Array.from(p).forEach((x, i) => { min[i % 3] = Math.min(min[i % 3]!, x); max[i % 3] = Math.max(max[i % 3]!, x); });
    let six = 0;
    for (let i = 0; i < t.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((j) => [0, 1, 2].map((k) => p[3 * t[i + j]! + k]!)) as [number[], number[], number[]];
      six += a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!);
    }
    return { name: m.name, min, max, volume: six / 6 };
  });
}
const near = (got: number[], want: number[], digits = 4) => want.forEach((w, i) => expect(got[i]).toBeCloseTo(w, digits));
const box = async (a: AgentClient, name: string, corner: number[], size: number[], more: Said = {}) => (await a.run("solid.box", { corner, length: size[0], width: size[1], height: size[2], name, ...more }))["feature"] as string;

it("writes one design in every format, each of the same size and volume", async () => {
  const a = agentClient();
  await box(a, "Block", [0, 0, 0], [20, 10, 5]);
  const before = await a.log();
  for (const [params, format, k] of [[{}, "stl", 1], [{ ascii: true }, "stl", 1], [{ format: "3mf", units: "cm" }, "3mf", 0.1], [{ format: "obj" }, "obj", 1], [{ format: "obj", units: "in" }, "obj", 1 / 25.4], [{ format: "glb" }, "glb", 0.001]] as const) {
    const r = await a.read("file.save_mesh", params), [m] = back(r, format);
    expect(Math.abs(m!.volume), JSON.stringify(params)).toBeCloseTo(1000 * k ** 3, 7);
    expect(r["triangles"]).toBe(12);
    expect(r["bodies"][0].box).toEqual({ min: [0, 0, 0], max: [20, 10, 5] });
    // glTF has Y up: what is high in the design is high in the file.
    near(m!.max.map((x, i) => x - m!.min[i]!), (format === "glb" ? [20, 5, 10] : [20, 10, 5]).map((x) => x * k), 6);
  }
  expect((await a.read("file.save_mesh", { format: "glb" }))["units"]).toBe("m");
  expect((await a.read("file.export_step", {}))["data"]).toContain("PRODUCT('','Block'");
  expect((await a.unread("file.save_mesh", { format: "glb", units: "mm" }))["context"].pointer).toBe("/units");
  expect((await a.unread("file.save_mesh", { format: "usd" }))["context"].pointer).toBe("/format");
  expect(await a.log()).toBe(before);
});

it("writes the bodies named and no others, as fine as asked", async () => {
  const a = agentClient();
  await box(a, "Block", [0, 0, 0], [20, 10, 5]);
  await a.run("solid.cylinder", { diameter: 10, height: 10, base: [50, 0, 0], operation: "new", name: "Pin" });
  const only = await a.read("file.save_mesh", { format: "3mf", bodies: ["Pin"] });
  expect(back(only, "3mf").map((m) => m.name)).toEqual(["Pin"]);
  const full = Math.PI * 25 * 10, lack = async (p: Said) => full - back(await a.read("file.save_mesh", { bodies: ["Pin"], ...p }), "stl")[0]!.volume;
  const [coarse, standard, fine] = [await lack({ chord: 1 }), await lack({}), await lack({ quality: "finest" })];
  expect(fine).toBeGreaterThan(0);
  expect(standard).toBeGreaterThan(fine);
  expect(coarse).toBeGreaterThan(5 * standard);
  expect((await a.unread("file.save_mesh", { bodies: ["Pin", "Nothing"] }))["context"].pointer).toBe("/bodies/1");
});

it("lays an object on the face named, where it stood", async () => {
  const a = agentClient();
  const step = await box(a, "Block", [100, 0, 30], [20, 10, 5]);
  for (const [role, size] of [["+x", [5, 10, 20]], ["-y", [20, 5, 10]], ["+z", [20, 10, 5]], ["-z", [20, 10, 5]]] as const) {
    const r = await a.read("file.save_mesh", { lay_on: [{ step, role }] }), [m] = back(r, "stl");
    expect(m!.min[2], role).toBe(0);
    near(m!.max.map((x, i) => x - m!.min[i]!), [...size]);
    // Its middle stays over the same place of the bed, and it is not turned inside out.
    near([0, 1].map((i) => (m!.min[i]! + m!.max[i]!) / 2), [110, 5]);
    expect(m!.volume).toBeCloseTo(1000, 2);
    expect(r["bodies"][0]).toMatchObject({ laid: true, box: { min: [expect.any(Number), expect.any(Number), 0] } });
  }
  // Nothing stands on a round face.
  await a.run("solid.cylinder", { diameter: 10, height: 10, base: [0, 0, 0], operation: "new", name: "Pin" });
  const faces = (await a.read("model.faces", { body: "Pin" }))["faces"] as Said[], side = faces.find((f) => f["surface_type"] === "cylinder")!;
  expect((await a.unread("file.save_mesh", { lay_on: [side["face"]] }))["what"]).toMatch(/flat face/);
  expect((await a.unread("file.save_mesh", { bodies: ["Pin"], lay_on: [{ step, role: "+x" }] }))["context"].pointer).toBe("/lay_on/0");
  expect((await a.unread("file.save_mesh", { lay_on: [{ step, role: "+x" }, { step, role: "-x" }] }))["context"].pointer).toBe("/lay_on/1");
  // The design is where it was.
  expect((await a.measure("Block"))["bbox"].min[2]).toBeCloseTo(30);
});

it("lays down a face that leans", async () => {
  const a = agentClient();
  const step = await box(a, "Block", [0, 0, 0], [20, 10, 5]);
  await a.run("solid.chamfer", { edges: [{ step, role: "+x|+z" }], distance: 3 });
  const flat = (await a.read("model.faces", { body: "Block" }))["faces"] as Said[], lean = flat.find((f) => f["plane_normal"]?.[0] > 0.6 && f["plane_normal"]?.[0] < 0.8)!;
  const r = await a.read("file.save_mesh", { lay_on: [lean["face"]] }), [m] = back(r, "stl");
  expect(m!.min[2]).toBe(0);
  // The far lower edge of the block is the highest place now: (20 + 2) / √2 over the chamfer's plane.
  expect(m!.max[2]).toBeCloseTo((17 + 5) / Math.SQRT2, 3);
  expect(m!.volume).toBeCloseTo(1000 - 45, 2);
});

it("keeps the bodies of a component together as one object with parts", async () => {
  const a = agentClient();
  await a.run("component.create", { name: "Bracket" });
  const block = await box(a, "Block", [0, 0, 0], [20, 10, 5]);
  await box(a, "Bar", [0, 0, 8], [4, 10, 2], { operation: "new" });
  await a.run("component.create", { name: "Loose", parent: "root" });
  await box(a, "Cap", [60, 0, 0], [5, 5, 5]);
  const single = modelOf(await a.read("file.save_mesh", { format: "3mf" }));
  expect(single.match(/<item /g)).toHaveLength(3);
  const r = await a.read("file.save_mesh", { format: "3mf", objects: "component", lay_on: [{ step: block, role: "+x" }] }), xml = modelOf(r);
  expect(xml).toMatch(/<object id="5" type="model" name="Bracket:1">\s*<components>\s*<component objectid="2"\/>\s*<component objectid="3"\/>/);
  expect([...xml.matchAll(/<item objectid="(\d+)"/g)].map((m) => m[1])).toEqual(["4", "5"]);
  expect(r["bodies"].map((b: Said) => [b["name"], b["object"], b["laid"]])).toEqual([["Block", "Bracket:1", true], ["Bar", "Bracket:1", true], ["Cap", undefined, undefined]]);
  // They turned as one: Bar is still 3 mm from Block, along what was the height.
  const read = back(r, "3mf"), find = (n: string) => read.find((m) => m.name.includes(n))!;
  if (read.length === 3) {
    const [x, y] = [find("Block"), find("Bar")];
    expect(Math.max(y.min[0]! - x.max[0]!, x.min[0]! - y.max[0]!)).toBeCloseTo(3, 3);
    expect(x.min[2]).toBe(0);
  } else expect(Math.abs(read.reduce((s, m) => s + m.volume, 0))).toBeCloseTo(1000 + 80 + 125, 2);
  const bar = (await a.read("model.faces", { body: "Bar" }))["faces"][0]["face"];
  expect((await a.unread("file.save_mesh", { format: "3mf", objects: "component", lay_on: [{ step: block, role: "+x" }, bar] }))["what"]).toMatch(/one face for the object Bracket:1/);
  expect((await a.unread("file.save_mesh", { objects: "component" }))["context"].pointer).toBe("/objects");
  // The same tree in a GLB.
  const glb = bytesOf(await a.read("file.save_mesh", { format: "glb", objects: "component" })), view = new DataView(glb.buffer, glb.byteOffset);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + view.getUint32(12, true)))) as { nodes: { name: string; children?: number[] }[] };
  expect(json.nodes.map((n) => [n.name, n.children])).toEqual([["Design", [3, 4]], ["Block", undefined], ["Bar", undefined], ["Cap", undefined], ["Bracket:1", [1, 2]]]);
});

it("tells two components of one name apart, in a 3MF and a GLB", async () => {
  const a = agentClient();
  for (const x of [0, 50]) {
    await a.run("component.create", { name: "Plate", parent: "root" });
    await box(a, `Left ${x}`, [x, 0, 0], [10, 10, 5]);
    await box(a, `Right ${x}`, [x + 20, 0, 0], [10, 10, 5], { operation: "new" });
  }
  for (const format of ["3mf", "glb"]) {
    const r = await a.read("file.save_mesh", { format, objects: "component" }), of = (r["bodies"] as Said[]).map((b) => b["object"]);
    expect([of[0] === of[1], of[2] === of[3], new Set(of).size], format).toEqual([true, true, 2]);
  }
  const xml = modelOf(await a.read("file.save_mesh", { format: "3mf", objects: "component" }));
  expect(xml.match(/<item /g)).toHaveLength(2);
});

it("warns when a part of what it lays down reaches below the bed", async () => {
  const a = agentClient();
  await a.run("component.create", { name: "Bracket" });
  const block = await box(a, "Block", [0, 0, 0], [20, 10, 5]);
  await box(a, "Foot", [30, 0, -8], [4, 10, 2], { operation: "new" });
  const r = await a.read("file.save_mesh", { format: "3mf", objects: "component", lay_on: [{ step: block, role: "-z" }] });
  expect(r["warnings"]).toEqual([expect.stringMatching(/Bracket:1.*below/)]);
  expect((await a.read("file.save_mesh", { format: "3mf", lay_on: [{ step: block, role: "-z" }] }))["warnings"]).toEqual([]);
});

it("warns when what it lays down stands in something else", async () => {
  const a = agentClient();
  const tall = await box(a, "Tall", [0, 0, 0], [5, 5, 50]);
  await box(a, "Near", [20, 0, 0], [5, 5, 5], { operation: "new" });
  const r = await a.read("file.save_mesh", { format: "3mf", lay_on: [{ step: tall, role: "+x" }] });
  expect(r["warnings"]).toEqual([expect.stringMatching(/Tall and Near share room/)]);
  expect((await a.read("file.save_mesh", { format: "3mf" }))["warnings"]).toEqual([]);
});

it("writes a named ASCII solid for each face", async () => {
  const a = agentClient();
  const step = await box(a, "Block", [0, 0, 0], [20, 10, 5]);
  const r = await a.read("file.save_mesh", { ascii: true, solids: "face" }), text = r["data"] as string;
  const names = [...text.matchAll(/^solid (.*)$/gm)].map((m) => m[1]!);
  expect(names).toEqual(r["solids"].map((s: Said) => s["name"]));
  expect(new Set(names).size).toBe(6);
  expect(r["solids"]).toEqual(expect.arrayContaining([{ name: "Box1:+x", body: "Block", index: expect.any(Number), face: { step, role: "+x" } }]));
  // The same triangles as in one solid, each in its face's block.
  const facets = (t: string) => t.split("endfacet").map((f) => f.slice(f.indexOf("facet normal")).replace(/\s+/g, " ")).filter((f) => f.startsWith("facet")).sort();
  expect(facets(text)).toEqual(facets((await a.read("file.save_mesh", { ascii: true }))["data"]));
  const plus = text.slice(text.indexOf("solid Box1:+x"), text.indexOf("endsolid Box1:+x"));
  expect([...plus.matchAll(/vertex (\S+)/g)].every((m) => Number(m[1]) === 20)).toBe(true);
  expect((await a.unread("file.save_mesh", { solids: "face" }))["context"].pointer).toBe("/solids");
});

it("carries colours into a 3MF and a GLB", async () => {
  const a = agentClient();
  const step = await box(a, "Block", [0, 0, 0], [20, 10, 5]);
  await a.run("appearance.assign", { bodies: ["Block"], color: "#ff0000" });
  await a.run("appearance.assign", { faces: [{ step, role: "+z" }], color: "#00ff00" });
  expect(modelOf(await a.read("file.save_mesh", { format: "3mf" }))).toMatch(/displaycolor="#FF0000"[^]*displaycolor="#00FF00"/);
  const glb = bytesOf(await a.read("file.save_mesh", { format: "glb" })), view = new DataView(glb.buffer, glb.byteOffset);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + view.getUint32(12, true)))) as Said;
  expect(json["materials"].map((m: Said) => m["pbrMetallicRoughness"].baseColorFactor)).toEqual([[1, 0, 0, 1], [0, 1, 0, 1]]);
  expect(json["meshes"][0].primitives).toHaveLength(2);
});
