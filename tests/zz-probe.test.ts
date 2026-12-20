import { describe, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { kernel, meta, must, solver } from "./support.js";

function box(ops: PilotCadOps, name: string) {
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "sk")));
  must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "rect")));
  must(ops.sketch.finish({}, meta(ops, "fin")));
  return must(ops.solid.extrude({ distance: 5, name }, meta(ops, "ex")));
}
const dump = (ops: PilotCadOps, tag: string) => {
  const s = ops.getState();
  console.log(tag, JSON.stringify(s.bodies.map((b) => [b.name, b.component, b.measures.bbox])), JSON.stringify(s.steps.filter((x) => x.status !== "ok").map((x) => [x.command, x.status, x.error])));
};
describe("probe", () => {
  it("from_bodies then paste_new", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, "Block");
    must(ops.component.fromBodies({ bodies: ["Block"] }, meta(ops, "fb")));
    dump(ops, "before");
    const r = ops.component.pasteNew({ component: "Block", translate: [0, 40, 0] }, meta(ops, "paste"));
    console.log("paste", r.ok ? "ok" : JSON.stringify(r.error));
    dump(ops, "after");
  });
});
