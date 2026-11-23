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
      setTimeout(() => t.onmessage?.({ data: { id, body: rt!.handle(body) } }), 0);
    },
  };
  queueMicrotask(() => t.onmessage?.({ data: { kind: "ready" } }));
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
    const m = mountNuoCAD(el, { runtime: runtime(), preferences: { storage: s } });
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
    expect(prefsModule.prefs().escape_twice_finishes_sketch).toBe(false);
    expect(JSON.parse(s.data.get("nuocad.prefs")!).preferences.escape_twice_finishes_sketch).toBe(false);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await until(() => document.querySelector(".prefs") === null);
    expect(document.querySelector(".prefs")).toBeNull();
    expect(prefsModule.prefs().escape_twice_finishes_sketch).toBe(true);
    // Cancelled, it follows the default again rather than storing it (only the user's choices are kept).
    expect(JSON.parse(s.data.get("nuocad.prefs")!).preferences.escape_twice_finishes_sketch).toBeUndefined();
    (document.querySelector('.rbtn[title="Preferences (Ctrl+,)"]') as HTMLButtonElement).click();
    await until(() => document.querySelector(".prefs") !== null);
    expect(document.querySelector(".prefs")).not.toBeNull();
    expect(document.activeElement?.className).toBe("prefs-search"); // the keyboard went into the window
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

  // Value: protects=unmount taking the preferences' storage watcher with it; fails_when=a host's subscribe() is never
  // unsubscribed, so other tabs' writes keep reaching an app that is gone; why_new=review finding; seam=mountNuoCAD.
  it("stops watching the host's storage when unmounted", async () => {
    let listening = 0;
    const s: PrefsStorage = {
      getItem: () => null,
      setItem: () => {},
      subscribe() {
        listening++;
        return () => void listening--;
      },
    };
    const el = document.body.appendChild(document.createElement("div"));
    const m = mountNuoCAD(el, { runtime: runtime(), preferences: { storage: s } });
    await m.ready;
    expect(listening).toBe(1);
    m.unmount();
    expect(listening).toBe(0);
  });
});

