// Resources and prompts as values (docs/plans/2026-11-22-mcp-library.md, "The server a host builds"): NuoCAD's design
// and catalogue resources, and a host's own resources and prompts beside them. Like the tools, they run in the context
// they are called with and import nothing of the MCP SDK; nuocad/mcp/server binds them.

import type { TabEvent } from "../compute/bridgeProtocol.js";
import type { ToolContext } from "./context.js";
import { commandServed, type NuocadToolsOptions } from "./tools.js";

/** What a resource reads as: text (JSON text for a value that is neither text nor bytes), or bytes. */
export type ResourceContent = string | Uint8Array | { readonly json: unknown };

export interface ResourceDef {
  /** A fixed URI (`nuocad://design/state`), or a URI template with `{name}` segments (`wingwright://airfoils/{name}`)
   *  for a family of them. Exactly one of the two. */
  readonly uri?: string;
  readonly uriTemplate?: string;
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly mimeType?: string;
  /** MCP's `_meta` of the resource, listed and read as it is: an MCP App's HTML (apps.ts) carries `ui` here, the
   *  sandbox it asks the host for (`csp`, `prefersBorder`, the display modes it supports). */
  readonly _meta?: Readonly<Record<string, unknown>>;
  /** Reads it: `vars` holds a template's segments by name (empty for a fixed URI). A throw is the client's error. */
  readonly read: (uri: string, vars: Readonly<Record<string, string>>, ctx: ToolContext) => Promise<ResourceContent>;
  /** Which pushes of the runtime change it, so a client that subscribed is told: `revision` (another client changed
   *  the design), `commands` (a command was registered), `selection` (the user's selection in the open tab) and `user`
   *  (the user did something there: user.ts). */
  readonly changesWith?: readonly TabEvent[];
}

export type Resource = ResourceDef & { readonly checked: true };

/** A resource of the host's: its URI or template checked now. */
export function defineResource(def: ResourceDef): Resource {
  if ((def.uri === undefined) === (def.uriTemplate === undefined)) throw new Error(`resource ${def.name}: give a uri or a uriTemplate, not both or neither`);
  const uri = def.uri ?? def.uriTemplate!;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(uri)) throw new Error(`resource ${def.name}: ${JSON.stringify(uri)} is no URI (a scheme first: nuocad://…)`);
  if (typeof def.read !== "function") throw new Error(`resource ${def.name}: no read`);
  return Object.freeze({ ...def, checked: true as const });
}

/** The segments of `uri` by a template's names, or null when it does not match. A segment matches up to the next `/`. */
export function matchTemplate(template: string, uri: string): Record<string, string> | null {
  const names: string[] = [];
  const pattern = template.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{(\w+)\}/g, (_m, name: string) => {
    names.push(name);
    return "([^/]+)";
  });
  const m = new RegExp(`^${pattern}$`).exec(uri);
  if (!m) return null;
  const vars: Record<string, string> = {};
  for (const [i, n] of names.entries()) {
    let v: string;
    try {
      v = decodeURIComponent(m[i + 1]!);
    } catch {
      return null; // a malformed escape
    }
    // An escaped `/` (%2F) stays inside its segment only in the URI: decoded, a path made of it could leave a directory.
    if (v.includes("/")) return null;
    vars[n] = v;
  }
  return vars;
}

/** NuoCAD's resources by name. */
export const DEFAULT_RESOURCES = ["state", "log", "commands"] as const;
export type DefaultResourceName = (typeof DEFAULT_RESOURCES)[number];

/** `commands`, `files` and `external` as given to nuocadTools: the commands resource then lists what the tools run. */
export interface NuocadResourcesOptions extends Pick<NuocadToolsOptions, "commands" | "files" | "external"> {
  readonly exclude?: readonly DefaultResourceName[];
}

/** NuoCAD's resources: the design's state, its log, and the command catalogue. A client that subscribes is told when
 *  another client (the person at the UI) changes the design, or a command is registered. */
export function nuocadResources(options: NuocadResourcesOptions = {}): Resource[] {
  const all: Record<DefaultResourceName, ResourceDef> = {
    state: {
      uri: "nuocad://design/state",
      name: "design-state",
      title: "The design's state",
      description: "Its revision, the steps with their status, the bodies with their measures, the conflicts and the open sketch (as get_state).",
      mimeType: "application/json",
      changesWith: ["revision"],
      async read(_uri, _vars, ctx) {
        const r = await ctx.state();
        if (!r.ok) throw new Error(r.error.what);
        return { json: r.value };
      },
    },
    log: {
      uri: "nuocad://design/log",
      name: "design-log",
      title: "How the design was built",
      description: "The design's log file (log.jsonl): one line per entry, each with its command, params and intent.",
      mimeType: "application/jsonl",
      changesWith: ["revision"],
      async read(_uri, _vars, ctx) {
        // The log alone: its assets (STEP files, images) would be copied at each revision and never read.
        const r = await ctx.request({ kind: "log", assets: false });
        if (r.kind !== "log") throw new Error(r.kind === "failed" ? r.error.what : `unexpected runtime answer ${r.kind}`);
        return r.log;
      },
    },
    commands: {
      uri: "nuocad://commands",
      name: "commands",
      title: "The commands",
      description: "Every command this server runs, with its effect class and a one-line signature (as list_commands without a filter).",
      mimeType: "application/json",
      changesWith: ["commands"],
      async read(_uri, _vars, ctx) {
        return { json: { commands: (await ctx.commands()).filter((c) => commandServed(options, c.id, c.effects)) } };
      },
    },
  };
  return DEFAULT_RESOURCES.filter((n) => !options.exclude?.includes(n)).map((n) => defineResource(all[n]));
}

/** A prompt's argument, as a client asks for it. */
export interface PromptArgument {
  readonly name: string;
  readonly description?: string;
  readonly required?: boolean;
}

/** One message of a rendered prompt. */
export interface PromptMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
}

export interface PromptDef {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly arguments?: readonly PromptArgument[];
  /** The prompt's messages for the arguments a client sent: a string is one user message. */
  readonly render: (args: Readonly<Record<string, string>>, ctx: ToolContext) => Promise<string | readonly PromptMessage[]> | string | readonly PromptMessage[];
}

export type Prompt = PromptDef & { readonly checked: true };

/** A prompt of the host's (NuoCAD ships none). */
export function definePrompt(def: PromptDef): Prompt {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(def.name)) throw new Error(`prompt name ${JSON.stringify(def.name)}: 1 to 64 letters, digits, _ or -`);
  if (typeof def.render !== "function") throw new Error(`prompt ${def.name}: no render`);
  return Object.freeze({ ...def, checked: true as const });
}
