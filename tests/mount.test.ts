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
    // The unmounted mount's connect may have set ready; start from a clean state so the next assertion can fail.
    useStore.setState({ ready: false, startError: null });

    const runtime = heldRuntime();
    const m = mount(runtime.transport);
    runtime.hello({ kind: "ready" });
    await m.ready;
    expect(useStore.getState().ready).toBe(true);
    expect(useStore.getState().startError).toBeNull();
    expect(start).toHaveBeenCalledTimes(1);
  });

  // Value: protects=mounting again on the runtime of an earlier mount (the host keeps its Worker) connects, though the
  // worker said its hello only once; fails_when=connect makes a new RuntimeClient per mount, which waits for a hello that
  // never comes (ready never resolves); why_new=review finding (state-machines, mount.tsx); seam=none; no_claim=a real
  // Worker's message timing.
  it("connects again when mounted again on the same runtime", async () => {
    const runtime = heldRuntime();
    const first = mount(runtime.transport);
    runtime.hello({ kind: "ready" });
    await first.ready;
    first.unmount();
    const again = mount(runtime.transport);
    const outcome = await Promise.race([again.ready.then(() => "ready"), new Promise((r) => setTimeout(() => r("hung"), 1000))]);
    expect(outcome).toBe("ready");
    expect(useStore.getState().ready).toBe(true);
  });

  // Value: protects=mounting again on another runtime forgets the earlier design's file, so Save cannot write the new
  // runtime's design over it, while mounting again on the same runtime (the same design) keeps it; fails_when=connect
  // keeps the store's doc when the client changes, or drops it when it does not; why_new=review finding (red-team,
  // store.ts connect, data loss); seam=none; no_claim=what the file system does on Save.
  it("forgets the earlier design's file only when mounted again on another runtime", async () => {
    const opened = { name: "plate.nuocad", savedRevision: 3, project: null, handle: {} as never };
    const runtime = heldRuntime();
    const first = mount(runtime.transport);
    runtime.hello({ kind: "ready" });
    await first.ready;
    useStore.setState({ doc: opened });
    first.unmount();
    const same = mount(runtime.transport);
    await same.ready;
    expect(useStore.getState().doc).toBe(opened);
    same.unmount();
    const other = heldRuntime();
    const elsewhere = mount(other.transport);
    expect(useStore.getState().doc.handle).toBeNull();
    expect(useStore.getState().doc.name).toBe("Untitled");
    other.hello({ kind: "ready" });
    await elsewhere.ready;
    expect(useStore.getState().ready).toBe(true);
  });

  // Value: protects=a connect whose mount was replaced writes nothing: the new mount's state (here its runtime's
  // failure) stays; fails_when=connect reads the module's current client after its awaits instead of its own, so the old
  // runtime's late hello marks the new mount ready; why_new=review finding (state-machines, store.ts connect);
  // seam=none; no_claim=what the app draws meanwhile.
  it("lets a connect from an earlier mount change nothing once the app is mounted again", async () => {
    const early = heldRuntime();
    const gone = mount(early.transport);
    gone.unmount();
    const later = heldRuntime();
    const m = mount(later.transport);
    later.hello({ kind: "failed", error: "no WebAssembly" });
    await m.ready;
    early.hello({ kind: "ready" });
    await gone.ready;
    expect(useStore.getState().startError).toBe("the CAD runtime did not start: no WebAssembly");
    expect(useStore.getState().ready).toBe(false);
  });

  // Value: protects=unmount gives the host page its root element back: the inline style (NuoCAD's theme tokens) and
  // data-theme as they were; fails_when=the saved values are not restored, so a host keeps NuoCAD's --accent and
  // theme after removing it; why_new=review finding (red-team, mount.tsx); seam=none; no_claim=styles the host sets
  // while NuoCAD is mounted (unmount restores the earlier ones).
  it("restores the page root's style and theme on unmount", () => {
    const page = document.documentElement;
    try {
      page.setAttribute("style", "--accent: #123456");
      page.dataset["theme"] = "host";
      const m = mount(heldRuntime().transport, "light");
      expect(page.dataset["theme"]).toBe("light");
      m.unmount();
      expect(page.getAttribute("style")).toBe("--accent: #123456");
      expect(page.dataset["theme"]).toBe("host");
      // A page that had neither gets neither back.
      page.removeAttribute("style");
      delete page.dataset["theme"];
      mount(heldRuntime().transport).unmount();
      expect(page.hasAttribute("style")).toBe(false);
      expect("theme" in page.dataset).toBe(false);
    } finally {
      page.removeAttribute("style");
      delete page.dataset["theme"];
    }
  });

  // Value: protects=mounting again on a runtime whose worker has died shows why (startError) and resolves ready, rather
  // than reusing a dead client silently or waiting; fails_when=the reused client's dead state is not reported, or connect
  // makes a fresh client that waits for a hello the dead worker never sends; why_new=the per-transport client of the
  // review fix; seam=none; no_claim=how a host restarts its worker.
  it("reports a dead runtime when mounted again on it", async () => {
    const runtime = heldRuntime();
    const first = mount(runtime.transport);
    runtime.hello({ kind: "ready" });
    await first.ready;
    first.unmount();
    runtime.transport.onerror?.(new Error("out of memory"));
    const again = mount(runtime.transport);
    const outcome = await Promise.race([again.ready.then(() => "settled"), new Promise((r) => setTimeout(() => r("hung"), 1000))]);
    expect(outcome).toBe("settled");
    expect(useStore.getState().ready).toBe(false);
    expect(useStore.getState().startError).toMatch(/the CAD runtime stopped: out of memory/);
  });
});
