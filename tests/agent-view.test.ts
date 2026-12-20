// The tab's view endpoint (src/ui/agent/view.ts, docs/plans/2026-12-18-agent-views.md step V2), the parts that need no
// WebGL: cameras in the view tools' terms (degrees, fov 0 for parallel) and back, the standard views fitted to what is
// drawn, and a camera per MCP session that never moves the user's.

import { afterEach, describe, expect, it } from "vitest";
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
