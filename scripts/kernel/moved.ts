// Sorts what scripts/kernel/compare.ts found (its --json file) into what moved between two modules, as Markdown, for
// scripts/occt-bump.sh: nothing, names, geometry within the tolerance, geometry beyond it. The module that ships is the new
// one there, and the second adapter the one before.
//
// Exit 0 when neither a name nor geometry beyond the tolerance moved and every test ran and passed; 1 otherwise; 2 on wrong
// usage.

import fs from "node:fs";
import { sorted, type Compared } from "../../tests/kernel-gate/moved.js";

const [file, ...rest] = process.argv.slice(2);
if (!file || rest.length) {
  console.error("usage: bun scripts/kernel/moved.ts <compare.ts's --json file>");
  process.exit(2);
}
const { text, ok } = sorted(JSON.parse(fs.readFileSync(file, "utf8")) as Compared);
console.log(text);
process.exitCode = ok ? 0 : 1;
