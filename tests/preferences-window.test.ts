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
    await new Promise((r) => setTimeout(r, 100)); // the App's effects (installKeys) run after its first paint
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: ",", ctrlKey: true, bubbles: true }));
    await until(() => document.querySelector(".prefs") !== null);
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
    expect(JSON.parse(s.data.get("nuocad.prefs")!).preferences.escape_twice_finishes_sketch).toBe(true);
    (document.querySelector('.rbtn[title="Preferences (Ctrl+,)"]') as HTMLButtonElement).click();
    await until(() => document.querySelector(".prefs") !== null);
    expect(document.querySelector(".prefs")).not.toBeNull();
  });
});
