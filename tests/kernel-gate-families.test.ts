// The comparison's rules for every method (tests/kernel-gate/families/), with the kernel module as both adapters.
// tests/kernel-gate.test.ts has the harness itself and the slice's methods, one fault at a time.

import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { FAMILIES } from "../src/kernel/generated/api.js";
import type { KernelRequest, Op } from "../src/kernel/kernel.js";
import { OPS } from "../src/kernel/operations.js";
import { initKernel } from "../src/kernel/load-module.js";
import type { ModuleKernel } from "../src/kernel/module.js";
import type { Body, Frame } from "../src/kernel/types.js";
import { Comparison } from "./kernel-gate/compare.js";
import { everyCall, type Call } from "./kernel-gate/every.js";
import { EXCHANGE } from "./kernel-gate/families/exchange.js";
import { RULES } from "./kernel-gate/families/index.js";
import { ROUNDS } from "./kernel-gate/families/rounds.js";
import { SECTIONS } from "./kernel-gate/families/sections.js";
import { SOLIDS } from "./kernel-gate/families/solids.js";
import { SURFACES } from "./kernel-gate/families/surfaces.js";
import { SWEEPS } from "./kernel-gate/families/sweeps.js";
import { behindHandles } from "./kernel-gate/handles.js";
import { pair, Watch } from "./kernel-gate/pair.js";

const STEP = path.resolve(import.meta.dirname, "fixtures/step/cylinder_twice.step");
const XY: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };

const stepFile = () => new Uint8Array(fs.readFileSync(STEP));
let kernel: ModuleKernel, steps: Call[] = [];
beforeAll(async () => {
  kernel = await initKernel();
  steps = everyCall(kernel, stepFile());
});

const compared = ({ request }: Pick<Call, "request">, a: unknown, b: unknown): readonly string[] => {
  const c = new Comparison();
  (RULES[request.op] as (c: Comparison, a: unknown, b: unknown, request: unknown) => void)(c, a, b, request);
  return c.lines;
};

/** A call as the rules see it, without what they do not read. */
const asked = (op: Op, more: object = {}) => ({ request: { op, ...more } as KernelRequest });

/** Every place of a result that holds a value of its own, but those in a mesh and in a body. */
function* leaves(x: unknown, at: readonly string[] = []): Generator<readonly string[]> {
  if (ArrayBuffer.isView(x) || (typeof x === "object" && x !== null && (x as Partial<Body>).__brand === "Body")) return;
  if (typeof x !== "object" || x === null) return void (yield at);
  for (const [k, v] of Object.entries(x)) if (v !== undefined) yield* leaves(v, [...at, k]);
}
const put = (x: unknown, [k, ...rest]: readonly string[], value: (old: unknown) => unknown): unknown => {
  if (k === undefined) return value(x);
  const own = Array.isArray(x) ? [...(x as unknown[])] : { ...(x as object) };
  (own as Record<string, unknown>)[k] = put((x as Record<string, unknown>)[k], rest, value);
  return own;
};
/** Another value of the same kind, by more than any tolerance. */
const other = (v: unknown): unknown => (typeof v === "number" ? v + 0.01 * Math.max(1, Math.abs(v)) : typeof v === "boolean" ? !v : typeof v === "string" ? `${v}x` : 1);

describe("the rules", () => {
  it("are one for each method, in the file of its family", () => {
    const files = { solids: SOLIDS, rounds: ROUNDS, sweeps: SWEEPS, surfaces: SURFACES, exchange: EXCHANGE, sections: SECTIONS };
    for (const [family, rules] of Object.entries(files)) expect(Object.keys(rules).sort(), family).toEqual([...FAMILIES[family as keyof typeof files]].sort());
    expect(Object.keys(RULES).sort()).toEqual([...OPS].sort());
  });

  it("find no difference between a result and itself", () => {
    for (const s of steps) expect(compared(s, s.answer, s.answer), s.request.op).toEqual([]);
  });

  it("notice every single value that differs", () => {
    const missed = new Set<string>();
    for (const s of steps) {
      // What a mesh's own rule allows is checked in tests/kernel-gate.test.ts.
      if (s.request.op === "tessellate" || s.request.op === "triangles") continue;
      for (const at of leaves(s.answer)) if (!compared(s, s.answer, put(s.answer, at, other)).length) missed.add(`${s.request.op}: ${at.filter((k) => !/^\d+$/.test(k)).join(".")}`);
    }
    expect([...missed].sort()).toEqual([]);
  });

  it("notice a list with one entry less and a field that is missing", () => {
    const missed = new Set<string>();
    for (const s of steps) {
      if (s.request.op === "tessellate" || s.request.op === "triangles") continue;
      const seen = new Set<string>();
      for (const at of leaves(s.answer)) for (let n = 0; n < at.length; n++) {
        const where = at.slice(0, n), key = where.join(".");
        if (seen.has(key)) continue;
        seen.add(key);
        const less = put(s.answer, where, (x) => (Array.isArray(x) ? x.slice(0, -1) : Object.fromEntries(Object.entries(x as object).slice(0, -1))));
        const found = (() => {
          try {
            return compared(s, s.answer, less).length > 0;
          } catch {
            // pair.ts reports a result that a rule can't read as a difference.
            return true;
          }
        })();
        if (!found) missed.add(`${s.request.op}: ${where.filter((k) => !/^\d+$/.test(k)).join(".")}`);
      }
    }
    expect([...missed].sort()).toEqual([]);
  });
});

describe("the colours of an assembly's STEP file", () => {
  /** An assembly of three coloured parts, one with a face of its own colour, as the kernel writes it. */
  const file = (() => {
    let text = "";
    return () =>
      (text ||= (() => {
        const part = (at: number) => kernel.take({ op: "primitive", solid: { kind: "box", size: [10, 10 + at, 10] }, frame: { ...XY, origin: [40 * at, 0, 0] } }).body;
        const look = (color: string, opacity = 1) => ({ color, opacity }), here = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
        const products = [["#ff0000", "#123456"], ["#00ff00"], ["#abcdef"]].map(([own, face], i) => ({ name: `P${i}`, children: [], bodies: [{ name: `b${i}`, body: part(i), look: look(own!, i ? 1 : 0.5), ...(face ? { faces: [[1, look(face)] as const] } : {}) }] }));
        return kernel.take({ op: "writeStepAssembly", products: [{ name: "A; #1 'x'", bodies: [], children: products.map((p, i) => ({ product: i + 1, placement: here, name: p.name })) }, ...products], root: 0 });
      })());
  })();
  const differs = (a: string, b: string) => compared(asked("writeStepAssembly"), a, b);
  const START = /^#(\d+) = MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION/gm;
  /** The file with its blocks of colours in the order of `order`, and numbered anew as OCCT would. */
  function reordered(text: string, order: readonly number[]): string {
    const at = [...text.matchAll(START)].map((m) => m.index), end = text.indexOf("ENDSEC;", at[0]);
    const blocks = at.map((from, i) => text.slice(from, at[i + 1] ?? end)), first = Number(/\d+/.exec(blocks[0]!)![0]);
    const moved = order.map((i) => blocks[i]!).join(""), ids = [...moved.matchAll(/^#(\d+) = /gm)].map((m) => m[1]!);
    return text.slice(0, at[0]) + moved.replace(/#(\d+)/g, (s, id: string) => (ids.includes(id) ? `#${first + ids.indexOf(id)}` : s)) + text.slice(end);
  }
  /** `text` with `change` made to its blocks of colours. */
  const recoloured = (text: string, change: (blocks: string) => string) => {
    const at = text.search(new RegExp(START.source, "m")), changed = change(text.slice(at));
    expect(changed).not.toBe(text.slice(at));
    return text.slice(0, at) + changed;
  };

  it("may come in any order", () => {
    expect([...file().matchAll(START)]).toHaveLength(3);
    for (const order of [[0, 1, 2], [2, 0, 1], [1, 0, 2], [2, 1, 0]]) expect(differs(file(), reordered(file(), order)), order.join()).toEqual([]);
    expect(reordered(file(), [2, 0, 1])).not.toBe(file());
  });

  it("are still compared: one that is missing, there twice, another one, or on another part", () => {
    const text = file(), other = reordered(text, [2, 0, 1]);
    expect(differs(text, reordered(text, [0, 1])).join()).toMatch(/colours that the other file has not/);
    expect(differs(reordered(text, [0, 1]), text).join()).toMatch(/colours that the other file has not/);
    expect(differs(text, recoloured(other, (s) => s.replace(/COLOUR_RGB\('',[\d.E-]+/, "COLOUR_RGB('',0.5"))).join()).toMatch(/colours that the other file has not/);
    expect(differs(text, recoloured(other, (s) => s.replace("'green'", "'blue'"))).join()).toMatch(/colours that the other file has not/);
    expect(differs(text, recoloured(other, (s) => s.replace("SURFACE_STYLE_TRANSPARENT(0.5)", "SURFACE_STYLE_TRANSPARENT(0.25)"))).join()).toMatch(/colours that the other file has not/);
    // The face that has a colour of its own: the solid's instead.
    const solid = /STYLED_ITEM\('color',\(#\d+\),(#\d+)\)/.exec(text)![1]!;
    expect(differs(text, recoloured(text, (s) => s.replace(/(OVER_RIDING_STYLED_ITEM\('overriding color',\(#\d+\)),#\d+/, `$1,${solid}`))).join()).toMatch(/colours that the other file has not/);
    // A second colour for one part, and an entity that belongs to none.
    const last = Number([...text.matchAll(/^#(\d+) = /gm)].at(-1)![1]);
    expect(differs(text, text.replace(/ENDSEC;\s*END-ISO/, `#${last + 1} = DRAUGHTING_PRE_DEFINED_COLOUR('blue');\n$&`)).join()).toMatch(/what stands behind the colours/);
  });

  it("are not taken for well-formed where a number stands twice in the file, or its last word has no semicolon", () => {
    const text = file(), block = new RegExp(START.source, "m").exec(text)![0];
    expect(differs(text, text.replace(block, block.replace(/^#\d+/, "#1"))).join()).toMatch(/colours that the other file has not|what stands behind the colours/);
    expect(differs(text, text.replace("END-ISO-10303-21;", "END-ISO-10303-21")).join()).toMatch(/what stands behind the colours/);
  });

  it("are not taken for well-formed where a word is broken, a number has a zero before it, or the data ends too early", () => {
    const text = file(), [, second] = [...text.matchAll(START)], green = /^#(\d+) = DRAUGHTING_PRE_DEFINED_COLOUR\('green'\)/m.exec(text)![1]!;
    expect(differs(text, text.replace("PRE_DEFINED_COLOUR('green')", "PRE_DEFINED_COL OUR('green')")).join()).toMatch(/colours that the other file has not/);
    expect(differs(text, text.replace(new RegExp(`#${green}\\b`, "g"), `#0${green}`)).join()).toMatch(/colours that the other file has not/);
    expect(differs(text, text.slice(0, second!.index) + "ENDSEC;\n" + text.slice(second!.index).replace("ENDSEC;\n", "")).join()).toMatch(/colours that the other file has not/);
  });

  it("leave the rest of the file, and a file of one part, to be the same line by line", () => {
    const text = file();
    expect(differs(text, text.replace("'P1'", "'P9'")).join()).toMatch(/line \d+ of the file's data/);
    expect(compared(asked("writeStep"), text, reordered(text, [2, 0, 1])).join()).toMatch(/line \d+ of the file's data/);
  });
});

describe("triangles in double precision", () => {
  it("are compared as such, however far from the origin", () => {
    const mesh = (by: number) => ({ positions: Float64Array.of(1e6 + by, 0, 0, 1e6 + 1 + by, 0, 0, 1e6 + by, 1, 0), indices: Uint32Array.of(0, 1, 2) });
    const call = asked("triangles", { tolerance: 0.001 });
    expect(compared(call, mesh(0), mesh(0))).toEqual([]);
    expect(compared(call, mesh(0), mesh(0.025))).not.toEqual([]);
    // Nor does a part near the origin hide behind one far from it.
    const corner = (at: number, x: number, y: number, z: number) => [at, 0, 0, at + x, 0, 0, at, y, 0, at, 0, z], faces = [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3];
    const two = (size: number) => ({ positions: Float64Array.of(...corner(1e6, 1, 1, 1), ...corner(0, size, 10, 10)), indices: Uint32Array.of(...faces, ...faces.map((k) => k + 4)) });
    expect(compared(call, two(1), two(1))).toEqual([]);
    expect(compared(call, two(1), two(1.025)).join()).toContain("encloses");
  });
});

describe("a call of every method on two adapters", () => {
  it("gives no difference where both are the kernel module", () => {
    const watch = new Watch();
    everyCall(pair(kernel, { name: "the module once more", ops: OPS, kernel: behindHandles(kernel) }, watch), stepFile());
    expect(watch.take()).toBeNull();
    for (const m of OPS) expect(watch.of(m).calls, m).toBeGreaterThan(0);
  });
});
