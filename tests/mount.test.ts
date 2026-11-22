// @vitest-environment happy-dom
// mountNuoCAD (src/ui/mount.tsx), the one entry the app's main.tsx and an embedding app share: one NuoCAD per page,
// the theme through the store, a `ready` that resolves however the connection ends, and an unmount that releases the
// page. A stand-in transport plays the worker: its hello is held until the test sends it, and requests are answered by
// an in-process CadRuntime (as tests/ui-support.ts does). The store and the mount guard are page singletons, so every
// test unmounts what it mounted (afterEach).

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Transport } from "../src/runtime/client.js";
import type { Envelope, Hello, Request } from "../src/runtime/protocol.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { mountNuoCAD, type MountedNuoCAD, type MountOptions } from "../src/ui/mount.js";
import { useStore } from "../src/ui/store.js";
import { recorder } from "../src/ui/track.js";
import { kernel, solver } from "./support.js";

/** A worker stand-in whose hello waits for `hello()`; requests are answered by a fresh CadRuntime on a later tick. */
function heldRuntime(): { transport: Transport; hello(h: Hello): void } {
  let rt: CadRuntime | null = null;
  const transport: Transport = {
    onmessage: null,
    onerror: null,
    postMessage(message) {
      const { id, body } = message as Envelope<Request>;
      rt ??= new CadRuntime(kernel, solver);
      setTimeout(() => transport.onmessage?.({ data: { id, body: rt!.handle(body) } }), 0);
    },
  };
  return { transport, hello: (h) => transport.onmessage?.({ data: h }) };
}

const live: MountedNuoCAD[] = [];

/** mountNuoCAD into a fresh element, unmounted after the test. */
function mount(runtime: Transport, theme?: MountOptions["theme"]): MountedNuoCAD {
  const element = document.createElement("div");
  document.body.append(element);
  const m = mountNuoCAD(element, theme ? { runtime, theme } : { runtime });
  live.push(m);
  return m;
}

afterEach(() => {
  for (const m of live.splice(0)) m.unmount();
  vi.restoreAllMocks();
});

describe("mountNuoCAD", () => {
  // Value: protects=one NuoCAD per page; a second mountNuoCAD throws "mounted already"; fails_when=the module-level
  // guard is dropped or reset early (two Apps share one store); why_new=mount.tsx is new; seam=none; no_claim=rendering
  // of App.
  it("refuses a second mount while one is mounted", () => {
    const first = mount(heldRuntime().transport);
    expect(() => mount(heldRuntime().transport)).toThrow(/mounted already/);
    first.unmount();
  });

  // Value: protects=createRoot rejects a bad element before the guard is claimed, so a later valid mount works;
  // fails_when=`mounted = true` moves above createRoot (a failed mount would lock the page); why_new=mount.tsx is new;
  // seam=none; no_claim=which elements React accepts beyond "not a DOM element".
  it("claims nothing when the element cannot hold the app", () => {
    expect(() => mountNuoCAD(null as unknown as HTMLElement, { runtime: heldRuntime().transport })).toThrow();
    expect(() => mount(heldRuntime().transport)).not.toThrow();
  });

  // Value: protects=theme default dark, option light, applied through the store (the store's theme and the document's
  // data-theme agree, so the viewport and icons match the stylesheet); fails_when=mount calls applyTheme directly or
  // drops the default; why_new=mount.tsx is new; seam=none; no_claim=the theme tokens themselves.
  it("applies the theme through the store, dark by default", () => {
    useStore.setState({ theme: "light" });
    const dark = mount(heldRuntime().transport);
    expect(useStore.getState().theme).toBe("dark");
    expect(document.documentElement.dataset["theme"]).toBe("dark");
    dark.unmount();
    mount(heldRuntime().transport, "light");
    expect(useStore.getState().theme).toBe("light");
    expect(document.documentElement.dataset["theme"]).toBe("light");
  });

  // Value: protects=ready resolves, not rejects, when the runtime's hello says failed, and the store's startError
  // carries the reason the app shows; fails_when=ready forwards client.ready's rejection, or the reason is lost;
  // why_new=mount.tsx is new; seam=none; no_claim=how the app renders startError.
  it("resolves ready when the runtime does not start, with the reason in startError", async () => {
    useStore.setState({ startError: null, ready: false });
    const runtime = heldRuntime();
    const m = mount(runtime.transport);
    runtime.hello({ kind: "failed", error: "no WebAssembly" });
    await expect(m.ready).resolves.toBeUndefined();
    expect(useStore.getState().startError).toBe("the CAD runtime did not start: no WebAssembly");
    expect(useStore.getState().ready).toBe(false);
  });

  // Value: protects=the session track starts once the first snapshot came; unmount before ready keeps the recorder from
  // starting; unmount runs once (a second call is a no-op) and a re-mount is allowed afterwards; fails_when=the
  // `unmounted` check, the once-guard or the guard reset is dropped; why_new=mount.tsx is new; seam=none (a spy on the
  // recorder's start, which still runs); no_claim=what the recorder records.
  it("starts the track after ready, not after an unmount, and unmounts once", async () => {
    useStore.setState({ startError: null, ready: false });
    const start = vi.spyOn(recorder, "start");
    const dispose = vi.spyOn(recorder, "dispose");

    const early = heldRuntime();
    const gone = mount(early.transport);
    gone.unmount();
    gone.unmount();
    expect(dispose).toHaveBeenCalledTimes(1);
    early.hello({ kind: "ready" });
    await gone.ready;
    expect(start).not.toHaveBeenCalled();

    const runtime = heldRuntime();
    const m = mount(runtime.transport);
    runtime.hello({ kind: "ready" });
    await m.ready;
    expect(useStore.getState().ready).toBe(true);
    expect(start).toHaveBeenCalledTimes(1);
  });
});
