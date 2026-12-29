// The arithmetic of sweeps, coils and tapers that the app's TypeScript and NuoCAD's kernel module (kernel/geom,
// kernel/geom-solidcore) both have, held together by shared test vectors: kernel/geom-solidcore/tests/sweep_vectors.json holds
// inputs and the answers of the TypeScript, which this file compares again and kernel/geom-solidcore/tests/sweep_vectors.rs
// compares with the Rust. After a change to one of the files below that is meant to change an answer, change the Rust too
// and write the vectors again:
//   WRITE_KERNEL_VECTORS=1 bunx vitest run tests/kernel-sweep-vectors.test.ts

import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Frame, Vec2, Vec3 } from "../src/geom/types.js";
import { screwCheck, screwFrame, screwPoint, screwWalls, sectionCurves, sectionPolygon, toScrew } from "../src/kernel/helix.js";
import { hasCorner, mitreCut, mitredPath, mitresHold } from "../src/kernel/mitre.js";
import { pieceEnd, pieceLength, pieceNumbers, piecePoint, pieceStart, pieceTangent, splitPiece } from "../src/kernel/spacePath.js";
import { builtPastClosing, closingWords, firstClosing } from "../src/kernel/taperclose.js";
import { atPathStart, centreOf, foldingBend, outlinePoints, runsIntoItself, sectionReach, turnsOntoItself, twistCrosses, twistMotion, twistWallsError, twistedLoop } from "../src/kernel/twist.js";
import type { Extent, Profile, ProfileLoop, ProfileSegment, SpacePiece, SweepOrientation } from "../src/kernel/types.js";

const FILE = new URL("../kernel/geom-solidcore/tests/sweep_vectors.json", import.meta.url);

interface Case {
  readonly call: string;
  readonly name: string;
  readonly args: Record<string, unknown>;
  readonly answer: unknown;
}

/** Every so many numbers of a long list, with its length: enough to tell two lists apart, and short to keep. */
const some = (xs: readonly number[]) => ({ count: xs.length, some: xs.filter((_, i) => i % 37 === 0) });
const flat = (net: readonly (readonly Vec3[])[]) => some(net.flat(2));

const CALLS: Record<string, (a: any) => unknown> = {
  piece: ({ piece, t }: { piece: SpacePiece; t: number }) => ({
    point: piecePoint(piece, t), start: pieceStart(piece), end: pieceEnd(piece), tangent: pieceTangent(piece, t), length: pieceLength(piece), numbers: pieceNumbers(piece), split: splitPiece(piece, t),
  }),
  path: ({ pieces, orientation, frame, loops }: PathCase) => {
    const start = atPathStart(pieces, orientation, frame, centreOf(loops[0]!, frame));
    const path = mitredPath(pieces, orientation, frame, loops);
    const cuts = path === null || typeof path === "string" ? null : path.runs.map((run, i) => ([["start", path.mitres[i]], ["end", path.mitres[i + 1]]] as const).map(([end, m]) => (m ? mitreCut(run, m, end, loops[0]!) : null)));
    const bend = foldingBend(pieces, orientation, frame, loops);
    return {
      start, corner: hasCorner(pieces), mitred: path, cuts, hold: path === null || typeof path === "string" ? null : mitresHold(path, loops[0]!),
      bend: bend && { at: bend.at, radius: bend.radius, reach: bend.reach, allowed: bend.allowed }, into: runsIntoItself(pieces, orientation, frame, loops),
      points: loops.map((l) => some(outlinePoints([l]).flat(2))),
    };
  },
  twist: ({ pieces, orientation, frame, loops, twist }: PathCase & { twist: number }) => {
    const start = atPathStart(pieces, orientation, frame, centreOf(loops[0]!, frame));
    if (typeof start === "string") return start;
    const reach = sectionReach(loops, start, pieceStart(pieces[0]!)), motion = twistMotion(pieces, orientation, twist, reach);
    const onto = loops.map((l) => turnsOntoItself(pieces, start, l));
    if (typeof motion === "string") return { start, reach, onto, motion };
    return {
      start, reach, onto, motion: { closed: motion.closed, spans: motion.pieces.map((p) => p.spans) }, crosses: twistCrosses(motion, start, loops[0]!),
      loops: loops.map((l) => {
        const made = twistedLoop(motion, start, l);
        if (typeof made === "string") return made;
        return { volume: made.volume, at: [made.at([1, 2], "start"), made.at([1, 2], "end")], walls: made.walls.map((w) => ({ curveId: w.curve.curveId, center: w.center, poles: flat(w.poles), knots: some(w.motion.knots), mults: some(w.motion.mults), degree: w.motion.degree })) };
      }),
    };
  },
  twistWalls: ({ loops, pieces, twist }: { loops: number[]; pieces: number; twist: number }) => twistWallsError(loops, pieces, twist, "solid.sweep"),
  screw: ({ section, frame, axis, pitch, turns }: { section: ProfileLoop; frame: Frame; axis: { origin: Vec3; direction: Vec3 }; pitch: number; turns: number }) => {
    const f = screwFrame(axis.origin, axis.direction);
    if (!f) return null;
    const place = (p: Vec2): Vec3 => [0, 1, 2].map((i) => frame.origin[i]! + frame.xDir[i]! * p[0] + frame.yDir[i]! * p[1]) as unknown as Vec3;
    const curves = sectionCurves(section), polygon = sectionPolygon(curves), q = toScrew(f, place([1, 2]));
    return {
      frame: f, coordinates: q, point: screwPoint(f, q, pitch, 1.25), polygon: some(polygon.flat()), checked: screwCheck(f, polygon, place, frame.normal, pitch, turns),
      curves: curves.map((c) => ({ curveId: c.curveId, poles: c.poles, weights: c.weights ?? null, knots: c.knots, mults: c.mults, degree: c.degree })),
      walls: screwWalls(f, curves, place, pitch, turns).map((w) => ({ role: w.role, poles: flat(w.poles), knots: some(w.motion.knots), mults: some(w.motion.mults), degree: w.motion.degree })),
    };
  },
  taper: ({ profiles, extent }: { profiles: Profile[]; extent: Extent }) => ({
    past: builtPastClosing(profiles, extent),
    closing: [true, false].map((inward) => {
      const c = firstClosing(profiles, inward);
      return c && { ...c, words: closingWords(c, inward ? -10 : 10, 3, 4) };
    }),
  }),
};

interface PathCase { pieces: SpacePiece[]; orientation: SweepOrientation; frame: Frame; loops: ProfileLoop[] }

const XY: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
/** A plane leaning 20° out of XY, off the origin. */
const LEANT: Frame = { origin: [0.5, -0.25, 0], xDir: [Math.cos(Math.PI / 9), 0, -Math.sin(Math.PI / 9)], yDir: [0, 1, 0], normal: [Math.sin(Math.PI / 9), 0, Math.cos(Math.PI / 9)] };
const XZ: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] };

const polygon = (id: string, points: readonly Vec2[]): ProfileLoop => ({ segments: points.map((p, i): ProfileSegment => ({ kind: "line", from: p, to: points[(i + 1) % points.length]!, curveId: `${id}${i}` })) });
const box = (id: string, x: number, y: number, w: number, h: number) => polygon(id, [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
const circle = (id: string, center: Vec2, r: number): ProfileLoop => ({ segments: [{ kind: "circle", center, r, curveId: id }] });
/** A half disc: an arc closed by a line. */
const half: ProfileLoop = { segments: [{ kind: "arc", from: [2, 0], to: [-2, 0], mid: [0, 2], center: [0, 0], ccw: true, curveId: "bow" }, { kind: "line", from: [-2, 0], to: [2, 0], curveId: "string" }] };
/** A drop: a free-form curve, a part of it with weights, closed by a line. */
const drop: ProfileLoop = { segments: [
  { kind: "bezier", from: [0, -1], to: [0, 1], pieces: [[[0, -1], [2, -1.5], [2.5, 0]], [[2.5, 0], [3, 1.5], [1, 2], [0, 1]]], weights: [[1, 0.8, 1], [1, 1, 1, 1]], curveId: "belly" } as unknown as ProfileSegment,
  { kind: "line", from: [0, 1], to: [0, -1], curveId: "back" },
] };

const line = (from: Vec3, to: Vec3, curveId = "l"): SpacePiece => ({ kind: "line", from, to, curveId });
const arc = (center: Vec3, x: Vec3, y: Vec3, radius: number, start: number, end: number, curveId = "a"): SpacePiece => ({ kind: "arc", center, x, y, radius, start, end, curveId });
const bezier = (points: Vec3[], weights?: number[], curveId = "b"): SpacePiece => ({ kind: "bezier", points, ...(weights ? { weights } : {}), curveId } as SpacePiece);

const UP = [line([0, 0, 0], [0, 0, 40])];
const BENT = [line([0, 0, 0], [0, 0, 20], "l1"), arc([10, 0, 20], [-1, 0, 0], [0, 0, 1], 10, 0, 90), line([10, 0, 30], [25, 0, 30], "l2")];
const CORNERS = [line([0, 0, 0], [0, 0, 20], "l1"), line([0, 0, 20], [15, 0, 30], "l2"), line([15, 0, 30], [15, 25, 30], "l3")];
const INTO_ARC = [line([0, 0, 0], [0, 0, 20], "l1"), arc([10, 0, 20], [-1, 0, 0], [0, 1, 0], 10, 0, 120)];
const CURVED = [bezier([[0, 0, 0], [0, 0, 15], [10, 5, 25], [20, 5, 30]])];
const WEIGHTED = [bezier([[0, 0, 0], [0, 0, 20], [20, 4, 20]], [1, 0.7, 1.2])];
const RING = [arc([20, 0, 0], [-1, 0, 0], [0, 0, 1], 20, 0, 360)];
const SQUARE = [line([0, 0, 0], [0, 0, 30], "l1"), line([0, 0, 30], [30, 0, 30], "l2"), line([30, 0, 30], [30, 0, 0], "l3"), line([30, 0, 0], [0, 0, 0], "l4")];
/** The same started half-way up its first side. */
const PARTED = [line([0, 0, 0], [0, 0, 15], "l1"), ...[[0, 0, 15], [30, 0, 15], [30, 0, -15], [0, 0, -15], [0, 0, 0]].slice(0, -1).map((p, i, all) => line(p as unknown as Vec3, (all[i + 1] ?? [0, 0, 0]) as unknown as Vec3, `p${i}`))];
/** One corner, closed: a loop of a line, a wide arc and a line. */
const TEAR = [line([0, 0, 0], [0, 0, 30], "l1"), arc([30, 0, 30], [-1, 0, 0], [0, 0, 1], 30, 0, 270), line([30, 0, 0], [0, 0, 0], "l2")];
const BACK = [line([0, 0, 0], [0, 0, 20], "l1"), line([0, 0, 20], [0, 0, 5], "l2")];
const TIGHT = [line([0, 0, 0], [0, 0, 10], "l1"), arc([1.5, 0, 10], [-1, 0, 0], [0, 0, 1], 1.5, 0, 180), line([3, 0, 10], [3, 0, 0], "l2")];

const inputs: { call: string; name: string; args: Record<string, unknown> }[] = [];
const add = (call: string, name: string, args: object) => inputs.push({ call, name, args: { ...args } });

for (const [name, piece] of Object.entries({ line: UP[0]!, arc: BENT[1]!, curve: CURVED[0]!, weighted: WEIGHTED[0]!, "stands still": bezier([[1, 1, 1], [1, 1, 1], [4, 5, 1], [4, 5, 1]]) })) for (const t of [0, 0.3, 1]) add("piece", `${name} at ${t}`, { piece, t });

const paths = { straight: UP, bent: BENT, corners: CORNERS, "into an arc": INTO_ARC, curved: CURVED, weighted: WEIGHTED, ring: RING, square: SQUARE, "square parted": PARTED, tear: TEAR, "back on itself": BACK, tight: TIGHT };
const sections = { box: [box("s", -2, -1, 4, 3)], tube: [circle("o", [0, 0], 2), circle("i", [0, 0], 1.5)], drop: [drop] };
for (const [p, pieces] of Object.entries(paths)) for (const [s, loops] of Object.entries(sections)) add("path", `${s}, ${p}`, { pieces, orientation: "perpendicular", frame: XY, loops });
for (const [p, pieces] of Object.entries(paths)) add("path", `half disc on a leant plane, ${p}`, { pieces, orientation: "perpendicular", frame: LEANT, loops: [half] });
for (const orientation of ["parallel", { direction: [0, 1, 0] }, { direction: [0.2, 1, 0.1] }] as SweepOrientation[]) for (const p of ["bent", "corners", "curved", "tight"] as const) add("path", `box, ${p}, ${JSON.stringify(orientation)}`, { pieces: paths[p], orientation, frame: XY, loops: sections.box });

for (const [p, twist] of [["straight", 90], ["straight", -400], ["bent", 45], ["curved", 180], ["weighted", 30], ["ring", 360], ["ring", 90], ["corners", 90], ["square", 90], ["tight", 720]] as const) for (const s of ["box", "tube", "drop"] as const) add("twist", `${s}, ${p}, ${twist} deg`, { pieces: paths[p], orientation: "perpendicular", frame: XY, loops: sections[s], twist });
add("twist", "leant half disc, bent, 45 deg", { pieces: BENT, orientation: "perpendicular", frame: LEANT, loops: [half], twist: 45 });
for (const orientation of ["parallel", { direction: [0, 1, 0] }] as SweepOrientation[]) for (const p of ["straight", "bent", "curved"] as const) add("twist", `box, ${p}, ${JSON.stringify(orientation)}`, { pieces: paths[p], orientation, frame: XY, loops: sections.box, twist: 60 });
for (const [loops, pieces, twist] of [[[4], 1, 90], [[4, 1], 3, 1440], [[400, 300], 200, 1440]] as const) add("twistWalls", `${loops.join(" and ")} curves, ${pieces} pieces, ${twist} deg`, { loops, pieces, twist });

const Z = { origin: [0, 0, 0], direction: [0, 0, 2] };
for (const [name, section] of Object.entries({ box: box("s", 10, 0, 2, 2), round: circle("c", [12, 0], 1.5), drop: { segments: drop.segments.map((s) => (s.kind === "line" ? { ...s, from: [10, 1], to: [10, -1] } : { ...s, from: [10, -1], to: [10, 1], pieces: (s as unknown as { pieces: Vec2[][] }).pieces.map((q) => q.map((v) => [v[0] + 10, v[1]])) })) } })) {
  for (const [pitch, turns] of [[5, 3.25], [-5, 1], [1, 2], [0, 0.5], [0, 2]] as const) add("screw", `${name}, pitch ${pitch}, ${turns} turns`, { section, frame: XZ, axis: Z, pitch, turns });
}
add("screw", "across the axis", { section: box("s", -1, 0, 2, 2), frame: XZ, axis: Z, pitch: 5, turns: 2 });
add("screw", "no axis", { section: box("s", 10, 0, 2, 2), frame: XZ, axis: { origin: [0, 0, 0], direction: [0, 0, 0] }, pitch: 5, turns: 2 });
add("screw", "a leaning axis", { section: box("s", 10, 0, 2, 2), frame: XZ, axis: { origin: [1, 2, 3], direction: [0.1, -0.2, 1] }, pitch: 6, turns: 1.5 });

const plate: Profile = { outer: box("s", 0, 0, 40, 10), holes: [circle("h", [30, 5], 2)], area: 400 - 4 * Math.PI };
for (const taper of [[0, 0], [0, -30], [0, -45], [20, 5], [-60, 0]] as const) add("taper", `a plate, ${taper.join(" and ")} deg`, { profiles: [plate], extent: { type: "span", low: -4, high: 12, taper } });
add("taper", "no taper", { profiles: [plate], extent: { type: "span", low: 0, high: 12 } });
add("taper", "a distance", { profiles: [{ outer: half, holes: [], area: 2 * Math.PI }], extent: { type: "distance", distance: 5, direction: "positive" } });

/** As the file holds it: what JSON has no word for left out. */
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const cases: Case[] = inputs.map((i) => ({ ...i, answer: CALLS[i.call]!(i.args) })).map(plain);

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
  if (process.env.WRITE_KERNEL_VECTORS) writeFileSync(FILE, `[\n${cases.map((c) => JSON.stringify(c)).join(",\n")}\n]\n`);
  const kept = JSON.parse(readFileSync(FILE, "utf8")) as Case[];

  it("the file holds these inputs", () => {
    expect(kept.map((c) => `${c.call}: ${c.name}`)).toEqual(cases.map((c) => `${c.call}: ${c.name}`));
    for (const [i, c] of cases.entries()) expect(apart(c.args, kept[i]!.args), `${c.call}: ${c.name}`).toBeNull();
  });
  it("the TypeScript still gives the answers in the file", () => {
    for (const [i, c] of cases.entries()) expect(apart(kept[i]!.answer, c.answer), `${c.call}: ${c.name}`).toBeNull();
  });
});
