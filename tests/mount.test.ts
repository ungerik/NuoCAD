// @vitest-environment happy-dom
// mountNuoCAD (src/ui/mount.tsx), the one entry the app's main.tsx and an embedding app share: one NuoCAD per page,
// the theme through the store, a `ready` that resolves however the connection ends, and an unmount that releases the
// page. A stand-in transport plays the worker: its hello is held until the test sends it, and requests are answered by
// an in-process CadRuntime (as tests/ui-support.ts does). The store, the mount guard and the page's runtime are page
// singletons, as a page that loads NuoCAD has them once: each test loads mount, store and recorder afresh (a new page)
// and unmounts what it mounted.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Transport } from "../src/runtime/client.js";
import type { Envelope, Hello, Request } from "../src/runtime/protocol.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import type { MountedNuoCAD, MountOptions } from "../src/ui/mount.js";
import { kernel, solver } from "./support.js";

let mountNuoCAD: typeof import("../src/ui/mount.js").mountNuoCAD;
let useStore: typeof import("../src/ui/store.js").useStore;
let recorder: typeof import("../src/ui/track.js").recorder;
let createVividThemeColors: typeof import("../src/ui/theme/colors.js").createVividThemeColors;
let readAppliedThemeCss: typeof import("../src/ui/theme/cssSanitizer.js").readAppliedThemeCss;
let findTheme: typeof import("../src/ui/theme/registry.js").findTheme;

beforeEach(async () => {
  vi.resetModules();
  ({ mountNuoCAD } = await import("../src/ui/mount.js"));
  ({ useStore } = await import("../src/ui/store.js"));
  ({ recorder } = await import("../src/ui/track.js"));
  ({ createVividThemeColors } = await import("../src/ui/theme/colors.js"));
  ({ readAppliedThemeCss } = await import("../src/ui/theme/cssSanitizer.js"));
  ({ findTheme } = await import("../src/ui/theme/registry.js"));
});

/** A worker stand-in whose hello waits for `hello()`; requests are answered by a fresh CadRuntime on a later tick. */
function heldRuntime(): { transport: Transport; hello(h: Hello): void } {
  let rt: CadRuntime | null = null;
  const transport: Transport = {
    onmessage: null,
    onerror: null,
    postMessage(message) {
      const { id, body } = message as Envelope<Request>;
      rt ??= new CadRuntime(kernel, solver);
      setTimeout(() => transport.onmessage?.({ data: { nuocad: 1, id, body: rt!.handle(body) } }), 0);
    },
  };
  return { transport, hello: (h) => transport.onmessage?.({ data: h }) };
}

const live: MountedNuoCAD[] = [];

/** mountNuoCAD into a fresh element, unmounted after the test. */
function mount(runtime: Transport, theme?: MountOptions["theme"], extra?: Partial<MountOptions>): MountedNuoCAD {
  const element = document.createElement("div");
  document.body.append(element);
  const m = mountNuoCAD(element, { runtime, ...(theme ? { theme } : {}), ...extra });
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
    const runtime = heldRuntime().transport;
    const dark = mount(runtime);
    expect(useStore.getState().theme).toBe("dark");
    expect(document.documentElement.dataset["theme"]).toBe("dark");
    dark.unmount();
    mount(runtime, "light");
    expect(useStore.getState().theme).toBe("light");
    expect(document.documentElement.dataset["theme"]).toBe("light");
  });

  // The app bar's right end shows the version, as upstream's toolbar shows `v{current_version()}` (toolbar.rs:250); it
  // read "solidcraft UI port", a placeholder from the first port, until 2026-11-23.
  it("shows the package's version in the app bar", async () => {
    const { version } = await import("../package.json");
    mount(heldRuntime().transport);
    await vi.waitFor(() => expect(document.querySelector(".appbar .version")?.textContent).toBe(`v${version}`));
  });

  // Value: protects=ready resolves, not rejects, when the runtime's hello says failed, and the store's startError
  // carries the reason the app shows; fails_when=ready forwards client.ready's rejection, or the reason is lost;
  // why_new=mount.tsx is new; seam=none; no_claim=how the app renders startError.
  it("resolves ready when the runtime does not start, with the reason in startError", async () => {
    useStore.setState({ startError: null, ready: false });
    const runtime = heldRuntime();
    const m = mount(runtime.transport);
    runtime.hello({ nuocad: 1, kind: "failed", error: "no WebAssembly" });
    await expect(m.ready).resolves.toBeUndefined();
    expect(useStore.getState().startError).toBe("the CAD runtime did not start: no WebAssembly");
    expect(useStore.getState().ready).toBe(false);
  });

  // Value: protects=the session track starts once the first snapshot came; unmount before ready keeps the recorder from
  // starting; unmount runs once (a second call is a no-op) and a re-mount is allowed afterwards; fails_when=the
  // `unmounted` check, the once-guard or the guard reset is dropped; why_new=mount.tsx is new; seam=none (a spy on the
  // recorder's start, which still runs); no_claim=what the recorder records.
  it("starts the track after ready, not after an unmount, and unmounts once", async () => {
    const start = vi.spyOn(recorder, "start");
    const dispose = vi.spyOn(recorder, "dispose");

    const runtime = heldRuntime();
    const gone = mount(runtime.transport);
    gone.unmount();
    gone.unmount();
    expect(dispose).toHaveBeenCalledTimes(1);
    runtime.hello({ nuocad: 1, kind: "ready" });
    await gone.ready;
    expect(start).not.toHaveBeenCalled();
    // The unmounted mount's connect set ready; start from a clean state so the next assertion can fail.
    useStore.setState({ ready: false, startError: null });

    const m = mount(runtime.transport);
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
    runtime.hello({ nuocad: 1, kind: "ready" });
    await first.ready;
    first.unmount();
    const again = mount(runtime.transport);
    const outcome = await Promise.race([again.ready.then(() => "ready"), new Promise((r) => setTimeout(() => r("hung"), 1000))]);
    expect(outcome).toBe("ready");
    expect(useStore.getState().ready).toBe(true);
  });

  // Value: protects=a page keeps the runtime NuoCAD was first mounted on: mounting again on another one throws and
  // claims nothing, so the app never shows (or saves over a file with) a design that runtime does not hold, while the
  // same runtime keeps the design and its file; fails_when=the refusal is dropped or comes after the mount guard is
  // claimed; why_new=review decision D3 (owner, 2026-11-22): refuse rather than switch runtimes; seam=none;
  // no_claim=how a host replaces a crashed worker (it reloads the page).
  it("mounts again only on the runtime it was first mounted on", async () => {
    const opened = { name: "plate.nuocad", savedRevision: 3, project: null, handle: {} as never };
    const runtime = heldRuntime();
    const first = mount(runtime.transport);
    runtime.hello({ nuocad: 1, kind: "ready" });
    await first.ready;
    useStore.setState({ doc: opened });
    first.unmount();
    expect(() => mount(heldRuntime().transport)).toThrow(/only on the runtime it was first mounted on/);
    const same = mount(runtime.transport);
    await same.ready;
    expect(useStore.getState().ready).toBe(true);
    expect(useStore.getState().doc).toBe(opened);
  });

  // Value: protects=a connect replaced by a later one writes nothing: the later runtime's state (here its failure)
  // stays when the earlier runtime answers late; fails_when=connect reads the module's current client after its awaits
  // instead of its own; why_new=review finding (state-machines, store.ts connect); seam=none (the store's own connect,
  // which tests/ui-support.ts also calls per test); no_claim=mountNuoCAD, which refuses another runtime before connecting.
  it("lets a connect replaced by a later one change nothing", async () => {
    const early = heldRuntime();
    const late = heldRuntime();
    const gone = useStore.getState().connect(early.transport);
    const current = useStore.getState().connect(late.transport);
    late.hello({ nuocad: 1, kind: "failed", error: "no WebAssembly" });
    await current;
    early.hello({ nuocad: 1, kind: "ready" });
    await gone;
    expect(useStore.getState().startError).toBe("the CAD runtime did not start: no WebAssembly");
    expect(useStore.getState().ready).toBe(false);
  });

  // Value: protects=unmount gives the host page its root element back: NuoCAD's theme properties and data-theme as they
  // were before the mount, and every other inline style as the host left it, including ones set while NuoCAD was
  // mounted; fails_when=the theme properties are not restored, or the whole style attribute is (the host's later styles
  // are lost); why_new=review findings (red-team; adversarial native and Codex, mount.tsx); seam=none; no_claim=a theme
  // property the host changed while NuoCAD was mounted (it gets the pre-mount value back).
  it("restores the page root's theme on unmount and keeps the host's own styles", () => {
    const page = document.documentElement;
    try {
      page.setAttribute("style", "--accent: #123456; margin: 3px");
      page.dataset["theme"] = "host";
      const runtime = heldRuntime().transport;
      const m = mount(runtime, "light");
      expect(page.dataset["theme"]).toBe("light");
      expect(page.style.getPropertyValue("--accent")).not.toBe("#123456");
      page.style.setProperty("padding", "1px");
      m.unmount();
      expect(page.style.getPropertyValue("--accent").trim()).toBe("#123456");
      expect(page.style.getPropertyValue("--panel")).toBe("");
      expect(page.style.getPropertyValue("color-scheme")).toBe("");
      expect(page.style.getPropertyValue("margin")).toBe("3px");
      expect(page.style.getPropertyValue("padding")).toBe("1px");
      expect(page.dataset["theme"]).toBe("host");
      // A page that had neither gets neither back (no empty style="" or class="" left behind).
      page.removeAttribute("style");
      page.removeAttribute("class");
      delete page.dataset["theme"];
      delete page.dataset["themeId"];
      mount(runtime).unmount();
      expect(page.hasAttribute("style")).toBe(false);
      expect(page.hasAttribute("class")).toBe(false);
      expect("theme" in page.dataset).toBe(false);
      expect("themeId" in page.dataset).toBe(false);
    } finally {
      page.removeAttribute("style");
      page.removeAttribute("class");
      delete page.dataset["theme"];
      delete page.dataset["themeId"];
    }
  });

  it("mounts host themes by non-slug ID, adopts sanitized CSS, and restores root class/data-theme-id/CSS on unmount", () => {
    const page = document.documentElement;
    try {
      page.removeAttribute("class");
      page.style.setProperty("--background", "#abcdef");
      const hostTheme = {
        id: "com.wingwright.studio",
        label: "Wingwright Studio",
        appearance: "dark" as const,
        colors: createVividThemeColors("dark", "#101820", "#f59e0b"),
        css: ".nuocad-root { --radius: 0.375rem; }",
      };
      const runtime = heldRuntime().transport;
      const m = mount(runtime, "com.wingwright.studio", {
        themes: [hostTheme],
        preferences: { storage: null },
      });
      expect(page.dataset["themeId"]).toBe("com.wingwright.studio");
      expect(page.dataset["theme"]).toBe("dark");
      expect(page.classList.contains("dark")).toBe(true);
      expect(findTheme("com.wingwright.studio")?.source).toBe("host");
      expect(readAppliedThemeCss()).toContain("--radius");
      // Host's own generic --background stays untouched while mounted.
      expect(page.style.getPropertyValue("--background").trim()).toBe("#abcdef");

      m.unmount();
      expect(page.hasAttribute("class")).toBe(false);
      expect("themeId" in page.dataset).toBe(false);
      expect(findTheme("com.wingwright.studio")).toBeNull();
      expect(readAppliedThemeCss()).toBe("");
      expect(page.style.getPropertyValue("--background").trim()).toBe("#abcdef");
    } finally {
      page.removeAttribute("style");
      page.removeAttribute("class");
      delete page.dataset["theme"];
      delete page.dataset["themeId"];
    }
  });

  // Value: protects=mounting again on a runtime whose worker has died shows why (startError) and resolves ready, rather
  // than reusing a dead client silently or waiting; fails_when=the reused client's dead state is not reported, or connect
  // makes a fresh client that waits for a hello the dead worker never sends; why_new=the per-transport client of the
  // review fix; seam=none; no_claim=how a host restarts its worker.
  it("reports a dead runtime when mounted again on it", async () => {
    const runtime = heldRuntime();
    const first = mount(runtime.transport);
    runtime.hello({ nuocad: 1, kind: "ready" });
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
