// What a linked design and a package keep when something was done to them first: bodies moved, used up or colored, a link in
// the linked design, a component deleted, a feature suppressed. Breaking a link or packaging a design changes no body, no
// look and no component. Sizes are worked out by hand from the boxes.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AssetStore } from "../src/ops/assets.js";
import { DesignOps, loadableCommands, loadedParamsError, type OpResult } from "../src/ops/cadops.js";
import { parseLog, serializeLog } from "../src/log/file.js";
import { placesIn, withoutPaths } from "../src/project/content.js";
import { assetsOf, newProject, readDesignFile, writeProject } from "../src/project/container.js";
import { fromBase64 } from "../src/util/base64.js";
import { kernel, meta, must, refused, solver } from "./support.js";

type P = Record<string, unknown>;
type Reply = OpResult & Record<string, any>;
const run = (ops: DesignOps, id: string, params: P = {}): Reply => must(ops.execute(id, params, meta(ops, id))) as Reply;
const design = (make?: (ops: DesignOps) => void) => { const ops = new DesignOps(kernel, solver); make?.(ops); return ops; };
const box = (ops: DesignOps, name: string, corner: number[], size: (number | string)[]) => run(ops, "solid.box", { corner, length: size[0], width: size[1], height: size[2], name }).feature!;
const part = (ops: DesignOps, name: string, parent = "root") => run(ops, "component.create", { name, parent, activate: true }).component as string;
const leave = (ops: DesignOps) => run(ops, "component.activate", { component: "root" });
const volumes = (ops: DesignOps) => ops.getState().bodies.map((b) => Math.round(b.measures.volume_mm3! * 1e3) / 1e3).sort((a, b) => a - b);
const componentNames = (ops: DesignOps) => (ops.getState().components ?? []).map((c) => c.name).sort();
/** Each body as it looks and where it stands. */
const looks = (ops: DesignOps) => {
  const state = (ops as unknown as { state: { looks: ReadonlyMap<string, { body?: { color?: unknown } | null }> } }).state, weighed = ops.getState().bodies.length ? (must(ops.inspect.measure({})) as unknown as { bodies: { name: string; mass_g: number | null }[] }).bodies : [];
  return ops.getState().bodies.map((b) => JSON.stringify([b.measures.bbox, Math.round(b.measures.volume_mm3! * 1e3), state.looks.get(b.name)?.body?.color ?? null, weighed.find((w) => w.name === b.name)!.mass_g === 0])).sort();
};

const fileOf = (ops: DesignOps) => writeProject({ ...newProject(serializeLog(ops.entries(), "2027-01-01T00:00:00.000Z")), files: ops.assets.pick(ops.assetNames()) });
function opened(bytes: Uint8Array): DesignOps {
  const r = readDesignFile(bytes);
  if (!r.ok) throw new Error(r.what);
  const parsed = parseLog(r.project.log, loadableCommands(), loadedParamsError);
  if (!parsed.ok) throw new Error(parsed.error.what);
  const assets = new AssetStore();
  expect(assets.load(Object.entries(assetsOf(r.project)))).toEqual([]);
  return DesignOps.fromEntries(kernel, solver, parsed.log.entries.map((x) => x.entry), { assets });
}
const packed = (ops: DesignOps) => opened(fromBase64((must(ops.read("file.package", {})) as unknown as { nuocad: string }).nuocad)!);
const insert = (ops: DesignOps, inner: DesignOps, params: P = {}) => run(ops, "component.insert_design", { path: must(ops.addAsset(fileOf(inner))).asset, name: "Arm", link: { file: "/folder/arm.nuocad" }, ...params });
/** `inner` linked and broken: nothing of it looks or stands otherwise, and the file that is written opens the same. */
function broken(inner: DesignOps, params: P = {}): { ops: DesignOps; link: Record<string, any> } {
  const ops = design(), at = insert(ops, inner, params), was = looks(ops), link = run(ops, "component.break_link", { component: at.component }).break_link!;
  expect(looks(ops)).toEqual(was);
  expect(looks(opened(fileOf(ops)))).toEqual(was);
  return { ops, link };
}

describe("a broken link to a design something was deleted in", () => {
  it("keeps a copy of a pattern that was moved out, when the pattern's component is gone", () => {
    const inner = design(), c = part(inner, "Part");
    box(inner, "A", [0, 0, 0], [10, 10, 10]);
    run(inner, "solid.pattern.rectangular", { bodies: ["A"], dir1: [1, 0, 0], count1: 2, spacing1: 20 });
    run(inner, "component.move_bodies", { bodies: [inner.getState().bodies[1]!.name], component: "root" });
    leave(inner);
    run(inner, "component.delete", { component: c });
    expect(volumes(inner)).toEqual([1000]);
    expect(looks(packed(inner))).toEqual(looks(inner));
    expect(broken(inner, { structure: true }).link).toMatchObject({ history: true });
  });

  it("keeps a shell that was moved to another component", () => {
    const inner = design();
    const a = box(inner, "A", [0, 0, 0], [10, 10, 10]);
    const shell = run(inner, "solid.shell", { faces: [{ step: a, role: "+z" }], thickness: 1 }).feature!;
    const c = part(inner, "Case");
    leave(inner);
    run(inner, "component.move_features", { features: [a, shell], component: c });
    // 1000 less the 8 by 8 by 9 inside.
    expect(volumes(inner)).toEqual([424]);
    expect(broken(inner, { structure: true }).link).toMatchObject({ history: true });
  });

  it("keeps the properties, whatever they say", () => {
    const inner = design(), c = part(inner, "Part"), a = box(inner, "A", [0, 0, 0], [10, 10, 10]);
    leave(inner);
    box(inner, "B", [20, 0, 0], [5, 5, 5]);
    run(inner, "document.metadata.set", { values: { project: a } });
    run(inner, "component.delete", { component: c });
    const again = packed(inner);
    expect(looks(again)).toEqual(looks(inner));
    expect(JSON.stringify(must(again.read("document.metadata", {})))).toContain(a);
  });
});

describe("a broken link whose bodies were changed by the design that links it", () => {
  const two = () => design((d) => { box(d, "A", [0, 0, 0], [10, 10, 10]); box(d, "B", [20, 0, 0], [5, 5, 5]); });

  it("keeps the body that was moved out, its color and its mass", () => {
    const ops = design(), at = insert(ops, two());
    run(ops, "appearance.assign", { bodies: ["A"], color: "#ff0000" });
    run(ops, "body.mass", { body: "B", include: false });
    run(ops, "component.move_bodies", { bodies: ["A"], component: "root" });
    const was = looks(ops);
    expect(was.join(" ")).toContain("#ff0000");
    expect(was.filter((l) => l.endsWith("true]"))).toHaveLength(1);
    const home = ops.getState().bodies.map((b) => [b.name, b.component ?? null]);
    expect(run(ops, "component.break_link", { component: at.component }).break_link).toMatchObject({ history: true });
    expect(looks(ops)).toEqual(was);
    expect(ops.getState().bodies.map((b) => [b.name, b.component ?? null])).toEqual(home);
    // The file that is written then opens, with what the steps recorded of the new bodies.
    expect(looks(opened(fileOf(ops)))).toEqual(was);
  });

  it("does not bring a body back that went with a deleted component", () => {
    const ops = design(), c = part(ops, "Bin");
    leave(ops);
    const at = insert(ops, two());
    run(ops, "component.move_bodies", { bodies: ["A"], component: c });
    run(ops, "component.delete", { component: c });
    expect(volumes(ops)).toEqual([125]);
    run(ops, "component.break_link", { component: at.component });
    expect(volumes(ops)).toEqual([125]);
    expect(volumes(opened(fileOf(ops)))).toEqual([125]);
  });

  it("does not bring a body back that was used up in a deleted component", () => {
    const ops = design(), c = part(ops, "Bin");
    box(ops, "C", [0, 0, 5], [10, 10, 10]);
    leave(ops);
    const at = insert(ops, two());
    run(ops, "component.move_bodies", { bodies: ["A"], component: c });
    run(ops, "component.activate", { component: c });
    run(ops, "solid.combine", { target: "C", tools: ["A"], operation: "join" });
    leave(ops);
    run(ops, "component.delete", { component: c });
    expect(volumes(ops)).toEqual([125]);
    run(ops, "component.break_link", { component: at.component });
    expect(volumes(ops)).toEqual([125]);
  });
});

describe("a design linked in the design whose link is broken", () => {
  const arm = () => design((d) => { box(d, "Rod", [0, 0, 0], [10, 10, 10]); });

  it("keeps its one component, whose link can be updated and deleted", () => {
    const middle = design();
    insert(middle, arm(), { structure: true });
    const { ops, link } = broken(middle, { name: "Frame", structure: true });
    expect(link).toMatchObject({ history: true, nested_links: ["Arm"] });
    expect(componentNames(ops)).toEqual(["Arm", "Frame"]);
    const gone = ops.getState().components!.find((c) => c.name === "Arm")!.id;
    run(ops, "component.delete", { component: gone });
    expect(volumes(ops)).toEqual([]);
    expect(componentNames(ops)).toEqual(["Frame"]);
  });

  it("keeps its one component and where it stands when it is given other values", () => {
    const middle = design(), bar = design((d) => { run(d, "parameters.add", { name: "length", expression: "40 mm" }); box(d, "Bar", [0, 0, 0], ["length", 10, 5]); });
    // A body that is no feature's alone keeps the design inside a linked one, without its history.
    const at = insert(middle, bar, { structure: true, translate: [0, 0, 30] });
    run(middle, "timeline.suppress", { feature: run(middle, "solid.hole", { position: [5, 5, 35], direction: [0, 0, -1], diameter: 4, targets: ["Bar"] }).feature, suppressed: true });
    expect(at.component).toBeTruthy();
    const { ops } = broken(middle, { name: "Frame", structure: true });
    const inner = ops.foldedSteps().find((s) => s.command === "component.insert_design" && !s.retracted)!;
    must(ops.amend(inner.stepId, { parameters: { length: "50 mm" } }, meta(ops, "longer")));
    expect(volumes(ops)).toEqual([2500]);
    expect(componentNames(ops)).toEqual(["Arm", "Frame"]);
  });

  it("keeps a STEP file's own component, which is still renamed and moved with it", () => {
    const middle = design(), path = must(middle.addAsset(new Uint8Array(readFileSync("tests/fixtures/step/cylinder_twice.step")))).asset;
    run(middle, "file.insert_step", { path, name: "Pins", flatten: true, translate: [100, 0, 0] });
    const { ops } = broken(middle, { name: "Frame", structure: true }), step = ops.foldedSteps().find((s) => s.command === "file.insert_step" && !s.retracted)!;
    must(ops.amend(step.stepId, { name: "Bolts", translate: [200, 0, 0] }, meta(ops, "moved")));
    expect(componentNames(ops)).toEqual(["Bolts", "Frame"]);
    expect(new Set(ops.getState().bodies.map((b) => ops.getState().components!.find((c) => c.id === b.component)!.name))).toEqual(new Set(["Bolts"]));
    expect((ops.getState() as any).occurrences.find((o: any) => o.name.startsWith("Bolts")).transform[3]).toBe(200);
  });

  it("is broken too where its component was deleted", () => {
    const middle = design(), at = insert(middle, arm(), { structure: true });
    box(middle, "Own", [0, 0, 0], [5, 5, 5]);
    run(middle, "component.move_bodies", { bodies: ["Rod"], component: "root" });
    run(middle, "component.delete", { component: at.component });
    expect(volumes(middle)).toEqual([125, 1000]);
    expect(volumes(packed(middle))).toEqual([125, 1000]);
    const { ops } = broken(middle, { name: "Frame", structure: true });
    expect(volumes(ops)).toEqual([125, 1000]);
  });
});

describe("a linked design beside a deleted one with the same names", () => {
  it("can be given other values, packaged and broken", () => {
    const bar = design((d) => { run(d, "parameters.add", { name: "length", expression: "40 mm" }); box(d, "Bar", [0, 0, 0], ["length", 10, 5]); });
    const ops = design(), first = insert(ops, bar, { name: "One" }), second = insert(ops, bar, { name: "Two" });
    run(ops, "component.delete", { component: first.component });
    must(ops.amend(second.feature!, { parameters: { length: "50 mm" } }, meta(ops, "longer")));
    expect(volumes(ops)).toEqual([2500]);
    expect(volumes(packed(ops))).toEqual([2500]);
    run(ops, "component.break_link", { component: second.component });
    expect(volumes(ops)).toEqual([2500]);
  });
});

describe("a package", () => {
  /** The logs of a design file and of every design file in it. */
  const inside = (bytes: Uint8Array): string => { const r = readDesignFile(bytes); return r.ok ? r.project.log + Object.values(assetsOf(r.project)).map(inside).join("") : ""; };

  it("says nothing of the folders linked files lie in, in linked designs either", () => {
    const rod = design((d) => { box(d, "Rod", [0, 0, 0], [10, 10, 10]); }), frame = design();
    insert(frame, rod, { link: { file: "/home/me/secret/rod.nuocad" } });
    const ops = design(), c = part(ops, "Bin");
    const at = insert(ops, frame, { name: "Frame", link: { file: "/home/me/secret/frame.nuocad" } });
    run(ops, "component.move_bodies", { bodies: ["Rod"], component: "root" });
    leave(ops);
    run(ops, "component.delete", { component: c });
    expect(at.feature).toBeTruthy();
    const again = packed(ops);
    expect(looks(again)).toEqual(looks(ops));
    const texts = (bytes: Uint8Array): string => { const r = readDesignFile(bytes); return r.ok ? r.project.log + Object.entries(assetsOf(r.project)).map(([n, b]) => (n.endsWith(".nuocad") ? texts(b) : "")).join("") : ""; };
    expect(texts(fileOf(ops))).toContain("secret");
    expect(texts(fileOf(again))).not.toContain("secret");
  });

  it("says nothing of it in what a relink was done for", () => {
    const middle = design(), at = insert(middle, design((d) => { box(d, "Rod", [0, 0, 0], [10, 10, 10]); }), { structure: true });
    const path = must(middle.addAsset(fileOf(design((d) => { box(d, "Rod", [0, 0, 0], [10, 10, 12]); })))).asset, file = "/home/me/secret/rod$&.nuocad";
    must(middle.execute("component.apply_link_update", { updates: [{ step: at.feature, path, link: { file } }] }, meta(middle, `Relink Arm to ${file}`)));
    const ops = design();
    insert(ops, middle, { name: "Frame", structure: true });
    const rod = [...(ops as any).state.bodies.values()][0];
    run(ops, "appearance.assign", { faces: [{ step: rod.step, role: (ops as any).state.parts.get(rod.step)[0].topology.faces[0].role }], color: "#ff0000" });
    const text = inside(fileOf(packed(ops)));
    expect(text).toContain("Relink Arm to rod$&.nuocad");
    expect(text).not.toContain("secret");
  });

  it("says nothing of it in what an insert was done for, nor in a file that is only kept in a linked one", () => {
    const rod = design((d) => { box(d, "Rod", [0, 0, 0], [10, 10, 10]); }), file = "/home/me/secret/rod.nuocad", ops = design();
    must(ops.execute("component.insert_design", { path: must(ops.addAsset(fileOf(rod))).asset, link: { file } }, meta(ops, `Insert ${file}, which is "secret/rod.nuocad" here and ../secret/rod.nuocad there`)));
    expect(inside(fileOf(packed(ops)))).not.toContain("secret");
    const middle = design((d) => { box(d, "Plate", [0, 0, 0], [5, 5, 5]); }), held = must(middle.addAsset(fileOf(ops))).asset;
    const kept = (names: string[]) => writeProject({ ...newProject(serializeLog(middle.entries(), "2027-01-01T00:00:00.000Z")), files: middle.assets.pick(names) });
    const cleaned = (bytes: Uint8Array) => [...withoutPaths([], [["assets/m.nuocad", bytes]], placesIn([], [["assets/m.nuocad", bytes]])).files.values()][0]!;
    const one = kept([held]), r = readDesignFile(cleaned(one));
    expect(inside(one)).toContain("secret");
    expect(inside(cleaned(one))).not.toContain("secret");
    // Beside a copy of it that says nothing already, too.
    if (!r.ok) throw new Error(r.what);
    const both = kept([held, must(middle.addAsset(Object.values(assetsOf(r.project))[0]!)).asset]);
    expect(inside(both)).toContain("secret");
    expect(inside(cleaned(both))).not.toContain("secret");
  });

  it("opens again with a STEP file in a linked design", () => {
    const middle = design(), path = must(middle.addAsset(new Uint8Array(readFileSync("tests/fixtures/step/cylinder_twice.step")))).asset;
    run(middle, "file.insert_step", { path, name: "Pins", flatten: true });
    for (const p of [{}, { structure: true }]) {
      const ops = design();
      insert(ops, middle, { name: "Frame", ...p });
      expect(looks(packed(ops)).length).toBe(2);
      expect(volumes(packed(ops))).toEqual(volumes(ops));
    }
  });

  it("keeps properties that only look like a link", () => {
    const ops = design(), values = { "com.example.tool": { link: { file: "assembly.pdf", title: "Manual" } } };
    box(ops, "A", [0, 0, 0], [10, 10, 10]);
    run(ops, "document.metadata.set", { values });
    expect(JSON.stringify(must(packed(ops).read("document.metadata", {})))).toContain(JSON.stringify(values).slice(1, -1));
  });

  it("is made of a linked file whose last line was cut off, and of files linked very deep", () => {
    const entry = (link: P) => ({ kind: "op", command: "component.insert_design", params: { path: "assets/x", link } });
    let bytes = fileOf(design((d) => { insert(d, design((x) => { box(x, "Rod", [0, 0, 0], [10, 10, 10]); }), { link: { file: "/home/me/secret/0.nuocad" } }); }));
    for (let k = 0; k < 40; k++) {
      const outer = design(), name = must(outer.addAsset(bytes)).asset, log = serializeLog(design((d) => { box(d, "B", [0, 0, 0], [1, 1, 1]); }).entries(), "2027-01-01T00:00:00.000Z");
      bytes = writeProject({ ...newProject(`${log.trimEnd()}\n{"index":`), files: outer.assets.pick([name]) });
    }
    const said = [entry({ file: "/home/me/secret/a.nuocad" })], held: [string, Uint8Array][] = [["assets/x", new Uint8Array()], ["assets/deep.nuocad", bytes]];
    const { entries, files } = withoutPaths(said, held, placesIn(said, held));
    expect(entries).toEqual([{ kind: "op", command: "component.insert_design", params: { path: "assets/x" } }]);
    const texts = (b: Uint8Array): string => { const r = readDesignFile(b); return r.ok ? r.project.log + Object.values(assetsOf(r.project)).map(texts).join("") : ""; };
    expect(texts(bytes)).toContain("secret");
    const clean = texts([...files.values()][1]!);
    expect(clean).not.toContain("secret");
    expect(clean.split("solid.box").length).toBe(texts(bytes).split("solid.box").length);
  });
});

describe("a suppressed feature a component delete meets", () => {
  it("goes with a pattern that was wholly inside, and its parameter can be deleted", () => {
    const ops = design(), c = part(ops, "Part");
    run(ops, "parameters.add", { name: "gap", expression: "20 mm" });
    box(ops, "A", [0, 0, 0], [10, 10, 10]);
    const row = run(ops, "solid.pattern.rectangular", { bodies: ["A"], dir1: [1, 0, 0], count1: 2, spacing1: "gap" }).feature!;
    run(ops, "timeline.suppress", { feature: row, suppressed: true });
    leave(ops);
    run(ops, "component.delete", { component: c });
    run(ops, "parameters.delete", { name: "gap" });
  });

  it("keeps the parameter of a hole whose body was moved out", () => {
    const ops = design(), c = part(ops, "Part");
    run(ops, "parameters.add", { name: "d", expression: "4 mm" });
    box(ops, "A", [0, 0, 0], [10, 10, 10]);
    const h = run(ops, "solid.hole", { position: [5, 5, 10], direction: [0, 0, -1], diameter: "d" }).feature!;
    run(ops, "timeline.suppress", { feature: h, suppressed: true });
    run(ops, "component.move_bodies", { bodies: ["A"], component: "root" });
    leave(ops);
    run(ops, "component.delete", { component: c });
    expect(refused(ops.execute("parameters.delete", { name: "d" }, meta(ops, "no")), "BadParams").what).toContain("d");
    run(ops, "timeline.suppress", { feature: h, suppressed: false });
    expect(volumes(ops)).toEqual([Math.round((1000 - Math.PI * 4 * 10) * 1e3) / 1e3]);
  });
});

describe("a suppressed feature in a deleted component and a body outside", () => {
  const start = () => {
    const ops = design();
    box(ops, "A", [0, 0, 0], [10, 10, 10]);
    run(ops, "parameters.add", { name: "gap", expression: "4 mm" });
    return { ops, c: part(ops, "Holder") };
  };
  const end = (ops: DesignOps, c: string, feature: string) => { run(ops, "timeline.suppress", { feature, suppressed: true }); leave(ops); run(ops, "component.delete", { component: c }); };
  const bored = (n: number) => Math.round((1000 - n * Math.PI * 10) * 1e3) / 1e3;

  it("stays where it repeats a hole in the body", () => {
    const { ops, c } = start();
    const h = run(ops, "solid.hole", { position: [3, 5, 10], direction: [0, 0, -1], diameter: 2, targets: ["A"] }).feature!;
    const row = run(ops, "solid.pattern.rectangular", { features: [h], dir1: [1, 0, 0], count1: 2, spacing1: "gap" }).feature!;
    end(ops, c, row);
    expect(volumes(ops)).toEqual([bored(1)]);
    run(ops, "timeline.suppress", { feature: row, suppressed: false });
    expect(volumes(ops)).toEqual([bored(2)]);
  });

  it("stays where it takes the body out of the design, named or by its feature, and is a feature like any other then", () => {
    for (const by of ["bodies", "body_features"]) for (const asleep of [true, false]) {
      const { ops, c } = start(), gone = run(ops, "solid.remove", { [by]: [by === "bodies" ? "A" : ops.foldedSteps()[0]!.stepId] }).feature!;
      if (asleep) end(ops, c, gone);
      else { leave(ops); run(ops, "component.delete", { component: c }); }
      for (const suppressed of asleep ? [true, false, true, false] : [false, true, false]) {
        if (volumes(ops).length !== (suppressed ? 1 : 0)) run(ops, "timeline.suppress", { feature: gone, suppressed });
        expect(volumes(ops)).toEqual(suppressed ? [1000] : []);
      }
    }
  });

  it("goes where it only copied the body", () => {
    const { ops, c } = start();
    end(ops, c, run(ops, "solid.move", { bodies: ["A"], translate: ["gap", 0, 0], copy: true, name: "B" }).feature!);
    run(ops, "parameters.delete", { name: "gap" });
    expect(volumes(ops)).toEqual([1000]);
  });
});

describe("a suppressed link with features of the design's own in its component", () => {
  it("is packaged with them suppressed, and one unsuppress of each brings them back", () => {
    const ops = design(), at = insert(ops, design((d) => { box(d, "Rod", [0, 0, 0], [10, 10, 10]); }), { structure: true });
    box(ops, "Root", [50, 0, 0], [3, 3, 3]);
    run(ops, "component.activate", { component: at.component });
    box(ops, "Own", [20, 0, 0], [5, 5, 5]);
    leave(ops);
    run(ops, "timeline.suppress", { feature: at.feature, suppressed: true });
    expect(volumes(ops)).toEqual([27]);
    const again = packed(ops);
    expect(volumes(again)).toEqual([27]);
    for (const s of again.foldedSteps().filter((x) => x.suppressed && x.command.startsWith("solid."))) run(again, "timeline.suppress", { feature: s.stepId, suppressed: false });
    expect(volumes(again)).toEqual([27, 125, 1000]);
  });
});
