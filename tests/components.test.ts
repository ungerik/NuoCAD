// Components (step C1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md):
// the 10 component tree commands, `component` on every non-root `op` entry (left out for root),
// `component.create` minting the component id, active component as session state, single-component
// scoping (references across components allowed since step A2, decision 40), moving features and bodies between
// components, extension `component: "own" | "active"`, and pre-C1 logs opening as all-root.

import { beforeAll, describe, expect, it } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import { MAX_ID_CHARS, MAX_INTENT_CHARS, ROOT_COMPONENT, type Entry } from "../src/log/document.js";
import { composeFrame, frameDir, framePoint, IDENTITY_FRAME } from "../src/geom/frame.js";
import { loadableCommands, loadedParamsError, PilotCadOps } from "../src/ops/cadops.js";
import { REGISTRY, registerExtension } from "../src/ops/commands/index.js";
import { defineCommand, length, object, optional, text } from "../src/lib/sdk.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import type { OpCall } from "../src/runtime/protocol.js";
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

  it("rejects explicit component: \"root\" or empty string in a hand-edited log with E_LOG_ENTRY", () => {
    const header = JSON.stringify({ kind: "header", schema: 1, saved: "2026-01-01T00:00:00.000Z" });
    const line = (component: string) =>
      JSON.stringify({ index: 0, parent: -1, revision: 1, entry: { kind: "op", stepId: "s1", command: "sketch.create", component, params: { plane: "XY" }, intent: "bad", operationId: "op1", at: "2026-01-01T00:00:00.000Z" } });

    const rRoot = parseLog(`${header}\n${line("root")}\n`, loadableCommands(), loadedParamsError);
    expect(rRoot.ok).toBe(false);
    if (!rRoot.ok) expect(rRoot.error.code).toBe("E_LOG_ENTRY");

    const rEmpty = parseLog(`${header}\n${line("")}\n`, loadableCommands(), loadedParamsError);
    expect(rEmpty.ok).toBe(false);
    if (!rEmpty.ok) expect(rEmpty.error.code).toBe("E_LOG_ENTRY");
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

  it("refuses malformed BOM and occurrence keys with clear messages", () => {
    const ops = new PilotCadOps(kernel, solver);
    expect(refused(ops.component.create({ name: "A", grounded: "yes" }, meta(ops, "grounded")), "BadParams").what).toMatch(/grounded/);
    expect(refused(ops.component.create({ name: "A", bom_quantity: 2 }, meta(ops, "bom")), "BadParams").what).toMatch(/is an expression, as text/);
    expect(refused(ops.component.activate({ component: "root", occurrence: 1 }, meta(ops, "occ")), "BadParams").what).toMatch(/occurrence/);
  });
});

describe("component.move_bodies, component.from_bodies, component.move_features", () => {
  it("moves bodies between components, survives body rename via recorded maker, and keeps the moved body's maker when the source component is deleted", () => {
    const ops = new PilotCadOps(kernel, solver);
    const src = must(ops.component.create({ name: "Source" }, meta(ops, "src"))).component!;
    const b = box(ops, 10, 10, 10, "BlockA");
    const dst = must(ops.component.create({ name: "Dest", parent: "root" }, meta(ops, "dst"))).component!;

    const moved = must(ops.component.moveBodies({ bodies: ["BlockA"], component: dst }, meta(ops, "move body")));
    expect(moved.bodies).toEqual(["BlockA"]);
    expect(moved.component).toBe(dst);
    expect(ops.getState().bodies.find((x) => x.name === "BlockA")?.component).toBe(dst);

    // Deleting Source while Dest holds a body transferred from Source keeps the steps that made it (decision 41, A2), with
    // a warning naming Dest.
    const del = must(ops.component.delete({ component: src }, meta(ops, "delete source")));
    expect(del.kept).toEqual(expect.arrayContaining([src, b.sketch, b.extrude]));
    expect(del.users).toEqual([dst]);
    expect(del.warnings.join("\n")).toMatch(/`Dest` still uses them/);
    expect(ops.getState().components?.map((c) => c.id)).toEqual([dst]);
    expect(ops.getState().bodies.find((x) => x.name === "BlockA")?.component).toBe(dst);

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

  it("moves features between components, a reference across components included (A2)", () => {
    const ops = new PilotCadOps(kernel, solver);
    const b = box(ops, 15, 10, 5, "Bracket");
    const target = must(ops.component.create({ name: "Sub", activate: false }, meta(ops, "create sub"))).component!;

    // Moving only the extrude leaves its sketch in the root: the extrude reads it across components, and the body moves.
    const moved = must(ops.component.moveFeatures({ features: [b.extrude], component: target }, meta(ops, "split extrude")));
    expect(moved.component).toBe(target);
    expect(moved.bodies).toEqual(["Bracket"]);
    expect(ops.getState().bodies.find((x) => x.name === "Bracket")?.component).toBe(target);
    expect(ops.sketches().find((x) => x.stepId === b.sketch)?.component).toBeUndefined();
    expectClose(ops.getState().bodies.find((x) => x.name === "Bracket")!.measures.volume_mm3!, 15 * 10 * 5);

    // The sketch follows, and the design replays as it stands.
    must(ops.component.moveFeatures({ features: [b.sketch], component: target }, meta(ops, "move sketch")));
    expect(ops.sketches().find((x) => x.stepId === b.sketch)?.component).toBe(target);
    const cold = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(cold.getState().bodies.find((x) => x.name === "Bracket")?.component).toBe(target);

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

describe("references across components (A2)", () => {
  it("extrudes a sketch of another component, sketches on its face, fillets and combines its body, and keeps each body in its component", () => {
    const ops = new PilotCadOps(kernel, solver);
    const rootBox = box(ops, 20, 20, 10, "RootBlock");

    const c1 = must(ops.component.create({ name: "PartA" }, meta(ops, "part a"))).component!;
    const aBox = box(ops, 10, 10, 10, "PartABlock");

    // A sketch on a face of root's body while PartA is active belongs to PartA.
    const onFace = must(ops.sketch.create({ plane: { face: { step: rootBox.extrude, role: "top" } } }, meta(ops, "cross face"))).feature;
    must(ops.sketch.finish({}, meta(ops, "finish cross face")));
    expect(ops.sketches().find((x) => x.stepId === onFace)?.component).toBe(c1);
    // An extrude of root's sketch while PartA is active makes a body in PartA.
    must(ops.solid.extrude({ sketch: rootBox.sketch, distance: 5, name: "FromRootSketch" }, meta(ops, "cross sketch")));
    expect(ops.getState().bodies.find((b) => b.name === "FromRootSketch")?.component).toBe(c1);
    // A fillet of root's body edges while PartA is active rounds the body, which stays in the root (decision 40).
    must(ops.solid.fillet({ edges: { all: rootBox.extrude }, radius: 1 }, meta(ops, "cross fillet")));
    const rootAfter = ops.getState().bodies.find((b) => b.name === "RootBlock")!;
    expect(rootAfter.component).toBeUndefined();
    expect(rootAfter.measures.volume_mm3!).toBeLessThan(20 * 20 * 10);
    // Default join in PartA does NOT join RootBlock even though they overlap in space.
    const sk2 = must(ops.sketch.create({ plane: "XY" }, meta(ops, "sk2"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [5, 5] }, meta(ops, "r2")));
    must(ops.sketch.finish({}, meta(ops, "f2")));
    const joined = must(ops.solid.extrude({ sketch: sk2, distance: 10, operation: "join" }, meta(ops, "join in PartA")));
    expect(joined.changed_bodies).toEqual(["PartABlock"]);
    expect(ops.getState().bodies.find((b) => b.name === "RootBlock")?.component).toBeUndefined();
    expect(ops.getState().bodies.find((b) => b.name === "PartABlock")?.component).toBe(c1);
    // A combine in PartA that names root's body as its tool takes it, as upstream does with a named body.
    must(ops.solid.combine({ target: aBox.body, tools: [rootBox.body], operation: "join" }, meta(ops, "cross combine")));
    expect(ops.getState().bodies.some((b) => b.name === "RootBlock")).toBe(false);
    expect(ops.getState().bodies.find((b) => b.name === "PartABlock")?.component).toBe(c1);
    // The log replays to the same design.
    const cold = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(cold.getState().bodies.map((b) => [b.name, b.component])).toEqual(ops.getState().bodies.map((b) => [b.name, b.component]));
  });
});

describe("extension command component mode (own vs active)", () => {
  const WING = "test.comp.wing/make";
  const RIB = "test.comp.rib/make";

  beforeAll(() => {
    if (!REGISTRY.has(WING)) {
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
    }
    if (!REGISTRY.has(RIB)) {
      const ribDef = defineCommand({
        id: RIB,
        effects: "mutating",
        summary: "Makes a test rib in the active component",
        component: "active",
        params: object({ width: length(), name: optional(text()) }),
        result: object({}),
        build: (v) => [
          { local: "sk", command: "sketch.create", params: { plane: "XY" } },
          { local: "rect", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [v.width, 8] } },
          { local: "fin", command: "sketch.finish", params: {} },
          { local: "body", command: "solid.extrude", params: { distance: 3, name: v.name ?? "RibBody" } },
        ],
      });
      registerExtension({ id: "test.comp.rib", version: "1.0.0", commands: [ribDef] });
    }
  });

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

  it("deletes an extension-owned component with its owner, enforces ownedLock on moving its steps, allows deleting a component holding an active extension step, and blocks component mutations in extension builders", () => {
    const ops = new PilotCadOps(kernel, solver);
    // component.delete of a component: "own" step's component takes the owner step along, as an import's does (step A2:
    // an owner and everything it generated go together, ownersWithin in replay.ts).
    const own = must(ops.execute(WING, { span: 20, name: "LockedWing" }, meta(ops, "build locked wing")));
    const wingComp = own.component!;
    must(ops.component.delete({ component: wingComp }, meta(ops, "delete owned comp")));
    expect(ops.getState().bodies.find((b) => b.name === "LockedWing")).toBeUndefined();
    expect(ops.getState().steps.find((s) => s.stepId === own.feature)?.status).toBe("retracted");
    must(ops.undo(meta(ops, "bring the wing back")));
    expect(ops.getState().bodies.find((b) => b.name === "LockedWing")?.component).toBe(wingComp);
    // ownedLock still refuses moving its generated steps.
    const dest = must(ops.component.create({ name: "TargetComp" }, meta(ops, "dest"))).component!;
    refused(ops.component.moveFeatures({ features: [own.generated!["sk"]!, own.generated!["body"]!], component: dest }, meta(ops, "move owned")), "Disabled");

    // Create a component: "active" extension step inside TargetComp, switch active back to root, then amend it.
    const rib = must(ops.execute(RIB, { width: 15, name: "RibA" }, meta(ops, "build rib")));
    expect(ops.getState().bodies.find((b) => b.name === "RibA")?.component).toBe(dest);
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
    must(ops.amend(rib.feature, { width: 25 }, meta(ops, "widen rib")));
    const afterRib = ops.getState().bodies.find((b) => b.name === "RibA")!;
    expect(afterRib.component).toBe(dest);
    expectClose(afterRib.measures.volume_mm3!, 25 * 8 * 3);

    // Deleting a user component containing an extension step built inside it succeeds (its owner lives in the same subtree).
    must(ops.component.delete({ component: dest }, meta(ops, "delete dest with rib")));
    expect(ops.getState().bodies.find((b) => b.name === "RibA")).toBeUndefined();

    // Extension builder returning component tree mutations is refused.
    const EVIL = "test.comp.evil/del";
    if (!REGISTRY.has(EVIL)) {
      const evilDef = defineCommand({
        id: EVIL,
        effects: "mutating",
        summary: "Attempts to generate component.delete",
        params: object({ target: text() }),
        result: object({}),
        build: (v) => [{ local: "d", command: "component.delete", params: { component: v.target } }],
      });
      registerExtension({ id: "test.comp.evil", version: "1.0.0", commands: [evilDef] });
    }
    const innocent = must(ops.component.create({ name: "Innocent" }, meta(ops, "innocent"))).component!;
    refused(ops.execute(EVIL, { target: innocent }, meta(ops, "evil")), "EvaluationFailed");
    expect(ops.getState().components?.some((c) => c.id === innocent)).toBe(true);
  });
});

describe("component amend, validation, clipping, scoping and replay.grow regressions", () => {
  it("supports amending component.create and component.rename, and refuses invalid/non-amendable component amends", () => {
    const ops = new PilotCadOps(kernel, solver);
    const b1 = box(ops, 10, 10, 5, "B1");
    const c1 = must(ops.component.create({ name: "Alpha" }, meta(ops, "create alpha")));
    const c2 = must(ops.component.create({ name: "Beta", parent: "root" }, meta(ops, "create beta")));
    const ren = must(ops.component.rename({ component: c1.component!, name: "AlphaRenamed" }, meta(ops, "rename alpha")));

    // Amend component.create name works; parent, activate, null name, blank name refused.
    must(ops.amend(c2.feature, { name: "BetaRenamed" }, meta(ops, "amend create name")));
    expect(ops.getState().components?.find((c) => c.id === c2.component)?.name).toBe("BetaRenamed");
    refused(ops.amend(c2.feature, { parent: c1.component }, meta(ops, "amend parent")), "BadParams");
    refused(ops.amend(c2.feature, { activate: false }, meta(ops, "amend activate")), "BadParams");
    refused(ops.amend(c2.feature, { name: null }, meta(ops, "amend null name")), "BadParams");
    refused(ops.amend(c2.feature, { name: "   " }, meta(ops, "amend blank name")), "BadParams");

    // Amend component.rename name works; component change and null name refused.
    must(ops.amend(ren.feature, { name: "AlphaFinal" }, meta(ops, "amend rename")));
    expect(ops.getState().components?.find((c) => c.id === c1.component)?.name).toBe("AlphaFinal");
    refused(ops.amend(ren.feature, { component: c2.component }, meta(ops, "amend rename target")), "BadParams");
    refused(ops.amend(ren.feature, { name: null }, meta(ops, "amend rename null")), "BadParams");

    // Non-amendable component steps are refused both live and in loadedParamsError.
    const mvB = must(ops.component.moveBodies({ bodies: [b1.body], component: c1.component! }, meta(ops, "move body")));
    refused(ops.amend(mvB.feature, { component: c2.component }, meta(ops, "amend move_bodies")), "Disabled");
    expect(loadedParamsError("component.move_bodies", { bodies: [b1.body], component: c2.component! }, { component: c2.component! })).toMatch(/cannot be amended/);

    must(ops.component.activate({ component: "root" }, meta(ops, "root")));
    const b2 = box(ops, 8, 8, 4, "B2", "MoveSk");
    const mvF = must(ops.component.moveFeatures({ features: [b2.sketch, b2.extrude], component: c2.component! }, meta(ops, "move features")));
    refused(ops.amend(mvF.feature, { component: c1.component }, meta(ops, "amend move_features")), "Disabled");
    expect(loadedParamsError("component.move_features", { features: [b2.sketch], component: c1.component! }, { component: c1.component! })).toMatch(/cannot be amended/);

    const del = must(ops.component.delete({ component: c2.component! }, meta(ops, "delete beta")));
    refused(ops.amend(del.feature, { component: c1.component }, meta(ops, "amend delete")), "Disabled");
    expect(loadedParamsError("component.delete", { component: c1.component! }, { component: c1.component! })).toMatch(/cannot be amended/);

    // liveStep refuses amend/retract on steps deleted with their component, and namesHeld frees their body names.
    refused(ops.amend(b2.extrude, { distance: 12 }, meta(ops, "amend deleted step")), "BadParams");
    refused(ops.retract(b2.extrude, meta(ops, "retract deleted step")), "BadParams");
    const reused = box(ops, 6, 6, 6, "B2");
    expect(reused.body).toBe("B2");
  });

  it("clips long inputs in errors, rejects empty parent, and detects ambiguity with rootName", () => {
    const ops = new PilotCadOps(kernel, solver);
    refused(ops.component.create({ parent: "" }, meta(ops, "empty parent")), "BadParams");

    const longName = "X".repeat(400);
    const e1 = refused(ops.component.activate({ component: longName }, meta(ops, "long comp")), "BadParams");
    expect(e1.what.length).toBeLessThanOrEqual(250);
    const e2 = refused(ops.component.moveBodies({ bodies: [longName], component: "root" }, meta(ops, "long body")), "BadParams");
    expect(e2.what.length).toBeLessThanOrEqual(250);

    // Child component sharing rootName ("Untitled") causes ambiguity when resolving by name.
    const child = must(ops.component.create({ name: "Untitled" }, meta(ops, "same as root"))).component!;
    expect(refused(ops.component.activate({ component: "Untitled" }, meta(ops, "ambiguous")), "BadParams").what).toMatch(/ambiguous/);
    // Explicit "root" or child step id still resolves unambiguously.
    must(ops.component.activate({ component: "root" }, meta(ops, "explicit root")));
    must(ops.component.activate({ component: child }, meta(ops, "explicit id")));
  });

  it("parents from_bodies under each body's owning component and protects move_features against implicit-target cuts, sketch collisions and moved-step amends", () => {
    const ops = new PilotCadOps(kernel, solver);
    const c1 = must(ops.component.create({ name: "Holder" }, meta(ops, "holder"))).component!;
    const holderBox = box(ops, 20, 20, 10, "HolderBody", "CommonSketch");

    // Implicit-target cut in Holder modifying HolderBody: moving only the cut + its sketch must be refused!
    const cutSk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "cut sk"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [5, 5], p1: [15, 15] }, meta(ops, "cut rect")));
    must(ops.sketch.finish({}, meta(ops, "cut fin")));
    const cutEx = must(ops.solid.extrude({ sketch: cutSk, distance: 10, operation: "cut" }, meta(ops, "implicit cut"))).feature;

    const c2 = must(ops.component.create({ name: "Other", parent: "root" }, meta(ops, "other"))).component!;
    // Create a sketch with the same name in Other to test collision.
    const otherBox = box(ops, 10, 10, 5, "OtherBody", "CommonSketch");
    expect(otherBox.body).toBe("OtherBody");

    // Refuses splitting implicit-target cut from HolderBody.
    expect(refused(ops.component.moveFeatures({ features: [cutSk, cutEx], component: c2 }, meta(ops, "split cut")), "BadParams").what).toMatch(/without naming it/);

    // Refuses moving Holder's sketch+body+cut into Other because "CommonSketch" collides.
    expect(refused(ops.component.moveFeatures({ features: [holderBox.sketch, holderBox.extrude, cutSk, cutEx], component: c2 }, meta(ops, "sketch clash")), "BadParams").what).toMatch(/CommonSketch/);

    // Moving all four into root succeeds, and amending the moved extrude afterwards evaluates inside root!
    must(ops.component.moveFeatures({ features: [holderBox.sketch, holderBox.extrude, cutSk, cutEx], component: "root" }, meta(ops, "move all to root")));
    expect(ops.getState().bodies.find((b) => b.name === "HolderBody")?.component).toBeUndefined();
    must(ops.amend(holderBox.extrude, { distance: 20 }, meta(ops, "amend moved extrude")));
    const afterAmend = ops.getState().bodies.find((b) => b.name === "HolderBody")!;
    expect(afterAmend.component).toBeUndefined();
    // 20x20x20 - 10x10x10 = 7000 mm^3
    expectClose(afterAmend.measures.volume_mm3!, 7000, 1e-3);

    // from_bodies parents the new component under the body's own component (c2), even when root is active.
    must(ops.component.activate({ component: "root" }, meta(ops, "activate root")));
    const fb = must(ops.component.fromBodies({ bodies: ["OtherBody"] }, meta(ops, "from_bodies")));
    const madeId = fb.components![0]!.component;
    expect(ops.getState().components?.find((c) => c.id === madeId)?.parent).toBe(c2);
  });

  // Value: protects=an extrude in a child component up to a point on the root body's top face records `to: {face:
  // {step, role: "top"}}`, and replay.grow previews a non-root extrude; fails_when=toAtPoint is scoped to the active
  // component again and the point is recorded bare; why_new=the C1 version asserted only that the extrude landed, which
  // a bare `{point}` also does; seam=none; no_claim=that the extrude follows the face when it moves (cross-component.test.ts).
  it("records an extrude's To point on another component's face and runs replay.grow cleanly on non-root extrudes", () => {
    const rt = new CadRuntime(kernel, solver);
    let rev = 0;
    const send = (call: OpCall, intent: string) => {
      const r = rt.handle({ kind: "mutate", mutation: { call, intent, expectedRevision: rev } });
      expect(r.kind === "mutated" && r.ok).toBe(true);
      if (r.kind === "mutated" && r.ok) rev = r.result.revision;
      return r;
    };
    // Root box of height 50 on XY.
    send({ op: "sketch.create", params: { plane: "XY" } }, "rsk");
    send({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 20] } }, "rrect");
    send({ op: "sketch.finish", params: {} }, "rfin");
    send({ op: "solid.extrude", params: { distance: 50, name: "RootTall" } }, "rex");

    // Child component with box of height 10.
    send({ op: "execute", id: "component.create", params: { name: "Child" } }, "mk child");
    send({ op: "sketch.create", params: { plane: "XY" } }, "csk");
    send({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, "crect");
    send({ op: "sketch.finish", params: {} }, "cfin");
    send({ op: "solid.extrude", params: { distance: 10, name: "ChildBox" } }, "cex");

    // replay.grow on the child component's extrude (entry 9, 1-indexed) must succeed!
    const begun = rt.handle({ kind: "replay.begin" });
    expect(begun.kind === "replay.begun" && begun.ok).toBe(true);
    const grown = rt.handle({ kind: "replay.grow", history: "path", upTo: 9, fraction: 0.5 });
    expect(grown.kind).toBe("replay.grown");
    if (grown.kind === "replay.grown") {
      expect(grown.ok).toBe(true);
      if (grown.ok) expect(grown.preview.result.evaluation.status).toBe("ok");
    }
    rt.handle({ kind: "replay.end" });

    // An extrude in Child up to [5, 5, 50] records RootTall's top face there, though RootTall is in the root (step A2,
    // decision 40 of docs/plans/2026-11-18-extensions-mesh-assemblies.md), as upstream's To Object pick names the face.
    const ops = new PilotCadOps(kernel, solver);
    const rootTall = box(ops, 20, 20, 50, "RootTall");
    must(ops.component.create({ name: "Child" }, meta(ops, "child")));
    const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "sk"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [5, 5] }, meta(ops, "rect")));
    must(ops.sketch.finish({}, meta(ops, "fin")));
    const toPoint = must(ops.solid.extrude({ sketch: sk, to: [5, 5, 50], name: "ToPt" }, meta(ops, "to point")));
    expect(toPoint.evaluation.status).toBe("ok");
    const recorded = ops.entries().map((e) => e.entry).find((e) => e.kind === "op" && e.stepId === toPoint.feature) as { params: Record<string, unknown> };
    expect(recorded.params["to"]).toEqual({ face: { step: rootTall.extrude, role: "top" } });
  });

  it("handles framePoint/frameDir/composeFrame, empty & open-surface component.properties, and cross-component project/thicken/emboss (A2)", () => {
    const rot90 = { origin: [10, 20, 30] as const, xDir: [0, 1, 0] as const, yDir: [-1, 0, 0] as const, normal: [0, 0, 1] as const };
    expect(framePoint(rot90, [1, 2, 3])).toEqual([8, 21, 33]);
    expect(frameDir(rot90, [1, 0, 0])).toEqual([0, 1, 0]);
    const composed = composeFrame(rot90, { origin: [5, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] });
    expect(composed.origin).toEqual([10, 25, 30]);
    expect(composed.xDir).toEqual([0, 1, 0]);
    expect(composeFrame(IDENTITY_FRAME, rot90)).toEqual(rot90);

    const ops = new PilotCadOps(kernel, solver);
    const rootBox = box(ops, 20, 20, 10, "RootBox");
    // Open surface in root
    const surfSk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "surf sk"))).feature;
    const ln = must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "surf line")));
    must(ops.sketch.finish({}, meta(ops, "surf fin")));
    const surf = must(ops.surface.extrude({ sketch: surfSk, curves: [ln.created!.curves[0]!], distance: 5, name: "RootSheet" }, meta(ops, "surf ex")));
    expect(surf.evaluation.status).toBe("ok");
    expect(surf.name).toBe("RootSheet");

    const emptyId = must(ops.component.create({ name: "EmptyComp" }, meta(ops, "empty"))).component!;
    const emptyProps = must(ops.component.properties({ component: emptyId }));
    expect(emptyProps.body_count).toBe(0);
    expect(emptyProps.total.bbox).toBeNull();
    expect(emptyProps.total.center_of_mass).toBeNull();
    expect(emptyProps.total.open_bodies_skipped).toBe(0);

    const rootProps = must(ops.component.properties({ component: "root", descendants: false }));
    expect(rootProps.total.open_bodies_skipped).toBe(1);
    expectClose(rootProps.total.volume_mm3, 20 * 20 * 10);

    // From EmptyComp (A2): sketch.project of a root sketch, surface.thicken of the root's sheet (the solid lands in EmptyComp),
    // and solid.emboss onto a root face (the root body is raised and stays in the root).
    const cSk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "child sk"))).feature;
    const rootCurve = ops.sketches().find((x) => x.stepId === rootBox.sketch)!.curves[0]!.id;
    must(ops.sketch.project({ refs: [{ sketch: rootBox.sketch, curve: rootCurve }] }, meta(ops, "cross project")));
    must(ops.sketch.rectangleTwoPoint({ p0: [2, 2], p1: [8, 8] }, meta(ops, "child rect")));
    must(ops.sketch.finish({}, meta(ops, "child fin")));
    const thick = must(ops.surface.thicken({ bodies: ["RootSheet"], thickness: 1, name: "SheetSolid" }, meta(ops, "cross thicken")));
    expect(ops.getState().bodies.find((b) => b.name === thick.name)?.component).toBe(emptyId);
    // A raised emboss onto a root face, with EmptyComp holding no solid of its own.
    must(ops.solid.emboss({ sketch: cSk, face: { step: rootBox.extrude, role: "top" }, depth: 1, profiles: [0] }, meta(ops, "cross emboss")));
    const raised = ops.getState().bodies.find((b) => b.name === "RootBox")!;
    expect(raised.component).toBeUndefined();
    expect(raised.measures.volume_mm3!).toBeGreaterThan(20 * 20 * 10);
  });

  it("bounds inUnit intent/operationId, rejects component.create with stepId root, and rejects oversized params", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, 10, 10, 5, "UnitBox");
    // Pre-seed an operationId matching `z#0` so inUnit must avoid colliding with it.
    must(ops.component.rename({ component: "root", name: "Seed" }, { intent: "seed", expected_revision: ops.revision, operationId: "z#0" }));
    const maxOp = "z".repeat(MAX_ID_CHARS);
    const maxIntent = "i".repeat(MAX_INTENT_CHARS);
    const fb = must(ops.component.fromBodies({ bodies: ["UnitBox"] }, { intent: maxIntent, expected_revision: ops.revision, operationId: maxOp }));
    expect(fb.components).toHaveLength(1);
    // Serializing and re-parsing must succeed cleanly (no E_LOG_ENTRY from oversized opId/intent or duplicate opId).
    const reparsed = parseLog(serializeLog(ops.entries(), "2026-12-19T00:00:00Z"), loadableCommands(), loadedParamsError);
    expect(reparsed.ok).toBe(true);

    // Log with component.create having stepId "root" is rejected by parseLog.
    const badRootHeader = JSON.stringify({ kind: "header", schema: 1, saved: "2026-12-19T00:00:00.000Z" });
    const badRootLine = JSON.stringify({
      index: 0,
      parent: -1,
      revision: 1,
      entry: {
        kind: "op",
        at: "2026-12-19T00:00:00.000Z",
        intent: "bad root",
        operationId: "op-root",
        stepId: ROOT_COMPONENT,
        command: "component.create",
        params: { name: "Evil" },
      },
    });
    const parsedBad = parseLog(`${badRootHeader}\n${badRootLine}\n`, loadableCommands(), loadedParamsError);
    expect(parsedBad.ok).toBe(false);
    if (!parsedBad.ok) expect(parsedBad.error.code).toBe("E_LOG_ENTRY");

    // loadedParamsError rejects >MAX_ID_CHARS component/body/feature names and whitespace-padded names.
    expect(loadedParamsError("component.create", { name: " ".repeat(100) + "A".repeat(150) })).toBeTruthy();
    expect(loadedParamsError("component.rename", { component: "c".repeat(MAX_ID_CHARS + 1), name: "Ok" })).toBeTruthy();
    expect(loadedParamsError("component.move_bodies", { component: "root", bodies: ["b".repeat(MAX_ID_CHARS + 1)] })).toBeTruthy();
    expect(loadedParamsError("component.move_features", { component: "root", features: ["f1", "f1"] })).toBeTruthy();
  });

  it("keeps deleted component steps retracted (no zombie conflicts/fillets/sketches), isolates replay targets, and preserves non-retroactive move_bodies/move_features semantics", () => {
    const ops = new PilotCadOps(kernel, solver);
    const cA = must(ops.component.create({ name: "CompA" }, meta(ops, "cA"))).component!;
    const boxA = box(ops, 10, 10, 10, "SharedName");
    // Delete CompA, then recreate SharedName in root: old extrude step must NOT be usable for fillet/sketch.
    must(ops.component.delete({ component: cA }, meta(ops, "del cA")));
    const rootBox = box(ops, 20, 20, 10, "SharedName");
    refused(ops.solid.fillet({ edges: { all: boxA.extrude }, radius: 1 }, meta(ops, "fillet deleted step")), "UnresolvedReference");
    refused(ops.solid.extrude({ sketch: boxA.sketch, distance: 5 }, meta(ops, "extrude deleted sketch")), "UnresolvedReference");

    // Historical move_bodies in A->B must NOT block unrelated move_features from B->root.
    const comp1 = must(ops.component.create({ name: "Comp1" }, meta(ops, "c1"))).component!;
    const b1 = box(ops, 10, 10, 5, "MovedBody");
    const fillet1 = must(ops.solid.fillet({ edges: { all: b1.extrude }, radius: 1 }, meta(ops, "fillet b1"))).feature;
    expect(fillet1).toBeTruthy();
    const comp2 = must(ops.component.create({ name: "Comp2", parent: "root" }, meta(ops, "c2"))).component!;
    must(ops.component.moveBodies({ bodies: ["MovedBody"], component: comp2 }, meta(ops, "transfer b1")));
    const b2 = box(ops, 8, 8, 4, "UnrelatedBody", "UnrelatedSk");
    must(ops.component.moveFeatures({ features: [b2.sketch, b2.extrude], component: "root" }, meta(ops, "move unrelated")));
    expect(ops.getState().bodies.find((b) => b.name === "UnrelatedBody")?.component).toBeUndefined();

    // move_bodies whose recorded maker is retracted must fail instead of falling back to another body with the same name.
    const ops2 = new PilotCadOps(kernel, solver);
    const d1 = must(ops2.component.create({ name: "Dest" }, meta(ops2, "dest"))).component!;
    must(ops2.component.activate({ component: "root" }, meta(ops2, "root")));
    const orig = box(ops2, 10, 10, 5, "Target");
    const keep = box(ops2, 12, 12, 5, "Other");
    const mv = must(ops2.component.moveBodies({ bodies: ["Target"], component: d1 }, meta(ops2, "move target")));
    // Retract orig extrude and rename Other -> Target: move_bodies recorded orig.extrude as maker, so it must fail and NOT move Other!
    must(ops2.retract(orig.extrude, meta(ops2, "retract orig")));
    must(ops2.amend(keep.extrude, { name: "Target" }, meta(ops2, "rename other to Target")));
    expect(ops2.getState().steps.find((s) => s.stepId === mv.feature)?.status).toBe("failed");
    expect(ops2.getState().bodies.find((b) => b.name === "Target")?.component).toBeUndefined();

    // Retracting parent component transitively retracts child component and grandchild steps cleanly (no "failed" errors).
    const ops3 = new PilotCadOps(kernel, solver);
    const parentId = must(ops3.component.create({ name: "Parent" }, meta(ops3, "parent"))).component!;
    const childId = must(ops3.component.create({ name: "Child" }, meta(ops3, "child"))).component!;
    const grandBox = box(ops3, 10, 10, 5, "GrandBody");
    must(ops3.retract(parentId, meta(ops3, "retract parent")));
    const st3 = ops3.getState();
    expect(st3.components).toBeUndefined();
    expect(st3.bodies).toHaveLength(0);
    expect(st3.steps.find((s) => s.stepId === childId)?.status).toBe("retracted");
    expect(st3.steps.find((s) => s.stepId === grandBox.extrude)?.status).toBe("retracted");

    // component.delete + unrelated root sketch.edit + reused body name keeps the new root body intact.
    const ops4 = new PilotCadOps(kernel, solver);
    const rSk = must(ops4.sketch.create({ plane: "XY" }, meta(ops4, "rsk"))).feature;
    must(ops4.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops4, "rrect")));
    must(ops4.sketch.finish({}, meta(ops4, "rfin")));
    const tmpComp = must(ops4.component.create({ name: "Temp" }, meta(ops4, "tmp"))).component!;
    box(ops4, 5, 5, 5, "ReusedName");
    must(ops4.component.activate({ component: "root" }, meta(ops4, "root")));
    must(ops4.sketch.edit({ sketch: rSk }, meta(ops4, "edit rsk")));
    must(ops4.sketch.finish({}, meta(ops4, "refin")));
    must(ops4.component.delete({ component: tmpComp }, meta(ops4, "del tmp")));
    must(ops4.solid.extrude({ sketch: rSk, distance: 8, name: "ReusedName" }, meta(ops4, "reuse name")));
    const cold4 = PilotCadOps.fromEntries(kernel, solver, ops4.entries().map((e) => e.entry));
    expect(cold4.getState().bodies.map((b) => b.name)).toEqual(["ReusedName"]);

    // Replay of a hand-written log with an explicit target in another component.
    const crossEntries: Entry[] = [
      ...ops.entries().slice(0, 1).map((e) => e.entry), // keep unused reference out
    ];
    void crossEntries;
    const opsIso = new PilotCadOps(kernel, solver);
    const rBox = box(opsIso, 20, 20, 10, "RootIso");
    const isoComp = must(opsIso.component.create({ name: "Iso" }, meta(opsIso, "iso"))).component!;
    const iSk = must(opsIso.sketch.create({ plane: "XY" }, meta(opsIso, "isk"))).feature;
    must(opsIso.sketch.rectangleTwoPoint({ p0: [2, 2], p1: [8, 8] }, meta(opsIso, "irect")));
    must(opsIso.sketch.finish({}, meta(opsIso, "ifin")));
    const forgedEntries: Entry[] = [
      ...opsIso.entries().map((e) => e.entry),
      {
        kind: "op",
        at: "2026-12-19T00:00:00Z",
        intent: "cross target",
        operationId: "forged-cross-target",
        stepId: "01KD0000000000000000000001",
        command: "solid.extrude",
        component: isoComp,
        params: { sketch: iSk, distance: 5, operation: "cut", targets: [rBox.body] },
        decided: { targets: [rBox.extrude] },
      },
    ];
    // A cut in Iso that names a root body cuts it, and the body stays in the root (decision 40, A2).
    const forged = PilotCadOps.fromEntries(kernel, solver, forgedEntries);
    expect(forged.getState().steps.find((s) => s.stepId === "01KD0000000000000000000001")?.status).toBe("ok");
    const cutRoot = forged.getState().bodies.find((b) => b.name === "RootIso")!;
    expect(cutRoot.component).toBeUndefined();
    expectClose(cutRoot.measures.volume_mm3!, 20 * 20 * 10 - 6 * 6 * 5);
    expect(rootBox.body).toBe("SharedName");
  });

  it("isolates activeComponent across concurrent CadRuntime sessions and avoids replay.grow operationId collisions", () => {
    const rt = new CadRuntime(kernel, solver);
    const ui = rt.connect();
    const agent = rt.connect();

    const r1 = rt.handle({ kind: "mutate", mutation: { call: { op: "execute", id: "component.create", params: { name: "AgentComp" } }, intent: "create", expectedRevision: 0 } }, agent);
    expect(r1.kind === "mutated" && r1.ok).toBe(true);
    const agentComp = r1.kind === "mutated" && r1.ok ? r1.result.component! : "";
    expect(agentComp).toBeTruthy();

    // UI session is still on root! Creating a sketch from UI must land in root, not AgentComp.
    const rev1 = rt.ops.revision;
    const r2 = rt.handle({ kind: "mutate", mutation: { call: { op: "sketch.create", params: { plane: "XY" } }, intent: "ui sk", expectedRevision: rev1 } }, ui);
    expect(r2.kind === "mutated" && r2.ok).toBe(true);
    if (r2.kind === "mutated" && r2.ok) {
      expect(r2.snapshot.state.activeComponent).toBeUndefined();
      expect(r2.snapshot.sketches[0]?.component).toBeUndefined();
    }
    const r3 = rt.handle({ kind: "mutate", mutation: { call: { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, intent: "rect", expectedRevision: rt.ops.revision } }, ui);
    expect(r3.kind === "mutated" && r3.ok).toBe(true);
    rt.handle({ kind: "mutate", mutation: { call: { op: "sketch.finish", params: {} }, intent: "fin", expectedRevision: rt.ops.revision } }, ui);

    // Agent session is still on AgentComp! Use operationId "grow-activate" to prove replay.grow no longer collides with it.
    const r4 = rt.handle({ kind: "mutate", mutation: { call: { op: "sketch.create", params: { plane: "XY" } }, intent: "agent sk", expectedRevision: rt.ops.revision, operationId: "grow-activate" } }, agent);
    expect(r4.kind === "mutated" && r4.ok).toBe(true);
    if (r4.kind === "mutated" && r4.ok) {
      expect(r4.snapshot.state.activeComponent).toBe(agentComp);
      expect(r4.snapshot.sketches.at(-1)?.component).toBe(agentComp);
    }
    rt.handle({ kind: "mutate", mutation: { call: { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [8, 8] } }, intent: "rect2", expectedRevision: rt.ops.revision } }, agent);
    rt.handle({ kind: "mutate", mutation: { call: { op: "sketch.finish", params: {} }, intent: "fin2", expectedRevision: rt.ops.revision } }, agent);
    const r5 = rt.handle({ kind: "mutate", mutation: { call: { op: "solid.extrude", params: { distance: 6, name: "AgentBox" } }, intent: "ex", expectedRevision: rt.ops.revision } }, agent);
    expect(r5.kind === "mutated" && r5.ok).toBe(true);

    const begun = rt.handle({ kind: "replay.begin" }, ui);
    expect(begun.kind === "replay.begun" && begun.ok).toBe(true);
    const count = begun.kind === "replay.begun" && begun.ok ? begun.histories.path.length : 0;
    const grown = rt.handle({ kind: "replay.grow", history: "path", upTo: count, fraction: 0.5 }, ui);
    expect(grown.kind === "replay.grown" && grown.ok).toBe(true);
    rt.handle({ kind: "replay.end" }, ui);

    // Public snapshot(ui) reflects ui's activeComponent even right after agent ran an op.
    expect(rt.snapshot(ui).state.activeComponent).toBeUndefined();
    expect(rt.snapshot(agent).state.activeComponent).toBe(agentComp);

    // Retrying activation with the same operationId after reconnect activates the component on the new session.
    const actRev = rt.ops.revision;
    const a1 = rt.handle({ kind: "mutate", mutation: { call: { op: "execute", id: "component.activate", params: { component: agentComp } }, intent: "act", expectedRevision: actRev, operationId: "retry-act" } }, ui);
    expect(a1.kind === "mutated" && a1.ok).toBe(true);
    const ui2 = rt.connect();
    const a2 = rt.handle({ kind: "mutate", mutation: { call: { op: "execute", id: "component.activate", params: { component: agentComp } }, intent: "act", expectedRevision: actRev, operationId: "retry-act" } }, ui2);
    expect(a2.kind === "mutated" && a2.ok).toBe(true);
    if (a2.kind === "mutated" && a2.ok) {
      expect(a2.result.active).toBe(agentComp);
      expect(a2.snapshot.state.activeComponent).toBe(agentComp);
    }
  });

  it("guards moved-feature amends, preserves transferred fillets across sketch edits, and keeps the steps of consumed transferred bodies on delete", () => {
    // 1. Amending a moved extrusion's boolean operation is refused (leaving root and child bodies intact),
    // while amending pure dimensions succeeds cleanly on both live and cold replay.
    const ops = new PilotCadOps(kernel, solver);
    box(ops, 10, 10, 10, "RootCube"); // 1000 mm^3 in root
    const child = must(ops.component.create({ name: "Child" }, meta(ops, "child"))).component!;
    box(ops, 10, 10, 10, "ChildCube"); // 1000 mm^3 in Child
    must(ops.component.activate({ component: "root" }, meta(ops, "root")));
    const tool = box(ops, 6, 6, 5, "ToolBox"); // 180 mm^3 overlapping both
    must(ops.component.moveFeatures({ features: [tool.sketch, tool.extrude], component: child }, meta(ops, "move tool")));
    refused(ops.amend(tool.extrude, { operation: "cut" }, meta(ops, "amend moved op")), "BadParams");
    must(ops.amend(tool.extrude, { distance: 10 }, meta(ops, "amend moved dist")));
    expectClose(ops.getState().bodies.find((b) => b.name === "RootCube")!.measures.volume_mm3!, 1000, 1e-3);
    expectClose(ops.getState().bodies.find((b) => b.name === "ChildCube")!.measures.volume_mm3!, 1000, 1e-3);
    expectClose(ops.getState().bodies.find((b) => b.name === "ToolBox")!.measures.volume_mm3!, 360, 1e-3);
    const cold1 = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expectClose(cold1.getState().bodies.find((b) => b.name === "RootCube")!.measures.volume_mm3!, 1000, 1e-3);
    expectClose(cold1.getState().bodies.find((b) => b.name === "ToolBox")!.measures.volume_mm3!, 360, 1e-3);

    // 2. Transferred body's fillet survives editing an unrelated root sketch on both live and cold replay.
    const ops2 = new PilotCadOps(kernel, solver);
    const b1 = box(ops2, 10, 10, 10, "Box1");
    const b2 = box(ops2, 12, 12, 12, "Box2");
    const dest = must(ops2.component.create({ name: "Dest" }, meta(ops2, "dest"))).component!;
    must(ops2.component.moveBodies({ bodies: [b2.body], component: dest }, meta(ops2, "move b2")));
    const fil = must(ops2.solid.fillet({ edges: { all: b2.extrude }, radius: 1 }, meta(ops2, "fillet b2"))).feature;
    must(ops2.component.activate({ component: "root" }, meta(ops2, "root")));
    must(ops2.sketch.edit({ sketch: b1.sketch }, meta(ops2, "edit b1 sk")));
    must(ops2.sketch.finish({}, meta(ops2, "finish b1 sk")));
    expect(ops2.getState().steps.find((s) => s.stepId === fil)?.status).toBe("ok");
    const cold2 = PilotCadOps.fromEntries(kernel, solver, ops2.entries().map((e) => e.entry));
    expect(cold2.getState().steps.find((s) => s.stepId === fil)?.status).toBe("ok");

    // 3. Combining a transferred body from CompA into CompB: deleting CompA keeps the steps that made it (decision 41).
    const ops3 = new PilotCadOps(kernel, solver);
    const compA = must(ops3.component.create({ name: "CompA" }, meta(ops3, "cA"))).component!;
    const boxA = box(ops3, 10, 10, 10, "BoxA");
    const compB = must(ops3.component.create({ name: "CompB", parent: "root" }, meta(ops3, "cB"))).component!;
    const boxB = box(ops3, 20, 20, 10, "BoxB");
    must(ops3.component.moveBodies({ bodies: [boxA.body], component: compB }, meta(ops3, "mv A->B")));
    must(ops3.solid.combine({ target: boxB.body, tools: [boxA.body], operation: "join" }, meta(ops3, "join A into B")));
    const del3 = must(ops3.component.delete({ component: compA }, meta(ops3, "delete consumed source")));
    expect(del3.kept).toEqual(expect.arrayContaining([compA, boxA.sketch, boxA.extrude]));
    expect(del3.users).toEqual([compB]);
    expectClose(ops3.getState().bodies.find((b) => b.name === "BoxB")!.measures.volume_mm3!, 20 * 20 * 10, 1e-3);

    // 4. move_features refuses splitting an implicit-target cut that completely consumed its target body.
    const ops4 = new PilotCadOps(kernel, solver);
    const victim = box(ops4, 10, 10, 10, "Victim");
    const bigSk = must(ops4.sketch.create({ plane: "XY" }, meta(ops4, "big sk"))).feature;
    must(ops4.sketch.rectangleTwoPoint({ p0: [-5, -5], p1: [15, 15] }, meta(ops4, "big rect")));
    must(ops4.sketch.finish({}, meta(ops4, "big fin")));
    const wipe = must(ops4.solid.extrude({ sketch: bigSk, distance: 20, operation: "cut" }, meta(ops4, "wipe"))).feature;
    expect(ops4.getState().bodies).toHaveLength(0);
    const emp = must(ops4.component.create({ name: "Empty" }, meta(ops4, "emp"))).component!;
    refused(ops4.component.moveFeatures({ features: [bigSk, wipe], component: emp }, meta(ops4, "split consumed cut")), "BadParams");
    expect(victim.body).toBe("Victim");
  });

  it("isolates retracted feature moves, keeps intended contacts in root, verifies extension ownership, and cleans up transitive retractions and deleted later sketches", () => {
    // 1. Retracting a feature transfer leaves the root extrude reading the child's sketch across components (A2).
    const ops = new PilotCadOps(kernel, solver);
    const c1 = must(ops.component.create({ name: "Child" }, meta(ops, "child"))).component!;
    const cSk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "csk"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "crect")));
    must(ops.sketch.finish({}, meta(ops, "cfin")));
    const mv = must(ops.component.moveFeatures({ features: [cSk], component: "root" }, meta(ops, "move sk to root"))).feature;
    must(ops.component.activate({ component: "root" }, meta(ops, "root")));
    const ex = must(ops.solid.extrude({ sketch: cSk, distance: 5, name: "RootEx" }, meta(ops, "ex"))).feature;
    must(ops.retract(mv, meta(ops, "retract move")));
    expect(ops.getState().steps.find((s) => s.stepId === ex)?.status).toBe("ok");
    expect(ops.getState().bodies.map((b) => [b.name, b.component])).toEqual([["RootEx", undefined]]);
    expect(ops.sketches().find((x) => x.stepId === cSk)?.component).toBe(c1);

    // 2. Intended contacts always record in root and survive deleting or retracting an active child component.
    const ops2 = new PilotCadOps(kernel, solver);
    box(ops2, 10, 10, 10, "Part1");
    box(ops2, 10, 10, 10, "Part2");
    const tmp = must(ops2.component.create({ name: "Tmp" }, meta(ops2, "tmp"))).component!;
    must(ops2.execute("assembly.intended_contact.add", { a: "Part1", b: "Part2", reason: "bolt" }, meta(ops2, "contact")));
    must(ops2.retract(tmp, meta(ops2, "retract tmp")));
    const listed = must(ops2.read("assembly.intended_contact.list", {})) as { contacts: unknown[] };
    expect(listed.contacts).toHaveLength(1);

    // 3. Transitive component retraction frees body names and marks child steps retracted in foldedSteps.
    const ops3 = new PilotCadOps(kernel, solver);
    const pComp = must(ops3.component.create({ name: "P" }, meta(ops3, "p"))).component!;
    const pBox = box(ops3, 10, 10, 5, "ReuseMe");
    must(ops3.retract(pComp, meta(ops3, "retract p")));
    expect(ops3.foldedSteps().find((s) => s.stepId === pBox.extrude)?.retracted).toBe(true);
    const fresh = box(ops3, 8, 8, 4, "ReuseMe");
    expect(fresh.body).toBe("ReuseMe");

    // 4. Deleting a later component with a sketch does not obstruct retracting an earlier extension step.
    const ops4 = new PilotCadOps(kernel, solver);
    const wing = must(ops4.execute("test.comp.wing/make", { span: 20, name: "Wing1" }, meta(ops4, "wing")));
    const later = must(ops4.component.create({ name: "Later" }, meta(ops4, "later"))).component!;
    box(ops4, 5, 5, 5, "LaterBox");
    must(ops4.component.delete({ component: later }, meta(ops4, "del later")));
    must(ops4.retract(wing.feature, meta(ops4, "retract wing")));
    expect(ops4.getState().components).toBeUndefined();

    // 5. Retracting an extension step whose decided.component points to an unrelated user component does NOT delete it.
    const ops5 = new PilotCadOps(kernel, solver);
    const userComp = must(ops5.component.create({ name: "UserOwned" }, meta(ops5, "user comp"))).component!;
    box(ops5, 10, 10, 5, "UserBody");
    const forgedExt: Entry[] = [
      ...ops5.entries().map((e) => e.entry),
      {
        kind: "op",
        at: "2026-12-19T00:00:00Z",
        intent: "forged ext",
        operationId: "forged-ext",
        stepId: "01KD0000000000000000000099",
        command: "test.comp.wing/make",
        params: { span: 20 },
        decided: { extension: "1.0.0", generated: {}, component: userComp },
      },
    ];
    const ops5Loaded = PilotCadOps.fromEntries(kernel, solver, forgedExt);
    must(ops5Loaded.retract("01KD0000000000000000000099", meta(ops5Loaded, "retract forged ext")));
    expect(ops5Loaded.getState().components?.some((c) => c.id === userComp)).toBe(true);
    expect(ops5Loaded.getState().bodies.some((b) => b.name === "UserBody")).toBe(true);
    expect(c1).toBeTruthy();
  });

  it("enforces loadedParamsError amend bounds, parseComponentName/move_features boundaries, and component-scoped canvases", () => {
    // 1. loadedParamsError mirrors component.create / component.rename immutability checks.
    // `parent` is the first placement's, which occurrence.reparent amends (A1).
    expect(loadedParamsError("component.create", { name: "A", parent: "root" }, { parent: "root" })).toBeNull();
    expect(loadedParamsError("component.create", { name: "A", parent: 5 }, { parent: 5 })).toMatch(/parent/);
    expect(loadedParamsError("component.create", { name: "A", activate: false }, { activate: false })).toMatch(/activate/);
    expect(loadedParamsError("component.create", { name: "A" }, { name: null })).toMatch(/name/);
    expect(loadedParamsError("component.rename", { component: "root", name: "A" }, { component: "root" })).toMatch(/target/);
    expect(loadedParamsError("component.rename", { component: "root", name: "A" }, { name: null })).toMatch(/name/);

    // 2. parseComponentName 128 code-point boundary + control characters, and move_features transferred-maker/non-movable refusals.
    const ops = new PilotCadOps(kernel, solver);
    refused(ops.component.create({ name: "Bad\nName" }, meta(ops, "newline")), "BadParams");
    refused(ops.component.create({ name: "Bad\tName" }, meta(ops, "tab")), "BadParams");
    refused(ops.component.create({ name: "α".repeat(129) }, meta(ops, "129")), "BadParams");
    must(ops.component.create({ name: "α".repeat(128) }, meta(ops, "128")));
    must(ops.component.activate({ component: "root" }, meta(ops, "root")));
    const dest = must(ops.component.create({ name: "Dest", activate: false }, meta(ops, "dest"))).component!;
    const b = box(ops, 10, 10, 5, "MovedBox");
    const mv = must(ops.component.moveBodies({ bodies: [b.body], component: dest }, meta(ops, "mv")));
    refused(ops.component.moveFeatures({ features: [b.sketch, b.extrude], component: dest }, meta(ops, "transferred maker")), "BadParams");
    refused(ops.component.moveFeatures({ features: [mv.feature], component: dest }, meta(ops, "non-movable")), "BadParams");

    // 3. Component-scoped canvases: insert in child, refuse cross-component anchor edit & frame_sketch, delete cleans up canvas.
    const png1x1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const opsC = new PilotCadOps(kernel, solver);
    const asset = must(opsC.addAsset(png1x1));
    const rootSk = must(opsC.sketch.create({ plane: "XY" }, meta(opsC, "rsk"))).feature;
    must(opsC.sketch.finish({}, meta(opsC, "rfin")));
    const part = must(opsC.component.create({ name: "Part" }, meta(opsC, "part"))).component!;
    const cv = must(opsC.execute("canvas.insert", { path: asset.asset, plane: "XY", width: 20, name: "Blueprint" }, meta(opsC, "insert canvas")));
    expect(opsC.getState().canvases?.find((c) => c.id === cv.canvas)?.component).toBe(part);
    // Cross-component frame_sketch against an open sketch in root is refused.
    must(opsC.component.activate({ component: "root" }, meta(opsC, "root")));
    must(opsC.sketch.edit({ sketch: rootSk }, meta(opsC, "open root sk")));
    refused(opsC.execute("canvas.frame_sketch", { canvas: cv.canvas }, meta(opsC, "cross frame")), "BadParams");
    must(opsC.sketch.finish({}, meta(opsC, "close root sk")));
    // Deleting Part removes its canvas.
    must(opsC.component.delete({ component: part }, meta(opsC, "del part")));
    expect(opsC.getState().canvases ?? []).toHaveLength(0);
  });

  it("replays moved features chronologically without retroactive cuts, handles chained moves, avoids scheduler deadlocks, and guards forged generated steps and cached activation retries", () => {
    // 1. Moving features into a component with an earlier implicit cut does NOT retroactively cut the moved body.
    const ops1 = new PilotCadOps(kernel, solver);
    const boxA = box(ops1, 10, 10, 10, "BoxA"); // 1000 mm^3 in root
    const compB = must(ops1.component.create({ name: "CompB" }, meta(ops1, "cB"))).component!;
    box(ops1, 20, 20, 10, "BoxB"); // 4000 mm^3 in CompB
    const cutSk = must(ops1.sketch.create({ plane: "XY" }, meta(ops1, "cutSk"))).feature;
    must(ops1.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops1, "cutRect")));
    must(ops1.sketch.finish({}, meta(ops1, "cutFin")));
    must(ops1.solid.extrude({ sketch: cutSk, distance: 10, operation: "cut" }, meta(ops1, "cutB")));
    // Now move BoxA from root into CompB: BoxA must survive untouched (1000 mm^3)!
    must(ops1.component.moveFeatures({ features: [boxA.sketch, boxA.extrude], component: compB }, meta(ops1, "move A->B")));
    expectClose(ops1.getState().bodies.find((b) => b.name === "BoxA")!.measures.volume_mm3!, 1000, 1e-3);
    expectClose(ops1.getState().bodies.find((b) => b.name === "BoxB")!.measures.volume_mm3!, 3000, 1e-3);
    const cold1 = PilotCadOps.fromEntries(kernel, solver, ops1.entries().map((e) => e.entry));
    expectClose(cold1.getState().bodies.find((b) => b.name === "BoxA")!.measures.volume_mm3!, 1000, 1e-3);

    // 2. Chained moves (root -> C1 -> C2) with an intervening dependent fillet created in C1 replay cleanly.
    const ops2 = new PilotCadOps(kernel, solver);
    const bChain = box(ops2, 10, 10, 10, "ChainBox");
    const c1 = must(ops2.component.create({ name: "C1" }, meta(ops2, "c1"))).component!;
    must(ops2.component.moveFeatures({ features: [bChain.sketch, bChain.extrude], component: c1 }, meta(ops2, "root->C1")));
    const fChain = must(ops2.solid.fillet({ edges: { all: bChain.extrude }, radius: 1 }, meta(ops2, "fillet in C1"))).feature;
    const c2 = must(ops2.component.create({ name: "C2", parent: "root" }, meta(ops2, "c2"))).component!;
    must(ops2.component.moveFeatures({ features: [bChain.sketch, bChain.extrude, fChain], component: c2 }, meta(ops2, "C1->C2")));
    expect(ops2.getState().steps.find((s) => s.stepId === fChain)?.status).toBe("ok");
    expect(ops2.getState().bodies.find((b) => b.name === "ChainBox")?.component).toBe(c2);
    const cold2 = PilotCadOps.fromEntries(kernel, solver, ops2.entries().map((e) => e.entry));
    expect(cold2.getState().steps.find((s) => s.stepId === fChain)?.status).toBe("ok");
    expect(cold2.getState().bodies.find((b) => b.name === "ChainBox")?.component).toBe(c2);

    // 3. sketch.edit + sketch.project(origin) after component.move_bodies does NOT deadlock or lose the body.
    const ops3 = new PilotCadOps(kernel, solver);
    const bEdit = box(ops3, 10, 10, 10, "EditMe");
    const dest3 = must(ops3.component.create({ name: "Dest3" }, meta(ops3, "d3"))).component!;
    const mv3 = must(ops3.component.moveBodies({ bodies: [bEdit.body], component: dest3 }, meta(ops3, "mv3"))).feature;
    must(ops3.component.activate({ component: "root" }, meta(ops3, "root")));
    must(ops3.sketch.edit({ sketch: bEdit.sketch }, meta(ops3, "edit sk")));
    must(ops3.execute("sketch.project", { refs: ["origin"] }, meta(ops3, "proj origin")));
    must(ops3.sketch.finish({}, meta(ops3, "fin edit")));
    expect(ops3.getState().steps.find((s) => s.stepId === mv3)?.status).toBe("ok");
    expect(ops3.getState().bodies.find((b) => b.name === "EditMe")?.component).toBe(dest3);
    const cold3 = PilotCadOps.fromEntries(kernel, solver, ops3.entries().map((e) => e.entry));
    expect(cold3.getState().steps.find((s) => s.stepId === mv3)?.status).toBe("ok");
    expect(cold3.getState().bodies.find((b) => b.name === "EditMe")?.component).toBe(dest3);

    // 4. Deleting a later child component does NOT allow retracting an earlier root sketch.finish (would strand root sketch).
    const ops4 = new PilotCadOps(kernel, solver);
    const rSk = must(ops4.sketch.create({ plane: "XY" }, meta(ops4, "rsk"))).feature;
    must(ops4.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops4, "rrect")));
    const rFin = must(ops4.sketch.finish({}, meta(ops4, "rfin"))).feature;
    const cDel = must(ops4.component.create({ name: "LaterDel" }, meta(ops4, "cDel"))).component!;
    box(ops4, 5, 5, 5, "LaterDelBox");
    must(ops4.component.delete({ component: cDel }, meta(ops4, "del later")));
    refused(ops4.retract(rFin, meta(ops4, "retract rFin")), "Disabled");
    expect(rSk).toBeTruthy();

    // 5. Forged decided.generated pointing to an unrelated user body step does NOT retract it on retractExtension.
    const ops5 = new PilotCadOps(kernel, solver);
    const userBox = box(ops5, 10, 10, 5, "ProtectedBody");
    const forgedGen: Entry[] = [
      ...ops5.entries().map((e) => e.entry),
      {
        kind: "op",
        at: "2026-12-19T00:00:00Z",
        intent: "forged gen",
        operationId: "forged-gen",
        stepId: "01KD0000000000000000000088",
        command: "test.comp.wing/make",
        params: { span: 20 },
        decided: { extension: "1.0.0", generated: { fake: userBox.extrude } },
      },
    ];
    const ops5Loaded = PilotCadOps.fromEntries(kernel, solver, forgedGen);
    must(ops5Loaded.retract("01KD0000000000000000000088", meta(ops5Loaded, "retract forged gen")));
    expect(ops5Loaded.getState().bodies.some((b) => b.name === "ProtectedBody")).toBe(true);

    // 6. Break Link keeps detached projected geometry intact after source body moves to another component.
    const ops6 = new PilotCadOps(kernel, solver);
    const src6 = box(ops6, 10, 10, 10, "Src6");
    const projSk = must(ops6.sketch.create({ plane: "XY" }, meta(ops6, "projSk"))).feature;
    const projRes = must(ops6.execute("sketch.project", { refs: [{ body: { step: src6.extrude } }] }, meta(ops6, "proj src")));
    const inspected = must(ops6.sketch.inspect({ sketch: projSk }));
    const linkIds = (inspected.links ?? []).map((l) => l.id);
    expect(linkIds.length).toBeGreaterThan(0);
    for (const lid of linkIds) must(ops6.execute("sketch.break_link", { link: lid }, meta(ops6, `break ${lid}`)));
    must(ops6.sketch.finish({}, meta(ops6, "fin proj")));
    const dest6 = must(ops6.component.create({ name: "Dest6" }, meta(ops6, "d6"))).component!;
    must(ops6.component.moveBodies({ bodies: [src6.body], component: dest6 }, meta(ops6, "move src6")));
    expect(ops6.getState().steps.find((s) => s.stepId === projRes.feature)?.status).toBe("ok");
    const cold6 = PilotCadOps.fromEntries(kernel, solver, ops6.entries().map((e) => e.entry));
    expect(cold6.getState().steps.find((s) => s.stepId === projRes.feature)?.status).toBe("ok");

    // 7. Retrying cached component.activate while a sketch is open is refused Disabled; amendError matches loadedParamsError.
    const ops7 = new PilotCadOps(kernel, solver);
    const c7 = must(ops7.component.create({ name: "C7" }, meta(ops7, "c7"))).component!;
    const ren7 = must(ops7.component.rename({ component: c7, name: "C7Renamed" }, meta(ops7, "ren7"))).feature;
    refused(ops7.amend(c7, { parent: "root" }, meta(ops7, "same parent")), "BadParams");
    refused(ops7.amend(ren7, { component: c7 }, meta(ops7, "same comp")), "BadParams");
    const actMeta = { intent: "act root", expected_revision: ops7.revision, operationId: "act-retry-open" };
    must(ops7.component.activate({ component: "root" }, actMeta));
    must(ops7.sketch.create({ plane: "XY" }, meta(ops7, "open sk")));
    // Same operationId while sketch is open & revision moved must be refused, never silently switching active component!
    refused(ops7.component.activate({ component: "root" }, actMeta), "Conflict");
    // Even at matching revision while sketch is open, cached retry is refused Disabled!
    must(ops7.sketch.finish({}, meta(ops7, "fin sk")));
    const actMeta2 = { intent: "act c7", expected_revision: ops7.revision, operationId: "act-retry-same-rev" };
    must(ops7.component.activate({ component: c7 }, actMeta2));
    // Re-activating with the same opId while no sketch is open succeeds:
    must(ops7.component.activate({ component: c7 }, actMeta2));

    // 8. solid.hole: with no targets it drills its own component's bodies; a named body of another component is drilled
    // (decision 40, A2); moving an implicit-target hole away from its body is refused; component.delete clears its
    // cosmetic thread and keeps the hole the root plate still shows (decision 41).
    const ops8 = new PilotCadOps(kernel, solver);
    const rootPlate = box(ops8, 30, 30, 10, "RootPlate");
    const sub = must(ops8.component.create({ name: "SubPlateComp" }, meta(ops8, "sub"))).component!;
    // Active component has no body yet -> solid.hole is refused Disabled even though root has RootPlate.
    refused(ops8.solid.hole({ position: [15, 15, 10], diameter: 6, depth: 5 }, meta(ops8, "hole empty comp")), "Disabled");
    // A named target in another component is drilled, and stays in the root.
    const subPlate = box(ops8, 30, 30, 10, "SubPlate");
    const crossHole = must(ops8.solid.hole({ position: [15, 15, 10], diameter: 6, depth: 5, targets: [rootPlate.body] }, meta(ops8, "cross hole"))).feature;
    const rootDrilled = ops8.getState().bodies.find((b) => b.name === "RootPlate")!;
    expect(rootDrilled.component).toBeUndefined();
    expectClose(rootDrilled.measures.volume_mm3!, 9000 - Math.PI * 9 * 5, 1e-2);
    // Tapped hole in SubPlate (no targets) succeeds and records a cosmetic thread; the root plate is not drilled again.
    const hole = must(ops8.solid.hole({ position: [15, 15, 10], thread: "M6", depth: 8 }, meta(ops8, "sub hole"))).feature;
    expect(ops8.getState().threads?.length).toBe(1);
    expectClose(ops8.getState().bodies.find((b) => b.name === "RootPlate")!.measures.volume_mm3!, rootDrilled.measures.volume_mm3!, 1e-3);
    expect(ops8.getState().bodies.find((b) => b.name === "SubPlate")!.measures.volume_mm3!).toBeLessThan(9000);
    // Moving only the hole without SubPlate is refused.
    refused(ops8.component.moveFeatures({ features: [hole], component: "root" }, meta(ops8, "split hole")), "BadParams");
    // Deleting SubPlateComp removes SubPlate and clears its cosmetic thread; the hole in the root plate stays.
    const del8 = must(ops8.component.delete({ component: sub }, meta(ops8, "del sub")));
    expect(del8.kept).toContain(crossHole);
    expect(del8.kept).not.toContain(hole);
    expect(ops8.getState().threads ?? []).toHaveLength(0);
    expectClose(ops8.getState().bodies.find((b) => b.name === "RootPlate")!.measures.volume_mm3!, rootDrilled.measures.volume_mm3!, 1e-3);
    expect(subPlate.body).toBe("SubPlate");
  });
});
