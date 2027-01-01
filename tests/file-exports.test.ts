// file.export_face_dxf, and the stamp of a STEP export with file.verify_export. Expected values are upstream's tests'
// (ca999a7d: crates/engine/src/cmd/face_dxf_tests.rs, export_stamp_tests.rs) where a test names one, else worked out by
// hand.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadCadRuntime } from "../src/lib/index.js";
import { callTool, nuocadTools, toolContext } from "../src/lib/mcp.js";
import { nodeFileHandlers } from "../src/lib/mcp-server.js";
import { nodeDesignReader, nodeStepReader } from "../src/mcp/files.js";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import { headerInstances } from "../src/ops/step.js";
import { readDxfDrawing } from "../src/sketch/dxfRead.js";
import { kernel, meta, must, reopened, refused, solver } from "./support.js";

type P = Record<string, unknown>;
const run = (ops: DesignOps, id: string, params: P): OpResult => must(ops.execute(id, params, meta(ops, id)));
interface Drawn { dxf: string; entities: number; body: string; face: { step: string; role: string } | null; face_index: number; holes: number; size: number[]; plane: { origin: number[]; x: number[]; y: number[] } }
const draw = (ops: DesignOps, params: P) => must(ops.read("file.export_face_dxf", params)) as unknown as Drawn;

/** The group values of each entity of a DXF, by kind: `[code, number]` pairs in the file's order. */
function entities(dxf: string): { kind: string; of: (code: number) => number[] }[] {
  const lines = dxf.split("\n").map((l) => l.trim());
  const pairs: [number, string][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([Number(lines[i]), lines[i + 1]!]);
  const from = pairs.findIndex(([c, v]) => c === 2 && v === "ENTITIES") + 1;
  const out: { kind: string; of: (code: number) => number[]; values: [number, string][] }[] = [];
  for (const [c, v] of pairs.slice(from)) {
    if (c === 0 && v === "ENDSEC") break;
    if (c === 0) {
      const values: [number, string][] = [];
      out.push({ kind: v, values, of: (code) => values.filter(([x]) => x === code).map(([, x]) => Number(x)) });
    } else out.at(-1)!.values.push([c, v]);
  }
  return out;
}
const kinds = (dxf: string) => entities(dxf).map((e) => e.kind).sort();
function bounds(dxf: string): number[] {
  const l = entities(dxf).filter((e) => e.kind === "LINE"), xs = l.flatMap((e) => [...e.of(10), ...e.of(11)]), ys = l.flatMap((e) => [...e.of(20), ...e.of(21)]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
const near = (got: readonly number[], want: readonly number[], eps = 1e-6) => {
  expect(got.length).toBe(want.length);
  got.forEach((g, i) => expect(Math.abs(g - want[i]!), `${JSON.stringify(got)} against ${JSON.stringify(want)}`).toBeLessThan(eps));
};

/** A 40 × 30 × 10 plate with a hole of radius 3 at (10, 8), nearer one corner so that a mirrored drawing shows. */
function plate(ops = new DesignOps(kernel, solver)) {
  run(ops, "solid.box", { corner: [0, 0, 0], length: 40, width: 30, height: 10, name: "Plate" });
  const hole = run(ops, "solid.cylinder", { radius: 3, height: 10, base: [10, 8, 0], operation: "cut", targets: ["Plate"] }).feature;
  return { ops, hole };
}
const assertPlate = (dxf: string, outline: number[], hole: number[]) => {
  expect(kinds(dxf)).toEqual(["CIRCLE", "LINE", "LINE", "LINE", "LINE"]);
  near(bounds(dxf), outline);
  const c = entities(dxf).find((e) => e.kind === "CIRCLE")!;
  near([...c.of(10), ...c.of(20), ...c.of(40)], [...hole, 3]);
};

describe("file.export_face_dxf", () => {
  // Value: protects=the drawing's side and hand: the top's as the model lies, the bottom's seen from below (x along X, y
  // against Y), a side's upright; fails_when=a part cut from the file comes out mirrored or turned; why_new=the command is
  // new; seam=the kernel's face and edge reads, drawingDxf.
  it("draws a plate's top, its bottom from below and a side upright", () => {
    const { ops } = plate(), before = ops.entries().length;
    const top = draw(ops, { body: "Plate", point: [30, 20, 10] });
    assertPlate(top.dxf, [0, 0, 40, 30], [10, 8]);
    expect(top).toMatchObject({ entities: 5, holes: 1, body: "Plate" });
    near(top.size, [40, 30]);
    near(top.plane.origin, [0, 0, 10]);
    assertPlate(draw(ops, { body: "Plate", point: [30, 20, 0] }).dxf, [0, -30, 40, 0], [10, -8]);
    const side = draw(ops, { body: "Plate", point: [40, 15, 5] });
    expect(kinds(side.dxf)).toEqual(["LINE", "LINE", "LINE", "LINE"]);
    near(bounds(side.dxf), [0, 0, 30, 10]);
    expect(top.dxf).toMatch(/\$INSUNITS\s+70\s+4\s/);
    expect(ops.entries().length).toBe(before);
    // By the reference and by the place in the order the answer itself gives.
    expect(draw(ops, { face: top.face }).dxf).toBe(top.dxf);
    expect(draw(ops, { face: { body: "Plate", index: top.face_index } }).dxf).toBe(top.dxf);
  });

  it("keeps rounded corners arcs, and reads back as the same sizes", () => {
    const { ops } = plate();
    const edges = (must(ops.read("model.edges", { body: "Plate" })) as unknown as { edges: { edge: P; mid: number[] }[] }).edges.filter((e) => e.mid[0] === 40 && e.mid[2] === 5).map((e) => e.edge);
    expect(edges.length).toBe(2);
    run(ops, "solid.fillet", { radius: 5, edges });
    const { dxf } = draw(ops, { body: "Plate", point: [30, 20, 10] });
    expect(kinds(dxf)).toEqual(["ARC", "ARC", "CIRCLE", "LINE", "LINE", "LINE", "LINE"]);
    for (const a of entities(dxf).filter((e) => e.kind === "ARC")) {
      near([a.of(40).at(-1)!], [5]);
      near([(((a.of(51)[0]! - a.of(50)[0]!) % 360) + 360) % 360], [90]);
    }
    expect(readDxfDrawing(dxf)).toMatchObject({ geometry: { length: 7 }, leftOut: [] });
  });

  // Value: protects=an edge that is no circle stays the curve it is: a slanted drill leaves an ELLIPSE with the axes a
  // slanted cut of a cylinder has (r and r / cos), a cut off one an arc of it, a drawn spline a SPLINE on the same points;
  // fails_when=it is chopped into short lines or lies turned; seam=ellipseThrough, freeEdge.
  it("writes ellipses and splines as themselves", () => {
    const ops = new DesignOps(kernel, solver);
    run(ops, "solid.box", { corner: [0, 0, 0], length: 40, width: 30, height: 10, name: "Plate" });
    run(ops, "solid.cylinder", { radius: 3, height: 60, base: [20 - 30, 15, 5 - 30], axis: [1, 0, 1], operation: "cut", targets: ["Plate"] });
    const top = draw(ops, { body: "Plate", point: [2, 2, 10] }).dxf;
    expect(kinds(top)).toEqual(["ELLIPSE", "LINE", "LINE", "LINE", "LINE"]);
    const e = entities(top).find((x) => x.kind === "ELLIPSE")!;
    near([...e.of(10), ...e.of(20), Math.abs(e.of(11)[0]!), e.of(21)[0]!, ...e.of(40), ...e.of(41), ...e.of(42)], [25, 15, 3 * Math.SQRT2, 0, Math.SQRT1_2, 0, 2 * Math.PI], 1e-5);
    // Off the long side: a part of an ellipse, its ends on that side.
    run(ops, "solid.cylinder", { radius: 3, height: 60, base: [5 - 30, 0, 5 - 30], axis: [1, 0, 1], operation: "cut", targets: ["Plate"] });
    const cut = entities(draw(ops, { body: "Plate", point: [2, 20, 10] }).dxf).filter((x) => x.kind === "ELLIPSE" && x.of(42)[0]! - x.of(41)[0]! < 6)[0]!;
    const at = (t: number) => [10 + cut.of(11)[0]! * Math.cos(t) - cut.of(21)[0]! * cut.of(40)[0]! * Math.sin(t), cut.of(21)[0]! * Math.cos(t) + cut.of(11)[0]! * cut.of(40)[0]! * Math.sin(t)];
    const [t0, t1] = [cut.of(41)[0]!, cut.of(42)[0]!];
    near([at(t0)[1]!, at(t1)[1]!], [0, 0], 1e-5);
    near(at((t0 + t1) / 2), [10, 3], 1e-5);
    const s = new DesignOps(kernel, solver);
    run(s, "sketch.create", { plane: "XY", name: "S" });
    run(s, "sketch.spline.fit_point", { points: [[0, 0], [10, 8], [20, 2], [30, 0]] });
    run(s, "sketch.line", { points: [[30, 0], [0, 0]] });
    run(s, "sketch.finish", {});
    run(s, "solid.extrude", { distance: 5, name: "Wave" });
    const wave = draw(s, { body: "Wave", point: [10, 4, 5] }).dxf;
    expect(kinds(wave)).toEqual(["LINE", "SPLINE"]);
    const sp = entities(wave).find((x) => x.kind === "SPLINE")!, n = sp.of(73)[0]!, degree = sp.of(71)[0]!;
    expect([sp.of(40).length, sp.of(10).length]).toEqual([n + degree + 1, n]);
    // NuoCAD's own reader takes it back through the points it was drawn through.
    const back = readDxfDrawing(wave);
    expect(JSON.stringify(back)).toContain("spline");
  });

  it("draws a turned component's face at its own size, each placement by its world name", () => {
    const ops = new DesignOps(kernel, solver);
    const part = run(ops, "component.create", { name: "Part" }).component!;
    plate(ops);
    run(ops, "component.activate", { component: "root" });
    run(ops, "occurrence.move", { occurrence: part, translate: [100, 20, 30], axis: [1, 0, 0], angle: 30, move_grounded: true });
    run(ops, "occurrence.copy", { component: part, translate: [0, 200, 0] });
    for (const body of ["Plate", "Plate (Part:2)"]) {
      const faces = (must(ops.read("model.faces", { body })) as unknown as { faces: { index: number; area: number; plane_normal?: number[] }[] }).faces;
      const top = faces.find((f) => f.plane_normal && Math.abs(f.plane_normal[2]! - Math.cos(Math.PI / 6)) < 1e-6 && f.plane_normal[1]! < 0)!;
      const d = draw(ops, { face: { body, index: top.index } }), [x0, y0] = bounds(d.dxf) as [number, number];
      near(d.size, [40, 30]);
      assertPlate(d.dxf, [x0, y0, x0 + 40, y0 + 30], [x0 + 10, y0 + 8]);
    }
  });

  it("refuses a point on an edge, a curved face, a surface body and a face that is not there, and takes a rounded point", () => {
    const { ops, hole } = plate();
    const no = (params: P, pointer: string, what: RegExp, on = ops) => {
      const e = refused(on.read("file.export_face_dxf", params), "BadParams");
      expect(e.context).toMatchObject({ pointer });
      expect(e.what + JSON.stringify(e.context)).toMatch(what);
    };
    expect(refused(ops.read("file.export_face_dxf", { body: "Nothing", face: { step: hole, role: "wall" } }), "UnresolvedReference").context).toMatchObject({ pointer: "/body" });
    for (const point of [[40, 15, 10], [40, 30, 10], [13, 8, 10]]) no({ body: "Plate", point }, "/point", /several faces/);
    assertPlate(draw(ops, { body: "Plate", point: [30, 20, 10.001] }).dxf, [0, 0, 40, 30], [10, 8]);
    no({ body: "Plate", point: [13, 8, 5] }, "/point", /flat face/);
    no({ face: { body: "Plate", index: 99 } }, "/face/index", /one of the 7 faces/);
    no({ face: { step: hole, role: "nowhere" } }, "/face", /face/);
    no({ body: "Plate", point: [500, 0, 0] }, "/point", /a point on a face of Plate/);
    no({ body: "Plate" }, "/point", /one of the two/);
    no({ point: [30, 20, 10] }, "/body", /the body the point is on/);
    no({ body: "Plate", point: [30, 20, 10], path: "a.dxf" }, "/path", /writes no files/);
    const open = new DesignOps(kernel, solver);
    run(open, "sketch.create", { plane: "XY", name: "S" });
    run(open, "sketch.rectangle.two_point", { p0: [0, 0], p1: [10, 10] });
    run(open, "sketch.finish", {});
    run(open, "surface.patch", { name: "Sheet" });
    no({ body: "Sheet", point: [5, 5, 0] }, "/body", /a surface body/, open);
  });
});

interface Checked { status: string; stamp?: { design: string; design_hash: string; design_revision: number }; design_hash: string; design_revision: number; held_at_revision?: number | null; design: string; sha256: string }
const text = (s: string) => new TextEncoder().encode(s);
const exported = (ops: DesignOps, params: P) => must(ops.read("file.export_step", params)) as unknown as { data: string; stamp?: P };
/** The check of a file's text against the open design. */
function check(ops: DesignOps, data: string): Checked {
  const a = must(ops.addAsset(text(data)));
  const r = must(ops.read("file.verify_export", { path: a.asset })) as unknown as Checked;
  ops.dropAsset(a.asset);
  return r;
}

describe("file.verify_export", () => {
  // Value: protects=a stamped STEP file matches the design it was made from, also after reopening it, stops matching when
  // the design changes and matches again when the change is undone; fails_when=the fingerprint counts undone entries or
  // what a file reads back differently; seam=designFingerprint, file.export_step stamp.
  it("matches the design the file was made from, until that changes", () => {
    const { ops } = plate();
    const plain = exported(ops, {}), made = exported(ops, { stamp: true });
    expect(plain.stamp).toBeUndefined();
    expect(plain.data).not.toContain("nuocad:");
    expect(check(ops, plain.data)).toMatchObject({ status: "not_stamped", signature: { status: "unsigned", covers_export: false } });
    const ok = check(ops, made.data), revision = ops.getState().revision;
    expect(ok).toMatchObject({ status: "match", stamp: made.stamp, held_at_revision: revision, design_revision: revision });
    expect(check(reopened(ops), made.data).status).toBe("match");
    // The stamp changes the header's description alone.
    expect(made.data.replace(/,'nuocad:[^']*'/g, "")).toBe(plain.data);
    run(ops, "solid.box", { corner: [100, 0, 0], length: 1, width: 1, height: 1 });
    const changed = check(ops, made.data);
    expect(changed).toMatchObject({ status: "changed", held_at_revision: revision, design_revision: revision + 1 });
    expect(changed.design_hash).not.toBe(ok.design_hash);
    must(ops.edit.undo(meta(ops, "undo")));
    expect(check(ops, made.data)).toMatchObject({ status: "match", design_hash: ok.design_hash });
    // Another design never held it; neither did this one what an edited stamp names.
    expect(check(new DesignOps(kernel, solver), made.data)).toMatchObject({ status: "changed", held_at_revision: null });
    expect(check(ops, made.data.replace(/design-hash=[0-9a-f]{4}/, "design-hash=0000"))).toMatchObject({ status: "changed", held_at_revision: null });
  });

  it("keeps a design's name of any characters, and takes no half a stamp for one", () => {
    const { ops } = plate();
    run(ops, "component.rename", { component: "root", name: "Träger 'A' = 1\\2" });
    const made = exported(ops, { stamp: true });
    expect(check(ops, made.data).stamp).toMatchObject({ design: "Träger 'A' = 1\\2" });
    expect(headerInstances(text(made.data)).map((i) => i.type)).toEqual(["FILE_DESCRIPTION", "FILE_NAME", "FILE_SCHEMA"]);
    expect(check(ops, made.data.replace(/,'nuocad:design-hash=[^']*'/, ""))).toMatchObject({ status: "not_stamped" });
    for (const [params, pointer] of [[{ path: "part.step" }, "/path"], [{ path: `assets/${"0".repeat(64)}.step` }, "/path"], [{ path: `assets/${"0".repeat(64)}.step`, design: "x.nuocad" }, "/design"]] as const) {
      expect(refused(ops.read("file.verify_export", params), "BadParams").context).toMatchObject({ pointer });
    }
  });
});

describe("the two through the MCP server", () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => cleanups.splice(0).forEach((c) => c()));

  // Value: protects=an agent's whole round: the drawing and the stamped file written to paths, the file checked by its path
  // against the open design and against the saved one, and nothing left behind in the design; seam=src/mcp/tools.ts
  // withImageAsset and withDesignFiles, PATH_EXPORTS.
  it("writes the files and checks one by its path", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-stamp-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const runtime = await loadCadRuntime(), ctx = toolContext(runtime);
    const tools = nuocadTools({ files: nodeFileHandlers({ root: dir }), stepFiles: nodeStepReader({ root: dir }), designFiles: nodeDesignReader({ root: dir }) });
    const call = async (tool: string, args: P) => (await callTool(tools, tool, args, ctx)).structured as P;
    const change = async (id: string, params: P) => expect(await call("execute", { id, params, intent: id, expected_revision: (await call("get_state", {}))["revision"] })).not.toHaveProperty("error");
    await change("solid.box", { length: 20, width: 10, height: 5, name: "Block" });
    expect(await call("file", { id: "file.export_face_dxf", params: { body: "Block", point: [1, 1, 5], path: "face.dxf" } })).toMatchObject({ path: "face.dxf", entities: 4 });
    expect(kinds(fs.readFileSync(path.join(dir, "face.dxf"), "utf8"))).toEqual(["LINE", "LINE", "LINE", "LINE"]);
    expect(await call("file", { id: "file.export_step", params: { path: "block.step", stamp: true } })).toMatchObject({ stamp: { design_revision: 1 } });
    expect(await call("file", { id: "file.save", params: { path: "block.nuocad" } })).not.toHaveProperty("error");
    const value = async (params: P) => (await call("read", { id: "file.verify_export", params }))["value"] as P;
    expect(await value({ path: "block.step" })).toMatchObject({ status: "match" });
    await change("solid.box", { corner: [50, 0, 0], length: 1, width: 1, height: 1 });
    expect(await value({ path: "block.step" })).toMatchObject({ status: "changed", held_at_revision: 1 });
    expect(await value({ path: "block.step", design: "block.nuocad" })).toMatchObject({ status: "match" });
    const log = await runtime.handle({ kind: "log" });
    expect(Object.keys((log as unknown as { assets?: object }).assets ?? {})).toEqual([]);
    expect(await call("read", { id: "file.verify_export", params: { path: "none.step" } })).toMatchObject({ error: { context: { pointer: "/params/path" } } });
    // Value: protects=a STEP file read for a check is let go when the design beside it is refused; seam=the read tool.
    const drops: string[] = [], request = ctx.request.bind(ctx);
    const watched = Object.assign(Object.create(ctx) as typeof ctx, { request: (r: Parameters<typeof request>[0]) => (r.kind === "asset.drop" && drops.push(r.name), request(r)) });
    expect((await callTool(tools, "read", { id: "file.verify_export", params: { path: "block.step", design: "none.nuocad" } }, watched)).structured).toMatchObject({ error: { context: { pointer: "/params/design" } } });
    expect(drops).toEqual([expect.stringMatching(/\.step$/)]);
    fs.writeFileSync(path.join(dir, "no.step"), fs.readFileSync(path.join(dir, "block.nuocad")));
    expect((await call("read", { id: "file.verify_export", params: { path: "no.step" } }))["error"]).toMatchObject({ what: expect.stringMatching(/^read: /), context: { pointer: "/params/path" } });
  });
});
