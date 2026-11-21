// Answers that can be overtaken (src/ui/latest.ts): the rule the store's previews, replay shows and growth previews and
// the narration's decodings share. Those features test it through their own behaviour (tests/ui.test.ts,
// tests/audio.test.ts); here it is tested alone.

import { describe, expect, it } from "vitest";
import { overtaking } from "../src/ui/latest.js";

describe("overtaking", () => {
  it("counts only the latest request's answer", () => {
    const o = overtaking();
    const first = o.begin();
    expect(first()).toBe(true);
    const second = o.begin();
    expect(first()).toBe(false);
    expect(second()).toBe(true);
  });

  it("drops a request that is cancelled, and counts the next one", () => {
    const o = overtaking();
    const asked = o.begin();
    o.cancel();
    expect(asked()).toBe(false);
    expect(o.begin()()).toBe(true);
  });

  it("lets watched work run side by side: none overtakes another or the request out", () => {
    const o = overtaking();
    const asked = o.begin();
    const a = o.watch(), b = o.watch();
    expect([asked(), a(), b()]).toEqual([true, true, true]);
  });

  it("overtakes watched work by a later request or a cancel", () => {
    const o = overtaking();
    const before = o.watch();
    o.begin();
    expect(before()).toBe(false);
    const after = o.watch();
    o.cancel();
    expect(after()).toBe(false);
    expect(o.watch()()).toBe(true);
  });

  it("keeps two of them apart", () => {
    const shows = overtaking(), growths = overtaking();
    const shown = shows.watch(), kept = growths.watch();
    growths.cancel();
    expect([shown(), kept()]).toEqual([true, false]);
  });
});
