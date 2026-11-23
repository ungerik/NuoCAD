#!/usr/bin/env node
// The package's `nuocad-mcp` command (src/mcp/cli.ts says what it takes).

import { main } from "../mcp/cli.js";

const code = await main(process.argv.slice(2));
if (code !== null) process.exit(code);
