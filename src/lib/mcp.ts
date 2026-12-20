// The package's MCP tools entry (`nuocad/mcp`, docs/plans/2026-11-22-mcp-library.md): NuoCAD's tools as values a host
// picks from, changes and extends, the context they run in, the compact renderer and the wrappers. No MCP SDK, no DOM, no
// transport: an agent harness without MCP calls the tools through callTool, and nuocad/mcp/server binds them to an MCP
// server. The tools reach a runtime only through the protocol (a CadRuntime in process, or a RuntimeClient).

export { toolContext, type InProcessRuntime, type ReadAnswer, type RuntimeEndpoint, type ToolContext, type ToolContextOptions, type ToolMeta } from "../mcp/context.js";
export { answer, callTool, defineTool, listTools, looserAnnotations, refusal, wrapTools, type Description, type Tool, type ToolAnnotations, type ToolCall, type ToolDef, type ToolImage, type ToolResult, type Wrapper } from "../mcp/tool.js";
export { HEADLESS_VIEW_INSTRUCTIONS, LABEL_KINDS, MAX_LABELS, MAX_SELECTION_ITEMS, selectionBlock, VIEW_INSTRUCTIONS, VIEW_NAMES, userViewNote, viewResources, ViewRefused, viewTools, withSelection, withUserView, type ChangeWatch, type HighlightAnswer, type MoveAnswer, type MoveRequest, type MoveTo, type PickAnswer, type PickHit, type PickRequest, type PictureEntity, type PictureLabel, type LabelKind, type SketchEntityRef, type RenderAnswer, type RenderRequest, type SelectionAnswer, type SelectionItem, type UserView, type ViewCamera, type ViewEndpoint, type ViewName } from "../mcp/view.js";
export { DEFAULT_TOOLS, defaultInstructions, nuocadTools, type CommandHandler, type DefaultToolName, type HandlerResult, type ImageReader, type NuocadToolsOptions, type ToolOverride } from "../mcp/tools.js";
export {
  DEFAULT_RESOURCES,
  defineResource,
  definePrompt,
  matchTemplate,
  nuocadResources,
  type DefaultResourceName,
  type NuocadResourcesOptions,
  type Prompt,
  type PromptArgument,
  type PromptDef,
  type PromptMessage,
  type Resource,
  type ResourceContent,
  type ResourceDef,
} from "../mcp/resources.js";
export { renderCompact, renderRefusal, type RenderOptions } from "../mcp/render.js";
export { matchesCommand } from "../ops/ids.js";
export type { CommandDescription, CommandSummary, Pushed } from "../runtime/protocol.js";
