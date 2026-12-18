// Components (step C1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md):
// the 10 component tree commands, `component` on every non-root `op` entry (left out for root),
// `component.create` minting the component id, active component as session state, single-component
// scoping (cross-component references refused until A2), moving features and bodies between
// components, extension `component: "own" | "active"`, and pre-C1 logs opening as all-root.

import { describe, expect, it } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import { ROOT_COMPONENT } from "../src/log/document.js";
import { loadableCommands, loadedParamsError, PilotCadOps } from "../src/ops/cadops.js";
import { registerExtension } from "../src/ops/commands/index.js";
import { defineCommand, length, object, optional, text } from "../src/lib/sdk.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

function box(ops: PilotCadOps, width = 20, depth = 10, height = 5, name?: string, sketchName?: string): { sketch: string; extrude: string; body: string } {
  const sk = must(ops.sketch.create({ plane: "XY", ...(sketchName ? { name: sketchName } : {}) }, meta(ops, "sketch"))).feature;
  must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [width, depth] }, meta(ops, "rect")));
  must(ops.sketch.finish({}, meta(ops, "finish")));
  const ex = must(ops.solid.extrude({ sketch: sk, distance: height, ...(name ? { name } : {}) }, meta(ops, "extrude")));
  return { sketch: sk, extrude: ex.feature, body: ex.name! };
}

describe("component tree, log format and replay (plan C1 Done when)", () => {
  it("builds a design with a root and two components, preserves component ownership through undo/redo and cold replay, and names each step's component from the log reader alone", () => {
    const ops = new PilotCadOps(kernel, solver);

    // Build a root body first: its op entries omit `component`.
    const rootBox = box(ops, 40, 20, 5, "BasePlate", "RootSketch");

    // Create two components; create activates each by default.
    const c1 = must(ops.component.create({ name: "LeftBracket" }, meta(ops, "create left bracket")));
    expect(c1.component).toBe(c1.feature);
    expect(c1.name).toBe("LeftBracket");
    expect(c1.parent).toBe(ROOT_COMPONENT);
    expect(ops.activeComponent).toBe(c1.component);

    const b1 = box(ops, 10, 10, 15, "LeftBody", "Profile");

    const c2 = must(ops.component.create({ name: "RightBracket", parent: "root" }, meta(ops, "create right bracket")));
    expect(c2.parent).toBe(ROOT_COMPONENT);
    expect(ops.activeComponent).toBe(c2.component);

    // Same sketch name "Profile" is allowed in a different component.
    const b2 = box(ops, 12, 8, 6, "RightBody", "Profile");

    // Log reader alone names every step's component (absent means root).
    const logText = serializeLog(ops.entries(), "2026-12-18T00:00:00.000Z");
    const parsed = parseLog(logText, loadableCommands(), loadedParamsError);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const compOfEntry = (stepId: string) => {
      const rec = parsed.log.entries.find((e) => e.entry.kind === "op" && e.entry.stepId === stepId);
      return rec && rec.entry.kind === "op" ? (rec.entry.component ?? ROOT_COMPONENT) : undefined;
    };
    expect(compOfEntry(rootBox.sketch)).toBe(ROOT_COMPONENT);
    expect(compOfEntry(rootBox.extrude)).toBe(ROOT_COMPONENT);
    expect(compOfEntry(c1.component!)).toBe(ROOT_COMPONENT);
    expect(compOfEntry(b1.sketch)).toBe(c1.component);
    expect(compOfEntry(b1.extrude)).toBe(c1.component);
    expect(compOfEntry(c2.component!)).toBe(ROOT_COMPONENT);
    expect(compOfEntry(b2.sketch)).toBe(c2.component);
    expect(compOfEntry(b2.extrude)).toBe(c2.component);

    // Raw log omits `"component"` for root entries.
    const rootLine = logText.split("\n").find((l) => l.includes(rootBox.extrude))!;
    expect(rootLine).not.toContain('"component"');

    // Undo and redo keep each step in its component, even when root is active during undo/redo.
    must(ops.component.activate({ component: "root" }, meta(ops, "activate root")));
    expect(ops.activeComponent).toBe(ROOT_COMPONENT);
    must(ops.undo(meta(ops, "undo right extrude")));
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["BasePlate", "LeftBody"]);
    must(ops.redo(meta(ops, "redo right extrude")));

    const state = ops.getState();
    expect(state.bodies.map((b) => [b.name, b.component ?? ROOT_COMPONENT])).toEqual([
      ["BasePlate", ROOT_COMPONENT],
      ["LeftBody", c1.component],
      ["RightBody", c2.component],
    ]);

    // Cold replay from the parsed log reproduces identical components, bodies and sketches (active starts at root).
    const replayed = PilotCadOps.fromEntries(kernel, solver, parsed.log.entries.map((r) => r.entry));
    expect(replayed.activeComponent).toBe(ROOT_COMPONENT);
    expect(replayed.getState().components).toEqual(state.components);
    expect(replayed.getState().bodies).toEqual(state.bodies);
    expect(replayed.sketches().map((s) => [s.stepId, s.component ?? ROOT_COMPONENT])).toEqual([
      [rootBox.sketch, ROOT_COMPONENT],
      [b1.sketch, c1.component],
      [b2.sketch, c2.component],
    ]);
  });

  it("opens a pre-C1 log (no component field anywhere) as all-root and replays unchanged", () => {
    const ops = new PilotCadOps(kernel, solver);
    const b = box(ops, 30, 20, 10, "LegacyBox");
    const logText = serializeLog(ops.entries(), "2026-12-18T00:00:00.000Z");
    expect(logText).not.toContain('"component"');

    const parsed = parseLog(logText, loadableCommands(), loadedParamsError);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const reopened = PilotCadOps.fromEntries(kernel, solver, parsed.log.entries.map((r) => r.entry));
    const s = reopened.getState();
    expect(s.components).toBeUndefined();
    expect(s.activeComponent).toBeUndefined();
    expect(s.rootName).toBeUndefined();
    expect(s.bodies).toHaveLength(1);
    expect(s.bodies[0]!.name).toBe(b.body);
    expect(s.bodies[0]!.component).toBeUndefined();
    expectClose(s.bodies[0]!.measures.volume_mm3!, 6000);
  });

  it("rejects explicit component: \"root\" or empty string in a hand-edited log", () => {
    const badRoot = JSON.stringify({ format: "nuocad-log/1", saved: "2026-01-01T00:00:00.000Z" }) + "\n" +
      JSON.stringify({ index: 0, parent: -1, revision: 1, entry: { kind: "op", stepId: "s1", command: "sketch.create", component: "root", params: { plane: "XY" }, intent: "bad", operationId: "op1", at: "2026-01-01T00:00:00.000Z" } }) + "\n";
    expect(parseLog(badRoot, loadableCommands(), loadedParamsError).ok).toBe(false);
  });
});

describe("component.create, activate, activate.parent, list, rename, delete", () => {
  it("supports default naming, nested subcomponents, activate (session state, no log entry), activate.parent and rename", () => {
    const ops = new PilotCadOps(kernel, solver);
    const rev0 = ops.revision;

    const c1 = must(ops.component.create({}, meta(ops, "default name")));
    expect(c1.name).toBe("Component1");
    expect(ops.activeComponent).toBe(c1.component);

    // Nested child under active component, without activating it.
    const c2 = must(ops.component.create({ name: "SubPart", activate: false }, meta(ops, "nested child")));
    expect(c2.parent).toBe(c1.component);
    expect(ops.activeComponent).toBe(c1.component);

    // Activate does NOT append a log entry or advance revision.
    const revBeforeActivate = ops.revision;
    const act = must(ops.component.activate({ component: "SubPart" }, meta(ops, "activate child")));
    expect(act.feature).toBe("");
    expect(act.active).toBe(c2.component);
    expect(act.revision).toBe(revBeforeActivate);
    expect(ops.revision).toBe(revBeforeActivate);
    expect(ops.activeComponent).toBe(c2.component);

    // activate.parent walks up: SubPart -> Component1 -> root, then refuses at root.
    const p1 = must(ops.component.activateParent({}, meta(ops, "up to parent")));
    expect(p1.active).toBe(c1.component);
    expect(ops.revision).toBe(revBeforeActivate);
    const p2 = must(ops.component.activateParent({}, meta(ops, "up to root")));
    expect(p2.active).toBe(ROOT_COMPONENT);
    refused(ops.component.activateParent({}, meta(ops, "up from root")), "Disabled");

    // Activate accepts 0 and "root" as well as id and name.
    must(ops.component.activate({ component: c1.component! }, meta(ops, "by id")));
    expect(ops.activeComponent).toBe(c1.component);
    must(ops.component.activate({ component: 0 }, meta(ops, "by 0")));
    expect(ops.activeComponent).toBe(ROOT_COMPONENT);

    // Rename root and child.
    const rRoot = must(ops.component.rename({ component: "root", name: "RobotArm" }, meta(ops, "rename design")));
    expect(rRoot.component).toBe(ROOT_COMPONENT);
    expect(rRoot.name).toBe("RobotArm");
    expect(ops.getState().rootName).toBe("RobotArm");

    const rChild = must(ops.component.rename({ component: c1.component!, name: "Shoulder" }, meta(ops, "rename child")));
    expect(rChild.name).toBe("Shoulder");

    // component.list normal, compact, and compact+bodies.
    must(ops.component.activate({ component: "Shoulder" }, meta(ops, "activate shoulder")));
    box(ops, 10, 10, 10, "ShoulderBlock");

    const listed = must(ops.component.list());
    expect(listed.active).toBe(c1.component);
    expect(listed.components.map((c) => [c.id, c.name, c.parent, c.children])).toEqual([
      [ROOT_COMPONENT, "RobotArm", null, [c1.component]],
      [c1.component, "Shoulder", ROOT_COMPONENT, [c2.component]],
      [c2.component, "SubPart", c1.component, []],
    ]);
    expect(listed.components[1]!.bodies).toEqual(["ShoulderBlock"]);
    expect(listed.components[1]!.sketches).toEqual(["Sketch1"]);
    expect(listed.components[1]!.features).toEqual(["Extrude1"]);

    const compact = must(ops.component.list({ compact: true }));
    expect(compact.components[1]!.bodies).toBe(1);
    expect(compact.components[1]!.features).toBe(1);
    expect(compact.components[1]!.sketches).toBe(1);

    const compactBodies = must(ops.component.list({ compact: true, bodies: true }));
    expect(compactBodies.components[1]!.bodies).toEqual(["ShoulderBlock"]);
    expect(compactBodies.components[1]!.features).toBe(1);

    expect(ops.revision).toBeGreaterThan(rev0);
  });

  it("deletes a component subtree with its bodies and sketches, resets active to root, and restores on undo", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, 10, 10, 5, "KeepMe");
    const parent = must(ops.component.create({ name: "Assembly" }, meta(ops, "create assembly"))).component!;
    box(ops, 10, 10, 5, "ParentBody");
    const child = must(ops.component.create({ name: "Child" }, meta(ops, "create child"))).component!;
    box(ops, 5, 5, 5, "ChildBody");

    // Refuses deleting root.
    refused(ops.component.delete({ component: "root" }, meta(ops, "delete root")), "BadParams");

    // Deleting parent while child is active removes both components, bodies, sketches, and resets active to root.
    expect(ops.activeComponent).toBe(child);
    const del = must(ops.component.delete({ component: parent }, meta(ops, "delete assembly")));
    expect(del.deleted).toEqual([parent, child]);
    expect(ops.activeComponent).toBe(ROOT_COMPONENT);
    expect(ops.getState().components).toBeUndefined();
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["KeepMe"]);
    expect(ops.sketches()).toHaveLength(1);

    // Undo restores everything.
    must(ops.undo(meta(ops, "undo delete")));
    expect(ops.getState().components?.map((c) => c.id)).toEqual([parent, child]);
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["KeepMe", "ParentBody", "ChildBody"]);
  });

  it("refuses unported occurrence/BOM keys with clear messages", () => {
    const ops = new PilotCadOps(kernel, solver);
    expect(refused(ops.component.create({ name: "A", grounded: true }, meta(ops, "grounded")), "BadParams").what).toMatch(/step A1/);
    expect(refused(ops.component.create({ name: "A", bom_quantity: 2 }, meta(ops, "bom")), "BadParams").what).toMatch(/step L5/);
    expect(refused(ops.component.activate({ component: "root", occurrence: 1 }, meta(ops, "occ")), "BadParams").what).toMatch(/step A1/);
  });
});

describe("component.move_bodies, component.from_bodies, component.move_features", () => {
  it("moves bodies between components, survives body rename via recorded maker, and refuses deleting the source component", () => {
    const ops = new PilotCadOps(kernel, solver);
    const src = must(ops.component.create({ name: "Source" }, meta(ops, "src"))).component!;
    const b = box(ops, 10, 10, 10, "BlockA");
    const dst = must(ops.component.create({ name: "Dest", parent: "root" }, meta(ops, "dst"))).component!;

    const moved = must(ops.component.moveBodies({ bodies: ["BlockA"], component: dst }, meta(ops, "move body")));
    expect(moved.bodies).toEqual(["BlockA"]);
    expect(moved.component).toBe(dst);
    expect(ops.getState().bodies.find((x) => x.name === "BlockA")?.component).toBe(dst);

    // Deleting Source while Dest holds a body transferred from Source is refused.
    expect(refused(ops.component.delete({ component: src }, meta(ops, "delete source")), "BadParams").what).toMatch(/transferred/);

    // Amending the extrude's name keeps the body transfer bound to the renamed body.
    must(ops.amend(b.extrude, { name: "BlockRenamed" }, meta(ops, "rename body")));
    expect(ops.getState().bodies.find((x) => x.name === "BlockRenamed")?.component).toBe(dst);
  });

  it("creates one component per body in component.from_bodies and undoes as one unit", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, 10, 10, 10, "Leg");
    box(ops, 20, 20, 5, "Top");

    const r = must(ops.component.fromBodies({ bodies: ["Leg", "Top"] }, meta(ops, "components from bodies")));
    expect(r.components).toHaveLength(2);
    expect(r.components!.map((c) => [c.name, c.body])).toEqual([
      ["Leg", "Leg"],
      ["Top", "Top"],
    ]);
    // Active component stays root.
    expect(ops.activeComponent).toBe(ROOT_COMPONENT);
    const s = ops.getState();
    expect(s.bodies.find((b) => b.name === "Leg")?.component).toBe(r.components![0]!.component);
    expect(s.bodies.find((b) => b.name === "Top")?.component).toBe(r.components![1]!.component);

    // Every component id was minted by a component.create entry.
    const creates = ops.entries().filter((e) => e.entry.kind === "op" && e.entry.command === "component.create");
    expect(creates).toHaveLength(2);

    // One undo removes both components and returns both bodies to root.
    must(ops.undo(meta(ops, "undo from_bodies")));
    expect(ops.getState().components).toBeUndefined();
    expect(ops.getState().bodies.map((b) => [b.name, b.component ?? ROOT_COMPONENT])).toEqual([
      ["Leg", ROOT_COMPONENT],
      ["Top", ROOT_COMPONENT],
    ]);
  });

  it("moves features together between components and refuses moves that split references across components", () => {
    const ops = new PilotCadOps(kernel, solver);
    const b = box(ops, 15, 10, 5, "Bracket");
    const target = must(ops.component.create({ name: "Sub", activate: false }, meta(ops, "create sub"))).component!;

    // Moving only the extrude without its sketch is refused, naming the reference.
    const split = refused(ops.component.moveFeatures({ features: [b.extrude], component: target }, meta(ops, "split extrude")), "BadParams");
    expect(split.what).toMatch(/split a reference across components/);

    // Moving only the sketch without its extrude is refused too.
    const splitSk = refused(ops.component.moveFeatures({ features: [b.sketch], component: target }, meta(ops, "split sketch")), "BadParams");
    expect(splitSk.what).toMatch(/split a reference across components/);

    // Moving sketch + extrude together succeeds and moves the body with them.
    const moved = must(ops.component.moveFeatures({ features: [b.sketch, b.extrude], component: target }, meta(ops, "move together")));
    expect(moved.component).toBe(target);
    expect(moved.bodies).toEqual(["Bracket"]);
    expect(ops.getState().bodies.find((x) => x.name === "Bracket")?.component).toBe(target);
    expect(ops.sketches().find((x) => x.stepId === b.sketch)?.component).toBe(target);

    // Moving again into the same component is refused.
    expect(refused(ops.component.moveFeatures({ features: [b.sketch, b.extrude], component: target }, meta(ops, "already there")), "BadParams").what).toMatch(/already in/);
  });
});

describe("component.properties", () => {
  it("computes volume, area, centre of mass and bbox with and without descendants, and refuses about", () => {
    const ops = new PilotCadOps(kernel, solver);
    const parent = must(ops.component.create({ name: "Parent" }, meta(ops, "parent"))).component!;
    box(ops, 10, 10, 10, "Cube1"); // volume 1000, com [5, 5, 5]
    must(ops.component.create({ name: "Child" }, meta(ops, "child")));
    box(ops, 20, 10, 10, "Cube2"); // volume 2000, com [10, 5, 5]

    const withDesc = must(ops.component.properties({ component: parent }));
    expect(withDesc.descendants).toBe(true);
    expect(withDesc.body_count).toBe(2);
    expectClose(withDesc.total.volume_mm3, 3000);
    // Weighted COM x: (5*1000 + 10*2000) / 3000 = 25/3
    expectClose(withDesc.total.center_of_mass![0], 25 / 3, 1e-4);
    expectClose(withDesc.total.bbox!.max[0], 20, 1e-4);

    const ownOnly = must(ops.component.properties({ component: parent, descendants: false }));
    expect(ownOnly.descendants).toBe(false);
    expect(ownOnly.body_count).toBe(1);
    expectClose(ownOnly.total.volume_mm3, 1000);

    expect(refused(ops.component.properties({ component: parent, about: [0, 0, 0] }), "BadParams").what).toMatch(/not ported/);
  });
});

describe("single-component scoping (C1 refuses cross-component references until A2)", () => {
  it("refuses extruding a sketch from another component, filleting or combining another component's body, or sketching on another component's face", () => {
    const ops = new PilotCadOps(kernel, solver);
    const rootBox = box(ops, 20, 20, 10, "RootBlock");

    const c1 = must(ops.component.create({ name: "PartA" }, meta(ops, "part a"))).component!;
    const aBox = box(ops, 10, 10, 10, "PartABlock");

    // Extrude referencing root's sketch while PartA is active.
    expect(refused(ops.solid.extrude({ sketch: rootBox.sketch, distance: 5 }, meta(ops, "cross sketch")), "BadParams").what).toMatch(/step A2/);
    // Combine referencing root's body while PartA is active.
    expect(refused(ops.solid.combine({ target: aBox.body, tools: [rootBox.body], operation: "join" }, meta(ops, "cross combine")), "BadParams").what).toMatch(/step A2/);
    // Fillet referencing root's body edges while PartA is active.
    expect(refused(ops.solid.fillet({ edges: { all: rootBox.extrude }, radius: 1 }, meta(ops, "cross fillet")), "BadParams").what).toMatch(/step A2/);
    // Sketch on a face of root's body while PartA is active.
    expect(refused(ops.sketch.create({ plane: { face: { step: rootBox.extrude, role: "top" } } }, meta(ops, "cross face")), "BadParams").what).toMatch(/step A2/);
    // Default join in PartA does NOT join RootBlock even though they overlap in space.
    const sk2 = must(ops.sketch.create({ plane: "XY" }, meta(ops, "sk2"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [5, 5] }, meta(ops, "r2")));
    must(ops.sketch.finish({}, meta(ops, "f2")));
    const joined = must(ops.solid.extrude({ sketch: sk2, distance: 10, operation: "join" }, meta(ops, "join in PartA")));
    expect(joined.changed_bodies).toEqual(["PartABlock"]);
    expect(ops.getState().bodies.find((b) => b.name === "RootBlock")?.component).toBeUndefined();
    expect(ops.getState().bodies.find((b) => b.name === "PartABlock")?.component).toBe(c1);
  });
});

describe("extension command component mode (own vs active)", () => {
  it("creates and owns a component for component: 'own' steps, rebuilds inside it, retracts it with the step, and rejects component on read-only commands", () => {
    const badRead = defineCommand({
      id: "test.comp.bad/read",
      effects: "read-only",
      summary: "bad read",
      component: "own",
      params: object({}),
      result: object({}),
      read: () => ({ ok: true, value: {} }),
    });
    expect(() => registerExtension({ id: "test.comp.bad", version: "1.0.0", commands: [badRead] })).toThrow(/only a step \(mutating\) takes a component/);

    const WING = "test.comp.wing/make";
    const wingDef = defineCommand({
      id: WING,
      effects: "mutating",
      summary: "Makes a test wing in its own component",
      component: "own",
      params: object({ span: length(), name: optional(text()) }),
      result: object({}),
      build: (v) => [
        { local: "sk", command: "sketch.create", params: { plane: "XY" } },
        { local: "rect", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [v.span, 10] } },
        { local: "fin", command: "sketch.finish", params: {} },
        { local: "body", command: "solid.extrude", params: { distance: 4, name: v.name ?? "WingBody" } },
      ],
    });
    registerExtension({ id: "test.comp.wing", version: "1.0.0", commands: [wingDef] });

    const ops = new PilotCadOps(kernel, solver);
    const r = must(ops.execute(WING, { span: 30, name: "MainWing" }, meta(ops, "build wing")));
    expect(r.component).toBeTruthy();
    expect(ops.activeComponent).toBe(ROOT_COMPONENT);
    const s = ops.getState();
    expect(s.components?.map((c) => [c.id, c.name])).toEqual([[r.component, "MainWing"]]);
    expect(s.bodies.find((b) => b.name === "MainWing")?.component).toBe(r.component);

    // Amending the extension step rebuilds inside its owned component.
    must(ops.amend(r.feature, { span: 50 }, meta(ops, "longer wing")));
    const afterAmend = ops.getState().bodies.find((b) => b.name === "MainWing")!;
    expect(afterAmend.component).toBe(r.component);
    expectClose(afterAmend.measures.volume_mm3!, 50 * 10 * 4);

    // Retracting the extension step retracts its owned component too.
    must(ops.retract(r.feature, meta(ops, "remove wing")));
    expect(ops.getState().components).toBeUndefined();
    expect(ops.getState().bodies).toHaveLength(0);
  });
});
