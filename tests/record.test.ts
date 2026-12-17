// The calls-file recorder's demo rules (src/runtime/record.ts; "Feature demos" in
// docs/plans/2026-11-18-construction-replay.md): a calls file with a title is a demo, which names its group and order,
// captions every call and refuses none. The demos themselves are checked in tests/sessions.test.ts.

import { describe, expect, it } from "vitest";
import { demoProblem, isDemo, recordCalls, type CallsFile } from "../src/runtime/record.js";
import { kernel, solver } from "./support.js";

const sketch = { op: "sketch.create", params: { plane: "XY" } } as const;
const demo = (over: Partial<CallsFile> = {}): CallsFile => ({
  title: "Sketch basics",
  group: "Sketch drawing",
  order: 1,
  description: "a sketch",
  calls: [{ intent: "a sketch", say: "Every part starts with a sketch.", call: sketch }],
  ...over,
});

describe("demo calls files", () => {
  // Value: protects=what makes a calls file a demo and what a demo must carry: title, group, order, a description, a
  // caption per call, no refused call; fails_when=a demo without a caption or with a refusal passes, or a session (no
  // title) is held to the demo rules; why_new=the demo corpus is new (owner, 2026-12-13); seam=isDemo, demoProblem;
  // no_claim=how the caption is shown (step D2).
  // Value (read row): protects=a demo holds no read entry (an export between its steps), which it could not play or
  // caption; fails_when=the read check is dropped and the gallery lists a demo with a step that is no step;
  // why_new=reads and demos met in the merge of main; seam=none; no_claim=none beyond protects.
  it("names what a demo lacks, and leaves sessions alone", () => {
    expect(isDemo(demo())).toBe(true);
    expect(demoProblem(demo())).toBeNull();
    expect(isDemo({ description: "a session", calls: [] })).toBe(false);
    expect(demoProblem(demo({ title: " " }))).toMatch(/title/);
    const { group: _group, ...noGroup } = demo();
    expect(demoProblem(noGroup)).toMatch(/group/);
    expect(demoProblem(demo({ order: Number.NaN }))).toMatch(/order/);
    expect(demoProblem(demo({ description: "" }))).toMatch(/description/);
    expect(demoProblem(demo({ calls: [{ intent: "a sketch", call: sketch }] }))).toBe('call 0 ("a sketch") has no say: a demo captions every step');
    expect(demoProblem(demo({ calls: [{ intent: "a sketch", say: "s", refused: "Disabled", call: sketch }] }))).toMatch(/shows only what works/);
    expect(demoProblem(demo({ calls: [...demo().calls, { read: "file.save_mesh", intent: "an STL" }] }))).toBe('call 1 ("an STL") is a read: a demo plays steps; reads belong to tests/sessions/');
  });

  // Value: protects=the recorder refuses an unfit demo before it sends a call, and records a fit one like any session;
  // fails_when=recordCalls writes a log for a demo demoProblem rejects, or a demo records differently from a session;
  // why_new=the recorder's demo gate is new; seam=recordCalls; no_claim=the CLI's exit code (scripts/tests/run.sh).
  it("refuses an unfit demo and records a fit one", () => {
    const unfit = recordCalls(kernel, solver, demo({ calls: [{ intent: "a sketch", call: sketch }] }));
    expect(unfit).toEqual({ ok: false, what: 'call 0 ("a sketch") has no say: a demo captions every step' });
    const fit = recordCalls(kernel, solver, demo());
    const session = recordCalls(kernel, solver, { description: "a sketch", calls: [{ intent: "a sketch", call: sketch }] });
    expect(fit.ok && session.ok && fit.log === session.log).toBe(true);
  });
});
