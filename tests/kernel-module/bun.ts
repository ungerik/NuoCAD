// bun bun.ts <the module's JavaScript file> <a STEP file>: writes what the exercise answers.
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { exercise } from "./exercise.js";

const [js, step] = process.argv.slice(2) as [string, string];
const { default: start } = await import(pathToFileURL(js).href);
fs.writeFileSync(1, await exercise(start, new Uint8Array(fs.readFileSync(step))));
