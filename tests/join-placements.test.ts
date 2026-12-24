// A join that uses up a body of a component placed more than once would take the body out of every placement, so it is
// refused, for every command that joins (owner, 2026-12-23; upstream refuses it in Combine alone). The design here is a
// plate and a pin standing on it, the pin a component of its own.

import { describe, expect, it } from "vitest";
import type { Entry } from "../src/log/document.js";
import { PilotCadOps, type Meta, type OpResult } from "../src/ops/cadops.js";
import type { ComponentPropertiesResult } from "../src/ops/commands/component.properties.js";
import type { Result } from "../src/ops/errors.js";
import { kernel, meta, must, refused, solver } from "./support.js";

const LOST = "`Pin` is placed more than once, and this join would remove all of its placements: name the target bodies without it, or make a new body";
const BOTH = ["Plate", "Pin"];
type Block = { corner: [number, number, number]; length: number; width: number; height: number; name?: string; operation?: "join"; targets?: string[] };
/** A block that meets the plate and the pin. */
const BLOCK: Block = { corner: [5, 5, 4], length: 15, width: 15, height: 8, operation: "join" };

const UP = { origin: [0, 12, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] };
const at = (z: number) => ({ origin: [0, 0, z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] });
/** A finished sketch and the first curve `draw` made in it. */
function sketch(ops: PilotCadOps, plane: unknown, draw: (m: Meta) => Result<OpResult>): { id: string; curve: string } {
  const id = must(ops.sketch.create({ plane } as never, meta(ops, "a sketch"))).feature;
  const curve = must(draw(meta(ops, "its outline"))).created!.curves[0]!;
  must(ops.sketch.finish({}, meta(ops, "done")));
  return { id, curve };
}
const square = (ops: PilotCadOps, z: number) => sketch(ops, at(z), (m) => ops.sketch.rectangleTwoPoint({ p0: [5, 5], p1: [20, 20] }, m)).id;
const post = (ops: PilotCadOps) => sketch(ops, UP, (m) => ops.sketch.line({ points: [[12, 0], [12, 12]] }, m));
/** A block of the sizes along x, y and z, extruded up from a rectangle at its corner. */
function block(ops: PilotCadOps, { corner: [x, y, z], length, width, height, ...rest }: Block, intent: string): Result<OpResult> {
  const id = sketch(ops, at(z), (m) => ops.sketch.rectangleTwoPoint({ p0: [x, y], p1: [x + length, y + width] }, m)).id;
  return ops.solid.extrude({ sketch: id, distance: height, ...rest }, meta(ops, intent));
}
/** BLOCK beside the pin, joined to both: it starts at x = 45 and goes back `reach`, by 15 to x = 30, by 40 to the pin. */
function blockBeside(ops: PilotCadOps): OpResult {
  const id = sketch(ops, { origin: [45, 5, 4], x_dir: [0, 1, 0], y_dir: [0, 0, 1] }, (m) => ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [15, 8] }, m)).id;
  return must(ops.solid.extrude({ sketch: id, distance: "reach = 15" as never, direction: "negative", operation: "join", targets: BOTH }, meta(ops, "a block beside the pin")));
}

/** The root's plate (100 × 40 × 5) and the pin (5 × 5 × 25 at [10, 10, 5]) in the component Pins, placed once. */
function plateAndPin(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(block(ops, { corner: [0, 0, 0], length: 100, width: 40, height: 5, name: "Plate" }, "a plate"));
  must(ops.component.create({ name: "Pins" }, meta(ops, "the pin's component")));
  must(block(ops, { corner: [10, 10, 5], length: 5, width: 5, height: 25, name: "Pin" }, "a pin"));
  must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
  return ops;
}
const copyPin = (ops: PilotCadOps) => must(ops.occurrence.copy({ component: "Pins", translate: [50, 0, 0] }, meta(ops, "a second pin"))).occurrence!;
function twoPins(): PilotCadOps {
  const ops = plateAndPin();
  copyPin(ops);
  return ops;
}

/** How often the world shows body `name`. */
const shown = (ops: PilotCadOps, name: string) => (must(ops.read("component.properties", { component: "root" })) as ComponentPropertiesResult).bodies.filter((b) => b.name.startsWith(name)).length;
const cold = (ops: PilotCadOps) => PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
/** Why a call that must not join did not: its refusal, or the error of the step it landed (as solid.combine's). */
function why(r: Result<OpResult>): string {
  if (!r.ok) return r.error.what;
  expect(r.value.evaluation.status).toBe("failed");
  return r.value.evaluation.error!.what;
}

type Join = { operation: "join"; targets: string[] };
/** Every command that joins, each making a solid that meets the plate and the pin. */
const JOINS: Record<string, (ops: PilotCadOps, to: Join) => Result<OpResult>> = {
  "solid.extrude": (ops, to) => { const s = square(ops, 0); return ops.solid.extrude({ sketch: s, distance: 12, ...to }, meta(ops, "join")); },
  "solid.revolve": (ops, to) => {
    const s = sketch(ops, { origin: [0, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] }, (m) => ops.sketch.rectangleTwoPoint({ p0: [14, 0], p1: [20, 12] }, m)).id;
    return ops.solid.revolve({ sketch: s, axis: "y", ...to }, meta(ops, "join"));
  },
  "solid.loft": (ops, to) => { const a = square(ops, 0), b = square(ops, 12); return ops.solid.loft({ sections: [{ sketch: a }, { sketch: b }], ...to }, meta(ops, "join")); },
  "solid.pipe": (ops, to) => { const p = post(ops); return ops.solid.pipe({ path_sketch: p.id, path: [p.curve], diameter: 8, ...to }, meta(ops, "join")); },
  "solid.sweep": (ops, to) => { const s = square(ops, 0), p = post(ops); return ops.solid.sweep({ sketch: s, path_sketch: p.id, path: [p.curve], ...to }, meta(ops, "join")); },
  "solid.coil": (ops, to) => ops.solid.coil({ base: [12, 12, 2], diameter: 6, section: "square", section_size: 2, revolutions: 2, pitch: 4, ...to }, meta(ops, "join")),
  "surface.thicken": (ops, to) => {
    const s = sketch(ops, at(0), (m) => ops.sketch.line({ points: [[5, 12], [20, 12]] }, m));
    must(ops.surface.extrude({ sketch: s.id, curves: [s.curve], distance: 12, name: "Sheet" }, meta(ops, "a sheet")));
    return ops.surface.thicken({ bodies: ["Sheet"], thickness: 2, ...to }, meta(ops, "join"));
  },
  "solid.emboss": (ops, to) => { const s = square(ops, 0); return ops.solid.emboss({ sketch: s, depth: 12, targets: to.targets }, meta(ops, "join")); },
  "solid.box": (ops, to) => ops.solid.box({ corner: [5, 5, 4], length: 15, width: 15, height: 8, ...to }, meta(ops, "join")),
  "solid.cylinder": (ops, to) => ops.solid.cylinder({ base: [12, 12, 0], radius: 5, height: 12, ...to }, meta(ops, "join")),
  "solid.sphere": (ops, to) => ops.solid.sphere({ center: [12, 12, 6], radius: 5, ...to }, meta(ops, "join")),
  "solid.torus": (ops, to) => ops.solid.torus({ center: [12, 12, 6], major: 6, minor: 4, ...to }, meta(ops, "join")),
};

describe("a join that would use up a body placed more than once", () => {
  for (const [command, join] of Object.entries(JOINS)) {
    it(`is refused by ${command}, and joins once the body is placed once or left out`, () => {
      const reason = command === "solid.emboss" ? LOST.replace(", or make a new body", "") : LOST;
      const ops = twoPins();
      expect(why(join(ops, { operation: "join", targets: BOTH }))).toContain(reason);
      expect(shown(ops, "Pin")).toBe(2);

      const without = twoPins();
      expect(must(join(without, { operation: "join", targets: ["Plate"] })).evaluation.status).toBe("ok");
      expect(shown(without, "Pin")).toBe(2);

      const once = plateAndPin();
      const r = must(join(once, { operation: "join", targets: BOTH }));
      expect(r.evaluation.status).toBe("ok");
      expect(r.removed_bodies).toContain("Pin");
    });
  }

  it("is refused in the preview, in the same words", () => {
    const ops = twoPins();
    const s = square(ops, 0);
    const rev = ops.getState().revision;
    const extrude = must(ops.preview((m) => ops.solid.extrude({ sketch: s, distance: 12, operation: "join", targets: BOTH }, m)));
    expect(extrude.result.evaluation.error?.what).toContain(LOST);
    expect(ops.getState().revision).toBe(rev);
  });

  it("is refused for a component placed once inside one placed twice, by a join and by Combine", () => {
    // Combine counted a component's own placements alone (as upstream), so the inner pin went from both frames.
    const ops = new PilotCadOps(kernel, solver);
    must(block(ops, { corner: [0, 0, 0], length: 100, width: 40, height: 5, name: "Plate" }, "a plate"));
    must(ops.component.create({ name: "Frame" }, meta(ops, "a frame")));
    must(block(ops, { corner: [5, 5, 5], length: 15, width: 15, height: 2, name: "Foot" }, "the frame's foot"));
    must(ops.component.create({ name: "Pins" }, meta(ops, "a pin in the frame")));
    must(block(ops, { corner: [10, 10, 5], length: 5, width: 5, height: 25, name: "Pin" }, "the pin"));
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
    must(ops.occurrence.copy({ component: "Frame", translate: [50, 0, 0] }, meta(ops, "a second frame")));
    expect(shown(ops, "Pin")).toBe(2);
    expect(why(block(ops, { ...BLOCK, targets: BOTH }, "join"))).toContain(LOST);
    expect(why(ops.solid.combine({ target: "Plate", tools: ["Pin"] }, meta(ops, "combine")))).toContain("`Pin` is placed more than once, and combining it would remove all of its placements: keep the tools");
    expect(shown(ops, "Pin")).toBe(2);
    // Within the frame nothing is lost: the foot takes the pin in both frames.
    expect(must(block(ops, { ...BLOCK, targets: ["Foot", "Pin"] }, "join in the frame")).evaluation.status).toBe("ok");
    expect(shown(ops, "Pin")).toBe(0);
    expect(shown(ops, "Foot")).toBe(2);
  });

  it("lets the body placed twice take the result", () => {
    const ops = twoPins();
    expect(must(block(ops, { ...BLOCK, targets: ["Pin", "Plate"] }, "join to the pin")).evaluation.status).toBe("ok");
    expect(shown(ops, "Pin")).toBe(2);
  });

  it("is refused for the body an extrude runs to, which it joins without being told", () => {
    // A join from a sketch on a face to another body's face takes both bodies, so the advice has to work where the
    // call names none.
    const ops = twoPins();
    const step = (n: string) => ops.getState().bodies.find((b) => b.name === n)!.step;
    const s = sketch(ops, { face: { step: step("Plate"), role: "top" } }, (m) => ops.sketch.rectangleTwoPoint({ p0: [5, 5], p1: [20, 20] }, m)).id;
    const to = { face: { step: step("Pin"), role: "top" } };
    expect(why(ops.solid.extrude({ sketch: s, to, operation: "join" }, meta(ops, "up to the pin's top")))).toContain(LOST);
    expect(shown(ops, "Pin")).toBe(2);
    expect(must(ops.solid.extrude({ sketch: s, to, operation: "join", targets: ["Plate"] }, meta(ops, "the plate alone"))).evaluation.status).toBe("ok");
    expect(shown(ops, "Pin")).toBe(2);
  });

  it("stands when the component is placed again after it", () => {
    // The pin was used up while it stood in one place, so the later copy shows nothing that is lost.
    const ops = plateAndPin();
    const join = must(block(ops, { ...BLOCK, targets: BOTH }, "join")).feature;
    copyPin(ops);
    for (const o of [ops, cold(ops)]) expect(o.getState().steps.find((s) => s.stepId === join)?.status).toBe("ok");
    // An edit of the join that uses up nothing more lands.
    expect(must(ops.amend(join, { distance: 9 }, meta(ops, "a taller block"))).evaluation.status).toBe("ok");
  });

  it("refuses a change that makes an earlier join or Combine use up a body placed again since", () => {
    // Replay counts the placements before the step, where the pin stood once: both pins went without a word.
    const ops = plateAndPin();
    const join = must(block(ops, { ...BLOCK, targets: ["Plate"] }, "join to the plate")).feature;
    const combine = must(ops.solid.combine({ target: "Plate", tools: ["Pin"], keep_tools: true }, meta(ops, "a copy of the pin"))).feature;
    copyPin(ops);
    const rev = ops.getState().revision;
    expect(refused(ops.amend(join, { targets: BOTH }, meta(ops, "take the pin")), "KernelFailed").what).toContain(LOST);
    expect(refused(ops.amend(combine, { keep_tools: false }, meta(ops, "use the pin up")), "KernelFailed").what).toContain("combining it would remove all of its placements");
    const preview = ops.preview((m) => ops.amend(join, { targets: BOTH }, m));
    expect(preview.ok ? "" : preview.error.what).toContain(LOST);
    expect(ops.getState().revision).toBe(rev);
    expect(shown(ops, "Pin")).toBe(2);
    // The log is as it was: the next change lands, and the design opens the same.
    must(ops.amend(join, { distance: 9 }, meta(ops, "a taller block")));
    expect(shown(cold(ops), "Pin")).toBe(2);
  });

  it("refuses a parameter that makes an earlier join reach a body placed again since", () => {
    const ops = plateAndPin();
    blockBeside(ops);
    copyPin(ops);
    expect(shown(ops, "Pin")).toBe(2);
    const r = ops.parameters.change({ changes: { reach: "40" } }, meta(ops, "the block to the pin"));
    expect(r.ok ? "" : r.error.what).toContain(LOST);
    expect(shown(ops, "Pin")).toBe(2);
  });

  it("refuses a move that brings a body placed again since into an earlier join", () => {
    const ops = plateAndPin();
    must(block(ops, { ...BLOCK, corner: [30, 5, 4], targets: BOTH }, "a block beside the pin"));
    copyPin(ops);
    const r = ops.occurrence.move({ occurrence: "Pins:1", translate: [25, 0, 0], move_grounded: true }, meta(ops, "the pin into the block"));
    expect(r.ok ? "" : r.error.what).toContain(LOST);
    expect(shown(ops, "Pin")).toBe(2);
  });

  /** The plate and the pin in `home`, a block beside the pin joined to both. */
  function besidePin(home: "root" | "Kit"): PilotCadOps {
    const ops = new PilotCadOps(kernel, solver);
    if (home === "Kit") must(ops.component.create({ name: "Kit" }, meta(ops, "a kit")));
    must(block(ops, { corner: [0, 0, 0], length: 100, width: 40, height: 5, name: "Plate" }, "a plate"));
    must(block(ops, { corner: [10, 10, 5], length: 5, width: 5, height: 25, name: "Pin" }, "a pin"));
    blockBeside(ops);
    return ops;
  }

  it("lets an earlier join take the pin when the plate has been moved into the same component since", () => {
    // Where the bodies stood at the join does not count: the plate and the pin show together in both kits now.
    const ops = besidePin("root");
    must(ops.component.create({ name: "Kit" }, meta(ops, "a kit")));
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
    for (const body of BOTH) must(ops.component.moveBodies({ bodies: [body], component: "Kit" }, meta(ops, `${body} into the kit`)));
    must(ops.occurrence.copy({ component: "Kit", translate: [0, 100, 0] }, meta(ops, "a second kit")));
    must(ops.parameters.change({ changes: { reach: "40" } }, meta(ops, "the block to the pin")));
    expect(shown(ops, "Plate")).toBe(2);
    expect(shown(ops, "Pin")).toBe(0);
  });

  it("refuses an earlier join the pin when the plate has been moved out of its component since", () => {
    // Joined within one component, but the plate stands in the root now: both pins would go into the one plate.
    const ops = besidePin("Kit");
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
    must(ops.component.moveBodies({ bodies: ["Plate"], component: "root" }, meta(ops, "the plate out of the kit")));
    must(ops.occurrence.copy({ component: "Kit", translate: [0, 100, 0] }, meta(ops, "a second kit")));
    const r = ops.parameters.change({ changes: { reach: "40" } }, meta(ops, "the block to the pin"));
    expect(r.ok ? "" : r.error.what).toContain(LOST);
    expect(shown(ops, "Pin")).toBe(2);
  });

  it("lets a value that broke an earlier join be put back", () => {
    // While the join is broken both pins show, but the design had them used up already.
    const ops = plateAndPin();
    const s = square(ops, 0);
    const join = must(ops.solid.extrude({ sketch: s, distance: "h = 12" as never, operation: "join", targets: BOTH }, meta(ops, "join"))).feature;
    copyPin(ops);
    const set = (h: string) => ops.parameters.change({ changes: { h } }, meta(ops, `h ${h}`));
    const status = () => ops.getState().steps.find((x) => x.stepId === join)!.status;
    must(set("0"));
    expect(status()).toBe("failed");
    expect(shown(ops, "Pin")).toBe(2);
    must(block(ops, { corner: [200, 0, 0], length: 5, width: 5, height: 5, name: "Elsewhere" }, "work beside it"));
    must(set("12"));
    expect(status()).toBe("ok");
    expect(shown(ops, "Pin")).toBe(0);

    // A pin placed while the join is broken was never used up: putting the value back would take it.
    must(set("0"));
    copyPin(ops);
    const r = set("12");
    expect(r.ok ? "" : r.error.what).toContain(LOST);
    expect(shown(ops, "Pin")).toBe(3);
  });

  it("does not take an edit that left the body out for a broken join", () => {
    // The join gave the pin back while it built, so naming the pin again takes two pins that show.
    const ops = plateAndPin();
    const s = square(ops, 0);
    const join = must(ops.solid.extrude({ sketch: s, distance: "h = 12" as never, operation: "join", targets: BOTH }, meta(ops, "join"))).feature;
    copyPin(ops);
    must(ops.amend(join, { targets: ["Plate"] }, meta(ops, "the plate alone")));
    expect(refused(ops.amend(join, { targets: BOTH }, meta(ops, "and the pin again")), "KernelFailed").what).toContain(LOST);
    must(ops.parameters.change({ changes: { h: "0" } }, meta(ops, "no height")));
    expect(refused(ops.amend(join, { targets: BOTH, distance: 12 }, meta(ops, "the pin again, and a height")), "KernelFailed").what).toContain(LOST);
    expect(shown(ops, "Pin")).toBe(2);
  });

  it("lets a parameter be renamed that moves the pin into an earlier join", () => {
    // A rename lands in two entries: between them the move fails, and both pins show where the join does not reach them.
    const ops = plateAndPin();
    must(ops.component.activate({ component: "Pins" }, meta(ops, "into the pin")));
    must(ops.solid.move({ bodies: ["Pin"], translate: ["d = 50" as never, 0, 0] }, meta(ops, "the pin along the plate")));
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
    must(block(ops, { ...BLOCK, corner: [55, 5, 4], targets: BOTH }, "join"));
    copyPin(ops);
    expect(shown(ops, "Pin")).toBe(0);
    must(ops.parameters.rename({ name: "d", new_name: "shift" }, meta(ops, "a clearer name")));
    expect(shown(ops, "Pin")).toBe(0);
  });

  it("refuses the repair of a pin that an earlier join was made to reach meanwhile", () => {
    // Setting x alone is refused; with the pin broken there is no body to lose, until its height is put back.
    const ops = new PilotCadOps(kernel, solver);
    must(block(ops, { corner: [0, 0, 0], length: 100, width: 40, height: 5, name: "Plate" }, "a plate"));
    must(ops.component.create({ name: "Pins" }, meta(ops, "the pin's component")));
    const s = square(ops, 5);
    must(ops.solid.extrude({ sketch: s, distance: "h = 25" as never, name: "Pin" }, meta(ops, "a pin")));
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
    blockBeside(ops);
    copyPin(ops);
    const set = (name: string, value: string) => ops.parameters.change({ changes: { [name]: value } }, meta(ops, `${name} ${value}`));
    const direct = set("reach", "40");
    expect(direct.ok ? "" : direct.error.what).toContain(LOST);
    must(set("h", "0"));
    must(set("reach", "40"));
    const r = set("h", "25");
    expect(r.ok ? "" : r.error.what).toContain(LOST);
    must(set("reach", "15"));
    must(set("h", "25"));
    expect(shown(ops, "Pin")).toBe(2);
  });

  it("refuses the repair of a join whose pin was placed elsewhere meanwhile", () => {
    // As many pins as before, but one of them is new: it was never used up.
    const ops = plateAndPin();
    const s = square(ops, 0);
    must(ops.solid.extrude({ sketch: s, distance: "h = 12" as never, operation: "join", targets: BOTH }, meta(ops, "join")));
    const second = copyPin(ops);
    must(ops.parameters.change({ changes: { h: "0" } }, meta(ops, "no height")));
    must(ops.retract(second, meta(ops, "the second pin away")));
    must(ops.occurrence.copy({ component: "Pins", translate: [0, 80, 0] }, meta(ops, "another pin")));
    const r = ops.parameters.change({ changes: { h: "12" } }, meta(ops, "the height again"));
    expect(r.ok ? "" : r.error.what).toContain(LOST);
    expect(shown(ops, "Pin")).toBe(2);
  });

  it("refuses an earlier join the pin when the plate has been moved out of its component and removed since", () => {
    const ops = besidePin("Kit");
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
    must(ops.component.moveBodies({ bodies: ["Plate"], component: "root" }, meta(ops, "the plate out of the kit")));
    must(ops.occurrence.copy({ component: "Kit", translate: [0, 100, 0] }, meta(ops, "a second kit")));
    must(ops.solid.remove({ bodies: ["Plate"] }, meta(ops, "no plate")));
    const r = ops.parameters.change({ changes: { reach: "40" } }, meta(ops, "the block to the pin"));
    expect(r.ok ? "" : r.error.what).toContain(LOST);
    expect(shown(ops, "Pin")).toBe(2);
  });

  // A cut's step reads as having built the first body it leaves, which has nothing to do with one it cut away.
  // The cut is higher than the pin, so it takes the plate away with the pin on it too.
  const over = (ops: PilotCadOps) => sketch(ops, at(35), (m) => ops.sketch.rectangleTwoPoint({ p0: [-5, -5], p1: [210, 45] }, m)).id;
  it.each<[string, (ops: PilotCadOps, targets: string[]) => Result<OpResult>]>([
    ["a deboss", (ops, targets) => { const s = over(ops); return ops.solid.emboss({ sketch: s, depth: 45, mode: "deboss", targets }, meta(ops, "cut")); }],
    ["a hole", (ops, targets) => ops.solid.hole({ position: [50, 20, 0], direction: [0, 0, 1], diameter: 320, depth: 70, targets }, meta(ops, "cut"))],
    ["an extrude", (ops, targets) => { const s = over(ops); return ops.solid.extrude({ sketch: s, distance: 45, direction: "negative", operation: "cut", targets }, meta(ops, "cut")); }],
    ["a box", (ops, targets) => ops.solid.box({ corner: [-5, -5, -10], length: 215, width: 50, height: 45, operation: "cut", targets }, meta(ops, "cut"))],
  ])("refuses an earlier join the pin when %s has cut the plate away and left another body", (_, cut) => {
    const ops = besidePin("Kit");
    must(block(ops, { corner: [200, 0, 0], length: 20, width: 40, height: 5, name: "Other" }, "another body of the kit"));
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
    must(ops.component.moveBodies({ bodies: ["Plate"], component: "root" }, meta(ops, "the plate out of the kit")));
    must(cut(ops, ["Plate", "Other"]));
    expect(shown(ops, "Plate")).toBe(0);
    must(ops.occurrence.copy({ component: "Kit", translate: [0, 100, 0] }, meta(ops, "a second kit")));
    const r = ops.parameters.change({ changes: { reach: "40" } }, meta(ops, "the block to the pin"));
    expect(r.ok ? "" : r.error.what).toContain(LOST);
    expect(shown(ops, "Pin")).toBe(2);
    expect(shown(ops, "Other")).toBe(2);
  });

  /** Base in the root, Plate and Pin in the component Kit, joined by `join` into one; then a second kit. */
  const joinedKits = (join: (ops: PilotCadOps) => Result<OpResult>) => {
    const ops = new PilotCadOps(kernel, solver);
    must(block(ops, { corner: [0, 0, -5], length: 100, width: 40, height: 5, name: "Base" }, "a base"));
    must(ops.component.create({ name: "Kit" }, meta(ops, "a kit")));
    must(block(ops, { corner: [0, 0, 0], length: 100, width: 40, height: 5, name: "Plate" }, "a plate"));
    must(block(ops, { corner: [10, 10, 5], length: 5, width: 5, height: 25, name: "Pin" }, "a pin"));
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
    const feature = must(join(ops)).feature;
    must(ops.occurrence.copy({ component: "Kit", translate: [0, 100, 0] }, meta(ops, "a second kit")));
    return { ops, feature };
  };

  it("refuses to give an earlier join or Combine a target with fewer places", () => {
    // Both kits show the pin as a part of their plate; in the base it would show once.
    const combined = joinedKits((ops) => ops.solid.combine({ target: "Plate", tools: ["Pin"], operation: "join" }, meta(ops, "the pin on the plate")));
    expect(refused(combined.ops.amend(combined.feature, { target: "Base" }, meta(combined.ops, "on the base")), "KernelFailed").what).toContain("`Pin` is placed more than once, and combining it");
    const boxed = joinedKits((ops) => block(ops, { ...BLOCK, corner: [5, 5, -1], targets: BOTH }, "join"));
    expect(refused(boxed.ops.amend(boxed.feature, { targets: ["Base", "Pin"] }, meta(boxed.ops, "on the base")), "KernelFailed").what).toContain(LOST);
    // From the base to the plate it gains a place.
    const gained = joinedKits((ops) => block(ops, { ...BLOCK, corner: [5, 5, -1], targets: ["Base", "Pin"] }, "join"));
    must(gained.ops.amend(gained.feature, { targets: BOTH }, meta(gained.ops, "on the plate")));
  });

  it("refuses to repair an earlier join with a target that has fewer places", () => {
    const { ops, feature } = joinedKits((o) => {
      const s = square(o, -1);
      return o.solid.extrude({ sketch: s, distance: "h = 12" as never, operation: "join", targets: BOTH }, meta(o, "join"));
    });
    must(ops.parameters.change({ changes: { h: "0" } }, meta(ops, "no height")));
    expect(shown(ops, "Pin")).toBe(2);
    expect(refused(ops.amend(feature, { targets: ["Base", "Pin"], distance: 12 }, meta(ops, "on the base")), "KernelFailed").what).toContain(LOST);
    must(ops.amend(feature, { distance: 12 }, meta(ops, "the height again")));
    expect(shown(ops, "Pin")).toBe(0);
  });

  it("refuses to take back a move that brought the joined body into a component placed twice since", () => {
    // Without the move the plate stands in the root, and the pin joined to it would show there alone.
    const ops = plateAndPin();
    const pins = ops.getState().bodies.find((b) => b.name === "Pin")!.component;
    const move = must(ops.component.moveBodies({ bodies: ["Plate"], component: pins }, meta(ops, "the plate to the pin"))).feature;
    must(block(ops, { ...BLOCK, targets: BOTH }, "join"));
    copyPin(ops);
    expect(shown(ops, "Plate")).toBe(2);
    expect(refused(ops.retract(move, meta(ops, "the plate back")), "KernelFailed").what).toContain(LOST);
    expect(shown(ops, "Plate")).toBe(2);
  });

  it("follows the joined body into the surfaces an unstitch made of it", () => {
    const joined = joinedKits((o) => {
      const r = block(o, { ...BLOCK, corner: [5, 5, -1], targets: BOTH }, "join");
      must(o.component.activate({ component: "Kit" }, meta(o, "into the kit")));
      must(o.surface.unstitch({ body: "Plate", name: "Sheets" }, meta(o, "its faces")));
      must(o.component.activate({ component: "root" }, meta(o, "back to root")));
      return r;
    });
    expect(refused(joined.ops.amend(joined.feature, { targets: ["Base", "Pin"] }, meta(joined.ops, "on the base")), "KernelFailed").what).toContain(LOST);

    // The sheets of the plate stand in the root: a block moved to the pins would take both there.
    const ops = besidePin("Kit");
    must(ops.surface.unstitch({ body: "Plate", name: "Sheets" }, meta(ops, "the plate's faces")));
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
    must(ops.component.moveBodies({ bodies: ["Sheets"], component: "root" }, meta(ops, "the sheets out of the kit")));
    must(ops.occurrence.copy({ component: "Kit", translate: [0, 100, 0] }, meta(ops, "a second kit")));
    const r = ops.parameters.change({ changes: { reach: "40" } }, meta(ops, "the block to the pin"));
    expect(r.ok ? "" : r.error.what).toContain(LOST);
    expect(shown(ops, "Pin")).toBe(2);
  });

  it("lets an earlier cut that used the pin up as its tool have another target", () => {
    // The pin shows nowhere, so nothing is lost with it.
    const { ops, feature } = joinedKits((o) => o.solid.combine({ target: "Plate", tools: ["Pin"], operation: "cut" }, meta(o, "cut the plate with the pin")));
    must(ops.amend(feature, { target: "Base" }, meta(ops, "cut the base")));
  });

  it("tells the tools of a Combine that cuts its target away from the target", () => {
    // The step stands in the pin's component; its target, a block inside the pin, in the root.
    const inPin = () => {
      const ops = plateAndPin();
      must(block(ops, { corner: [11, 11, 10], length: 2, width: 2, height: 2, name: "Core" }, "a block inside the pin"));
      return ops;
    };
    const ops = inPin();
    must(ops.component.activate({ component: "Pins" }, meta(ops, "into the pin")));
    const cut = must(ops.solid.combine({ target: "Core", tools: ["Pin"], operation: "cut", keep_tools: true }, meta(ops, "cut the core"))).feature;
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
    expect(shown(ops, "Core")).toBe(0);
    copyPin(ops);
    expect(refused(ops.amend(cut, { keep_tools: false }, meta(ops, "not the tool")), "KernelFailed").what).toContain("`Pin` is placed more than once, and combining it");
    expect(shown(ops, "Pin")).toBe(2);

    // A target cut away goes from every place, as with any other cut.
    const other = plateAndPin();
    copyPin(other);
    must(block(other, { corner: [5, 5, 0], length: 20, width: 20, height: 40, name: "Around" }, "a block around the pin"));
    must(other.solid.combine({ target: "Pin", tools: ["Around"], operation: "cut", keep_tools: true }, meta(other, "cut the pin away")));
    expect(shown(other, "Pin")).toBe(0);
  });

  it("fails in a design saved before the rule, which shows both placements again", () => {
    // The owner's decision for saved designs (2026-12-23): the old join fails with the reason, as Combine's does.
    const ops = plateAndPin();
    const s = square(ops, 0);
    const donor = cold(ops);
    must(donor.solid.extrude({ sketch: s, distance: 12, operation: "join", targets: BOTH }, meta(donor, "join")));
    const join = donor.entries().at(-1)!.entry as Extract<Entry, { kind: "op" }>;
    copyPin(ops);
    const opened = PilotCadOps.fromEntries(kernel, solver, [...ops.entries().map((e) => e.entry), join]);
    const step = opened.getState().steps.find((s) => s.stepId === join.stepId)!;
    expect(step.status).toBe("failed");
    expect(step.error).toBe(LOST);
    expect(shown(opened, "Pin")).toBe(2);
    // Naming the targets without the pin repairs it.
    expect(must(opened.amend(join.stepId, { targets: ["Plate"] }, meta(opened, "the plate alone"))).evaluation.status).toBe("ok");
  });
});
