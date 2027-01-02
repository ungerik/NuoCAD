// The package's entries (src/lib, docs/library.md) as an embedding app uses them: a runtime loaded with
// loadCadRuntime opens a project file and builds it; serveRuntime answers a RuntimeClient over a transport, as it does
// in a host's worker; and the entries a host loads without a DOM import nothing of the app.

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CadRuntime, DesignOps, loadCadRuntime, readProject, RuntimeClient, type Transport } from "../src/lib/index.js";
import type { Envelope, Request, Response } from "../src/lib/sdk.js";
import { serveRuntime, type WorkerScope } from "../src/lib/worker.js";
import libConfig from "../vite.lib.config.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const PLATE = path.join(ROOT, "tests/sessions/plate.nuocad");
/** The plate's body after its last entry (tests/sessions/plate.golden.json). */
const PLATE_VOLUME_MM3 = 19585.398163397447;

function openPlate(runtime: CadRuntime): Response {
  const read = readProject(new Uint8Array(fs.readFileSync(PLATE)));
  if (!read.ok) throw new Error(read.error.what);
  return runtime.handle({ kind: "open", log: read.project.log });
}

function measuredVolume(r: Response): number {
  if (r.kind !== "measured" || !r.ok) throw new Error(`expected a measure, got ${JSON.stringify(r)}`);
  expect(r.bodies.map((b) => b.name)).toEqual(["Body1"]);
  return r.bodies[0]!.measures.volume_mm3!;
}

describe("nuocad (the core entry)", () => {
  it("loads a runtime that opens and builds a project file", async () => {
    const runtime = await loadCadRuntime();
    const opened = openPlate(runtime);
    expect(opened.kind === "opened" && opened.ok).toBe(true);
    expect(measuredVolume(runtime.handle({ kind: "measure" }))).toBeCloseTo(PLATE_VOLUME_MM3, 6);
  });

  // Value: protects=a host cannot edit the replay memo's own step results (editing a read edge midpoint and then
  // filleting built 23,965.66 mm³ where a fresh replay builds 23,982.83, Codex review 2026-12-18); fails_when=the
  // zero-copy read the runtime uses goes back onto DesignOps or into src/lib/index.ts; why_new=it was a public
  // getter on this branch before the review; seam=none; no_claim=that JavaScript cannot reach a TypeScript-private
  // field (getState's copies are tested in tests/cadops-edges.test.ts "hands out copies").
  it("offers a host no way into the replay memo's step results", async () => {
    const lib: Record<string, unknown> = await import("../src/lib/index.js");
    expect(Object.keys(lib)).not.toContain("replaySteps");
    expect("stepResults" in DesignOps.prototype).toBe(false);
  });

  it("shares OCCT and the sketch solver between runtimes and keeps their documents apart", async () => {
    const a = await loadCadRuntime();
    const b = await loadCadRuntime();
    openPlate(a);
    const r = b.handle({ kind: "measure" });
    expect(r.kind === "measured" && r.ok && r.bodies.length).toBe(0);
  });
});

/** Two ends of an in-process channel: the worker's scope and the client's transport, delivering asynchronously as
 *  postMessage does. `toWorker` delivers a message to the scope's listeners at once, as the host's own code would post
 *  it to the worker. */
function channel(): { scope: WorkerScope; transport: Transport; toWorker(data: unknown): void } {
  const listeners: ((e: MessageEvent) => void)[] = [];
  const toWorker = (data: unknown): void => {
    for (const l of listeners) l({ data } as MessageEvent);
  };
  const transport: Transport = {
    postMessage: (data) => queueMicrotask(() => toWorker(data)),
    onmessage: null,
  };
  const scope: WorkerScope = {
    postMessage: (data) => queueMicrotask(() => transport.onmessage?.({ data })),
    addEventListener: (_type, l) => void listeners.push(l),
  };
  return { scope, transport, toWorker };
}

describe("nuocad/worker", () => {
  it("serves the runtime to a RuntimeClient, as in a host's Web Worker", async () => {
    const { scope, transport } = channel();
    const client = new RuntimeClient(transport);
    await serveRuntime({}, {}, scope);
    await client.ready;
    const read = readProject(new Uint8Array(fs.readFileSync(PLATE)));
    if (!read.ok) throw new Error(read.error.what);
    const opened = await client.request({ kind: "open", log: read.project.log });
    expect(opened.kind === "opened" && opened.ok).toBe(true);
    expect(measuredVolume(await client.request({ kind: "measure" }))).toBeCloseTo(PLATE_VOLUME_MM3, 6);
  });

  // Value: protects=serveRuntime ignores a message that is no request envelope (the host's own code shares the worker),
  // so the worker raises no error event that the client would read as the runtime gone, and later requests are still
  // answered; fails_when=the envelope is destructured unguarded again; why_new=review finding (red-team, serve.ts);
  // seam=none; no_claim=what a host should post to its worker.
  it("ignores a message that is no request envelope and keeps answering", async () => {
    const { scope, transport, toWorker } = channel();
    const client = new RuntimeClient(transport);
    await serveRuntime({}, {}, scope);
    for (const data of [null, 42, "hello", { id: "x", body: {} }, { id: 1 }, { nuocad: 1, id: "x", body: {} }]) expect(() => toWorker(data)).not.toThrow();
    expect((await client.request({ kind: "measure" })).kind).toBe("measured");
  });

  // Value: protects=the protocol's tag: a host message shaped like a request ({id, body: {kind: "new"}}) is not answered,
  // so it cannot clear the open design, and a host message reaching the client before the hello is not taken for the
  // hello; fails_when=serve.ts or client.ts stops checking `nuocad` (the host's message clears the design, or ready
  // resolves early and the first request is posted to a worker still loading and never answered); why_new=review finding
  // of the package (TODOS "Mark the worker protocol as NuoCAD's"); seam=none; no_claim=a host that forges the tag.
  it("answers only tagged requests, and waits for a tagged hello", async () => {
    const { scope, transport, toWorker } = channel();
    const client = new RuntimeClient(transport);
    transport.onmessage!({ data: { kind: "ready" } }); // the host's own message, before the runtime's hello
    let early = false;
    void client.ready.then(() => (early = true));
    await new Promise((r) => setTimeout(r, 0));
    expect(early).toBe(false);
    await serveRuntime({}, {}, scope);
    await client.ready;
    const read = readProject(new Uint8Array(fs.readFileSync(PLATE)));
    if (!read.ok) throw new Error(read.error.what);
    await client.request({ kind: "open", log: read.project.log });
    toWorker({ id: 99, body: { kind: "new" } }); // shaped like a request, without the tag
    expect(measuredVolume(await client.request({ kind: "measure" }))).toBeCloseTo(PLATE_VOLUME_MM3, 6);
  });

  it("answers a malformed request with a value, not silence", async () => {
    const { scope, transport } = channel();
    const client = new RuntimeClient(transport);
    await serveRuntime({}, {}, scope);
    const r = await client.request({ kind: "no such request" } as unknown as Request);
    expect(r.kind).toBe("failed");
  });

  it("reports a runtime that does not start in its hello, so ready rejects", async () => {
    const { scope, transport } = channel();
    const client = new RuntimeClient(transport);
    // A fresh module load would read this path; OCCT and the sketch solver are loaded already in this process, so the failure
    // is simulated through the options instead: a random source that throws when the runtime mints its operation prefix.
    void serveRuntime({}, { random: () => { throw new Error("no randomness"); } }, scope);
    await expect(client.ready).rejects.toThrow("the CAD runtime did not start: no randomness");
  });

  // Value: protects=serveRuntime's last guard: an answer the worker cannot post (a DataCloneError) is still answered,
  // as `failed` under the request's id, and the meshes that lost answer carried are sent again with the next snapshot;
  // fails_when=the catch stops posting or drops the id (the client's request never resolves), or drops forgetHeld (the
  // client, which never received the opened design's meshes, is sent a snapshot naming mesh m1 without its triangles
  // and draws no body); why_new=the guard lived in the app's worker.ts, which no test could load (self, ?url imports),
  // and serveRuntime now takes the scope; seam=none; no_claim=a real structured-clone failure (postMessage throws here).
  it("answers a request whose answer cannot be posted, and sends that answer's meshes again", async () => {
    const { scope, transport } = channel();
    const post = scope.postMessage;
    let lost: Response | null = null;
    scope.postMessage = (message) => {
      const { body } = message as Envelope<Response>;
      if (lost === null && body?.kind === "opened") {
        lost = body;
        throw new Error("DataCloneError: the answer could not be cloned");
      }
      post(message);
    };
    const client = new RuntimeClient(transport);
    await serveRuntime({}, {}, scope);
    const read = readProject(new Uint8Array(fs.readFileSync(PLATE)));
    if (!read.ok) throw new Error(read.error.what);
    expect(await client.request({ kind: "open", log: read.project.log })).toMatchObject({
      kind: "failed",
      error: { code: "Internal", what: expect.stringContaining("could not be cloned") },
    });
    const opened = lost as Response | null;
    if (opened?.kind !== "opened" || !opened.ok) throw new Error(`expected the lost answer to be an opened design, got ${JSON.stringify(opened)}`);
    const meshIds = opened.snapshot.bodies.map((b) => b.meshId);
    expect(meshIds).toHaveLength(1);
    // A mutation that leaves the plate's body as it is: its snapshot sends only the meshes the client does not hold.
    const r = await client.request({ kind: "mutate", mutation: { call: { op: "sketch.create", params: { plane: "XY" } }, intent: "a sketch", expectedRevision: opened.snapshot.state.revision } });
    if (r.kind !== "mutated" || !r.ok) throw new Error(`expected a mutation, got ${JSON.stringify(r)}`);
    expect(Object.keys(r.snapshot.meshes)).toEqual(meshIds);
  });
});

describe("nuocad/worker: further clients over a MessagePort", () => {
  /** A worker serving the runtime, its UI client on the scope, and a second client connected over a port. */
  async function twoClients(): Promise<{ ui: RuntimeClient; agent: RuntimeClient; port: MessagePort }> {
    const { scope, transport, toWorker } = channel();
    const ui = new RuntimeClient(transport);
    const { port1, port2 } = new MessageChannel();
    const served = serveRuntime({}, {}, scope);
    toWorker({ nuocad: 1, kind: "connect", port: port2 }); // before the runtime loaded: answered once it has
    await served;
    const agent = new RuntimeClient(port1);
    await Promise.all([ui.ready, agent.ready]);
    return { ui, agent, port: port1 };
  }

  // Value: protects=a second client of one runtime (an agent's server beside the UI): its own hello on the port, the
  // same document, a change through it pushed to the UI and not back to itself, and its own held meshes (a snapshot to
  // the agent carries the meshes the UI already holds); fails_when=connect is ignored or answered before the runtime
  // loaded, the push goes to the wrong client or none, or the held set stays shared (the agent is sent a body without
  // its triangles); why_new=further clients are new (docs/plans/2026-11-22-mcp-library.md, "The server a host builds");
  // seam=none; no_claim=Electron's MessageChannelMain (the host adapts it).
  it("answers a second client on the same document and pushes each one's changes to the other", async () => {
    const { ui, agent, port } = await twoClients();
    try {
      const pushedToUi: unknown[] = [];
      const pushedToAgent: unknown[] = [];
      ui.onPush((p) => pushedToUi.push(p));
      agent.onPush((p) => pushedToAgent.push(p));
      const read = readProject(new Uint8Array(fs.readFileSync(PLATE)));
      if (!read.ok) throw new Error(read.error.what);
      const opened = await ui.request({ kind: "open", log: read.project.log });
      if (opened.kind !== "opened" || !opened.ok) throw new Error("the plate did not open");
      expect(Object.keys(opened.snapshot.meshes)).toHaveLength(1);
      // The agent holds no mesh yet: its snapshot carries the body's, though the UI holds it.
      const seen = await agent.request({ kind: "snapshot" });
      if (seen.kind !== "snapshot") throw new Error("no snapshot");
      expect(Object.keys(seen.snapshot.meshes)).toEqual(Object.keys(opened.snapshot.meshes));
      const revision = seen.snapshot.state.revision;
      await vi.waitFor(() => expect(pushedToAgent).toEqual([{ kind: "revision", revision, document: 1 }]));
      const r = await agent.request({ kind: "mutate", mutation: { call: { op: "sketch.create", params: { plane: "XY" } }, intent: "a sketch", expectedRevision: revision } });
      expect(r.kind === "mutated" && r.ok).toBe(true);
      await vi.waitFor(() => expect(pushedToUi).toEqual([{ kind: "revision", revision: revision + 1, document: 1 }]));
      expect(pushedToAgent).toHaveLength(1); // not told of its own change
    } finally {
      port.close();
    }
  });

  // Value: protects=a client gone without a goodbye (the agent's process crashed, its window closed) ends the replay it
  // began, through the port's close event: until then the UI's change is refused with a fix that says to wait, after
  // it the UI's change runs again; fails_when=serve.ts stops listening for the port's close (the design stays locked
  // until the worker restarts, every edit refused), or the UI is refused as the replay's owner (told to end a replay it
  // cannot end); why_new=only RuntimeClient's own close event and the in-process disconnect were covered; seam=a
  // MessageChannel whose agent end closes; no_claim=engines that never fire the close event (RuntimeClient.close covers them).
  it("ends the replay a client began when its port closes", async () => {
    const { ui, agent, port } = await twoClients();
    expect(await agent.request({ kind: "replay.begin" })).toMatchObject({ kind: "replay.begun", ok: true });
    const sketch = { kind: "preview", call: { op: "sketch.create", params: { plane: "XY" } } } as const;
    expect(await ui.request(sketch)).toMatchObject({ kind: "preview", ok: false, error: { code: "Disabled", fix: expect.stringMatching(/^wait/) } });
    port.close(); // no disconnect request first
    await vi.waitFor(async () => expect(await ui.request(sketch)).toMatchObject({ kind: "preview", ok: true }));
    const landed = await ui.request({ kind: "mutate", mutation: { call: sketch.call, intent: "a sketch", expectedRevision: 0 } });
    expect(landed).toMatchObject({ kind: "mutated", ok: true });
  });

  it("pushes nothing for a request that changes nothing", async () => {
    const { ui, agent, port } = await twoClients();
    try {
      const pushed: unknown[] = [];
      ui.onPush((p) => pushed.push(p));
      await agent.request({ kind: "measure" });
      await agent.request({ kind: "mutate", mutation: { call: { op: "solid.extrude", params: { distance: 5 } }, intent: "refused: no sketch", expectedRevision: 0 } });
      await new Promise((r) => setTimeout(r, 10));
      expect(pushed).toEqual([]);
    } finally {
      port.close();
    }
  });
});

describe("the runtime's commands, describe and check messages", () => {
  // Value: protects=what a server in another process learns of the commands (list_commands, describe_command and an
  // external command's check answered through the protocol): the registry's reads with their summaries and schemas,
  // the commands implemented by hand with the schema the overlay holds, the filter's patterns, and
  // refusals with the nearest id; fails_when=a command is missing or listed twice, a schema is not the registry's, or
  // check runs nothing of the definition's validation; why_new=the messages are new (docs/plans/2026-11-22-mcp-library.md,
  // "Commands listed across processes"); seam=CadRuntime.handle; no_claim=commands registered at run time (step E2).
  it("lists, describes and checks commands", async () => {
    const runtime = await loadCadRuntime();
    const all = runtime.handle({ kind: "commands" });
    if (all.kind !== "commands") throw new Error(JSON.stringify(all));
    expect(all.registry).toBeGreaterThan(0);
    const ids = all.list.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(all.list.find((c) => c.id === "sketch.inspect")).toMatchObject({ effects: "read-only", signature: "sketch.inspect(sketch?)" });
    expect(all.list.find((c) => c.id === "solid.extrude")).toMatchObject({ effects: "mutating", summary: expect.stringMatching(/^Extrudes /), signature: expect.stringMatching(/^solid\.extrude\(distance\?/) });
    const sketch = runtime.handle({ kind: "commands", filter: ["sketch.*", "inspect.measure"] });
    if (sketch.kind !== "commands") throw new Error(JSON.stringify(sketch));
    expect(sketch.list.every((c) => c.id.startsWith("sketch.") || c.id === "inspect.measure")).toBe(true);
    expect(sketch.list.map((c) => c.id)).toContain("inspect.measure");
    expect(sketch.list.map((c) => c.id)).not.toContain("solid.extrude");

    const d = runtime.handle({ kind: "describe", id: "inspect.measure" });
    if (d.kind !== "described" || !d.ok) throw new Error(JSON.stringify(d));
    expect(d.command).toMatchObject({ registered: true, effects: "read-only", params: { type: "object" } });
    expect(d.command.result).not.toBeNull();
    const e = runtime.handle({ kind: "describe", id: "solid.extrude" });
    if (e.kind !== "described" || !e.ok) throw new Error(JSON.stringify(e));
    expect(e.command).toMatchObject({ registered: false, params: { type: "object", properties: { extent: { enum: ["distance", "symmetric", "through_all"] } } } });
    expect(e.command.supported.length).toBeGreaterThan(0);
    expect(e.command.rejected.length).toBeGreaterThan(0);
    expect(runtime.handle({ kind: "describe", id: "sketch.inspekt" })).toMatchObject({ ok: false, error: { code: "UnknownCommand", fix: "did you mean sketch.inspect?" } });

    expect(runtime.handle({ kind: "check", id: "inspect.measure", params: { body: "Plate" } })).toEqual({ kind: "checked", ok: true, params: { body: "Plate" } });
    expect(runtime.handle({ kind: "check", id: "inspect.measure", params: { bodies: 1 } })).toMatchObject({ ok: false, error: { code: "BadParams", context: { pointer: "/bodies" } } });
    expect(runtime.handle({ kind: "check", id: "solid.extrude", params: { distance: 5, depth: 1 } })).toMatchObject({ ok: false, error: { code: "BadParams", context: { pointer: "/depth" } } });
    expect(runtime.handle({ kind: "check", id: "nope.nope", params: {} })).toMatchObject({ ok: false, error: { code: "UnknownCommand" } });
  });
});

/** The relative imports of a source file, resolved to files (a `.js` specifier names its `.ts` or `.tsx`, or a built file).
 *  A relative import with a bundler query (`?raw`, `?worker`) does not resolve, unless `bundler` names its file without the
 *  query. */
function importsOf(file: string, bundler = false): { local: string[]; bare: string[] } {
  const text = fs.readFileSync(file, "utf8");
  const local: string[] = [];
  const bare: string[] = [];
  for (const m of text.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?(?:[^"';]*?\sfrom\s+)?"([^"]+)"/g)) {
    const spec = m[1]!;
    if (/^(?:import|export)\s+type\s/.test(m[0].trim())) continue; // erased: loads nothing
    if (!spec.startsWith(".")) {
      bare.push(spec);
      continue;
    }
    const base = path.resolve(path.dirname(file), (bundler ? spec.replace(/\?.*$/, "") : spec).replace(/\.js$/, ""));
    const found = [".ts", ".tsx", "", ".js"].map((ext) => base + ext).find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
    if (!found) throw new Error(`${path.relative(ROOT, file)}: cannot resolve ${spec}`);
    local.push(found);
  }
  return { local, bare };
}

/** Every file an entry loads, and the packages they load. `bundler` follows the imports a bundler resolves (the UI's
 *  `?raw` and `?worker` imports) and reads imports from script files only. */
function closure(entry: string, bundler = false): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const todo = [path.join(ROOT, entry)];
  while (todo.length) {
    const f = todo.pop()!;
    if (files.has(f)) continue;
    files.add(f);
    if (bundler && !/\.[jt]sx?$/.test(f)) continue; // a stylesheet, an icon table: loads nothing a host must resolve
    const { local, bare } = importsOf(f, bundler);
    todo.push(...local);
    for (const b of bare) packages.add(b);
  }
  return { files, packages };
}

it("nuocad/viewer loads without the editor store, a CAD runtime, WebGL or the kernel", () => {
  const { files, packages } = closure("src/lib/viewer.ts", true);
  expect([...files].map((f) => path.relative(ROOT, f)).filter((f) => /^src\/(ui\/(store|App|mount)\.|runtime\/|kernel\/(module|load-module)\.)/.test(f))).toEqual([]);
  expect([...packages].filter((p) => /^(zustand|three|@react-three)/.test(p))).toEqual([]);
});

describe("the entries a host loads without a DOM", () => {
  // Value: protects=nuocad/mcp stays the tools layer alone (docs/plans/2026-11-22-mcp-library.md, "Package"): no MCP SDK,
  // and none of the op layer, kernel or solver, so a server in another process than the runtime (an Electron main
  // process) loads no WebAssembly; fails_when=a tools module imports cadops, the registry or a kernel module for a helper
  // (matchesCommand did live in src/runtime/commands.ts) or the SDK; why_new=the entry is new; seam=none;
  // no_claim=types, which load nothing.
  it("src/lib/mcp.ts loads no MCP SDK, op layer, kernel or solver", () => {
    const { files, packages } = closure("src/lib/mcp.ts");
    expect([...packages].filter((p) => p.startsWith("@modelcontextprotocol"))).toEqual([]);
    const outside = [...files].map((f) => path.relative(ROOT, f)).filter((f) => !f.startsWith("src/mcp/") && !f.startsWith("src/lib/"));
    // src/util modules are leaves with no imports, as src/ops/roles.ts is, which src/view/names.ts reads roles with.
    // src/view/selectNames.ts is a leaf too: the select commands' names, without what they do.
    // src/view/orbit.ts and the vector arithmetic it uses turn a camera's eye and target into angles (#33683).
    // src/view/pictureStyles.ts is a leaf: the names of a picture's styles and what each draws.
    // src/ops/failures.ts and src/kernel/types.ts are how a kernel failure reads as data: an error class and sentences.
    expect(outside.sort()).toEqual(["src/geom/vec3.ts", "src/kernel/types.ts", "src/ops/errors.ts", "src/ops/failures.ts", "src/ops/ids.ts", "src/ops/partFiles.ts", "src/ops/roles.ts", "src/util/base64.ts", "src/util/clip.ts", "src/util/error.ts", "src/util/json.ts", "src/util/sha256.ts", "src/view/names.ts", "src/view/orbit.ts", "src/view/pictureStyles.ts", "src/view/selectNames.ts"]);
  });

  // src/mcp/cli.ts: what nuocad-mcp loads past its dynamic import, which closure() does not follow.
  for (const entry of ["src/lib/index.ts", "src/lib/sdk.ts", "src/lib/worker.ts", "src/lib/mcp.ts", "src/lib/mcp-server.ts", "src/lib/nuocad-mcp.ts", "src/mcp/cli.ts", "src/lib/nuocad-bridge.ts"]) {
    it(`${entry} loads nothing of the app and no UI package`, () => {
      const { files, packages } = closure(entry);
      expect([...files].map((f) => path.relative(ROOT, f)).filter((f) => f.startsWith("src/ui/"))).toEqual([]);
      expect(
        [...packages].filter((p) =>
          /^(react|react-dom|three|@react-three|zustand|@base-ui|@fontsource-variable|class-variance-authority|lucide-react|tailwind-merge)(\/|$)/.test(
            p,
          ),
        ),
      ).toEqual([]);
      expect([...packages].filter((p) => p.includes("?"))).toEqual([]); // no bundler-only imports (?url, ?raw)
    });
  }
});

/** Runs the repository's tsc: its exit code and the lines it printed. */
function tsc(...args: string[]): Promise<{ code: number; lines: string[] }> {
  return new Promise((resolve, reject) => {
    execFile(path.join(ROOT, "node_modules/.bin/tsc"), args, { cwd: ROOT, maxBuffer: 1 << 26 }, (error, stdout, stderr) => {
      if (error && typeof error.code !== "number") reject(error); // did not start, or was killed
      else resolve({ code: error ? Number(error.code) : 0, lines: (stdout + stderr).split("\n").filter(Boolean) });
    });
  });
}

// The offline part of scripts/package-check.sh's type check, which runs only on a release: a host that checks its
// libraries (skipLibCheck false) reads every declaration the entries reach, and those of the packages they name. An
// exported signature with another package's type in it once gave such a host 353 errors in that package's own declarations. Under
// nodenext a relative import in a reached declaration also needs its `.js` extension, which src/ui mostly leaves out.
describe("the declarations a host type-checks", () => {
  it("check without skipLibCheck through package.json's exports, and read no package but the listed ones", async () => {
    // Check the React example separately so a React type imported by the core still fails here.
    const host = /\ncat >"\$HOST\/src\/host\.ts" <<'EOF'\n([\s\S]*?\n)EOF\n/.exec(fs.readFileSync(path.join(ROOT, "scripts/package-check.sh"), "utf8"))?.[1];
    if (!host) throw new Error("scripts/package-check.sh writes no src/host.ts");
    const viewer = /\ncat >"\$HOST\/src\/viewer\.ts" <<'EOF'\n([\s\S]*?\n)EOF\n/.exec(fs.readFileSync(path.join(ROOT, "scripts/package-check.sh"), "utf8"))?.[1];
    if (!viewer) throw new Error("scripts/package-check.sh writes no src/viewer.ts");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-declarations-"));
    try {
      const emitted = await tsc("-p", "tsconfig.lib.json", "--outDir", path.join(dir, "dist/types"));
      expect(emitted).toEqual({ code: 0, lines: [] });
      // Beside a copy of package.json the host's "nuocad" is this package itself, resolved through its exports.
      fs.copyFileSync(path.join(ROOT, "package.json"), path.join(dir, "package.json"));
      fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"), "dir");
      fs.writeFileSync(path.join(dir, "host.ts"), host);
      fs.writeFileSync(path.join(dir, "viewer.ts"), viewer);
      const check = async (moduleResolution: string, module: string, entry: string, expected: string[]): Promise<void> => {
        const config = path.join(dir, `tsconfig.${entry}.${moduleResolution}.json`);
        const compilerOptions = { target: "es2022", module, moduleResolution, strict: true, noEmit: true, skipLibCheck: false, lib: ["es2022", "dom"], types: [] };
        fs.writeFileSync(config, JSON.stringify({ compilerOptions, files: [entry] }));
        const { code, lines } = await tsc("-p", config, "--listFiles");
        // Before the errors, as it names the cause of the many a leaked package brings. The whole list, as the linked
        // node_modules also holds development packages, which a host does not have. The MCP SDK brings zod and
        // json-schema-typed; @typescript holds the compiler's own lib files.
        const packages = new Set(lines.flatMap((l) => /^\/.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(l)?.[1] ?? []));
        expect([...packages].filter((p) => !p.startsWith("@typescript/")).sort(), `${entry} ${moduleResolution}`).toEqual(expected);
        expect(lines.filter((l) => l.includes("error TS")).slice(0, 5), moduleResolution).toEqual([]);
        expect(code, moduleResolution).toBe(0);
      };
      for (const [resolution, module] of [["bundler", "esnext"], ["nodenext", "nodenext"]] as const) {
        await Promise.all([
          check(resolution, module, "host.ts", ["@modelcontextprotocol/sdk", "json-schema-typed", "zod", "zustand"]),
          check(resolution, module, "viewer.ts", ["@types/react", "csstype"]),
        ]);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

// Value: protects=the three files that must agree for the package to install (package.json's exports, the entries
// vite.lib.config.ts builds and the directory tsconfig.lib.json writes declarations to) and the build settings a host
// depends on (dependencies and peers left as imports, so OCCT loads once; relative asset URLs); fails_when=an entry is
// added or renamed in one file only, a declaration path or the stylesheet's name drifts, a peer or a subpath of one
// (react-dom/client) gets bundled, or the base goes absolute (the UI's project-reading worker 404s in a host);
// why_new=the package build is new; seam=none; no_claim=that the built files run (scripts/package-check.sh does).
describe("vite.lib.config.ts, tsconfig.lib.json and package.json's exports", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
    exports: Record<string, string | { types: string; import: string }>;
    bin: Record<string, string>;
    dependencies: Record<string, string>;
    peerDependencies: Record<string, string>;
  };
  const tsLib = JSON.parse(fs.readFileSync(path.join(ROOT, "tsconfig.lib.json"), "utf8").replace(/^\s*\/\/.*$/gm, "")) as {
    compilerOptions: { rootDir: string; outDir: string };
    include: string[];
    exclude?: string[];
  };
  const build = libConfig.build!;
  const allEntries = (build.lib as { entry: Record<string, string> }).entry;
  /** The entries package.json's bin runs: commands, not imports. */
  const bins = Object.keys(allEntries).filter((name) => Object.values(pkg.bin).includes(`./${build.outDir}/${name}.js`));
  const lib = { ...(build.lib as { entry: Record<string, string>; cssFileName: string }), entry: Object.fromEntries(Object.entries(allEntries).filter(([name]) => !bins.includes(name))) };

  // Value: protects=the nuocad-mcp and nuocad-bridge commands ship: package.json's bin names a file the build writes, and that entry gets
  // no export and no declaration (it is run, never imported);
  // fails_when=the bin path drifts from the entry's name, or the entry lands in exports or the declaration build; why_new=the bin is new; seam=none; no_claim=that it runs (scripts/package-check.sh).
  it("builds the bin package.json names, without an export or declarations", () => {
    expect(bins).toEqual(["nuocad-mcp", "nuocad-bridge"]);
    for (const name of bins) {
      expect(Object.keys(pkg.exports)).not.toContain(`./${name}`);
      expect(tsLib.exclude ?? []).toContain(allEntries[name]);
      expect(fs.readFileSync(path.join(ROOT, allEntries[name]!), "utf8").startsWith("#!/usr/bin/env node\n")).toBe(true);
    }
  });

  it("exports each entry vite.lib.config.ts builds, with the declaration tsconfig.lib.json emits for it", () => {
    const subpaths = Object.keys(lib.entry).map((name) => (name === "index" ? "." : `./${name}`));
    expect(Object.keys(pkg.exports).filter((k) => typeof pkg.exports[k] === "object").sort()).toEqual(subpaths.sort());
    for (const [name, source] of Object.entries(lib.entry)) {
      const exported = pkg.exports[name === "index" ? "." : `./${name}`] as { types: string; import: string };
      expect(exported.import).toBe(`./${build.outDir}/${name}.js`);
      const declaration = path.join(tsLib.compilerOptions.outDir, path.relative(tsLib.compilerOptions.rootDir, source)).replace(/\.ts$/, ".d.ts");
      expect(exported.types).toBe(`./${declaration}`);
      expect(tsLib.include.some((g) => path.matchesGlob(source, g))).toBe(true);
    }
    expect(pkg.exports["./ui/style.css"]).toBe(`./${build.outDir}/${lib.cssFileName}.css`);
  });

  // The MCP SDK's v2 is bundled into nuocad-mcp, and a bundler takes its browser shims unless told otherwise: the built
  // command then refused stdio, while everything run from the sources worked.
  it("bundles the MCP SDK's v2 for Node, so the built nuocad-mcp serves stdio", async () => {
    const { build: viteBuild } = await import("vite");
    const out = await viteBuild({ configFile: false, logLevel: "error", ...(libConfig.resolve ? { resolve: libConfig.resolve } : {}), build: { write: false, minify: false, target: "es2022", lib: { entry: path.join(ROOT, "src/mcp/auto.ts"), formats: ["es"] }, rollupOptions: { external: (id: string) => (build.rollupOptions!.external as (id: string) => boolean)(id) } } });
    const code = [out].flat().flatMap((o) => ("output" in o ? o.output : [])).map((c) => (c.type === "chunk" ? c.code : "")).join("\n");
    expect(code).toContain("io.modelcontextprotocol/events");
    expect(code).not.toContain("is not supported in this environment");
  }, 60_000);

  it("leaves every dependency and peer, and their subpaths, as imports; resolves assets relative to the module", () => {
    const external = build.rollupOptions!.external as (id: string) => boolean;
    for (const dep of [...Object.keys(pkg.dependencies), ...Object.keys(pkg.peerDependencies)]) expect(external(dep)).toBe(true);
    expect(["react-dom/client", "three/examples/jsm/lines/LineMaterial.js", "zustand/react/shallow"].every(external)).toBe(true);
    expect(["./mount.js", "../runtime/serve.js", "reactive", "threejs"].some(external)).toBe(false);
    expect(libConfig.base).toBe("./");
  });

  // Value: protects=the tarball carries what package.json exports: every export target (the built entries, their
  // declarations, the stylesheet) lies under a path `files` ships; fails_when=dist/lib or dist/types is renamed in the
  // build configs and in exports but not in `files`, or an entry is left out of it (npm pack ships a package whose
  // imports 404, while the test above still agrees); why_new=`files` is new with the package and no vitest test reads
  // it (scripts/package-check.sh does, on a release tag only); seam=none; no_claim=that the files exist after a build.
  it("ships every export target in the files package.json lists", () => {
    const files = (JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as { files: string[] }).files;
    const targets = [...Object.values(pkg.exports).flatMap((e) => (typeof e === "string" ? [e] : [e.types, e.import])), ...Object.values(pkg.bin)];
    const shipped = (target: string): boolean => {
      const rel = path.posix.normalize(target);
      return rel === "package.json" || files.some((f) => rel === f || rel.startsWith(`${f}/`));
    };
    expect(targets.filter((t) => !shipped(t))).toEqual([]);
  });

  // Value: protects=the stylesheet `nuocad/ui/style.css` exports: the package build extracts it only when the UI
  // entry's imports reach src/ui/styles/index.css, which is why this change moved that import from main.tsx into App.tsx;
  // fails_when=the import goes back to the app's entry main.tsx (the app still looks right, the package build emits no
  // style.css and a host's `import "nuocad/ui/style.css"` fails); why_new=the move is new, and only
  // scripts/package-check.sh (release tags, network) would notice; seam=none; no_claim=what the stylesheet styles.
  it("reaches the app's stylesheet from the UI entry, so the build emits style.css", () => {
    const { files } = closure("src/lib/ui.ts", true);
    expect([...files].map((f) => path.relative(ROOT, f))).toContain("src/ui/styles/index.css");
  });

  // Value: protects=nuocad/ui exports the runtime theme helpers documented in docs/library.md (parseThemeFile,
  // parseVsCodeThemeFile, importThemeJson, serializeThemeFile, createVividThemeColors, BUILT_IN_THEMES); fails_when=a
  // documented runtime export is omitted from src/lib/ui.ts; why_new=catches docs/library.md vs src/lib/ui.ts API
  // drift; seam=none; no_claim=bundled tarball ESM resolution (covered by package-check).
  it("exports the documented runtime theme helpers from src/lib/ui.ts", () => {
    const uiEntry = fs.readFileSync(path.join(ROOT, "src/lib/ui.ts"), "utf8");
    for (const sym of [
      "mountNuoCAD",
      "parseThemeFile",
      "parseVsCodeThemeFile",
      "importThemeJson",
      "serializeThemeFile",
      "createVividThemeColors",
      "BUILT_IN_THEMES",
    ]) {
      expect(uiEntry).toMatch(new RegExp(`export\\s*\\{[^}]*\\b${sym}\\b`));
    }
  });
});
