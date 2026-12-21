// The package's MCP server entry (`nuocad/mcp/server`, docs/plans/2026-11-22-mcp-library.md): binds a tool list (and
// resources and prompts) to an MCP server of the official SDK, `@modelcontextprotocol/sdk`, an optional peer dependency
// a host installs to use this entry. Node only (stdio and Node's HTTP).

export { createServer, serveStdio, streamableHttpHandler, type HttpHandler, type HttpOptions, type ServerOptions } from "../mcp/server.js";
export { nodeFileHandlers, nodeImageReader, nodeLinkFiles, nodeMeshReader, nodeStepReader, type FileHandlersOptions } from "../mcp/files.js";
export { findLinkFile, linkHandlers, withLinkStates, type LinkEntry, type LinkFiles } from "../mcp/links.js";
// A view endpoint over a runtime with no tab, its pictures drawn in software (docs/plans/2026-12-18-agent-views.md V4).
export { headlessViewEndpoint } from "../view/headless.js";
