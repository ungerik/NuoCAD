#!/usr/bin/env node
// The package's `nuocad-bridge` command (src/bridge/cli.ts says what it takes): the local helper that runs heavy work for
// the browser app (docs/compute-bridge.md). Node's own modules only: no optional peer to load first.

import { main } from "../bridge/cli.js";

const code = await main(process.argv.slice(2));
if (code !== null) process.exit(code);

export {}; // a module: top-level await
