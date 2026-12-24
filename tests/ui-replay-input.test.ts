// A calls file replayed in the app (src/ui/agent/replayInput.ts), over an in-process runtime: its calls go through the
// store a dialog's edits take, and mean what they mean in the headless recorder.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { CallsFile } from "../src/runtime/record.js";
import type { UiEndpoint } from "../src/mcp/ui.js";
import { replayInApp } from "../src/ui/agent/replayInput.js";
import { useStore } from "../src/ui/store.js";
import { connected } from "./ui-support.js";

const noInput: UiEndpoint = { input: () => Promise.reject(new Error("the file has no input steps")) };

describe("a calls file replayed in the app", () => {
  // The session amends a step twice with the same words: without `current_names` they mean the body the step recorded,
  // with it the body called that now. A dialog's edits always mean the second.
  it("reads an amend's body names as the file says, not as a dialog's edit", async () => {
    await connected();
    const file = JSON.parse(readFileSync(new URL("./sessions/amend-current-names.calls.json", import.meta.url), "utf8")) as CallsFile;
    expect(await replayInApp(file, noInput)).toEqual({ ok: true, steps: file.calls.length });
    // The design ends as the headless recorder left it.
    const golden = JSON.parse(readFileSync(new URL("./sessions/amend-current-names.golden.json", import.meta.url), "utf8")) as { entries: { fingerprint: { bodies: { name: string; volume: number }[] } }[] };
    const want = golden.entries.at(-1)!.fingerprint.bodies, got = useStore.getState().snapshot!.state.bodies;
    expect(got.map((b) => b.name)).toEqual(want.map((b) => b.name));
    got.forEach((b, i) => expect(b.measures.volume_mm3).toBeCloseTo(want[i]!.volume, 3));
  });
});
