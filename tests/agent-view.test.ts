// The tab's view endpoint (src/ui/agent/view.ts, docs/plans/2026-12-18-agent-views.md step V2), the parts that need no
// WebGL: cameras in the view tools' terms (degrees, fov 0 for parallel) and back, the standard views fitted to what is
// drawn, and a camera per MCP session that never moves the user's.

import { afterEach, describe, expect, it } from "vitest";
import { selectionNow } from "../src/ui/agent/selection.js";
import { AgentCameras, destination, orbitCamera, tabViewEndpoint, turned, viewCamera } from "../src/ui/agent/view.js";
import { refsBounds, resolveRef } from "../src/ui/agent/refs.js";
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
    const top = turned(DEFAULT_CAMERA, "top", 1.6);
    near(back(top), [0, 0, 1], 1e-3);
    near(top.target, [0, 0, 2.5]);
    expect(top.distance).toBeLessThan(DEFAULT_CAMERA.distance);
    const front = turned(DEFAULT_CAMERA, "front", 1.6);
    near(back(front), [0, -1, 0]);
    const iso = turned({ ...DEFAULT_CAMERA, yaw: 1, pitch: 0.2 }, "iso", 1.6);
    expect(iso.yaw).toBeCloseTo(HOME.yaw, 9);
    // fit keeps the direction and frames.
    const fitted = turned({ ...DEFAULT_CAMERA, yaw: 1, pitch: 0.2 }, "fit", 1.6);
    expect([fitted.yaw, fitted.pitch]).toEqual([1, 0.2]);
    near(fitted.target, [0, 0, 2.5]);
  });

  it("is kept per session, starts where the user's is, and never moves the user's", () => {
    const cams = new AgentCameras();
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
    const cams = new AgentCameras();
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
        bodies: [{ name: "Plate", meshId: "m1", faces: [{ ref: { step: "s4", role: "top" }, label: "Plate · face 0" }], edges: [{ ref: { step: "s4", role: "top|side:l1" }, label: "Plate · edge 0" }], vertices: [{ ref: { step: "s4", role: "a|b|c" }, label: "corner", point: [40, 30, 12] }] }],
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
    expect(resolveRef({ step: "s4", role: "bottom" }, s)).toEqual([]);
  });

  it("bounds what refs name from the meshes, and lists what it found nothing for", () => {
    const s = store();
    expect(refsBounds([{ step: "s4", role: "top" }], s)).toEqual({ box: { min: [10, 10, 12], max: [20, 20, 12] }, found: 1, missing: [] });
    expect(refsBounds([{ sketch: "s9" }, "Nothing"], s)).toEqual({ box: { min: [-5, -5, 5], max: [5, 5, 5] }, found: 1, missing: ["Nothing"] });
    expect(refsBounds(["Nothing"], s).box).toBeNull();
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
    const d = destination(DEFAULT_CAMERA, { fit: ["Plate", "Pin"] }, 1.6);
    near(d.camera.target, [20, 15, 6]);
    expect(d.framed).toEqual({ found: 1, missing: ["Pin"] });
    expect(() => destination(DEFAULT_CAMERA, { fit: ["Pin"] }, 1.6)).toThrow(ViewRefused);
  });

  it("moves the session's camera for target agent and leaves the user's where it is", async () => {
    const cameras = new AgentCameras();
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
