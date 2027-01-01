// What list_commands and describe_command say of the commands (src/runtime/commands.ts): every command has a sentence
// and typed, explained params, and a call that fits the schema an agent reads lands while one it excludes is refused.
// command-docs-recorded.test.ts tries the schemas on the recorded sessions' calls, command by command.

import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { serializeLog } from "../src/log/file.js";
import { DesignOps, MAX_FILLET_REFS } from "../src/ops/cadops.js";
import type { Result } from "../src/ops/errors.js";
import { stlBinary } from "../src/ops/stl.js";
import { weldMesh } from "../src/mesh/trimesh.js";
import { newProject, writeProject } from "../src/project/container.js";
import { describeCommand, listCommandSummaries } from "../src/runtime/commands.js";
import type { CommandDescription } from "../src/runtime/protocol.js";
import { UNRECORDED } from "./command-docs-unrecorded.js";
import { shapes } from "./image-fixtures.js";
import { box, kernel, meta, must, solver } from "./support.js";

type Json = Readonly<Record<string, unknown>>;

function described(id: string): CommandDescription {
  return must(describeCommand(id));
}

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const alternatives = (s: Json): Json[] => [...list(s["oneOf"]), ...list(s["anyOf"])] as Json[];

/** Whether a param says what it means: itself, in one of its forms or in its items. */
function explained(s: Json): boolean {
  return typeof s["description"] === "string" || alternatives(s).some(explained) || (typeof s["items"] === "object" && explained(s["items"] as Json));
}

/** Where a schema leaves a value's type open: a value without a type, a list that does not say what it holds, an object
 *  open to any key that neither it nor the param it belongs to (`said`) explains. `not: {}` is a type: the param takes no
 *  value. */
function untyped(value: unknown, at: string, said = false): string[] {
  if (value === null || typeof value !== "object") return [at];
  const s = value as Json;
  const says = said || typeof s["description"] === "string";
  const forms = alternatives(s).filter((a) => !("required" in a) || "type" in a);
  const typed = ["type", "enum", "const", "$ref"].some((k) => k in s) || (typeof s["not"] === "object" && Object.keys(s["not"] as object).length === 0);
  if (!typed) return forms.length ? forms.flatMap((f, i) => untyped(f, `${at}|${i}`, says)) : [at];
  const out = Object.entries((s["properties"] ?? {}) as Json).flatMap(([k, p]) => untyped(p, `${at}/${k}`));
  if (s["type"] === "array") out.push(...(s["prefixItems"] ? list(s["prefixItems"]).flatMap((p, i) => untyped(p, `${at}/${i}`)) : untyped(s["items"], `${at}/*`)));
  if (s["type"] === "object" && !s["properties"] && !says && typeof s["additionalProperties"] !== "object") out.push(`${at}/{any}`);
  if (typeof s["additionalProperties"] === "object") out.push(...untyped(s["additionalProperties"], `${at}/{key}`));
  return [...out, ...Object.entries((s["$defs"] ?? {}) as Json).flatMap(([k, d]) => untyped(d, `$defs/${k}`))];
}

describe("every command's description", () => {
  // An agent is never shown a command without a sentence or a param without a type, for every command list_commands
  // names, so a new one cannot slip in.
  it("has a sentence, and a type for every param", () => {
    const problems = listCommandSummaries().flatMap((c) => {
      const d = described(c.id);
      return [
        ...(/^[A-Z].*\S\.$/.test(c.summary) ? [] : [`${c.id}: summary ${JSON.stringify(c.summary)}`]),
        ...(d.summary === c.summary ? [] : [`${c.id}: listed and described differently`]),
        ...(d.params["type"] === "object" ? [] : [`${c.id}: its params are no object`]),
        ...untyped(d.params, "").map((at) => `${c.id}: ${at || "/"} has no type`),
      ];
    });
    expect(problems).toEqual([]);
  });

  it("says what every param means", () => {
    const silent = listCommandSummaries().flatMap(({ id }) =>
      Object.entries((described(id).params["properties"] ?? {}) as Record<string, Json>).filter(([, s]) => !explained(s)).map(([k]) => `${id}: ${k}`),
    );
    expect(silent).toEqual([]);
  });

  it("marks the optional params in the signature", () => {
    expect(described("solid.chamfer").signature).toBe("solid.chamfer(edges, distance, distance2?, angle?, flip?, corner?, tangent_chain?)");
    expect(described("solid.engrave").signature).toBe("solid.engrave(sketch?, curves?, tool, targets?, face?)");
    expect(described("edit.undo").signature).toBe("edit.undo()");
  });

  // A caller in the same process that changes the description it got changes its own copy only.
  it("is each caller's own", () => {
    const mine = described("solid.chamfer");
    (mine.params["required"] as string[]).length = 0;
    expect(described("solid.chamfer").params["required"]).toEqual(["edges", "distance"]);
    expect(listCommandSummaries(["solid.chamfer"])[0]!.signature).toContain("(edges, distance, ");
  });
});

const ajv = new Ajv2020({ strict: false, allErrors: true });
const newOps = () => new DesignOps(kernel, solver);

/** Calls of one command on a design: each of `takes` fits the schema describe_command shows and lands, each of
 *  `refuses` does not fit it and is refused. Every call gets the design afresh. */
interface Case {
  readonly id: string;
  readonly design: () => { ops: DesignOps; takes: Json[]; refuses: Json[] };
}

function check({ id, design }: Case): string[] {
  const fits = ajv.compile(described(id).params as object);
  const send = (ops: DesignOps, params: Json): Result<unknown> => ops.execute(id, params as Record<string, unknown>, meta(ops, `try ${id}`));
  const first = design();
  const problems: string[] = [];
  first.takes.forEach((_, i) => {
    const { ops, takes } = i === 0 ? first : design();
    const params = takes[i]!;
    if (!fits(params)) problems.push(`the description excludes ${JSON.stringify(params)}: ${ajv.errorsText(fits.errors)}`);
    const r = send(ops, params);
    if (!r.ok) problems.push(`refused ${JSON.stringify(params)}: ${r.error.what}`);
  });
  const { ops, refuses } = design();
  for (const params of refuses) {
    if (fits(params)) problems.push(`the description allows ${JSON.stringify(params)}`);
    const r = send(ops, params);
    if (r.ok) return [...problems, `took ${JSON.stringify(params)}`];
    if (r.error.code !== "BadParams") problems.push(`${JSON.stringify(params)} was refused as ${r.error.code}: ${r.error.what}`);
  }
  return problems;
}

/** A 40 × 30 × 20 box, its extrude step, and two of its edges by role. */
function boxed() {
  const ops = newOps();
  const step = box(ops).extrude.feature!;
  const edges = ops.getState().steps.find((s) => s.stepId === step)!.topology!.edges;
  const edge = (side: string) => ({ step, role: edges.find((e) => e.role.includes("top") && e.role.includes(side))!.role });
  return { ops, step, edge, face: { step, role: "top" } };
}

/** An open sketch with a line, l1, and a circle, c1. */
function sketched() {
  const ops = newOps();
  must(ops.sketch.create({ plane: "XY", name: "Plan" }, meta(ops, "a sketch")));
  must(ops.sketch.line({ points: [[0, 0], [20, 0]] }, meta(ops, "a line")));
  must(ops.sketch.circleCenter({ center: [40, 0], radius: 5 }, meta(ops, "a circle")));
  return ops;
}

/** A component Part with a box in it, placed once, and the design's root active again. */
function placed() {
  const ops = newOps();
  const part = must(ops.execute("component.create", { name: "Part" }, meta(ops, "a part"))).component!;
  box(ops);
  must(ops.execute("component.activate", { component: "root" }, meta(ops, "back to the design")));
  must(ops.execute("component.create", { name: "Frame", activate: false }, meta(ops, "a frame")));
  return { ops, part };
}

/** That design with Part placed again beside itself: the step that made its box, and the second placement's path. */
function placedTwice() {
  const ops = newOps();
  must(ops.execute("component.create", { name: "Part" }, meta(ops, "a part")));
  const step = box(ops).extrude.feature!;
  must(ops.execute("component.activate", { component: "root" }, meta(ops, "back to the design")));
  const path = [must(ops.execute("occurrence.copy", { component: "Part", translate: [100, 0, 0] }, meta(ops, "a second one"))).occurrence!];
  return { ops, plane: { face: { step, role: "top" }, path } };
}

/** A box and a second one beside it. */
function neighbours() {
  const made = boxed();
  box(made.ops, { p0: [50, 0], p1: [60, 30], name: "Stop" });
  return made;
}

function pictured() {
  const { ops, step, face } = boxed();
  return { ops, step, face, path: must(ops.addAsset(shapes())).asset };
}

/** An STL file of a closed cube, among the design's assets. */
function meshFile(ops: DesignOps): string {
  const at = (i: number) => [i & 1 ? 10 : 0, i & 2 ? 10 : 0, i & 4 ? 10 : 0];
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]] as const;
  const positions = quads.flatMap(([a, b, c, d]) => [a, b, c, a, c, d].flatMap(at));
  return must(ops.addAsset(stlBinary([weldMesh(positions, positions.slice(0, positions.length / 3).map((_, i) => i), 0)], "Scan").bytes)).asset;
}

/** That cube as a mesh body in the active component. */
function scanned(): DesignOps {
  const ops = newOps();
  const scan = must(ops.execute("file.insert_mesh", { path: meshFile(ops), name: "Scan", units: "mm", gap: 0 }, meta(ops, "the scan")));
  must(ops.execute("component.activate", { component: scan.component! }, meta(ops, "work in the scan")));
  return ops;
}

const CASES: readonly Case[] = [
  // In full, as every form and rule its description states.
  {
    id: "solid.chamfer",
    design: () => {
      const { ops, step, edge } = boxed();
      const e = edge("side:l1");
      const edges = [e];
      return {
        ops,
        takes: [
          { edges, distance: 2 },
          { edges: [e, edge("side:l3")], distance: 2, flip: true, tangent_chain: true },
          { edges: [{ step, index: 0 }], distance: "4 / 2" },
          { edges: { all: step }, distance: 1 },
          { edges, distance: 2, distance2: 5, flip: false },
          { edges, distance: 2, angle: 30 },
          { edges, distance: "bevel = 2", angle: "45 deg" },
        ],
        refuses: [
          { distance: 2 }, { edges }, { edges: [], distance: 2 }, { edges: [e, e], distance: 2 },
          { edges: [{ step }], distance: 2 }, { edges: [{ ...e, index: 0 }], distance: 2 }, { edges: [{ step, index: -1 }], distance: 2 }, { edges: [[20, 0, 20]], distance: 2 }, { edges: e, distance: 2 },
          { edges: Array.from({ length: MAX_FILLET_REFS + 1 }, (_, index) => ({ step, index })), distance: 2 },
          { edges, distance: 0 }, { edges, distance: -2 }, { edges, distance: 1e7 }, { edges, distance: [2] },
          { edges, distance: 2, distance2: 5, angle: 30 }, { edges, distance: 2, distance2: 0 }, { edges, distance: 2, angle: 0 }, { edges, distance: 2, angle: 180 },
          { edges, distance: 2, flip: "yes" }, { edges, distance: 2, tangent_chain: false },
          { edges, distance: 2, body: "Box" }, { edges, distance: 2, name: "Bevel" }, { edges, radius: 2 },
        ],
      };
    },
  },
  {
    id: "solid.fillet",
    design: () => {
      const { ops, step, edge } = boxed();
      const edges = [edge("side:l1")];
      const faces = ["side:l1", "side:l2", "side:l3"].map((role) => ({ step, role }));
      const full = { type: "full_round", faces };
      return {
        ops,
        takes: [{ edges, radius: 2 }, { type: "constant", edges: { all: step }, radius: "4 / 2" }, full],
        refuses: [
          { edges }, { radius: 2 }, { type: "constant", faces }, { faces }, { edges, radius: 2, faces }, { edges, radius: 2, type: "chord" },
          { type: "full_round" }, { ...full, radius: 2 }, { ...full, edges }, { type: "full_round", faces: faces.slice(1) }, { type: "full_round", faces: [...faces, { step, role: "top" }] }, { type: "full_round", faces: [[20, 0, 5], [40, 15, 5], [20, 30, 5]] },
        ],
      };
    },
  },
  {
    id: "solid.move",
    design: () => {
      const { ops, edge } = boxed();
      const bodies = ["Box"];
      return {
        ops,
        takes: [{ bodies, translate: [5, 0, "2 * 3"] }, { bodies, angle: 90, axis: [0, 0, 1], origin: [20, 15, 0] }, { bodies, about: { edge: edge("side:l1") }, axis: [1, 0, 0], angle: 10 }, { bodies, copy: true, name: "Twin" }, { bodies, matrix: [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0], tolerance: 1e-6 }],
        refuses: [{ bodies }, { bodies, axis: [0, 0, 1] }, { bodies, translate: [1, 0, 0], name: "Twin" }, { bodies, translate: [1, 0, 0], tolerance: 1e-6 }, { bodies, matrix: [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0], tolerance: 0.01 }, { bodies, matrix: [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0], angle: 5 }, { bodies, about: { edge: edge("side:l1") }, angle: 10 }],
      };
    },
  },
  {
    id: "solid.pattern.rectangular",
    design: () => {
      const bodies = ["Box"], dir1 = [1, 0, 0];
      return {
        ops: boxed().ops,
        takes: [{ bodies, dir1, count1: 3, spacing1: "20 * 3" }, { bodies, dir1, count1: 3, distance1: "count_extent", extent1: 200, dir2: [0, 1, 0], count2: 2, spacing2: -60, alignment: "center", reversed2: true }, { bodies, dir1, distance1: "spacing_extent", spacing1: 60, extent1: 200, copy_at_end1: true }, { bodies, dir1, distance1: "count_list", count1: 4, spacing_list1: [60, "2 * 40"], skip: [2] }, { bodies, dir1, count1: 3, spacing1: 60, skip: [[[0, 1, 0]]], body_names: ["", "Third"] }, { bodies, dir1, count1: 3, spacing1: 20, join: true }],
        refuses: [{ bodies }, { dir1, count1: 3, spacing1: 20 }, { bodies, dir1: "X", count1: 3, spacing1: 20 }, { bodies, dir1, count1: 0, spacing1: 20 }, { bodies, dir1, count1: 3, spacing1: 60, distance1: "pitch" }, { bodies, dir1, count1: 3, spacing1: 60, skip: [1] }, { bodies, dir1, count1: 3, spacing1: 60, body_name: "Copy" }, { bodies, dir1, distance1: "count_list", count1: 3, spacing_list1: [] }],
      };
    },
  },
  {
    id: "solid.pattern.circular",
    design: () => {
      const { ops, edge } = boxed();
      const bodies = ["Box"];
      return {
        ops,
        takes: [{ bodies, axis: "Z", count: 4 }, { bodies, axis: { edge: edge("side:l1") }, count: "2 + 1", angle: "90 deg", alignment: "left" }, { bodies, axis: { origin: [100, 0, 0], dir: [0, 0, 1] }, count: 5, reversed: true, skip: [3] }],
        refuses: [{ bodies, count: 4 }, { bodies, axis: "Z" }, { bodies, axis: { step: "Nowhere" }, count: 4 }, { bodies, axis: "Z", count: 1001 }, { bodies, axis: "Z", count: 4, skip_members: [] }],
      };
    },
  },
  {
    id: "solid.pattern.path",
    design: () => {
      const { ops, edge } = boxed();
      must(ops.execute("sketch.create", { plane: "XY", name: "Way" }, meta(ops, "a path")));
      const path = must(ops.execute("sketch.line", { points: [[0, 0], [200, 0]] }, meta(ops, "its line"))).created!.curves;
      must(ops.execute("sketch.finish", {}, meta(ops, "done")));
      const bodies = ["Box"], way = { path_sketch: "Way", path }, path_edges = [edge("side:l1|top")];
      return {
        ops,
        takes: [{ bodies, ...way, count: 3, spacing: "30 * 2" }, { bodies, ...way, count: 3, distance: 150, orientation: "path", skip: [2] }, { bodies, path_edges, count: 2, even_spacing: true, flip: true }, { bodies, ...way, count: 3, spacing: 60, start_fraction: 0, spacing_measured: "straight", body_names: ["", "Third"] }],
        refuses: [{ bodies, ...way, count: 3 }, { bodies, ...way, count: 3, spacing: 10, distance: 20 }, { bodies, path_sketch: "Way", count: 3, spacing: 10 }, { bodies, ...way, path_edges, count: 3, spacing: 10 }, { bodies, ...way, count: 3, spacing: 10, orientation: "normal" }, { faces: [edge("top")], ...way, count: 3, spacing: 10 }, { bodies, ...way, count: 1001, spacing: 10 }, { bodies, ...way, spacing: 10 }],
      };
    },
  },
  {
    id: "construct.plane",
    design: () => ({
      ops: boxed().ops,
      takes: [{ refs: [{ plane: "XY" }], with: { offset: 5 } }, { refs: [{ plane: "XY" }, { plane: "XZ" }] }, { refs: [{ point: [0, 0, 0] }, { point: [10, 0, 0] }, { point: [0, 10, 0] }], with: { name: "Tilted" } }],
      refuses: [{}, { refs: [] }, { refs: [{ plane: "XY" }, { plane: "XY" }, { plane: "XY" }, { plane: "XY" }] }, { refs: ["XY"] }, { refs: [{ corner: 1 }] }, { refs: [{ point: [0, 0] }] }, { refs: [{ plane: "XY" }], with: [] }, { refs: [{ plane: "XY" }], name: "Beside" }],
    }),
  },
  {
    id: "construct.axis",
    design: () => {
      const { ops, edge } = boxed();
      return {
        ops,
        takes: [{ refs: [{ edge: edge("side:l1") }] }, { refs: [{ plane: "XY" }, { plane: "XZ" }] }, { refs: [{ point: [0, 0, 0] }, { point: [10, 0, 5] }], with: { name: "Slant", reverse: true } }],
        refuses: [{}, { refs: [] }, { refs: ["Z"] }, { refs: [{ edge: { step: "Box" } }] }, { refs: [{ point: ["a", 0, 0] }] }, { refs: [{ axis: "Z" }], with: "Name" }, { refs: [{ axis: "Z" }], reverse: true }],
      };
    },
  },
  {
    id: "construct.point",
    design: () => ({
      ops: boxed().ops,
      takes: [{ refs: [{ point: [1, 2, 3] }] }, { refs: [{ axis: "Z" }, { plane: "XY" }] }, { refs: [{ plane: "XY" }, { plane: "XZ" }, { plane: "YZ" }], with: { name: "Zero" } }],
      refuses: [{}, { refs: [] }, { refs: [[1, 2, 3]] }, { refs: [{ point: [1, 2, 3], plane: "XY" }] }, { refs: [{ point: [1, 2, 3] }], with: 1 }, { refs: [{ point: [1, 2, 3] }], name: "Beside" }],
    }),
  },
  {
    id: "solid.split_body",
    design: () => {
      const { ops } = boxed();
      const tool = must(ops.solid.box({ length: 60, width: 5, height: 5, corner: [-5, 10, 50], name: "Bar" }, meta(ops, "a bar"))).feature;
      must(ops.solid.box({ length: 10, width: 10, height: 60, corner: [5, 5, -5], name: "Post" }, meta(ops, "a post")));
      must(ops.construct.planeOffset({ base: "YZ", offset: 10, name: "Cut" }, meta(ops, "a plane")));
      const sketch = must(ops.sketch.create({ plane: "XY", name: "Line" }, meta(ops, "a sketch"))).feature;
      must(ops.sketch.line({ points: [[15, -5], [15, 60], [70, 60]] }, meta(ops, "a chain")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      const body = "Box", face = { step: tool, role: "-y" }, plane = { origin: [10, 0, 0], normal: [1, 0, 0] }, two = [plane, { x_dir: [1, 0, 0], y_dir: [0, 0, 1], origin: [0, 10, 0] }];
      return {
        ops,
        takes: [
          { body, plane }, { body, plane: "Cut", keep_name_at: [1, 1, 1], body_name: "Low" }, { body, plane: { face } }, { body, trim_planes: two, body_names: ["a", "b", "c"] }, { body, trim_planes: two, trim_piece: { sides: [true, false] } },
          { body, tool: face }, { body, tool: face, tool_plane: true }, { body, tool: { body: "Post" }, tool_sheet: "body" }, { body, sketch, line: "l1" }, { body, sketch, curves: ["l1", "l2"], extend: true },
        ],
        refuses: [
          { plane }, { body }, { body, plane, tool: face }, { body, plane, trim_planes: two }, { body, plane: { normal: [1, 0] } }, { body, plane: { face: { step: tool } } }, { body, trim_planes: [] }, { body, plane, trim_piece: { sides: [true] } },
          { body, trim_planes: two, trim_piece: {} }, { body, tool: [20, 12, 50] }, { body, tool: face, tool_sheet: "whole" }, { body, plane, tool_plane: true }, { body, plane, tool_bodies: ["Post"] }, { body, line: "l1" }, { body, sketch }, { body, sketch, line: "l1", curves: ["l2"] },
          { body, sketch, curves: ["l1", "l1"] }, { body, plane, extend: false }, { body, plane, body_name: "" }, { body, plane, name: "Split1" }, { body, plane, body_name: "a", body_names: ["b"] },
          { body, tool: { body: "Post" }, tool_faces: [face] }, { body, tool: { body: "Post" }, tool_sheet: "faces" }, { body, tool: face, tool_bodies: ["Post"] }, { body, tool: face, tool_faces: [face] }, { body, tool: face, tool_sheet: "body" }, { body, tool: face, tool_sheet: "extended", tool_plane: true },
          { body, trim_planes: two, trim_piece: { sides: [true, true] }, body_name: "a" }, { body, trim_planes: two, trim_piece: { sides: [true, true] }, keep_name_at: [1, 1, 1] },
        ],
      };
    },
  },
  {
    id: "solid.extrude",
    design: () => {
      const { ops } = boxed();
      const sketch = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch"))).feature;
      must(ops.sketch.rectangleTwoPoint({ p0: [5, 5], p1: [10, 10] }, meta(ops, "its outline")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      const cut = { sketch, operation: "cut" };
      return {
        ops,
        takes: [{ ...cut, distance: 5, extent: "distance" }, { ...cut, through_all: true }, { ...cut, through_all: true, extent: "symmetric" }, { ...cut, extent: "through_all" }, { ...cut, distance: 5, extent: "distance", through_all: false }],
        refuses: [cut, { ...cut, through_all: true, extent: "distance" }, { ...cut, through_all: true, distance: 5 }, { ...cut, distance: 5, extent: "to_next" }],
      };
    },
  },
  {
    id: "surface.extend",
    design: () => {
      const ops = newOps();
      box(ops, { p0: [50, -10], p1: [60, 40], name: "Stop" });
      const sketch = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch"))).feature;
      must(ops.sketch.line({ points: [[0, 0], [20, 0]] }, meta(ops, "a line")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      const step = must(ops.surface.extrude({ sketch, curves: ["l1"], distance: 5, name: "Sheet" }, meta(ops, "a sheet"))).feature!;
      const edges = [{ step, role: ops.getState().steps.find((s) => s.stepId === step)!.topology!.edges.find((e) => e.midpoint[0] === 20)!.role }];
      const wall = { step: ops.foldedSteps().find((s) => s.command === "solid.extrude")!.stepId, role: "side:l4" };
      return {
        ops,
        takes: [{ edges, distance: 5, mode: "tangent" }, { edges, up_to: { body: "Stop" } }, { edges, up_to: { body: "Stop" }, mode: "law" }, { edges, up_to: wall, mode: "tangent" }],
        refuses: [{ edges }, { edges, distance: 5, up_to: { body: "Stop" } }, { edges, up_to: { body: "Stop" }, mode: "tangent" }, { edges, up_to: { body: "Stop" }, mode: "curvature" }, { edges, up_to: "bounds", mode: "law" }, { edges, distance: 5, angle: 10 }],
      };
    },
  },
  {
    id: "solid.hole",
    design: () => {
      const { ops } = boxed();
      const position = [20, 15, 20];
      return {
        ops,
        takes: [{ position, diameter: 5 }, { position, thread: "M6", hand: "left" }, { position, clearance: "M5", fit: "close", head: "ISO 4762", head_gap: 1 }, { position, diameter: 5, type: "counterbore", cb_diameter: 9, cb_depth: 4, depth: 12 }, { position: [20, 15, 30], from_position: true, direction: [0, 0, -1], diameter: 5 }, { position, clearance: "M5", diameter: 6 }, { position, clearance: "M5", thread: "M6", diameter: 5 }],
        refuses: [
          { diameter: 5 }, { position }, { position, diameter: 5, points: ["p1"] }, { position, diameter: 5, flip: true }, { position, diameter: 5, single: true }, { position, diameter: 5, depth: 5, to: [20, 15, 5] },
          { position, diameter: 5, cb_diameter: 9, cb_depth: 4 }, { position, diameter: 5, type: "counterbore", cs_angle: 90, cb_diameter: 9, cb_depth: 4 }, { position, diameter: 5, type: "countersink" }, { position, diameter: 5, type: "counterbore", cb_diameter: 9 },
          { position, diameter: 5, hand: "left" }, { position, diameter: 5, head: "ISO 4762" }, { position, clearance: "M5", head_gap: 1 }, { position, diameter: 5, modeled: true }, { position, thread: "M6", thread_class: "6H", modeled: true }, { position, diameter: 5, from_position: true }, { position: [20, 15, 30], from_position: true, direction: [0, 0, -1], diameter: 5, to: [20, 15, 5] },
        ],
      };
    },
  },
  {
    id: "construct.plane.offset",
    design: () => {
      const { ops, face } = boxed();
      return { ops, takes: [{ base: "XY", offset: 12 }, { base: { face }, offset: "3 + 4", centred: false, name: "Lid" }], refuses: [{ base: "XY" }, { offset: 5 }, { base: "XY", offset: 5, through: { vertex: face } }, { base: { face: { step: face.step } }, offset: 5 }, { base: "XY", offset: 5, centred: false }] };
    },
  },
  {
    id: "construct.plane.at_angle",
    design: () => {
      const { ops } = boxed();
      return { ops, takes: [{ axis: "X", angle: 30 }, { base: "XY", axis: "X", angle: "45 deg", through_axis: true }, { base: "XY", axis: "X", angle: 45, direction_only: true }], refuses: [{ axis: "X" }, { axis: "X", angle: 30, direction_only: true }, { base: "XY", axis: "X", angle: 45, direction_only: true, through_axis: true }] };
    },
  },
  {
    id: "surface.extrude",
    design: () => {
      const ops = sketched();
      must(ops.sketch.finish({}, meta(ops, "done")));
      return { ops, takes: [{ curves: ["l1"], distance: 5, direction: "negative" }, { distance: "2 * 4", extent: "symmetric" }], refuses: [{ curves: ["l1"] }, { distance: 5, extent: "symmetric", direction: "negative" }, { distance: 5, extent: "through_all" }] };
    },
  },
  { id: "sketch.circle.center", design: () => ({ ops: sketched(), takes: [{ center: [0, 40], radius: 5 }, { center: [0, 40], diameter: 5, construction: true }], refuses: [{ center: [0, 40] }, { center: [0, 40], radius: 5, diameter: 10 }, { center: [0], radius: 5 }, { center: [0, 40], radius: -1 }] }) },
  {
    id: "sketch.create",
    design: () => {
      const { ops, step, edge } = boxed();
      const round = must(ops.solid.fillet({ edges: [edge("side:l1")], radius: 2 }, meta(ops, "a round"))).feature!;
      return { ops, takes: [{ plane: { face: { step: round, role: "top" } }, project_edges: true }, { plane: { face: { step, role: "side:l3" } }, name: "Side" }, { plane: { origin: [0, 0, 5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, flip: "x" }], refuses: [{}, { plane: { face: { step } } }, { plane: { face: { step, role: "top" } }, flip: true }, { plane: "XY", offset: 5 }] };
    },
  },
  {
    id: "sketch.insert_svg",
    design: () => {
      const { ops, plane } = placedTwice();
      const text = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><path d="M0 0 L9 0 L9 9 Z"/></svg>';
      return { ops, takes: [{ text, plane, name: "Mark" }], refuses: [{ plane }, { text, plane: { ...plane, path: [] } }, { text, plane: { ...plane, path: "Part:2" } }] };
    },
  },
  { id: "sketch.create3d", design: () => ({ ops: newOps(), takes: [{}, { name: "Wire" }], refuses: [{ name: 5 }, { plane: "XY" }] }) },
  { id: "sketch.cancel", design: () => ({ ops: sketched(), takes: [{}], refuses: [{ sketch: "Plan" }] }) },
  {
    id: "sketch.redefine",
    design: () => {
      const { ops, plane } = placedTwice();
      must(ops.sketch.create({ plane: "XY", name: "Plan" }, meta(ops, "a sketch")));
      must(ops.sketch.circleCenter({ center: [10, 10], radius: 5 }, meta(ops, "a circle")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      return { ops, takes: [{ sketch: "Plan", plane: "XZ" }, { sketch: "Plan", plane }, { sketch: "Plan", plane: { origin: [0, 0, 5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }], refuses: [{ sketch: "Plan" }, { plane: "XZ" }, { sketch: "Plan", plane: { origin: [0, 0, 5] } }, { sketch: "Plan", plane: "XZ", flip: "z" }] };
    },
  },
  { id: "mesh.convert", design: () => ({ ops: scanned(), takes: [{ body: "Scan" }, { body: "Scan", tolerance: 0.1, method: "standard", repair: false }], refuses: [{}, { body: "Scan", tolerance: 0 }, { body: "Scan", tolerance: 11 }, { body: "Scan", tolerance: "0.1" }, { body: "Scan", method: "reconstruct" }, { body: "Scan", repair: true }] }) },
  {
    id: "file.import_mesh",
    design: () => {
      const ops = newOps();
      const file = { path: meshFile(ops), mesh: 1, gap: 0 };
      return { ops, takes: [{ ...file, units: "cm" }, { ...file, units: "mm", name: "Scan", up: "y" }], refuses: [{ ...file, units: "km" }, { ...file, units: "mm", mesh: 0 }, { ...file, units: "mm", gap: 11 }, { ...file, units: "mm", up: "x" }, { ...file, units: "mm", path: "scan.stl" }, { path: file.path, mesh: 1, units: "mm" }] };
    },
  },
  {
    id: "file.import_design_body",
    design: () => {
      const { step: body, ops: linked } = boxed();
      const ops = newOps();
      const path = must(ops.addAsset(writeProject(newProject(serializeLog(linked.entries(), "2027-01-01T00:00:00.000Z"))))).asset;
      const file = { path, body };
      return { ops, takes: [file, { ...file, name: "Linked" }, { ...file, parameters: {} }], refuses: [{ path }, { body }, { ...file, path: "beam.nuocad" }, { ...file, body: 3 }, { ...file, at: "nowhere" }, { ...file, parameters: [3] }] };
    },
  },
  { id: "edit.undo", design: () => ({ ops: boxed().ops, takes: [{}], refuses: [{ steps: 2 }] }) },
  {
    id: "edit.redo",
    design: () => {
      const { ops } = boxed();
      must(ops.undo(meta(ops, "take the box back")));
      return { ops, takes: [{}], refuses: [{ steps: 2 }] };
    },
  },
  {
    id: "canvas.decal",
    design: () => {
      const { ops, face, path } = pictured();
      return { ops, takes: [{ path, face: [20, 15, 20], width: 20 }, { path, face: { face }, opacity: 0.5, name: "Logo" }], refuses: [{ path }, { face: [20, 15, 20] }, { path, face: [20, 15] }, { path, face: [20, 15, 20], width: 0 }] };
    },
  },
  {
    id: "selection.delete",
    design: () => {
      const { ops, path } = pictured();
      must(ops.execute("canvas.insert", { path, plane: "XY", name: "Plan" }, meta(ops, "a plan")));
      return { ops, takes: [{ canvases: ["Plan"] }, { canvases: ["Plan"], dry_run: true }], refuses: [{ canvases: "Plan" }, { canvases: ["Plan"], dry_run: "yes" }, { bodies: ["Box"] }] };
    },
  },
  { id: "parameters.add", design: () => ({ ops: newOps(), takes: [{ name: "width", expression: "80 mm" }, { name: "count", value: 4, unit: "" }], refuses: [{ name: "width" }, { expression: "80 mm" }, { name: 5, expression: "80 mm" }] }) },
  {
    id: "parameters.change",
    design: () => {
      const ops = newOps();
      must(ops.execute("parameters.add", { name: "width", expression: "80 mm" }, meta(ops, "a parameter")));
      return { ops, takes: [{ name: "width", expression: "90 mm" }, { name: "width", value: 90, comment: "outer" }, { name: "width", new_name: "span" }, { name: "width", expression: "90 mm", unit: "mm" }, { name: "width", comment: "outer", unit: null }, { changes: { width: 90 } }, { delete: "width" }], refuses: [{}, { name: "width" }, { name: "width", unit: "mm" }, { name: "width", comment: "outer", unit: "deg" }, { name: "width", new_name: "span", unit: "mm" }, { name: "width", expression: null, favorite: true, unit: "mm" }, { expression: "90 mm" }, { name: "width", delete: true }, { name: "width", expression: "90 mm", delete: true }, { name: "width", comment: null }, { name: "width", expression: true }] };
    },
  },
  { id: "document.metadata.set", design: () => ({ ops: newOps(), takes: [{ key: "author", value: "Ada" }, { values: { part_number: "A-1", revision: "B" } }], refuses: [{}, { key: "author" }, { key: "author", value: "Ada", values: { revision: "B" } }, { key: "author", values: { revision: "B" } }, { value: "Ada", values: { revision: "B" } }] }) },
  {
    id: "assembly.intended_contact.add",
    design: () => {
      const { ops } = neighbours();
      return { ops, takes: [{ a: "Box", b: "Stop", reason: "the stop rests on the box" }], refuses: [{ a: "Box", b: "Stop" }, { a: "Box", b: "Stop", reason: "  " }, { a: "Box", b: 5, reason: "it rests" }] };
    },
  },
  {
    id: "requirement.clearance",
    design: () => {
      const { ops, step } = neighbours();
      const pair = { prose: "the stop clears the box", a: "Box", b: "Stop" };
      return {
        ops,
        takes: [{ ...pair, min_mm: 2 }, { ...pair, min_mm: 0, max_mm: 12, along: "x", source: "the drawing", allowances: [{ label: "print tolerance", mm: 0.5 }] }, { ...pair, min_mm: 2, along: { normal: { step, role: "top" } } }],
        refuses: [pair, { ...pair, min_mm: -1 }, { ...pair, min_mm: "2" }, { ...pair, prose: " ", min_mm: 2 }, { ...pair, min_mm: 2, along: "up" }, { ...pair, min_mm: 2, allowances: [{ label: "print tolerance" }] }, { ...pair, min_mm: 2, a_faces: [] }],
      };
    },
  },
  { id: "requirement.no_overlap", design: () => ({ ops: neighbours().ops, takes: [{ prose: "the stop sits beside the box", a: "Box", b: "Stop" }], refuses: [{ a: "Box", b: "Stop" }, { prose: "the stop sits beside the box", a: "Box" }, { prose: "the stop sits beside the box", a: "Box", b: "Stop", min_mm: 1 }] }) },
  { id: "requirement.rationale", design: () => ({ ops: newOps(), takes: [{ prose: "walls at least 2 mm for printing", source: "stated by the owner" }], refuses: [{}, { prose: "" }, { prose: 2 }, { prose: "walls at least 2 mm for printing", source: " " }] }) },
  {
    id: "appearance.assign",
    design: () => {
      const { ops, face } = boxed();
      return { ops, takes: [{ bodies: ["Box"], color: "#ff8800", opacity: 0.5, name: "Orange" }, { faces: [[20, 15, 20], face], color: [255, 0, 0] }, { bodies: ["Box"], appearance: "Copper" }], refuses: [{ bodies: "Box", color: "#ff8800" }, { bodies: ["Box"], color: 5 }, { bodies: ["Box"], color: "#ff8800", opacity: "half" }, { bodies: ["Box"], color: "#ff8800", pbr: {} }] };
    },
  },
  { id: "component.activate", design: () => ({ ops: placed().ops, takes: [{ component: "Part" }], refuses: [{ component: true }, { component: "Part", parent: "root" }] }) },
  {
    id: "component.activate.parent",
    design: () => {
      const { ops } = placed();
      must(ops.execute("component.activate", { component: "Part" }, meta(ops, "work in the part")));
      return { ops, takes: [{}], refuses: [{ component: "Part" }] };
    },
  },
  {
    id: "inspect.section.show",
    design: () => {
      const { ops } = boxed();
      must(ops.execute("inspect.section", { plane: "XY", at: 1, save: "Low" }, meta(ops, "a saved section")));
      return { ops, takes: [{ section: "Low" }, { section: "Low", add: true }], refuses: [{}, { section: 5 }, { section: "Low", add: "yes" }, { section: "Low", plane: "XY" }] };
    },
  },
  { id: "component.from_bodies", design: () => ({ ops: boxed().ops, takes: [{ bodies: ["Box"] }], refuses: [{}, { bodies: [] }, { bodies: "Box" }, { bodies: ["Box"], name: "Part" }] }) },
  { id: "component.paste_new", design: () => ({ ops: placed().ops, takes: [{ component: "Part", translate: [60, 0, 0] }, { occurrence: "Part:1", in_place: true }], refuses: [{ translate: [60, 0, 0] }, { component: "Part", translate: [60, 0] }, { component: "Part", in_place: "yes" }] }) },
  { id: "component.mirror", design: () => ({ ops: placed().ops, takes: [{ components: ["Part"], plane: "YZ", as: "opposite_hand" }, { components: ["Part"], plane: { origin: [60, 0, 0], normal: [1, 0, 0] }, as: "instance", symmetry: "X", follow: true }], refuses: [{ components: ["Part"] }, { components: ["Part"], plane: "YZ", follow: false }, { components: ["Part"], plane: "YZ", as: "copy" }, { components: ["Part"], plane: { origin: [60, 0, 0] } }] }) },
  { id: "occurrence.copy", design: () => ({ ops: placed().ops, takes: [{ component: "Part", translate: [60, 0, 0] }, { occurrence: "Part:1", transform: [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0] }], refuses: [{ translate: [60, 0, 0] }, { component: "Part", translate: [60, 0, 0], transform: [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0] }] }) },
  { id: "occurrence.move", design: () => ({ ops: placed().ops, takes: [{ occurrence: "Part:1", translate: [0, 0, 7], move_grounded: true, capture: true, keep_joints: false }, { occurrence: "Part:1", translate: [0, 0, 7], move_grounded: true, keep_joints: true }, { occurrence: "Part:1", space: "world", axis: [0, 0, 1], angle: "90 deg", move_grounded: true }, { occurrence: "Part:1", to: { position: [5, 5, 5] }, move_grounded: true }], refuses: [{ translate: [0, 0, 7] }, { occurrence: "Part:1" }, { occurrence: "Part:1", angle: 90 }, { occurrence: "Part:1", translate: [0, 0, 7], origin: [0, 0, 0] }, { occurrence: "Part:1", translate: [0, 0, 7], to: { position: [5, 5, 5] } }, { occurrence: "Part:1", to: { position: [5, 5, 5], angle: 90 } }, { occurrence: "Part:1", translate: [0, 0, 7], capture: false }, { occurrence: "Part:1", translate: [0, 0, 7], until_contact: {} }, { occurrence: "Part:1", translate: [0, 0, 7], space: "view" }] }) },
  { id: "occurrence.ground", design: () => ({ ops: placed().ops, takes: [{ occurrence: "Part:1" }, { occurrence: "Part:1", grounded: false }], refuses: [{}, { occurrence: "Part:1", grounded: "yes" }] }) },
  { id: "occurrence.reparent", design: () => ({ ops: placed().ops, takes: [{ occurrence: "Part:1", parent: "Frame" }], refuses: [{ occurrence: "Part:1" }, { parent: "Frame" }, { occurrence: "Part:1", parent: true }] }) },
];

describe("a command's description and what it takes", () => {
  // Where a description says a sketch is named by its step id or its name, the name works: an agent that named its
  // sketch sends that.
  it("takes a sketch's name wherever it says so", () => {
    const calls: Record<string, readonly Json[]> = {
      "inspect.minimum_radius": [{ sketch: "Plan", curves: ["l1"] }],
      "parameters.name_driven": [{ sketch: "Plan", constraint: "WIDTH", name: "width" }],
      "sketch.edit": [{ sketch: "Plan" }],
      "sketch.export_dxf": [{ sketch: "Plan" }],
      "sketch.include_3d": [{ refs: [{ sketch: "Ground", curve: "l1" }] }],
      "sketch.inspect": [{ sketch: "Plan" }],
      "sketch.intersect": [{ refs: [{ sketch: "Rail", curve: "l1" }] }],
      "sketch.picture": [{ sketch: "Plan" }],
      "sketch.project": [{ refs: [{ sketch: "Rail", curve: "l1" }] }],
      "sketch.redefine": [{ sketch: "Plan", plane: "XZ" }],
      "sketch.solve": [{ sketch: "Plan" }],
      "sketch.sweep": [{ sketch: "Plan", dimension: "HEIGHT", from: 4, to: 5 }],
      "sketch.toggle_driven": [{ sketch: "Plan", constraint: "HEIGHT", driven: false, value: 5 }],
      "sketch.chain": [{ sketch: "Plan", curve: "l1" }],
      "sketch.loose_ends": [{ sketch: "Plan" }],
      "sketch.references": [{ sketch: "Plan" }],
      "sketch.merge_lines": [{ sketch: "Bits", curves: ["l1", "l2"] }],
      "sketch.move_points": [{ sketch: "Bits", moves: [{ point: "l1.start", to: [99, 0] }] }],
      "sketch.detach_point": [{ sketch: "Bits", curve: "l2", point: "l2.start", distance: 1 }],
      "sketch.unlink_curve_group": [{ sketch: "Bits", curve: "c1", kind: "equal" }],
      "sketch.spline.reverse": [{ sketch: "Bits", curve: "s1" }],
      "sketch.spline.fit_tolerance": [{ sketch: "Bits", points: [[0, 50], [5, 52], [10, 50]] }],
      "sketch.blend_curve": [{ sketch: "Bits", a: "l2.end", b: "l3.start" }],
      "sketch.construction_line": [{ sketch: "Bits", at: [0, 0], through: [10, 5] }],
      "sketch.dimension_tolerance": [{ sketch: "Plan", dimension: "HEIGHT", tolerance: { plus: 0.1, minus: 0 } }],
      "sketch.conic": [{ sketch: "Bits", start: [0, 70], end: [10, 70], apex: [5, 76] }],
      "sketch.equation_curve": [{ sketch: "Bits", explicit: true, y: "sin(36 * x) + 90", start: 0, end: 10 }],
      "sketch.point.divide": [{ sketch: "Bits", curve: "l3", segments: 2 }],
      "sketch.group.make": [{ sketch: "Bits", curves: ["l1", "l2"] }],
      "sketch.group.open": [{ sketch: "Bits", group: "grp1", edits: [{ command: "sketch.construction", params: { curves: ["l3"], value: true } }] }],
      "sketch.group.ungroup": [{ sketch: "Bits", group: "grp1" }],
      "sketch.group.edit": [{ sketch: "Bits", group: "grp1", name: "One" }],
      "sketch.line_type": [{ sketch: "Bits", curves: ["l1"], type: "centerline" }],
      "sketch.circle.tangent": [{ sketch: "Bits", curves: ["c1", "c2"], radius: 20, near: [110, 90] }],
      "sketch.slot.arc": [{ sketch: "Bits", center: [200, 0], start: [210, 0], sweep: 90, width: 2 }],
      "sketch.rectangle.edge_center": [{ sketch: "Bits", anchor: [200, 50], corner: [205, 60] }],
      "sketch.offset.break": [{ sketch: "Bits", curve: "l5" }],
      "sketch.text": [{ sketch: "Bits", text: "A", at: [0, 200] }],
      "sketch.spline.edit": [{ sketch: "Bits", curve: "s1", insert: [{ at: [105, 44] }] }],
      "sketch.copy": [{ sketch: "Bits", entities: ["l1"] }],
      "sketch.paste": [{ sketch: "Bits", entities: ["l1"], translate: [0, 5] }, { sketch: "Bits", from: "Plan", entities: ["l1"] }],
      "sketch.transform": [{ sketch: "Bits", entities: ["s1"], factor: 2 }],
      "sketch.constraint.along_axis": [{ sketch: "Bits", line: "w1", axis: "x" }],
      "sketch.constraint.on_plane": [{ sketch: "Bits", point: "w1.end", plane: "xy" }],
      "sketch.spline.handles": [{ sketch: "Bits", curve: "s1" }],
      "sketch.constraint.pierce": [{ sketch: "Bits", point: "l1.start", curve: { sketch: "Rail", curve: "l2" } }],
      "sketch.helix": [{ sketch: "Bits", face: { step: "TOP", role: "side" }, turns: 3 }],
      "sketch.intersection_curve": [{ sketch: "Bits", a: { body: { step: "TOP" } }, b: { sketch: "Rail", curve: "l2" } }],
      "sketch.project_to_surface": [{ sketch: "Bits", curves: [{ sketch: "Ground", curve: "l1" }], face: { step: "TOP", role: "top" } }],
      "sketch.freeze_link": [{ sketch: "Bits", link: "j1" }],
      "sketch.remove_link": [{ sketch: "Bits", link: "j1" }],
      "sketch.repair_link": [{ sketch: "Bits", link: "j1", ref: { plane: "XZ" } }],
      "sketch.update_references": [{ sketch: "Bits", reproject: true }],
      "sketch.toggle_diameter": [{ sketch: "Bits", constraint: "ROUND", diameter: true }],
      "sketch.loose_ends.tie": [{ sketch: "Bits" }],
      "sketch.auto_constrain_from_datum": [{ sketch: "Bits", datum: "l1.start" }],
      "sketch.constrainer": [{ sketch: "Bits", entities: ["l1", "l3"] }],
      "sketch.replace": [{ sketch: "Plan", from: "Bits", breaking: "keep" }],
      "sketch.fit_curves_to_section": [{ sketch: "Bits", body: { step: "TOP" } }],
      "sketch.section_deviation": [{ sketch: "Bits" }],
      "joint.create": [{ kind: "ball", a: { on: { sketch: "Plan" } }, b: { occurrence: "Part:1" } }],
      "occurrence.align": [{ occurrence: "Part:1", from: [0, 0, 0], to: { sketch: "Plan", point: "p1" } }],
      "solid.align": [{ bodies: ["Box"], from: [0, 0, 0], to: { sketch: "Plan", point: "p1" } }],
      "solid.coil": [{ sketch: "Plan", axis: "Y", pitch: 10, revolutions: 2 }],
      "solid.engrave": [{ sketch: "Plan", tool: { shape: "ball", diameter: 1, depth: 0.5 } }],
      "solid.hole": [{ sketch: "Plan", diameter: 2 }],
      "solid.pattern.path": [{ bodies: ["Box"], path_sketch: "Ground", path: ["l1"], count: 2, spacing: 5 }],
      "solid.pipe": [{ path_sketch: "Rail", path: ["l1"], diameter: 2 }],
      "solid.solid_sweep": [{ tool: "Box", path_sketch: "Ground", path: ["l1"] }],
      "solid.split_face": [{ faces: [{ step: "TOP", role: "top" }], sketch: "Ground" }],
      "solid.split_body": [{ body: "Box", sketch: "Ground", line: "l1" }],
      "solid.rib": [{ sketch: "Plan", curves: ["l1"], thickness: 1, depth: 2 }],
      "solid.web": [{ sketch: "Plan", curves: ["l1", "l2"], thickness: 1, depth: 2 }],
      "solid.sweep": [{ sketch: "Plan", path_sketch: "Rail", path: ["l4"] }, { sketch: "Plan", path_sketch: "Rail", path: [{ sketch: "Rail", curve: "l4" }] }],
      "view.frame": [{ front: { sketch: "Rail" }, top: [0, 0, 1] }],
      "view.normal_to": [{ target: { sketch: "Plan" } }],
      "inspect.accessibility": [{ from: [{ sketch: "Plan" }] }],
      "inspect.draft": [{ pull: { sketch: "Plan" } }],
      "inspect.overhang": [{ direction: { sketch: "Plan" } }],
      "inspect.curvature_comb": [{ sketch: "Plan", curves: ["l1"] }],
      "view.navigate": [{ steps: [{ look_from: { sketch: "Plan" } }] }],
      "view.save": [{ name: "Of the plan", camera: { eye: [0, 0, 100], target: [0, 0, 0] }, targets: [{ sketch: "Plan" }] }],
    };
    const drawn = (id: string) => {
      const ops = newOps();
      const run = (command: string, params: Json) => must(ops.execute(command, params as Record<string, unknown>, meta(ops, command)));
      let round = "";
      const top = id === "sketch.helix" ? run("solid.cylinder", { diameter: 8, height: 30 }).feature! : /^(solid\.(hole|engrave|split_body|split_face|align|pattern\.path|solid_sweep)|sketch\.(intersection_curve|fit_curves_to_section|project_to_surface))$/.test(id) ? box(ops, { p1: [60, 30], ...(/split/.test(id) ? { p0: [0, -10] as [number, number] } : {}), ...(id === "solid.engrave" ? { direction: "negative" as const } : {}) }).extrude.feature! : "";
      run("sketch.create", { plane: "XY", name: "Plan" });
      run("sketch.rectangle.two_point", { p0: [20, 0], p1: [24, 4] });
      run("sketch.point", { point: [22, 2] });
      const width = run("sketch.dimension", { entities: ["l1"], driven: true }).created!.dimensions![0]!;
      const height = run("sketch.dimension", { entities: ["l2"], value: 4 }).created!.dimensions![0]!;
      run("sketch.finish", {});
      run("sketch.create", { plane: "XZ", name: "Rail" });
      run("sketch.rectangle.two_point", { p0: [22, 0], p1: [40, 40] });
      run("sketch.finish", {});
      run("sketch.create", { plane: "XY", name: "Ground" });
      run("sketch.line", { points: [[0, 0], [9, 0]] });
      run("sketch.finish", {});
      // What the sketch edits change: lines in a row and one beside them, a spline, two equal circles and a projected plane.
      if (/"Bits"/.test(JSON.stringify(calls[id]))) {
        run("sketch.create", { plane: "XY", name: "Bits" });
        run("sketch.line", { points: [[100, 0], [110, 0], [120, 0]], connect: false });
        run("sketch.line", { points: [[140, 20], [140, 30]], connect: false });
        run("sketch.spline.fit_point", { points: [[100, 40], [110, 45], [120, 40]] });
        for (const x of [100, 120]) run("sketch.circle.center", { center: [x, 70], radius: 4 });
        run("sketch.constraint.equal", { a: "c1", b: "c2" });
        if (id === "sketch.toggle_diameter") round = run("sketch.dimension", { entities: ["c1"], type: "radius", value: 4 }).created!.dimensions![0]!;
        run("sketch.project", { refs: [{ plane: "YZ" }] });
        if (/^sketch\.constraint\.(along_axis|on_plane)$/.test(id)) {
          run("sketch.options", { sketch_3d: true });
          run("sketch.line3d", { points: [[0, 0, 50], [10, 2, 50]] });
        }
        if (id === "sketch.offset.break") run("sketch.offset", { curves: ["l3"], distance: 2 });
        // Curves of their own for the commands on groups: a group, grp1, where one is to be edited or taken apart.
        if (/^sketch\.group\.(ungroup|edit|open)$/.test(id)) run("sketch.group.make", { curves: ["l3"] });
        run("sketch.finish", {});
      }
      if (id === "occurrence.align" || id === "joint.create") run("component.create", { name: "Part", activate: false, grounded: false });
      if (/^sketch\.(project|intersect|include_3d)$/.test(id)) run("sketch.create", { plane: "XY", name: "Open" });
      return { ops, width, height, top, round };
    };
    const reads = new Set(["inspect.minimum_radius", "sketch.chain", "sketch.constrainer", "sketch.section_deviation", "sketch.loose_ends", "sketch.references", "sketch.export_dxf", "sketch.inspect", "sketch.picture", "sketch.solve", "sketch.sweep", "view.normal_to", "inspect.accessibility", "inspect.draft", "inspect.overhang", "inspect.curvature_comb", "view.navigate", "sketch.copy"]);
    const refused = Object.entries(calls).flatMap(([id, list]) => list.flatMap((call) => {
      const { ops, width, height, top, round } = drawn(id);
      const params = JSON.parse(JSON.stringify(call).replace("WIDTH", width).replace("HEIGHT", height).replace("TOP", top).replace("ROUND", round)) as Record<string, unknown>;
      const r = reads.has(id) ? ops.read(id, params) : ops.execute(id, params, meta(ops, "by its name"));
      return r.ok ? [] : [`${id} ${JSON.stringify(params)}: ${r.error.what}`];
    }));
    expect(refused).toEqual([]);

    /** Whether a param that names a sketch says it may be the sketch's name. */
    const promises = (v: unknown, key = ""): boolean => {
      if (v === null || typeof v !== "object") return false;
      const said = (v as Json)["description"];
      if (/(^|_)sketch$/.test(key) && typeof said === "string" && /\bname\b/.test(said)) return true;
      return Object.entries(v).some(([k, x]) => promises(x, k));
    };
    const promised = listCommandSummaries().map((c) => c.id).filter((id) => promises(described(id).params));
    expect(promised.filter((id) => id !== "canvas.edit").sort()).toEqual(Object.keys(calls).sort());
  });

  // The origin named by its key is projected whatever the key holds, as upstream takes it, and the description says so.
  it("takes the origin by its key, whatever that holds", () => {
    for (const id of ["sketch.project", "sketch.include_3d"]) {
      const fits = new Ajv2020({ strict: false }).compile(described(id).params as object);
      for (const origin of [true, false, null, [100, 100]]) {
        const ops = newOps(), params = { refs: [{ origin }] };
        must(ops.execute("sketch.create", { plane: "XY" }, meta(ops, "a sketch")));
        expect(fits(params), JSON.stringify([id, params])).toBe(true);
        const made = must(ops.execute(id, params, meta(ops, "the origin"))).created!.points;
        expect(made.map((p) => ops.sketches()[0]!.points.find((q) => q.id === p)!.pos)).toEqual([[0, 0]]);
      }
    }
  });

  // A call written from describe_command alone lands, and one it excludes is refused as BadParams, on real designs in
  // each area.
  it("is tried for every command no recording can hold", () => {
    expect(UNRECORDED.filter((id) => !CASES.some((c) => c.id === id))).toEqual([]);
  });

  for (const c of CASES) it(`${c.id}: lands what it allows, refuses what it excludes`, () => expect(check(c)).toEqual([]));
});
