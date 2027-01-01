// The package's MCP server entry (`nuocad/mcp/server`, docs/plans/2026-11-22-mcp-library.md): binds a tool list (and
// resources and prompts) to an MCP server of the official SDK, `@modelcontextprotocol/sdk`, an optional peer dependency
// a host installs to use this entry. Node only (stdio and Node's HTTP).

export { createServer, serveStdio, streamableHttpHandler, type HttpHandler, type HttpOptions, type ServerOptions } from "../mcp/server.js";
export { designContents, FILE_INSTRUCTIONS, nodeDesignReader, nodeDesignTarget, nodeDesignWriter, nodeFileHandlers, nodeImageReader, nodeLinkedDesignReader, nodeLinkFiles, nodeMeshReader, nodeStepReader, type FileHandlersOptions } from "../mcp/files.js";
export { nodeWhereUsed, type WhereUsed } from "../mcp/whereUsed.js";
export { findLinkFile, linkHandlers, withLinkStates, type LinkEntry, type LinkFiles, type LinkReader } from "../mcp/links.js";
// Node/Electron local filesystem and local Git storage backends (docs/plans/2026-12-21-file-storage.md).
export { detectLocalEncoding, loadDirectory, LOCAL_FS_BACKEND_ID, LocalFsBackend, localLocator, saveDirectory, type LocalFsOptions } from "../storage/localFs.js";
export { LOCAL_GIT_BACKEND_ID, LocalGitBackend, localGitLocator, type LocalGitParams } from "../storage/git.js";
// A view endpoint over a runtime with no tab, its pictures drawn in software (docs/plans/2026-12-18-agent-views.md V4).
export { headlessViewEndpoint, type HeadlessViewOptions } from "../view/headless.js";
// The live 3D view's MCP App resource (V11): its HTML with three.js inlined, for a server that serves show_design.
export { viewerResource } from "../mcp/app/resource.js";
