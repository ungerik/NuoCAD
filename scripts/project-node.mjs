#!/usr/bin/env node
// scripts/project.ts run by Node, with the same arguments: `node scripts/project-node.mjs record <name>.calls.json`.
// The tests run on Node, and Bun rounds the last digit of some cosines the other way, so a session with a regular polygon
// recorded by Bun fails its re-record check ("records the same log again from its calls"). Recorded by Node it passes.
// Vite loads the script, since the sources it imports read import.meta.env.
import path from "node:path";
import { runnerImport } from "vite";

await runnerImport(path.join(import.meta.dirname, "project.ts"), { configFile: false, root: path.resolve(import.meta.dirname, ".."), logLevel: "error" });
