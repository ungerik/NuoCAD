// A file that every shard runs a share of (tests/shards.ts), for tests/shards.test.ts, which starts vitest on it by
// itself: no run of the suite takes a *.check.ts.

import { afterAll, beforeAll, describe, expect, it } from "vitest";

it("stands alone", () => {});

describe("a suite with hooks", () => {
  let ready = false;
  beforeAll(() => {
    ready = true;
  });
  // What a hook prints says in which shards the suite ran.
  afterAll(() => console.log("the hooks ran"));
  it.each([1, 2])("has test %i", () => expect(ready).toBe(true));
  describe("and one within", () => {
    it("is found as well", () => expect(ready).toBe(true));
  });
});

it.skip("is skipped everywhere", () => expect.unreachable());

it.each(["a", "b", "c"])("is one of a list, %s", () => {});
