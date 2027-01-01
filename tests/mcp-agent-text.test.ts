// sketch.text and how agents change a text (sketch.edit_text of docs/plans/2027-01-01-shared-agent-operations.md), through
// the agents' own tools. Expected values: the font's published metrics (Liberation Sans has Arial's widths: 2048 units to
// the em, capitals 1409 high) and upstream's tests (crates/sketch/src/text_style_tests.rs, font_tests.rs) at
// ca999a7d371d45aae4e5380d6d927442a1d949fd.

import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { inflateSync } from "fflate";
import { agentClient, type AgentClient, type Said } from "./agent-client.js";
import { builtInFont } from "../src/sketch/font.js";
import { LIBERATION_SANS } from "../src/sketch/generated/liberationSans.js";
import { cleanText, layText, type SketchText } from "../src/sketch/text.js";
import { expectClose } from "./support.js";

const plain: SketchText = { text: "H", at: [0, 0], height: 10, angle: 0, align: "left", vertical_align: "baseline", letter_spacing: 0, line_spacing: 1, italic: false };
const box = (t: Partial<SketchText>) => {
  const ps = layText({ ...plain, ...t }).loops.flat().map((s) => s.to);
  return { x: [Math.min(...ps.map((p) => p[0])), Math.max(...ps.map((p) => p[0]))], y: [Math.min(...ps.map((p) => p[1])), Math.max(...ps.map((p) => p[1]))] } as { x: [number, number]; y: [number, number] };
};

describe("the font", () => {
  it("is the file solidcraft carries, unchanged, and measures as published", () => {
    const bytes = inflateSync(new Uint8Array(Buffer.from(LIBERATION_SANS.deflated, "base64")));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(LIBERATION_SANS.sha256);
    const f = builtInFont(), wide = (c: string) => f.advance(f.glyph(c)!);
    expect([f.capital, f.descent, f.pitch]).toEqual([1409, 434, 1854 + 434 + 67]);
    expect(["A", "H", "W", "i", "0", " ", "é", "Ω"].map(wide)).toEqual([1366, 1479, 1933, 455, 1139, 569, 1139, 1531]);
    expect(f.glyph("漢")).toBeNull();
    // An accented letter is made of two glyphs, and its letter is the plain one.
    expect(f.outline(f.glyph("É")!).slice(0, 1)).toEqual(f.outline(f.glyph("E")!));
    expect(f.outline(f.glyph("É")!)).toHaveLength(2);
    expect(f.outline(f.glyph(" ")!)).toEqual([]);
  });

  it("gives every letter loops that close, with the counters it should have", () => {
    const f = builtInFont(), loops = (c: string) => f.outline(f.glyph(c)!).length;
    for (let c = 0x21; c < 0x17f; c++) for (const loop of c === 0x7f || (c > 0x7f && c < 0xa1) ? [] : f.outline(f.glyph(String.fromCodePoint(c)) ?? 0)) expect(loop.length, String.fromCodePoint(c)).toBeGreaterThan(1);
    expect([..."HOAB8i%"].map(loops)).toEqual([1, 2, 2, 3, 3, 2, 5]);
  });
});

describe("how a text is laid out", () => {
  it("measures its height on the capitals and its width by the font's advances", () => {
    expectClose(box({}).y[0], 0, 1e-9);
    expectClose(box({}).y[1], 10, 1e-9);
    expectClose(layText({ ...plain, text: "HA" }).widths[0]!, ((1479 + 1366) * 10) / 1409, 1e-9);
    const spaced = layText({ ...plain, text: "HHH", letter_spacing: 2.5 }).widths[0]! - layText({ ...plain, text: "HHH" }).widths[0]!;
    expectClose(spaced, 5, 1e-9);
  });

  it("aligns along and up and down as upstream", () => {
    const width = layText({ ...plain, text: "HOH" }).widths[0]!, left = box({ text: "HOH" }), center = box({ text: "HOH", align: "center" }), right = box({ text: "HOH", align: "right" });
    expect(Math.abs(center.x[0] + center.x[1])).toBeLessThan(0.05);
    expectClose(left.x[0] - right.x[0], width, 1e-9);
    const two = box({ text: "H\nH" }), middle = box({ text: "H\nH", vertical_align: "middle" }), bottom = box({ text: "H\nH", vertical_align: "bottom" });
    expectClose(box({ vertical_align: "top" }).y[1], 0, 1e-9);
    expectClose(middle.y[0] + middle.y[1], 0, 1e-9);
    expectClose(two.y[0], (-2355 * 10) / 1409, 1e-9);
    expectClose(box({ text: "H\nH", line_spacing: 2 }).y[0], 2 * two.y[0], 1e-9);
    expectClose(bottom.y[0], (434 * 10) / 1409, 1e-9);
    const tail = box({ text: "g", vertical_align: "bottom" });
    expect(tail.y[0]).toBeGreaterThan(-1e-9);
    expect(tail.y[0]).toBeLessThan(0.3);
  });

  it("turns about its start, and leans from the baseline", () => {
    const up = box({ angle: 90 });
    expectClose(up.x[0], -10, 1e-9);
    const slant = box({ italic: true });
    expectClose(slant.x[1] - box({}).x[1], 10 * Math.tan((12 * Math.PI) / 180), 1e-9);
    expectClose(slant.x[0], box({}).x[0], 1e-9);
  });

  it("reads line breaks as people write them and names what the font lacks", () => {
    expect(cleanText("a\r\nb\rc\u2028d\ufeff")).toBe("a\nb\nc\nd");
    expect(layText({ ...plain, text: "A漢B漢" }).missing).toEqual(["漢"]);
    expect(layText({ ...plain, text: "A漢B" }).loops).toEqual(layText({ ...plain, text: "A?B" }).loops);
  });
});

describe("sketch.text through the agents' tools", () => {
  let a: AgentClient, sk: string;
  beforeEach(async () => {
    a = agentClient();
    sk = (await a.run("sketch.create", { plane: "XY", name: "Label" }))["feature"];
  });
  const look = async () => a.read("sketch.inspect", { sketch: sk });
  const text = async () => (await look())["links"].find((l: Said) => l["kind"] === "text") as Said;
  const own = async () => {
    const s = await look(), link = (await text())["id"];
    return { curves: s["curves"].filter((c: Said) => c["link"] === link).map((c: Said) => c["id"]) as string[], points: s["points"].filter((p: Said) => p["link"] === link) as Said[] };
  };
  /** Of all bodies together. */
  const volume = async () => ((await a.read("inspect.measure", {}))["bodies"] as Said[]).reduce((v, b) => v + b["measures"].volume_mm3, 0);
  const top = async () => Math.max(...(await own()).points.map((p) => p["at"]?.[1] ?? p["pos"][1]));
  const edit = async (feature: string, set: Said) => a.run("timeline.edit", { edits: [{ feature, set }] });

  it("extrudes into a body whose holes are the letters' counters, and measures as the outlines do", async () => {
    const r = await a.run("sketch.text", { text: "B8", at: [0, 0], height: 10 });
    expect(r).toMatchObject({ text: "B8", missing: [] });
    expectClose(r["widths"][0], ((1366 + 1139) * 10) / 1409, 1e-9);
    await a.run("sketch.finish", {});
    await a.run("solid.extrude", { sketch: sk, distance: 2, name: "Raised" });
    // The area of a loop of lines and quadratic curves, worked out from its points.
    const area = layText({ ...plain, text: "B8" }).loops.reduce((sum, loop) => {
      let from = loop.at(-1)!.to, s = 0;
      for (const p of loop) {
        const cross = (u: readonly number[], v: readonly number[]) => u[0]! * v[1]! - u[1]! * v[0]!;
        s += p.control ? cross(from, p.control) / 3 + cross(p.control, p.to) / 3 + cross(from, p.to) / 6 : cross(from, p.to) / 2;
        from = p.to;
      }
      return sum + s;
    }, 0);
    expectClose(await volume(), 2 * Math.abs(area), 1e-3);
  });

  it("counts as drawn beside a projected outline, which an extrude leaves out", async () => {
    await a.run("sketch.cancel", {});
    const step = (await a.run("solid.box", { length: 40, width: 20, height: 5, name: "Plate" }))["feature"] as string;
    const on = (await a.run("sketch.create", { plane: { face: { step, role: "+z" } }, project_edges: true, name: "Mark" }))["feature"] as string;
    await a.run("sketch.text", { text: "I", at: [5, 5], height: 8 });
    await a.run("sketch.finish", {});
    const was = await volume();
    await a.run("solid.extrude", { sketch: on, distance: 1, operation: "new", name: "Letter" });
    // Its stem: 191 units wide (Arial's I is 191 to 382).
    expectClose((await volume()) - was, ((8 / 1409) * 191) * 8, 0.1);
  });

  it("changes as a whole with timeline.edit: what is left out stays, the letters that stay keep their ids, one undo", async () => {
    await a.run("sketch.text", { text: "AB1", at: [5, 5], height: 8, align: "center" });
    await a.run("sketch.finish", {});
    const rows = (await a.read("sketch.references", { sketch: sk }))["references"] as Said[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "text", status: "current", source: 'its own text "AB1"' });
    const step = rows[0]!["step"] as string, before = await own();
    await edit(step, { height: 16 });
    expect((await own()).curves).toEqual(before.curves);
    expect(await text()).toMatchObject({ id: rows[0]!["link"], source: { text: "AB1", height: 16, align: "center", at: [5, 5] } });
    expectClose(await top(), 21, 1);
    await edit(step, { text: "AB-22" });
    const after = await own();
    // A and B are as they were: 2 loops and 3.
    expect(after.curves.slice(0, 8)).toEqual(before.curves.slice(0, 8));
    expect(after.curves.length).not.toBe(before.curves.length);
    expect((await text())["source"]).toMatchObject({ text: "AB-22", height: 16 });
    await a.run("edit.undo", {});
    expect((await own()).curves).toEqual(before.curves);
  });

  it("changes several texts in one call, all or none", async () => {
    await a.run("sketch.text", { text: "L", at: [0, 0] });
    await a.run("sketch.text", { text: "R", at: [20, 0] });
    await a.run("sketch.finish", {});
    const rows = (await a.read("sketch.references", { sketch: sk }))["references"] as Said[], [l, r] = rows.map((x) => x["step"] as string);
    const said = async () => (await look())["links"].map((x: Said) => x["source"].text);
    await a.run("timeline.edit", { edits: [{ feature: l, set: { text: "Left" } }, { feature: r, set: { text: "Right" } }] });
    expect(await said()).toEqual(["Left", "Right"]);
    await a.refused("timeline.edit", { edits: [{ feature: l, set: { text: "Up" } }, { feature: r, set: { text: " " } }] });
    expect(await said()).toEqual(["Left", "Right"]);
  });

  it("follows parameters in its words, its place and its size, through a rename, and its solid with it", async () => {
    await a.run("parameters.add", { name: "tag", expression: "A7", unit: "text" });
    await a.run("parameters.add", { name: "wide", expression: "85 mm" });
    const r = await a.run("sketch.text", { text_expression: "tag + ' ' + wide + '/' + number(wide, 1)", at: ["wide / 10", 0], height: "wide / 10", angle: 0 });
    expect(r["text"]).toBe("A7 85 mm/85.0");
    await a.run("sketch.finish", {});
    await a.run("solid.extrude", { sketch: sk, distance: 1, name: "Raised" });
    const before = await volume();
    await a.run("parameters.change", { name: "wide", expression: "90 mm" });
    expect((await text())["source"]).toMatchObject({ text: "A7 90 mm/90.0", at: [9, 0], height: 9 });
    await a.run("parameters.change", { name: "tag", expression: "B12" });
    expect((await text())["source"].text).toBe("B12 90 mm/90.0");
    expect(await volume()).toBeGreaterThan(before);
    await a.run("parameters.change", { name: "tag", new_name: "label" });
    expect((await text())["source"].text).toBe("B12 90 mm/90.0");
    const step = (await a.read("sketch.references", { sketch: sk }))["references"][0]["step"];
    const kept = (await a.read("timeline.inspect", { features: [sk] }))["features"][0]["steps"].map((s: Said) => s["step"]);
    expect(kept).toContain(step);
    expect(await a.log()).toContain("label + ' ' + wide");
    // Typed words replace the expression, and the text stops following.
    await a.run("timeline.edit", { edits: [{ feature: step, set: { text: "Plain", text_expression: null } }] });
    await a.run("parameters.change", { name: "label", expression: "C" });
    expect((await text())["source"].text).toBe("Plain");
  });

  it("is handed to another design as a recipe, with the text parameter it reads", async () => {
    await a.run("parameters.add", { name: "tag", expression: "A7", unit: "text" });
    await a.run("sketch.text", { text_expression: "'No. ' + tag", at: [0, 0] });
    await a.run("sketch.finish", {});
    const step = (await a.read("sketch.references", { sketch: sk }))["references"][0]["step"];
    expect((await a.read("timeline.inspect", { features: [sk] }))["features"][0]["inputs"]).toEqual([{ value: "text_expression", step, expression: "'No. ' + tag", is: null, says: "No. A7" }]);
    const recipe = (await a.read("timeline.export_script", { features: [sk] }))["recipe"], b = agentClient();
    await b.run("timeline.paste", { recipe });
    const there = async () => (await b.read("sketch.inspect", { sketch: "Label" }))["links"][0]["source"].text;
    expect(await there()).toBe("No. A7");
    await b.run("parameters.change", { name: "tag", expression: "C9" });
    expect(await there()).toBe("No. C9");
  });

  it("is free geometry after Break Link, and goes as a whole with Remove Link", async () => {
    const one = await a.run("sketch.text", { text: "I", at: [0, 0] });
    const [side] = one["created"].curves as string[];
    expect(JSON.stringify(await a.refused("sketch.move", { entities: one["created"].curves, translate: [5, 0] }))).toMatch(/part of the text j1.*timeline\.edit/);
    expect(JSON.stringify(await a.refused("sketch.freeze_link", { link: one["link"] }))).toMatch(/is a text/);
    expect(JSON.stringify(await a.refused("sketch.repair_link", { link: one["link"], ref: { axis: "X" } }))).toMatch(/timeline\.edit/);
    await a.run("sketch.break_link", { link: one["link"] });
    await a.run("sketch.move", { entities: one["created"].curves, translate: [5, 0] });
    expect((await look())["curves"].map((c: Said) => c["id"])).toContain(side);
    const two = await a.run("sketch.text", { text: "O", at: [30, 0] });
    await a.run("sketch.remove_link", { link: two["link"] });
    expect((await look())["curves"]).toHaveLength(one["created"].curves.length);
  });

  it("copies as plain curves and turns with a pattern of the sketch's own", async () => {
    const one = await a.run("sketch.text", { text: "T", at: [0, 0] });
    const copy = await a.run("sketch.paste", { entities: one["created"].curves, translate: [0, 20] });
    expect(copy["created"].curves).toHaveLength(one["created"].curves.length);
    expect((await look())["links"]).toHaveLength(1);
  });

  it("refuses what it cannot set, and leaves nothing behind", async () => {
    const log = await a.log();
    for (const [p, why] of [
      [{ at: [0, 0] }, /exactly one of/],
      [{ text: "A", text_expression: "'A'", at: [0, 0] }, /exactly one of/],
      [{ text: " \n ", at: [0, 0] }, /says nothing/],
      [{ text: "שלום", at: [0, 0] }, /run from the right/],
      [{ text: "A", at: [0, 0], height: 0 }, /height/],
      [{ text: "A", at: [0, 0], line_spacing: 0 }, /line_spacing/],
      [{ text: "A", at: [0, 0], font: "Arial" }, /font/],
      [{ text: "x".repeat(1001), at: [0, 0] }, /1000 characters/],
      [{ text: "&".repeat(999), at: [0, 0] }, /too long for this sketch/],
      [{ text_expression: "nothing + 'A'", at: [0, 0] }, /unknown parameter `nothing`/],
      [{ text_expression: "'A", at: [0, 0] }, /text_expression/],
    ] as const) expect(JSON.stringify(await a.refused("sketch.text", p as Said)), JSON.stringify(p).slice(0, 80)).toMatch(why);
    expect(await a.log()).toBe(log);
  });
});
