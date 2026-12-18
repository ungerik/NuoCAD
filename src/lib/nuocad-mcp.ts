#!/usr/bin/env node
// The package's `nuocad-mcp` command (src/mcp/cli.ts says what it takes). The MCP SDK is an optional peer of the
// package, so the command loads the server (and with it the SDK) only now, and names the install when it is missing.

import { errorText } from "../util/error.js";

let cli: typeof import("../mcp/cli.js");
try {
  cli = await import("../mcp/cli.js");
} catch (e) {
  const message = errorText(e);
  if (message.includes("@modelcontextprotocol/sdk") && ((e as { code?: string }).code === "ERR_MODULE_NOT_FOUND" || /cannot find/i.test(message))) {
    process.stderr.write("nuocad-mcp needs the MCP SDK, an optional peer of nuocad: npm install @modelcontextprotocol/sdk\n");
    process.exit(1);
  }
  throw e;
}
const code = await cli.main(process.argv.slice(2));
if (code !== null) process.exit(code);

export {}; // a module: top-level await
