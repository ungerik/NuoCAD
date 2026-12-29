// Every reading of a body, on the bodies of the recorded sessions and demos, in both adapters: the commands ask some of them
// of few bodies, and `edgePieces` of none. NUOCAD_KERNEL_READS=<i>/<n> takes the ith of n shares of all the recordings,
// where the lane takes one in eight.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openSecond } from "../kernel-gate/adapter.js";
import { bytesOf } from "../kernel-gate/carried.js";
import { pair, Watch } from "../kernel-gate/pair.js";
import { load, SESSIONS } from "../sessions-recorded.js";
import { kernel as today, solver } from "../support.js";
import { FLAT } from "./exercise.js";
import { openModule } from "./module.js";
import { isMeshBody } from "../../src/kernel/meshbody.js";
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
  const { faces, edges, vertices = [] } = today.topology(body), all = faces.map((f) => f.index);
  const { min, max } = today.measure(body).bbox, mid = min.map((x, i) => x + (max[i]! - x) * [0.47, 0.41, 0.53][i]!) as unknown as Vec3;
  // The tip of a cone and the pole of a ball are edges without a curve, whose pieces end today's kernel ("where a cone and a
  // ball end", below).
  const curved = today.edgeEnds(body).map((e) => e.mid), tips = edges.map((e) => e.midpoint).filter((m) => !curved.some((q) => near(q, m)));
  for (const e of some(edges, 30)) {
    ask(() => k.edgeCurve(body, e.midpoint)), ask(() => k.facesAt(body, e.midpoint));
    if (!tips.some((q) => near(q, e.midpoint))) ask(() => k.edgePieces(body, e.midpoint)), ask(() => k.edgesAt(body, e.midpoint));
  }
  for (const v of some(vertices, 10)) if (!tips.some((q) => near(q, v.point))) ask(() => k.edgesAt(body, v.point));
  for (const i of some(all, 30)) {
    ask(() => k.smoothFaces(body, i));
    ask(() => k.faceNearest(body, i, mid));
    const inside = today.faceInside(body, i);
    ask(() => k.faceInside(body, i));
    if (!inside) continue;
    ask(() => k.faceNormal(body, i, inside));
    ask(() => k.faceGeometry(body, inside));
    ask(() => k.faceSlab(body, inside, -0.5, 0.5));
  }
  const points = [mid, min, max, ...some(edges, 10).map((e) => e.midpoint)];
  ask(() => k.edgeEnds(body)), ask(() => k.edgeTopology(body)), ask(() => k.faceDescriptors(body)), ask(() => k.openEdges(body)), ask(() => k.triangles(body, 0.1));
  ask(() => k.facesAmong(body, some(all, 40))), ask(() => k.where(body, points)), ask(() => k.signedDistances(body, points)), ask(() => k.holds(body, mid)), ask(() => k.lumps(body));
}

describe("what is read off the bodies of the recordings", () => {
  it.each(recordings)("%s", { timeout: 600_000 }, async (name) => {
    const watch = new Watch(), second = await openSecond("tests/kernel-gate/module.ts");
    const k = pair(today, second, watch, { carry: true }) as GeometryKernel, bodies = replayLog(today, solver, load(path.join(SESSIONS, name)).entries).displayBodies().map((b) => b.body).filter((b) => !isMeshBody(b));
    for (const b of some(bodies, 8)) readAll(k, b);
    for (const b of some(bodies.slice(1), 3)) ask(() => k.distance(bodies[0]!, b));
    expect(watch.take()).toBeNull();
  });
});

describe("where a cone and a ball end", () => {
  it("only the edges that have a curve are read", async () => {
    const module = await openModule(), ball = module.primitive({ kind: "sphere", radius: 5 }, FLAT).body, pole: Vec3 = [0, 0, 5];
    expect(module.edgesAt(ball, pole).map((e) => e.curve.kind)).toEqual(["arc"]);
    expect(module.edgePieces(ball, pole)).toMatchObject([{ kind: "arc" }]);
    const line = (from: Vec2, to: Vec2, i: number) => ({ kind: "line" as const, from, to, curveId: `l${i}` });
    const half: Profile = { outer: { segments: [line([0, 0], [5, 0], 0), line([5, 0], [0, 10], 1), line([0, 10], [0, 0], 2)] }, holes: [], area: 25 };
    const [cone] = module.readBodies(bytesOf([today.revolveProfiles([half], FLAT, { origin: [0, 0], direction: [0, 1] }, { start: 0, sweep: 360 }).body]), { apart: true });
    expect(module.edgesAt(cone!, [0, 10, 0]).map((e) => e.curve.kind)).toEqual(["line"]);
    expect(module.edgePieces(cone!, [0, 10, 0])).toMatchObject([{ kind: "line" }]);
    // Today's adapter answers an arc whose centre is no number, which nothing that crosses into JavaScript can be.
    expect(() => module.edgeCurve(cone!, [0, 10, 0])).toThrow("not a finite number");
  });
});
