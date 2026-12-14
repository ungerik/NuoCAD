// @vitest-environment happy-dom
// The viewport's mouse in the mounted app (src/ui/viewport/Viewport.tsx): a drag that orbits turns the view by
// mouseOrbit (src/ui/viewport/camera.ts), left-right the other way than upstream's, up-down as upstream.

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

describe("the viewport's mouse", () => {
  // Value: protects=a right-button or Shift+middle drag orbits with the left-right direction inverted from upstream's
  // (owner, 2026-12-14) and the up-down direction kept; fails_when=the drag goes back to `orbit`'s yaw sign, or the
  // inversion reaches the pitch; why_new=the owner's request; seam=the mounted viewport's pointer handlers;
  // no_claim=the arrow keys and the trackpad's Shift+swipe (they keep `orbit`).
  it("turns the view the other way left-right, the same way up-down", async () => {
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
    cam.camera.set({ ...cam.DEFAULT_CAMERA });
    const c0 = cam.camera.get();
    drag(2, 50, 0);
    expect(cam.camera.get().yaw).toBeCloseTo(c0.yaw + 50 * cam.ORBIT_RAD_PER_PX, 9); // upstream turns it by -50 px' worth
    expect(cam.camera.get().pitch).toBeCloseTo(c0.pitch, 9);
    cam.camera.set({ ...cam.DEFAULT_CAMERA });
    drag(1, 0, 30, true);
    expect(cam.camera.get().pitch).toBeCloseTo(c0.pitch + 30 * cam.ORBIT_RAD_PER_PX, 9);
    expect(cam.camera.get().yaw).toBeCloseTo(c0.yaw, 9);
    expect(cam.mouseOrbit(c0, 10, -4)).toEqual(cam.orbit(c0, -10, -4));
  });
});
