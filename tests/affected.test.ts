// The rules of `scripts/test.sh --affected` (tests/affected.ts): every test that opens files by path or starts programs
// has one, they name what exists, and a change nobody can place runs the full suite.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { choose, EVERYTHING, MOST_LOOKUPS, PATTERNS, READS, SCANS, type Suite, UNREAD } from "./affected.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const files = fs.readdirSync(import.meta.dirname, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts")).map((f) => `tests/${f.replaceAll("\\", "/")}`);
const tests = files.filter((f) => /^tests\/[^/]+\.test\.ts$/.test(f));
const textOf = new Map(files.map((f) => [f, fs.readFileSync(path.join(ROOT, f), "utf8")]));

/** A call that opens or lists files, or starts a program, which the module graph does not show. */
const BY_PATH = /\b(?:readFile|readFileSync|readdir|readdirSync|createReadStream|existsSync|copyFileSync|cpSync|openSync|spawn|spawnSync|execFile|execFileSync|execSync|fork|StdioClientTransport)\(|from "vite"|import\("vite"\)/;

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
  // Value: protects=a test that opens a file by its path or starts a program is known to --affected, so a change to that
  // file cannot pass unnoticed; fails_when=a new test (or a helper it imports) does so without an entry in READS;
  // why_new=the lane is new; seam=the test files' text; no_claim=that the entry names everything the test opens, or that
  // a source module which opens files is noticed.
  it("cover every test that opens files or starts programs", () => {
    const importsOf = (f: string) => [...textOf.get(f)!.matchAll(/from "(\.[^"]+)"/g)].map((m) => path.posix.join(path.posix.dirname(f), m[1]!.replace(/\.js$/, ".ts"))).filter((x) => textOf.has(x));
    const opens = (f: string, seen = new Set<string>()): boolean => {
      if (seen.has(f)) return false;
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
    const paths = [...Object.values(READS).flat(), ...Object.values(SCANS).flat(), ...Object.entries(PATTERNS).flat(), ...EVERYTHING, ...UNREAD].filter((p) => p && !p.includes(" "));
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

  // Value: protects=what the lists do not know runs everything instead of nothing; fails_when=an unknown or shared file is
  // passed over, or a test that only scans a folder counts as knowing a file in it; why_new=the lane is new; seam=a
  // stand-in for vitest's graph; no_claim=vitest's graph itself.
  it("is the full suite for what every test rests on and for what nobody knows", async () => {
    for (const f of [...EVERYTHING, "vitest.config.ts", "new-folder/x.json", "tests/fixtures/new.json", "vite.new.config.ts"]) expect((await chosen([f, "README.md"])).full, f).toHaveLength(1);
    expect((await chosen(["a.config.ts"], suite({}, { config: ["a.config.ts"] }))).full).toHaveLength(1);
    const many = Array.from({ length: MOST_LOOKUPS + 1 }, (_, i) => `src/f${i}.ts`);
    expect((await chosen(many)).full).toHaveLength(1);
    expect((await chosen(many.slice(1))).full).toBeNull();
  });

  it("is no test but the search for secrets for a file none reads", async () => {
    expect(await chosen(["docs/design.md"])).toEqual({ full: null, tests: ["tests/secrets.test.ts"], unread: ["docs/design.md"] });
    // ... unless a test has come to import it.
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
