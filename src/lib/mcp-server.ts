// The package's MCP server entry (`nuocad/mcp/server`, docs/plans/2026-11-22-mcp-library.md): binds a tool list (and
// resources and prompts) to an MCP server of the official SDK, `@modelcontextprotocol/sdk`, an optional peer dependency
// a host installs to use this entry. Node only (stdio and Node's HTTP).

export { createServer, serveStdio, streamableHttpHandler, type HttpHandler, type HttpOptions, type ServerOptions } from "../mcp/server.js";
export { nodeFileHandlers, nodeImageReader, type FileHandlersOptions } from "../mcp/files.js";
