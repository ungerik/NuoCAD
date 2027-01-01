// The arithmetic of a path's pieces that the app's TypeScript and NuoCAD's kernel module (kernel/geom,
// kernel/geom-solidcore) both have, held together by shared test vectors: the `piece` cases of
// kernel/geom-solidcore/tests/sweep_vectors.json, which this file compares with the TypeScript and
// kernel/geom-solidcore/tests/sweep_vectors.rs with the Rust. The file's other cases are the Rust's alone. After a change
// that is meant to change an answer, change the Rust too and write the answers of the TypeScript again:
//   WRITE_KERNEL_VECTORS=1 bunx vitest run tests/kernel-sweep-vectors.test.ts

import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pieceEnd, pieceLength, pieceNumbers, piecePoint, pieceStart, pieceTangent, splitPiece } from "../src/kernel/spacePath.js";
import type { SpacePiece } from "../src/kernel/types.js";

const FILE = new URL("../kernel/geom-solidcore/tests/sweep_vectors.json", import.meta.url);

interface Case {
  readonly call: string;
  readonly name: string;
  readonly args: unknown;
  readonly answer: unknown;
}

const answer = (piece: SpacePiece, t: number) => ({
  point: piecePoint(piece, t), start: pieceStart(piece), end: pieceEnd(piece), tangent: pieceTangent(piece, t), length: pieceLength(piece), numbers: pieceNumbers(piece), split: splitPiece(piece, t),
});

const PIECES: Record<string, SpacePiece> = {
  line: { kind: "line", from: [0, 0, 0], to: [0, 0, 40], curveId: "l" },
  arc: { kind: "arc", center: [10, 0, 20], x: [-1, 0, 0], y: [0, 0, 1], radius: 10, start: 0, end: 90, curveId: "a" },
  curve: { kind: "bezier", points: [[0, 0, 0], [0, 0, 15], [10, 5, 25], [20, 5, 30]], curveId: "b" },
  weighted: { kind: "bezier", points: [[0, 0, 0], [0, 0, 20], [20, 4, 20]], weights: [1, 0.7, 1.2], curveId: "b" },
  "stands still": { kind: "bezier", points: [[1, 1, 1], [1, 1, 1], [4, 5, 1], [4, 5, 1]], curveId: "b" },
};

/** As the file holds it: what JSON has no word for left out. */
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const cases: Case[] = Object.entries(PIECES).flatMap(([name, piece]) => [0, 0.3, 1].map((t) => plain({ call: "piece", name: `${name} at ${t}`, args: { piece, t }, answer: answer(piece, t) })));

/** Where two answers differ by more than rounding does, or null. */
function apart(a: unknown, b: unknown, at = ""): string | null {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a)) ? null : `${at}: ${a} and ${b}`;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return a === b ? null : `${at}: ${JSON.stringify(a)} and ${JSON.stringify(b)}`;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const found = apart((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${at}.${k}`);
    if (found) return found;
  }
  return null;
}

describe("the arithmetic the app shares with NuoCAD's kernel module", () => {
  let kept = JSON.parse(readFileSync(FILE, "utf8")) as Case[];
  if (process.env.WRITE_KERNEL_VECTORS) {
    kept = [...cases, ...kept.filter((c) => c.call !== "piece")];
    writeFileSync(FILE, `[\n${kept.map((c) => JSON.stringify(c)).join(",\n")}\n]\n`);
  }

  it("has the inputs and the answers of the file", () => {
    const shared = kept.filter((c) => c.call === "piece");
    expect(shared.map((c) => c.name)).toEqual(cases.map((c) => c.name));
    for (const [i, c] of cases.entries()) expect(apart(shared[i], c), c.name).toBeNull();
  });
});
