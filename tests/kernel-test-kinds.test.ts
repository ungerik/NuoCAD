// Every test file that reaches past GeometryKernel is listed with what becomes of it (tests/kernel-gate/test-kinds.ts), so
// that none of them stops the kernel's switch unforeseen.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { KINDS, REACHES_PAST } from "./kernel-gate/test-kinds.js";

const files = fs.readdirSync(import.meta.dirname).filter((f) => f.endsWith(".test.ts"));
/** A file's code without the comments that fill a line. */
const codeOf = (file: string) => fs.readFileSync(path.join(import.meta.dirname, file), "utf8").replace(/^\s*(?:\/\/|\*|\/\*\*).*$/gm, "");
/** The tests of the harness, which compares two adapters whatever they are. */
const HARNESS = /^kernel-/;

describe("the tests' three kinds", () => {
  it("name every file that reaches past the kernel's interface, and no other", () => {
    const reach = files.filter((f) => !HARNESS.test(f) && REACHES_PAST.some((r) => r.test(codeOf(f))));
    expect(KINDS.map((k) => k.file).sort()).toEqual(reach.map((f) => `tests/${f}`).sort());
  });

  it("know what each way past it looks like", () => {
    for (const line of ['import { getOC } from "replicad";', 'const o = getOC();', "gaussKronrod(ops, name)", "shape.wrapped", 'import { x } from "../src/kernel/matchSide.js";']) expect(REACHES_PAST.some((r) => r.test(line)), line).toBe(true);
    for (const line of ['import { KernelFailure } from "../src/kernel/types.js";', 'import { fairNet } from "../src/kernel/fair.js";']) expect(REACHES_PAST.some((r) => r.test(line)), line).toBe(false);
  });
});
