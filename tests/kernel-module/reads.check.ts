// The build in the folder that NUOCAD_KERNEL_MODULE names beside the one that ships: every operation, and every reading of a
// body on the bodies of the recorded sessions. The commands ask some of these of few bodies, and `edgePieces` of none. NUOCAD_KERNEL_READS=<i>/<n> takes the ith of n shares of all the recordings,
// where the lane takes one in eight.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openSecond } from "../kernel-gate/adapter.js";
import { everyCall } from "../kernel-gate/every.js";
import { pair, Watch } from "../kernel-gate/pair.js";
import { load, SESSIONS } from "../sessions-recorded.js";
import { kernel as ships, solver } from "../support.js";
import { FLAT, plate } from "./exercise.js";
import { openModule, stepFile } from "./module.js";
import { isMeshBody } from "../../src/kernel/meshbody.js";
import { MODULE_METHODS } from "../../src/kernel/module.js";
import { KernelFailure, type Body, type GeometryKernel, type Profile, type Vec2, type Vec3 } from "../../src/kernel/types.js";
import { replayLog } from "../../src/ops/player.js";

const [share = 1, shares = 8] = process.env.NUOCAD_KERNEL_READS?.split("/").map(Number) ?? [];
const recordings = fs.readdirSync(SESSIONS).filter((f) => f.endsWith(".nuocad")).sort().filter((_, i) => i % shares === share - 1);

/** At most `most` of a list, spread over all of it. */
const some = <T>(all: readonly T[], most: number): readonly T[] => (all.length <= most ? all : Array.from({ length: most }, (_, i) => all[Math.floor((i * all.length) / most)]!));
const near = (a: Vec3, b: Vec3): boolean => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-6;
/** What a refusal says was compared already. */
const ask = (f: () => unknown): void => {
  try {
    f();
  } catch (e) {
    if (!(e instanceof KernelFailure)) throw e;
  }
};

/** Every reading of a body. The places are as a caller has them: on its parts, and one inside that is as far from no two
 *  faces, for which of several nearest places OCCT gives depends on whether the body was meshed before. */
function readAll(k: GeometryKernel, body: Body): void {
  const { faces, edges, vertices = [] } = ships.topology(body), all = faces.map((f) => f.index);
  const { min, max } = ships.measure(body).bbox, mid = min.map((x, i) => x + (max[i]! - x) * [0.47, 0.41, 0.53][i]!) as unknown as Vec3;
  // The tip of a cone and the pole of a ball are edges without a curve ("where a cone and a ball end", below).
  const curved = ships.edgeEnds(body).map((e) => e.mid), tips = edges.map((e) => e.midpoint).filter((m) => !curved.some((q) => near(q, m)));
  for (const e of some(edges, 30)) {
    ask(() => k.facesAt(body, e.midpoint));
    if (!tips.some((q) => near(q, e.midpoint))) ask(() => k.edgeCurve(body, e.midpoint)), ask(() => k.edgePieces(body, e.midpoint)), ask(() => k.edgesAt(body, e.midpoint));
  }
  for (const v of some(vertices, 10)) if (!tips.some((q) => near(q, v.point))) ask(() => k.edgesAt(body, v.point));
  const atTips = new Set(tips.flatMap((p) => ships.facesAt(body, p)));
  for (const i of some(all, 30)) {
    ask(() => k.smoothFaces(body, i));
    ask(() => k.faceNearest(body, i, mid));
    const inside = ships.faceInside(body, i);
    ask(() => k.faceInside(body, i));
    if (!inside) continue;
    ask(() => k.faceNormal(body, i, inside));
    if (!atTips.has(i)) ask(() => k.faceGeometry(body, inside));
  }
  const points = [mid, min, max, ...some(edges, 10).map((e) => e.midpoint)];
  ask(() => k.edgeEnds(body)), ask(() => k.edgeTopology(body)), ask(() => k.faceDescriptors(body)), ask(() => k.openEdges(body)), ask(() => k.triangles(body, 0.1));
  ask(() => k.facesAmong(body, some(all, 40))), ask(() => k.where(body, points)), ask(() => k.signedDistances(body, points)), ask(() => k.holds(body, mid));
}

describe("every operation", () => {
  it("answers as in the module that ships", async () => {
    const watch = new Watch(), second = await openSecond("tests/kernel-gate/module.ts");
    everyCall(pair(ships, second, watch) as GeometryKernel, stepFile());
    expect(watch.take()).toBeNull();
    for (const m of MODULE_METHODS) expect(watch.tallies[m]!.calls, m).toBeGreaterThan(0);
  });

  // A pipe with a branch: its mesh has edges that only one of the two faces beside them has points for.
  it("has a line for every edge of a mesh", { timeout: 600_000 }, async () => {
    const watch = new Watch(), second = await openSecond("tests/kernel-gate/module.ts");
    const k = pair(ships, second, watch) as GeometryKernel, ops = replayLog(k, solver, load(path.join(SESSIONS, "pipes.nuocad")).entries);
    for (const b of ops.displayBodies()) for (const tolerance of [0.1, 0.01]) k.tessellate(b.body, "display", tolerance);
    expect(watch.take()).toBeNull();
    expect(watch.tallies.tessellate!.calls).toBeGreaterThan(1);
  });
});

describe("what is read off the bodies of the recordings", () => {
  it.each(recordings)("%s", { timeout: 600_000 }, async (name) => {
    const watch = new Watch(), second = await openSecond("tests/kernel-gate/module.ts");
    const k = pair(ships, second, watch) as GeometryKernel, bodies = replayLog(k, solver, load(path.join(SESSIONS, name)).entries).displayBodies().map((b) => b.body).filter((b) => !isMeshBody(b));
    for (const b of some(bodies, 8)) readAll(k, b);
    for (const b of some(bodies.slice(1), 3)) ask(() => k.distance(bodies[0]!, b));
    expect(watch.take()).toBeNull();
  });
});

describe("a slab of a face", () => {
  it("is the same whichever way the face looks", { timeout: 600_000 }, async () => {
    const watch = new Watch(), k = pair(ships, await openSecond("tests/kernel-gate/module.ts"), watch) as GeometryKernel;
    for (let i = 1; i <= 40; i++) {
      const [a, b] = [2.4 * i, Math.acos(1 - (2 * i) / 41)], normal: Vec3 = [Math.sin(b) * Math.cos(a), Math.sin(b) * Math.sin(a), Math.cos(b)], xDir: Vec3 = [-Math.sin(a), Math.cos(a), 0];
      const yDir: Vec3 = [normal[1] * xDir[2] - normal[2] * xDir[1], normal[2] * xDir[0] - normal[0] * xDir[2], normal[0] * xDir[1] - normal[1] * xDir[0]];
      const { body, topology } = k.extrude([plate(40, 30, [[10, 10, 3], [25, 15, 4]])], { origin: [7 * i, 100 - 3 * i, i / 3], xDir, yDir, normal }, { type: "distance", distance: 10, direction: "positive" });
      for (const f of topology.faces) ask(() => k.faceSlab(body, ships.faceInside(body, f.index)!, -0.5, 0.5));
    }
    expect(watch.take()).toBeNull();
    expect(watch.tallies.faceSlab!.calls - watch.tallies.faceSlab!.refused).toBe(240);
  });
});

describe("where a cone and a ball end", () => {
  it("only the edges that have a curve are read", async () => {
    const module = await openModule(), ball = module.primitive({ kind: "sphere", radius: 5 }, FLAT).body, pole: Vec3 = [0, 0, 5];
    expect(module.edgesAt(ball, pole).map((e) => e.curve.kind)).toEqual(["arc"]);
    expect(module.edgePieces(ball, pole)).toMatchObject([{ kind: "arc" }]);
    const line = (from: Vec2, to: Vec2, i: number) => ({ kind: "line" as const, from, to, curveId: `l${i}` });
    const half: Profile = { outer: { segments: [line([0, 0], [5, 0], 0), line([5, 0], [0, 10], 1), line([0, 10], [0, 0], 2)] }, holes: [], area: 25 };
    const cone = module.revolveProfiles([half], FLAT, { origin: [0, 0], direction: [0, 1] }, { start: 0, sweep: 360 }).body;
    expect(module.edgesAt(cone, [0, 10, 0]).map((e) => e.curve.kind)).toEqual(["line"]);
    expect(module.edgePieces(cone, [0, 10, 0])).toMatchObject([{ kind: "line" }]);
    expect(module.edgeCurve(cone, [0, 10, 0])).toMatchObject({ kind: "line" });
    expect(module.faceNearest(cone, 1, [0, 20, 0])).toEqual({ at: [0, 10, 0], normal: [0, 0, 0] }); // a tip has no normal
    const { loops } = module.faceGeometry(cone, [2.5, 5, 0])!;
    expect(loops.map((l) => l.map((c) => c.kind).sort())).toEqual([["circle", "line"]]);
  });
});
