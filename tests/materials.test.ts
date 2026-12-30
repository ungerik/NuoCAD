// Physical materials and mass: material.*, body.mass, component.physical_override and inspect.center_of_mass, and what
// component.properties, occurrence.properties, inspect.measure, assembly.bom and appearance.* say of them, called as an
// agent calls them. The oracle cases are upstream's at 0b976da3bc2406ccde5b057f049805e1a13a8ab6 (MIT OR Apache-2.0,
// taken under MIT): crates/engine/src/cmd/component_properties_tests.rs, bom_tests.rs, component_clone_tests.rs and the
// centre of mass cases of crates/engine/src/tests.rs. tests/material-card.test.ts has the engineering card's checks.

import { describe, expect, it } from "vitest";
import { PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import { BUILT_IN, materialDecidedError } from "../src/ops/materials.js";
import { box, expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

type Row = Record<string, unknown> & { definition: string; material: string; mass_g?: number | null; children?: Row[] };
type Bom = { rows: Row[]; total_mass_g?: number | null; mass: boolean; text?: string };
type Center = { center: number[]; volume: number; mass_g: number; bodies: { body: string; path?: string[]; center: number[]; volume: number; material: string; mass_g: number }[]; without_material: string[]; skipped: { body: string; reason: string }[] };

const design = () => new PilotCadOps(kernel, solver);
const run = (ops: PilotCadOps, id: string, params: Record<string, unknown>): OpResult => must(ops.execute(id, params, meta(ops, id)));
const no = (ops: PilotCadOps, id: string, params: Record<string, unknown>) => {
  const before = ops.revision, e = refused(ops.execute(id, params, meta(ops, id)), "BadParams");
  expect(ops.revision, `${id} ${JSON.stringify(params)}`).toBe(before);
  return e.what;
};
const read = <T>(ops: PilotCadOps, id: string, params: Record<string, unknown> = {}) => must(ops.read(id, params)) as T;
const props = (ops: PilotCadOps, component: unknown = "root", more: Record<string, unknown> = {}) => must(ops.component.properties({ component, ...more } as never));
const center = (ops: PilotCadOps, params: Record<string, unknown> = {}) => read<Center>(ops, "inspect.center_of_mass", params);
const block = (ops: PilotCadOps, name: string, corner: [number, number, number], size: [number, number, number]) => run(ops, "solid.box", { length: size[0], width: size[1], height: size[2], corner, operation: "new", name });
const cube = (ops: PilotCadOps, name: string, x = 0) => block(ops, name, [x, 0, 0], [10, 10, 10]);
const part = (ops: PilotCadOps, name: string, parent = "root") => run(ops, "component.create", { name, parent }).component!;
/** The one body `make` adds. */
const added = (ops: PilotCadOps, make: () => unknown): string => {
  const names = () => ops.getState().bodies.map((b) => b.name), before = names();
  make();
  return names().find((n) => !before.includes(n))!;
};
const assign = (ops: PilotCadOps, material: string, ...bodies: string[]) => run(ops, "material.assign", { material, bodies });
/** What `body` shows in the view. */
const shown = (ops: PilotCadOps, body: string) => ops.displayBodies().find((b) => b.name === body)?.looks?.body;
/** Gives the body a step made another name. */
const rename = (ops: PilotCadOps, made: OpResult, name: string) => must(ops.amend(made.feature!, { name }, meta(ops, "a new name")));
const materialsOf = (ops: PilotCadOps) => Object.fromEntries(props(ops).bodies.map((b) => [b.name, b.material]));

describe("material.list and material.inspect", () => {
  it("lists upstream's fourteen materials with their densities, then the design's", () => {
    const ops = design();
    const list = () => read<{ materials: { name: string; density_g_cm3: number; user?: boolean }[] }>(ops, "material.list").materials;
    expect(Object.fromEntries(list().map((m) => [m.name, m.density_g_cm3]))).toMatchObject({ Default: 1.29, Steel: 7.85, Aluminum: 2.7, Oak: 0.75 });
    expect(list()).toHaveLength(BUILT_IN.length);
    run(ops, "material.create", { name: "Rubber", density_g_cm3: 1.5, color: "#1c1c1c" });
    expect(list()).toHaveLength(BUILT_IN.length + 1);
    expect(list().at(-1)).toMatchObject({ name: "Rubber", density_g_cm3: 1.5, user: true });
  });

  it("compares the assigned density with the card's, which never weighs anything", () => {
    const ops = design();
    cube(ops, "Slat");
    const physical_card = { schema_version: 1, designation: "Test wood", family: "wood", sources: [{ id: "s", title: "Synthetic", kind: "illustrative" }], properties: [{ data: { kind: "density", kg_m3: 700 }, source_id: "s" }] };
    run(ops, "material.create", { name: "Walnut", density_g_cm3: 0.8, physical_card });
    assign(ops, "Walnut", "Slat");
    const r = read<{ density_comparison: Record<string, unknown> }>(ops, "material.inspect", { material: "walnut" });
    expect(Object.values(r.density_comparison)).toEqual(expect.arrayContaining([800, 700]));
    expectClose(props(ops).total.mass_g, 0.8);
    expect(ops.read("material.inspect", { material: "Unobtainium" }).ok).toBe(false);
  });
});

describe("a design's own material", () => {
  it("sets the mass and the look of its bodies, and is edited, renamed and deleted, each step undone", () => {
    const ops = design(), mass = () => props(ops).total.mass_g;
    cube(ops, "Pad");
    expect(no(ops, "material.edit", { material: "Rubber", density_g_cm3: 1.2 })).toContain("Rubber");
    expect(run(ops, "material.create", { name: "Rubber", density_g_cm3: 1.5, color: "#1c1c1c" }).material).toMatchObject({ appearance: { color: "#1c1c1c" } });
    assign(ops, "rubber", "Pad");
    expectClose(mass(), 1.5);
    expect(shown(ops, "Pad")).toMatchObject({ color: "#1c1c1c" });
    run(ops, "material.edit", { material: "Rubber", density_g_cm3: 1.2, name: "Foot Rubber" });
    expectClose(mass(), 1.2);
    expect(materialsOf(ops)).toEqual({ Pad: "Foot Rubber" });
    must(ops.undo(meta(ops, "undo")));
    expectClose(mass(), 1.5);
    expect(materialsOf(ops)).toEqual({ Pad: "Rubber" });
    must(ops.redo(meta(ops, "redo")));
    expect(no(ops, "material.delete", { material: "Foot Rubber" })).toContain("body `Pad`");
    run(ops, "material.delete", { material: "Foot Rubber", replace: "Oak" });
    expectClose(mass(), 0.75);
    no(ops, "material.assign", { bodies: ["Pad"], material: "Foot Rubber" });
    must(ops.undo(meta(ops, "undo")));
    expectClose(mass(), 1.2);
  });

  it("keeps its look when only the opacity changes, and needs a colour to have one", () => {
    const ops = design(), look = (name: string) => read<{ appearance: unknown }>(ops, "material.inspect", { material: name }).appearance;
    run(ops, "material.create", { name: "Rubber", density_g_cm3: 1.5, color: "#1c1c1c" });
    run(ops, "material.edit", { material: "Rubber", opacity: 0.4, name: "Foot Rubber" });
    expect(look("Foot Rubber")).toEqual({ name: "Foot Rubber", color: "#1c1c1c", opacity: 0.4 });
    run(ops, "material.create", { name: "Shell", density_g_cm3: 1.05, appearance: "ABS - Red" });
    run(ops, "material.edit", { material: "Shell", opacity: 0.5 });
    expect(look("Shell")).toEqual({ name: "ABS - Red", color: "#c42828", opacity: 0.5 });
    run(ops, "material.create", { name: "Walnut", density_g_cm3: 0.65 });
    expect(no(ops, "material.edit", { material: "Walnut", opacity: 0.5 })).toContain("give `color` too");
    expect(no(ops, "material.create", { name: "Mist", density_g_cm3: 1, opacity: 0.5 })).toContain("give `color` too");
    expect(no(ops, "material.create", { name: "Frame", density_g_cm3: 7.85, pbr: {} })).toContain("pbr");
  });

  it("refuses bad names, densities and looks before anything changes", () => {
    const ops = design();
    run(ops, "material.create", { name: "Walnut", density_g_cm3: 0.65 });
    for (const p of [
      { name: "Steel", density_g_cm3: 1 }, { name: "walnut", density_g_cm3: 1 }, { name: "  ", density_g_cm3: 1 }, { name: "x".repeat(129), density_g_cm3: 1 },
      { name: "Leather", density_g_cm3: 0 }, { name: "Leather", density_g_cm3: -1 }, { name: "Leather", density_g_cm3: 1e9 }, { name: "Leather", density_g_cm3: "heavy" }, { name: "Leather" },
      { name: "Leather", density_g_cm3: 0.9, color: "#zzzzzz" }, { name: "Leather", density_g_cm3: 0.9, appearance: "No Such Look" }, { name: "Leather", density_g_cm3: 0.9, opacity: 0.5 },
    ]) no(ops, "material.create", p);
    for (const p of [{ material: "Steel", density_g_cm3: 1 }, { material: "Walnut", name: "Oak" }, { material: "Walnut", density_g_cm3: 0 }]) no(ops, "material.edit", p);
    no(ops, "material.delete", { material: "Steel" });
  });

  it("is saved with the design, and follows its bodies through a rename", () => {
    const ops = design();
    const tab = cube(ops, "Tab");
    run(ops, "material.create", { name: "Leather", density_g_cm3: 0.86, appearance: "Rubber - Black" });
    assign(ops, "Leather", "Tab");
    rename(ops, tab, "Flap");
    const back = reopened(ops);
    expect(materialsOf(back)).toEqual({ Flap: "Leather" });
    expectClose(props(back).total.mass_g, 0.86);
    expect(shown(back, "Flap")?.name).toBe("Rubber - Black");
    run(back, "material.edit", { material: "Leather", density_g_cm3: 0.9 });
    expectClose(props(back).total.mass_g, 0.9);
  });
});

describe("material.assign", () => {
  it("takes a component's own bodies, and Default takes the material away", () => {
    const ops = design();
    part(ops, "Frame");
    cube(ops, "Rail");
    part(ops, "Clip", "Frame");
    cube(ops, "Spring", 20);
    expect(run(ops, "material.assign", { component: "Frame", material: "Steel" }).material).toEqual({ bodies: ["Rail"], material: "Steel" });
    expect(materialsOf(ops)).toEqual({ Rail: "Steel", Spring: "Default" });
    // The same again changes nothing and adds no step.
    const before = ops.entries().length;
    assign(ops, "steel", "Rail");
    expect(ops.entries().length).toBe(before);
    assign(ops, "Default", "Rail");
    expect(center(ops).without_material.sort()).toEqual(["Rail", "Spring"]);
    no(ops, "material.assign", { material: "Steel" });
    no(ops, "material.assign", { material: "Steel", bodies: ["Nope"] });
    no(ops, "material.assign", { material: "Steel", bodies: ["Rail"], component: "Frame" });
    expect(no(ops, "material.assign", { bodies: ["Rail"], entry: "x" })).toContain("library");
  });

  it("goes with a pattern's copies and a split's pieces, and an amend that rebuilds the body keeps it", () => {
    const ops = design();
    const { extrude } = box(ops, { p1: [10, 10], distance: 10, name: "Bar" });
    assign(ops, "Steel", "Bar");
    run(ops, "solid.pattern.rectangular", { bodies: ["Bar"], dir1: [1, 0, 0], count1: 3, spacing1: 20 });
    expect(Object.values(materialsOf(ops))).toEqual(["Steel", "Steel", "Steel"]);
    // The copies follow the body they were made of.
    assign(ops, "Aluminum", "Bar");
    expect(new Set(Object.values(materialsOf(ops)))).toEqual(new Set(["Aluminum"]));
    run(ops, "solid.split_body", { body: "Bar", plane: { origin: [0, 0, 4], normal: [0, 0, 1] } });
    expect(Object.values(materialsOf(ops))).toEqual(["Aluminum", "Aluminum", "Aluminum", "Aluminum"]);
    expectClose(props(ops).total.mass_g, 3 * 2.7);
    must(ops.amend(extrude.feature!, { distance: 20, name: "Bar" }, meta(ops, "taller")));
    expectClose(props(ops).total.mass_g, 6 * 2.7);
  });

  it("goes with a component mirrored to the other hand, also when its source is changed after it (upstream copy_material_sources)", () => {
    const ops = design();
    const component = part(ops, "Arm");
    cube(ops, "Link");
    run(ops, "component.activate", { component: "root" });
    assign(ops, "Steel", "Link");
    run(ops, "component.mirror", { components: ["Arm"], plane: "YZ", as: "opposite_hand" });
    const other = [...props(ops).bodies].find((b) => b.name !== "Link")!.name;
    expect(materialsOf(ops)).toEqual({ Link: "Steel", [other]: "Steel" });
    expectClose([props(ops).total.mass_g, center(ops).mass_g], [15.7, 15.7]);
    // A step of the source's component after Default was given to the mirrored body: the mirror waits for it in the
    // replay, and Default stays all the same.
    assign(ops, "Default", other);
    run(ops, "component.activate", { component });
    run(ops, "solid.box", { length: 5, width: 5, height: 5, corner: [0, 0, 10], operation: "join", targets: ["Link"] });
    for (const o of [ops, reopened(ops)]) expect(materialsOf(o)).toEqual({ Link: "Steel", [other]: "Default" });
  });

  // Finishing the sketch builds the body and its copies after every material step logged before it.
  it.each<[string, (ops: PilotCadOps, copied: () => string) => void]>([
    ["the body left out after it was copied", (ops, copied) => (copied(), run(ops, "body.mass", { body: "Bar", include: false }))],
    ["a copy of a body left out counted again", (ops, copied) => {
      run(ops, "body.mass", { body: "Bar", include: false });
      run(ops, "body.mass", { body: copied(), include: true });
    }],
    ["a copy set back to Default", (ops, copied) => {
      assign(ops, "Steel", "Bar");
      assign(ops, "Default", copied());
    }],
    ["a copy that follows the body given a material with it", (ops, copied) => {
      assign(ops, "Steel", "Bar", copied());
      assign(ops, "Oak", "Bar");
    }],
    ["the body given another material after it was split", (ops) => {
      assign(ops, "Steel", "Bar");
      run(ops, "solid.split_body", { body: "Bar", plane: { origin: [0, 0, 5], normal: [0, 0, 1] } });
      assign(ops, "Oak", "Bar");
    }],
  ])("stays as it is when the body's sketch is opened again: %s", (_, make) => {
    for (const copy of [
      (ops: PilotCadOps) => run(ops, "solid.pattern.rectangular", { bodies: ["Bar"], dir1: [1, 0, 0], count1: 2, spacing1: 20 }),
      (ops: PilotCadOps) => run(ops, "solid.move", { bodies: ["Bar"], translate: [20, 0, 0], copy: true }),
    ]) {
      const ops = design();
      const sketch = box(ops, { p1: [10, 10], distance: 10, name: "Bar" }).sketch.feature!;
      make(ops, () => added(ops, () => copy(ops)));
      const now = (o = ops) => (must(o.inspect.measure({})) as { bodies: { name: string; material: string; mass_g: number; left_out?: true }[] }).bodies.map((b) => [b.name, b.material, b.left_out ?? false, Number(b.mass_g.toFixed(6))]);
      const before = now();
      expect(before).toHaveLength(2);
      run(ops, "sketch.edit", { sketch });
      run(ops, "sketch.finish", {});
      expect(now()).toEqual(before);
      expect(now(reopened(ops))).toEqual(before);
    }
  });

  it("names a copy set back to Default as weighed by a guess", () => {
    const ops = design();
    cube(ops, "Bar");
    assign(ops, "Steel", "Bar");
    const copy = added(ops, () => run(ops, "solid.pattern.rectangular", { bodies: ["Bar"], dir1: [1, 0, 0], count1: 2, spacing1: 20 }));
    assign(ops, "Default", copy);
    const c = center(ops);
    expectClose(c.mass_g, 7.85 + 1.29);
    expect(c.without_material).toEqual([copy]);
  });
});

describe("material steps of a file or of a changed history", () => {
  it("gives a name that came back a number when it was given again since", () => {
    const ops = design();
    cube(ops, "A");
    cube(ops, "B", 20);
    run(ops, "material.create", { name: "Foo", density_g_cm3: 2 });
    assign(ops, "Foo", "A");
    const renamed = run(ops, "material.edit", { material: "Foo", name: "Bar" });
    run(ops, "material.create", { name: "Foo", density_g_cm3: 5 });
    assign(ops, "Foo", "B");
    must(ops.retract(renamed.feature!, meta(ops, "not Bar after all")));
    const own = (read<{ materials: { name: string; density_g_cm3: number; user?: true }[] }>(ops, "material.list").materials).filter((m) => m.user);
    expect(own.map((m) => [m.name, m.density_g_cm3])).toEqual([["Foo", 2], ["Foo (2)", 5]]);
    expect(materialsOf(ops)).toEqual({ A: "Foo", B: "Foo (2)" });
    run(ops, "material.edit", { material: "Foo (2)", density_g_cm3: 6 });
    expectClose(props(ops).total.mass_g, 8);
  });

  it("keeps a numbered name within the length a name can have", () => {
    const ops = design(), long = `${"X".repeat(124)}Ä12`;
    run(ops, "material.create", { name: long, density_g_cm3: 2 });
    const renamed = run(ops, "material.edit", { material: long, name: "Bar" });
    run(ops, "material.create", { name: long, density_g_cm3: 5 });
    must(ops.retract(renamed.feature!, meta(ops, "not Bar after all")));
    expect(read<{ materials: { name: string }[] }>(ops, "material.list").materials.slice(-2).map((m) => m.name)).toEqual([long, `${"X".repeat(124)} (2)`]);
  });

  it("leaves a requirement's answer as it is when a material step of a file fails, as it builds no geometry", () => {
    const ops = design();
    cube(ops, "A");
    cube(ops, "B", 20);
    run(ops, "requirement.clearance", { a: "A", b: "B", min_mm: 5, prose: "they stand apart" });
    assign(ops, "Steel", "A");
    const entries = ops.entries().map((e) => structuredClone(e.entry));
    (entries.at(-1) as unknown as { decided: unknown }).decided = { material: 5 };
    const state = PilotCadOps.fromEntries(kernel, solver, entries).getState();
    expect(state.steps.filter((s) => s.status === "failed").map((s) => s.command)).toEqual(["material.assign"]);
    expect(state.requirements).toMatchObject({ pass: 1, unknown: 0 });
  });

  it("refuses what no material step records: another material's id, a card that is none, a look out of range", () => {
    const card = { schema_version: 1, designation: "X", family: "metal", sources: [], properties: [] };
    const made = { name: "Foo", density: 2, look: null, card: null };
    expect(materialDecidedError("material.create", made)).toBeNull();
    expect(materialDecidedError("material.create", { ...made, card })).toBeNull();
    expect(materialDecidedError("material.edit", { material: "a", set: { density: 3 } })).toBeNull();
    expect(materialDecidedError("material.edit", { material: "a", set: { id: "b", density: 3 } })).toContain("set");
    for (const bad of [{ ...card, properties: "" }, { ...card, family: 7 }, { ...card, properties: [{ data: {}, source_id: "s" }] }, {}, []]) expect(materialDecidedError("material.create", { ...made, card: bad }), JSON.stringify(bad)).toContain("card");
    expect(materialDecidedError("material.create", { ...made, look: { name: "x", color: "#112233", opacity: 99 } })).toContain("look");
    expect(materialDecidedError("material.assign", { material: { builtIn: "Steel" }, bodies: [], each: "yes" })).not.toBeNull();
  });
});

describe("mass and centre of mass", () => {
  it("gives a box's centre, and weighs by density (upstream inspect.center_of_mass)", () => {
    const one = design();
    block(one, "Box", [1, 2, 3], [10, 20, 30]);
    const r = center(one);
    expectClose(r.center, [6, 12, 18]);
    expectClose(r.volume, 6000);
    expectClose(r.mass_g, 7.74);
    expect(r.without_material).toEqual(["Box"]);
    const two = design();
    cube(two, "A");
    cube(two, "B", 100);
    for (const [name, density_g_cm3, body] of [["Light", 2, "A"], ["Heavy", 8, "B"]] as const) {
      run(two, "material.create", { name, density_g_cm3 });
      assign(two, name, body);
    }
    expectClose(center(two).center[0]!, 85);
    expect(center(two).without_material).toEqual([]);
    // Densities near the smallest a number holds still weigh against each other.
    run(two, "material.edit", { material: "Light", density_g_cm3: 1e-310 });
    run(two, "material.edit", { material: "Heavy", density_g_cm3: 3e-310 });
    expectClose(center(two).center[0]!, 80);
    expectClose(center(two, { bodies: ["A"] }).center, [5, 5, 5]);
    expectClose(center(two, { bodies: "B" }).center, [105, 5, 5]);
    for (const bodies of ["Nope", ["A", "Nope"]]) expect(two.read("inspect.center_of_mass", { bodies })).toMatchObject({ ok: false, error: { code: "UnresolvedReference" } });
    expect(design().read("inspect.center_of_mass", {}).ok).toBe(false);
  });

  it("counts every placement of a component, with the materials of the bodies placed", () => {
    const ops = design();
    const component = part(ops, "Block");
    cube(ops, "Cube");
    assign(ops, "Steel", "Cube");
    const copy = run(ops, "occurrence.copy", { component, translate: [20, 0, 0] });
    const root = props(ops);
    expect(root.body_count).toBe(2);
    expectClose(root.total.mass_g, 2 * 7.85);
    expectClose(root.total.volume_mm3, 2000);
    expectClose(root.total.center_of_mass![0], 15);
    expectClose(root.total.first_moment_g_mm[0], 15 * 15.7);
    expectClose(props(ops, component).total.center_of_mass![0], 5);
    const second = must(ops.occurrence.properties({ occurrence: copy.occurrence! }));
    expectClose(second.total.center_of_mass![0], 25);
    expect(second.bodies[0]).toMatchObject({ material: "Steel", density_g_cm3: 7.85 });
    const c = center(ops);
    expect(c.bodies.map((b) => [b.body, b.path?.length])).toEqual([["Cube", 1], ["Cube", 1]]);
    expectClose([c.center[0]!, c.mass_g], [15, 15.7]);
  });

  it("leaves out a reference part below the one measured, which counts when asked for", () => {
    const ops = design();
    part(ops, "Block");
    cube(ops, "Steel cube");
    assign(ops, "Steel", "Steel cube");
    part(ops, "Fixture");
    cube(ops, "Jig", 20);
    part(ops, "Pin", "Fixture");
    cube(ops, "Dowel", 40);
    const all = props(ops);
    expect(all.body_count).toBe(3);
    expectClose(all.total.mass_g, 7.85 + 1.29 + 1.29);
    expectClose(all.total.center_of_mass![0], (5 * 7.85 + 25 * 1.29 + 45 * 1.29) / 10.43);
    run(ops, "component.metadata.set", { component: "Fixture", bom_type: "reference" });
    const only = props(ops);
    expect(only.bodies.map((b) => b.name)).toEqual(["Steel cube"]);
    expectClose([only.total.mass_g, only.total.volume_mm3, only.total.area_mm2, only.total.center_of_mass![0], only.total.bbox!.max[0]], [7.85, 1000, 600, 5, 10]);
    const fixture = props(ops, "Fixture");
    expect(fixture.body_count).toBe(2);
    expectClose([fixture.total.mass_g, fixture.total.center_of_mass![0]], [2.58, 35]);
    expectClose(props(ops, "Pin").total.mass_g, 1.29);
  });

  it("weighs nothing for a body left out by body.mass, names it, and counts it again", () => {
    const ops = design();
    const cable = cube(ops, "Cable");
    cube(ops, "Block", 20);
    expect(run(ops, "body.mass", { body: "Cable", include: false }).material).toEqual({ bodies: ["Cable"], include: false });
    rename(ops, cable, "Tendon");
    const p = props(ops);
    expect([p.left_out, p.bodies.map((b) => b.name)]).toEqual([["Tendon"], ["Block"]]);
    expectClose([p.total.mass_g, p.total.center_of_mass![0]], [1.29, 25]);
    expect(center(ops).skipped).toEqual([{ body: "Tendon", reason: expect.stringContaining("left out") }]);
    const measured = must(ops.inspect.measure({})) as { bodies: { name: string; mass_g: number | null }[] };
    expect(measured.bodies.map((b) => [b.name, Number(b.mass_g!.toFixed(6))])).toEqual([["Tendon", 0], ["Block", 1.29]]);
    run(ops, "body.mass", { bodies: ["Tendon"], include: true });
    expectClose(props(ops).total.mass_g, 2.58);
    for (const bad of [{ include: false }, { bodies: [], include: false }, { body: "Nope", include: false }, { body: "Block", bodies: ["Block"], include: false }, { body: "Block" }]) no(ops, "body.mass", bad);
  });

  // Upstream a_body_given_a_mass_weighs_it (component_properties_tests.rs at ca999a7d371d, #39806).
  it("weighs a body given a mass as that, wherever a mass is worked out, and by its material again with null", () => {
    const ops = design();
    const component = part(ops, "Link");
    const made = block(ops, "Bearing", [0, 0, 0], [10, 10, 10]);
    cube(ops, "Shaft", 20);
    const before = props(ops, component);
    expect(run(ops, "body.mass", { body: "Bearing", mass: 0.25 }).material).toEqual({ bodies: ["Bearing"], include: true, mass: 0.25 });
    const check = (o: PilotCadOps, name: string) => {
      const p = props(o, component), row = p.bodies.find((b) => b.name === name)!;
      expectClose([p.total.mass_g, row.mass_g!, p.total.center_of_mass![0]], [251.29, 250, (250 * 5 + 1.29 * 25) / 251.29]);
      // It keeps its material and its density, and its centre of mass is its shape's.
      expect(row).toMatchObject({ material: "Default", density_g_cm3: 1.29, mass_given: true, center_of_mass: before.bodies[0]!.center_of_mass });
      expect(p.bodies.find((b) => b.name === "Shaft")!.mass_given).toBeUndefined();
      const c = center(o);
      expectClose([c.mass_g, c.center[0]!], [251.29, p.total.center_of_mass![0]]);
      expect(c.without_material).toEqual(["Shaft"]);
      const measured = must(o.inspect.measure({ body: name })) as { bodies: { mass_g: number; material: string; mass_given?: true }[] };
      expect(measured.bodies[0]).toMatchObject({ mass_g: 250, material: "Default", mass_given: true });
      expect(read(o, "assembly.bom", { mass: true })).toMatchObject({ without_material: ["Shaft"], total_mass_g: expect.closeTo(251.29, 6) });
    };
    check(ops, "Bearing");
    rename(ops, made, "608ZZ");
    // An earlier step amended: the shape changes, the mass given does not.
    must(ops.amend(made.feature!, { length: 10 }, meta(ops, "the same size again")));
    for (const o of [ops, reopened(ops)]) check(o, "608ZZ");
    for (const bad of [
      { bodies: ["608ZZ"], mass: 1 }, { component, mass: 1 }, { body: "608ZZ", mass: 0 }, { body: "608ZZ", mass: -1 }, { body: "608ZZ", mass: 1.1e9 }, { body: "608ZZ", mass: "heavy" }, { body: "608ZZ", mass: 1, include: false }, { body: "608ZZ", include: null },
    ]) no(ops, "body.mass", bad);
    expect(run(ops, "body.mass", { body: "608ZZ", mass: null }).material).toEqual({ bodies: ["608ZZ"], include: true });
    expectClose(props(ops, component).total.mass_g, before.total.mass_g);
    // Left out it weighs nothing and forgets the mass; given one it counts again.
    run(ops, "body.mass", { body: "608ZZ", mass: 2 });
    run(ops, "body.mass", { body: "608ZZ", include: false });
    expectClose(props(ops, component).total.mass_g, 1.29);
    run(ops, "body.mass", { body: "608ZZ", include: true });
    expectClose(props(ops, component).total.mass_g, 2.58);
    run(ops, "body.mass", { body: "608ZZ", include: false });
    run(ops, "body.mass", { body: "608ZZ", mass: 2 });
    expectClose(props(ops, component).total.mass_g, 2001.29);
  });

  it("gives the copies of a pattern, a move, a mirror and an independent copy the mass of their body (upstream)", () => {
    const ops = design();
    const component = part(ops, "Arm");
    cube(ops, "Bolt", 20);
    run(ops, "body.mass", { body: "Bolt", mass: 2.93 });
    run(ops, "solid.pattern.rectangular", { bodies: ["Bolt"], dir1: [0, 1, 0], count1: 2, spacing1: 20 });
    run(ops, "solid.move", { bodies: ["Bolt"], translate: [0, 40, 0], copy: true });
    run(ops, "solid.mirror", { bodies: ["Bolt"], plane: "YZ" });
    const grams = (o: PilotCadOps, c = component) => props(o, c).bodies.map((b) => Number(b.mass_g!.toFixed(6)));
    for (const o of [ops, reopened(ops)]) expect(grams(o)).toEqual([2930, 2930, 2930, 2930]);
    run(ops, "component.activate", { component: "root" });
    // The original's mass set anew is its own; an independent copy of the component has each body's as it is.
    run(ops, "body.mass", { body: "Bolt", mass: 1 });
    const copy = run(ops, "component.paste_new", { component, translate: [0, 90, 0] }).component!;
    run(ops, "body.mass", { body: "Bolt", mass: null });
    const later = run(ops, "component.paste_new", { component, translate: [0, 190, 0] }).component!;
    for (const o of [ops, reopened(ops)]) {
      expect(grams(o, copy).sort()).toEqual([1000, 2930, 2930, 2930]);
      expect(grams(o, later).sort()).toEqual([1.29, 2930, 2930, 2930]);
    }
  });

  it("gives a mirrored component's bodies the mass of theirs", () => {
    const ops = design();
    const component = part(ops, "Arm");
    cube(ops, "Motor", 20);
    run(ops, "component.activate", { component: "root" });
    run(ops, "body.mass", { body: "Motor", mass: 0.4 });
    const mirrored = added(ops, () => run(ops, "component.mirror", { components: [component], plane: "YZ", as: "opposite_hand" }));
    for (const o of [ops, reopened(ops)]) expectClose(props(o).bodies.find((b) => b.name === mirrored)!.mass_g!, 400);
  });

  it("leaves the copies of a body left out of the mass out too, a mirrored body too, but a split's piece counts (upstream)", () => {
    const ops = design();
    const left = () => props(ops).left_out;
    cube(ops, "Cable");
    run(ops, "body.mass", { body: "Cable", include: false });
    const copy = added(ops, () => run(ops, "solid.pattern.rectangular", { bodies: ["Cable"], dir1: [1, 0, 0], count1: 2, spacing1: 20 }));
    const moved = added(ops, () => run(ops, "solid.move", { bodies: ["Cable"], translate: [0, 20, 0], copy: true }));
    expect(left()).toEqual(["Cable", copy, moved]);
    // What is set on the copy, or on the body it is of, later is that body's alone.
    run(ops, "body.mass", { body: "Cable", include: true });
    expect(left()).toEqual([copy, moved]);
    run(ops, "body.mass", { body: copy, include: true });
    expect(left()).toEqual([moved]);
    run(ops, "body.mass", { body: "Cable", include: false });
    run(ops, "solid.mirror", { bodies: ["Cable"], plane: "YZ" });
    run(ops, "solid.split_body", { body: "Cable", plane: { origin: [0, 0, 5], normal: [0, 0, 1] } });
    expect(left()).toHaveLength(3);
    expectClose(props(ops).total.mass_g, 1.29 * 1.5);
    // A mirror saved before #39806 was ported says nothing of it: its copy counts, as it did.
    const saved = (text: string) => {
      expect(text).toContain('"left_out":true');
      return text.replaceAll(',"left_out":true', "").replaceAll('"left_out":true,', "");
    };
    const old = reopened(ops, { edit: saved });
    expect(old.entries()).not.toEqual(ops.entries());
    expect(props(old).left_out).toHaveLength(2);
    expect(props(reopened(ops)).left_out).toHaveLength(3);
  });

  it("asks again whether a mirrored copy counts when an edit makes it a copy of another body", () => {
    const ops = design();
    cube(ops, "Cable");
    cube(ops, "Block", 20);
    run(ops, "body.mass", { body: "Cable", include: false });
    const copy = run(ops, "solid.mirror", { bodies: ["Block"], plane: "YZ", name: "Other" }).feature!, left = () => props(ops).left_out ?? [];
    expect(left()).toEqual(["Cable"]);
    must(ops.amend(copy, { bodies: ["Cable"] }, meta(ops, "the cable instead")));
    expect(left()).toEqual(["Cable", "Other"]);
    must(ops.amend(copy, { bodies: ["Block"] }, meta(ops, "back")));
    expect(left()).toEqual(["Cable"]);
    // What held at the copy's place counts, as for a copy made of the cable then, not what a later step says.
    const direct = added(ops, () => run(ops, "solid.mirror", { bodies: ["Cable"], plane: "XZ", name: "Direct" }));
    run(ops, "body.mass", { body: "Cable", include: true });
    expect(left()).toEqual([direct]);
    must(ops.amend(copy, { bodies: ["Cable"] }, meta(ops, "the cable again")));
    for (const o of [ops, reopened(ops)]) expect([...(props(o).left_out ?? [])].sort()).toEqual([direct, "Other"]);
  });

  it("leaves the opposite hand of a body left out of the mass out too, but not in a design saved before", () => {
    const ops = design();
    part(ops, "Arm");
    cube(ops, "Cable");
    cube(ops, "Link", 20);
    run(ops, "component.activate", { component: "root" });
    run(ops, "body.mass", { body: "Cable", include: false });
    run(ops, "component.mirror", { components: ["Arm"], plane: "YZ", as: "opposite_hand" });
    for (const o of [ops, reopened(ops)]) expect(props(o).left_out).toHaveLength(2);
    // Another name leaves it out; as the other hand of the link it counts, and of the cable again it does not.
    const other = ops.getState().steps.find((s) => s.command === "component.mirror.body")!.stepId, source = ops.foldedSteps().find((s) => s.stepId === other)!.params["source"];
    const changed = reopened(ops), link = changed.getState().bodies.find((b) => b.name === "Link")!.step;
    must(changed.amend(other, { name: "Renamed" }, meta(changed, "another name")));
    for (const o of [changed, reopened(changed)]) expect(props(o).left_out).toEqual(["Cable", "Renamed"]);
    must(changed.amend(other, { source: link }, meta(changed, "the link instead")));
    expect(props(changed).left_out).toEqual(["Cable"]);
    must(changed.amend(other, { source }, meta(changed, "the cable again")));
    for (const o of [changed, reopened(changed)]) expect(props(o).left_out).toEqual(["Cable", "Renamed"]);
    const old = reopened(ops, { edit: (text) => text.replaceAll('"decided":{"left_out":true},', "").replaceAll(',"decided":{"left_out":true}', "") });
    expect(old.entries()).not.toEqual(ops.entries());
    expect(props(old).left_out).toEqual(["Cable"]);
  });

  it("leaves out joined copies of one body left out, but not those of several joined, nor a pattern of features (upstream)", () => {
    const two = (more: Record<string, unknown>, ...bodies: string[]) => {
      const ops = design();
      const made = cube(ops, "Cable");
      cube(ops, "Block", 10);
      run(ops, "body.mass", { body: "Cable", include: false });
      run(ops, "solid.pattern.rectangular", { ...(bodies.length ? { bodies } : { features: [made.feature!] }), dir1: [0, 1, 0], count1: 2, spacing1: 30, ...more });
      return [props(ops).left_out?.length, center(ops).volume];
    };
    expect(two({}, "Cable", "Block")).toEqual([2, expect.closeTo(2000, 6)]);
    // The two touch, so they are joined too, into Cable, which stays out; their joined copy counts.
    expect(two({ join: true }, "Cable", "Block")).toEqual([1, expect.closeTo(2000, 6)]);
    expect(two({ join: true }, "Cable")).toEqual([2, expect.closeTo(1000, 6)]);
    expect(two({})).toEqual([1, expect.closeTo(2000, 6)]);
  });

  it("keeps a mass override with the component and changes no mass by it", () => {
    const ops = design();
    part(ops, "Motor");
    cube(ops, "Case");
    part(ops, "Empty");
    expect(run(ops, "component.physical_override", { component: "Motor", mass: 0.35, com: [0, 0, 5] }).material).toMatchObject({ mass: 0.35 });
    const p = props(reopened(ops), "Motor");
    expect(p.physical_override).toEqual({ mass: 0.35, com: [0, 0, 5], inertia: null });
    expectClose(p.total.mass_g, 1.29);
    for (const bad of [
      { component: "root", mass: 1 }, { component: "Motor", mass: 0 }, { component: "Motor", mass: 1e10 }, { component: "Motor", com: [0, 0, 0] }, { component: "Motor", mass: 1, inertia: [0, 1, 1, 0, 0, 0] }, { component: "Empty", mass: 1 },
    ]) no(ops, "component.physical_override", bad);
    run(ops, "component.physical_override", { component: "Empty", mass: 1, inertia: [1, 1, 1, 0, 0, 0] });
    run(ops, "component.physical_override", { component: "Motor" });
    expect(props(ops, "Motor").physical_override).toBeUndefined();
  });

  it("copies materials, masses left out and overrides with an independent copy of a component", () => {
    const ops = design();
    const component = part(ops, "Arm");
    cube(ops, "Link");
    cube(ops, "Wire", 20);
    run(ops, "component.activate", { component: "root" });
    assign(ops, "Titanium", "Link");
    run(ops, "body.mass", { body: "Wire", include: false });
    run(ops, "component.physical_override", { component, mass: 2 });
    const copy = run(ops, "component.paste_new", { component, translate: [0, 50, 0] }).component!;
    const p = props(ops, copy);
    expect(p.bodies.map((b) => b.material)).toEqual(["Titanium"]);
    expect(p.left_out).toHaveLength(1);
    expect(p.physical_override).toMatchObject({ mass: 2 });
    // Independent: the original's material changes alone.
    assign(ops, "Steel", "Link");
    expect(props(ops, copy).bodies[0]!.material).toBe("Titanium");
  });

  it("counts a body in an independent copy of a component as its original, though what that was copied from is left out since", () => {
    const ops = design();
    cube(ops, "Source");
    const component = part(ops, "Arm");
    run(ops, "solid.move", { bodies: ["Source"], translate: [0, 20, 0], copy: true });
    run(ops, "component.activate", { component: "root" });
    run(ops, "body.mass", { body: "Source", include: false });
    expectClose(props(ops, component).total.mass_g, 1.29);
    const copy = run(ops, "component.paste_new", { component, translate: [0, 50, 0] }).component!;
    for (const o of [ops, reopened(ops)]) expectClose(props(o, copy).total.mass_g, 1.29);
  });

  it("keeps a copy's own material its own in an independent copy of the component", () => {
    const ops = design();
    const component = part(ops, "Arm");
    cube(ops, "Link");
    assign(ops, "Steel", "Link");
    const twin = added(ops, () => run(ops, "solid.pattern.rectangular", { bodies: ["Link"], dir1: [1, 0, 0], count1: 2, spacing1: 20 }));
    assign(ops, "Steel", twin);
    run(ops, "component.activate", { component: "root" });
    const copy = run(ops, "component.paste_new", { component, translate: [0, 50, 0] }).component!;
    const [first, second] = props(ops, copy).bodies.map((b) => b.name);
    assign(ops, "Copper", first!);
    expect(props(ops, copy).bodies.map((b) => [b.name, b.material])).toEqual([[first, "Copper"], [second, "Steel"]]);
  });
});

/** A frame holding two steel blocks, 100 × 50 × 10 (392.5 g each), and a bracket: an aluminium plate, 40 × 20 × 3
 *  (6.48 g), and a steel cube of 10 (7.85 g); 799.33 g together. In the design also a second bracket, a spacer nobody
 *  gave a material (1.29 g) and grease, which has no bodies (upstream bom_tests.rs `frame`). */
function frame(): PilotCadOps {
  const ops = design();
  part(ops, "Frame");
  const b = part(ops, "Block", "Frame");
  block(ops, "Block", [0, 0, 0], [100, 50, 10]);
  run(ops, "occurrence.copy", { component: b, parent: "Frame", translate: [0, 60, 0] });
  const k = part(ops, "Bracket", "Frame");
  block(ops, "Plate", [0, 0, 0], [40, 20, 3]);
  cube(ops, "Cube", 100);
  run(ops, "occurrence.copy", { component: k, parent: "root", translate: [0, -60, 0] });
  part(ops, "Spacer");
  cube(ops, "Spacer");
  part(ops, "Grease");
  run(ops, "component.activate", { component: "root" });
  assign(ops, "Steel", "Block", "Cube");
  assign(ops, "Aluminum", "Plate");
  return ops;
}
const grams = (g: number | null | undefined) => (g == null ? null : Math.round(g * 1e6) / 1e6);
const weights = (rows: readonly Row[]) => rows.map((r) => [r.definition, r.material, grams(r.mass_g)]);

describe("the mass in assembly.bom", () => {
  it("names each row's materials and weighs one of its parts (upstream rows_name_their_materials_and_with_mass_weigh_one_part)", () => {
    const ops = frame(), bom = (p: Record<string, unknown>) => read<Bom>(ops, "assembly.bom", p);
    const flat = bom({ mass: true }), top = bom({ levels: "top", mass: true });
    expect(weights(flat.rows)).toEqual([["Block", "Steel", 392.5], ["Bracket", "Aluminum; Steel", 14.33], ["Grease", "", null], ["Spacer", "Default", 1.29]]);
    expect(weights(top.rows)[1]).toEqual(["Frame", "", 799.33]);
    expect([grams(flat.total_mass_g), grams(top.total_mass_g)]).toEqual([814.95, 814.95]);
    expectClose(props(ops).total.mass_g, 814.95);
    const plain = bom({});
    expect([plain.mass, plain.rows[1]!.material, "total_mass_g" in plain, plain.rows.some((r) => "mass_g" in r)]).toEqual([false, "Aluminum; Steel", false, false]);
    const csv = bom({ mass: true, format: "csv" }).text!.split("\n").map((l) => l.split(",").at(-1));
    expect([csv[0], csv[3], Number(csv[4]!.replace(/"/g, "")).toFixed(6)]).toEqual([`"mass_g"`, `""`, "1.290000"]);
    expect(grams((JSON.parse(bom({ mass: true, format: "json" }).text!) as Bom).total_mass_g)).toBe(814.95);
    run(ops, "component.metadata.set", { component: "Frame", part_number: "FR-1" });
    const kit = bom({ group_children: true, mass: true }).rows[0]!;
    expect([kit["part_number"], grams(kit.mass_g), weights(kit.children!)]).toEqual(["FR-1", 799.33, [["Block", "Steel", 392.5], ["Bracket", "Aluminum; Steel", 14.33]]]);
  });

  it("adds up to the assembly in every list, and a reference part adds nothing", () => {
    const ops = frame();
    const check = (what: string) => {
      const assembly = props(ops).total.mass_g;
      for (const p of [{}, { levels: "top" }, { group_children: true }]) {
        const r = read<Bom>(ops, "assembly.bom", { ...p, mass: true });
        const listed = r.rows.reduce((s, row) => s + (row["count"] as number) * (row.mass_g ?? 0), 0);
        expect([listed / assembly, r.total_mass_g! / assembly], `${what} ${JSON.stringify(p)}`).toEqual([expect.closeTo(1, 6), expect.closeTo(1, 6)]);
      }
    };
    check("as made");
    run(ops, "component.metadata.set", { component: "Frame", bom_type: "inseparable" });
    run(ops, "component.metadata.set", { component: "Bracket", bom_type: "purchased" });
    check("an inseparable frame with purchased brackets");
    expect(weights(read<Bom>(ops, "assembly.bom", { mass: true }).rows)[1]).toEqual(["Frame", "Steel", 785]);
    run(ops, "component.metadata.set", { component: "Bracket", bom_type: "reference" });
    check("a reference bracket");
    expect(grams(read<Bom>(ops, "assembly.bom", { mass: true }).total_mass_g)).toBe(786.29);
  });

  it("has no one mass for a row whose parts differ, and a static material changes only the name", () => {
    const ops = design();
    for (const [name, material] of [["A", "Steel"], ["B", "Oak"]] as const) {
      part(ops, name);
      cube(ops, `${name} body`);
      assign(ops, material, `${name} body`);
      run(ops, "component.metadata.set", { component: name, part_number: "P-1" });
    }
    const row = () => weights(read<Bom>(ops, "assembly.bom", { mass: true }).rows)[0];
    expect(row()).toEqual(["A; B", "Steel; Oak", null]);
    assign(ops, "Steel", "B body");
    run(ops, "component.metadata.set", { component: "A", material: "S235JR" });
    expect(row()).toEqual(["A; B", "S235JR", 7.85]);
    run(ops, "body.mass", { bodies: ["A body", "B body"], include: false });
    expect(row()).toEqual(["A; B", "S235JR", 0]);
  });

  it("names the bodies weighed by a guess and those left out, and no surface body, which has no mass", () => {
    const ops = design();
    part(ops, "A");
    cube(ops, "Block");
    cube(ops, "Cable", 20);
    run(ops, "body.mass", { body: "Cable", include: false });
    expect(read(ops, "assembly.bom", { mass: true })).toMatchObject({ without_material: ["Block"], left_out: ["Cable"] });
    assign(ops, "Steel", "Block");
    run(ops, "sketch.create", { plane: "XY" });
    run(ops, "sketch.line", { points: [[0, 50], [10, 50]] });
    run(ops, "sketch.finish", {});
    run(ops, "surface.extrude", { curves: ["l1"], distance: 10, name: "Skin" });
    expect(read(ops, "assembly.bom", { mass: true })).toMatchObject({ without_material: [], left_out: ["Cable"], total_mass_g: null });
  });
});

describe("a material's look", () => {
  it("shows below a body's and a component's own, and appearance.chain and .list say so", () => {
    const ops = design();
    const component = part(ops, "Case");
    cube(ops, "Shell");
    cube(ops, "Lid", 20);
    assign(ops, "Steel", "Shell", "Lid");
    const steel = BUILT_IN.find((m) => m.name === "Steel")!.look!;
    const chain = (target: Record<string, unknown>) => read<{ steps: { step: string; look: { name: string } | null }[]; active: string | null }>(ops, "appearance.chain", { target });
    expect(shown(ops, "Shell")).toEqual(steel);
    expect(chain({ body: "Shell" }).active).toBe("material");
    expect(chain({ component }).steps.at(-1)).toMatchObject({ step: "material", look: { name: steel.name } });
    const list = read<{ in_design: { name: string; sources: string[]; material_bodies: string[] }[] }>(ops, "appearance.list").in_design;
    expect(list.find((a) => a.name === steel.name)).toMatchObject({ sources: ["material"], material_bodies: ["Lid", "Shell"] });
    assign(ops, "Oak", "Lid");
    // Its bodies' materials differ: the component's own chain shows none.
    expect(chain({ component }).steps.at(-1)).toMatchObject({ step: "material", look: null });
    run(ops, "appearance.assign", { bodies: ["Shell"], color: "#ff0000" });
    expect(chain({ body: "Shell" }).active).toBe("body");
    run(ops, "appearance.assign", { bodies: ["Shell"], color: null });
    expect(chain({ body: "Shell" }).active).toBe("material");
  });
});
