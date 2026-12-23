// How often the live 3D view asks for the design (src/mcp/app/viewer/pace.ts): each second while something happens, each
// fifth once a minute passed without news, and at once when the user comes back to an idle view.

import { describe, expect, it } from "vitest";
import { IDLE_AFTER_MS, Pace, POLL_FAILED_MS, POLL_IDLE_MS, POLL_MS } from "../src/mcp/app/viewer/pace.js";

describe("the live view's pace", () => {
  function paced() {
    let now = 1_000_000;
    return { pace: new Pace(() => now), wait: (ms: number) => void (now += ms) };
  }

  it("slows down after a minute of the same answer, and is back with the next change", () => {
    const { pace, wait } = paced();
    expect(pace.answered("a")).toBe(POLL_MS);
    wait(IDLE_AFTER_MS - 1);
    expect(pace.answered("a")).toBe(POLL_MS);
    wait(1);
    expect(pace.answered("a")).toBe(POLL_IDLE_MS);
    expect(pace.answered("b")).toBe(POLL_MS);
    wait(IDLE_AFTER_MS);
    expect(pace.answered("b")).toBe(POLL_IDLE_MS);
  });

  it("asks at once when the user touches a view gone idle, and only then", () => {
    const { pace, wait } = paced();
    pace.answered("a");
    expect(pace.touched()).toBe(false);
    wait(IDLE_AFTER_MS);
    expect(pace.touched()).toBe(true);
    expect(pace.touched()).toBe(false);
    expect(pace.answered("a")).toBe(POLL_MS);
  });

  it("waits longer after a poll that failed, and no less once idle", () => {
    const { pace, wait } = paced();
    expect(pace.failed()).toBe(POLL_FAILED_MS);
    wait(IDLE_AFTER_MS);
    expect(pace.failed()).toBe(POLL_IDLE_MS);
  });
});
