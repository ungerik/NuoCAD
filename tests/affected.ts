// Which test files a change can affect, for scripts/affected-tests.ts (`scripts/test.sh --affected`). Vitest's module
// graph knows the tests that import a changed file. This file holds the rest: what a test opens by its path or a program
// it starts reads (READS, SCANS), what every test rests on (EVERYTHING) and what no test reads (UNREAD). A changed file
// that neither the graph nor a list here knows runs the full suite.
//
// The lists were taken from a run of the whole suite that logged each file its tests opened and each program they started
// (2026-12-28). tests/affected.test.ts fails when a test that opens files or starts programs has no entry in
// READS or SCANS.
//
// An entry is a file, or a folder with its slash at the end, which stands for all below it ("": every file).

import { OWN_KERNEL } from "./kernel-gate/left-out.js";

const RECORDINGS = ["tests/sessions/", "demos/"];
const PLATE = "tests/sessions/plate.nuocad";
const CATALOGUE = ["docs/cad-catalogue.overlay.json", "docs/generated/", "docs/solidcraft-port-ledger.json"];
const APP = ["src/", "demos/", "vite.config.ts", "licenses/", "LICENSE", "NOTICE", "ATTRIBUTION.md", "VERSION"];

/** Stands for every file the agents' live 3D view is bundled from (scripts/lib/mcpAppViewer.ts, a virtual module, which the
 *  module graph does not look into). */
export const VIEWER_PAGE = "the live view's page";

/** What each test reads by its path, itself or in a program it starts, without what it writes itself and what it (or
 *  a program's entry it imports) imports. Empty: it opens only files of its own making. */
export const READS: Readonly<Record<string, readonly string[]>> = {
  // The recorded sessions and the demos (tests/sessions-recorded.ts reads both folders).
  "tests/basic-solids-benchcad.test.ts": [...RECORDINGS, "tests/fixtures/benchcad/"],
  "tests/benchcad.test.ts": [...RECORDINGS, "tests/fixtures/benchcad/", "tests/bench/"],
  "tests/command-docs-recorded.test.ts": RECORDINGS,
  "tests/sketch-schema.test.ts": ["src/kernel/generated/sketch.schema.json", "tests/sessions/"],
  "tests/kernel-api.test.ts": ["src/kernel/types.ts", "src/kernel/generated/", "tests/fixtures/step/cylinder_twice.step"],
  "tests/kernel-overview.test.ts": ["docs/kernel-api.svg", "docs/kernel-layers.svg", "kernel/", "src/kernel/generated/"],
  "tests/kernel-sweep-vectors.test.ts": ["kernel/geom-solidcore/tests/sweep_vectors.json"],
  "tests/kernel-gate-families.test.ts": ["tests/fixtures/step/cylinder_twice.step"],
  "tests/kernel-gate.test.ts": ["tests/sessions/", "tests/kernel-gate/frozen-set.json"],
  "tests/late-kernel.test.ts": RECORDINGS,
  "tests/licences.test.ts": ["LICENSE", "NOTICE", "package.json"],
  "tests/params-schema.test.ts": [...RECORDINGS, ...CATALOGUE, "tests/oracle/"],
  "tests/sessions-backwards.test.ts": RECORDINGS,
  "tests/sessions-golden.test.ts": RECORDINGS,
  "tests/sessions-reopen.test.ts": RECORDINGS,
  "tests/sessions-rerecord.test.ts": RECORDINGS,
  "tests/sessions-undo-runtime.test.ts": RECORDINGS,
  "tests/sessions.test.ts": RECORDINGS,
  "tests/mcp-agent-components.test.ts": [],
  "tests/shared-operations.test.ts": ["docs/plans/2027-01-01-shared-agent-operations.md", "docs/solidcraft-port-ledger.json",
    "tests/agent-views.test.ts", "tests/loft-handles.test.ts", "tests/mcp-agent-components.test.ts", "tests/mcp-agent-constructions.test.ts", "tests/mcp-agent-curves3d.test.ts", "tests/mcp-agent-exports.test.ts", "tests/mcp-agent-looks.test.ts", "tests/mcp-agent-recipes.test.ts", "tests/mcp-agent-sketch-copy.test.ts", "tests/mcp-agent-solids.test.ts", "tests/mcp-agent-text.test.ts", "tests/mcp-other-designs.test.ts", "tests/mcp.test.ts", "tests/primitives.test.ts", "tests/sessions/parts-sketches-and-files.calls.json", "tests/sketch-group-open.test.ts", "tests/sketch-spline-handles.test.ts", "tests/vertex-chamfer.test.ts"],
  "tests/shards.test.ts": [...RECORDINGS, ".github/workflows/checks.yml", ".github/workflows/kernel-occt.yml", "scripts/kernel/lane-occt.sh", "tests/fixtures/shards/"],
  "tests/demo-track.test.ts": ["demos/"],
  "tests/demos.test.ts": ["demos/"],
  "tests/handover.test.ts": ["demos/"],
  "tests/link.test.ts": ["demos/", "tests/links/"],
  "tests/ui-design-links.test.ts": ["demos/"],
  "tests/dxf-fuzz.test.ts": ["tests/sessions/dxf-insert.calls.json"],
  "tests/extrude-arrow.test.ts": ["tests/sessions/extrude-arrow.calls.json"],
  "tests/broken-links.test.ts": ["tests/fixtures/step/cylinder_twice.step"],
  "tests/failure-report.test.ts": ["tests/fixtures/step/cylinder_twice.step"],
  "tests/file-exports.test.ts": [],
  "tests/blender-import.test.ts": ["tests/fixtures/blender/"],
  "tests/mesh-paint.test.ts": ["tests/fixtures/blender/"],
  "tests/mcp-design-links.test.ts": [PLATE],
  "tests/held-bodies.test.ts": ["tests/fixtures/solidcraft/"],
  "tests/solidcraft-file.test.ts": ["tests/fixtures/solidcraft/", PLATE],
  "tests/solidcraft-features.test.ts": ["tests/fixtures/images/", "tests/fixtures/solidcraft/", "tests/fixtures/step/"],
  "tests/solidcraft-import.test.ts": ["tests/fixtures/images/", "tests/fixtures/solidcraft/"],
  "tests/ui-solidcraft-open.test.ts": ["tests/fixtures/solidcraft/", PLATE],
  "tests/mcp-export-paths.test.ts": [PLATE],
  "tests/ui-replay-input.test.ts": ["tests/sessions/amend-current-names.calls.json", "tests/sessions/amend-current-names.golden.json"],
  "tests/ui-sketch-move.test.ts": ["tests/sessions/sketch-move-copy.calls.json"],

  // The built app, or the app from Vite's dev server, in a browser or in Electron.
  "tests/browser-input.test.ts": [...APP, "tests/sessions/browser/"],
  "tests/browser-parity.test.ts": APP,
  "tests/browser-start.test.ts": APP,
  "tests/electron.test.ts": [...APP, "vite.electron.config.ts"],

  // Programs started from src/ and scripts/, and what bundles or compiles src/.
  "tests/agent-plugin.test.ts": ["src/", "plugins/", "listings/", ".agents/", ".claude-plugin/", "LICENSE"],
  "tests/bridge-port.test.ts": ["src/"],
  "tests/browser-live-view.test.ts": [VIEWER_PAGE, "VERSION"],
  "tests/library.test.ts": ["src/", "VERSION", "tsconfig.lib.json", "vite.lib.config.ts", "scripts/package-check.sh", PLATE],
  "tests/mcp-apps.test.ts": ["src/", "VERSION"],
  "tests/mcp-auto.test.ts": ["src/"],
  "tests/mcp-extensions.test.ts": ["src/", PLATE, "tests/sessions/canvases.calls.json"],
  "tests/mcp-server.test.ts": ["src/", PLATE],
  "tests/storage.test.ts": ["src/", "scripts/project.ts"],

  // The catalogue, the ledger and the generated files.
  "tests/engrave.test.ts": [...CATALOGUE, "scripts/port-docs-allowlist.txt"],
  "tests/hostile-params.test.ts": CATALOGUE,
  "tests/parameters.test.ts": CATALOGUE,
  "tests/primitives.test.ts": CATALOGUE,
  "tests/registry.test.ts": [...CATALOGUE, "scripts/port-docs-allowlist.txt"],
  "tests/solver-crash.test.ts": [],
  "tests/sketch-sweep.test.ts": [...CATALOGUE, "scripts/port-docs-allowlist.txt"],
  "tests/ui-assets.test.ts": [...CATALOGUE, "src/ui/", "scripts/gen-ui-assets.ts", "ATTRIBUTION.md", "NOTICE"],
  "tests/ui-mcp-tutorial.test.ts": ["docs/mcp-tutorial.md", "src/ui/"],
  "tests/ui-theme.test.ts": [...CATALOGUE, "src/ui/", "scripts/gen-theme-tokens.ts"],

  // Styles, icons and pages read as text.
  "tests/sign-in.test.ts": ["src/ui/"],
  "tests/sketcher-ui.test.ts": ["src/ui/"],
  "tests/ui-compare.test.ts": ["src/ui/"],
  "tests/ui-surface-icons.test.ts": ["src/ui/"],
  "tests/ui-unported.test.ts": ["src/ui/"],
  "tests/ui-view-settings.test.ts": ["src/ui/"],
  "tests/ui.test.ts": ["src/ui/", "src/project/", "licenses/sources.txt", "demos/"],
  "tests/ui-desktop-compute.test.ts": ["site/privacy/"],
  "tests/ui-storage.test.ts": ["site/privacy/"],

  // Fixtures.
  "tests/bridge.test.ts": ["tests/fixtures/bridge/"],
  "tests/compare.test.ts": ["tests/fixtures/benchcad/"],
  "tests/electron-compute.test.ts": ["tests/fixtures/bridge/"],
  "tests/image-decode.test.ts": ["tests/fixtures/images/"],
  "tests/image-orientation.test.ts": ["tests/fixtures/images/"],
  "tests/oracle.test.ts": ["tests/oracle/"],
  "tests/sketch-dof.test.ts": ["tests/oracle/"],
  "tests/step-assembly.test.ts": ["tests/fixtures/step/"],
  "tests/step-kernel-files.test.ts": ["tests/fixtures/step/"],
  "tests/kernel-vectors.test.ts": ["kernel/geom/tests/meshes.json"],
  "tests/svg-filter.test.ts": ["tests/svg-fuzz/"],
  "tests/svg-fuzz.test.ts": ["tests/svg-fuzz/"],
  "tests/web.test.ts": ["tests/fixtures/web-grids.json"],

  // Single files.
  "tests/sketch-kernel.test.ts": ["kernel/sketch/Cargo.toml", "kernel/wasm-sketch/Cargo.lock", "kernel/wasm-sketch/Cargo.toml", "docs/solidcraft-port-ledger.json"],
  "tests/secrets.test.ts": [".gitignore", "vite.config.ts", "vite.electron.config.ts"],
  "tests/version.test.ts": ["VERSION"],

  // Only files of their own making, and programs of the system.
  "tests/bridge-mcp.test.ts": [],
  "tests/electron-agent.test.ts": [],
  "tests/electron-secrets.test.ts": [],
  "tests/link-update.test.ts": [],
  "tests/mcp-agent-history.test.ts": [],
  "tests/mcp-agent-views.test.ts": [],
  "tests/mcp-agent-geometry.test.ts": [],
  "tests/mcp-agent-joints.test.ts": [],
  "tests/mcp-agent-sketches.test.ts": [],
  "tests/mcp-agent-recipes.test.ts": [],
  "tests/mcp-other-designs.test.ts": [],
  "tests/mcp-linked-designs.test.ts": [],
  "tests/mesh-import.test.ts": [],
  "tests/step-import.test.ts": [],
  "tests/step-units.test.ts": [],
  "tests/storage-safety.test.ts": [],
};

/** Folders that a source module imports by a pattern (`import.meta.glob`). The module graph finds no importer for a file
 *  there, so it is asked for the tests that import the module. */
export const PATTERNS: Readonly<Record<string, string>> = {
  "demos/": "src/ui/demoCatalog.ts",
  "src/ui/assets/icons/": "src/ui/icons/Icon.tsx",
  "src/ui/assets/icons-nuocad/": "src/ui/icons/Icon.tsx",
};

/** Tests that look through whole folders for one thing (a secret, a forbidden call). They run for a change there, but a
 *  file only they read is still an unknown one. */
export const SCANS: Readonly<Record<string, readonly string[]>> = {
  "tests/secrets.test.ts": [""],
  "tests/cadops-edges.test.ts": ["src/"],
  "tests/affected.test.ts": ["tests/", "src/"],
  // They look for tests by name: the longest, those with a kernel of their own, the recorded sessions'.
  "tests/shards.test.ts": ["tests/"],
  "tests/licences.test.ts": ["kernel/", "src/kernel/client/", "src/kernel/generated/"],
  "tests/kernel-gate.test.ts": Object.keys(OWN_KERNEL),
  "tests/sessions.test.ts": ["backwards", "golden", "reopen", "rerecord", "undo-runtime"].map((part) => `tests/sessions-${part}.test.ts`),
};

/** What every test rests on: the dependencies, how vitest and the compiler are set up, and what the setup imports. */
export const EVERYTHING: readonly string[] = ["package.json", "bun.lock", "tsconfig.json", "vitest.config.ts", "tests/shards.ts", "tests/shard-times.ts", "tests/shard-runner.ts", "tests/shard-sequencer.ts", "scripts/lib/viteVersion.ts", "scripts/lib/mcpAppViewer.ts", "scripts/lib/viteWasmFiles.ts",
  // What the kernel module is built from (scripts/kernel/module-id.sh --files, and OCCT's line in licenses/sources.txt).
  "kernel/Cargo.lock", "kernel/Cargo.toml", "kernel/Dockerfile", "kernel/api/", "kernel/emscripten-version", "kernel/geom/", "kernel/geom-solidcore/", "kernel/occt/", "kernel/ops/", "kernel/rust-toolchain.toml", "kernel/wasm/", "kernel/xtask/", "licenses/sources.txt",
  // And the sketch solver's file (scripts/kernel/sketch-file.sh --files).
  "kernel/sketch/", "kernel/sketch-curves/", "kernel/wasm-sketch/", "scripts/kernel/sketch-build.sh", "scripts/kernel/solver-source.sh", "scripts/kernel/sketch/licences.mjs"];

/** What no test reads (what one does read of a folder here is in READS, which goes first, and the module graph is asked
 *  too). The other lanes of scripts/test.sh check much of it. */
export const UNREAD: readonly string[] = [
  "docs/", "kernel/", "scripts/", "spec/", "site/", "parts/", ".github/", ".claude/", ".gstack/", ".ship-request.json", ".gitattributes",
  "AGENTS.md", "CHANGELOG.md", "CLA.md", "CLAUDE.md", "CONTRIBUTING.md", "README.md", "TODOS.md",
];

/** With more changed files than this that tests may import, the full suite runs. */
export const MOST_LOOKUPS = 60;

/** The suite as it stands in the working tree. */
export interface Suite {
  /** Every test file, by its path from the repository's root. */
  readonly tests: readonly string[];
  exists(file: string): boolean;
  /** What vitest read its configuration from. */
  readonly config: readonly string[];
  /** What the agents' live 3D view is bundled from. */
  readonly viewer: readonly string[];
  /** The test files that import `file`, over any number of steps. */
  importing(file: string): Promise<readonly string[]>;
}

export interface Choice {
  /** Why the full suite has to run; null when `tests` is enough. */
  readonly full: readonly string[] | null;
  /** The test files to run, each with the changed files it is chosen for. */
  readonly tests: ReadonlyMap<string, readonly string[]>;
  /** Changed files no test reads. */
  readonly unread: readonly string[];
}

const covers = (entries: readonly string[], file: string): boolean => entries.some((e) => (e === "" || e.endsWith("/") ? file.startsWith(e) : file === e));
/** Whether a test may well import `file`: such files count for MOST_LOOKUPS, and one that is gone needs the full suite. */
const importable = (file: string): boolean => !covers(UNREAD, file) || /\.(?:[cm]?[jt]sx?|json|css)$/.test(file);
const listed = (lists: Readonly<Record<string, readonly string[]>>, file: string): string[] => Object.keys(lists).filter((test) => covers(lists[test]!, file));

/** The tests that `changed` can affect. */
export async function choose(changed: readonly string[], suite: Suite): Promise<Choice> {
  const full: string[] = [];
  const tests = new Map<string, string[]>();
  const unread: string[] = [];
  const all = new Set(suite.tests);
  const add = (names: readonly string[], file: string) => {
    for (const name of names) if (all.has(name)) tests.set(name, [...(tests.get(name) ?? []), file]);
  };
  for (const file of changed) {
    if (covers(EVERYTHING, file) || suite.config.includes(file)) full.push(`${file}: every test rests on it`);
  }
  const lookups = changed.filter(importable).length;
  if (!full.length && lookups > MOST_LOOKUPS) full.push(`${lookups} changed files that tests may import, more than are looked up one by one (${MOST_LOOKUPS})`);
  if (full.length) return { full, tests, unread };
  for (const file of changed) {
    const gone = !suite.exists(file), test = /^tests\/.+\.test\.ts$/.test(file);
    if (gone) add(["tests/affected.test.ts"], file); // it checks that what the lists here name exists
    // The graph holds what is there now: not what imported a deleted file, by its name or with its whole folder (the
    // demos, the icons).
    if (gone && !test && importable(file)) {
      full.push(`${file}: it is gone, and the module graph cannot say what imported it`);
      continue;
    }
    const readers = [...listed(READS, file), ...(suite.viewer.includes(file) ? listed(READS, VIEWER_PAGE) : [])];
    const importers = !gone ? [...(await suite.importing(file))] : [];
    for (const [folder, module] of Object.entries(PATTERNS)) if (file.startsWith(folder)) importers.push(...(await suite.importing(module)));
    add([...new Set([...readers, ...importers, ...listed(SCANS, file)])].filter((t) => !tests.get(t)?.includes(file)), file);
    // A test file that is gone has nothing left to run; the tests that look for test files by name are in SCANS.
    if (readers.length || importers.length || (gone && test)) continue;
    if (covers(UNREAD, file)) unread.push(file);
    else full.push(`${file}: no test imports it and no rule in tests/affected.ts names it`);
  }
  return { full: full.length ? full : null, tests, unread };
}
