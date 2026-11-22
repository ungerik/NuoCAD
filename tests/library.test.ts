// The package's entries (src/lib, docs/library.md) as an embedding app uses them: a runtime loaded with
// loadCadRuntime opens a project file and builds it; serveRuntime answers a RuntimeClient over a transport, as it does
// in a host's worker; and the entries a host loads without a DOM import nothing of the app.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CadRuntime, loadCadRuntime, readProject, RuntimeClient, type Transport } from "../src/lib/index.js";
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
  return r.bodies[0]!.measures.volume_mm3;
}

describe("nuocad (the core entry)", () => {
  it("loads a runtime that opens and builds a project file", async () => {
    const runtime = await loadCadRuntime();
    const opened = openPlate(runtime);
    expect(opened.kind === "opened" && opened.ok).toBe(true);
    expect(measuredVolume(runtime.handle({ kind: "measure" }))).toBeCloseTo(PLATE_VOLUME_MM3, 6);
  });

  it("shares OCCT and planegcs between runtimes and keeps their documents apart", async () => {
    const a = await loadCadRuntime();
    const b = await loadCadRuntime();
    openPlate(a);
    const r = b.handle({ kind: "measure" });
    expect(r.kind === "measured" && r.ok && r.bodies.length).toBe(0);
  });
});

/** Two ends of an in-process channel: the worker's scope and the client's transport, delivering asynchronously as
 *  postMessage does. */
function channel(): { scope: WorkerScope; transport: Transport } {
  const transport: Transport = {
    postMessage: (data) => queueMicrotask(() => scope.onmessage?.({ data } as MessageEvent)),
    onmessage: null,
  };
  const scope: WorkerScope = {
    postMessage: (data) => queueMicrotask(() => transport.onmessage?.({ data })),
    onmessage: null,
  };
  return { scope, transport };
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
    const { scope, transport } = channel();
    const client = new RuntimeClient(transport);
    await serveRuntime({}, {}, scope);
    for (const data of [null, 42, "hello", { id: "x", body: {} }, { id: 1 }]) expect(() => scope.onmessage?.({ data } as MessageEvent)).not.toThrow();
    expect((await client.request({ kind: "measure" })).kind).toBe("measured");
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
    // A fresh module load would read this path; OCCT and planegcs are loaded already in this process, so the failure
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

/** The relative imports of a source file, resolved to files (a `.js` specifier names its `.ts` or `.tsx`). A relative
 *  import with a bundler query (`?raw`, `?worker`) does not resolve, unless `bundler` names its file without the query. */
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
    const found = [".ts", ".tsx", ""].map((ext) => base + ext).find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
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

describe("the entries a host loads without a DOM", () => {
  for (const entry of ["src/lib/index.ts", "src/lib/sdk.ts", "src/lib/worker.ts"]) {
    it(`${entry} loads nothing of the app and no UI package`, () => {
      const { files, packages } = closure(entry);
      expect([...files].map((f) => path.relative(ROOT, f)).filter((f) => f.startsWith("src/ui/"))).toEqual([]);
      expect([...packages].filter((p) => /^(react|react-dom|three|@react-three|zustand)(\/|$)/.test(p))).toEqual([]);
      expect([...packages].filter((p) => p.includes("?"))).toEqual([]); // no bundler-only imports (?url, ?raw)
    });
  }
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
    dependencies: Record<string, string>;
    peerDependencies: Record<string, string>;
  };
  const tsLib = JSON.parse(fs.readFileSync(path.join(ROOT, "tsconfig.lib.json"), "utf8").replace(/^\s*\/\/.*$/gm, "")) as {
    compilerOptions: { rootDir: string; outDir: string };
    include: string[];
  };
  const build = libConfig.build!;
  const lib = build.lib as { entry: Record<string, string>; cssFileName: string };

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
    const targets = Object.values(pkg.exports).flatMap((e) => (typeof e === "string" ? [e] : [e.types, e.import]));
    const shipped = (target: string): boolean => {
      const rel = path.posix.normalize(target);
      return rel === "package.json" || files.some((f) => rel === f || rel.startsWith(`${f}/`));
    };
    expect(targets.filter((t) => !shipped(t))).toEqual([]);
  });

  // Value: protects=the stylesheet `nuocad/ui/style.css` exports: the package build extracts it only when the UI
  // entry's imports reach src/ui/styles.css, which is why this change moved that import from main.tsx into App.tsx;
  // fails_when=the import goes back to the app's entry main.tsx (the app still looks right, the package build emits no
  // style.css and a host's `import "nuocad/ui/style.css"` fails); why_new=the move is new, and only
  // scripts/package-check.sh (release tags, network) would notice; seam=none; no_claim=what the stylesheet styles.
  it("reaches the app's stylesheet from the UI entry, so the build emits style.css", () => {
    const { files } = closure("src/lib/ui.ts", true);
    expect([...files].map((f) => path.relative(ROOT, f))).toContain("src/ui/styles.css");
  });
});
