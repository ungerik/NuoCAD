// The materials an imported mesh came with (src/mesh/paint.ts, "Imported materials" in
// docs/plans/2026-11-18-extensions-mesh-assemblies.md, decisions 69 and 70), in a design: when they show, what agents read
// of them, how the software renderer draws them, what a 3MF keeps, and an agent's import of a file by its path.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { loadCadRuntime } from "../src/lib/index.js";
import { callTool, nuocadTools, toolContext } from "../src/lib/mcp.js";
import { nodeFileHandlers, nodeMeshReader } from "../src/lib/mcp-server.js";
import { writeGlb, type GlbScene } from "../src/formats/glb.js";
import { decodeImage, decodeModelImage } from "../src/image/decode.js";
import { shownPaint, type TessellationPaint } from "../src/mesh/paint.js";
import { headlessViewEndpoint, imageOf, snapshotOf } from "../src/view/headless.js";
import { PaintStore } from "../src/view/paintTextures.js";
import { crc32 } from "../src/util/crc32.js";
import { renderRequest } from "../src/mcp/view.js";
import { paintGroups } from "../src/ui/viewport/looks.js";
import { paintMaterial } from "../src/ui/viewport/materials.js";
import { encodePng } from "./image-fixtures.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

/** A cube of 20 mm, Z up, its top in one material and its sides and bottom in another. The top's image is red on its left
 *  half (u below 0.5: x below 0) and green on its right. */
function painted(top: Partial<NonNullable<GlbScene["materials"]>[number]> = {}): Uint8Array {
  const positions: number[] = [], uvs: number[] = [], sides: number[] = [], cap: number[] = [];
  const at = (i: number) => [i & 1 ? 0.01 : -0.01, i & 2 ? 0.01 : -0.01, i & 4 ? 0.01 : -0.01];
  for (const quad of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]) {
    const n = positions.length / 3;
    for (const i of quad) positions.push(...at(i)), uvs.push(i & 1 ? 1 : 0, i & 2 ? 0 : 1);
    (quad[0] === 4 ? cap : sides).push(n, n + 1, n + 2, n, n + 2, n + 3);
  }
  const image = encodePng(8, 8, Uint8Array.from({ length: 256 }, (_, i) => [i % 32 < 16 ? 220 : 0, i % 32 < 16 ? 0 : 200, 0, 255][i % 4]!));
  return writeGlb({
    meshes: [{ name: "Block", positions: Float32Array.from(positions), uvs: Float32Array.from(uvs), parts: [{ indices: Uint32Array.from(sides), material: 0 }, { indices: Uint32Array.from(cap), material: 1 }] }],
    materials: [
      { name: "Blue paint", color: "#1428c8", opacity: 1, metallic: 0, roughness: 0.6 },
      { name: "Label", color: "#ffffff", opacity: 1, metallic: 0, roughness: 1, colorMap: { image: 0, wrapS: "repeat", wrapT: "repeat" }, ...top },
    ],
    images: [{ bytes: image }],
  });
}

/** A runtime with a painted block in it, and the tools an agent has. */
async function design(bytes = painted()) {
  const rt = await loadCadRuntime(), ctx = toolContext(rt), tools = nuocadTools();
  const added = await ctx.request({ kind: "asset.add", bytes });
  if (added.kind !== "asset.added" || !added.ok) throw new Error(JSON.stringify(added));
  let revision = 0;
  const execute = async (id: string, params: Record<string, unknown>) => {
    const r = await callTool(tools, "execute", { id, params, intent: "test", expected_revision: revision }, ctx);
    if (r.isError) throw new Error(JSON.stringify(r.structured));
    revision = (r.structured as { revision: number }).revision;
    return r.structured as Record<string, unknown>;
  };
  const read = async (id: string, params: Record<string, unknown>) => {
    const r = await callTool(tools, "read", { id, params }, ctx);
    if (r.isError) throw new Error(JSON.stringify(r.structured));
    return (r.structured as { value: Record<string, unknown> }).value;
  };
  await execute("file.insert_mesh", { path: added.asset.asset, gap: 0, up: "z" });
  return { ctx, execute, read, asset: added.asset.asset };
}

const snapshot = async (d: Awaited<ReturnType<typeof design>>) => {
  const s = await snapshotOf(d.ctx);
  const view = s.bodies[0]!;
  return { view, mesh: s.meshes[view.meshId]! };
};

describe("an imported mesh's materials", () => {
  it("are read by agents, each with its images and triangles", async () => {
    const d = await design();
    const { body } = (await d.read("appearance.list", { body: "Block" })) as { body: Record<string, unknown> };
    expect(body).toMatchObject({
      materials_shown: true,
      materials: [
        { name: "Blue paint", color: "#1428c8", opacity: 1, metalness: 0, roughness: 0.6, images: [], triangles: 10 },
        { name: "Label", images: ["color"], triangles: 2 },
      ],
    });
  });

  it("show until the design gives the body a look, and again when it is cleared", async () => {
    const d = await design();
    const shown = async () => {
      const { view, mesh } = await snapshot(d);
      return shownPaint(mesh, view.looks) !== null;
    };
    expect(await shown()).toBe(true);
    await d.execute("appearance.assign", { bodies: ["Block"], color: "#ff8800" });
    expect(await shown()).toBe(false);
    expect(((await d.read("appearance.list", { body: "Block" })) as { body: unknown }).body).toMatchObject({ materials_shown: false, appearance: { color: "#ff8800" } });
    await d.execute("appearance.assign", { bodies: ["Block"], color: null });
    expect(await shown()).toBe(true);
  });

  it("are drawn one group each, sharing the body's faces between them", async () => {
    const { mesh } = await snapshot(await design(painted({ opacity: 0.4 })));
    const groups = paintGroups(mesh, mesh.paint!);
    expect(groups.map((g) => [g.material.name, g.glass, g.indices.length / 3])).toEqual([["Blue paint", false, 10], ["Label", true, 2]]);
    expect(mesh.paint!.faceMaterial.length).toBe(mesh.faces.length);
  });

  it("are pictures in a render without a graphics card: each half of the image on its own side", async () => {
    const d = await design();
    const endpoint = headlessViewEndpoint(() => snapshotOf(d.ctx), { image: (asset: string, n: number) => imageOf(d.ctx, asset, n) });
    const request = renderRequest({ view: "top", width: 200, height: 200, grid: false, axes: false, labels: "none" }, null);
    if (!("source" in request)) throw new Error(JSON.stringify(request));
    const { png } = await endpoint.render(request);
    const img = decodeImage(png);
    const at = (x: number, y: number) => [...img.rgba.subarray(4 * (y * img.width + x), 4 * (y * img.width + x) + 3)] as [number, number, number];
    const left = at(80, 100), right = at(120, 100);
    expect(left[0]).toBeGreaterThan(3 * left[1]);
    expect(right[1]).toBeGreaterThan(3 * right[0]);
  });

  // How much of its opacity a picture leaves a body is no part of the cut: a faded leaf keeps its outline.
  it("are cut out at the same place however far a picture fades the body", () => {
    const leaf = { name: "Leaf", color: "#ffffff", opacity: 0.8, metallic: 0, roughness: 1, alphaCutoff: 0.4 };
    const [whole, faded] = [1, 0.25].map((fade) => paintMaterial(leaf, { uvs: true, colors: false }, () => null, fade).uniforms);
    expect(whole!["cutoff"]!.value).toBeCloseTo(0.5, 9);
    expect(faded!["cutoff"]!.value).toBeCloseTo(0.5, 9);
    expect(faded!["opacity"]!.value).toBeCloseTo(0.2, 9);
  });

  // Two designs, or one before and after a change, are drawn at once: each picture keeps the images it asked for.
  it("stay with the picture that asked for them while another asks for others", async () => {
    const image = encodePng(2, 2, new Uint8Array(16).fill(200)), waiting: (() => void)[] = [];
    const store = new PaintStore((asset) => new Promise((resolve) => (asset === "a.glb" ? waiting.push(() => resolve(image)) : resolve(image))));
    const paint = (asset: string) => ({ asset, materials: [{ name: "M", color: "#ffffff", opacity: 1, metallic: 0, roughness: 1, colorMap: { image: 0, wrapS: "repeat" as const, wrapT: "repeat" as const } }], faceMaterial: Uint32Array.of(0) }) as unknown as TessellationPaint;
    const first = store.want([paint("a.glb")]);
    const second = await store.want([paint("b.glb")]);
    waiting.forEach((go) => go());
    expect((await first)("a.glb", 0)).not.toBeNull();
    expect(second("b.glb", 0)).not.toBeNull();
    expect(store.get("a.glb", 0)).toBeNull();
  });

  it("are not decoded when they claim more pixels than a computer holds", () => {
    const claims = (side: number, depth: number, color = 6) => {
      const image = encodePng(2, 2, new Uint8Array(16).fill(200)).slice(), v = new DataView(image.buffer);
      v.setUint32(16, side);
      v.setUint32(20, side);
      image[24] = depth;
      image[25] = color;
      v.setUint32(29, crc32(image.subarray(12, 29)));
      return () => decodeModelImage(image);
    };
    expect(claims(30_000, 8)).toThrow(/larger than the decoder takes/);
    expect(claims(16_000, 8, 0)).toThrow(/larger than the decoder takes/);
    expect(claims(8193, 16)).toThrow(/larger than the decoder takes/);
    // The largest is taken with either depth: what is wrong with it here is that its pixels are missing.
    for (const depth of [8, 16]) expect(claims(8192, depth)).toThrow(/^(?!.*larger than the decoder takes)/);
  });

  it("are in the preview an agent's save writes", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-preview-"));
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const d = await design();
    const saved = await nodeFileHandlers({ root })["file.save"]!({ path: "block", format: "directory" }, d.ctx);
    expect(saved.error).toBeUndefined();
    const img = decodeImage(new Uint8Array(fs.readFileSync(path.join(root, (saved.structured as { path: string }).path, "preview.png"))));
    let red = 0, green = 0;
    for (let i = 0; i < img.rgba.length; i += 4) {
      const [r, g, b] = [img.rgba[i]!, img.rgba[i + 1]!, img.rgba[i + 2]!];
      if (r > 3 * g && r > 3 * b) red++;
      if (g > 3 * r && g > 3 * b) green++;
    }
    // Home shows the top, red on one half and green on the other.
    expect([red > 1000, green > 1000]).toEqual([true, true]);
  });

  it("go into a 3MF as one colour each: the mean of the image on its triangles", async () => {
    const d = await design();
    const file = await d.read("file.save_mesh", { format: "3mf" });
    const xml = strFromU8(unzipSync(new Uint8Array(Buffer.from(file["data"] as string, "base64")))["3D/3dmodel.model"]!);
    const colours = [...xml.matchAll(/displaycolor="(#[0-9A-F]+)"/g)].map((m) => m[1]!);
    expect(colours).toContain("#1428C8");
    // Half red (220) and half green (200) in linear light: each a little over 0.7 of its byte.
    const mean = colours.map((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16))).find(([r, g, b]) => r! > 140 && r! < 175 && g! > 130 && g! < 160 && b! < 20);
    expect(mean, colours.join()).toBeDefined();
    expect(xml.match(/<triangle /g)).toHaveLength(12);
  });

  // One plain material needs no images or groups: it is a look, as a STEP file's colour is.
  it("of one plain colour are the body's imported look", async () => {
    const one = writeGlb({
      meshes: [{ name: "Tetra", positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]), parts: [{ indices: new Uint32Array([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]), material: 0 }] }],
      materials: [{ name: "Brass", color: "#b08d3f", opacity: 1, metallic: 1, roughness: 0.3 }],
    });
    const d = await design(one);
    const list = (await d.read("appearance.list", {})) as { in_design: unknown[] };
    expect(list.in_design).toMatchObject([{ name: "Brass", color: "#b08d3f", sources: ["imported"], imported_bodies: ["Tetra"] }]);
  });

  it("answer their images from the design's own asset, and nothing else", async () => {
    const d = await design();
    const image = await d.ctx.request({ kind: "asset.image", name: d.asset, image: 0 });
    expect(image).toMatchObject({ ok: true, mime: "image/png" });
    for (const [name, n] of [[d.asset, 7], [d.asset, -1], ["assets/none.glb", 0]] as const) expect(await d.ctx.request({ kind: "asset.image", name, image: n })).toMatchObject({ ok: false });
  });
});

describe("an agent's import of a file by its path", () => {
  // Another program's adapter to the runtime may be older than conversions are (docs/library.md): it reads what it did.
  it("takes a mesh file as it is through an adapter that converts nothing", async () => {
    const rt = await loadCadRuntime();
    const ctx = toolContext({ handle: (r, s) => rt.handle(r, s), connect: (p) => rt.connect(p), disconnect: (s) => rt.disconnect(s) });
    expect(await ctx.request({ kind: "file.convert", name: "block.glb", bytes: painted() })).toMatchObject({ ok: true, kept: true });
  });

  it("converts it with the files beside it, inside the folder served and no farther, and notes where it came from", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-paint-"));
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const served = path.join(root, "served");
    fs.mkdirSync(path.join(served, "models"), { recursive: true });
    fs.copyFileSync(path.join(import.meta.dirname, "fixtures/blender/plastic_monobloc_chair_01.blend"), path.join(served, "models/chair.blend"));
    const rt = await loadCadRuntime(), ctx = toolContext(rt);
    const meshFiles = nodeMeshReader({ root: served }), tools = nuocadTools({ meshFiles });
    const insert = (rev: number) => callTool(tools, "execute", { id: "file.insert_mesh", params: { path: "models/chair.blend", gap: 0.01 }, intent: "a chair", expected_revision: rev }, ctx);
    const bare = await insert(0);
    expect(bare.isError ?? false, JSON.stringify(bare.structured)).toBe(false);
    const r = bare.structured as { revision: number; feature: string; warnings: string[] };
    expect(r.warnings.join("\n")).toMatch(/chair\.blend names \d files that were not found beside it/);
    const step = rt.ops.entries().map((e) => e.entry).find((e) => e.kind === "op" && e.command === "file.insert_mesh") as { params: Record<string, unknown> };
    expect(step.params).toMatchObject({ name: "chair", source: { file: "chair.blend", format: "blend", by: expect.stringContaining("com.nuocad.blender") } });

    const chair = await meshFiles("models/chair.blend");
    if ("error" in chair) throw new Error(chair.error.what);
    fs.writeFileSync(path.join(root, "secret.png"), "outside");
    fs.mkdirSync(path.join(served, "models/textures"));
    fs.writeFileSync(path.join(served, "models/textures/oak plank.png"), "oak");
    fs.writeFileSync(path.join(served, "shared.png"), "shared");
    const text = async (named: string) => {
      const b = await chair.beside!(named);
      return b && new TextDecoder().decode(b);
    };
    expect(await text("textures/oak%20plank.png")).toBe("oak");
    expect(await text("C:\\Users\\someone\\oak plank.png")).toBe("oak");
    expect(await text("//..\\shared.png")).toBe("shared");
    expect(await text("../../secret.png")).toBeNull();
    expect(await text(path.join(root, "secret.png"))).toBeNull();
  });
});
