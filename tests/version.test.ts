// The version (docs/release.md): the VERSION file holds it, package.json repeats it for npm, and everything NuoCAD shows
// is compiled in from the file (src/version.ts, scripts/lib/viteVersion.ts).

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseVersion, VERSION_FILE } from "../scripts/lib/viteVersion.js";
import { main as bridge, USAGE as BRIDGE_USAGE } from "../src/bridge/cli.js";
import { main as mcp, USAGE as MCP_USAGE } from "../src/mcp/cli.js";
import { version } from "../src/version.js";

const ROOT = path.resolve(import.meta.dirname, "..");

describe("the version", () => {
  // Value: protects=the tarball's name, npm's version of the package and the version the app shows are one;
  // fails_when=a release bumps VERSION or package.json alone; why_new=VERSION is new; seam=the two files;
  // no_claim=that the tag matches (.github/workflows/release.yml checks it).
  it("is the VERSION file's, which package.json repeats", () => {
    const file = fs.readFileSync(VERSION_FILE, "utf8");
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as { version: string };
    expect(file, "VERSION holds the version and a newline").toBe(`${parseVersion(file)}\n`);
    expect(pkg.version, "package.json's version differs from the VERSION file's (docs/release.md)").toBe(file.trim());
    expect(version).toBe(file.trim());
  });

  it("is refused in a build when the file holds anything else", () => {
    expect(parseVersion("1.20.3\n")).toBe("1.20.3");
    for (const bad of ["", "v1.2.3\n", "1.2\n", "1.2.3-rc.1\n", "01.2.3\n", "1.2.3\n1.2.4\n"]) expect(() => parseVersion(bad), bad).toThrow("not a version X.Y.Z");
  });

  // Value: protects=a user can tell which nuocad-mcp or nuocad-bridge they run, --version on stdout for a script to
  // read; fails_when=either flag starts the command, or the version leaves the help; why_new=the flags are new;
  // seam=main() in process with the streams spied on; no_claim=the packed commands (scripts/package-check.sh).
  it.each([["nuocad-mcp", mcp, MCP_USAGE], ["nuocad-bridge", bridge, BRIDGE_USAGE]] as const)("is in %s's --version and --help", async (name, main, usage) => {
    const out: string[] = [], err: string[] = [];
    const spies = [
      vi.spyOn(process.stdout, "write").mockImplementation((chunk) => (out.push(String(chunk)), true)),
      vi.spyOn(process.stderr, "write").mockImplementation((chunk) => (err.push(String(chunk)), true)),
    ];
    try {
      expect(await main(["--version"])).toBe(0);
      expect([out.join(""), err.join("")]).toEqual([`${name} ${version}\n`, ""]);
      expect(await main(["--help"])).toBe(0);
      expect(err.join("")).toBe(`${name} ${version}\n${usage}\n`);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});
