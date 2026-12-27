// The Section Analysis as views draw and pick it (src/view/section.ts; upstream crates/engine/src/tests.rs `section_creases`
// and crates/engine/src/cmd/view_pick.rs `a_section_hides_what_it_cuts_away_from_a_pick` at
// 0b976da3bc2406ccde5b057f049805e1a13a8ab6): cut meshes, the faces that close them, their hatch, pictures and picks.

import { describe, expect, it } from "vitest";
import type { DisplayTessellation, Vec3 } from "../src/kernel/types.js";
import { cross, dot, len3, sub } from "../src/geom/vec3.js";
import type { SectionCut } from "../src/ops/section.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import type { Pushed, Snapshot } from "../src/runtime/protocol.js";
import { labelAnswer, pickPixels, pickRays } from "../src/view/answers.js";
import { turned } from "../src/view/cameras.js";
import { DEFAULT_CAMERA } from "../src/view/orbit.js";
import { screenFor } from "../src/view/project.js";
import { renderScene } from "../src/view/render.js";
import { sceneBounds, sceneOfSnapshot, type ViewScene } from "../src/view/scene.js";
import { capColour, cutMesh, HATCHES, hatchParts, sectionedScene, type CutBody, type SectionCap } from "../src/view/section.js";
import { pictureScene } from "../src/view/shown.js";
import { sceneAnswer, scenePayload } from "../src/view/scenePayload.js";
import { followPicks, holdPick, pickPart } from "../src/mcp/app/scene.js";
import { kernel, solver } from "./support.js";

type Params = Record<string, unknown>;

/** A design of its own, and calls on it as an agent makes them. */
function open() {
  const runtime = new CadRuntime(kernel, solver);
  let revision = 0;
  const run = (id: string, params: Params): void => {
    const r = runtime.handle({ kind: "apply", mutation: { call: { op: "execute", id, params }, intent: "Cut the part open", expectedRevision: revision } });
    if (r.kind !== "applied" || !r.ok) throw new Error(`${id}: ${JSON.stringify(r)}`);
    revision = r.revision;
  };
  const read = (id: string, params: Params): unknown => {
    const r = runtime.handle({ kind: "read", id, params });
    if (r.kind !== "read" || !r.ok) throw new Error(`${id}: ${JSON.stringify(r)}`);
    return r.value;
  };
  const snapshot = (): Snapshot => (runtime.handle({ kind: "snapshot" }) as { snapshot: Snapshot }).snapshot;
  return { run, read, snapshot, scene: () => sceneOfSnapshot(snapshot()) };
}
const cuts = (...list: [Vec3, Vec3][]): SectionCut[] => list.map(([origin, normal], i) => ({ id: i + 1, origin, normal }));
const areaOf = (m: Pick<SectionCap, "positions" | "indices">): number => {
  const at = (i: number): Vec3 => [m.positions[3 * i]!, m.positions[3 * i + 1]!, m.positions[3 * i + 2]!];
  let sum = 0;
  for (let k = 0; k < m.indices.length; k += 3) {
    const a = at(m.indices[k]!);
    sum += len3(cross(sub(at(m.indices[k + 1]!), a), sub(at(m.indices[k + 2]!), a))) / 2;
  }
  return sum;
};
/** The volume a closed mesh and its caps enclose (the divergence theorem). */
const volumeOf = (c: CutBody): number => {
  let six = 0;
  for (const m of [c.mesh, ...c.caps]) {
    const at = (i: number): Vec3 => [m.positions[3 * i]!, m.positions[3 * i + 1]!, m.positions[3 * i + 2]!];
    for (let k = 0; k < m.indices.length; k += 3) six += dot(at(m.indices[k]!), cross(at(m.indices[k + 1]!), at(m.indices[k + 2]!)));
  }
  return six / 6;
};
const meshOf = (s: ViewScene, body: string): DisplayTessellation => s.meshes.get(s.snapshot!.bodies.find((b) => b.name === body)!.meshId)!;
const near = (a: number, b: number, tol: number) => expect(Math.abs(a - b), `${a} against ${b}`).toBeLessThanOrEqual(tol);

describe("a mesh cut by a section", () => {
  const box = () => {
    const d = open();
    d.run("solid.box", { length: 40, width: 30, height: 20, name: "Box" });
    return { ...d, mesh: meshOf(d.scene(), "Box") };
  };

  it("keeps what every plane keeps, closed by faces that enclose the volume left", () => {
    const { mesh, scene } = box();
    const { min, max } = sceneBounds(scene())!;
    const mid = min.map((v, i) => (v + max[i]!) / 2) as unknown as Vec3;
    const one = cutMesh(mesh, cuts([mid, [0, 0, 1]]), true);
    expect(one.caps).toHaveLength(1);
    near(areaOf(one.caps[0]!), 1200, 1e-2);
    near(volumeOf(one), 12000, 0.1);
    expect(one.lines.length / 6).toBeGreaterThanOrEqual(4);
    // The faces and edges keep their numbers, those cut away empty.
    expect([one.mesh.faces.length, one.mesh.edges.length]).toEqual([6, 12]);
    expect(one.mesh.faces.filter((f) => f.count === 0)).toHaveLength(1);
    expect(one.mesh.edges.filter((e) => e.count === 0)).toHaveLength(4);
    // Three planes keep an eighth, one askew half of it.
    near(volumeOf(cutMesh(mesh, cuts([mid, [0, 0, 1]], [mid, [0, 1, 0]], [mid, [1, 0, 0]]), true)), 3000, 0.05);
    const askew = Math.SQRT1_2;
    near(volumeOf(cutMesh(mesh, cuts([mid, [askew, askew, 0]]), true)), 12000, 0.1);
  });

  it("is the mesh itself where no plane reaches it, and nothing where one hides it whole", () => {
    const { mesh } = box();
    const past = cutMesh(mesh, cuts([[0, 0, 500], [0, 0, 1]]), true);
    expect(past.mesh).toBe(mesh);
    expect(past.caps).toEqual([]);
    const gone = cutMesh(mesh, cuts([[0, 0, -500], [0, 0, 1]]), true);
    expect([gone.mesh.indices.length, gone.mesh.lines.length, gone.caps.length]).toEqual([0, 0, 0]);
  });

  it("cuts close to a face whatever point far along the plane gives it", () => {
    const { mesh, scene } = box(), { max } = sceneBounds(scene())!;
    for (const x of [0, 1e6]) {
      const one = cutMesh(mesh, cuts([[x, 0, max[2] - 0.3], [0, 0, 1]]), true);
      expect(one.caps).toHaveLength(1);
      near(volumeOf(one), 24000 - 0.3 * 1200, 0.1);
    }
  });

  it("cuts a thin part far off along the plane where the plane is", () => {
    const d = open();
    d.run("solid.box", { length: 10, width: 10, height: 0.1, corner: [1e5, 0, 0], name: "Shim" });
    d.run("inspect.section", { plane: "XY", at: 0.05 });
    const s = d.scene(), hit = pickRays([{ origin: [1e5 + 5, 5, 20], dir: [0, 0, -1] }], s, sceneBounds(s))[0]!;
    expect(hit.section_cap).toBe(true);
    near(hit.point[2], 0.05, 1e-6);
  });

  it("ends a line in the plane and never past it, whichever side of the rounding its kept end lies", () => {
    const d = open();
    d.run("solid.box", { length: 10, width: 10, height: 10, corner: [0, 0, 0], name: "Cube" });
    // The bottom lies a hair on the hidden side: nothing is left, and no edge reaches out of where the cube was.
    const { mesh } = cutMesh(meshOf(d.scene(), "Cube"), cuts([[0, 0, -0.000005], [1e-7, 0, 1]]), true);
    for (let i = 0; i < mesh.lines.length; i++) expect(mesh.lines[i]!).toBeGreaterThan(-0.001), expect(mesh.lines[i]!).toBeLessThan(10.001);
    const s = d.scene(), cut = pictureScene(s, { section: { plane: { origin: [0, 0, -0.000005], normal: [1e-7, 0, 1] } } as never });
    expect(pickRays([{ origin: [-20, 0, 20], dir: [0, 0, -1] }], cut, sceneBounds(s))[0]).toBeNull();
  });

  it("closes nothing on a face it only touches, and shows the cut of a face it hides", () => {
    const { mesh, scene } = box();
    const { min, max } = sceneBounds(scene())!;
    // On the top, hiding what is above: the whole box, its own top.
    const above = cutMesh(mesh, cuts([[0, 0, max[2]], [0, 0, 1]]), true);
    near(volumeOf(above), 24000, 0.1);
    expect(above.caps).toEqual([]);
    // On the top, hiding what is below: nothing is left, its top face neither.
    const below = cutMesh(mesh, cuts([[0, 0, max[2]], [0, 0, -1]]), true);
    expect(below.mesh.indices.length + below.caps.reduce((n, c) => n + c.indices.length, 0)).toBe(0);
    near(volumeOf(cutMesh(mesh, cuts([[0, 0, min[2]], [0, 0, -1]]), true)), 24000, 0.1);
    // At the height of a step, either way: the block beside the step is cut, the step itself is not.
    const d = open();
    d.run("solid.box", { length: 40, width: 30, height: 20, corner: [0, 0, 0], name: "Step" });
    d.run("solid.box", { length: 10, width: 30, height: 15, corner: [0, 0, 20], operation: "join" });
    const step = meshOf(d.scene(), "Step");
    for (const [normal, volume] of [[[0, 0, 1], 24000], [[0, 0, -1], 4500]] as [Vec3, number][]) {
      const cut = cutMesh(step, cuts([[0, 0, 20], normal]), true);
      near(volumeOf(cut), volume, 0.1);
      near(areaOf(cut.caps[0]!), 300, 1e-2);
    }
  });

  it("leaves a surface body's face on the plane, which no cut face replaces", () => {
    // A floor on z = 0 that faces down, and a wall up from its edge.
    const at = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [0, 0, 10], [10, 0, 10]].flat();
    const mesh = { ...box().mesh, positions: new Float32Array(at), normals: new Float32Array(at.length), indices: new Uint32Array([0, 2, 1, 0, 3, 2, 0, 1, 5, 0, 5, 4]), faces: [{ start: 0, count: 6, center: [5, 5, 0] }, { start: 6, count: 6, center: [5, 0, 5] }], lines: new Float32Array(), edges: [] } as DisplayTessellation;
    expect(cutMesh(mesh, cuts([[0, 0, 0], [0, 0, 1]]), false).mesh.faces.map((f) => f.count)).toEqual([6, 0]);
  });

  it("draws the line where two cuts meet, as far as the others keep it", () => {
    const d = open();
    d.run("solid.box", { length: 40, width: 30, height: 20, name: "Box" });
    const mesh = meshOf(d.scene(), "Box"), { min } = sceneBounds(d.scene())!;
    const at = (x: number, y: number, z: number): Vec3 => [min[0] + x, min[1] + y, min[2] + z];
    /** How long the lines are that lie on both of the first two planes. */
    const crease = (list: SectionCut[]) => {
      const L = cutMesh(mesh, list, true).lines;
      const on = (p: Vec3) => list.slice(0, 2).every((c) => Math.abs(dot(c.normal, sub(p, c.origin))) < 1e-3);
      let sum = 0;
      for (let i = 0; i < L.length; i += 6) {
        const p: Vec3 = [L[i]!, L[i + 1]!, L[i + 2]!], q: Vec3 = [L[i + 3]!, L[i + 4]!, L[i + 5]!];
        if (on(p) && on(q)) sum += len3(sub(p, q));
      }
      return sum;
    };
    near(crease(cuts([at(0, 15, 0), [0, -1, 0]], [at(20, 0, 0), [1, 0, 0]])), 20, 1e-3);
    near(crease(cuts([at(0, 15, 0), [0, -1, 0]], [at(20, 0, 0), [1, 0, 0]], [at(0, 0, 12), [0, 0, 1]])), 12, 1e-3);
    // Planes that cross outside the body meet nowhere on it.
    expect(crease(cuts([at(0, 15, 0), [0, -1, 0]], [at(60, 0, 0), [1, 0, 0]]))).toBe(0);
  });

  it("closes round and hollow bodies to the area inspect.section.measure gives", () => {
    const d = open();
    d.run("solid.cylinder", { radius: 20, height: 30, name: "Tube" });
    d.run("solid.cylinder", { radius: 12, height: 30, name: "Bore" });
    d.run("solid.combine", { target: "Tube", tools: ["Bore"], operation: "cut" });
    d.run("solid.sphere", { radius: 9, center: [60, 0, 10], name: "Ball" });
    const s = d.scene();
    for (const [plane, list] of [
      [{ origin: [0, 0, 10], normal: [0, 0, 1] }, cuts([[0, 0, 10], [0, 0, 1]])],
      [{ origin: [0, 0, 10], normal: [0, 1, 0] }, cuts([[0, 0, 10], [0, 1, 0]])],
      [{ origin: [3, 0, 10], normal: [0.6, 0, 0.8] }, cuts([[3, 0, 10], [0.6, 0, 0.8]])],
    ] as const) {
      const measured = d.read("inspect.section.measure", { plane }) as { bodies: { body: string; area_mm2: number }[] };
      for (const { body, area_mm2: area } of measured.bodies) {
        const cut = cutMesh(meshOf(s, body), list, true);
        near(cut.caps.reduce((n, c) => n + areaOf(c), 0), area, area * 0.03);
      }
    }
  });
});

describe("the hatch of the parts on a cut", () => {
  const square = (x: number, y: number, size = 10): [Vec3, Vec3][] => {
    const p: Vec3[] = [[x, y, 0], [x + size, y, 0], [x + size, y + size, 0], [x, y + size, 0]];
    return p.map((a, i) => [a, p[(i + 1) % 4]!]);
  };
  it("differs between parts that touch, and stays a part's own as the others change", () => {
    const names = ["Plate", "Bracket", "Pin", "Shaft", "Cover"];
    const row = hatchParts(names.map((name, i) => ({ name, outline: square(10 * i, 0) })), [0, 0, 1]);
    for (let i = 1; i < row.length; i++) expect(row[i], `${names[i]} beside ${names[i - 1]}`).not.toBe(row[i - 1]);
    expect(row.every((h) => h >= 0 && h < HATCHES)).toBe(true);
    // Apart, each has the hatch its name picks, wherever it stands in the list.
    const apart = hatchParts(names.map((name, i) => ({ name, outline: square(100 * i, 0) })), [0, 0, 1]);
    const back = hatchParts([...names].reverse().map((name, i) => ({ name, outline: square(100 * i, 0) })), [0, 0, 1]);
    expect(back.reverse()).toEqual(apart);
  });
  it("tells a part inside another's material apart", () => {
    for (const name of ["A", "B", "C", "D", "E", "F", "G", "H"]) {
      const [outer, inner] = hatchParts([{ name: "Block", outline: square(0, 0, 100) }, { name, outline: square(40, 40) }], [0, 0, 1]);
      expect(inner).not.toBe(outer);
    }
  });
});

describe("a picture of a section", () => {
  const W = 480, H = 300;
  const shot = (s: ViewScene, view: "iso" | "top" | "front", ids: "bodies" | "faces" | null = null) => {
    const c = turned(DEFAULT_CAMERA, view, W / H, sceneBounds(s)), pic = renderScene(s, c, W, H, ids);
    const pixel = (x: number, y: number) => [...pic.img.data.subarray(4 * (y * W + x), 4 * (y * W + x) + 3)];
    return { ...pic, c, pixel, screen: screenFor(c, W, H) };
  };
  const cube = () => {
    const d = open();
    d.run("solid.box", { length: 10, width: 10, height: 10, name: "Cube" });
    return d;
  };

  it("shows the cut face hatched, and plain with the hatch off", () => {
    const d = cube();
    const { min, max } = sceneBounds(d.scene())!, mid = (min[2] + max[2]) / 2;
    const whole = shot(d.scene(), "top").pixel(W / 2, H / 2);
    d.run("inspect.section", { plane: "XY", at: mid });
    const s = d.scene(), cut = shot(s, "top");
    const hatch = [...sectionedScene(s).section!.hatches.values()][0]!, body = [0xaa, 0xae, 0xb5] as const;
    const colour = capColour(body, hatch), seen = new Map<string, number>();
    for (let y = H / 2 - 20; y < H / 2 + 20; y++) for (let x = W / 2 - 20; x < W / 2 + 20; x++) {
      const p = cut.pixel(x, y), k = p.every((v, i) => Math.abs(v - colour[i]!) <= 1) ? "between" : p.every((v, i) => Math.abs(v - colour[i]! * 0.6) <= 1) ? "line" : "mixed";
      seen.set(k, (seen.get(k) ?? 0) + 1);
    }
    expect(seen.get("between")).toBeGreaterThan(700);
    expect(seen.get("line")).toBeGreaterThan(50);
    d.run("inspect.section", { plane: "XY", at: mid, hatch: false });
    expect(shot(d.scene(), "top").pixel(W / 2, H / 2)).toEqual([...body]);
    d.run("inspect.section", { clear: true });
    expect(shot(d.scene(), "top").pixel(W / 2, H / 2)).toEqual(whole);
  });

  it("cuts one picture alone, and picks in it what it shows", () => {
    const d = cube();
    d.run("inspect.section", { plane: "XY", at: 2 });
    const s = d.scene();
    const without = pictureScene(s, { section: false }), other = pictureScene(s, { section: { plane: "XZ", at: 0 } as never });
    expect(sectionedScene(without)).toBe(without);
    expect(sectionedScene(other).section!.state.planes[0]!.normal).toEqual([0, 1, 0]);
    expect(sectionedScene(s).section!.state.planes[0]!.normal).toEqual([0, 0, 1]);
    d.run("inspect.section.save", { name: "Middle" });
    d.run("inspect.section", { clear: true });
    expect(sectionedScene(pictureScene(d.scene(), { section: "Middle" })).section!.state.planes).toHaveLength(1);
    expect(() => pictureScene(d.scene(), { section: "None" })).toThrow("no saved section `None`");
    expect(() => pictureScene(d.scene(), { section: { plane: "XQ" } as never })).toThrow("`plane` must be XY, XZ, YZ");
    // A pick in a picture whose saved section is gone since meets the design as it is.
    expect(sectionedScene(pictureScene(d.scene(), { section: "None" }, true)).section).toBeUndefined();
  });

  it("names a construction plane as inspect.section does", () => {
    const d = cube(), ids: string[] = [];
    for (const [name, offset] of [["First", 3], ["Second", 4]] as const) {
      d.run("component.create", { name });
      d.run("component.activate", { component: d.snapshot().state.components!.at(-1)!.id });
      d.run("construct.plane.offset", { base: "XY", offset, name: "Mid" });
      ids.push(d.snapshot().planes!.at(-1)!.id);
    }
    const at = (plane: string) => sectionedScene(pictureScene(d.scene(), { section: { plane } as never })).section!.state.planes[0]!.origin[2];
    expect(at("Mid")).toBe(4);
    d.run("component.activate", { component: "root" });
    expect(() => at("Mid")).toThrow(`several construction planes are called \`Mid\` (ids ${ids.join(", ")})`);
    expect(ids.map(at)).toEqual([3, 4]);
  });

  it("hides what it cuts away from a pick, whose cut face is no face of the body", () => {
    const d = cube();
    const { min, max } = sceneBounds(d.scene())!, mid = (min[2] + max[2]) / 2, cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2;
    const down = { origin: [cx, cy, 50] as Vec3, dir: [0, 0, -1] as Vec3 };
    const pick = () => pickRays([down], d.scene(), sceneBounds(d.scene()))[0]!;
    d.run("inspect.section", { plane: { origin: [0, 0, mid], normal: [0, 0, 1] } });
    const cap = pick();
    expect([cap.body, cap.face, cap.section_cap, cap.section_plane]).toEqual(["Cube", null, true, 1]);
    expect(cap).not.toHaveProperty("face_ref");
    near(cap.point[2], mid, 1e-5);
    expect(cap.normal).toEqual([0, 0, 1]);
    near(cap.depth, 50 - mid, 1e-5);
    // A corner cut away is not picked through the air it was in.
    expect(pickRays([{ origin: [min[0], min[1] - 50, min[2]], dir: [0, 1, 0] }], d.scene(), sceneBounds(d.scene()))[0]?.vertex).not.toBe(undefined);
    expect(pickRays([{ origin: [min[0], min[1] - 50, max[2]], dir: [0, 1, 0] }], d.scene(), sceneBounds(d.scene()))[0]?.vertex).toBe(undefined);
    d.run("inspect.section", { plane: { origin: [0, 0, mid], normal: [0, 0, 1] }, flip: true });
    const top = pick();
    expect([typeof top.face, top.section_cap]).toEqual(["number", undefined]);
    near(top.point[2], max[2], 1e-5);
    // With the opposed plane added, nothing of the cube is kept there.
    d.run("inspect.section", { plane: { origin: [0, 0, mid - 1], normal: [0, 0, 1] }, add: true });
    expect(pick()).toBeNull();
  });

  it("covers what is behind the cut face of a faded body, which is drawn solid", () => {
    const d = open();
    d.run("solid.box", { length: 10, width: 10, height: 10, corner: [0, 0, 0], name: "Front" });
    d.run("solid.box", { length: 4, width: 4, height: 2, corner: [3, 3, -4], name: "Back" });
    const seen = () => {
      const s = pictureScene(d.scene(), { opacity: [{ bodies: ["Front"], paths: [], percent: 25 }] } as never);
      return new Set(shot(s, "top", "bodies").pixels!.map((p) => p.body));
    };
    expect(seen()).toEqual(new Set(["Front", "Back"]));
    d.run("inspect.section", { plane: "XY", at: 5 });
    expect(seen()).toEqual(new Set(["Front"]));
  });

  it("labels the bodies and faces left in sight", () => {
    const d = cube();
    d.run("solid.box", { length: 4, width: 4, height: 4, center: [40, 0, 40], name: "High" });
    d.run("inspect.section", { plane: "XY", at: 20 });
    const s = d.scene(), pic = shot(s, "iso", "bodies");
    const answer = labelAnswer("bodies", s, pic.pixels, pic.screen, () => true);
    expect(answer.labelled.map((l) => l.body)).toEqual(["Cube"]);
    expect(answer.hidden).toEqual([{ body: "High", why: "cut away by the section" }]);
    const [x, y] = answer.labelled[0]!.pixel;
    expect(pickPixels([[x, y]], pic.screen, s, sceneBounds(s))[0]!.body).toBe("Cube");
  });
});

describe("the Slice of the sketch being edited", () => {
  // Upstream's a_sketch_slice_cuts_at_the_sketch_while_a_section_is_on, on its part.
  it("cuts at the sketch's plane while the sketch is open, in place of the section on show", () => {
    const d = open();
    d.run("solid.box", { length: 40, width: 30, height: 20, corner: [0, 0, 0], name: "Box" });
    d.run("construct.plane.offset", { base: "XY", offset: 10, name: "Mid" });
    d.run("inspect.section", { plane: "XZ", offset: 15, hatch: false });
    d.run("sketch.create", { plane: "Mid" });
    const drawn = () => sectionedScene(d.scene()).section!.state;
    expect(drawn()).toMatchObject({ hatch: false, planes: [{ normal: [0, 1, 0] }] });
    const before = sceneAnswer(d.scene(), null, null, "headless");
    d.run("sketch.options", { slice: true });
    expect(drawn()).toEqual({ planes: [{ id: 0, origin: [0, 0, 10], normal: [0, 0, 1], hidden: false }], hatch: true, folder: null });
    expect(d.read("sketch.inspect", {})).toMatchObject({ options: { slice: true, grid: true, sketch_3d: false } });
    // The section on show is the session's still, and the sketch says nothing of it.
    expect(d.snapshot().state.section!.planes).toHaveLength(1);
    // Everyone who draws the design draws it so: a pick meets the cut, and the 3D view in a chat asks for the scene anew.
    const down = { origin: [20, 15, 50] as Vec3, dir: [0, 0, -1] as Vec3 };
    const hit = pickRays([down], d.scene(), sceneBounds(d.scene()))[0]!;
    expect([hit.section_cap, hit.section_plane]).toEqual([true, 0]);
    near(hit.point[2], 10, 1e-5);
    expect(sceneAnswer(d.scene(), null, null, "headless").key).not.toBe(before.key);
    // One picture's own section, and none, come before it.
    expect(sectionedScene(pictureScene(d.scene(), { section: false })).section).toBeUndefined();
    expect(sectionedScene(pictureScene(d.scene(), { section: { plane: "YZ", at: 5 } as never })).section!.state.planes[0]!.normal).toEqual([1, 0, 0]);
    d.run("sketch.options", { slice: false });
    expect(drawn().planes[0]!.normal).toEqual([0, 1, 0]);
    d.run("sketch.options", { slice: true });
    d.run("sketch.line", { points: [[5, 5], [15, 5]] });
    d.run("sketch.finish", {});
    expect(drawn().planes[0]!.normal).toEqual([0, 1, 0]);
  });
});

describe("other clients of a design", () => {
  // The section on show is no revision, so a client that watched only those would go on showing the old cut.
  it("are told when the section on show changes, which no revision says", () => {
    const rt = new CadRuntime(kernel, solver), pushes: Pushed[] = [];
    rt.connect((p) => pushes.push(p));
    const agent = rt.connect();
    let revision = 0;
    const run = (id: string, params: Params) => {
      const r = rt.handle({ kind: "apply", mutation: { call: { op: "execute", id, params }, intent: "Cut the part open", expectedRevision: revision } }, agent);
      if (r.kind !== "applied" || !r.ok) throw new Error(JSON.stringify(r));
      revision = r.revision;
      return pushes.splice(0);
    };
    run("solid.box", { length: 10, width: 10, height: 10, name: "Cube" });
    const designed = revision;
    const [first, ...more] = run("inspect.section", { plane: "XY", at: 5 });
    expect(more).toEqual([]);
    expect(first).toMatchObject({ kind: "revision", revision: designed });
    const [second] = run("inspect.section", { clear: true });
    expect(second).toMatchObject({ kind: "revision", revision: designed });
    expect(second).not.toEqual(first);
  });
});

describe("the live 3D view's data", () => {
  const cutAt = (at: number) => ["inspect.section", { plane: "XY", at }] as const;

  it("is cut with the section, closed by its caps, and asked for again when the section changes", () => {
    const d = open();
    d.run("solid.box", { length: 40, width: 30, height: 20, corner: [0, 0, 0], name: "Box" });
    const whole = sceneAnswer(d.scene(), null, null, "headless");
    d.run(...cutAt(12));
    const cut = sceneAnswer(d.scene(), null, whole.key, "headless"), box = cut.scene!.bodies[0]!;
    expect(box.section).toMatchObject({ hatch: expect.any(Number), caps: [{ plane: 1, normal: [0, 0, 1] }] });
    // Every face, edge and corner keeps its number; the top's four corners say that they are cut away.
    expect([box.faces.length, box.edges.length]).toEqual([6, 12]);
    expect(box.vertices.map((v) => [v.point[2], v.cut ?? false])).toEqual(whole.scene!.bodies[0]!.vertices.map((v) => [v.point[2], v.point[2] === 20]));
    // The view keeps the frame of the whole design.
    expect(cut.scene!.bounds).toEqual(whole.scene!.bounds);
    expect(sceneAnswer(d.scene(), null, cut.key, "headless").scene).toBeNull();
    d.run("inspect.section", { plane: "XY", at: 12, hatch: false });
    const plain = sceneAnswer(d.scene(), null, cut.key, "headless");
    expect(plain.scene!.bodies[0]!.section!.hatch).toBeNull();
    d.run("inspect.section", { clear: true });
    expect(scenePayload(d.scene()).bodies[0]!.section).toBeUndefined();
  });

  it("keeps what the user picked in it while the section comes, moves and goes", () => {
    const d = open();
    d.run("solid.box", { length: 40, width: 30, height: 20, corner: [0, 0, 0], name: "Box" });
    const whole = scenePayload(d.scene()), held = [holdPick(pickPart(whole.bodies[0]!, "face", 2), whole)];
    for (const at of [12, 5]) {
      d.run(...cutAt(at));
      expect(followPicks(held, scenePayload(d.scene())).map((h) => h.now)).toEqual([[held[0]!.pick]]);
    }
  });

  it("counts the cut faces in what fits in one answer", () => {
    const d = open();
    d.run("solid.sphere", { radius: 20, center: [0, 0, 0], name: "Ball" });
    d.run(...cutAt(1));
    const all = scenePayload(d.scene()), size = JSON.stringify(all).length, caps = JSON.stringify(all.bodies[0]!.section).length;
    expect(caps).toBeGreaterThan(1000);
    expect(scenePayload(d.scene(), size + 500).bodies).toHaveLength(1);
    expect(scenePayload(d.scene(), size - caps).omitted).toEqual(["Ball"]);
  });
});
