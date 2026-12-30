// The comparison's rules for every method (tests/kernel-gate/families/) and the bodies one adapter hands to the other
// (tests/kernel-gate/carried.ts), with replicad's adapter as both. tests/kernel-gate.test.ts has the harness itself and the
// slice's methods, one fault at a time.

import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { FAMILIES } from "../src/kernel/generated/api.js";
import { initReplicadKernel } from "../src/kernel/replicad.js";
import type { Method } from "../src/kernel/requests.js";
import type { Body, Frame, GeometryKernel, NamedBody, RoledBody } from "../src/kernel/types.js";
import type { SecondAdapter } from "./kernel-gate/adapter.js";
import { bytesOf, partsIn, partsOf } from "./kernel-gate/carried.js";
import { Comparison } from "./kernel-gate/compare.js";
import { everyCall, type Call } from "./kernel-gate/every.js";
import { EXCHANGE } from "./kernel-gate/families/exchange.js";
import { RULES } from "./kernel-gate/families/index.js";
import { ROUNDS } from "./kernel-gate/families/rounds.js";
import { SECTIONS } from "./kernel-gate/families/sections.js";
import { SOLIDS } from "./kernel-gate/families/solids.js";
import { SURFACES } from "./kernel-gate/families/surfaces.js";
import { SWEEPS } from "./kernel-gate/families/sweeps.js";
import { METHODS } from "./kernel-gate/methods.js";
import { pair, Watch } from "./kernel-gate/pair.js";
import { handled } from "./kernel-gate/today.js";

const STEP = path.resolve(import.meta.dirname, "fixtures/step/cylinder_twice.step");
const XY: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
const roled = (x: NamedBody): RoledBody => ({ body: x.body, faceRoles: x.topology.faces.map((f) => f.role) });

const stepFile = () => new Uint8Array(fs.readFileSync(STEP));
let kernel: GeometryKernel, steps: Call[] = [];
beforeAll(async () => {
  kernel = await initReplicadKernel();
  steps = everyCall(kernel, stepFile());
});

const compared = ({ method, args }: Call, a: unknown, b: unknown): readonly string[] => {
  const c = new Comparison();
  (RULES[method] as (c: Comparison, a: unknown, b: unknown, args: readonly unknown[]) => void)(c, a, b, args);
  return c.lines;
};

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
    expect(Object.keys(RULES).sort()).toEqual(METHODS.filter((m) => m !== "memoryBytes").sort());
  });

  it("find no difference between a result and itself", () => {
    for (const s of steps) expect(compared(s, s.result, s.result), s.method).toEqual([]);
  });

  it("notice every single value that differs", () => {
    const missed = new Set<string>();
    for (const s of steps) {
      // What a mesh's own rule allows is checked in tests/kernel-gate.test.ts.
      if (s.method === "tessellate" || s.method === "triangles") continue;
      for (const at of leaves(s.result)) if (!compared(s, s.result, put(s.result, at, other)).length) missed.add(`${s.method}: ${at.filter((k) => !/^\d+$/.test(k)).join(".")}`);
    }
    expect([...missed].sort()).toEqual([]);
  });

  it("notice a list with one entry less and a field that is missing", () => {
    const missed = new Set<string>();
    for (const s of steps) {
      if (s.method === "tessellate" || s.method === "triangles") continue;
      const seen = new Set<string>();
      for (const at of leaves(s.result)) for (let n = 0; n < at.length; n++) {
        const where = at.slice(0, n), key = where.join(".");
        if (seen.has(key)) continue;
        seen.add(key);
        const less = put(s.result, where, (x) => (Array.isArray(x) ? x.slice(0, -1) : Object.fromEntries(Object.entries(x as object).slice(0, -1))));
        const found = (() => {
          try {
            return compared(s, s.result, less).length > 0;
          } catch {
            // pair.ts reports a result that a rule can't read as a difference.
            return true;
          }
        })();
        if (!found) missed.add(`${s.method}: ${where.filter((k) => !/^\d+$/.test(k)).join(".")}`);
      }
    }
    expect([...missed].sort()).toEqual([]);
  });
});

describe("the colours of an assembly's STEP file", () => {
  /** An assembly of three coloured parts, one with a face of its own colour, as today's adapter writes it. */
  const file = (() => {
    let text = "";
    return () =>
      (text ||= (() => {
        const part = (at: number) => kernel.primitive({ kind: "box", size: [10, 10 + at, 10] }, { ...XY, origin: [40 * at, 0, 0] }).body;
        const look = (color: string, opacity = 1) => ({ color, opacity }), here = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
        const products = [["#ff0000", "#123456"], ["#00ff00"], ["#abcdef"]].map(([own, face], i) => ({ name: `P${i}`, children: [], bodies: [{ name: `b${i}`, body: part(i), look: look(own!, i ? 1 : 0.5), ...(face ? { faces: [[1, look(face)] as const] } : {}) }] }));
        return kernel.writeStepAssembly([{ name: "A; #1 'x'", bodies: [], children: products.map((p, i) => ({ product: i + 1, placement: here, name: p.name })) }, ...products], 0);
      })());
  })();
  const differs = (a: string, b: string) => compared({ method: "writeStepAssembly", args: [] } as unknown as Call, a, b);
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
    expect(compared({ method: "writeStep", args: [] } as unknown as Call, text, reordered(text, [2, 0, 1])).join()).toMatch(/line \d+ of the file's data/);
  });
});

describe("triangles in double precision", () => {
  it("are compared as such, however far from the origin", () => {
    const mesh = (by: number) => ({ positions: Float64Array.of(1e6 + by, 0, 0, 1e6 + 1 + by, 0, 0, 1e6 + by, 1, 0), indices: Uint32Array.of(0, 1, 2) });
    const call = { method: "triangles", args: [null, 0.001] } as unknown as Call;
    expect(compared(call, mesh(0), mesh(0))).toEqual([]);
    expect(compared(call, mesh(0), mesh(0.025))).not.toEqual([]);
    // Nor does a part near the origin hide behind one far from it.
    const corner = (at: number, x: number, y: number, z: number) => [at, 0, 0, at + x, 0, 0, at, y, 0, at, 0, z], faces = [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3];
    const two = (size: number) => ({ positions: Float64Array.of(...corner(1e6, 1, 1, 1), ...corner(0, size, 10, 10)), indices: Uint32Array.of(...faces, ...faces.map((k) => k + 4)) });
    expect(compared(call, two(1), two(1))).toEqual([]);
    expect(compared(call, two(1), two(1.025)).join()).toContain("encloses");
  });
});

describe("bodies handed over", () => {
  /** Today's adapter as a second one that has only some of the methods. */
  const some = (methods: readonly Method[], change: Partial<SecondAdapter["carrying"]> = {}): SecondAdapter => {
    const { kernel: theirs, carrying } = handled(kernel, methods);
    return { name: "a second adapter with some methods", methods, kernel: theirs, carrying: { ...carrying, ...change } };
  };
  const families = Object.entries(FAMILIES).filter(([f]) => f !== "session") as [string, readonly Method[]][];

  // The bodies the methods make are compared by these three, which the module had first.
  const READS: readonly Method[] = ["measure", "topology", "faceSurfaces"];
  it.each(families)("let the methods of one family alone be compared: %s", (_, family) => {
    const watch = new Watch(), methods = [...new Set([...family, ...READS])];
    everyCall(pair(kernel, some(methods), watch, { carry: true }) as GeometryKernel, stepFile());
    expect(watch.take()).toBeNull();
    for (const m of METHODS) {
      const t = watch.tallies[m];
      if (m === "memoryBytes") expect(t).toBeUndefined();
      else expect([t!.calls > 0, t!.left > 0], m).toEqual(methods.includes(m) ? [true, false] : [false, true]);
    }
  });

  it("go over once, and with their parts shared", () => {
    const watch = new Watch(), second = some(["facesShare"]), k = pair(kernel, second, watch, { carry: true });
    const box = k.primitive({ kind: "box", size: [30, 20, 10] }, XY), pin = k.primitive({ kind: "cylinder", radius: 4, height: 30 }, { ...XY, origin: [15, 10, -5] });
    const cut = k.boolean("cut", roled(box), [roled(pin)]), left = cut.topology.faces.find((f) => f.role === "-x")!.index, was = box.topology.faces.find((f) => f.role === "-x")!.index;
    const answer = k.facesShare(cut.body!, left, box.body, was);
    expect(answer).toBe(kernel.facesShare(cut.body!, left, box.body, was));
    k.facesShare(cut.body!, left, box.body, was);
    expect(watch.take()).toBeNull();
    expect(watch.tallies.facesShare).toMatchObject({ calls: 2, carried: 2 });
  });

  it("go over again where one of them went before the other", () => {
    // A second adapter that makes a body of its own of every stream, as the module does: `parts` counts across streams.
    const streams: Body[][] = [];
    const second = some(["measure", "distance"]), { take } = second.carrying!, watch = new Watch();
    const apart: SecondAdapter = {
      ...second,
      carrying: {
        take: (bodies, bytes) => {
          const own = take(bodies, bytes);
          streams.push(own);
          return own;
        },
        parts: (bodies) => streams.reduce((n, s) => { const of = bodies.filter((b) => s.includes(b)); return of.length ? n + second.carrying!.parts(of) : n; }, 0),
      },
    };
    const k = pair(kernel, apart, watch, { carry: true });
    const box = k.primitive({ kind: "box", size: [30, 20, 10] }, XY), pin = k.primitive({ kind: "cylinder", radius: 4, height: 30 }, { ...XY, origin: [15, 10, -5] });
    const cut = k.boolean("cut", roled(box), [roled(pin)]);
    k.measure(box.body);
    k.measure(cut.body!);
    k.distance(cut.body!, box.body);
    expect(watch.take()).toBeNull();
    expect(streams.map((s) => s.length)).toEqual([1, 1, 2]);
    expect(watch.tallies.distance).toMatchObject({ calls: 1, carried: 2 });
  });

  it("that share other parts than they do, or do not arrive, are a difference and not a wrong answer", () => {
    const box = kernel.primitive({ kind: "box", size: [3, 3, 3] }, XY), next = kernel.primitive({ kind: "box", size: [3, 3, 3] }, { ...XY, origin: [9, 0, 0] });
    const say = (second: SecondAdapter) => {
      const watch = new Watch();
      expect(pair(kernel, second, watch, { carry: true }).distance(box.body, next.body)).toEqual(kernel.distance(box.body, next.body));
      return watch.take();
    };
    expect(say(some(["distance"]))).toBeNull();
    expect(say(some(["distance"], { parts: () => 1 }))).toContain("do not share the parts");
    expect(say(some(["distance"], { take: () => [] }))).toContain("took 2 bodies over and has 0");
  });

  it("leave a call to today's adapter that the second says it does not have yet, and no other refusal", () => {
    const second = some(["measure"]), lacks = (e: unknown) => e instanceof Error && e.message === "not yet";
    const box = kernel.primitive({ kind: "box", size: [3, 3, 3] }, XY);
    const run = (message: string) => {
      const watch = new Watch(), measure = () => { throw new Error(message); };
      const k = pair(kernel, { ...second, kernel: { measure }, carrying: { ...second.carrying!, lacks } }, watch, { carry: true });
      expect(k.measure(box.body)).toEqual(kernel.measure(box.body));
      return [watch.take(), watch.tallies.measure!.calls, watch.tallies.measure!.left];
    };
    expect(run("not yet")).toEqual([null, 0, 1]);
    expect(run("no")).toEqual([expect.stringContaining('refused with "Error: no"'), 1, 0]);
  });

  it("compare a result as far as the second adapter can read it yet, and count the rest", () => {
    const second = some(["transform", "measure", "topology", "faceSurfaces"]), lacks = (e: unknown) => e instanceof Error && e.message === "not yet";
    const box = kernel.primitive({ kind: "box", size: [3, 3, 3] }, XY);
    const run = (message: string) => {
      const watch = new Watch(), theirs = Object.assign(Object.create(second.kernel) as object, { measure: () => { throw new Error(message); } });
      const k = pair(kernel, { ...second, kernel: theirs, carrying: { ...second.carrying!, lacks } }, watch, { carry: true });
      k.transform(box.body, [1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0]);
      const { calls, bodies, unread } = watch.tallies.transform!;
      return [watch.take(), calls, bodies, unread];
    };
    expect(run("not yet")).toEqual([null, 1, 1, 1]);
    expect(run("no")).toEqual([expect.stringContaining("the body's measures"), 1, 1, 0]);
  });

  it("are counted by their distinct parts", () => {
    const box = kernel.primitive({ kind: "box", size: [3, 3, 3] }, XY), next = kernel.primitive({ kind: "box", size: [3, 3, 3] }, XY);
    // A solid, its shell, 6 faces, 6 loops, 12 edges and 8 corners.
    expect(partsOf([box.body])).toBe(34);
    expect(partsOf([box.body, box.body])).toBe(34);
    expect(partsOf([box.body, next.body])).toBe(68);
    expect(() => partsIn(new Uint8Array(20))).toThrow("not OCCT's binary format");
    expect(bytesOf([box.body]).length).toBeGreaterThan(1000);
  });

  it("are asked for only of an adapter that takes them", () => {
    const { carrying: _, ...without } = some(["measure"]);
    expect(() => pair(kernel, without, new Watch(), { carry: true })).toThrow("takes no bodies over");
  });
});
