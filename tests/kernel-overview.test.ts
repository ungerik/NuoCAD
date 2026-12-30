// The two pictures of docs/kernel-overview.md name what the code has: every operation, every kind of failure, every crate.

import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FAMILIES } from "../src/kernel/generated/api.js";

const read = (file: string): string => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
/** The texts of a picture, and the words in them. */
const textsOf = (file: string): string[] => [...read(file).matchAll(/<text[^>]*>([^<]*)</g)].map((m) => m[1]!);
const wordsOf = (file: string): Set<string> => new Set(textsOf(file).flatMap((t) => t.split(/[^\w/.-]+/)));
const schemaOps = (file: string, answers: string): string[] => Object.keys((JSON.parse(read(file)) as { $defs: Record<string, { properties: object }> }).$defs[answers]!.properties);

describe("the pictures of the kernel", () => {
  it("name every operation, with how many there are", () => {
    const words = wordsOf("docs/kernel-api.svg"), texts = textsOf("docs/kernel-api.svg");
    const families = Object.entries(FAMILIES);
    const sketch = schemaOps("src/kernel/generated/sketch.schema.json", "answered.SketchAnswers");
    expect([...families.flatMap(([, ops]) => ops), ...sketch].filter((op) => !words.has(op))).toEqual([]);
    for (const [family, ops] of families) expect(texts[texts.indexOf(family) - 1], family).toBe(String(ops.length));
    expect(texts).toContain(`nuocad-kernel.wasm: ${families.flatMap(([, ops]) => ops).length} operations in ${families.length} families`);
    expect(texts).toContain(`nuocad-sketch.wasm: ${sketch.length} operations`);
  });

  it("name every kind of failure", () => {
    const kinds = [...read("src/kernel/generated/api.ts").match(/^export type FailureKind = .*$/m)![0].matchAll(/"type": "(\w+)"/g)].map((m) => m[1]!);
    expect(kinds.length).toBeGreaterThan(0);
    const words = wordsOf("docs/kernel-api.svg");
    expect(kinds.filter((kind) => !words.has(kind))).toEqual([]);
  });

  it("name every crate of the kernel but the build tool", () => {
    const crates = readdirSync(new URL("../kernel/", import.meta.url), { withFileTypes: true })
      .filter((d) => d.isDirectory() && !["build", "target", "xtask"].includes(d.name)).map((d) => `kernel/${d.name}`);
    const layers = [...wordsOf("docs/kernel-layers.svg")];
    expect(crates.filter((crate) => !layers.some((word) => word === crate || word.startsWith(`${crate}/`)))).toEqual([]);
  });
});
