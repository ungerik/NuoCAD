// A failure as a file that fails the same way in another instance (src/kernel/client/reproduction.ts, docs/kernel-api.md,
// "Reproduction files").

import { describe, expect, it } from "vitest";
import { reproduce, reproductionOf } from "../../src/kernel/client/reproduction.js";
import type { KernelSession } from "../../src/kernel/client/instance.js";
import type { BodyId, Failure, Reproduction, Request } from "../../src/kernel/generated/api.js";
import { misfitOf } from "./conforms.js";
import { FLAT } from "./exercise.js";
import { openModule, stepFile } from "./module.js";

const instance = async () => (await openModule()).instance;
const box = (size: number): Request => ({ op: "primitive", solid: { kind: "box", size: [size, size, size] }, frame: FLAT });
const made = (s: KernelSession, r: Request): BodyId => {
  const done = s.run(r);
  if (!done.ok) throw new Error(done.failure.detail);
  return (done.value as { body: BodyId }).body;
};
const failed = (s: KernelSession, r: Request): Failure => {
  const done = s.run(r);
  if (done.ok) throw new Error(`${r.op} did not fail`);
  return done.failure;
};
/** What a failure says, without what differs from instance to instance. */
const said = ({ operation, kind, detail, input }: Failure) => ({ operation, kind, detail, input });
/** As it is read back from a file. */
const filed = (r: Reproduction): Reproduction => {
  expect(misfitOf(r, "Reproduction")).toBeNull();
  return JSON.parse(JSON.stringify(r)) as Reproduction;
};
const again = async (file: Reproduction): Promise<Failure> => {
  const r = reproduce(await instance(), file);
  if (r.ok) throw new Error("it did not fail again");
  return r.failure;
};

describe("a reproduction file", () => {
  it("of a session nobody traced holds the bodies the request names", async () => {
    const s = (await instance()).open();
    made(s, box(5));
    const body = made(s, box(10)), other = made(s, box(20)), request: Request = { op: "fillet", body, edges: "all", radius: 50, namedOn: [other] };
    const failure = failed(s, request), file = filed(reproductionOf(s, request, failure));
    expect(file).toMatchObject({ before: [], complete: true, missing: [], bodies: { ids: [body, other] } });
    expect(said(await again(file))).toEqual(said(failure));
  });

  it("after a trap says which bodies it lacks, and has them where the session was traced", async () => {
    for (const trace of [false, true]) {
      const s = (await instance()).open({ trace });
      const body = made(s, box(10)), request: Request = { op: "fail", how: "trap", body };
      const failure = failed(s, request), file = filed(reproductionOf(s, request, failure));
      expect(failure.kind).toEqual({ type: "crashed", retried: false });
      expect(file).toMatchObject(trace ? { complete: true, missing: [] } : { complete: false, missing: [body] });
      if (trace) expect((await again(file)).kind).toEqual(failure.kind);
      else expect(() => reproduce(null as never, file)).toThrow("the file lacks 1 of the bodies");
    }
  });

  it("of a traced session runs what it was asked in the same order, with its files, its failures and its releases", async () => {
    const s = (await instance()).open({ trace: true });
    const first = made(s, box(10));
    failed(s, { op: "fillet", body: first, edges: "all", radius: 50 });
    const read = s.run({ op: "readStep", file: stepFile(), up: "z", frame: "part" });
    if (!read.ok) throw new Error(read.failure.detail);
    s.release(first);
    const body = read.value.shapes[1]!.body as BodyId, request: Request = { op: "fillet", body, edges: "all", radius: 500 };
    const failure = failed(s, request), file = filed(reproductionOf(s, request, failure));
    expect(file.before.map((c) => [c.request.json && (c.request.json as Request).op, c.made.length, c.released.length])).toEqual([["primitive", 1, 0], ["fillet", 0, 0], ["readStep", read.value.shapes.length, 0]]);
    expect(file.bodies.ids).toEqual([]);
    expect(said(await again(file))).toEqual(said(failure));
  });

  it("of a traced session frees what was freed just before the request that failed", async () => {
    const s = (await instance()).open({ trace: true });
    const body = made(s, box(10));
    s.release(body);
    const request: Request = { op: "measure", body }, failure = failed(s, request), file = filed(reproductionOf(s, request, failure));
    expect(failure.kind).toEqual({ type: "refused", refusal: "missing" });
    expect(file).toMatchObject({ released: [body], complete: true });
    expect((await again(file)).kind).toEqual(failure.kind);
  });

  it("of a trap is the same after more was asked of the instance", async () => {
    const s = (await instance()).open({ trace: true });
    const body = made(s, box(10)), trap: Request = { op: "fail", how: "trap", body }, failure = failed(s, trap);
    const later: Request = { op: "measure", body }, refused = failed(s, later);
    expect(reproductionOf(s, trap, failure)).toMatchObject({ before: [{ made: [body] }], complete: true });
    expect(() => reproductionOf(s, later, refused)).toThrow("not the last one the session ran");
  });

  it("of a traced session is not for a request that differs in the sign of a zero", async () => {
    const s = (await instance()).open({ trace: true });
    const cube = (x: number): Request => ({ op: "primitive", solid: { kind: "box", size: [0, 1, 1] }, frame: { ...FLAT, origin: [x, 0, 0] } });
    const failure = failed(s, cube(-0));
    expect(reproductionOf(s, cube(-0), failure).complete).toBe(true);
    expect(() => reproductionOf(s, cube(0), failure)).toThrow("not the last one the session ran");
  });

  it("of a traced session keeps which body was freed when the caller goes on using its object", async () => {
    const s = (await instance()).open({ trace: true }), first = made(s, box(10)), second = made(s, box(20)), id = { ...first };
    s.release(id);
    Object.assign(id, second);
    const request: Request = { op: "measure", body: first }, file = filed(reproductionOf(s, request, failed(s, request)));
    expect(file.released).toEqual([first]);
    expect((await again(file)).detail).toBe("the kernel holds no such body");
  });

  it("is refused for a request that came after its session was closed, traced or not", async () => {
    const plain = (await instance()).open();
    plain.close();
    expect(() => reproductionOf(plain, box(10), failed(plain, box(10)))).toThrow("came after its session was closed");
    const s = (await instance()).open({ trace: true }), body = made(s, box(10)), late: Request = { op: "measure", body };
    const request: Request = { op: "fillet", body, edges: "all", radius: 50 }, failure = failed(s, request);
    s.close();
    expect(reproductionOf(s, request, failure).complete).toBe(true);
    expect(() => reproductionOf(s, late, failed(s, late))).toThrow("came after its session was closed");
    // The one before it still has its file.
    expect((await again(filed(reproductionOf(s, request, failure)))).kind).toEqual(failure.kind);
  });

  it("has the deadline a request was stopped at, from the trace or from the caller", async () => {
    for (const trace of [true, false]) {
      const s = (await instance()).open({ trace }), body = made(s, box(10)), request: Request = { op: "fillet", body, edges: "all", radius: 1 };
      const done = s.run(request, { deadlineMs: 0 });
      if (done.ok) throw new Error("it was not stopped");
      expect(done.failure.kind.type).toBe("stopped");
      if (!trace) expect(() => reproductionOf(s, request, done.failure)).toThrow("needs the budget it had");
      const file = filed(reproductionOf(s, request, done.failure, trace ? {} : { deadlineMs: 0 }));
      expect(file.deadlineMs).toBe(0);
      expect((await again(file)).kind.type).toBe("stopped");
    }
  });

  // As on a computer so slow that every deadline has passed: the file's own are set to 0.
  it("is not stopped at a deadline that the recorded session kept", async () => {
    const s = (await instance()).open({ trace: true }), first = made(s, box(10));
    const round = s.run({ op: "fillet", body: first, edges: "all", radius: 1 }, { deadlineMs: 600_000 });
    if (!round.ok) throw new Error(round.failure.detail);
    const request: Request = { op: "fillet", body: (round.value as { body: BodyId }).body, edges: "all", radius: 50 };
    const done = s.run(request, { deadlineMs: 600_000 });
    if (done.ok) throw new Error("it did not fail");
    const file = filed(reproductionOf(s, request, done.failure));
    expect([...file.before.map((c) => c.deadlineMs), file.deadlineMs]).toEqual([null, 600_000, 600_000]);
    const slow = { ...file, before: file.before.map((c) => ({ ...c, deadlineMs: c.deadlineMs && 0 })), deadlineMs: 0 };
    expect(said(await again(slow))).toEqual(said(done.failure));
  });

  it("stops where a body it needs is not made again, and does not run on another one", async () => {
    const s = (await instance()).open({ trace: true });
    const first = made(s, box(10)), body = made(s, box(20)), request: Request = { op: "fillet", body, edges: "all", radius: 50 };
    const file = filed(reproductionOf(s, request, failed(s, request)));
    // As if the first cube had failed now: the second would get its serial.
    const [one, two] = file.before, other = { ...file, before: [{ ...one!, request: { json: { op: "fail", how: "panic", body: null }, buffers: [] } }, two!, { ...two!, made: [], request: { json: { op: "measure", body: first }, buffers: [] } }] };
    const now = await instance();
    expect(() => reproduce(now, other)).toThrow("the replay went another way than the recorded session");
  });

  it("says that it lacks the bodies when they can't be written together", async () => {
    const s = (await instance()).open(), body = made(s, box(10)), other = made(s, box(20));
    const request: Request = { op: "fillet", body, edges: "all", radius: 50, namedOn: [other] }, failure = failed(s, request);
    const untraced = s.untraced.bind(s);
    s.untraced = ((r: Request) => (r.op === "writeBodies" && r.bodies.length > 1 ? { ok: false, failure } : untraced(r))) as typeof s.untraced;
    expect(reproductionOf(s, request, failure)).toMatchObject({ bodies: { ids: [], file: "" }, missing: [body, other], complete: false });
  });

  it("is refused where it is of another version, or its request was never sent", async () => {
    const s = (await instance()).open(), body = made(s, box(10)), request: Request = { op: "fillet", body, edges: "all", radius: NaN };
    const failure = failed(s, request);
    expect(failure.kind).toEqual({ type: "refused", refusal: "input" });
    expect(() => reproductionOf(s, request, failure)).toThrow("never sent");
    const file = reproductionOf(s, { ...request, radius: 50 } as Request, failure);
    expect(() => reproduce(null as never, { ...file, version: 2 })).toThrow("no reproduction file of version 1");
  });
});

describe("an answer that holds a number that is not finite", () => {
  it("is a failure, and leaves no body behind", async () => {
    const s = (await instance()).open(), body = made(s, box(10));
    const failure = failed(s, { op: "fail", how: "notFinite", body });
    expect(failure).toMatchObject({ kind: { type: "notBuilt" }, debug: { liveBodies: 1, given: [{ faces: 6, edges: 12 }] } });
    expect(failure.detail).toContain("finite");
    expect(made(s, box(3)).serial).toBeGreaterThan(body.serial);
  });
});
