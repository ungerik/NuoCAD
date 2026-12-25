// What the page keeps between pointer moves so that each costs little: a mesh prepared for picking
// (src/ui/viewport/pickMesh.ts), held to three.js's own ray casting over every triangle, a face's own geometry
// (scene.tsx faceGeometry), and a sketch as the camera last put it on screen (src/sketch/geom.ts pickSketch).

import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { DisplayTessellation } from "../src/kernel/types.js";
import type { SketchView } from "../src/ops/cadops.js";
import { pickSketch } from "../src/sketch/geom.js";
import { edgesNear, rayFace } from "../src/ui/viewport/pickMesh.js";
import { faceGeometry } from "../src/ui/viewport/scene.js";
import { hiddenBehind } from "../src/view/cover.js";
import { pickRay } from "../src/view/pick.js";
import { screenFor } from "../src/view/project.js";
import { useStore, type Sel } from "../src/ui/store.js";
import { camera } from "../src/ui/viewport/camera.js";
import { pickAt } from "../src/ui/viewport/pick.js";
import { syncCamera, toScreen, view as shown } from "../src/ui/viewport/view.js";
import { DEFAULT_CAMERA, type OrbitCamera } from "../src/view/orbit.js";
import { connected, mutated } from "./ui-support.js";

type V3 = [number, number, number];

/** The same numbers on every run. */
function random(seed: number): () => number {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

/** A knotted tube as one mesh: faces of 1 to 700 triangles (more than a run of the index holds), 30 edges of segments. */
function knot(): DisplayTessellation {
  const g = new THREE.TorusKnotGeometry(20, 6, 160, 12);
  const positions = Float32Array.from(g.getAttribute("position").array), normals = Float32Array.from(g.getAttribute("normal").array);
  const indices = Uint32Array.from(g.getIndex()!.array);
  const faces: { start: number; count: number }[] = [];
  const sizes = [1, 700, 2, 255, 256, 257, 40];
  for (let start = 0, k = 0; start < indices.length; k++) {
    const count = Math.min(3 * sizes[k % sizes.length]!, indices.length - start);
    faces.push({ start, count });
    start += count;
  }
  const next = random(5);
  const lines: number[] = [], edges: { start: number; count: number }[] = [];
  for (let e = 0; e < 30; e++) {
    const start = lines.length / 3;
    let at: V3 = [60 * next() - 30, 60 * next() - 30, 30 * next() - 15];
    for (let s = 0; s < 1 + (e % 5); s++) {
      const to: V3 = [at[0] + 8 * next() - 4, at[1] + 8 * next() - 4, at[2] + 8 * next() - 4];
      lines.push(...at, ...to);
      at = to;
    }
    edges.push({ start, count: lines.length / 3 - start });
  }
  return { positions, normals, indices, faces, lines: Float32Array.from(lines), edges } as unknown as DisplayTessellation;
}

/** Every triangle asked in turn, as three's raycast does. */
function everyTriangle(mesh: DisplayTessellation, o: V3, d: V3): { face: number; distance: number } | null {
  const ray = new THREE.Ray(new THREE.Vector3(...o), new THREE.Vector3(...d)), at = new THREE.Vector3();
  const corner = (i: number) => new THREE.Vector3().fromArray(mesh.positions, 3 * mesh.indices[i]!);
  let best: { face: number; distance: number } | null = null;
  mesh.faces.forEach((f, face) => {
    for (let i = f.start; i < f.start + f.count; i += 3) {
      if (!ray.intersectTriangle(corner(i), corner(i + 1), corner(i + 2), false, at)) continue;
      const distance = at.distanceTo(ray.origin);
      if (!best || distance < best.distance) best = { face, distance };
    }
  });
  return best;
}

const unit = (v: V3): V3 => {
  const n = Math.hypot(...v);
  return [v[0] / n, v[1] / n, v[2] / n];
};

describe("a mesh prepared for picking", () => {
  const mesh = knot();

  it("finds the face three's ray casting finds, from outside and inside", () => {
    const next = random(17);
    let met = 0;
    for (let i = 0; i < 400; i++) {
      const o: V3 = i % 4 ? [120 * next() - 60, 120 * next() - 60, 120 * next() - 60] : [40 * next() - 20, 40 * next() - 20, 10 * next() - 5];
      const to: V3 = [50 * next() - 25, 50 * next() - 25, 20 * next() - 10];
      const d = unit([to[0] - o[0], to[1] - o[1], to[2] - o[2]]);
      const want = everyTriangle(mesh, o, d), got = rayFace(mesh, o, d);
      expect(got === null, `ray ${i}`).toBe(want === null);
      if (!want || !got) continue;
      met++;
      expect(got.distance, `ray ${i}`).toBeCloseTo(want.distance, 4);
      expect(got.face, `ray ${i}`).toBe(want.face);
      expect(rayFace(mesh, o, d, got.distance - 1e-3), `ray ${i}: nothing nearer`).toBeNull();
    }
    expect(met).toBeGreaterThan(150);
  });

  it("lets no ray along an axis, or at a corner that triangles share, through", () => {
    for (let v = 0; v < mesh.positions.length / 3; v += 37) {
      const at: V3 = [mesh.positions[3 * v]!, mesh.positions[3 * v + 1]!, mesh.positions[3 * v + 2]!];
      for (const d of [[0, 0, -1], [0, 1, 0], [-1, 0, 0], unit([1, 2, -3])] as V3[]) {
        const o: V3 = [at[0] - 100 * d[0], at[1] - 100 * d[1], at[2] - 100 * d[2]];
        const got = rayFace(mesh, o, d);
        expect(got, `corner ${v} along ${d}`).not.toBeNull();
        expect(got!.distance).toBeLessThanOrEqual(100 + 1e-3);
      }
    }
  });

  it("leaves out no edge the pointer's reach touches", () => {
    const next = random(23);
    let near = 0;
    for (let i = 0; i < 300; i++) {
      const o: V3 = [120 * next() - 60, 120 * next() - 60, 100], to: V3 = [60 * next() - 30, 60 * next() - 30, 0];
      const d = unit([to[0] - o[0], to[1] - o[1], to[2] - o[2]]);
      // A perspective view's: wider the farther away.
      const reach = (depth: number) => 0.02 * Math.max(depth, 0);
      const found = new Set(edgesNear(mesh, o, d, reach));
      mesh.edges.forEach((e, k) => {
        for (let j = e.start; j < e.start + e.count; j++) {
          const p: V3 = [mesh.lines[3 * j]! - o[0], mesh.lines[3 * j + 1]! - o[1], mesh.lines[3 * j + 2]! - o[2]];
          const depth = p[0] * d[0] + p[1] * d[1] + p[2] * d[2];
          if (Math.hypot(p[0] - depth * d[0], p[1] - depth * d[1], p[2] - depth * d[2]) > reach(depth)) continue;
          near++;
          expect(found.has(k), `ray ${i}, edge ${k}`).toBe(true);
        }
      });
      expect(found.size).toBeLessThan(mesh.edges.length);
    }
    expect(near).toBeGreaterThan(20);
  });

  it("has nothing to meet in an empty mesh, or a face without triangles", () => {
    const empty = { positions: new Float32Array(), normals: new Float32Array(), indices: new Uint32Array(), faces: [{ start: 0, count: 0 }], lines: new Float32Array(), edges: [{ start: 0, count: 0 }] } as unknown as DisplayTessellation;
    expect(rayFace(empty, [0, 0, 10], [0, 0, -1])).toBeNull();
    expect(edgesNear(empty, [0, 0, 10], [0, 0, -1], () => 1)).toEqual([]);
  });

  it("draws a face alone from its own stretch of the body's vertices", () => {
    mesh.faces.forEach((f, k) => {
      const g = faceGeometry(mesh, k);
      const position = g.getAttribute("position"), index = g.getIndex()!;
      expect(index.count).toBe(f.count);
      for (let i = 0; i < f.count; i += 97) {
        const v = 3 * mesh.indices[f.start + i]!, own = index.getX(i);
        expect([position.getX(own), position.getY(own), position.getZ(own)]).toEqual([...mesh.positions.subarray(v, v + 3)]);
      }
      expect(position.count).toBeLessThanOrEqual(mesh.positions.length / 3);
    });
    expect(faceGeometry(mesh, 0).getAttribute("position").count).toBeLessThan(40);
    expect(faceGeometry(mesh, 999).getIndex()!.count).toBe(0);
  });
});

describe("a sketch kept as the camera last put it on screen", () => {
  const view = (x: number): SketchView => ({
    points: [{ id: "a", pos: [x, 0], fixed: false }, { id: "b", pos: [x, 10], fixed: false }],
    curves: [{ id: "l1", type: "line", start: "a", end: "b", construction: false }],
  }) as unknown as SketchView;
  const camera = (scale: number, dx = 0) => (p: readonly [number, number]) => ({ x: p[0] * scale + dx, y: -p[1] * scale });

  it("follows the camera and the sketch", () => {
    const sk = view(0);
    expect(pickSketch(sk, camera(10), 3, -50)).toEqual({ kind: "curve", id: "l1" });
    expect(pickSketch(sk, camera(10), 0, -100)).toEqual({ kind: "point", id: "b" });
    // Panned, then zoomed: the same sketch elsewhere on the screen.
    expect(pickSketch(sk, camera(10, 200), 3, -50)).toBeNull();
    expect(pickSketch(sk, camera(10, 200), 203, -50)).toEqual({ kind: "curve", id: "l1" });
    expect(pickSketch(sk, camera(20), 0, -100)).toEqual({ kind: "curve", id: "l1" });
    expect(pickSketch(sk, camera(20), 0, -200)).toEqual({ kind: "point", id: "b" });
    // An edit is another view.
    expect(pickSketch(view(5), camera(10), 3, -50)).toBeNull();
    expect(pickSketch(view(5), camera(10), 53, -50)).toEqual({ kind: "curve", id: "l1" });
  });

  it("leaves out what lies behind a perspective eye", () => {
    const behind = (p: readonly [number, number]) => (p[1] > 5 ? null : { x: p[0], y: p[1] });
    expect(pickSketch(view(0), behind, 0, 0)).toEqual({ kind: "point", id: "a" });
    expect(pickSketch(view(0), behind, 0, 12)).toBeNull(); // 2 px from where the other end would be
  });

  it("follows the camera where the plane's own origin is not on screen", () => {
    const sk = view(0);
    const ahead = (dx: number) => (p: readonly [number, number]) => (p[1] < 5 ? null : { x: p[0] + dx, y: p[1] });
    expect(pickSketch(sk, ahead(0), 0, 10)).toEqual({ kind: "point", id: "b" });
    expect(pickSketch(sk, ahead(200), 0, 10)).toBeNull();
    expect(pickSketch(sk, ahead(200), 200, 10)).toEqual({ kind: "point", id: "b" });
  });
});

// Upstream #38023 (cover.rs, select_other_tests.rs).
describe("what the face under the pointer hides", () => {
  const down = { origin: [0, 0, 100], dir: [0, 0, -1] } as const;

  // cover.rs a_flat_cover_hides_what_is_within_the_slack_behind_it: a 28.5 mm panel, a slack of 66 mm.
  it("is all that lies behind a flat face's plane, whichever way it faces", () => {
    for (const normal of [[0, 0, 1], [0, 0, -1]] as const) {
      const hides = hiddenBehind(down, 100, { origin: [0, 0, 0], normal }, 66);
      expect([[0, 0, -28.5], [0, 0, -70], [3, 0, 0], [0, 0, 5]].map((p) => hides(p as V3))).toEqual([true, true, false, false]);
    }
    const curved = hiddenBehind(down, 100, undefined, 66);
    expect([curved([0, 0, -28.5]), curved([0, 0, -70])]).toEqual([false, true]);
  });

  // cover.rs a_point_on_the_plane_of_a_sloped_cover_is_not_hidden.
  it("is not a point on the plane of a sloped face", () => {
    const hides = hiddenBehind(down, 100, { origin: [0, 0, 0], normal: [Math.SQRT1_2, 0, Math.SQRT1_2] }, 10);
    expect([hides([3, 0, -3]), hides([0, 0, -3])]).toEqual([false, true]);
  });

  const box = (corner: V3, [length, width, height]: V3, name: string) => mutated({ op: "execute", id: "solid.box", params: { corner, length, width, height, name } }, name);
  const look = (c: Partial<OrbitCamera>) => {
    const boxes = useStore.getState().snapshot!.state.bodies.map((b) => b.measures.bbox);
    shown.bounds = { min: [0, 1, 2].map((i) => Math.min(...boxes.map((b) => b.min[i]!))) as V3, max: [0, 1, 2].map((i) => Math.max(...boxes.map((b) => b.max[i]!))) as V3 };
    camera.set({ ...DEFAULT_CAMERA, ...c });
    syncCamera(camera.get());
  };
  /** What a click `dy` px below a world point takes, and what an agent is told of that pixel. */
  const at = (world: V3, dy = 0) => {
    const s = useStore.getState(), p = toScreen(world)!;
    const click = pickAt(p.x, p.y + dy, { bodies: s.snapshot!.bodies, meshes: s.meshes, hidden: s.hiddenBodies, planeSize: 0, accept: new Set<Sel["kind"]>(["vertex", "edge", "face"]), planesXray: false });
    const screen = screenFor(camera.get(), shown.width, shown.height), q = screen.toPixel(world)!;
    return { click, told: pickRay(screen.rayAt(q.x, q.y + dy), s, shown.bounds, { screen, x: q.x, y: q.y + dy }) };
  };

  it("keeps a long body behind a thin panel out of a click and an agent's pick", async () => {
    await connected();
    await box([0, 0, 0], [28.5, 1200, 5600], "Panel");
    await box([-145, 600, 45], [145, 45, 5510], "Long stud");
    await box([-145, 300, 45], [145, 45, 1000], "Short stud");
    for (const perspective of [false, true]) {
      look({ yaw: -Math.PI / 2, pitch: 0, target: [0, 600, 2800], distance: 9000, perspective });
      // The long stud's edge halfway up, its corner, and the short stud's edge.
      for (const world of [[0, 600, 2800], [0, 600, 45], [0, 300, 600]] as V3[]) {
        const { click, told } = at(world);
        expect(click!.sel, `${perspective} ${world}`).toMatchObject({ body: "Panel" });
        expect(click!.point.x).toBeCloseTo(28.5, 6);
        expect(told!.body).toBe("Panel");
        expect(told!.point[0]).toBeCloseTo(28.5, 6);
      }
    }
  });

  it("takes the far edge of a face seen steeply from a click inside the face", async () => {
    await connected();
    await box([-50, -50, -10], [100, 100, 10], "Plate");
    for (const pitch of [0.3, 0.6, 1.2]) {
      look({ yaw: -Math.PI / 2, pitch, target: [-50, 0, 0], distance: 60 });
      const { click, told } = at([-50, 0, 0], 3);
      expect(click!.sel.kind, `pitch ${pitch}`).toBe("edge");
      expect([click!.point.x, click!.point.z]).toEqual([expect.closeTo(-50, 6), expect.closeTo(0, 6)]);
      expect(told!.edge, `pitch ${pitch}`).toBeDefined();
    }
  });
});
