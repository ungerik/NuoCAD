// The rules of `scripts/test.sh --affected` (tests/affected.ts): every test that opens files by path or starts programs
// has one, they name what exists, and a change nobody can place runs the full suite.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { choose, EVERYTHING, MOST_LOOKUPS, PATTERNS, READS, SCANS, type Suite, UNREAD, VIEWER_PAGE } from "./affected.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const files = fs.readdirSync(import.meta.dirname, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts")).map((f) => `tests/${f.replaceAll("\\", "/")}`);
const tests = files.filter((f) => f.endsWith(".test.ts"));
const textOf = new Map(files.map((f) => [f, fs.readFileSync(path.join(ROOT, f), "utf8")]));

/** A call that opens or lists files, or starts a program, which the module graph does not show. */
const BY_PATH = /\b(?:readFile|readFileSync|stat|statSync|lstat|lstatSync|realpath|realpathSync|accessSync|globSync|opendir|opendirSync|fs\.open|readdir|readdirSync|createReadStream|existsSync|copyFileSync|cpSync|openSync|spawn|spawnSync|execFile|execFileSync|execSync|fork|StdioClientTransport)\(|from "vite"|import\("vite"\)/;

/** tests/support.ts loads it for every test of the kernel. It opens files only when the environment sets its switches, as
 *  scripts/kernel/compare.ts and frozen-set.ts do, and never in an ordinary run. */
const KERNEL_GATE = "tests/kernel-gate/switch.ts";

/** A suite where each file is imported by the tests `graph` gives it. */
const suite = (graph: Readonly<Record<string, readonly string[]>> = {}, over: Partial<Suite> = {}): Suite => ({
  tests,
  exists: () => true,
  config: ["vitest.config.ts"],
  viewer: [],
  importing: async (f) => graph[f] ?? [],
  ...over,
});
const chosen = async (changed: string[], s = suite()) => {
  const c = await choose(changed, s);
  return { full: c.full, tests: [...c.tests.keys()].sort(), unread: c.unread };
};

describe("the rules for affected tests", () => {
  // By the text of the tests and the helpers they import. It cannot tell whether an entry names all that the test opens,
  // nor see a source module that opens files.
  it("cover every test that opens files or starts programs", () => {
    const importsOf = (f: string) => [...textOf.get(f)!.matchAll(/(?:from |import |import\()"(\.[^"]+)"/g)].map((m) => path.posix.join(path.posix.dirname(f), m[1]!.replace(/\.js$/, ".ts"))).filter((x) => textOf.has(x));
    const opens = (f: string, seen = new Set<string>()): boolean => {
      if (seen.has(f) || f === KERNEL_GATE) return false;
      seen.add(f);
      return BY_PATH.test(textOf.get(f)!) || importsOf(f).some((x) => opens(x, seen));
    };
    expect(tests.filter((t) => opens(t) && !READS[t] && !SCANS[t]), "give each an entry in READS (tests/affected.ts): what it reads, or [] when it opens only files it makes").toEqual([]);
  });

  it("name every folder that a source module imports by a pattern", () => {
    const found: Record<string, string> = {};
    for (const f of fs.readdirSync(path.join(ROOT, "src"), { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f)).map((f) => `src/${f.replaceAll("\\", "/")}`)) {
      const text = fs.readFileSync(path.join(ROOT, f), "utf8");
      for (const m of text.matchAll(/import\.meta\.glob\b[^(]*\(\s*(?:"([^"*]*)\*)?/g)) {
        expect(m[1], `${f}: a pattern this test cannot read`).toBeDefined();
        const folder = path.posix.join(path.posix.dirname(f), m[1]!);
        found[Object.keys(PATTERNS).find((p) => folder.startsWith(p)) ?? folder] = f;
      }
    }
    expect(found, "PATTERNS in tests/affected.ts").toEqual(PATTERNS);
  });

  it("name tests and files that exist", () => {
    for (const t of [...Object.keys(READS), ...Object.keys(SCANS)]) expect(tests, t).toContain(t);
    const paths = [...Object.values(READS).flat(), ...Object.values(SCANS).flat(), ...Object.entries(PATTERNS).flat(), ...EVERYTHING, ...UNREAD].filter((p) => p && p !== VIEWER_PAGE);
    for (const p of paths) expect(fs.existsSync(path.join(ROOT, p)), p).toBe(true);
  });
});

describe("the choice of affected tests", () => {
  it("takes the tests that import a file, read it and scan its folder", async () => {
    const c = await chosen(["tests/fixtures/web-grids.json", "src/ops/web.ts"], suite({ "src/ops/web.ts": ["tests/web.test.ts", "tests/rib.test.ts"] }));
    expect(c.full).toBeNull();
    for (const t of ["tests/web.test.ts", "tests/rib.test.ts", "tests/secrets.test.ts", "tests/browser-input.test.ts"]) expect(c.tests).toContain(t);
    expect(c.tests).not.toContain("tests/hole.test.ts");
  });

  it("knows a demo, a recording, the overlay and a plugin file, which no test imports", async () => {
    expect((await chosen(["demos/ribs.nuocad"])).tests).toEqual(expect.arrayContaining(["tests/sessions-golden.test.ts", "tests/handover.test.ts", "tests/browser-start.test.ts"]));
    expect((await chosen(["tests/sessions/plate.golden.json"])).tests).toContain("tests/sessions-golden.test.ts");
    expect((await chosen(["docs/cad-catalogue.overlay.json"])).tests).toContain("tests/registry.test.ts");
    expect((await chosen(["plugins/nuocad/package.json"])).tests).toContain("tests/agent-plugin.test.ts");
    expect((await chosen(["src/view/palette.ts"], suite({}, { viewer: ["src/view/palette.ts"] }))).tests).toContain("tests/browser-live-view.test.ts");
  });

  it("asks for the importers of a module that imports a file by a pattern", async () => {
    const c = await chosen(["src/ui/assets/icons/svg/flat/agent_link.svg"], suite({ "src/ui/icons/Icon.tsx": ["tests/ui-ask.test.ts"] }));
    expect(c.full).toBeNull();
    expect(c.tests).toContain("tests/ui-ask.test.ts");
  });

  // A test that only scans a folder (SCANS) does not count as knowing a file in it.
  it("is the full suite for what every test rests on and for what nobody knows", async () => {
    for (const f of [...EVERYTHING, "vitest.config.ts", "new-folder/x.json", "tests/fixtures/new.json", "vite.new.config.ts"]) expect((await chosen([f, "README.md"])).full, f).toHaveLength(1);
    expect((await chosen(["a.config.ts"], suite({}, { config: ["a.config.ts"] }))).full).toHaveLength(1);
    const many = Array.from({ length: MOST_LOOKUPS + 1 }, (_, i) => `src/f${i}.ts`);
    expect((await chosen(many)).full).toHaveLength(1);
    expect((await chosen(many.slice(1))).full).toBeNull();
  });

  it("is no test but the search for secrets for a file none reads", async () => {
    expect(await chosen(["docs/design.md"])).toEqual({ full: null, tests: ["tests/secrets.test.ts"], unread: ["docs/design.md"] });
    // ... unless a test has come to import it, in whatever way.
    expect(await chosen(["docs/design.md"], suite({ "docs/design.md": ["tests/hole.test.ts"] }))).toEqual({ full: null, tests: ["tests/hole.test.ts", "tests/secrets.test.ts"], unread: [] });
    expect(await chosen(["spec/cad-api.ts"], suite({ "spec/cad-api.ts": ["tests/hole.test.ts"] }))).toEqual({ full: null, tests: ["tests/hole.test.ts", "tests/secrets.test.ts"], unread: [] });
  });

  it("is the full suite for a deleted file that may have been imported, but not for a deleted test or document", async () => {
    for (const f of ["src/ops/web.ts", "demos/ribs.nuocad"]) expect((await chosen([f], suite({}, { exists: () => false }))).full, f).toHaveLength(1);
    // The deleted file may be one that a rule names, which this file's own tests notice.
    expect(await chosen(["docs/design.md"], suite({}, { exists: () => false }))).toEqual({ full: null, tests: ["tests/affected.test.ts", "tests/secrets.test.ts"], unread: ["docs/design.md"] });
    const gone = suite({}, { exists: (f) => f !== "tests/gone.test.ts" });
    expect((await chosen(["tests/gone.test.ts"], gone)).full).toBeNull();
    expect((await chosen(["tests/gone.test.ts"], gone)).tests).toContain("tests/shards.test.ts");
  });
});
