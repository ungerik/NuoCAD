// MCP's tool and resource requests answered from tools and resources as values, without the SDK and without a DOM
// (docs/plans/2026-12-18-agent-views.md, step V0): what nuocad/mcp/server's handlers answer, and what the open tab
// answers when nuocad-bridge relays an agent's request to it. One place, so the two cannot drift apart.

import type { ToolContext } from "./context.js";
import { matchTemplate, type Resource, type ResourceContent } from "./resources.js";
import { callTool, listTools, type Tool, type ToolResult } from "./tool.js";
import { toBase64 } from "../util/base64.js";
import { isRecord } from "../util/json.js";

/** The requests answered here, by their MCP method names. */
export const MCP_METHODS = ["tools/list", "tools/call", "resources/list", "resources/templates/list", "resources/read"] as const;
export type McpMethod = (typeof MCP_METHODS)[number];

/** A request refused as MCP refuses one (an unknown resource, a missing parameter): its JSON-RPC error code. */
export class McpRequestError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}
/** JSON-RPC's codes, as the SDK's ErrorCode has them. */
export const INVALID_PARAMS = -32602;
export const METHOD_NOT_FOUND = -32601;

export interface McpSurface {
  readonly tools: readonly Tool[];
  readonly resources?: readonly Resource[];
  readonly context: ToolContext;
}

type Content = { type: "text"; text: string } | { type: "image"; mimeType: string; data: string };

/** A tool's result as MCP's CallToolResult: its pictures as image content, one text block, and the value as
 *  structuredContent (an object: a value that is none, a list or a number, is carried under `value`). */
export function callToolResult(r: ToolResult): { content: Content[]; structuredContent: Record<string, unknown>; isError?: true } {
  return {
    content: [...(r.images ?? []).map((i): Content => ({ type: "image", mimeType: i.mimeType, data: toBase64(i.data) })), { type: "text", text: r.text }, ...(r.notes ?? []).map((text): Content => ({ type: "text", text }))],
    structuredContent: isRecord(r.structured) ? r.structured : { value: r.structured },
    ...(r.isError ? { isError: true as const } : {}),
  };
}

function meta(r: Resource): { title?: string; description?: string; mimeType?: string; _meta?: Record<string, unknown> } {
  return {
    ...(r.title ? { title: r.title } : {}),
    ...(r.description ? { description: r.description } : {}),
    ...(r.mimeType ? { mimeType: r.mimeType } : {}),
    ...(r._meta ? { _meta: structuredClone(r._meta) as Record<string, unknown> } : {}),
  };
}

export const resourceList = (resources: readonly Resource[]) => ({ resources: resources.filter((r) => r.uri !== undefined).map((r) => ({ uri: r.uri!, name: r.name, ...meta(r) })) });
export const resourceTemplateList = (resources: readonly Resource[]) => ({
  resourceTemplates: resources.filter((r) => r.uriTemplate !== undefined).map((r) => ({ uriTemplate: r.uriTemplate!, name: r.name, ...meta(r) })),
});

/** The resource a URI names (a fixed one first, then the templates), with a template's segments; refused when none. */
export function findResource(resources: readonly Resource[], uri: string): { resource: Resource; vars: Record<string, string> } {
  const exact = resources.find((r) => r.uri === uri);
  if (exact) return { resource: exact, vars: {} };
  for (const r of resources) {
    if (r.uriTemplate === undefined) continue;
    const vars = matchTemplate(r.uriTemplate, uri);
    if (vars) return { resource: r, vars };
  }
  throw new McpRequestError(INVALID_PARAMS, `no resource ${uri}`, { uri });
}

type ContentMeta = { _meta?: Record<string, unknown> };

/** A resource's content as MCP's ReadResourceResult content: text, JSON text, or base64 bytes; with the resource's
 *  `_meta` when it has one (a host reads an MCP App's sandbox from the content it reads, apps.ts). */
export function resourceContent(
  uri: string,
  mimeType: string | undefined,
  content: ResourceContent,
  _meta?: Readonly<Record<string, unknown>>,
): ({ uri: string; mimeType?: string; text: string } & ContentMeta) | ({ uri: string; mimeType?: string; blob: string } & ContentMeta) {
  const type = mimeType !== undefined ? { mimeType } : {};
  const m = _meta ? { _meta: structuredClone(_meta) as Record<string, unknown> } : {};
  if (typeof content === "string") return { uri, ...type, text: content, ...m };
  if (content instanceof Uint8Array) return { uri, ...type, blob: toBase64(content), ...m };
  return { uri, ...(mimeType !== undefined ? type : { mimeType: "application/json" }), text: JSON.stringify(content.json, null, 2), ...m };
}

export async function readResource(resources: readonly Resource[], uri: string, ctx: ToolContext): Promise<{ contents: ReturnType<typeof resourceContent>[] }> {
  const { resource, vars } = findResource(resources, uri);
  return { contents: [resourceContent(uri, resource.mimeType, await resource.read(uri, vars, ctx), resource._meta)] };
}

/** The context a call from `session` runs in: the surface's own, naming the session (its getters stay live). */
export function contextFor(ctx: ToolContext, session: string | undefined): ToolContext {
  return session === undefined ? ctx : (Object.create(ctx, { session: { value: session, enumerable: true } }) as ToolContext);
}

/** Answers one MCP request over the surface: the result MCP's response carries, or a McpRequestError. `session` names
 *  the MCP session the request came from, when the host knows it. */
export async function answerMcp(surface: McpSurface, method: string, params: unknown, session?: string): Promise<unknown> {
  const p = isRecord(params) ? params : {};
  const resources = surface.resources ?? [];
  switch (method) {
    case "tools/list":
      return { tools: await listTools(surface.tools, surface.context) };
    case "tools/call": {
      if (typeof p["name"] !== "string") throw new McpRequestError(INVALID_PARAMS, "tools/call needs the tool's name");
      return callToolResult(await callTool(surface.tools, p["name"], p["arguments"] ?? {}, contextFor(surface.context, session)));
    }
    case "resources/list":
      return resourceList(resources);
    case "resources/templates/list":
      return resourceTemplateList(resources);
    case "resources/read": {
      if (typeof p["uri"] !== "string") throw new McpRequestError(INVALID_PARAMS, "resources/read needs the resource's uri");
      return readResource(resources, p["uri"], surface.context);
    }
    default:
      throw new McpRequestError(METHOD_NOT_FOUND, `no method ${method}`);
  }
}
