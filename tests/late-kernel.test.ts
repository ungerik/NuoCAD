// The runtime while OCCT still loads (src/runtime/answer.ts, lateKernel.ts): it says ready with the solver alone,
// answers what needs no solid, and keeps the rest, in order, until the kernel is there.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { GeometryKernel } from "../src/kernel/types.js";
import { serveLoading, type WorkerScope } from "../src/runtime/answer.js";
import { RuntimeClient, type Transport } from "../src/runtime/client.js";
import { lateKernel, needsKernel } from "../src/runtime/lateKernel.js";
import { PROTOCOL, type Connect, type OpCall, type Request, type Response } from "../src/runtime/protocol.js";
import { recordCalls, type CallsFile, type RecordedCall } from "../src/runtime/record.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { registerExtension } from "../src/lib/index.js";
import { defineCommand, object } from "../src/lib/sdk.js";
import { useStore } from "../src/ui/store.js";
import { kernel, solver } from "./support.js";

const never = new Promise<GeometryKernel>(() => undefined);

/** A runtime served in process whose kernel comes when `arrive` or `fail` is called. */
function serve() {
  const listeners: ((e: MessageEvent) => void)[] = [];
  const transport: Transport = { postMessage: (data) => queueMicrotask(() => listeners.forEach((l) => l({ data } as MessageEvent))), onmessage: null };
  const scope: WorkerScope = { postMessage: (data) => queueMicrotask(() => transport.onmessage?.({ data })), addEventListener: (_t, l) => void listeners.push(l) };
  let arrive!: () => void, fail!: (e: Error) => void;
  const coming = new Promise<GeometryKernel>((ok, no) => ((arrive = () => ok(kernel)), (fail = no)));
  const client = new RuntimeClient(transport);
  const served = serveLoading({ kernel: coming, solver: Promise.resolve(solver) }, {}, scope);
  return { client, transport, served, arrive, fail };
}

let revision = 0;
const mutate = (call: OpCall): Request => ({ kind: "mutate", mutation: { call, intent: "test", expectedRevision: revision } });
const landed = (r: Response): Response => {
  if (r.kind !== "mutated" || !r.ok) throw new Error(JSON.stringify(r).slice(0, 400));
  revision = r.snapshot.state.revision;
  return r;
};
const SKETCH: OpCall[] = [
  { op: "sketch.create", params: { plane: "XY" } },
  { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } },
  { op: "sketch.finish", params: {} },
];
const EXTRUDE: OpCall = { op: "solid.extrude", params: { distance: 20, name: "Box" } };

describe("a runtime whose kernel still loads", () => {
  it("answers sketches at once, and a solid once the kernel came, with what was sent after it behind it", async () => {
    revision = 0;
    const { client, served, arrive } = serve();
    await client.ready;
    expect(client.kernelLoading).toBe(true);
    for (const call of SKETCH) landed(await client.request(mutate(call)));

    const order: string[] = [];
    const solid = client.request(mutate(EXTRUDE)).then((r) => (order.push("extrude"), r));
    const after = client.request({ kind: "snapshot" }).then((r) => (order.push("snapshot"), r));
    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual([]);

    arrive();
    await Promise.all([served, client.kernel]);
    expect(client.kernelLoading).toBe(false);
    landed(await solid);
    const s = await after;
    expect(order).toEqual(["extrude", "snapshot"]);
    expect(s.kind === "snapshot" && s.snapshot.bodies.map((b) => b.name)).toEqual(["Box"]);
    const measured = await client.request({ kind: "measure" });
    expect(measured.kind === "measured" && measured.ok && measured.bodies[0]!.measures.volume_mm3).toBeCloseTo(24000, 6);
  });

  it("answers why when the kernel does not load after the hello, and keeps the sketch", async () => {
    revision = 0;
    const { client, fail } = serve();
    await client.ready;
    for (const call of SKETCH) landed(await client.request(mutate(call)));
    const solid = client.request(mutate(EXTRUDE));
    fail(new Error("HTTP 503"));
    await expect(client.kernel).rejects.toThrow("the CAD runtime did not start: HTTP 503");
    for (const r of [await solid, await client.request(mutate(EXTRUDE))]) expect(r.kind === "failed" && r.error.what).toContain("OpenCascade did not load: HTTP 503");
    const s = await client.request({ kind: "snapshot" });
    expect(s.kind === "snapshot" && s.snapshot.sketches).toHaveLength(1);
  });

  it("answers a batch of sketch commands at once, and one that builds a solid once the kernel came", async () => {
    revision = 0;
    const { client, arrive } = serve();
    await client.ready;
    const drawn = [
      { command: "sketch.create", params: { plane: "XY" } },
      { command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } },
      { command: "sketch.finish", params: {} },
    ];
    landed(await client.request(mutate({ op: "batch", steps: drawn })));
    let answered = false;
    const solid = client.request(mutate({ op: "batch", steps: [...drawn, { command: "solid.extrude", params: { distance: 20, name: "Box" } }] })).then((r) => ((answered = true), r));
    await new Promise((r) => setTimeout(r, 20));
    expect(answered).toBe(false);
    arrive();
    const r = landed(await solid);
    expect(r.kind === "mutated" && r.ok && r.snapshot.bodies.map((b) => b.name)).toEqual(["Box"]);
  });

  // Answered beside the design's requests (CadRuntime.aside), but building the solids it names takes the kernel.
  it("converts a solidcraft design once the kernel came, and says how far it is to the client that asked", async () => {
    const { client, arrive } = serve();
    await client.ready;
    const told: number[] = [];
    client.onPush((p) => p.kind === "design.converting" && told.push(p.done));
    const box = { id: 1, type: "box", name: "Box1", corner: [0, 0, 0], length: "2", width: "3", height: "4", operation: "new_body", body_names: ["A"] };
    const bytes = new TextEncoder().encode(JSON.stringify({ format: "solidcraft/102", name: "made", params: [], features: [box] }));
    let answered = false;
    const converted = client.request({ kind: "design.convert", bytes }).then((r) => ((answered = true), r));
    await new Promise((r) => setTimeout(r, 20));
    expect(answered).toBe(false);
    // Progress is told every so often: here the clock jumps on at each look.
    let clock = Date.now();
    const now = vi.spyOn(Date, "now").mockImplementation(() => (clock += 10_000));
    arrive();
    const r = await converted.finally(() => now.mockRestore());
    if (r.kind !== "design.converted" || !r.ok) throw new Error(JSON.stringify(r));
    expect(r.report).toMatchObject({ features: 1, converted: 1, left_out: [] });
    expect(told).toEqual([0]);
  });

  // sketch.edit runs whatever command it names (runtime.ts invoke), also from a client that names a solid's.
  it("holds a solid that is sent as a sketch edit", async () => {
    revision = 0;
    const { client, arrive } = serve();
    await client.ready;
    for (const call of SKETCH) landed(await client.request(mutate(call)));
    const solid = client.request(mutate({ op: "sketch.edit", command: "solid.extrude", params: { distance: 20, name: "Box" } } as unknown as OpCall));
    arrive();
    const r = landed(await solid);
    expect(r.kind === "mutated" && r.ok && r.snapshot.bodies.map((b) => b.name)).toEqual(["Box"]);
  });

  // An extension names itself, sketch.<something> included; only its code says whether its step builds a solid.
  it("holds an extension's step whatever the extension is called", async () => {
    const plate = defineCommand({
      id: "sketch.parts/plate",
      effects: "mutating",
      summary: "A plate.",
      params: object({}),
      result: object({}),
      build: () => [
        { local: "sketch", command: "sketch.create", params: { plane: "XY" } },
        { local: "outline", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } },
        { local: "finish", command: "sketch.finish", params: {} },
        { local: "body", command: "solid.extrude", params: { distance: 5, name: "Plate" } },
      ],
    });
    registerExtension({ id: "sketch.parts", version: "1.0.0", commands: [plate] });
    revision = 0;
    const { client, arrive } = serve();
    await client.ready;
    const step = client.request(mutate({ op: "execute", id: plate.id, params: {} }));
    await new Promise((r) => setTimeout(r, 20));
    arrive();
    const r = landed(await step);
    expect(r.kind === "mutated" && r.ok && r.snapshot.bodies.map((b) => b.name)).toEqual(["Plate"]);
  });

  // Every client works on the one design: an Open that waited while another client's edits went ahead of it would take
  // away what that client was told had landed.
  it("answers the requests of all clients in the order they came once one waits", async () => {
    revision = 0;
    const { client, transport, arrive } = serve();
    await client.ready;
    const empty = await client.request({ kind: "log" });
    if (empty.kind !== "log") throw new Error(empty.kind);
    const { port1, port2 } = new MessageChannel();
    transport.postMessage({ nuocad: PROTOCOL, kind: "connect", port: port2 } satisfies Connect);
    const other = new RuntimeClient(port1);
    try {
      await other.ready;
      const opened = client.request({ kind: "open", log: empty.log });
      let answered = false;
      const sketched = other.request(mutate(SKETCH[0]!)).then((r) => ((answered = true), r));
      await new Promise((r) => setTimeout(r, 20));
      expect(answered).toBe(false);
      arrive();
      expect((await opened).kind).not.toBe("failed");
      landed(await sketched);
      const s = await client.request({ kind: "snapshot" });
      expect(s.kind === "snapshot" && s.snapshot.sketches).toHaveLength(1);
    } finally {
      port1.close();
    }
  });

  // A further client of the runtime (an agent's server beside the app) listens on its own MessagePort.
  it("keeps a second client's requests waiting on its port, and drops them when the port closes", async () => {
    revision = 0;
    const { client, transport, arrive } = serve();
    await client.ready;
    for (const call of SKETCH) landed(await client.request(mutate(call)));
    const connect = () => {
      const { port1, port2 } = new MessageChannel();
      transport.postMessage({ nuocad: PROTOCOL, kind: "connect", port: port2 } satisfies Connect);
      return { port: port1, client: new RuntimeClient(port1) };
    };
    const leaving = connect(), staying = connect();
    try {
      for (const c of [leaving, staying]) await c.client.ready;
      expect(staying.client.kernelLoading).toBe(true);
      const sketches = await staying.client.request({ kind: "snapshot" });
      expect(sketches.kind === "snapshot" && sketches.snapshot.sketches).toHaveLength(1);

      void leaving.client.request(mutate({ op: "solid.extrude", params: { distance: 5, name: "Left behind" } }));
      const solid = staying.client.request(mutate(EXTRUDE));
      await new Promise((r) => setTimeout(r, 20));
      leaving.port.close();
      await new Promise((r) => setTimeout(r, 20));
      arrive();
      landed(await solid);
      const s = await client.request({ kind: "snapshot" });
      expect(s.kind === "snapshot" && s.snapshot.bodies.map((b) => b.name)).toEqual(["Box"]);
      expect(staying.client.kernelLoading).toBe(false);
    } finally {
      for (const c of [leaving, staying]) c.port.close();
    }
  });

  // The download may never end: what waited only behind the client that left (reading the design to save it) goes on.
  it("answers what waited behind a client that left, up to the next request that needs the kernel", async () => {
    revision = 0;
    const { client, transport, arrive } = serve();
    await client.ready;
    for (const call of SKETCH) landed(await client.request(mutate(call)));
    const { port1, port2 } = new MessageChannel();
    transport.postMessage({ nuocad: PROTOCOL, kind: "connect", port: port2 } satisfies Connect);
    const agent = new RuntimeClient(port1);
    try {
      await agent.ready;
      void agent.request({ kind: "measure" });
      await new Promise((r) => setTimeout(r, 20));
      const order: string[] = [];
      const log = client.request({ kind: "log" }).then((r) => (order.push("log"), r));
      const solid = client.request(mutate(EXTRUDE)).then((r) => (order.push("extrude"), r));
      const after = client.request({ kind: "snapshot" }).then((r) => (order.push("snapshot"), r));
      await new Promise((r) => setTimeout(r, 20));
      expect(order).toEqual([]);

      await agent.close();
      await vi.waitFor(() => expect(order).toEqual(["log"]));
      expect((await log).kind).toBe("log");
      await new Promise((r) => setTimeout(r, 20));
      expect(order).toEqual(["log"]);
      arrive();
      landed(await solid);
      const s = await after;
      expect(order).toEqual(["log", "extrude", "snapshot"]);
      expect(s.kind === "snapshot" && s.snapshot.bodies.map((b) => b.name)).toEqual(["Box"]);
    } finally {
      port1.close();
    }
  });

  it("drops what a client that left was waiting for", async () => {
    revision = 0;
    const { client, arrive, served } = serve();
    await client.ready;
    for (const call of SKETCH) landed(await client.request(mutate(call)));
    const solid = client.request(mutate(EXTRUDE));
    await client.close();
    expect((await solid).kind).toBe("failed");
    arrive();
    await served;
  });
});

/** A Worker as the browser has it: what the runtime posts reaches whoever listens then, and nobody later. */
class FakeWorker implements Transport {
  onmessage: Transport["onmessage"] = null;
  private readonly listeners: ((e: MessageEvent) => void)[] = [];
  readonly scope: WorkerScope = { postMessage: (data) => queueMicrotask(() => this.onmessage?.({ data })), addEventListener: (_t, l) => void this.listeners.push(l) };
  postMessage(data: unknown): void {
    queueMicrotask(() => this.listeners.forEach((l) => l({ data } as MessageEvent)));
  }
}

// The page starts the worker before the app's code is there (src/ui/boot.ts), and so may an embedding app: the hello of a
// runtime that was faster than the code is asked for again, or the app would wait for it for ever.
describe("a client made after the runtime said hello", () => {
  afterEach(() => vi.unstubAllGlobals());
  const later = () => new Promise((r) => setTimeout(r, 5));

  it.each([["still loads", true], ["is there", false]])("starts when the kernel %s", async (_, loading) => {
    vi.stubGlobal("Worker", FakeWorker);
    const worker = new FakeWorker();
    void serveLoading({ kernel: loading ? never : Promise.resolve(kernel), solver: Promise.resolve(solver) }, {}, worker.scope);
    await later();
    const client = new RuntimeClient(worker);
    await client.ready;
    expect(client.kernelLoading).toBe(loading);
    if (!loading) await client.kernel;
    expect((await client.request({ kind: "snapshot" })).kind).toBe("snapshot");
  });

  it("hears why the runtime did not start", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    const worker = new FakeWorker();
    void serveLoading({ kernel: never, solver: Promise.reject(new Error("HTTP 404")) }, {}, worker.scope);
    await later();
    await expect(new RuntimeClient(worker).ready).rejects.toThrow("the CAD runtime did not start: HTTP 404");
  });

  it("hears that OpenCascade did not load before it was made", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    const worker = new FakeWorker();
    void serveLoading({ kernel: later().then(() => Promise.reject(new Error("HTTP 404"))), solver: Promise.resolve(solver) }, {}, worker.scope);
    await later();
    await later();
    const client = new RuntimeClient(worker);
    await client.ready;
    await expect(client.kernel).rejects.toThrow("the CAD runtime did not start: HTTP 404");
    expect(client.kernelLoading).toBe(false);
    expect((await client.request({ kind: "snapshot" })).kind).toBe("snapshot"); // sketches are answered all the same
  });

  it("hears one hello when it was there first, and asked too", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    const worker = new FakeWorker();
    const client = new RuntimeClient(worker);
    const pushed = vi.fn();
    client.onPush(pushed);
    void serveLoading({ kernel: Promise.resolve(kernel), solver: Promise.resolve(solver) }, {}, worker.scope);
    await client.kernel;
    await later();
    expect(client.kernelLoading).toBe(false);
    expect(pushed).not.toHaveBeenCalled();
    expect((await client.request({ kind: "snapshot" })).kind).toBe("snapshot");
  });
});

// The failure may come while the app still waits for its first snapshot: it is shown as any failed start is, and not lost
// between the hello, which said that OpenCascade loads, and the app looking whether it still does.
describe("the app, when OpenCascade fails before its first snapshot came", () => {
  it("says why it did not start, also when it is mounted again", async () => {
    let fail!: (e: Error) => void;
    const listeners: ((e: MessageEvent) => void)[] = [];
    const scope: WorkerScope = { postMessage: (data) => queueMicrotask(() => transport.onmessage?.({ data })), addEventListener: (_t, l) => void listeners.push(l) };
    const deliver = (data: unknown) => listeners.forEach((l) => l({ data } as MessageEvent));
    const transport: Transport = {
      postMessage: (data) => {
        if ((data as { body?: Request }).body?.kind !== "snapshot") return deliver(data);
        fail(new Error("HTTP 503"));
        setTimeout(() => deliver(data), 5);
      },
      onmessage: null,
    };
    void serveLoading({ kernel: new Promise((_, no) => (fail = no)), solver: Promise.resolve(solver) }, {}, scope);
    try {
      for (const mounted of ["first", "again"]) {
        await useStore.getState().connect(transport);
        expect(useStore.getState(), mounted).toMatchObject({ ready: false, kernelLoading: false, startError: "the CAD runtime did not start: HTTP 503" });
      }
    } finally {
      useStore.setState({ startError: null });
    }
  });
});

describe("the app, while OpenCascade still loads", () => {
  afterEach(() => useStore.setState({ startError: null }));

  it("is ready to sketch, and stops saying that solids still load once they came", async () => {
    const { transport, arrive } = serve();
    await useStore.getState().connect(transport);
    expect(useStore.getState()).toMatchObject({ ready: true, kernelLoading: true, startError: null });
    arrive();
    await vi.waitFor(() => expect(useStore.getState().kernelLoading).toBe(false));
    expect(useStore.getState()).toMatchObject({ ready: true, startError: null });
  });

  it("says why when OpenCascade fails after the app was ready", async () => {
    const { transport, fail } = serve();
    await useStore.getState().connect(transport);
    expect(useStore.getState().ready).toBe(true);
    fail(new Error("HTTP 503"));
    await vi.waitFor(() => expect(useStore.getState()).toMatchObject({ ready: false, kernelLoading: false, startError: "the CAD runtime did not start: HTTP 503" }));
  });
});

// Every recording's calls up to the first that waits for the kernel, on a runtime that has none: the log they write is
// the one they write with it. A command let through that reaches OCCT fails here, naming the kernel's method.
describe("what is answered before the kernel came never reaches it", () => {
  const files = ["tests/sessions", "demos"].flatMap((dir) => readdirSync(dir).filter((f) => f.endsWith(".calls.json")).map((f) => path.join(dir, f)));
  const idOf = (c: RecordedCall): string => ("command" in c.call ? c.call.command : "id" in c.call ? c.call.id : c.call.op);
  const prefixes = files.flatMap((f) => {
    const file = JSON.parse(readFileSync(f, "utf8")) as CallsFile;
    const end = file.calls.findIndex((c) => !("call" in c) || needsKernel({ kind: "mutate", mutation: { call: c.call, intent: "", expectedRevision: 0 } }));
    const calls = file.calls.slice(0, end < 0 ? undefined : end) as RecordedCall[];
    return calls.length ? [{ name: path.basename(f, ".calls.json"), file: { description: file.description, calls } }] : [];
  });
  // The shortest recordings that between them use every command: more of them say the same again.
  const ids = new Set<string>();
  const early = prefixes
    .sort((x, y) => x.file.calls.length - y.file.calls.length)
    .filter((e) => {
      const known = ids.size;
      for (const c of e.file.calls) ids.add(idOf(c));
      return ids.size > known;
    });
  let late: GeometryKernel;
  beforeAll(() => void (late = lateKernel(never).kernel));

  it("covers the sketch and parameter commands", () => {
    expect(ids.size).toBeGreaterThan(40);
    expect([...ids].some((id) => id.startsWith("parameters."))).toBe(true);
  });

  it("construction planes on the origin planes, a sketch on one, amended, undone and redone", () => {
    const calls: OpCall[] = [
      { op: "execute", id: "construct.plane.offset", params: { base: "XY", offset: 12, name: "Shelf" } },
      { op: "execute", id: "construct.plane.at_angle", params: { base: "XZ", axis: "X", angle: 30, name: "Slant" } },
      { op: "sketch.create", params: { plane: "$0" } },
      SKETCH[1]!,
      SKETCH[2]!,
      { op: "amend", stepId: "$0", params: { base: "XY", offset: 15, name: "Shelf" } },
      { op: "undo" },
      { op: "redo" },
    ];
    const file: CallsFile = { description: "planes", calls: calls.map((call) => ({ call, intent: "test" })) };
    expect(calls.some((call) => needsKernel(mutate(call)))).toBe(false);
    const without = recordCalls(late, solver, file);
    expect(without).toEqual(recordCalls(kernel, solver, file));
    expect(without).toMatchObject({ ok: true, log: expect.any(String) });
  });

  // The Parameters window reads its list again after every change: held back, it would hold back the sketch behind it.
  it("the reads of sketches and parameters", () => {
    const READS: Record<string, Record<string, unknown>> = {
      "parameters.list": {},
      "parameters.users": { name: "width" },
      "parameters.export": { format: "csv" },
      "sketch.inspect": {},
      "sketch.solve": {},
      "sketch.solver_report": {},
      "sketch.picture": {},
      "sketch.export_dxf": {},
      "sketch.drawing_bounds": { text: '<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm" viewBox="0 0 10 10"><path d="M0 0H10V10Z"/></svg>' },
    };
    const answers = (k: GeometryKernel) => {
      let n = 1; // the same ids for both
      const rt = new CadRuntime(k, solver, { now: () => 0, random: () => (n = (n * 16807) % 2147483647) / 2147483647 });
      const width: OpCall = { op: "execute", id: "parameters.add", params: { name: "width", expression: "40 mm" } };
      for (const call of [width, SKETCH[0]!, SKETCH[1]!]) {
        const r = rt.handle({ kind: "mutate", mutation: { call, intent: "test", expectedRevision: rt.ops.revision } });
        expect(r.kind === "mutated" && r.ok, JSON.stringify(call)).toBe(true);
      }
      return Object.entries(READS).map(([id, params]) => rt.handle({ kind: "read", id, params }));
    };
    const without = answers(late);
    expect(without).toEqual(answers(kernel));
    Object.entries(READS).forEach(([id, params], i) => {
      expect(needsKernel({ kind: "read", id, params }), id).toBe(false);
      expect(without[i], id).toMatchObject({ kind: "read", ok: true });
    });
    expect(needsKernel({ kind: "read", id: "inspect.clearance", params: {} })).toBe(true);
  });

  it.each(early)("$name", ({ file }) => {
    const without = recordCalls(late, solver, file);
    expect(without).toEqual(recordCalls(kernel, solver, file));
    expect(without.ok).toBe(true);
  });
});
