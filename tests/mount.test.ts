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
let findTheme: typeof import("../src/ui/theme/registry.js").findTheme;

beforeEach(async () => {
  vi.resetModules();
  ({ mountNuoCAD } = await import("../src/ui/mount.js"));
  ({ useStore } = await import("../src/ui/store.js"));
  ({ recorder } = await import("../src/ui/track.js"));
  ({ createVividThemeColors } = await import("../src/ui/theme/colors.js"));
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

/** A Web Storage stand-in holding `initial`. */
function mapStorage(initial: Record<string, string>): { data: Map<string, string>; getItem(k: string): string | null; setItem(k: string, v: string): void } {
  const data = new Map(Object.entries(initial));
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

/** The adopted `.nuocad-root` rule that carries the CAD variables (theme.ts), if one is adopted. */
function cadRule(): string | undefined {
  return document.adoptedStyleSheets
    .flatMap((sheet) => Array.from(sheet.cssRules, (r) => r.cssText))
    .find((text) => text.startsWith(".nuocad-root") && text.includes("--viewport_top"));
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
      // NuoCAD's own --accent is scoped to .nuocad-root (an adopted sheet), so the host's --accent on <html> stays.
      expect(page.style.getPropertyValue("--accent").trim()).toBe("#123456");
      expect(cadRule()).toContain("--accent:");
      page.style.setProperty("padding", "1px");
      m.unmount();
      expect(cadRule()).toBeUndefined();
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

  it("mounts host themes by non-slug ID, adopts sanitized CSS, and restores root class/data-theme-id/CSS on unmount", async () => {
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
      // NuoCAD's dark class is on its own root, not the page's <html> (an embedding host's dark mode).
      expect(page.classList.contains("dark")).toBe(false);
      await vi.waitFor(() => expect(document.querySelector(".app.nuocad-root")?.classList.contains("dark")).toBe(true));
      expect(findTheme("com.wingwright.studio")?.source).toBe("host");
      const adoptedRules = () =>
        document.adoptedStyleSheets.flatMap((s) => Array.from(s.cssRules, (r) => r.cssText)).join("\n");
      expect(adoptedRules()).toContain("--radius");
      // Host's own generic --background stays untouched while mounted.
      expect(page.style.getPropertyValue("--background").trim()).toBe("#abcdef");

      m.unmount();
      expect(page.hasAttribute("class")).toBe(false);
      expect("themeId" in page.dataset).toBe(false);
      expect(findTheme("com.wingwright.studio")).toBeNull();
      expect(adoptedRules()).not.toContain("--radius");
      expect(page.style.getPropertyValue("--background").trim()).toBe("#abcdef");
    } finally {
      page.removeAttribute("style");
      page.removeAttribute("class");
      delete page.dataset["theme"];
      delete page.dataset["themeId"];
    }
  });

  // Value: protects=an embedding host's own dark mode: NuoCAD never sets, clears or restores the `dark` class of the
  // page's <html> (its own goes on .nuocad-root), so a host toggling it while NuoCAD is mounted keeps its choice after
  // unmount; fails_when=applyTheme toggles `dark` on documentElement or unmount puts back the mount-time class;
  // why_new=review finding (native, Codex): the earlier test asserted the <html> class; seam=none.
  it("leaves the host page's <html> dark class to the host", async () => {
    const page = document.documentElement;
    try {
      page.classList.add("dark");
      const runtime = heldRuntime().transport;
      const m = mount(runtime, "light");
      expect(page.classList.contains("dark")).toBe(true);
      await vi.waitFor(() => expect(document.querySelector(".app.nuocad-root")).not.toBeNull());
      expect(document.querySelector(".app.nuocad-root")!.classList.contains("dark")).toBe(false);
      page.classList.remove("dark");
      m.unmount();
      expect(page.classList.contains("dark")).toBe(false);
    } finally {
      page.removeAttribute("class");
      page.removeAttribute("style");
      delete page.dataset["theme"];
      delete page.dataset["themeId"];
    }
  });

  // Value: protects=an open Preferences window ends with its mount, so pressing Cancel after a remount on other
  // storage writes nothing of the earlier session (its preferences or its themes) into the new storage;
  // fails_when=unmount leaves the window and its Cancel snapshot alive; why_new=review finding (Codex); seam=none.
  it("ends an open Preferences window on unmount, so a later Cancel leaves the next mount's storage alone", async () => {
    const { pressPrefsButton, openPreferences, usePrefsWindow } = await import("../src/ui/dialogs/prefsPages.js");
    const { prefs, setPref, STORAGE_KEY } = await import("../src/ui/prefs.js");
    const { serializeThemeFile } = await import("../src/ui/theme/importers.js");
    const { THEMES_STORAGE_KEY, findTheme: find } = await import("../src/ui/theme/registry.js");
    const earlier = { id: "from-a", label: "From A", appearance: "dark" as const, colors: createVividThemeColors("dark", "#111827", "#38bdf8") };
    const a = mapStorage({
      [STORAGE_KEY]: JSON.stringify({ preferences: { theme: "light" } }),
      [THEMES_STORAGE_KEY]: JSON.stringify([serializeThemeFile(earlier)]),
    });
    const b = mapStorage({});
    const runtime = heldRuntime().transport;
    const first = mount(runtime, undefined, { preferences: { storage: a } });
    openPreferences("Appearance");
    setPref("theme", "dark");
    first.unmount();
    expect(usePrefsWindow.getState().open).toBe(false);
    mount(runtime, undefined, { preferences: { storage: b } });
    pressPrefsButton("cancel");
    expect(prefs().theme).toBe("dark");
    expect(b.data.get(STORAGE_KEY) ?? "").not.toContain("light");
    expect(b.data.has(THEMES_STORAGE_KEY)).toBe(false);
    expect(find("from-a")).toBeNull();
  });

  // Value: protects=with Theme = System and both System palettes set, an OS light/dark change re-applies the matching
  // palette in a mounted app, and unmount stops listening; fails_when=followThemePreference drops its media listener or
  // reads theme_id instead of the slot, or unmount leaves the listener; why_new=coverage gap (System slots were tested
  // through resolvedThemeId only); seam=matchMedia (the OS setting, stubbed with a controllable change listener).
  it("re-applies the System palette when the OS appearance changes, and stops listening on unmount", async () => {
    let osDark = true;
    const listeners = new Set<() => void>();
    const scheme = {
      media: "(prefers-color-scheme: dark)",
      get matches() {
        return osDark;
      },
      addEventListener: (_type: string, fn: () => void) => void listeners.add(fn),
      removeEventListener: (_type: string, fn: () => void) => void listeners.delete(fn),
    };
    const other = (media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
    vi.stubGlobal("matchMedia", (query: string) => (query === scheme.media ? scheme : other(query)));
    try {
      const m = mount(heldRuntime().transport, undefined, {
        preferences: { storage: null, defaults: { theme: "system", theme_id_light: "grove", theme_id_dark: "ocean" } },
      });
      expect(useStore.getState().theme).toBe("dark");
      expect(useStore.getState().themeId).toBe("ocean");
      expect(listeners.size).toBeGreaterThan(0);
      osDark = false;
      for (const fn of [...listeners]) fn();
      expect(useStore.getState().theme).toBe("light");
      expect(useStore.getState().themeId).toBe("grove");
      expect(document.documentElement.dataset["themeId"]).toBe("grove");
      m.unmount();
      expect(listeners.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // Value: protects=a saved Light (or Dark) wins over a host's default palette that lacks it: the UI shows the
  // appearance Preferences shows, with the palette Light would switch to, and nothing is written for it; a user
  // without a saved appearance still gets the host palette; fails_when=initial preference resolution keeps the
  // single-mode default palette and resolveActiveTheme forces its appearance; why_new=review round 2 (Codex,
  // mount.tsx); seam=none.
  it("keeps a saved appearance when the host's default palette lacks it", async () => {
    const { STORAGE_KEY, prefs } = await import("../src/ui/prefs.js");
    const brand = { id: "brand-night", label: "Brand Night", appearance: "dark" as const, colors: createVividThemeColors("dark", "#0b0e14", "#f59e0b") };
    const saved = mapStorage({ [STORAGE_KEY]: JSON.stringify({ preferences: { theme: "light" } }) });
    const runtime = heldRuntime().transport;
    const m = mount(runtime, "brand-night", { themes: [brand], preferences: { storage: saved } });
    expect(prefs().theme).toBe("light");
    expect(useStore.getState().theme).toBe("light");
    expect(useStore.getState().themeId).toBe("nuocad");
    expect(JSON.parse(saved.data.get(STORAGE_KEY)!).preferences).toEqual({ theme: "light" });
    m.unmount();
    mount(runtime, "brand-night", { themes: [brand], preferences: { storage: mapStorage({}) } });
    expect(useStore.getState().theme).toBe("dark");
    expect(useStore.getState().themeId).toBe("brand-night");
  });

  // The host palette follows the preferences: the saved Light shows NuoCAD's palette, and once Restore page defaults
  // puts the appearance back to the host's (dark), the host's dark-only palette is shown again. Found in review
  // (Codex edge-case pass): the palette was fixed at mount, so Restore page defaults kept NuoCAD's.
  it("shows the host's palette again after Restore page defaults on the Appearance page", async () => {
    const { STORAGE_KEY, prefs } = await import("../src/ui/prefs.js");
    const { openPreferences, pressPrefsButton } = await import("../src/ui/dialogs/prefsPages.js");
    const brand = { id: "brand-night", label: "Brand Night", appearance: "dark" as const, colors: createVividThemeColors("dark", "#0b0e14", "#f59e0b") };
    const saved = mapStorage({ [STORAGE_KEY]: JSON.stringify({ preferences: { theme: "light" } }) });
    mount(heldRuntime().transport, "brand-night", { themes: [brand], preferences: { storage: saved } });
    expect(useStore.getState().themeId).toBe("nuocad");
    openPreferences("Appearance");
    pressPrefsButton("defaults");
    expect(prefs().theme).toBe("dark");
    expect(prefs().theme_id).toBe("brand-night");
    expect(useStore.getState().themeId).toBe("brand-night");
    pressPrefsButton("ok");
  });

  // A host storage whose unsubscribe throws must not stop the unmount halfway: the mount guard is released, the
  // page's root gets its theme back, and the next mount applies its theme afresh (the store still holds the last one,
  // so an unforced apply would skip it).
  it("unmounts fully when the host storage's unsubscribe throws, and applies the theme again on the next mount", () => {
    const page = document.documentElement;
    const data = new Map<string, string>();
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      subscribe: () => () => {
        throw new Error("host unsubscribe failed");
      },
    };
    const runtime = heldRuntime().transport;
    try {
      const first = mountNuoCAD(Object.assign(document.createElement("div")), { runtime, theme: "light", preferences: { storage } });
      expect(page.dataset["theme"]).toBe("light");
      expect(() => first.unmount()).not.toThrow();
      expect("theme" in page.dataset).toBe(false);
      expect(cadRule()).toBeUndefined();
      const second = mount(runtime, "light", { preferences: { storage } });
      expect(page.dataset["theme"]).toBe("light");
      expect(cadRule()).toContain("--accent:");
      second.unmount();
    } finally {
      page.removeAttribute("style");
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
