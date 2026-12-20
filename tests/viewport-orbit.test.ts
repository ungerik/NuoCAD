// @vitest-environment happy-dom
// The viewport's orbit direction in the mounted app (src/ui/viewport/Viewport.tsx, src/ui/keys.ts): a mouse drag, an
// arrow key and a trackpad's Shift+swipe all turn the view by `orbit` (src/ui/viewport/camera.ts), left-right the other
// way than upstream's, up-down as upstream.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Transport } from "../src/runtime/client.js";
import type { Envelope, Request } from "../src/runtime/protocol.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import type { MountedNuoCAD } from "../src/ui/mount.js";
import { kernel, solver } from "./support.js";

let mountNuoCAD: typeof import("../src/ui/mount.js").mountNuoCAD;
let cam: typeof import("../src/ui/viewport/camera.js");

beforeEach(async () => {
  vi.resetModules();
  ({ mountNuoCAD } = await import("../src/ui/mount.js"));
  cam = await import("../src/ui/viewport/camera.js");
});

function runtime(): Transport {
  let rt: CadRuntime | null = null;
  const t: Transport = {
    onmessage: null,
    onerror: null,
    postMessage(message) {
      const { id, body } = message as Envelope<Request>;
      rt ??= new CadRuntime(kernel, solver);
      setTimeout(() => t.onmessage?.({ data: { nuocad: 1, id, body: rt!.handle(body) } }), 0);
    },
  };
  queueMicrotask(() => t.onmessage?.({ data: { nuocad: 1, kind: "ready" } }));
  return t;
}

const live: MountedNuoCAD[] = [];
afterEach(() => {
  for (const m of live.splice(0)) m.unmount();
  document.body.innerHTML = "";
});

describe("the viewport's orbit direction", () => {
  // Value: protects=every way to orbit turns the view the same way left-right, the other way than upstream's (owner,
  // 2026-12-14): a right-button or Shift+middle drag to the right, the Right arrow and a trackpad Shift+swipe to the right
  // all raise the yaw; up-down stays upstream's; fails_when=one of them goes back to upstream's sign, or the inversion
  // reaches the pitch; why_new=the owner's request; seam=the mounted viewport's pointer and wheel handlers and the app's
  // key listener; no_claim=how fast a held arrow turns (tests/ui.test.ts).
  it("turns the view the same way for a drag, an arrow key and a trackpad swipe", async () => {
    const el = document.body.appendChild(document.createElement("div"));
    const m = mountNuoCAD(el, { runtime: runtime(), preferences: { storage: null } });
    live.push(m);
    await m.ready;
    const viewport = document.querySelector<HTMLElement>(".viewport")!;
    expect(viewport).not.toBeNull();
    const drag = (button: number, dx: number, dy: number, shiftKey = false) => {
      const at = { clientX: 300, clientY: 200 };
      viewport.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, button, buttons: 1 << button, shiftKey, ...at }));
      viewport.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 1, buttons: 1 << button, clientX: at.clientX + dx, clientY: at.clientY + dy }));
      viewport.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, button, ...at }));
    };
    const home = () => cam.camera.set({ ...cam.DEFAULT_CAMERA });
    const c0 = { ...cam.DEFAULT_CAMERA };
    const turned = () => ({ yaw: cam.camera.goal().yaw - c0.yaw, pitch: cam.camera.goal().pitch - c0.pitch });

    home();
    drag(2, 50, 0);
    expect(turned().yaw).toBeCloseTo(50 * cam.ORBIT_RAD_PER_PX, 9); // upstream turns it by -50 px' worth
    expect(turned().pitch).toBeCloseTo(0, 9);
    home();
    drag(1, 0, 30, true);
    expect(turned().pitch).toBeCloseTo(30 * cam.ORBIT_RAD_PER_PX, 9);
    expect(turned().yaw).toBeCloseTo(0, 9);

    // The App installs its key listeners in an effect after its first paint: a tap before then is simply repeated.
    home();
    for (let i = 0; i < 200 && turned().yaw === 0; i++) {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      document.body.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true }));
      await new Promise((r) => setTimeout(r, 5));
    }
    expect((turned().yaw * 180) / Math.PI).toBeCloseTo(15, 9); // one tap: 15°, the way a drag to the right turns

    // A trackpad's Shift+swipe with the fingers moving right sends a negative deltaX (natural scrolling).
    home();
    const swipe = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX: -8, deltaY: 0, deltaMode: 0 });
    Object.defineProperty(swipe, "shiftKey", { value: true }); // happy-dom's WheelEvent takes no modifier keys
    viewport.dispatchEvent(swipe);
    expect(turned().yaw).toBeCloseTo(8 * cam.ORBIT_RAD_PER_PX, 9);
  });
});

describe("Scroll wheel in the browser, in the mounted viewport", () => {
  // Value: protects=upstream #16464's setting reaching the viewport's own wheel handler: on Always zoom a small bare
  // step zooms, on Automatic the same step pans, and steady small steps on Automatic bring the smooth-wheel notice;
  // fails_when=onWheel stops passing the preference (wheelAction's default compiles) or stops feeding the detector;
  // why_new=no test ran the setting through the mounted viewport; seam=the mounted viewport's wheel handler.
  it("zooms a small bare step on Always zoom, pans it on Automatic, and offers the notice", async () => {
    const prefs = await import("../src/ui/prefs.js");
    const hint = await import("../src/ui/viewport/wheelHint.js");
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const el = document.body.appendChild(document.createElement("div"));
    const m = mountNuoCAD(el, { runtime: runtime(), preferences: { storage: null } });
    live.push(m);
    await m.ready;
    const viewport = document.querySelector<HTMLElement>(".viewport")!;
    // Each event carries its own time, as a browser's does: timers here are too uneven for a steady wheel's rhythm.
    let t = 1_000_000;
    const wheel = (dy: number, gap = 16) => {
      const e = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX: 0, deltaY: dy, deltaMode: 0 });
      Object.defineProperty(e, "timeStamp", { value: (t += gap) });
      viewport.dispatchEvent(e);
    };
    const home = () => cam.camera.set({ ...cam.DEFAULT_CAMERA });

    prefs.setPref("browser_scroll_wheel", "always_zoom");
    home();
    wheel(3);
    expect(cam.camera.get().distance).not.toBeCloseTo(cam.DEFAULT_CAMERA.distance, 6);

    prefs.setPref("browser_scroll_wheel", "automatic");
    home();
    wheel(3, 1000); // a new scroll: nothing under way
    expect(cam.camera.get().distance).toBeCloseTo(cam.DEFAULT_CAMERA.distance, 9);
    expect(cam.camera.get().target).not.toEqual(cam.DEFAULT_CAMERA.target);

    hint.resetWheelHint();
    expect(hint.wheelHintPending()).toBe(false);
    wheel(3, 1000);
    for (let i = 0; i < 5; i++) wheel(3);
    expect(hint.wheelHintPending()).toBe(true);
    vi.restoreAllMocks();
  });
});
