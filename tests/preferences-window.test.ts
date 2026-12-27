// @vitest-environment happy-dom
// Preferences in the mounted app (src/ui/mount.tsx, src/ui/dialogs/Preferences.tsx): the host's `preferences` option,
// the stored Theme over the mount's default theme, and the window as a person uses it (Ctrl+, a checkbox, Esc), with
// what it changed written to the storage at once. Each test loads the app's modules afresh, as a new page would.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Transport } from "../src/runtime/client.js";
import type { Envelope, Request } from "../src/runtime/protocol.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import type { MountedNuoCAD } from "../src/ui/mount.js";
import type { PrefsStorage } from "../src/ui/prefs.js";
import { kernel, solver } from "./support.js";

let mountNuoCAD: typeof import("../src/ui/mount.js").mountNuoCAD;
let resolvedTheme: typeof import("../src/ui/mount.js").resolvedTheme;
let useStore: typeof import("../src/ui/store.js").useStore;
let prefsModule: typeof import("../src/ui/prefs.js");

beforeEach(async () => {
  vi.resetModules();
  ({ mountNuoCAD, resolvedTheme } = await import("../src/ui/mount.js"));
  ({ useStore } = await import("../src/ui/store.js"));
  prefsModule = await import("../src/ui/prefs.js");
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

function storage(initial: Record<string, string> = {}): PrefsStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

const live: MountedNuoCAD[] = [];
afterEach(() => {
  for (const m of live.splice(0)) m.unmount();
  document.body.innerHTML = "";
});

/** Ctrl+, until the window opens: the App installs its key listeners in an effect after its first paint (installVoice
 *  in the same pass), and Ctrl+, does nothing while the window is open, so a press before then is simply repeated. */
async function openWithCtrlComma(): Promise<void> {
  await until(() => {
    if (document.querySelector(".prefs") === null) document.body.dispatchEvent(new KeyboardEvent("keydown", { key: ",", ctrlKey: true, bubbles: true }));
    return document.querySelector(".prefs") !== null;
  });
  expect(document.querySelector(".prefs")).not.toBeNull();
}

/** React renders on its own schedule: wait until `check` holds (or give up after a while). */
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
}

describe("Preferences in the mounted app", () => {
  // Value: protects=mountNuoCAD's `preferences` option (a host's storage and key) and the Theme preference: a stored
  // choice wins over the mount's `theme`, which is only the default; System follows the OS (dark when it does not say);
  // fails_when=the mount's theme overrides the user's choice, the host's key is ignored, or System maps the wrong way;
  // why_new=Preferences are new; seam=mountNuoCAD; no_claim=matchMedia's change events (happy-dom has none to send).
  it("reads the host's storage, and a stored Theme wins over the mount's default", async () => {
    const s = storage({ "host:prefs": JSON.stringify({ preferences: { theme: "light" } }) });
    const el = document.body.appendChild(document.createElement("div"));
    live.push(mountNuoCAD(el, { runtime: runtime(), theme: "dark", preferences: { storage: s, key: "host:prefs" } }));
    expect(useStore.getState().theme).toBe("light");
    expect(document.documentElement.dataset["theme"]).toBe("light");
    prefsModule.setPref("theme", "dark");
    expect(useStore.getState().theme).toBe("dark");
    expect(JSON.parse(s.data.get("host:prefs")!).preferences.theme).toBe("dark");
    expect([resolvedTheme("system", true), resolvedTheme("system", false), resolvedTheme("system", null), resolvedTheme("light", true)]).toEqual(["dark", "light", "dark", "light"]);
  });

  // Value: protects=the window as a person uses it: Ctrl+, opens it, a checkbox changes its setting at once (and the
  // storage), Esc puts it back and closes; the gear opens it too; fails_when=the window does not open, a change waits
  // for OK, or Esc keeps it; why_new=Preferences are new; seam=real keyboard and click events on the mounted app.
  it("opens with Ctrl+, changes a setting at once, and Esc puts it back", async () => {
    const s = storage();
    const el = document.body.appendChild(document.createElement("div"));
    const rt = runtime();
    const m = mountNuoCAD(el, { runtime: rt, preferences: { storage: s } });
    live.push(m);
    await m.ready;
    await until(() => document.querySelector(".appbar") !== null);
    await openWithCtrlComma();
    expect(document.querySelector(".prefs-head h2")?.textContent).toBe("Appearance");
    const sketchPage = [...document.querySelectorAll<HTMLButtonElement>(".prefs-page")].find((b) => b.textContent === "Sketch")!;
    sketchPage.click();
    await until(() => document.querySelector(".prefs-head h2")?.textContent === "Sketch");
    const label = [...document.querySelectorAll(".pcheck")].find((l) => l.textContent === "Double Esc finishes the sketch")!;
    (label.querySelector("input") as HTMLInputElement).click();
    expect(prefsModule.prefs().escape_twice_finishes_sketch).toBe(true);
    expect(JSON.parse(s.data.get("nuocad.prefs")!).preferences.escape_twice_finishes_sketch).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await until(() => document.querySelector(".prefs") === null);
    expect(document.querySelector(".prefs")).toBeNull();
    expect(prefsModule.prefs().escape_twice_finishes_sketch).toBe(false);
    // Cancelled, it follows the default again rather than storing it (only the user's choices are kept).
    expect(JSON.parse(s.data.get("nuocad.prefs")!).preferences.escape_twice_finishes_sketch).toBeUndefined();
    (document.querySelector('.rbtn[title="Preferences (Ctrl+,)"]') as HTMLButtonElement).click();
    await until(() => document.querySelector(".prefs") !== null);
    expect(document.querySelector(".prefs")).not.toBeNull();
    expect(document.activeElement?.className).toBe("prefs-search"); // the keyboard went into the window
  });

  // Value: protects=the Navigation page as a person uses it (prefs/navigation.rs orbit_style): the Turntable | Free
  // segments set `free_orbit`, the free-orbit key's choices set `free_orbit_key`, and the arcball's sensitivity is
  // dimmed until the arcball is on; each change is stored at once; fails_when=a segment or choice does not reach its
  // setting or the storage, or the slider takes input while the arcball is off; why_new=the page is new; seam=real
  // clicks on the mounted app; no_claim=what the settings do (tests/orbit.test.ts).
  it("sets the orbit style on the Navigation page", async () => {
    const s = storage();
    const el = document.body.appendChild(document.createElement("div"));
    const rt = runtime();
    const m = mountNuoCAD(el, { runtime: rt, preferences: { storage: s } });
    live.push(m);
    await m.ready;
    await until(() => document.querySelector(".appbar") !== null);
    await openWithCtrlComma();
    [...document.querySelectorAll<HTMLButtonElement>(".prefs-page")].find((b) => b.textContent === "Navigation")!.click();
    await until(() => document.querySelector(".prefs-head h2")?.textContent === "Navigation");
    const segment = (group: string, text: string) => [...document.querySelectorAll<HTMLButtonElement>(`[aria-label="${group}"] button`)].find((b) => b.textContent === text)!;
    expect(segment("Orbit", "Turntable").getAttribute("aria-checked")).toBe("true");
    segment("Orbit", "Free").click();
    expect(prefsModule.prefs().free_orbit).toBe(true);
    expect(JSON.parse(s.data.get("nuocad.prefs")!).preferences.free_orbit).toBe(true);
    await until(() => segment("Orbit", "Free").getAttribute("aria-checked") === "true");
    segment("Free orbit while holding", "Alt/Option").click();
    expect(prefsModule.prefs().free_orbit_key).toBe("alt");
    const slider = document.querySelector<HTMLInputElement>('input[aria-label="Arcball sensitivity"]')!;
    expect(slider.disabled).toBe(true);
    const arcball = [...document.querySelectorAll(".pcheck")].find((l) => l.textContent === "Rounded Arcball (FreeCAD)")!;
    (arcball.querySelector("input") as HTMLInputElement).click();
    await until(() => !slider.disabled);
    expect(slider.disabled).toBe(false);
    expect(document.querySelector('input[aria-label="Arcball sensitivity"] + .psample')?.textContent).toBe("2.00×");
  });

  // Value: protects=the window being modal for the keys that listen ahead of it: Ctrl+, does not start it over at its
  // first page, V typed into it is a letter for the search and no voice note, Space presses the button it is on, and a
  // decimals field cleared to type another number changes nothing until it holds one; fails_when=the file keys or the
  // voice key run behind the window, Space goes to the search, or Backspace sets 0 decimals; why_new=review findings;
  // seam=real keyboard and input events on the mounted app.
  it("keeps the app's keys behind it, and takes what is typed into it", async () => {
    const el = document.body.appendChild(document.createElement("div"));
    const m = mountNuoCAD(el, { runtime: runtime(), preferences: { storage: storage() } });
    live.push(m);
    await m.ready;
    await until(() => document.querySelector(".appbar") !== null);
    const { PAGES, usePrefsWindow } = await import("../src/ui/dialogs/prefsPages.js");
    const { useVoice } = await import("../src/ui/voice.js");
    await openWithCtrlComma();
    const page = (name: string) => [...document.querySelectorAll<HTMLButtonElement>(".prefs-page")].find((b) => b.textContent === name)!;
    page("Sketch").click();
    await until(() => document.querySelector(".prefs-head h2")?.textContent === "Sketch");
    page("Sketch").focus();
    page("Sketch").dispatchEvent(new KeyboardEvent("keydown", { key: ",", ctrlKey: true, bubbles: true }));
    expect(PAGES[usePrefsWindow.getState().page]!.id).toBe("Sketch"); // not started over at Appearance
    page("Sketch").dispatchEvent(new KeyboardEvent("keydown", { key: "v", code: "KeyV", bubbles: true }));
    expect(useVoice.getState().recording).toBeNull();
    expect(usePrefsWindow.getState().filter).toBe("v");
    usePrefsWindow.setState({ filter: "" });
    const ok = document.querySelector<HTMLButtonElement>(".prefs-footer .btn.ok")!;
    const space = new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true, cancelable: true });
    ok.dispatchEvent(space);
    expect(space.defaultPrevented).toBe(false); // the button's own Space press goes ahead
    expect(usePrefsWindow.getState().filter).toBe("");

    page("Design").click();
    await until(() => document.querySelector('input[aria-label="Length decimals"]') !== null);
    const field = document.querySelector<HTMLInputElement>('input[aria-label="Length decimals"]')!;
    const type = (text: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    };
    type("");
    expect(prefsModule.prefs().length_decimals).toBe(2);
    type("4");
    expect(prefsModule.prefs().length_decimals).toBe(4);
  });

  // Value: protects=every setting's tooltip as drawn, on every page (upstream #32503): the row's hover text is there
  // whatever kind of control it has; fails_when=a kind of row leaves its help out, as the decimals fields did; why_new=
  // solidcraft port at 0b976da3; seam=the mounted window's `.prow` titles.
  it("shows a tooltip on every setting", async () => {
    const root = document.body.appendChild(document.createElement("div"));
    const m = mountNuoCAD(root, { runtime: runtime(), preferences: { storage: storage() } });
    live.push(m);
    await m.ready;
    await until(() => document.querySelector(".appbar") !== null);
    const { PAGES } = await import("../src/ui/dialogs/prefsPages.js");
    await openWithCtrlComma();
    for (const page of PAGES) {
      const rows = page.sections.flatMap((s) => s.rows).filter((r) => r.kind !== "compute");
      if (rows.length === 0) continue; // the Compute & MCP page draws controls of its own (ComputePage.tsx)
      [...document.querySelectorAll<HTMLButtonElement>(".prefs-page")].find((b) => b.textContent === page.label)!.click();
      await until(() => document.querySelector(".prefs-head h2")?.textContent === page.label);
      const drawn = [...document.querySelectorAll<HTMLElement>(".prow")].filter((r) => r.title.trim() !== "").length;
      expect(drawn, page.label).toBe(rows.length);
    }
  });

  // Value: protects=the default storage's watch (prefs.ts watch without a subscribe: the browser's `storage` event on
  // the page's localStorage): another tab's write under the key is taken up, while another key, the same key in
  // sessionStorage, or the key removed (the site's data cleared) leave this tab's settings; stopped, it hears nothing;
  // fails_when=the listener is never added, drops its key or storageArea check (another app's or sessionStorage's
  // writes change NuoCAD's settings), takes a removal as "all defaults", or outlives its stop; why_new=coverage audit
  // (only a host's subscribe() was driven); seam=none (a real StorageEvent on the window); no_claim=cross-tab delivery
  // by a real browser.
  it("takes up another tab's write to localStorage through the storage event", () => {
    localStorage.clear();
    const stop = prefsModule.configurePrefsStorage();
    const send = (key: string, value: string | null, area: Storage = localStorage) => window.dispatchEvent(new StorageEvent("storage", { key, newValue: value, storageArea: area }));
    const written = (v: Partial<import("../src/ui/prefs.js").Prefs>) => JSON.stringify({ preferences: v });
    send("nuocad.prefs", written({ angle_decimals: 4 }));
    expect(prefsModule.prefs().angle_decimals).toBe(4);
    send("other.app", written({ angle_decimals: 5 }));
    send("nuocad.prefs", written({ angle_decimals: 6 }), sessionStorage);
    send("nuocad.prefs", null);
    expect(prefsModule.prefs().angle_decimals).toBe(4);
    stop();
    send("nuocad.prefs", written({ angle_decimals: 0 }));
    expect(prefsModule.prefs().angle_decimals).toBe(4);
    localStorage.clear();
  });

  // Value: protects=Esc in the window while searching (prefs_window.rs drive_search): the first Esc clears the search
  // and keeps the window and the change made in it; the next Esc cancels; Up and Down move through the results and
  // Enter opens the one under the cursor; fails_when=the window's key handler cancels on the first Esc (losing the
  // change with the search), or the arrows do not reach the results; why_new=coverage audit (searchKey's Escape and
  // the window's key order were not driven); seam=real keyboard events on the mounted app.
  it("clears a search with the first Esc and cancels with the next", async () => {
    const el = document.body.appendChild(document.createElement("div"));
    const m = mountNuoCAD(el, { runtime: runtime(), preferences: { storage: storage() } });
    live.push(m);
    await m.ready;
    await until(() => document.querySelector(".appbar") !== null);
    const { PAGES, usePrefsWindow } = await import("../src/ui/dialogs/prefsPages.js");
    await openWithCtrlComma();
    prefsModule.setPref("angle_decimals", 3);
    const search = document.querySelector<HTMLInputElement>(".prefs-search")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "decimals");
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await until(() => document.querySelector(".prefs-path") !== null);
    const press = (key: string) => search.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    press("ArrowDown");
    press("ArrowDown");
    press("ArrowUp");
    expect(usePrefsWindow.getState().cursor).toBe(0);
    press("Escape");
    await until(() => document.querySelector(".prefs-path") === null);
    expect(usePrefsWindow.getState().filter).toBe("");
    expect(document.querySelector(".prefs")).not.toBeNull();
    expect(prefsModule.prefs().angle_decimals).toBe(3);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "angle");
    search.dispatchEvent(new Event("input", { bubbles: true }));
    press("Enter");
    expect([PAGES[usePrefsWindow.getState().page]!.id, usePrefsWindow.getState().reveal?.label]).toEqual(["Design", "Angle decimals"]);
    press("Escape");
    await until(() => document.querySelector(".prefs") === null);
    expect(document.querySelector(".prefs")).toBeNull();
    expect(prefsModule.prefs().angle_decimals).toBe(1);
  });

  // Value: protects=unmount taking the preferences' storage watcher with it; fails_when=a host's subscribe() is never
  // unsubscribed, so other tabs' writes keep reaching an app that is gone; why_new=review finding; seam=mountNuoCAD.
  it("stops watching the host's storage when unmounted", async () => {
    const watched: string[] = [];
    const s: PrefsStorage = {
      getItem: () => null,
      setItem: () => {},
      subscribe(key) {
        watched.push(key);
        return () => {
          const idx = watched.indexOf(key);
          if (idx >= 0) watched.splice(idx, 1);
        };
      },
    };
    const el = document.body.appendChild(document.createElement("div"));
    const rt = runtime();
    const m = mountNuoCAD(el, { runtime: rt, preferences: { storage: s } });
    await m.ready;
    expect(watched.sort()).toEqual(["nuocad.prefs", "nuocad.storage.v1", "nuocad.themes"]);
    m.unmount();
    expect(watched).toEqual([]);
    // Mounted again on the same storage, it watches again.
    const again = mountNuoCAD(el, { runtime: rt, preferences: { storage: s } });
    await again.ready;
    expect(watched).toContain("nuocad.storage.v1");
    again.unmount();
    expect(watched).toEqual([]);
  });
  // Value: protects=the window being modal for the keyboard and over menus: while it is open every other part of the
  // app is inert (no Tab or Shift+Tab into it, no button pressed behind it), an open menu closes when it opens, and the
  // focus goes back when it closes; fails_when=a background control stays focusable or a menu keeps taking Esc and Enter
  // behind the window; why_new=review findings p1/outside-voice#1 and p1/red-team#1; seam=real DOM on the mounted app;
  // no_claim=a real browser's Tab order (happy-dom does not move focus on Tab).
  it("makes the rest of the app inert while open, and closes an open menu", async () => {
    const el = document.body.appendChild(document.createElement("div"));
    const m = mountNuoCAD(el, { runtime: runtime(), preferences: { storage: storage() } });
    live.push(m);
    await m.ready;
    await until(() => document.querySelector(".appbar") !== null);
    const file = document.querySelector<HTMLButtonElement>(".appbar .file")!;
    file.click();
    await until(() => document.querySelector(".menu") !== null);
    expect(document.querySelector(".menu")).not.toBeNull();
    await openWithCtrlComma();
    await until(() => document.querySelector(".menu") === null);
    expect(document.querySelector(".menu")).toBeNull();
    const app = document.querySelector(".app")!;
    const behind = [...app.children].filter((c) => !c.classList.contains("prefs-backdrop"));
    expect(behind.length).toBeGreaterThan(0);
    expect(behind.every((c) => c.hasAttribute("inert"))).toBe(true);
    expect(document.querySelector(".prefs-backdrop")!.hasAttribute("inert")).toBe(false);
    document.querySelector<HTMLButtonElement>(".prefs-footer .btn.ok")!.click();
    await until(() => document.querySelector(".prefs") === null);
    expect(behind.some((c) => c.isConnected && c.hasAttribute("inert"))).toBe(false);
  });
});

