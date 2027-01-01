// A face surface.match rebuilt, put back among the other faces of its sheet (src/ops/matchSheet.ts), on the kernel alone:
// upstream's crates/kernel-solidcore/src/match_sheet_tests.rs at ca999a7d (#36298), its shapes and numbers. NuoCAD matches
// g1 only and no closed rim, so upstream's round tubes are walls round part of a circle here. Its edge counts split a long
// side at another piece's corner; OCCT's sewing splits an edge only where it sews one, which each count says.

import { describe, expect, it } from "vitest";
import type { Frame, NamedBody, ProfileSegment, Vec2, Vec3 } from "../src/kernel/types.js";
import { AGAINST, cameApart, CROSSES, matchInSheet, TURNED, type Matched } from "../src/ops/matchSheet.js";
import { cross, dist3, dot } from "../src/geom/vec3.js";
import { expectClose, kernel } from "./support.js";

const X: Vec3 = [1, 0, 0], Y: Vec3 = [0, 1, 0], Z: Vec3 = [0, 0, 1];
const XY: Frame = { origin: [0, 0, 0], xDir: X, yDir: Y, normal: Z };
const lines = (points: Vec2[], closed = true): ProfileSegment[] => points.slice(0, closed ? undefined : -1).map((from, k) => ({ kind: "line", from, to: points[(k + 1) % points.length]!, curveId: `l${k + 1}` }));
const circle = (center: Vec2, r: number): ProfileSegment => ({ kind: "circle", center, r, curveId: "c" });

const patch = (outer: ProfileSegment[], frame = XY, holes: ProfileSegment[][] = []): NamedBody => kernel.take({ op: "patchRegions", profiles: [{ outer: { segments: outer }, holes: holes.map((segments) => ({ segments })), area: 1 }], frame });
/** A `w` × `h` plane face, its corner at `origin`, `w` along `x` and `h` along `y`. */
const face = (origin: Vec3, x: Vec3, y: Vec3, w: number, h: number) => patch(lines([[0, 0], [w, 0], [w, h], [0, h]]), { origin, xDir: x, yDir: y, normal: cross(x, y) });
const wall = (chain: ProfileSegment[], z0: number, z1: number) => kernel.take({ op: "extrudeSheet", chains: [chain], frame: { ...XY, origin: [0, 0, z0] }, extent: { type: "distance", distance: z1 - z0, direction: "positive" } });
/** The 10 × 10 face in XY from (0, 0) that the matches rebuild: its edge x = 10 moves. */
const floor = () => face([0, 0, 0], X, Y, 10, 10);
const targetFrom = (x: number) => face([x, 0, 0], X, Y, 30 - x, 10);
const flipped = (b: NamedBody): NamedBody => kernel.take({ op: "reverseFaces", source: b, faces: "all" });

/** `bodies` with roles that tell them apart (`a:`, `b:` …), as a stitch step gives them. */
const apart = (bodies: NamedBody[]) =>
  bodies.map(({ body, topology }, k): NamedBody => {
    const named = (role: string) => role.split("|").map((r) => `${"abcdef"[k]}:${r}`).join("|");
    return { body, topology: { faces: topology.faces.map((f) => ({ ...f, role: named(f.role) })), edges: topology.edges.map((e) => ({ ...e, role: named(e.role) })) } };
  });
const shared = (b: NamedBody) => kernel.take({ op: "edgeTopology", body: b.body }).edges.filter((e) => e.faces.length === 2).length;
function sewn(bodies: NamedBody[], edges: number, tolerance = 1e-6): NamedBody {
  const out = kernel.take({ op: "stitch", parts: apart(bodies), tolerance, countSeams: false, staysSurface: true });
  expect(shared(out)).toBe(edges);
  return out;
}
/** `bodies` in one body, none sewn to another. */
const beside = (bodies: NamedBody[]) => kernel.take({ op: "joinLumps", lumps: bodies.map((b) => ({ body: b.body, faceRoles: [...b.topology.faces].sort((p, q) => p.index - q.index).map((f) => f.role) })), edges: { named: bodies.flatMap((b) => b.topology.edges.map((e) => ({ at: e.midpoint, role: e.role }))), within: 1e-6 } });

const faceAt = (b: NamedBody, p: Vec3) => {
  const at = kernel.take({ op: "facesAt", body: b.body, at: p, within: 1e-6 });
  expect(at).toHaveLength(1);
  return at[0]!;
};
const roleAt = (b: NamedBody, p: Vec3) => b.topology.faces.find((f) => f.index === faceAt(b, p))!.role;
const edgeAt = (b: NamedBody, p: Vec3): Vec3 => b.topology.edges.reduce((a, e) => (dist3(e.midpoint, p) < dist3(a.midpoint, p) ? e : a)).midpoint;
const area = (b: { readonly body: NamedBody["body"] }) => kernel.take({ op: "measure", body: b.body }).area_mm2;
const areaOf = (b: NamedBody, role: string) => {
  const k = b.topology.faces.find((f) => f.role === role)!.index;
  return b.topology.faces.length === 1 ? area(b) : area(kernel.take({ op: "unstitch", source: b, faces: [k] }).taken);
};
const facing = (b: NamedBody, p: Vec3) => kernel.take({ op: "faceNormal", body: b.body, face: faceAt(b, p), at: p })!;

/** `sheet` matched at the face under `pick` to `target`'s edge at `edge`, checked for what holds of every match: each face of
 *  the sheet is a face of the result once, under its name, and every other one keeps its area; the faces joined to the
 *  rebuilt one were turned over exactly where the note says so. Gives the result, the rebuilt face's area and the notes
 *  without that one. */
function matched(sheet: NamedBody, pick: Vec3, target: NamedBody, edge: Vec3): { out: Matched; rebuilt: number; notes: string[] } {
  const role = roleAt(sheet, pick);
  const out = matchInSheet(kernel, sheet, faceAt(sheet, pick), target, [edgeAt(target, edge)], "g1", true);
  expect(out.topology.faces.map((f) => f.role).sort()).toEqual(sheet.topology.faces.map((f) => f.role).sort());
  for (const f of sheet.topology.faces) if (f.role !== role) expectClose(areaOf(out, f.role), areaOf(sheet, f.role), 1e-6);
  const index = (b: NamedBody, r: string) => b.topology.faces.find((f) => f.role === r)!.index;
  const now = index(out, role);
  const over = [...new Set(kernel.take({ op: "edgeTopology", body: out.body }).edges.filter((e) => e.faces.includes(now)).flatMap((e) => e.faces))].filter((g) => g !== now).map((g) => {
    const was = index(sheet, out.topology.faces.find((f) => f.index === g)!.role), p = kernel.take({ op: "faceInside", body: sheet.body, face: was })!;
    return dot(kernel.take({ op: "faceNormal", body: out.body, face: g, at: p })!, kernel.take({ op: "faceNormal", body: sheet.body, face: was, at: p })!) < 0;
  });
  expect(out.notes.includes(TURNED)).toBe(over.includes(true));
  expect(new Set(over).size).toBeLessThan(2);
  return { out, rebuilt: areaOf(out, role), notes: out.notes.filter((n) => n !== TURNED) };
}
const counts = (b: NamedBody) => [kernel.take({ op: "edgeTopology", body: b.body }).edges.length, shared(b)];

describe("a matched face among the other faces of its sheet", () => {
  const upright = () => face([0, 0, 0], Y, Z, 10, 10);
  const side = () => face([0, 0, 0], X, Z, 10, 10);
  const pick: Vec3 = [5, 5, 0];

  it("keeps the face at the side it keeps", () => {
    // The rebuilt surface between two coplanar boundaries that leave along the plane is that plane, not one that goes on
    // from the upright face, which shares the kept side.
    const { out, rebuilt, notes } = matched(sewn([floor(), upright()], 1), pick, targetFrom(15), [15, 5, 0]);
    expect(notes).toEqual([]);
    expectClose(rebuilt, 150, 1e-9);
    expect(counts(out)).toEqual([7, 1]);
    expect(out.topology.edges.map((e) => e.role)).toContain("a:patch|b:patch");
  });

  it("stays joined along the whole old edge of a side that gets longer", () => {
    const { out, rebuilt, notes } = matched(sewn([floor(), side()], 1), pick, targetFrom(15), [15, 5, 0]);
    expect(notes).toEqual([]);
    expectClose(rebuilt, 150, 1e-9);
    expect(counts(out)).toEqual([8, 1]);
  });

  it("stays joined as far as a shorter side runs, and says so", () => {
    const { out, rebuilt, notes } = matched(sewn([floor(), side()], 1), pick, targetFrom(9), [9, 5, 0]);
    expect(notes).toEqual([cameApart(1)]);
    expectClose(rebuilt, 90, 1e-9);
    expect(counts(out)).toEqual([8, 1]);
  });

  it("keeps a face on the matched edge apart, and says so once", () => {
    const { out, rebuilt, notes } = matched(sewn([floor(), face([10, 0, 0], Y, Z, 10, 10)], 1), pick, targetFrom(15), [15, 5, 0]);
    expect(notes).toEqual([cameApart(1)]);
    expectClose(rebuilt, 150, 1e-9);
    // Upstream's 10: it splits the floor's two long sides at the upright's corners.
    expect(counts(out)).toEqual([8, 0]);
  });

  it("joins a wall of a closed ring on both sides", () => {
    const ring = wall(lines([[0, 0], [10, 0], [10, 10], [0, 10]]), 0, 10);
    expect(counts(ring)).toEqual([12, 4]);
    const { out, rebuilt, notes } = matched(ring, [5, 0, 5], face([0, 0, 15], X, Z, 10, 10), [5, 0, 15]);
    expect(notes).toEqual([]);
    expectClose(rebuilt, 150, 1e-9);
    expect(counts(out)).toEqual([14, 4]);
  });

  it("stays joined to two faces that share the kept side", () => {
    const sheet = sewn([floor(), face([0, 0, 0], Y, Z, 5, 10), face([0, 5, 0], Y, Z, 5, 10)], 3);
    const { out, rebuilt, notes } = matched(sheet, pick, targetFrom(15), [15, 5, 0]);
    expect(notes).toEqual([]);
    expectClose(rebuilt, 150, 1e-9);
    expect(counts(out)).toEqual([10, 3]);
  });

  it("keeps a tube on a hole's rim", () => {
    const hole = circle([5, 5], 2);
    const sheet = sewn([patch(lines([[0, 0], [10, 0], [10, 10], [0, 10]]), XY, [[hole]]), wall([hole], 0, 10)], 2); // the rim is two half circles here
    const { out, rebuilt, notes } = matched(sheet, [1, 5, 0], targetFrom(15), [15, 5, 0]);
    expect(notes).toEqual([]);
    expectClose(rebuilt, 150 - 4 * Math.PI, 1e-5);
    expect(shared(out)).toBe(2);
  });

  it("stays joined along a wavy kept side", () => {
    for (const h of [10, 16]) {
      const poles: Vec2[] = [[0, 0], [5, h], [15, -h], [20, 0]];
      const wave: ProfileSegment = { kind: "bezier", from: [0, 0], to: [20, 0], pieces: [poles], curveId: "w" };
      const back: ProfileSegment = { kind: "bezier", from: [20, 0], to: [0, 0], pieces: [[...poles].reverse()], curveId: "w" };
      const ground = patch([...lines([[0, 0], [0, -20], [20, -20], [20, 0]], false), back]);
      const { out, notes } = matched(sewn([ground, wall([wave], 0, 10)], 1), [10, 0, 5], wall([wave], 15, 25), [10, 0, 15]);
      expect(notes).toEqual([]);
      expect(shared(out)).toBe(1);
    }
  });

  /** The cylinder face over the arc of radius `r` about (x, 0) in XZ that starts at 180° and turns by `sweep` (radians,
   *  negative), y from 0 to 10. */
  const bent = (x: number, r: number, sweep: number) => {
    const p = (a: number): Vec2 => [x + r * Math.cos(Math.PI + a), r * Math.sin(Math.PI + a)];
    return kernel.take({ op: "extrudeSheet", chains: [[{ kind: "arc", from: p(0), to: p(sweep), center: [x, 0], mid: p(sweep / 2), ccw: false, curveId: "q" }]], frame: { origin: [0, 0, 0], xDir: X, yDir: Z, normal: [0, -1, 0] }, extent: { type: "distance", distance: 10, direction: "negative" } });
  };

  it("says that a face it is sewn to crosses it", () => {
    const { out, rebuilt, notes } = matched(sewn([floor(), bent(10, 10, -1.5 * Math.PI)], 1), pick, targetFrom(25), [25, 5, 0]);
    expect(notes).toEqual([CROSSES]);
    expectClose(rebuilt, 250, 1e-9);
    expect(counts(out)).toEqual([7, 1]);
  });

  it("says once that a face joined on one side was left on another", () => {
    const { rebuilt, notes, out } = matched(sewn([floor(), bent(5, 5, -Math.PI)], 2), pick, targetFrom(15), [15, 5, 0]);
    expect(notes).toEqual([cameApart(1)]);
    expectClose(rebuilt, 150, 1e-9);
    expect(shared(out)).toBe(1);
  });

  it("is sewn to the next face a longer side runs along", () => {
    const sheet = sewn([floor(), side(), face([10, 0, 0], X, Z, 10, 10)], 2);
    const { out, rebuilt, notes } = matched(sheet, pick, targetFrom(15), [15, 5, 0]);
    expect(notes).toEqual([]);
    expectClose(rebuilt, 150, 1e-9);
    expect(shared(out)).toBe(3);
  });

  it("turns the joined faces to the target's side, and says so", () => {
    for (const up of [true, false])
      for (const target of [targetFrom(15), flipped(targetFrom(15))])
        for (const other of [upright(), side()])
          for (const first of [true, false]) {
            const ground = up ? floor() : flipped(floor());
            const sheet = sewn(first ? [ground, other] : [other, ground], 1);
            const { out, rebuilt, notes } = matched(sheet, pick, target, [15, 5, 0]);
            expect(notes).toEqual([]);
            expectClose(rebuilt, 150, 1e-9);
            expect(shared(out)).toBe(1);
            expectClose(facing(out, pick), facing(target, [20, 5, 0]), 1e-9);
            // Turned exactly where the floor as sewn faced against the target (`matched` checks the note against it).
            expect(out.notes.includes(TURNED)).toBe(facing(sheet, pick)[2] * facing(target, [20, 5, 0])[2] < 0);
          }
  });

  it("leaves a face that came apart facing as it did", () => {
    const sheet = sewn([floor(), face([10, 0, 0], Y, Z, 10, 10)], 1);
    const { out } = matched(sheet, pick, flipped(targetFrom(15)), [15, 5, 0]);
    expect(out.notes).toEqual([cameApart(1)]);
    expectClose(facing(out, [10, 5, 5]), facing(sheet, [10, 5, 5]), 1e-9);
    expect(facing(out, pick)[2]).toBeLessThan(0);
  });

  it("leaves a face apart in the body apart", () => {
    const sheet = beside(apart([floor(), face([0, 0, 20], X, Y, 10, 10)]));
    expect(shared(sheet)).toBe(0);
    const { out, rebuilt, notes } = matched(sheet, pick, targetFrom(15), [15, 5, 0]);
    expect(notes).toEqual([]);
    expectClose(rebuilt, 150, 1e-9);
    expect(counts(out)).toEqual([8, 0]);
  });

  it("says that it crosses a face it is not joined to, wherever that ends", () => {
    // Upstream's face across the way, 10 long; one that ends inside the floor at both sides, one at one side, one that
    // stands on the floor, and one that only touches it at a corner.
    const across = (y0: number, y1: number, z0: number, z1: number) => face([12, y0, z0], Y, Z, y1 - y0, z1 - z0);
    for (const [other, crossed] of [[across(0, 10, -5, 5), true], [across(3, 7, -5, 5), true], [across(-5, 5, -5, 5), true], [across(3, 7, 0, 5), true], [across(10, 14, 0, 5), false], [across(3, 7, 1, 5), false]] as const) {
      const sheet = beside([sewn([floor(), upright()], 1), { ...other, topology: { ...other.topology, faces: other.topology.faces.map((f) => ({ ...f, role: "x" })) } }]);
      const { out, rebuilt, notes } = matched(sheet, pick, targetFrom(15), [15, 5, 0]);
      expect(notes).toEqual(crossed ? [CROSSES] : []);
      expectClose(rebuilt, 150, 1e-9);
      expect(counts(out)).toEqual([11, 1]);
    }
  });

  it("rebuilds the face of a sheet sewn within a wide tolerance, and sews it back within it", () => {
    const gap = 5e-5;
    const { out, rebuilt, notes } = matched(sewn([floor(), face([gap, 0, 0], Y, Z, 10, 10)], 1, 1e-4), pick, targetFrom(15), [15, 5, 0]);
    expect(notes).toEqual([]);
    expect(Math.abs(rebuilt - 150)).toBeLessThan(20 * gap);
    expect(counts(out)).toEqual([7, 1]);
  });

  it("rebuilds the picked one of two coplanar faces", () => {
    const other = face([-10, 0, 0], X, Y, 10, 10);
    for (const pair of [[other, floor()], [floor(), other]]) {
      const { out, rebuilt, notes } = matched(sewn(pair, 1), pick, targetFrom(15), [15, 5, 0]);
      expect(notes).toEqual([]);
      expectClose(rebuilt, 150, 1e-9);
      expect(counts(out)).toEqual([7, 1]);
    }
  });

  it("takes a face that only touches it at a corner for no crossing", () => {
    // Three by three squares, a corner one rebuilt: the square across the corner touches it.
    const cells = [0, 10, 20].flatMap((x) => [0, 10, 20].map((y) => face([x, y, 0], X, Y, 10, 10)));
    const named = cells.map(({ body, topology }, k): NamedBody => ({ body, topology: { faces: topology.faces.map((f) => ({ ...f, role: `c${k}` })), edges: topology.edges.map((e) => ({ ...e, role: `c${k}:${e.role}` })) } }));
    const sheet = kernel.take({ op: "stitch", parts: named, tolerance: 1e-6, countSeams: false, staysSurface: true });
    expect(shared(sheet)).toBe(12);
    const { out, rebuilt, notes } = matched(sheet, [25, 5, 0], face([35, 0, 0], X, Y, 10, 10), [35, 5, 0]);
    expect(notes).toEqual([]);
    expectClose(rebuilt, 150, 1e-9);
    // Its longer side leaves the square beside it at that one's corner, still joined to it all along.
    expect(shared(out)).toBe(12);
  });

  it("rebuilds a plate round the disc that fills its hole, and says where a rebuilt patch lies over the plate", () => {
    const rim = circle([10, 10], 3);
    const plate = patch(lines([[0, 0], [20, 0], [20, 20], [0, 20]]), XY, [[rim]]);
    const target = face([25, 0, 0], X, Y, 10, 20);
    const sheet = () => sewn([plate, patch([rim])], 2); // the rim in two halves, as the stitch leaves it
    const kept = matched(sheet(), [2, 2, 0], target, [25, 10, 0]);
    expect(kept.notes).toEqual([]);
    expectClose(area(kept.out), 500, 1e-6);
    expect(counts(kept.out)).toEqual([6, 2]);
    // The match can't rebuild a disc (nor could it with the whole sheet): upstream's second case is a square patch in a square hole.
    const disc = sheet();
    expect(() => kernel.take({ op: "matchSurface", source: disc, face: faceAt(disc, [10, 10, 0]), target, edges: [edgeAt(target, [25, 10, 0])], order: "g1" })).toThrow(/no edges along the boundary/);
    const hole = lines([[8, 8], [12, 8], [12, 12], [8, 12]]);
    const filled = sewn([patch(lines([[0, 0], [20, 0], [20, 20], [0, 20]]), XY, [lines([[8, 8], [8, 12], [12, 12], [12, 8]])]), patch(hole)], 4);
    const over = matched(filled, [10, 10, 0], target, [25, 10, 0]);
    expect(over.notes).toContain(CROSSES);
    expect(over.notes).toContain(cameApart(1));
  });

  it("gives the rebuilt face alone when it is told to, as it is among the others", () => {
    const sheet = sewn([floor(), upright()], 1), target = targetFrom(15);
    const out = matchInSheet(kernel, sheet, faceAt(sheet, pick), target, [edgeAt(target, [15, 5, 0])], "g1", false);
    expect(out.notes).toEqual([]);
    expect(out.topology.faces.map((f) => f.role)).toEqual(["a:patch"]);
    expectClose(area(out), 150, 1e-9);
  });

  it("faces outwards with a sheet it closes, whichever way the target faces", () => {
    const box = () => sewn([wall(lines([[0, 0], [10, 0], [10, 10], [0, 10]]), 0, 10), floor(), face([0, 0, 10], X, Y, 8, 10)], 11);
    const target = face([10, 0, 10], X, Y, 10, 10);
    for (const [t, said] of [[target, []], [flipped(target), [AGAINST]]] as const) {
      const { out, notes } = matched(box(), [4, 5, 10], t, [10, 5, 10]);
      expect(notes).toEqual(said);
      expectClose(area(out), 600, 1e-9);
      expect(kernel.take({ op: "openEdges", body: out.body })).toBe(0);
      expect(kernel.take({ op: "measure", body: out.body }).closed).toBe(false);
      expect(facing(out, [5, 5, 10])[2]).toBeGreaterThan(0);
    }
  });
});
