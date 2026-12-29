// What the root LICENSE says of the geometry kernel holds file by file: it is under MIT OR Apache-2.0 in three folders,
// its crate geom-solidcore under Apache-2.0 alone, and none of it needs code of the rest of NuoCAD, which another
// project would get under the Business Source License.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");
const filesIn = (...folders: string[]) =>
  execFileSync("git", ["ls-files", "-co", "--exclude-standard", "--", ...folders], { cwd: ROOT, encoding: "utf8" }).split("\n").filter((f) => f && fs.existsSync(path.join(ROOT, f)));
const FOLDERS = ["kernel/", "src/kernel/client/", "src/kernel/generated/"];

describe("the geometry kernel's licence", () => {
  it("is named with the same folders in LICENSE and NOTICE", () => {
    for (const file of ["LICENSE", "NOTICE"]) {
      const text = read(file).replace(/\s+/g, " ");
      for (const folder of [...FOLDERS, "kernel/LICENSE-MIT", "kernel/LICENSE-APACHE", "kernel/geom-solidcore", "kernel/NOTICE"]) expect(text, file).toContain(folder);
    }
    expect(JSON.parse(read("package.json"))).toMatchObject({ license: "BUSL-1.1 AND (MIT OR Apache-2.0)", files: expect.arrayContaining(["kernel/LICENSE-MIT", "kernel/LICENSE-APACHE", "kernel/NOTICE"]) });
  });

  it("stands in every file of the client and the generated types, which use nothing else of NuoCAD", () => {
    const files = filesIn("src/kernel/client", "src/kernel/generated");
    expect(files.length).toBeGreaterThan(4);
    for (const f of files) {
      const text = read(f);
      expect(text.slice(0, 400), f).toContain("SPDX-License-Identifier: MIT OR Apache-2.0");
      for (const [, from] of text.matchAll(/^(?:import|export)\b[^;]*?\bfrom "([^"]+)"/gm)) expect(path.posix.join(path.posix.dirname(f), from!), f).toMatch(/^src\/kernel\/(client|generated)\//);
    }
  });

  it("stands in every crate's manifest, and geom-solidcore's own in each of its files", () => {
    expect(read("kernel/Cargo.toml")).toContain('license = "MIT OR Apache-2.0"');
    const manifests = filesIn("kernel").filter((f) => /^kernel\/[^/]+\/Cargo\.toml$/.test(f));
    expect(manifests.length).toBeGreaterThan(6);
    for (const f of manifests) expect(read(f), f).toMatch(f.includes("geom-solidcore") ? /^license = "Apache-2\.0"$/m : /^license(\.workspace = true| = "MIT OR Apache-2\.0")$/m);
    for (const f of filesIn("kernel/geom-solidcore").filter((x) => x.endsWith(".rs"))) expect(read(f).slice(0, 600), f).toContain("SPDX-License-Identifier: Apache-2.0");
  });

  it("is not claimed for code that follows solidcore: only its own crate and what links the module depend on it", () => {
    const users = filesIn("kernel").filter((f) => /^kernel\/[^/]+\/Cargo\.toml$/.test(f) && /^nuocad-kernel-geom-solidcore\b/m.test(read(f))).map((f) => f.split("/")[1]);
    expect(users).toEqual(["ops"]);
  });
});
