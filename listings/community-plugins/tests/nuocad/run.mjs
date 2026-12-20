#!/usr/bin/env node
// The NuoCAD plugin's master suite, `npm run test:nuocad`: unit, security, then integration (which downloads the
// runtime once into a temporary cache; NUOCAD_OFFLINE=1 skips that part and the run says so). One file at a time,
// so the integration tests' install is the only one.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const files = ["unit", "security", "integration"].flatMap((group) =>
  fs
    .readdirSync(path.join(here, group))
    .filter((f) => f.endsWith(".test.mjs"))
    .sort()
    .map((f) => path.join(here, group, f)),
);
const r = spawnSync(process.execPath, ["--test", "--test-concurrency=1", ...files], { stdio: "inherit" });
process.exit(r.status ?? 1);
