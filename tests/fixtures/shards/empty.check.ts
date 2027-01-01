// A suite whose list of cases came out empty, which vitest fails, in a file whose other test passes (tests/shards.test.ts).

import { describe, it } from "vitest";

it("passes", () => {});

describe("a suite with others", () => {
  it("passes too", () => {});
  describe("and an empty list", () => {
    it.each([])("has test %i", () => {});
  });
});
