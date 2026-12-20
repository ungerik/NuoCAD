// The tab's view endpoint (src/ui/agent/view.ts, docs/plans/2026-12-18-agent-views.md step V2), the parts that need no
// WebGL: cameras in the view tools' terms (degrees, fov 0 for parallel) and back, the standard views fitted to what is
// drawn, and a camera per MCP session that never moves the user's.

import { afterEach, describe, expect, it } from "vitest";
import { selectionNow } from "../src/ui/agent/selection.js";
import { AgentCameras, orbitCamera, turned, viewCamera } from "../src/ui/agent/view.js";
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
