// The tab's view endpoint (src/ui/agent/view.ts, docs/plans/2026-12-18-agent-views.md steps V2 and V3) and the view
// core it answers through (src/view/), the parts that need no WebGL: cameras in the view tools' terms (degrees, fov 0
// for parallel) and back, the standard views fitted to what is drawn, a camera per MCP session that never moves the
// user's, refs, picks, labels and where a change's bodies lie for the user.

import { afterEach, describe, expect, it, vi } from "vitest";
import { selectionNow } from "../src/ui/agent/selection.js";
import { tabViewEndpoint } from "../src/ui/agent/view.js";
import { AgentCameras, destination, orbitCamera, turned, viewCamera } from "../src/view/cameras.js";
import { refsBounds, resolveRef } from "../src/view/refs.js";
import { pickRay } from "../src/view/pick.js";
import { screenFor, type Ray } from "../src/view/project.js";
import type { ViewScene } from "../src/view/scene.js";
import { labelledSketches, labelTable, pixelCandidates, sketchCandidates, type LabelCandidate } from "../src/view/labels.js";
import { changedBodies, userViewOf } from "../src/ui/agent/userView.js";
import { useAgentMarks } from "../src/ui/agent/marks.js";
import { setComputeSettings } from "../src/ui/compute.js";
import { useStore } from "../src/ui/store.js";
import { ViewRefused } from "../src/mcp/view.js";
import { back, camera, DEFAULT_CAMERA, HOME } from "../src/ui/viewport/camera.js";
import { view } from "../src/ui/viewport/view.js";

afterEach(() => {
  camera.set(DEFAULT_CAMERA);
  view.bounds = null;
});

const near = (a: readonly number[], b: readonly number[], tol = 1e-9) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, -Math.log10(tol)));

describe("the agent's camera", () => {
  it("is given in degrees, parallel as fov 0 (left out), and read back the same", () => {
    const v = viewCamera({ target: [1, 2, 3], yaw: HOME.yaw, pitch: HOME.pitch, distance: 200, perspective: false });
    expect(v).toEqual({ target: [1, 2, 3], yaw: -45, pitch: 35.2644, distance: 200 });
    const p = orbitCamera({ target: [0, 0, 0], yaw: 30, pitch: 20, roll: 10, distance: 150, fov: 34.3775 });
    expect(p.perspective).toBe(true);
    expect(p.fov!).toBeCloseTo(0.6, 4);
    expect(p.roll!).toBeCloseTo(Math.PI / 18, 9);
    expect(viewCamera(p)).toEqual({ target: [0, 0, 0], yaw: 30, pitch: 20, roll: 10, distance: 150, fov: 34.3775 });
  });

  it("stays off the poles, as the viewport's does", () => {
    expect(orbitCamera({ target: [0, 0, 0], yaw: 0, pitch: 90, distance: 10 }).pitch).toBeLessThan(Math.PI / 2);
    expect(orbitCamera({ target: [0, 0, 0], yaw: 0, pitch: -120, distance: 10 }).pitch).toBeGreaterThan(-Math.PI / 2);
  });

  it("turns to a standard view and frames what is drawn", () => {
    view.bounds = { min: [-10, -10, 0], max: [10, 10, 5] };
    const top = turned(DEFAULT_CAMERA, "top", 1.6, view.bounds);
    near(back(top), [0, 0, 1], 1e-3);
    near(top.target, [0, 0, 2.5]);
    expect(top.distance).toBeLessThan(DEFAULT_CAMERA.distance);
    const front = turned(DEFAULT_CAMERA, "front", 1.6, view.bounds);
    near(back(front), [0, -1, 0]);
    const iso = turned({ ...DEFAULT_CAMERA, yaw: 1, pitch: 0.2 }, "iso", 1.6, view.bounds);
    expect(iso.yaw).toBeCloseTo(HOME.yaw, 9);
    // fit keeps the direction and frames.
    const fitted = turned({ ...DEFAULT_CAMERA, yaw: 1, pitch: 0.2 }, "fit", 1.6, view.bounds);
    expect([fitted.yaw, fitted.pitch]).toEqual([1, 0.2]);
    near(fitted.target, [0, 0, 2.5]);
  });

  it("is kept per session, starts where the user's is, and never moves the user's", () => {
    const cams = new AgentCameras(() => camera.get());
    const user = { ...DEFAULT_CAMERA, yaw: 0.3 };
    camera.set(user);
    expect(cams.get("a")).toEqual(camera.get());
    expect(cams.has("a")).toBe(false);
    cams.set("a", { ...user, yaw: 2 });
    expect(cams.get("a").yaw).toBe(2);
    expect(cams.get("b").yaw).toBe(0.3);
    expect(cams.get(null).yaw).toBe(0.3);
    expect(camera.get().yaw).toBe(0.3);
  });

  it("keeps the cameras of the latest 32 sessions", () => {
    const cams = new AgentCameras(() => camera.get());
    for (let i = 0; i < 40; i++) cams.set(`s${i}`, { ...DEFAULT_CAMERA, yaw: i });
    expect(cams.has("s7")).toBe(false);
    expect(cams.has("s8")).toBe(true);
    expect(cams.get("s39").yaw).toBe(39);
  });
});

describe("the selection as an agent reads it", () => {
  // A store with a plate, an open sketch with a line and a point, and a fillet dialog: only the fields read.
  const store = (selection: unknown[]) =>
    ({
      selection,
      hiddenBodies: new Set(["Pin"]),
      dialog: { kind: "fillet" },
      snapshot: {
        state: { activeSketch: "s9", bodies: [{ name: "Plate", measures: { volume_mm3: 14400, bbox: { min: [0, 0, 0], max: [40, 30, 12] } } }] },
        bodies: [{ name: "Plate", faces: [{ ref: { step: "s4", role: "top" }, label: "Plate · face 0" }], edges: [{ ref: null, label: "Plate · edge 0" }], vertices: [] }],
        steps: [{ stepId: "s4", command: "solid.extrude" }],
        sketches: [{ stepId: "s9", curves: [{ id: "l1", type: "line" }], constraints: [], points: [{ id: "p1", pos: [3, 4] }] }],
      },
    }) as never;

  it("gives faces and edges their stable reference, null where a step names none", () => {
    const a = selectionNow(store([{ kind: "face", body: "Plate", index: 0 }, { kind: "edge", body: "Plate", index: 0 }, { kind: "body", body: "Plate" }]));
    expect(a.count).toBe(3);
    expect(a.dialog).toBe("fillet");
    expect(a.items[0]).toEqual({ kind: "face", label: "Plate · face 0", body: "Plate", index: 0, ref: { step: "s4", role: "top" } });
    expect(a.items[1]).toMatchObject({ kind: "edge", ref: null });
    expect(a.items[2]).toMatchObject({ kind: "body", visible: true, volume_mm3: 14400 });
  });

  it("names sketch entities by their kind in the open sketch", () => {
    const a = selectionNow(store([{ kind: "skcurve", id: "l1" }, { kind: "skpoint", id: "p1" }, { kind: "skmid", id: "l1" }, { kind: "feature", step: "s4" }]));
    expect(a.items.map((i) => [i.kind, i.label])).toEqual([
      ["sketch_curve", "line l1"],
      ["sketch_point", "point p1"],
      ["sketch_midpoint", "midpoint of line l1"],
      ["feature", "solid.extrude s4"],
    ]);
    expect(a.items[1]).toMatchObject({ sketch: "s9", position: [3, 4] });
  });

  it("lists at most 64 items and counts the rest", () => {
    const a = selectionNow(store(Array.from({ length: 70 }, () => ({ kind: "body", body: "Plate" }))));
    expect([a.count, a.items.length]).toEqual([70, 64]);
  });
});

describe("the entities an agent names", () => {
  // A plate: its mesh one face (two triangles at z = 12) and one edge (along y = 0); its top face and front edge named.
  const store = () =>
    ({
      snapshot: {
        state: { bodies: [{ name: "Plate", measures: { bbox: { min: [0, 0, 0], max: [40, 30, 12] } } }] },
        bodies: [{ name: "Plate", maker: "s4", meshId: "m1", faces: [{ ref: { step: "s4", role: "top" }, label: "Plate · face 0" }], edges: [{ ref: { step: "s4", role: "top|side:l1" }, label: "Plate · edge 0" }], vertices: [{ ref: { step: "s4", role: "a|b|c" }, label: "corner", point: [40, 30, 12] }] }],
        sketches: [{ stepId: "s9", frame: { origin: [0, 0, 5], xDir: [1, 0, 0], yDir: [0, 1, 0] }, points: [{ id: "p1", pos: [-5, -5] }, { id: "p2", pos: [5, 5] }] }],
      },
      meshes: new Map([["m1", { positions: new Float32Array([10, 10, 12, 20, 10, 12, 20, 20, 12, 10, 20, 12]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]), faces: [{ start: 0, count: 6 }], lines: new Float32Array([0, 0, 12, 40, 0, 12]), edges: [{ start: 0, count: 2 }] }]]),
    }) as never;

  it("finds a body by name, a face, edge or corner by its reference, alone or under its kind, and a sketch", () => {
    const s = store();
    expect(resolveRef("Plate", s)).toEqual([{ kind: "body", body: "Plate" }]);
    expect(resolveRef({ step: "s4", role: "top" }, s)).toEqual([{ kind: "face", body: "Plate", index: 0 }]);
    expect(resolveRef({ edge: { step: "s4", role: "top|side:l1" } }, s)).toEqual([{ kind: "edge", body: "Plate", index: 0 }]);
    expect(resolveRef({ face: { step: "s4", role: "top|side:l1" } }, s)).toEqual([]);
    expect(resolveRef({ step: "s4", role: "a|b|c" }, s)).toEqual([{ kind: "vertex", body: "Plate", index: 0 }]);
    expect(resolveRef({ sketch: "s9" }, s)).toEqual([{ kind: "sketch", step: "s9" }]);
    // A curve or a point of it is none of the kinds this names: it is reported missing, not lit as the whole sketch.
    expect(resolveRef({ sketch: "s9", curve: "l1" }, s)).toEqual([]);
    expect(resolveRef({ sketch: "s9", point: "p1" }, s)).toEqual([]);
    expect(resolveRef({ step: "s4", role: "bottom" }, s)).toEqual([]);
  });

  it("names a face of a body placed twice once, from its first place", () => {
    const s = store() as { snapshot: { bodies: { name: string; placement?: number }[] } };
    s.snapshot.bodies.push({ ...s.snapshot.bodies[0]!, meshId: "m2", placement: 1 } as never);
    expect(resolveRef({ step: "s4", role: "top" }, s as never)).toEqual([{ kind: "face", body: "Plate", index: 0 }]);
    expect(resolveRef("Plate", s as never)).toEqual([{ kind: "body", body: "Plate" }]);
  });

  it("bounds what refs name from the meshes, and lists what it found nothing for", () => {
    const s = store();
    expect(refsBounds([{ step: "s4", role: "top" }], s, DEFAULT_CAMERA)).toEqual({ box: { min: [10, 10, 12], max: [20, 20, 12] }, found: 1, missing: [] });
    expect(refsBounds([{ sketch: "s9" }, "Nothing"], s, DEFAULT_CAMERA)).toEqual({ box: { min: [-5, -5, 5], max: [5, 5, 5] }, found: 1, missing: ["Nothing"] });
    expect(refsBounds(["Nothing"], s, DEFAULT_CAMERA).box).toBeNull();
  });
});

describe("moving a camera in the tab", () => {
  afterEach(() => {
    setComputeSettings({ agentMovesView: true });
    view.dragging = false;
    useStore.setState({ snapshot: null });
  });

  it("frames a fit of refs, and refuses one that names nothing", () => {
    useStore.setState({ snapshot: { state: { bodies: [{ name: "Plate", measures: { bbox: { min: [0, 0, 0], max: [40, 30, 12] } } }] }, bodies: [{ name: "Plate", faces: [], edges: [] }], sketches: [] } as never });
    const d = destination(DEFAULT_CAMERA, { fit: ["Plate", "Pin"] }, 1.6, useStore.getState(), null);
    near(d.camera.target, [20, 15, 6]);
    expect(d.framed).toEqual({ found: 1, missing: ["Pin"] });
    expect(() => destination(DEFAULT_CAMERA, { fit: ["Pin"] }, 1.6, useStore.getState(), null)).toThrow(ViewRefused);
  });

  it("moves the session's camera for target agent and leaves the user's where it is", async () => {
    const cameras = new AgentCameras(() => camera.get());
    const e = tabViewEndpoint({ cameras });
    const a = await e.move({ session: "s1", target: "agent", to: { view: "top" }, why: null });
    expect(a.camera.pitch).toBeCloseTo(90, 1);
    expect(cameras.get("s1").pitch).toBeCloseTo(Math.PI / 2, 3);
    expect(camera.get()).toEqual(DEFAULT_CAMERA);
  });

  it("moves the user's view animated and says why, unless the user forbids it or is moving it", async () => {
    const shown: string[] = [];
    const e = tabViewEndpoint({ onShow: (w) => shown.push(w) });
    const user = { session: null, target: "user", to: { view: "front" }, why: "showing the new boss" } as const;
    setComputeSettings({ agentMovesView: false });
    await expect(e.move(user)).rejects.toMatchObject({ code: "Disabled" });
    setComputeSettings({ agentMovesView: true });
    view.dragging = true;
    await expect(e.move(user)).rejects.toMatchObject({ code: "Busy" });
    view.dragging = false;
    const a = await e.move(user);
    expect(a.target).toBe("user");
    near(back(camera.goal()), [0, -1, 0]);
    expect(camera.get()).toEqual(DEFAULT_CAMERA); // still gliding there
    expect(shown).toEqual(["showing the new boss"]);
  });
});

describe("pointing in the tab", () => {
  // The plate of "the entities an agent names": one face, a square at z = 12 from 10 to 20; one edge along y = 0 at
  // z = 12; one corner at [40, 30, 12]. The pick slack is 2% of half the bounds' diagonal: 0.51 mm.
  const snapshot = {
    state: { bodies: [{ name: "Plate", measures: { bbox: { min: [0, 0, 0], max: [40, 30, 12] } } }] },
    bodies: [{ name: "Plate", maker: "s4", meshId: "m1", faces: [{ ref: { step: "s4", role: "top" }, label: "Plate · face 0" }], edges: [{ ref: { step: "s4", role: "top|side:l1" }, label: "Plate · edge 0" }], vertices: [{ ref: { step: "s4", role: "a|b|c" }, label: "corner", point: [40, 30, 12] }] }],
    sketches: [],
  };
  const meshes = new Map([["m1", { positions: new Float32Array([10, 10, 12, 20, 10, 12, 20, 20, 12, 10, 20, 12]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]), faces: [{ start: 0, count: 6 }], lines: new Float32Array([0, 0, 12, 40, 0, 12]), edges: [{ start: 0, count: 2 }] }]]);
  const down = (x: number, y: number): Ray => ({ origin: [x, y, 100], dir: [0, 0, -1] });
  const pick = (r: Ray) => pickRay(r, useStore.getState(), view.bounds);
  const before = useStore.getState();
  const setUp = () => {
    view.bounds = { min: [0, 0, 0], max: [40, 30, 12] };
    useStore.setState({ snapshot: snapshot as never, meshes: meshes as never, hiddenBodies: new Set() });
  };
  afterEach(() => {
    useStore.setState({ snapshot: before.snapshot, meshes: before.meshes, hiddenBodies: before.hiddenBodies });
    useAgentMarks.setState({ marks: null });
  });

  it("meets a face first, with its ref, normal toward the ray and depth", () => {
    setUp();
    const h = pick(down(15, 15))!;
    expect(h).toMatchObject({ body: "Plate", face: 0, face_ref: { step: "s4", role: "top" }, normal: [0, 0, 1] });
    near(h.point, [15, 15, 12], 1e-4);
    expect(h.depth).toBeCloseTo(88, 4);
    expect(h.edge).toBeUndefined();
  });

  it("meets an edge or a corner within the slack where no face is, and nothing beyond it", () => {
    setUp();
    expect(pick(down(30, 0.3))).toMatchObject({ body: "Plate", face: null, edge: 0, edge_ref: { step: "s4", role: "top|side:l1" }, point: [30, 0, 12] });
    expect(pick(down(39.8, 30.2))).toMatchObject({ face: null, vertex: 0, vertex_ref: { step: "s4", role: "a|b|c" }, point: [40, 30, 12] });
    expect(pick(down(30, 2))).toBeNull();
    useStore.setState({ hiddenBodies: new Set(["Plate"]) });
    expect(pick(down(15, 15))).toBeNull();
  });

  it("picks pixels of the session's last picture, or refuses before there is one", async () => {
    setUp();
    const cameras = new AgentCameras(() => camera.get());
    const e = tabViewEndpoint({ cameras });
    await expect(e.pick({ session: "s1", pixels: [[100, 100]], frame: "model" })).rejects.toMatchObject({ code: "Disabled" });
    cameras.shoot("s1", orbitCamera({ target: [15, 15, 12], yaw: 0, pitch: 90, distance: 100 }), 200, 200);
    const a = await e.pick({ session: "s1", pixels: [[100, 100], [0, 0]], frame: "model" });
    expect(a).toMatchObject({ frame: "model", width: 200, height: 200 });
    expect(a.hits[0]).toMatchObject({ body: "Plate", face: 0 });
    near(a.hits[0]!.point, [15, 15, 12], 1e-3);
    expect(a.hits[1]).toBeNull();
    // A picture that left the plate out has nothing to pick there.
    cameras.shoot("s1", orbitCamera({ target: [15, 15, 12], yaw: 0, pitch: 90, distance: 100 }), 200, 200, { hide: { names: ["Plate"], paths: [] } });
    expect((await e.pick({ session: "s1", pixels: [[100, 100]], frame: "model" })).hits).toEqual([null]);
    const rays = await e.pick({ session: null, rays: [{ origin: [15, 15, 100], dir: [0, 0, -5] }] });
    expect(rays.hits[0]).toMatchObject({ face: 0 });
    expect(rays.hits[0]!.depth).toBeCloseTo(88, 4);
  });

  // Value: protects=a pick (or picture, or fit) right after the agent's change sees that change; fails_when=the tab
  // answers from the store as it is, before the pushed revision lands, and misses the body just made; why_new=the V0-V4
  // ship review's staleness item (V5); seam=the tab endpoint over the real store; no_claim=the picture's pixels (WebGL).
  it("waits for the revision the agent's change made before it picks", async () => {
    setUp();
    const at = (revision: number, bodies: boolean) => ({ ...snapshot, state: { ...snapshot.state, revision, ...(bodies ? {} : { bodies: [] }) }, bodies: bodies ? snapshot.bodies : [] });
    useStore.setState({ snapshot: at(3, false) as never });
    const e = tabViewEndpoint();
    const ray = { origin: [15, 15, 100] as const, dir: [0, 0, -1] as const };
    // No revision asked: the store as it is, without the plate.
    expect((await e.pick({ session: null, rays: [ray] })).hits[0]).toBeNull();
    const asked = e.pick({ session: null, rays: [ray], revision: 4 });
    setTimeout(() => useStore.setState({ snapshot: at(4, true) as never }), 20);
    expect((await asked).hits[0]).toMatchObject({ body: "Plate", face: 0 });
  });

  it("waits for that revision too before it lights entities or answers the live view's scene", async () => {
    setUp();
    const at = (revision: number, bodies: boolean) => ({ ...snapshot, state: { ...snapshot.state, revision, ...(bodies ? {} : { bodies: [] }) }, bodies: bodies ? snapshot.bodies : [] });
    const e = tabViewEndpoint();
    for (const ask of [() => e.highlight(["Plate"], null, 4).then((a) => a.lit), () => e.scene!(null, 4).then((a) => a.revision - 3)]) {
      useStore.setState({ snapshot: at(3, false) as never });
      const asked = ask();
      setTimeout(() => useStore.setState({ snapshot: at(4, true) as never }), 20);
      expect(await asked).toBe(1);
    }
  });

  it("refuses to light entities while the tab stays behind that revision, and answers the scene it shows by its own", async () => {
    setUp();
    const at = (revision: number) => ({ ...snapshot, state: { ...snapshot.state, revision } });
    const e = tabViewEndpoint();
    useStore.setState({ snapshot: at(3) as never });
    vi.useFakeTimers();
    try {
      // Another body than the plate, which the change at revision 4 made: not missing, only not there yet.
      const lit = expect(e.highlight(["Lid"], null, 4)).rejects.toMatchObject({ code: "Busy", recovery: "call again in a moment" });
      await vi.advanceTimersByTimeAsync(3000);
      await lit;
      expect(useAgentMarks.getState().marks).toBeNull();
      const scene = e.scene!(null, 4);
      await vi.advanceTimersByTimeAsync(3000);
      expect((await scene).revision).toBe(3);
      // To clear the marks needs no design.
      expect(await e.highlight(null, null, 4)).toEqual({ lit: 0, missing: [] });
      // A replay shows earlier revisions until it ends: what it shows now is lit.
      useStore.setState({ replay: { at: 1 } as never });
      const inReplay = e.highlight(["Plate"], null, 4);
      await vi.advanceTimersByTimeAsync(3000);
      // The agent is told which design they were looked up in, and that what it lacks may be there after the replay.
      expect(await inReplay).toEqual({ lit: 1, missing: [], replaying: true });
      const notYet = expect(e.highlight(["Lid"], null, 4)).rejects.toMatchObject({ code: "Busy", message: expect.stringMatching(/plays a replay/) as string, recovery: "call again when the replay has ended" });
      await vi.advanceTimersByTimeAsync(3000);
      await notYet;
    } finally {
      useStore.setState({ replay: null });
      vi.useRealTimers();
    }
  });

  it("lights nothing late: not after a newer call, nor in another design opened while it waited", async () => {
    setUp();
    const at = (revision: number, design: string) => useStore.setState({ snapshot: { ...snapshot, state: { ...snapshot.state, revision }, design } as never });
    const e = tabViewEndpoint();
    at(3, "a");
    const late = expect(e.highlight(["Plate"], "old", 4)).rejects.toMatchObject({ code: "Busy", message: expect.stringMatching(/newer view.highlight/) as string });
    expect(await e.highlight(null, null, 4)).toEqual({ lit: 0, missing: [] });
    at(4, "a");
    await late;
    expect(useAgentMarks.getState().marks).toBeNull();
    const elsewhere = expect(e.highlight(["Plate"], "of a", 5)).rejects.toMatchObject({ code: "Busy", message: expect.stringMatching(/another design/) as string });
    at(5, "b");
    await elsewhere;
    expect(useAgentMarks.getState().marks).toBeNull();
    expect(await e.highlight(["Plate"], "of b", 5)).toEqual({ lit: 1, missing: [] });
  });

  it("lights nothing in another design, whose steps may have the same ids", async () => {
    setUp();
    const e = tabViewEndpoint();
    const show = (design: string) => useStore.setState({ snapshot: { ...snapshot, state: { ...snapshot.state, revision: 3 }, design } as never });
    show("a");
    await e.highlight([{ step: "s4", role: "top" }], "this one");
    expect((await e.scene!(null)).marks?.found).toHaveLength(1);
    show("b");
    expect((await e.scene!(null)).marks).toBeNull();
    show("a");
    expect((await e.scene!(null)).marks?.found).toHaveLength(1);
  });

  it("says that the open design has changes its file does not hold, by its revision or a change outside the history", async () => {
    setUp();
    const doc = useStore.getState().doc;
    const at = (revision: number) => useStore.setState({ snapshot: { ...snapshot, state: { ...snapshot.state, revision } } as never });
    const e = tabViewEndpoint();
    const unsaved = async () => (await e.scene!(null)).unsaved;
    try {
      at(3);
      useStore.setState({ doc: { ...doc, savedRevision: 3, changed: false } });
      expect(await unsaved()).toBe(false);
      at(4);
      expect(await unsaved()).toBe(true);
      useStore.setState({ doc: { ...doc, savedRevision: 4, changed: false } });
      expect(await unsaved()).toBe(false);
      useStore.setState({ doc: { ...doc, savedRevision: 4, changed: true } });
      expect(await unsaved()).toBe(true);
    } finally {
      useStore.setState({ doc });
    }
  });

  it("says that a replay shows the scene, whose revision is an earlier one", async () => {
    setUp();
    useStore.setState({ snapshot: { ...snapshot, state: { ...snapshot.state, revision: 2 } } as never });
    const e = tabViewEndpoint();
    expect(await e.scene!(null)).not.toHaveProperty("replaying");
    useStore.setState({ replay: { docRevision: 9 } as never });
    expect(await e.scene!(null)).toMatchObject({ revision: 2, replaying: true });
    useStore.setState({ replay: null });
  });

  it("lights what the refs name and keeps the refs, a body by the step that made it, refuses refs that name nothing, and clears", async () => {
    setUp();
    const e = tabViewEndpoint();
    expect(await e.highlight(["Plate", { step: "s4", role: "top" }, "Pin"], "this one")).toEqual({ lit: 2, missing: ["Pin"] });
    expect(useAgentMarks.getState().marks).toEqual({ refs: [{ body: "Plate", maker: "s4" }, { step: "s4", role: "top" }], note: "this one" });
    await expect(e.highlight(["Pin"], null)).rejects.toMatchObject({ code: "UnresolvedReference" });
    expect(useAgentMarks.getState().marks?.note).toBe("this one");
    expect(await e.highlight(null, null)).toEqual({ lit: 0, missing: [] });
    expect(useAgentMarks.getState().marks).toBeNull();
  });
});

describe("a picture's labels", () => {
  const store = {
    snapshot: {
      state: { activeSketch: null },
      bodies: [{ name: "Plate", faces: [{ ref: { step: "s4", role: "top" } }, { ref: null }], edges: [{ ref: { step: "s4", role: "top|side:l1" } }] }],
      steps: [{ stepId: "s5", command: "solid.extrude", params: { sketch: "s2" } }],
      sketches: [
        { stepId: "s2", finished: true, frame: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] }, points: [], curves: [] },
        { stepId: "s9", finished: true, frame: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] }, points: [{ id: "l1.start", pos: [-10, 0] }, { id: "l1.end", pos: [10, 0] }, { id: "p1", pos: [0, 10] }], curves: [{ id: "l1", type: "line", start: "l1.start", end: "l1.end" }], constraints: [] },
      ],
    },
  } as never;

  // Numbered by body and index, not by size (V5): the tab and the software renderer count an entity's pixels a little
  // apart, and two faces of about one size would swap numbers between them.
  it("are written largest first, numbered F1, F2… by body and index, at most 60, with what had no room listed", () => {
    const c = (size: number, index: number): LabelCandidate => ({ entity: { kind: "face", body: "Plate", index, ref: null }, size, anchor: [index, 0] });
    const t = labelTable([c(10, 0), c(50, 1), c(30, 2)], (_tag, at) => at[0] !== 2); // face 2 finds no room: F3 is skipped
    expect(t.labelled.map((l) => [l.label, l.index])).toEqual([["F2", 1], ["F1", 0]]);
    expect(t.unlabelled).toEqual([{ kind: "face", body: "Plate", index: 2, ref: null }]);
    const many = labelTable(Array.from({ length: 65 }, (_, i) => c(100 - i, i)), () => true);
    expect([many.labelled.length, many.more, many.labelled.at(-1)!.label]).toEqual([60, 5, "F60"]);
  });

  it("name a face or edge by its ref, and leave out what shows too few pixels", () => {
    const faces = pixelCandidates("faces", [{ body: "Plate", index: 0, count: 400, anchor: [5, 5] }, { body: "Plate", index: 1, count: 11, anchor: [9, 9] }], store);
    expect(faces).toEqual([{ entity: { kind: "face", body: "Plate", index: 0, ref: { step: "s4", role: "top" } }, size: 400, anchor: [5, 5] }]);
    expect(pixelCandidates("edges", [{ body: "Plate", index: 0, count: 4, anchor: [1, 1] }], store)[0]!.entity.ref).toEqual({ step: "s4", role: "top|side:l1" });
    expect(pixelCandidates("bodies", [{ body: "Plate", count: 12, anchor: [1, 1] }], store)[0]).toMatchObject({ tag: "Plate", entity: { kind: "body", body: "Plate" } });
  });

  it("tag sketch curves at their middle and the points no curve holds, of the sketches drawn", () => {
    expect(labelledSketches(store).map((k) => k.stepId)).toEqual(["s9"]); // s2 is used up by the extrude
    const got = sketchCandidates(labelledSketches(store), screenFor(orbitCamera({ target: [0, 0, 0], yaw: 0, pitch: 90, distance: 100 }), 200, 200));
    expect(got.map((g) => [g.tag, g.entity.kind, g.entity.ref])).toEqual([
      ["l1", "sketch_curve", { sketch: "s9", id: "l1" }],
      ["p1", "sketch_point", { sketch: "s9", id: "p1" }],
    ]);
    near(got[0]!.anchor, [100, 100], 1);
    expect(got[1]!.anchor[1]).toBeLessThan(100); // +y is up the picture
  });
});

describe("where a change's bodies lie for the user", () => {
  // Two boxes seen from straight above: A (0..10 square, z 0..10) and B over it (z 20..30), and C far off at x 500.
  const box = (x0: number, y0: number, z0: number, size: number) => {
    const p: number[] = [], idx: number[] = [];
    const quad = (a: number[], b: number[], c: number[], d: number[]) => {
      const n = p.length / 3;
      p.push(...a, ...b, ...c, ...d);
      idx.push(n, n + 1, n + 2, n, n + 2, n + 3);
    };
    const [x1, y1, z1] = [x0 + size, y0 + size, z0 + size];
    quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]); // top
    quad([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]); // bottom
    return { positions: new Float32Array(p), indices: new Uint32Array(idx), faces: [{ start: 0, count: 12 }], lines: new Float32Array(), edges: [] };
  };
  const s = (hidden: string[] = []) =>
    ({
      hiddenBodies: new Set(hidden),
      snapshot: { bodies: [{ name: "A", meshId: "a", faces: [], edges: [] }, { name: "B", meshId: "b", faces: [], edges: [] }, { name: "C", meshId: "c", faces: [], edges: [] }] },
      meshes: new Map([["a", box(0, 0, 0, 10)], ["b", box(-5, -5, 20, 20)], ["c", box(500, 0, 0, 10)]]),
    }) as never;
  const screen = screenFor(orbitCamera({ target: [5, 5, 0], yaw: 0, pitch: 90, distance: 200 }), 400, 400);
  const bounds = { min: [-5, -5, 0], max: [15, 15, 30] } as const;

  it("counts a body in sight, one behind another, and one outside the frame", () => {
    view.bounds = { min: [-5, -5, 0], max: [15, 15, 30] };
    expect(userViewOf(["B"], s(), screen, bounds)).toEqual({ visible: 1, outside: 0, hidden: 0 });
    expect(userViewOf(["A"], s(), screen, bounds)).toEqual({ visible: 0, outside: 0, hidden: 1 });
    expect(userViewOf(["C"], s(), screen, bounds)).toEqual({ visible: 0, outside: 1, hidden: 0 });
    expect(userViewOf(["A", "B"], s(["B"]), screen, bounds)).toEqual({ visible: 1, outside: 0, hidden: 1 });
  });

  it("looks at what a section leaves of a body: whether the frame holds it, and what a cut away body hid", () => {
    // B stands before A; cut away, A is in sight. C reaches out of the frame only where it is cut.
    const all = s() as unknown as ViewScene, long = box(0, 0, 0, 10);
    const reaching = { ...long, positions: new Float32Array([...long.positions, 500, 0, 0]) };
    const cut = { ...all, meshes: new Map<string, unknown>([...all.meshes, ["a", reaching], ["b", { ...all.meshes.get("b")!, indices: new Uint32Array() }]]) } as unknown as ViewScene;
    expect(userViewOf(["A"], cut, screen, bounds)).toEqual({ visible: 1, outside: 0, hidden: 0 });
    expect(userViewOf(["B"], cut, screen, bounds)).toEqual({ visible: 0, outside: 0, hidden: 1 });
  });

  it("are the bodies with a new mesh, or new", () => {
    expect(changedBodies(new Map([["A", "a"], ["B", "old"]]), s())).toEqual(["B", "C"]);
  });
});

describe("the view core's projection", () => {
  // The tab draws through three.js (cameraFor) and picks and labels through screenFor: they must land on the same pixels.
  it("puts a point where the tab's three.js camera does, parallel and in perspective, and casts rays through it", async () => {
    const THREE = await import("three");
    const { cameraFor } = await import("../src/ui/viewport/view.js");
    const bounds = { min: [-20, -10, 0], max: [40, 30, 25] } as const;
    for (const c of [
      orbitCamera({ target: [10, 5, 6], yaw: -45, pitch: 35, distance: 150 }),
      orbitCamera({ target: [10, 5, 6], yaw: 30, pitch: 20, roll: 15, distance: 120, fov: 40 }),
    ]) {
      const cam = cameraFor(c, 640, 400, bounds);
      const screen = screenFor(c, 640, 400);
      for (const p of [[0, 0, 0], [40, 30, 25], [-20, 10, 12]] as const) {
        const v = new THREE.Vector3(...p).project(cam);
        const q = screen.toPixel(p)!;
        expect(q.x).toBeCloseTo(((v.x + 1) / 2) * 640, 6);
        expect(q.y).toBeCloseTo(((1 - v.y) / 2) * 400, 6);
        const r = screen.rayAt(q.x, q.y);
        const w = [p[0] - r.origin[0], p[1] - r.origin[1], p[2] - r.origin[2]];
        const t = w[0]! * r.dir[0] + w[1]! * r.dir[1] + w[2]! * r.dir[2];
        expect(Math.hypot(w[0]! - r.dir[0] * t, w[1]! - r.dir[1] * t, w[2]! - r.dir[2] * t)).toBeLessThan(1e-6);
      }
    }
  });
});
