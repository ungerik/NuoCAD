// inspect.measure's count_only and limit/offset paging (upstream 711a833fe1 at b01cd9515700, its
// measure_and_document_inspect_count_and_page test): twelve 4 mm cubes, counted, paged and refused as upstream does.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { box, kernel, must, refused, solver } from "./support.js";

/** Upstream's twelve Part0..Part11, 4 mm cubes on a 10 mm grid of four columns (corner [(i % 4) * 10, (i / 4) * 10, 0]). */
function twelveParts(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  for (let i = 0; i < 12; i++) {
    const x = (i % 4) * 10;
    const y = Math.floor(i / 4) * 10;
    box(ops, { p0: [x, y], p1: [x + 4, y + 4], distance: 4, name: `Part${i}` });
  }
  return ops;
}

describe("inspect.measure count_only and paging", () => {
  // Value: protects=a count_only only known at run time is typed as either reply, so a script must check for bodies
  // before reading them; fails_when=the general overload types bodies as always there again and `r.bodies.map` compiles
  // and throws (tsc over tests fails on the unused @ts-expect-error); why_new=pre-landing review of the b01cd951 port;
  // seam=none; no_claim=spec/cad-api.ts's InspectOps (the same overloads, checked by tsc over spec/ only).
  it("types a count_only known only at run time as either reply", () => {
    const ops = twelveParts();
    const countOnly: boolean = ops.getState().steps.length > 0;
    const r = must(ops.inspect.measure({ count_only: countOnly }));
    // @ts-expect-error bodies is absent when count_only was true
    expect(r.bodies).toBeUndefined();
    expect(r).toEqual({ body_count: 12 });
  });

  // Value: protects=count_only answers {body_count} alone, limit/offset measure one page with body_count the number
  // matching, offset and truncated, and the plain reply carries body_count with no paging keys (upstream 711a833fe1);
  // fails_when=the page is cut wrong, body_count counts the page, or offset/truncated leak into the plain reply;
  // why_new=the keys were refused before this port; seam=none; no_claim=document.inspect's paging (not ported: NuoCAD
  // has no document.inspect).
  it("counts, pages and keeps the plain reply as upstream's", () => {
    const ops = twelveParts();
    const plain = must(ops.inspect.measure({}));
    expect(plain.body_count).toBe(12);
    expect(plain.bodies).toHaveLength(12);
    expect(plain).not.toHaveProperty("offset");
    expect(plain).not.toHaveProperty("truncated");

    expect(must(ops.inspect.measure({ count_only: true }))).toEqual({ body_count: 12 });
    expect(must(ops.inspect.measure({ body: "Part3", count_only: true }))).toEqual({ body_count: 1 });

    const last = must(ops.inspect.measure({ limit: 5, offset: 10 }));
    expect(last.bodies.map((b) => b.name)).toEqual(["Part10", "Part11"]);
    expect(last).toMatchObject({ body_count: 12, offset: 10, truncated: false });
    expect(last.bodies[0]!.measures.volume_mm3).toBeCloseTo(64, 6); // a 4 mm cube

    const first = must(ops.inspect.measure({ limit: 5 }));
    expect(first.bodies.map((b) => b.name)).toEqual(["Part0", "Part1", "Part2", "Part3", "Part4"]);
    expect(first).toMatchObject({ body_count: 12, offset: 0, truncated: true });

    const past = must(ops.inspect.measure({ offset: 20 }));
    expect(past).toEqual({ body_count: 12, bodies: [], offset: 20, truncated: false });

    // count_only does not read the page: limit and offset are checked but ignored.
    expect(must(ops.inspect.measure({ count_only: true, limit: 2, offset: 1 }))).toEqual({ body_count: 12 });
    // A read through the registry's generic entry gives the same reply.
    expect(must(ops.read("inspect.measure", { count_only: true }))).toEqual({ body_count: 12 });
  });

  // Value: protects=a limit under 1, a negative or fractional offset and a non-boolean count_only are BadParams at their
  // key (upstream read_limit, read_offset); fails_when=a bad page is clamped or throws; why_new=new keys; seam=none.
  it("refuses a limit under 1, an offset under 0 or not whole, and a count_only that is no boolean", () => {
    const ops = twelveParts();
    const pointer = (p: Record<string, unknown>) => refused(ops.read("inspect.measure", p), "BadParams").context["pointer"];
    expect(pointer({ limit: 0 })).toBe("/limit");
    expect(pointer({ limit: 1.5 })).toBe("/limit");
    expect(pointer({ limit: "5" })).toBe("/limit");
    expect(pointer({ offset: -1 })).toBe("/offset");
    expect(pointer({ offset: 1.5 })).toBe("/offset");
    expect(pointer({ count_only: "yes" })).toBe("/count_only");
    expect(refused(ops.read("inspect.measure", { limit: 0 }), "BadParams").what).toContain("a whole number of at least 1");
  });

  // Value: protects=a body name no body has is BadParams at /body listing the bodies with count_only and with a page too,
  // as without them; fails_when=count_only or paging answers before the name is checked, so an agent asking whether
  // "Part12" exists reads {body_count: 0} or an empty page instead of the refusal; why_new=the refusal of an unknown body
  // was only tested on the plain reply, and the count_only and paging branches were added beside that check;
  // seam=none; no_claim=upstream's exact wording of the list.
  it("refuses a body no body has, with count_only and with a page", () => {
    const ops = twelveParts();
    for (const extra of [{}, { count_only: true }, { limit: 2 }, { offset: 0 }]) {
      const e = refused(ops.inspect.measure({ body: "Part12", ...extra }), "BadParams");
      expect(e.context["pointer"], JSON.stringify(extra)).toBe("/body");
      expect(e.what, JSON.stringify(extra)).toContain("Part11");
    }
    // An empty design: the one body named is refused as well, the count not read.
    expect(refused(new PilotCadOps(kernel, solver).inspect.measure({ body: "A", count_only: true }), "BadParams").context["pointer"]).toBe("/body");
  });
});
