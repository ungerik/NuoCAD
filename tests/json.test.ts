// The texts and hashes a design's content is known by (src/util/json.ts, src/util/sha256.ts), both written out by hand for
// speed: each is held to the platform's own. A log written by another version is read by them, so they never change.

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonical } from "../src/util/json.js";
import { sha256, sha256Bytes } from "../src/util/sha256.js";

/** The value with its keys sorted, numbers rounded when `round`, for JSON.stringify. */
function sorted(v: unknown, round: boolean): unknown {
  if (typeof v === "number") return round && Number.isFinite(v) ? Number(v.toFixed(9)) : v;
  if (v === null || typeof v !== "object") return v;
  if (typeof (v as { toJSON?: unknown }).toJSON === "function") return (v as { toJSON(): unknown }).toJSON();
  if (Array.isArray(v)) return v.map((x) => sorted(x, round));
  return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k], round)]));
}

/** The same numbers on every run. */
function random(seed: number): () => number {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

describe("canonical", () => {
  it.each([
    ["nested keys", { b: 1, a: { d: [1, 2, { z: 1, y: 2 }], c: null } }],
    ["what JSON leaves out", { a: undefined, b: () => 1, c: [undefined, () => 1], d: Symbol("x") }],
    ["numbers JSON has not", [NaN, Infinity, -Infinity, -0, 0]],
    ["texts to escape", { 'a"b\\': "line\nend\u2028\ud800", ü: "ü" }],
    ["keys that are array indices", { b: 1, 10: 1, 9: 2, "01": 3, a: 4, "-1": 5, 4294967294: 6, 4294967295: 7 }],
    ["a value with toJSON", { at: new Date(0) }],
    ["empty", { a: {}, b: [] }],
    ["bare", "text"],
  ])("%s", (_, v) => {
    for (const round of [false, true]) expect(canonical(v, round)).toBe(JSON.stringify(sorted(v, round)));
  });

  it("answers undefined where JSON.stringify does", () => {
    expect(canonical(undefined)).toBeUndefined();
  });

  it("rounds a number as toFixed(9) does", () => {
    const next = random(11);
    const numbers = Array.from({ length: 20_000 }, (_, i) => (next() - 0.5) * 10 ** ((i % 24) - 10));
    for (const x of [...numbers, 0.1 + 0.2, 1e-9, 5e-10, 4.9e-10, 1.0000000005, 3999999.1234567891, 4000001.1234567891, 1e21, -2.5e-9]) {
      expect(canonical(x, true), String(x)).toBe(JSON.stringify(Number(x.toFixed(9))));
      expect(canonical(x), String(x)).toBe(JSON.stringify(x));
    }
  });
});

describe("sha256", () => {
  it("is the platform's, at every length around a block's end", () => {
    const next = random(3);
    for (let n = 0; n <= 200; n++) {
      const bytes = Uint8Array.from({ length: n }, () => Math.floor(next() * 256));
      expect(sha256Bytes(bytes), `${n} bytes`).toBe(createHash("sha256").update(bytes).digest("hex"));
    }
    const long = Uint8Array.from({ length: 300_001 }, () => Math.floor(next() * 256));
    expect(sha256Bytes(long.subarray(1))).toBe(createHash("sha256").update(long.subarray(1)).digest("hex"));
    expect(sha256("Körper ⌀ 12 mm")).toBe(createHash("sha256").update("Körper ⌀ 12 mm").digest("hex"));
  });
});
