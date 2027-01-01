// NuoCAD's default tools (stage 4 of docs/plans/2026-11-21-agent-interface.md, built as
// docs/plans/2026-11-22-mcp-library.md has it): a few generic tools, not a tool per command. `read` takes every
// read-only command and `execute` every mutating one, each as {id, params}; `batch` several mutations as one change;
// `file` and `external` the file-io and external commands the host passes handlers for (the runtime runs neither);
// list_commands and describe_command carry the schemas on demand. A host picks some of them, limits the commands they accept, renames and re-describes them, and wraps
// them; it never replaces a handler (decision of 2026-11-22: a replaced handler would keep NuoCAD's annotations without
// NuoCAD's behaviour).

import type { ResolutionChoice } from "../log/document.js";
import { badParams, unknownCommand, type ErrorBase, type Result } from "../ops/errors.js";
import { sha256Bytes } from "../util/sha256.js";
import { editDefinition, withDefinitionFiles, writesDefinition, EDIT_IN_PLACE, type DefinitionFiles, type DesignWriter } from "./definition.js";
import { withLinkStates, type LinkEntry, type LinkFiles } from "./links.js";
import type { WhereUsed } from "./whereUsed.js";
import { matchesCommand, nearestId } from "../ops/ids.js";
import type { CommandSummary, OpCall } from "../runtime/protocol.js";
import type { MeshSource } from "../formats/convert.js";
import type { BatchStep } from "../ops/cadops.js";
import type { ReadAnswer, ToolContext, ToolMeta } from "./context.js";
import { scriptTypes } from "./scriptTypes.js";
import type { CommandDescription } from "../runtime/protocol.js";
import { answer, defineTool, looserAnnotations, refusal, type Description, type Tool, type ToolAnnotations, type ToolResult } from "./tool.js";
import { isRecord } from "../util/json.js";
import { errorText } from "../util/error.js";

/** The default tools by their default names. */
export const DEFAULT_TOOLS = ["read", "execute", "batch", "list_commands", "describe_command", "get_state", "get_history", "get_operation", "amend", "retract", "resolve", "file", "external"] as const;
export type DefaultToolName = (typeof DEFAULT_TOOLS)[number];

/** A change to one default tool: its name, title, description (or a function of the default one) or annotations, which
 *  may only be stricter than the default's. */
export interface ToolOverride {
  readonly name?: string;
  readonly title?: string;
  readonly description?: string | ((defaultDescription: string) => string);
  readonly annotations?: ToolAnnotations;
}

/** What a host's handler of a file-io or external command answers: the result, a text for the model (default the
 *  compact rendering), and the revision of the design it read or wrote, so an agent knows which state it describes. */
export interface HandlerResult {
  readonly structured: unknown;
  readonly text?: string;
  readonly revision?: number;
  /** A refusal instead of a result (a path the host does not write, say): a tool error with this value. */
  readonly error?: ErrorBase;
}

/** Runs a file-io or external command outside the runtime: its params arrive checked against the command's schema (the
 *  runtime's `check`), and the context reads the design (`ctx.read`, `ctx.request`). An external handler changes the
 *  design only through `ctx.execute`. A throw becomes a tool error. */
export type CommandHandler = (params: Record<string, unknown>, ctx: ToolContext) => Promise<HandlerResult>;

/** Reads an image file a canvas.insert or canvas.decal names by its path (nodeImageReader in files.ts): its bytes, or
 *  why not. */
export type ImageReader = (path: string, /** The command that reads it, for a refusal; absent: the one that adds such a file. */ id?: string) => Promise<{ readonly bytes: Uint8Array; /** The file read, an absolute path (links followed), when the reader knows it. */ readonly file?: string; /** The same file relative to the folder the reader reads (the design file's), when it lies below it. */ readonly relative?: string; /** Reads a file that this one names beside itself, as it spells it (a mesh file's textures); null: not there. */ readonly beside?: (named: string) => Promise<Uint8Array | null> } | { readonly error: ErrorBase }>;

/** A canvas image's, a STEP file's or a mesh file's asset name, as src/ops/canvas.ts CANVAS_ASSET and src/ops/assets.ts
 *  STEP_ASSET and MESH_ASSET have them (repeated here: src/lib/mcp.ts loads no op layer): a path in this form is already
 *  in the design and goes through as it is. */
const ASSET_PATH = /^assets\/[0-9a-f]{64}\.(png|jpg|step|stl|obj|ply|3mf|gltf|glb|nuocad)$/;
/** The formats of a mesh asset (src/mesh/read/types.ts MeshFormat, repeated for the same reason). */
const MESH_ASSET_FORMATS: ReadonlySet<string> = new Set(["stl", "obj", "ply", "3mf", "gltf", "glb"]);
/** The commands whose `path` names a mesh file (file.insert_mesh): a file path given there is read (options.meshFiles),
 *  and the file's name becomes the import's `name` when the call gives none, as upstream names it after the file. */
export const MESH_PATH_COMMANDS: ReadonlySet<string> = new Set(["file.insert_mesh"]);
/** The reads whose `input` names an STL file (file.stl_to_step): a file path given there is read (options.meshFiles) into
 *  the design's assets for the read and let go again after it, and the file's name becomes `name` when the call gives
 *  none, as upstream names the STEP file's product after its file. */
export const STL_INPUT_COMMANDS: ReadonlySet<string> = new Set(["file.stl_to_step"]);
/** The reads whose sides `a` and `b` may each name a design file (inspect.compare_designs): a file path in `file` is read
 *  (options.designFiles) into the design's assets for the read and let go again after it. */
export const DESIGN_SIDE_COMMANDS: ReadonlySet<string> = new Set(["inspect.compare_designs"]);
/** A design file's asset name, as src/ops/assets.ts DESIGN_ASSET has it. */
const DESIGN_ASSET_PATH = /^assets\/[0-9a-f]{64}\.nuocad$/;
/** The commands whose `path` names a design file to link (options.linkedDesigns); the link keeps where it was read. */
export const LINKED_DESIGN_COMMANDS: ReadonlySet<string> = new Set(["component.insert_design", "component.replace_with_link"]);
/** The command whose `path` is a design file it writes (options.designTarget). */
const EXTRACT = "component.extract";
/** The read that looks at the files below the folder a host serves (options.whereUsed). */
const WHERE_USED = "inspect.where_used";
/** Where component.extract writes: the file's place, as its link records it, and what writes it there, or why not there. */
export type DesignTarget = (path: string) => { readonly file: string; readonly relative?: string; /** The file is there already: why a
 *  new extract cannot write it. */ readonly taken?: ErrorBase; write(bytes: Uint8Array): void } | { readonly error: ErrorBase };
/** The commands whose `path` names a STEP file (file.insert_step): a file path given there is read (options.stepFiles),
 *  and the file's name becomes the import's `name` when the call gives none, as upstream names it after the file. */
export const STEP_PATH_COMMANDS: ReadonlySet<string> = new Set(["file.insert_step"]);
/** The reads whose `path` names a STEP file (file.verify_export): a file path given there is read (options.stepFiles) into the
 *  design's assets for the read and let go again after it. */
export const STEP_INPUT_COMMANDS: ReadonlySet<string> = new Set(["file.verify_export"]);
/** The reads whose `design` names a design file, by the same way (options.designFiles). */
export const DESIGN_INPUT_COMMANDS: ReadonlySet<string> = new Set(["file.verify_export", "file.revert_saved", "timeline.compare_saved", "timeline.use_rebuilt"]);
/** The commands whose `path` names a design file they only take from (options.designFiles): let go again after the call. */
export const DESIGN_SOURCE_COMMANDS: ReadonlySet<string> = new Set(["component.paste_from_design"]);
/** Those of them that look at the design's own file (options.ownDesign) when the call names none, by what the call asks. */
const OWN_DESIGN_COMMANDS: Readonly<Record<string, (params: Readonly<Record<string, unknown>>) => boolean>> = {
  "file.revert_saved": (p) => p["revision"] === undefined,
  "timeline.compare_saved": () => true,
  "timeline.use_rebuilt": (p) => p["use"] === "saved",
};
/** The commands whose `path` names a canvas image, as src/ops/canvasops.ts IMAGE_PATH_COMMANDS has them (repeated here
 *  for the same reason; tests/mcp-extensions.test.ts holds the two equal): a file path given there is read. */
export const IMAGE_PATH_COMMANDS: ReadonlySet<string> = new Set(["canvas.decal", "canvas.insert"]);
/** The param naming an image, by command: a canvas's `path`, and the picture inspect.compare_picture compares with. A
 *  file named there is read (options.images) and goes in as an asset; an asset name goes through as it is. */
const IMAGE_PARAMS: Readonly<Record<string, string>> = {
  ...Object.fromEntries([...IMAGE_PATH_COMMANDS].map((id) => [id, "path"])),
  "inspect.compare_picture": "reference",
};

export interface NuocadToolsOptions {
  /** The commands the tools accept, as patterns (an id, or a prefix ending in `*`). Outside them, read and execute
   *  refuse an id as unknown (with the nearest inside), and list_commands and describe_command do not show it. Default:
   *  every command. */
  readonly commands?: readonly string[];
  /** Default tools left out, by their default names. */
  readonly exclude?: readonly DefaultToolName[];
  /** Put before every default tool's name (`cad_` gives cad_read, cad_execute): for a server with tools of its own. */
  readonly prefix?: string;
  /** Changes to default tools, by their default names. An override that would tell a client less than the truth (mark a
   *  mutating tool read-only, say) throws when the list is built. */
  readonly override?: Partial<Record<DefaultToolName, ToolOverride>>;
  /** Handlers of file-io commands (`file.save`, `doc.open`), by command id: the `file` tool runs them. Without any, the
   *  tool is left out; a file-io command without a handler is hidden from list_commands and describe_command. A handler
   *  of a read-only export (`file.save_mesh`, `sketch.export_dxf`, `file.export_step`: nodeFileHandlers has them) lets the file tool write
   *  its file to a `path`; `read` still returns the file, and refuses a path, naming the file tool. */
  readonly files?: Readonly<Record<string, CommandHandler>>;
  /** Handlers of external commands an extension registered, by command id: the `external` tool runs them. Without any,
   *  the tool is left out; an external command without a handler is hidden and refused as Unavailable. */
  readonly external?: Readonly<Record<string, CommandHandler>>;
  /** Reads the image file a canvas.insert or canvas.decal names by a file path (in execute, batch, or an amend of its
   *  step): the server puts its bytes in the design's assets (the runtime's asset.add) and the command names the asset,
   *  so a canvas goes in with one call. Without it, `path` must name an asset already in the design. */
  readonly images?: ImageReader;
  /** Reads the STEP file a file.insert_step names by a file path (nodeStepReader in files.ts), as `images` reads a canvas
   *  image. Without it, `path` must name a STEP asset already in the design. */
  readonly stepFiles?: ImageReader;
  /** Reads the mesh file a file.insert_mesh names by a file path (nodeMeshReader in files.ts), as `images` reads a canvas
   *  image. Without it, `path` must name a mesh asset already in the design. Its answer's `beside` reads the files the mesh
   *  file names (a glTF's .bin and images, a Blender file's images): without it such a glTF is refused, and a Blender file
   *  comes in without them. */
  readonly meshFiles?: ImageReader;
  /** Reads the design files a command looks at by file paths (nodeDesignReader in files.ts), for the call only:
   *  inspect.compare_designs, file.revert_saved, timeline.compare_saved. Without it, a side of a comparison names a state
   *  of the open design by its `revision`. */
  readonly designFiles?: ImageReader;
  /** The open design's own file or folder, as `designFiles` reads it (null: it has none yet): what file.revert_saved,
   *  timeline.compare_saved and timeline.use_rebuilt look at when a call names no `design`. */
  readonly ownDesign?: () => string | null;
  /** Reads the design file a component.insert_design or component.replace_with_link names by a file path
   *  (nodeLinkedDesignReader in files.ts), as `stepFiles` reads a STEP file. Without it, `path` must name a design asset
   *  already in the design. */
  readonly linkedDesigns?: ImageReader;
  /** Takes the path component.extract writes its design to (nodeDesignTarget in files.ts). Without it, the new design is
   *  kept in this one alone, and the answer says so. */
  readonly designTarget?: DesignTarget;
  /** Writes the file of a linked design that component.edit_in_place changes (nodeDesignWriter in files.ts). Without it, the
   *  command takes only the destinations "here" and, with `designTarget`, "new_file". */
  readonly designWriter?: DesignWriter;
  /** Answers inspect.where_used (nodeWhereUsed in whereUsed.ts). Without it the command is refused: the runtime reads no files. */
  readonly whereUsed?: WhereUsed;
  /** Looks for linked files (nodeLinkFiles in files.ts; step A3a): component.links then answers whether each is
   *  found and changed, and why not. The file tool's component.update_links and component.relink are `files` handlers
   *  (linkHandlers in links.ts). */
  readonly linkFiles?: LinkFiles;
}

const READ_ONLY: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
/** A mutation changes the design (undoable, in the log) and nothing outside it. */
const MUTATING: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
/** A file command writes or replaces files and the open design, which undo does not bring back. */
const FILE_IO: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
/** An external command runs outside NuoCAD (an analysis in another process): what it reaches is the host's. */
const EXTERNAL: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };

/** The longest limit a call may give, in seconds: a day. */
const MAX_LIMIT_S = 86_400;
const LIMIT_PROPERTY = {
  limit_s: { type: "number", exclusiveMinimum: 0, maximum: MAX_LIMIT_S, description: "Optional: stop after this many seconds, refused as Stopped with nothing changed. The kernel looks at the clock only at some points, so the answer can come later" },
} as const;

const META_PROPERTIES = {
  intent: { type: "string", description: "Why: one line, kept in the design's history" },
  expected_revision: { type: "integer", minimum: 0, description: "The revision the call was decided on (from the last result or get_state); a stale one is refused as a Conflict" },
  expected_document: { type: "string", description: "Optional: the design the call was decided on (the document_id of document.revision or edit.try). Another one that is open by now is refused as a Conflict, also at the same revision" },
  operationId: { type: "string", description: "Optional: an id for this call, so a retry after a lost answer returns the committed result instead of acting twice" },
  ...LIMIT_PROPERTY,
} as const;
/** For the calls that read files. */
const FILES_PROPERTY = {
  expected_files: { type: "array", items: { type: "string" }, description: "Optional: what the files the call names held when it was decided on, in the order it names them, as edit.try's `apply` gives it. A file that says something else by now is refused as a Conflict" },
} as const;

/** Whether a server built with these options runs the command: inside the pick, and a file-io or external one only
 *  with a handler. The tools and the commands resource show the same commands. */
export function commandServed(options: Pick<NuocadToolsOptions, "commands" | "files" | "external">, id: string, effects?: CommandSummary["effects"]): boolean {
  const pick = options.commands;
  if (pick && !matchesCommand(id, pick)) return false;
  return effects === "file-io" ? Object.hasOwn(options.files ?? {}, id) : effects === "external" ? Object.hasOwn(options.external ?? {}, id) : true;
}

/** What a call's files came to, collected command by command. */
interface Loaded {
  /** The assets put in for it, to let go again when it is refused. */
  readonly added: string[];
  /** What each file the call names holds, in the order it names them: the asset of that content. */
  readonly held: string[];
  readonly told: Told[];
  readonly notes: string[];
}

/** The params of a call inside another, as it ran (its files put in as assets) and as it was given. */
interface Told {
  readonly ran: Record<string, unknown>;
  readonly given: Record<string, unknown>;
}

/** A read's answer with the calls it repeats (edit.try's `apply`) as they were given: the assets their files were put in as
 *  are gone once it is told. Warnings about those files come with it. */
function asGiven(r: Result<ReadAnswer>, loaded: Loaded): Result<ReadAnswer> {
  if (!r.ok || !isRecord(r.value.value) || !isRecord(r.value.value["apply"])) return r;
  // In the order of the calls: two that ran alike may have named two files that hold the same.
  const ran = new Map<string, Told[]>();
  for (const t of loaded.told) { const k = JSON.stringify(t.ran); ran.set(k, [...(ran.get(k) ?? []), t]); }
  const back = (v: unknown): unknown => (Array.isArray(v) ? v.map(back) : !isRecord(v) ? v : ran.get(JSON.stringify(v))?.shift()?.given ?? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, back(x)])));
  const apply = back(r.value.value["apply"]) as { tool?: unknown; arguments?: unknown };
  // An asset is named by what it holds, so the names say whether the files still hold what was tried.
  const held = loaded.held.length && isRecord(apply.arguments) ? { ...apply, arguments: { ...apply.arguments, expected_files: [...loaded.held] } } : apply;
  return { ok: true, value: { ...r.value, value: { ...r.value.value, apply: held, ...(loaded.notes.length ? { file_warnings: [...loaded.notes] } : {}) } } };
}

/** NuoCAD's default tools, picked and changed by `options`. Each runs in the context it is called with. */
export function nuocadTools(options: NuocadToolsOptions = {}): Tool[] {
  const pick = options.commands;
  const files = options.files ?? {};
  const external = options.external ?? {};
  const allowed = (id: string, effects?: CommandSummary["effects"]): boolean => commandServed(options, id, effects);
  const nameOf = (t: DefaultToolName): string => options.override?.[t]?.name ?? `${options.prefix ?? ""}${t}`;
  const shown = (commands: readonly CommandSummary[]): CommandSummary[] => commands.filter((c) => allowed(c.id, c.effects));
  /** A read-only command the host writes to a file through the file tool (an export with `path`: its handler in `files`). */
  const writesFile = (c: Pick<CommandSummary, "id" | "effects">): boolean => c.effects === "read-only" && Object.hasOwn(files, c.id);
  const has = (t: DefaultToolName): boolean =>
    !options.exclude?.includes(t) && (t !== "file" || Object.keys(files).length > 0) && (t !== "external" || Object.keys(external).length > 0);
  /** The tool that takes a command of this effect class, by its name in this list. */
  const toolFor = (effects: CommandSummary["effects"]): string => {
    const t: DefaultToolName = effects === "read-only" ? "read" : effects === "mutating" ? "execute" : effects === "file-io" ? "file" : "external";
    return has(t) ? nameOf(t) : `none of these tools (a ${effects} command this server does not run)`;
  };

  /** The command `id` names inside the pick, or the refusal: unknown (with the nearest inside), or sent to the wrong
   *  tool (naming the right one). */
  const lookUp = async (ctx: ToolContext, id: unknown, effects: CommandSummary["effects"], tool: string): Promise<ErrorBase | null> => {
    if (typeof id !== "string" || !id) return badParams(tool, "/id", "a command id from list_commands", id);
    let all = await ctx.commands();
    // An id the kept list lacks may have been registered since: ask the runtime once more before refusing it.
    if (!all.some((c) => c.id === id)) all = await ctx.commands(true);
    const list = shown(all);
    const found = list.find((c) => c.id === id);
    if (!found) {
      // Registered, but this server runs none of it: say so, rather than suggesting another id.
      const hidden = all.find((c) => c.id === id && (c.effects === "external" || c.effects === "file-io") && (!pick || matchesCommand(id, pick)));
      if (hidden) return unavailable(id, hidden.effects);
      return unknownCommand(id, nearestId(id, list.map((c) => c.id)));
    }
    // The file tool also takes an export the host writes to a path (a read-only command with a file handler).
    if (found.effects !== effects && !(effects === "file-io" && writesFile(found))) return badParams(tool, "/id", `a ${effects} command${effects === "file-io" ? " or an export this host writes" : ""}; ${id} is ${found.effects}: call ${toolFor(found.effects)}`, id);
    return null;
  };

  /** `limit_s` of a call in ms, or what is wrong with it. */
  const limitOf = (tool: string, args: Record<string, unknown>): Result<{ readonly limitMs?: number }> => {
    const s = args["limit_s"];
    if (s === undefined) return { ok: true, value: {} };
    return typeof s === "number" && s > 0 && s <= MAX_LIMIT_S ? { ok: true, value: { limitMs: s * 1000 } } : { ok: false, error: badParams(tool, "/limit_s", `a number of seconds above 0 and at most ${MAX_LIMIT_S}, or absent`, s) };
  };
  const metaOf = (ctx: ToolContext, tool: string, args: Record<string, unknown>): ToolMeta | ErrorBase => {
    const intent = args["intent"];
    const rev = args["expected_revision"];
    const op = args["operationId"];
    if (typeof intent !== "string" || !intent.trim()) return badParams(tool, "/intent", "a line saying why", intent);
    if (typeof rev !== "number" || !Number.isInteger(rev) || rev < 0) return badParams(tool, "/expected_revision", "the revision of the last result or get_state", rev);
    if (op !== undefined && (typeof op !== "string" || !op)) return badParams(tool, "/operationId", "a non-empty string, or absent", op);
    const design = args["expected_document"];
    if (design !== undefined && (typeof design !== "string" || !design)) return badParams(tool, "/expected_document", "the document_id of document.revision or edit.try, or absent", design);
    const limit = limitOf(tool, args);
    if (!limit.ok) return limit.error;
    const meta = { ...ctx.meta(intent, rev), ...limit.value, ...(typeof design === "string" ? { designId: design } : {}) };
    return typeof op === "string" ? { ...meta, operationId: op } : meta;
  };
  /** What to say of a call sent again after it landed, whose files can't be read as they were: trying it anew would make the
   *  change twice. Null for one that did not land. */
  const landedBefore = async (ctx: ToolContext, tool: string, args: Record<string, unknown>): Promise<ErrorBase | null> => {
    const op = args["operationId"], done = typeof op === "string" ? await ctx.request({ kind: "operation", operationId: op }) : null;
    if (done?.kind === "operation" && done.operation.status === "committed") return { code: "Conflict", what: `${tool}: a call with operationId ${JSON.stringify(op)} landed already, at revision ${done.operation.revision}, and a file this one names is gone or says something else since`, recovery: `${nameOf("get_operation")} says what landed with it, and ${nameOf("get_history")} the change at that revision as long as it lists it: if that is this call, nothing is left to send; another call takes a fresh operationId`, sideEffects: "none", context: { pointer: "/operationId", revision: done.operation.revision } };
    return null;
  };
  /** Why the files a call read (`held`, what each holds) are not those it was decided on, or null. */
  const otherFiles = async (ctx: ToolContext, tool: string, args: Record<string, unknown>, held: readonly string[]): Promise<ErrorBase | null> => {
    const expected = args["expected_files"];
    if (expected === undefined) return null;
    if (!Array.isArray(expected) || !expected.every((n) => typeof n === "string")) return badParams(tool, "/expected_files", "the list edit.try's `apply` gives, or absent", expected);
    // In the order the call names them: two files that changed places hold the same as before, and say something else.
    if (held.length === expected.length && expected.every((n: string, i) => n === held[i])) return null;
    const landed = await landedBefore(ctx, tool, args);
    if (landed) return landed;
    return { code: "Conflict", what: `${tool}: a file the call names says something else than when the change was tried (\`expected_files\`)`, recovery: "try the change again (edit.try), look at what it does now, and send what that gives", sideEffects: "none", context: { pointer: "/expected_files", expected: [...expected], found: [...held] } };
  };
  const isError = (v: ToolMeta | ErrorBase): v is ErrorBase => "code" in v;
  // A Result, not params-or-error: the agent's params may have any keys, `code` and `recovery` among them.
  const paramsOf = (tool: string, args: Record<string, unknown>): Result<Record<string, unknown>> => {
    const p = args["params"] ?? {};
    return typeof p === "object" && !Array.isArray(p) && p !== null ? { ok: true, value: p as Record<string, unknown> } : { ok: false, error: badParams(tool, "/params", "an object of the command's params", p) };
  };
  /** A compare_picture reference names a canvas (its step id or name) or an asset as often as a file: a file only when
   *  it has an image file's extension or a slash, and no canvas of the design is named so. A canvas path is always a
   *  file or an asset. */
  const namesFile = async (ctx: ToolContext, id: string, value: string): Promise<boolean> => {
    if (id !== "inspect.compare_picture") return true;
    if (!/[\\/]|\.(png|jpe?g)$/i.test(value)) return false;
    const state = await ctx.state();
    return !(state.ok && state.value.canvases.some((c) => c.id === value || c.name === value));
  };
  /** The image param (IMAGE_PARAMS: a canvas command's `path`, compare_picture's `reference`), the `path` of a command
   *  that takes a STEP file (STEP_PATH_COMMANDS), a design to link (LINKED_DESIGN_COMMANDS) or a mesh file (MESH_PATH_COMMANDS), or file.stl_to_step's `input`,
   *  when it names a file rather than an asset: the file read (options.images, options.stepFiles, options.meshFiles),
   *  its bytes put in the design's assets, and the params naming the asset. A new STEP or mesh import (`nameFromFile`;
   *  an amend keeps the name it has) is named after the file when the params give no name. Other params come back as
   *  they are; `added` names the asset put in (dropped again when the call is refused). */
  const withImageAsset = async (ctx: ToolContext, id: unknown, params: Record<string, unknown>, pointer: string, nameFromFile = true, linked = false): Promise<Result<{ params: Record<string, unknown>; added: string | null; held?: string; notes?: readonly string[] }>> => {
    const stl = typeof id === "string" && STL_INPUT_COMMANDS.has(id);
    const stepInput = typeof id === "string" && STEP_INPUT_COMMANDS.has(id);
    const step = typeof id === "string" && (STEP_PATH_COMMANDS.has(id) || stepInput);
    const mesh = typeof id === "string" && (MESH_PATH_COMMANDS.has(id) || stl);
    const design = typeof id === "string" && LINKED_DESIGN_COMMANDS.has(id);
    const key = typeof id !== "string" ? undefined : stl ? "input" : step || mesh || design ? "path" : IMAGE_PARAMS[id];
    const file = key === undefined ? undefined : params[key];
    const reader = step ? options.stepFiles : design ? options.linkedDesigns : mesh ? options.meshFiles : options.images;
    if (typeof id !== "string" || key === undefined || !reader || typeof file !== "string" || !file || ASSET_PATH.test(file) || !(await namesFile(ctx, id, file))) return { ok: true, value: { params, added: null } };
    const read = await reader(file, id);
    if ("error" in read) return { ok: false, error: { ...read.error, context: { ...read.error.context, pointer } } };
    // Upstream names the import after the file: its name without the folders and the extension, cut to the 200
    // characters a name holds.
    const stem = file.split(/[\\/]/u).at(-1)!.replace(/\.[^.]*$/u, "").slice(0, 200).trim();
    // A STEP file read by its path stays linked (step A3a): the import records where it was read, so Update Links reads it
    // again. Default for a new import; an amend links when asked (`link: true`) or when its import is linked already
    // (`linked`): the record follows the file the import reads now, or the next Update Links would read the old file
    // back over it. `link: false` keeps a copy only.
    const linkIt = ((step && !stepInput) || design) && read.file !== undefined && (params["link"] === true || ((nameFromFile || linked) && params["link"] === undefined));
    const record = linkIt ? { link: { file: read.file!, ...(read.relative ? { relative: read.relative } : {}) } } : {};
    // A mesh file NuoCAD does not read itself, or that lies in several files, is made into a .glb first.
    let bytes = read.bytes, notes: readonly string[] = [], source: MeshSource | null = null;
    const named = (asset: string): Record<string, unknown> => ({
      ...params,
      [key]: asset,
      ...(((step && !stepInput) || mesh) && nameFromFile && params["name"] === undefined && stem ? { name: stem } : {}),
      // An amend's new file replaces what the step says the old one was.
      ...(mesh && !stl && params["source"] === undefined && (source || !nameFromFile) ? { source } : {}),
      ...record,
    });
    if (mesh && !stl) {
      const made = await converted(ctx, read.beside, file.split(/[\\/]/u).at(-1)!, read.bytes);
      if (!made.ok) return { ok: false, error: { ...made.error, context: { ...made.error.context, pointer } } };
      if (made.value) ({ bytes, notes, source } = made.value);
    }
    // A read leaves the design as it found it: a file the design holds already is used as it is, not put in and let go.
    const held = stl || stepInput ? `assets/${sha256Bytes(read.bytes)}.${stl ? "stl" : "step"}` : null;
    if (held) {
      const has = await ctx.request({ kind: "asset", name: held });
      if (has.kind === "asset" && has.ok) return { ok: true, value: { params: named(held), added: null, held } };
    }
    const r = await ctx.request({ kind: "asset.add", bytes }), tool = nameOf(stl || stepInput ? "read" : "execute");
    if (r.kind !== "asset.added") return { ok: false, error: r.kind === "failed" ? r.error : badParams(tool, pointer, step ? "a STEP file the runtime takes" : design ? "a design file the runtime takes" : mesh ? "a mesh file the runtime takes" : "an image the runtime takes", file) };
    if (!r.ok) return { ok: false, error: { ...r.error, what: `${file}: ${r.error.what}`, context: { ...r.error.context, pointer } } };
    if (step && r.asset.format !== "step") {
      await dropAssets(ctx, [r.asset.asset]);
      return { ok: false, error: badParams(tool, pointer, "a STEP file (ISO 10303-21 text)", file) };
    }
    if (design && r.asset.format !== "nuocad") {
      await dropAssets(ctx, [r.asset.asset]);
      return { ok: false, error: badParams(nameOf("execute"), pointer, "a NuoCAD design file (.nuocad, or a .jsonl log)", file) };
    }
    if (stl ? r.asset.format !== "stl" : mesh && !MESH_ASSET_FORMATS.has(r.asset.format)) {
      await dropAssets(ctx, [r.asset.asset]);
      if (stl) return { ok: false, error: badParams(nameOf("read"), pointer, "an STL (.stl) file", file) };
      const f = await ctx.request({ kind: "formats" });
      return { ok: false, error: badParams(nameOf("execute"), pointer, `a mesh file: ${["STL", "OBJ", "PLY", "3MF", "glTF", ...(f.kind === "formats" ? f.formats.map((x) => x.title) : []), "GLB"].join(", ").replace(/, GLB$/, " or GLB")}`, file) };
    }
    if (!step && !mesh && !design && r.asset.format === "nuocad") {
      await dropAssets(ctx, [r.asset.asset]);
      return { ok: false, error: badParams(nameOf(id === "inspect.compare_picture" ? "read" : "execute"), pointer, "a PNG or JPEG image", file) };
    }
    return { ok: true, value: { params: named(r.asset.asset), added: r.asset.asset, held: r.asset.asset, ...(notes.length ? { notes } : {}) } };
  };
  /** A mesh file as the design can keep it (the runtime's file.convert), with the files it names read by
   *  `beside`: null when it goes in as it is. */
  const converted = async (ctx: ToolContext, beside: ((named: string) => Promise<Uint8Array | null>) | undefined, name: string, bytes: Uint8Array): Promise<Result<{ bytes: Uint8Array; notes: readonly string[]; source: MeshSource } | null>> => {
    const files: Record<string, Uint8Array> = {}, tried = new Set<string>();
    for (;;) {
      const r = await ctx.request({ kind: "file.convert", name, bytes, files });
      if (r.kind !== "file.converted") return { ok: false, error: r.kind === "failed" ? r.error : badParams(nameOf("execute"), "/params/path", "a mesh file the runtime takes", name) };
      if (r.ok && r.kept) return { ok: true, value: null };
      let found = 0;
      for (const m of r.missing ?? []) {
        if (tried.has(m)) continue;
        tried.add(m);
        const b = await beside?.(m);
        if (b) (files[m] = b), found++;
      }
      // Again with what was found; a file found may name others.
      if (found) continue;
      if (!r.ok) return { ok: false, error: r.error };
      const lost = r.missing.length ? [`${name} names ${r.missing.length === 1 ? "a file that was" : `${r.missing.length} files that were`} not found beside it (${r.missing.slice(0, 5).join(", ")}${r.missing.length > 5 ? ", …" : ""}): the parts that use them show their plain colour`] : [];
      return { ok: true, value: { bytes: r.bytes, notes: [...r.warnings, ...lost], source: r.source } };
    }
  };
  const definitionFiles: DefinitionFiles = { ...(options.linkFiles ? { links: options.linkFiles } : {}), ...(options.designWriter ? { writer: options.designWriter } : {}), ...(options.designTarget ? { target: options.designTarget } : {}) };
  const WRITES_ALONE = `a command that writes no file: call ${nameOf("execute")} with ${EDIT_IN_PLACE} by itself, or give it destination "here"`;
  /** Whether a command that changes the design only looks at the design file it names. */
  const looksAt = (id: unknown): boolean => typeof id === "string" && (DESIGN_INPUT_COMMANDS.has(id) || DESIGN_SOURCE_COMMANDS.has(id));
  /** Lets the assets a refused call put in go again (the runtime keeps any a log entry names), so refused files, up to
   *  256 MiB each, do not pile up in memory. */
  const dropAssets = async (ctx: ToolContext, names: readonly string[]): Promise<void> => {
    for (const name of names) await ctx.request({ kind: "asset.drop", name });
  };
  /** The params with each design file a read names (DESIGN_SIDE_COMMANDS, DESIGN_INPUT_COMMANDS) put in as an asset; `added` names those to let go. */
  const withDesignFiles = async (ctx: ToolContext, id: unknown, params: Record<string, unknown>, at = "/params"): Promise<Result<{ params: Record<string, unknown>; added: string[] }>> => {
    const added: string[] = [], out = { ...params };
    if (typeof id !== "string") return { ok: true, value: { params, added } };
    const refuse = async (error: ErrorBase, pointer: string) => {
      await dropAssets(ctx, added);
      return { ok: false as const, error: { ...error, context: { ...error.context, pointer } } };
    };
    /** The asset the file at `file` was put in as. */
    const taken = async (file: string): Promise<Result<string>> => {
      const refused = (error: ErrorBase) => ({ ok: false as const, error });
      if (!options.designFiles) return refused(badParams(nameOf("read"), "", "absent here, where no files are read: name a state of the open design by its `revision` (get_history lists them), or open the file's design with nuocad-mcp", file));
      const read = await options.designFiles(file);
      if ("error" in read) return refused(read.error);
      const r = await ctx.request({ kind: "asset.add", bytes: read.bytes });
      if (r.kind !== "asset.added") return refused(r.kind === "failed" ? r.error : badParams(nameOf("read"), "", "a design file the runtime takes", file));
      if (r.ok) added.push(r.asset.asset);
      return r.ok && r.asset.format === "nuocad" ? { ok: true, value: r.asset.asset } : refused(badParams(nameOf("read"), "", "a NuoCAD design file (.nuocad, or a .jsonl log)", file));
    };
    const isFile = (v: unknown): v is string => typeof v === "string" && v !== "" && !DESIGN_ASSET_PATH.test(v);
    if (out["design"] === undefined && Object.hasOwn(OWN_DESIGN_COMMANDS, id) && OWN_DESIGN_COMMANDS[id]!(out)) {
      const own = options.ownDesign?.() ?? null;
      if (own === null) return refuse(badParams(nameOf("read"), "", options.ownDesign ? "a design file: the open design has none of its own yet" : "a design file, as this server knows no file of the open design", undefined), `${at}/design`);
      out["design"] = own;
    }
    if (DESIGN_INPUT_COMMANDS.has(id) && isFile(out["design"])) {
      const r = await taken(out["design"]);
      if (!r.ok) return refuse(r.error, `${at}/design`);
      out["design"] = r.value;
    }
    if (DESIGN_SOURCE_COMMANDS.has(id) && isFile(out["path"])) {
      const r = await taken(out["path"]);
      if (!r.ok) return refuse(r.error, `${at}/path`);
      out["source"] ??= out["path"];
      out["path"] = r.value;
    }
    for (const side of DESIGN_SIDE_COMMANDS.has(id) ? ["a", "b"] : []) {
      const given = out[side], file = isRecord(given) ? given["file"] : undefined;
      if (!isRecord(given) || !isFile(file)) continue;
      const r = await taken(file);
      if (!r.ok) return refuse(r.error, `${at}/${side}/file`);
      out[side] = { ...given, file: r.value };
    }
    return { ok: true, value: { params: out, added } };
  };
  /** The params of one command with the files they name put in as assets, which `into` takes note of; `at`: where they stand in
   *  the call. `amended`: the params of a step that is there, of that command. */
  const withCommandFiles = async (ctx: ToolContext, into: Loaded, command: unknown, sent: unknown, at: string, amended?: { linked: boolean }): Promise<Result<Record<string, unknown> | undefined>> => {
    // Without params a command may still look at the design's own file.
    const given = sent === undefined ? {} : sent;
    if (typeof command !== "string" || !isRecord(given)) return { ok: true, value: sent as undefined };
    if (command === EDIT_IN_PLACE) {
      const r = await withDefinitionFiles(ctx, given, definitionFiles);
      if (r.ok) into.told.push({ ran: r.value, given });
      return r;
    }
    const key = STL_INPUT_COMMANDS.has(command) ? "input" : command === "inspect.compare_picture" ? "reference" : "path";
    const withAsset = await withImageAsset(ctx, command, given, `${at}/${key}`, !amended, amended?.linked);
    if (!withAsset.ok) return withAsset;
    if (withAsset.value.added) into.added.push(withAsset.value.added);
    if (withAsset.value.held) into.held.push(withAsset.value.held);
    into.notes.push(...(withAsset.value.notes ?? []));
    const withDesigns = await withDesignFiles(ctx, command, withAsset.value.params, at);
    if (!withDesigns.ok) return withDesigns;
    into.added.push(...withDesigns.value.added);
    into.held.push(...withDesigns.value.added);
    if (withDesigns.value.params === given) {
      if (sent !== undefined) into.told.push({ ran: given, given });
      return { ok: true, value: sent as Record<string, unknown> | undefined };
    }
    into.told.push({ ran: withDesigns.value.params, given });
    return { ok: true, value: withDesigns.value.params };
  };
  /** The params of a call with the files it names put in as assets (`added`), as the tool that runs it reads them: a
   *  command's own params, or those of the calls edit.try and timeline.roll_to hold. `told`: each of those calls' params as
   *  they run and as they were given, so that the answer repeats what was given (`asGiven`). */
  const withFiles = async (ctx: ToolContext, id: string, params: Record<string, unknown>, pointer: string): Promise<Result<{ params: Record<string, unknown> } & Loaded>> => {
    const loaded: Loaded = { added: [], held: [], told: [], notes: [] };
    const one = (command: unknown, given: unknown, at: string, amended?: { linked: boolean }) => withCommandFiles(ctx, loaded, command, given, at, amended);
    const done = async (r: Result<Record<string, unknown> | undefined>): Promise<Result<{ params: Record<string, unknown> } & Loaded>> => {
      if (r.ok) return { ok: true, value: { params: r.value ?? params, ...loaded } };
      await dropAssets(ctx, loaded.added);
      return r;
    };
    /** A call held by another is one this server runs too. */
    const outside = (command: unknown, at: string): Result<undefined> | null => (pick && typeof command === "string" && !matchesCommand(command, pick) ? { ok: false, error: badParams(nameOf("read"), at, "a command this server accepts", command) } : null);
    if (id === "timeline.roll_to" && isRecord(params["read"])) {
      const call = params["read"], no = outside(call["id"], `${pointer}/read/id`);
      if (no) return done(no);
      const r = await one(call["id"], call["params"], `${pointer}/read/params`);
      return done(r.ok && r.value ? { ok: true, value: { ...params, read: { ...call, params: r.value } } } : r);
    }
    if (id !== "edit.try") return done(await one(id, params, pointer));
    if (Array.isArray(params["steps"])) {
      const steps: unknown[] = [];
      for (const [i, st] of (params["steps"] as unknown[]).entries()) {
        if (!isRecord(st)) return done({ ok: true, value: params });
        const no = outside(st["id"], `${pointer}/steps/${i}/id`);
        if (no) return done(no);
        if (writesDefinition(st["id"], st["params"])) return done({ ok: false, error: badParams(nameOf("read"), `${pointer}/steps/${i}/id`, WRITES_ALONE, EDIT_IN_PLACE) });
        const r = await one(st["id"], st["params"], `${pointer}/steps/${i}/params`);
        if (!r.ok) return done(r);
        steps.push(r.value ? { ...st, params: r.value } : st);
      }
      return done({ ok: true, value: { ...params, steps } });
    }
    const step = params["amend"] ?? params["retract"];
    if (typeof step === "string" && step) {
      const no = await stepOutside(ctx, nameOf("read"), step);
      if (no) return done({ ok: false, error: { ...no, context: { ...no.context, pointer: `${pointer}/${params["amend"] === step ? "amend" : "retract"}` } } });
    }
    if (typeof params["resolve"] === "string") {
      const no = await conflictOutside(ctx, nameOf("read"), params["resolve"]);
      if (no) return done({ ok: false, error: { ...no, context: { ...no.context, pointer: `${pointer}/resolve` } } });
    }
    if (params["retract"] !== undefined || params["resolve"] !== undefined) return done({ ok: true, value: params });
    const amended = typeof params["amend"] === "string" && isRecord(params["params"]) ? await amendedStep(ctx, params["amend"], params["params"]) : null;
    const no = params["amend"] === undefined ? outside(params["id"], `${pointer}/id`) : null;
    if (no) return done(no);
    const r = params["amend"] !== undefined ? await one(amended?.command, params["params"], `${pointer}/params`, { linked: amended?.linked === true }) : await one(params["id"], params["params"], `${pointer}/params`);
    return done(r.ok && r.value ? { ok: true, value: { ...params, params: r.value } } : r);
  };
  /** What an amend's file names need to know of the step: its command, and whether its import is linked already. */
  const amendedStep = async (ctx: ToolContext, stepId: unknown, params: Record<string, unknown>): Promise<{ command: string | undefined; linked: boolean }> => {
    let command: string | undefined;
    if (typeof params["path"] === "string" && (options.images || options.stepFiles || options.meshFiles || options.linkedDesigns)) {
      const state = await ctx.state();
      command = state.ok ? state.value.steps.find((s) => s.stepId === stepId)?.command : undefined;
    }
    // An import linked already stays linked, to the file read now (step A3a).
    let linked = false;
    if ((command === "file.insert_step" || command === "component.insert_design") && params["link"] === undefined) {
      const links = await ctx.read("component.links", {});
      linked = links.ok && ((links.value.value as { links?: { step?: unknown }[] }).links ?? []).some((l) => l.step === stepId);
    }
    return { command, linked };
  };
  const mutation = async (ctx: ToolContext, call: OpCall, meta: ToolMeta, added: readonly string[] = [], notes: readonly string[] = []): Promise<ToolResult> => {
    const r = await ctx.mutate(call, meta);
    if (!r.ok) await dropAssets(ctx, added);
    return r.ok ? answer({ ...r.value, ...(notes.length ? { warnings: [...notes, ...r.value.warnings] } : {}), operationId: meta.operationId }) : refusal(r.error);
  };
  // One extract after the other: two calls with the same operationId would both take the change for their own, and one that
  // failed to write would undo it for the other.
  let extracting: Promise<unknown> = Promise.resolve();
  /** The extracts whose file was written, by their operationIds: the steps that link a component to it, one in each design
   *  that used the id. */
  const written = new Map<string, Set<unknown>>();
  const extracted = (...call: Parameters<typeof extractedNow>): Promise<ToolResult> => {
    const r = extracting.then(() => extractedNow(...call));
    extracting = r.catch(() => undefined);
    return r;
  };
  /** component.extract where the host writes files: the component linked to the file it then writes, both or neither. */
  const extractedNow = async (ctx: ToolContext, params: Record<string, unknown>, meta: ToolMeta, at: ReturnType<DesignTarget>): Promise<ToolResult> => {
    if ("error" in at) return refusal({ ...at.error, context: { ...at.error.context, pointer: "/params/path" } });
    // There is such a file: only an extract sent again, whose own it is in the design that is open, goes on.
    const linked = at.taken && written.has(meta.operationId) ? await ctx.read("component.links", {}) : null;
    if (linked && !linked.ok) return refusal(linked.error);
    const mine = ((linked?.value.value as { links?: { step?: unknown }[] } | undefined)?.links ?? []).some((l) => written.get(meta.operationId)!.has(l.step));
    if (at.taken && !mine) return refusal({ ...at.taken, context: { ...at.taken.context, pointer: "/params/path" } });
    const before = await ctx.state();
    if (!before.ok) return refusal(before.error);
    const r = await ctx.mutate({ op: "execute", id: EXTRACT, params: { ...params, link: { file: at.file, ...(at.relative ? { relative: at.relative } : {}) } } }, meta);
    if (!r.ok) return refusal(r.error);
    // The answer of an earlier call with this operationId, sent again: the design did not change now, so nothing is undone
    // for it, and only a component that is still linked to the file gets it.
    const again = r.value.revision <= before.value.revision;
    let name = String((r.value as { file?: unknown }).file);
    if (again) {
      const links = await ctx.read("component.links", {});
      if (!links.ok) return refusal(links.error);
      const own = ((links.value.value as { links?: { component?: unknown; file?: unknown; path?: unknown }[] }).links ?? []).find((l) => l.file === at.file && l.component === (r.value as { component?: unknown }).component);
      // The file is the link's from then on: one that is there stays, and a missing one is written as the design has it now.
      if (own && at.taken) return answer({ ...r.value, operationId: meta.operationId });
      if (own) name = String(own.path);
      else return refusal(badParams(EXTRACT, "/operationId", "a fresh operationId: the extract this one made was undone or changed since", meta.operationId));
    }
    const copy = await ctx.request({ kind: "asset", name });
    try {
      if (copy.kind !== "asset" || !copy.ok) throw new Error("the new design could not be read back");
      at.write(copy.bytes);
    } catch (e) {
      if (again) return refusal({ code: "Internal", what: `${EXTRACT}: ${String(params["path"])} could not be written: ${errorText(e)}`, recovery: "make the place writable and send the call again, or undo the extract: the component is linked to a file that is not there", sideEffects: "none", context: { id: EXTRACT, pointer: "/params/path" } });
      const back = await ctx.mutate({ op: "undo" }, ctx.meta(`${EXTRACT}: the file could not be written`, r.value.revision));
      return refusal({ code: "Internal", what: `${EXTRACT}: ${String(params["path"])} could not be written: ${errorText(e)}`, recovery: back.ok ? "give another path; the design is as it was before" : "undo the extract (the component is linked to a file that is not there), then give another path", sideEffects: back.ok ? "none" : "unknown", context: { id: EXTRACT, pointer: "/params/path" } });
    }
    written.set(meta.operationId, (written.get(meta.operationId) ?? new Set()).add(r.value.feature));
    return answer({ ...r.value, operationId: meta.operationId });
  };
  /** A step's command, when the pick holds it: amend and retract change a step of that command. */
  const stepOutside = async (ctx: ToolContext, tool: string, stepId: unknown): Promise<ErrorBase | null> => {
    if (typeof stepId !== "string" || !stepId) return badParams(tool, "/step_id", "a step id from get_state", stepId);
    if (!pick) return null;
    const state = await ctx.state();
    if (!state.ok) return state.error;
    const step = state.value.steps.find((s) => s.stepId === stepId);
    return step && !allowed(step.command) ? badParams(tool, "/step_id", `a step of a command this server accepts; ${stepId} is a ${step.command}`, stepId) : null;
  };
  /** A conflict's step, when the pick holds its command: a resolution rebinds that step's reference or retracts it. */
  const conflictOutside = async (ctx: ToolContext, tool: string, key: string): Promise<ErrorBase | null> => {
    if (!pick) return null;
    const state = await ctx.state();
    if (!state.ok) return state.error;
    const conflict = state.value.conflicts.find((c) => c.conflictKey === key);
    const step = conflict && state.value.steps.find((s) => s.stepId === conflict.ownerStep);
    return step && !allowed(step.command) ? badParams(tool, "/conflict_key", `a conflict of a step of a command this server accepts; ${key} is of ${step.stepId}, a ${step.command}`, key) : null;
  };

  /** Runs a file-io or external command through the host's handler: params checked by the runtime first. */
  const handled = async (ctx: ToolContext, tool: string, effects: "file-io" | "external", args: Record<string, unknown>): Promise<ToolResult> => {
    const bad = await lookUp(ctx, args["id"], effects, tool);
    if (bad) return refusal(bad);
    const id = args["id"] as string;
    const params = paramsOf(tool, args);
    if (!params.ok) return refusal(params.error);
    // An export the host writes (a read-only command) is checked by its read, as `read` checks it: a command's own
    // parser may take more than its schema says (DXF's units in any case).
    const isRead = (await ctx.commands()).some((c) => c.id === id && c.effects === "read-only");
    const checked = isRead ? { ok: true as const, value: params.value } : await ctx.check(id, params.value);
    if (!checked.ok) return refusal(checked.error);
    const handler = (effects === "file-io" ? files : external)[id]!;
    let r: HandlerResult;
    try {
      r = await handler(checked.value as Record<string, unknown>, ctx);
    } catch (e) {
      return refusal({ code: "Internal", what: `${id} failed in the host: ${errorText(e)}`, recovery: "retry; if it fails again, report it to the host's author", sideEffects: effects === "file-io" ? "unknown" : "none", context: { id } });
    }
    if (r.error) return refusal(r.error);
    const structured = r.revision !== undefined && isRecord(r.structured) ? { ...r.structured, revision: r.revision } : r.revision !== undefined ? { value: r.structured, revision: r.revision } : r.structured;
    return r.text !== undefined ? { structured, text: r.text } : answer(structured);
  };

  const ids = (commands: readonly CommandSummary[], effects: CommandSummary["effects"]): string =>
    shown(commands)
      .filter((c) => c.effects === effects)
      .map((c) => c.id)
      .join(", ") || "(none)";

  const defaults: Record<DefaultToolName, { description: Description; inputSchema: Record<string, unknown>; annotations: ToolAnnotations; handler: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult> }> = {
    read: {
      description: (c) => `Run a read-only command: it answers from the design and changes nothing. Its params' schema: describe_command. Commands: ${ids(c, "read-only")}.`,
      inputSchema: { type: "object", properties: { id: { type: "string", description: "A read-only command id" }, params: { type: "object", description: "The command's params" }, ...LIMIT_PROPERTY }, required: ["id"], additionalProperties: false },
      annotations: READ_ONLY,
      async handler(args, ctx) {
        const bad = await lookUp(ctx, args["id"], "read-only", nameOf("read"));
        if (bad) return refusal(bad);
        const limit = limitOf(nameOf("read"), args);
        if (!limit.ok) return refusal(limit.error);
        const params = paramsOf(nameOf("read"), args);
        if (!params.ok) return refusal(params.error);
        // An export given a file to write goes to the file tool, which writes it (the read itself writes nothing).
        const file = params.value["path"];
        if (typeof file === "string" && Object.hasOwn(files, args["id"] as string) && has("file")) {
          return refusal({ ...badParams(nameOf("read"), "/params/path", `absent or null in ${nameOf("read")}, which returns the file: to write it to ${file}, send the same call to ${nameOf("file")}`, file), recovery: `call ${nameOf("file")} with the same id and params; nothing was written` });
        }
        if (args["id"] === WHERE_USED && options.whereUsed) {
          const checked = await ctx.check(WHERE_USED, params.value);
          if (!checked.ok) return refusal(checked.error);
          const r = await options.whereUsed(checked.value as Parameters<WhereUsed>[0], limit.value.limitMs);
          if (!r.ok) return refusal(r.error);
          const state = await ctx.state();
          return state.ok ? answer({ value: r.value, revision: state.value.revision }) : refusal(state.error);
        }
        // A file a read names (compare_picture's reference image, the STL file.stl_to_step converts) is the design's only
        // for the read: let go again after it, also when the read throws.
        const loaded = await withFiles(ctx, args["id"] as string, params.value, "/params");
        if (!loaded.ok) return refusal(loaded.error);
        try {
          const r = asGiven(await ctx.read(args["id"] as string, loaded.value.params, limit.value.limitMs), loaded.value);
          // The host says what it finds of each linked file (step A3a), as upstream's component.links does.
          if (r.ok && args["id"] === "component.links" && options.linkFiles) return withImages({ ...r.value, value: { links: withLinkStates((r.value.value as { links?: LinkEntry[] }).links ?? [], options.linkFiles) } });
          return r.ok ? withImages(r.value) : refusal(r.error);
        } finally {
          for (const name of loaded.value.added) await ctx.request({ kind: "asset.drop", name, afterRead: true });
        }
      },
    },
    execute: {
      description: (c) => `Run a command that changes the design: it lands in the history, undoable. Its params' schema: describe_command. Commands: ${ids(c, "mutating")}.`,
      inputSchema: {
        type: "object",
        properties: { id: { type: "string", description: "A mutating command id" }, params: { type: "object", description: "The command's params" }, ...META_PROPERTIES, ...FILES_PROPERTY },
        required: ["id", "intent", "expected_revision"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      async handler(args, ctx) {
        const tool = nameOf("execute");
        const bad = await lookUp(ctx, args["id"], "mutating", tool);
        if (bad) return refusal(bad);
        const params = paramsOf(tool, args);
        if (!params.ok) return refusal(params.error);
        const meta = metaOf(ctx, tool, args);
        if (isError(meta)) return refusal(meta);
        if (args["id"] === EXTRACT && options.designTarget && typeof params.value["path"] === "string") return extracted(ctx, params.value, meta, options.designTarget(params.value["path"]));
        const loaded = await withFiles(ctx, args["id"] as string, params.value, "/params");
        if (!loaded.ok) return refusal((await landedBefore(ctx, tool, args)) ?? loaded.error);
        const moved = await otherFiles(ctx, tool, args, loaded.value.held);
        if (moved) {
          await dropAssets(ctx, loaded.value.added);
          return refusal(moved);
        }
        if (args["id"] === EDIT_IN_PLACE) {
          const r = await editDefinition(ctx, loaded.value.params, meta, definitionFiles);
          return r.ok ? answer({ ...r.value, operationId: meta.operationId }) : refusal(r.error);
        }
        const r = await mutation(ctx, { op: "execute", id: args["id"] as string, params: loaded.value.params }, meta, loaded.value.added, loaded.value.notes);
        // A design file it only looked at is let go again; one the history names now stays.
        if (!r.isError && looksAt(args["id"])) await dropAssets(ctx, loaded.value.added);
        return r;
      },
    },
    batch: {
      description: (c) =>
        `Run several commands that change the design as one change: all land, or none (the first refused or unbuildable step rolls back the rest, naming its index). A step names what an earlier one made: "$0" is step 0's step id, "$0.created.curves.1" a value of its result, "$0~3:top" the top of a pattern's third copy, and "\${0.created.bodies.0}" a value inside a longer name. One undo takes the batch back. Commands: ${ids(c, "mutating")}.`,
      inputSchema: {
        type: "object",
        properties: {
          steps: {
            type: "array",
            minItems: 1,
            maxItems: 200,
            items: {
              type: "object",
              properties: { id: { type: "string", description: "A mutating command id" }, params: { type: "object", description: "The command's params" }, intent: { type: "string", description: "Why this step; default the batch's intent" } },
              required: ["id"],
              additionalProperties: false,
            },
          },
          ...META_PROPERTIES,
          ...FILES_PROPERTY,
        },
        required: ["steps", "intent", "expected_revision"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      async handler(args, ctx) {
        const tool = nameOf("batch");
        const steps = args["steps"];
        if (!Array.isArray(steps) || steps.length === 0) return refusal(badParams(tool, "/steps", "a list of steps {id, params?, intent?}", steps));
        const out: BatchStep[] = [];
        const added: string[] = [], held: string[] = [], lookedAt: string[] = [], notes: string[] = [];
        const refuse = async (e: ErrorBase): Promise<ToolResult> => (await dropAssets(ctx, added), refusal(e));
        for (const [i, st] of steps.entries()) {
          if (st === null || typeof st !== "object" || Array.isArray(st)) return refuse(badParams(tool, `/steps/${i}`, "a step {id, params?, intent?}", st));
          const step = st as Record<string, unknown>;
          const extra = Object.keys(step).find((k) => k !== "id" && k !== "params" && k !== "intent");
          if (extra !== undefined) return refuse(badParams(tool, `/steps/${i}/${extra}`, "absent: a step takes id, params and intent", step[extra]));
          const bad = await lookUp(ctx, step["id"], "mutating", tool);
          if (bad) return refuse({ ...bad, context: { ...bad.context, index: i } });
          if (step["id"] === EXTRACT && options.designTarget) return refuse({ ...badParams(tool, `/steps/${i}/id`, `a command that writes no file: call ${nameOf("execute")} with ${EXTRACT} by itself`, EXTRACT), context: { index: i, pointer: `/steps/${i}/id` } });
          if (writesDefinition(step["id"], step["params"])) return refuse({ ...badParams(tool, `/steps/${i}/id`, WRITES_ALONE, EDIT_IN_PLACE), context: { index: i, pointer: `/steps/${i}/id` } });
          let stepParams = step["params"] as Record<string, unknown> | undefined;
          const loaded: Loaded = { added: [], held: [], told: [], notes: [] };
          const r = await withCommandFiles(ctx, loaded, step["id"], stepParams, `/steps/${i}/params`);
          added.push(...loaded.added);
          held.push(...loaded.held);
          if (!r.ok) return refuse((await landedBefore(ctx, tool, args)) ?? { ...r.error, context: { ...r.error.context, index: i } });
          for (const n of loaded.notes) notes.push(`steps/${i}: ${n}`);
          if (looksAt(step["id"])) lookedAt.push(...loaded.added);
          stepParams = r.value;
          out.push({ command: step["id"] as string, ...(stepParams !== undefined ? { params: stepParams } : {}), ...(step["intent"] !== undefined ? { intent: step["intent"] as string } : {}) });
        }
        const meta = metaOf(ctx, tool, args);
        if (isError(meta)) return refuse(meta);
        const moved = await otherFiles(ctx, tool, args, held);
        if (moved) return refuse(moved);
        const r = await mutation(ctx, { op: "batch", steps: out }, meta, added, notes);
        if (!r.isError) await dropAssets(ctx, lookedAt);
        return r;
      },
    },
    list_commands: {
      description: "List the commands, each with its effect class and a one-line signature. Filter by patterns (an id, or a prefix ending in *: sketch.*); list a namespace rather than everything.",
      inputSchema: { type: "object", properties: { filter: { type: "array", items: { type: "string" }, description: "Patterns: an id, or a prefix ending in * (sketch.*)" } }, additionalProperties: false },
      annotations: READ_ONLY,
      async handler(args, ctx) {
        const filter = args["filter"];
        if (filter !== undefined && (!Array.isArray(filter) || !filter.every((f) => typeof f === "string"))) return refusal(badParams(nameOf("list_commands"), "/filter", "a list of patterns", filter));
        const list = shown(await ctx.commands()).filter((c) => !filter || matchesCommand(c.id, filter as string[]));
        return answer({ commands: list.map((c) => ({ id: c.id, effects: c.effects, signature: c.signature, summary: c.summary })) });
      },
    },
    describe_command: {
      description: "Describe one command: its summary, effect class, params and result as JSON Schema, and what the port supports and refuses of it. Or several as TypeScript declarations (as: \"typescript\"), for a script that calls them: a compiler then finds a wrong key or value.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "A command id from list_commands" },
          commands: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 200, description: "With as: \"typescript\": ids, or prefixes ending in * (sketch.*)" },
          as: { type: "string", enum: ["json_schema", "typescript"], description: "Default json_schema" },
        },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
      async handler(args, ctx) {
        const tool = nameOf("describe_command"), { id, commands, as = "json_schema" } = args;
        if (as !== "json_schema" && as !== "typescript") return refusal(badParams(tool, "/as", "json_schema or typescript", as));
        if (commands !== undefined) {
          if (as !== "typescript") return refusal(badParams(tool, "/commands", "only with as: \"typescript\"", commands));
          if (id !== undefined) return refusal(badParams(tool, "/id", "absent with `commands`", id));
          if (!Array.isArray(commands) || !commands.length || !commands.every((c) => typeof c === "string")) return refusal(badParams(tool, "/commands", "ids, or prefixes ending in *", commands));
          const list = shown(await ctx.commands(true)).map((c) => c.id), nothing = commands.findIndex((c) => !list.some((x) => matchesCommand(x, [c as string])));
          if (nothing >= 0) return refusal({ ...unknownCommand(commands[nothing] as string, nearestId(commands[nothing] as string, list)), context: { pointer: `/commands/${nothing}` } });
          const found: CommandDescription[] = [];
          for (const c of list.filter((x) => matchesCommand(x, commands as string[]))) {
            const r = await ctx.describe(c);
            if (!r.ok) return refusal(r.error);
            found.push(r.value);
          }
          const declarations = scriptTypes(found);
          return answer({ commands: found.map((c) => c.id), declarations }, declarations);
        }
        if (typeof id !== "string" || !id) return refusal(badParams(tool, "/id", "a command id from list_commands", id));
        // A command this server does not run is refused here: outside the pick as unknown (the runtime's refusal would
        // suggest the nearest of all commands), a file-io or external one without a handler as unavailable.
        let all = await ctx.commands();
        if (!all.some((c) => c.id === id)) all = await ctx.commands(true);
        const inside = shown(all).map((c) => c.id);
        if (!inside.includes(id)) {
          const hidden = all.find((c) => c.id === id && (!pick || matchesCommand(id, pick)));
          if (hidden) return refusal(unavailable(id, hidden.effects));
          if (pick) return refusal(unknownCommand(id, nearestId(id, inside)));
        }
        const r = await ctx.describe(id);
        if (!r.ok) return refusal(r.error);
        if (as === "typescript") {
          const declarations = scriptTypes([r.value]);
          return answer({ commands: [id], declarations }, declarations);
        }
        return answer(r.value, describeText(r.value, toolFor(r.value.effects)));
      },
    },
    get_state: {
      description: "The design's state: its revision, the steps with their status, the bodies with their measures, the conflicts, and the open sketch.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: READ_ONLY,
      async handler(_args, ctx) {
        const r = await ctx.state();
        return r.ok ? answer(r.value) : refusal(r.error);
      },
    },
    get_history: {
      description: "How the design was built: the log's entries after a revision (default all), oldest first, each with its kind, step, command, intent and time, whether it is on the design's path (undone entries are not), and the change (unit) and extension step it belongs to.",
      inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0, description: "Only entries after this revision" }, limit: { type: "integer", minimum: 1, maximum: 500, description: "At most this many, the latest (default 500)" } }, additionalProperties: false },
      annotations: READ_ONLY,
      async handler(args, ctx) {
        const tool = nameOf("get_history");
        const since = args["since"], limit = args["limit"];
        if (since !== undefined && !(Number.isInteger(since) && (since as number) >= 0)) return refusal(badParams(tool, "/since", "a revision (an integer from 0)", since));
        if (limit !== undefined && !(Number.isInteger(limit) && (limit as number) >= 1)) return refusal(badParams(tool, "/limit", "an integer from 1 to 500", limit));
        const r = await ctx.request({ kind: "history", ...(since !== undefined ? { since: since as number } : {}), ...(limit !== undefined ? { limit: limit as number } : {}) });
        if (r.kind !== "history") return refusal(r.kind === "failed" ? r.error : internal(`unexpected runtime answer ${r.kind}`));
        const { kind: _k, ...history } = r;
        void _k;
        return answer(history);
      },
    },
    get_operation: {
      description: "What became of a change sent with an operationId (after a lost answer, say): committed, with the revision and its result while it is kept, or unknown (it never landed, so it can be sent again).",
      inputSchema: { type: "object", properties: { operationId: { type: "string", description: "The operationId the change was sent with" } }, required: ["operationId"], additionalProperties: false },
      annotations: READ_ONLY,
      async handler(args, ctx) {
        const op = args["operationId"];
        if (typeof op !== "string" || !op) return refusal(badParams(nameOf("get_operation"), "/operationId", "the operationId a change was sent with", op));
        const r = await ctx.request({ kind: "operation", operationId: op });
        if (r.kind !== "operation") return refusal(r.kind === "failed" ? r.error : internal(`unexpected runtime answer ${r.kind}`));
        return answer(r.operation);
      },
    },
    file: {
      description: (c) => {
        const exports = shown(c).filter(writesFile).map((x) => x.id);
        return `Run a file command: save the design to a file or open one in its place, or make or open a link that holds a design${exports.length ? `, or write an export to a file (${exports.join(", ")} with \`path\`: the format from its extension, an existing file replaced, an export record kept with the design)` : ""}. The host decides which paths it reads and writes. Opening replaces the design, and none of these is undone by undo. Commands: ${[ids(c, "file-io"), ...exports].join(", ")}.`;
      },
      inputSchema: { type: "object", properties: { id: { type: "string", description: "A file-io command id, or an export to write to its `path`" }, params: { type: "object", description: "The command's params" } }, required: ["id"], additionalProperties: false },
      // Opening a link may fetch a design from another site.
      annotations: files["doc.open_link"] ? { ...FILE_IO, openWorldHint: true } : FILE_IO,
      handler: (args, ctx) => handled(ctx, nameOf("file"), "file-io", args),
    },
    external: {
      description: (c) => `Run an external command: the host runs it outside the CAD runtime (an analysis, say) and answers with the revision of the design it read. It changes nothing in the design itself. Commands: ${ids(c, "external")}.`,
      inputSchema: { type: "object", properties: { id: { type: "string", description: "An external command id" }, params: { type: "object", description: "The command's params" } }, required: ["id"], additionalProperties: false },
      annotations: EXTERNAL,
      handler: (args, ctx) => handled(ctx, nameOf("external"), "external", args),
    },
    amend: {
      description: "Change the params of a step already in the design (an Edit Feature): the steps after it rebuild.",
      inputSchema: {
        type: "object",
        properties: { step_id: { type: "string", description: "The step's id (get_state)" }, params: { type: "object", description: "The params to change" }, current_names: { type: "boolean", description: "Read body names, and a fillet's or chamfer's edge names, in params as they are now. Default: a name the step recorded keeps its body or edge, even if another took the name" }, ...META_PROPERTIES, ...FILES_PROPERTY },
        required: ["step_id", "params", "intent", "expected_revision"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      async handler(args, ctx) {
        const tool = nameOf("amend");
        const outside = await stepOutside(ctx, tool, args["step_id"]);
        if (outside) return refusal(outside);
        const params = paramsOf(tool, args);
        if (!params.ok) return refusal(params.error);
        const names = args["current_names"];
        if (names !== undefined && typeof names !== "boolean") return refusal(badParams(tool, "/current_names", "true or false", names));
        const meta = metaOf(ctx, tool, args);
        if (isError(meta)) return refusal(meta);
        // A new `path` of a canvas.insert step (a decal's too) or a file.insert_step may name a file, as in execute.
        const { command, linked } = await amendedStep(ctx, args["step_id"], params.value);
        const loaded: Loaded = { added: [], held: [], told: [], notes: [] };
        const r = await withCommandFiles(ctx, loaded, command, params.value, "/params", { linked });
        const no = r.ok ? await otherFiles(ctx, tool, args, loaded.held) : ((await landedBefore(ctx, tool, args)) ?? r.error);
        if (no) {
          await dropAssets(ctx, loaded.added);
          return refusal(no);
        }
        return mutation(ctx, { op: "amend", stepId: args["step_id"] as string, params: (r.ok && r.value) || params.value, ...(names === true ? { current_names: true } : {}) }, meta, loaded.added, loaded.notes);
      },
    },
    retract: {
      description: "Take a step out of the design (Delete): the steps after it rebuild without it; undo brings it back. A requirement that is not met is retracted only with `weaken`: why it may go.",
      // maxLength 2000 is MAX_PROSE of src/ops/requirement-params.ts, written out: this entry loads no op layer (tests/mcp.test.ts checks they agree).
      inputSchema: { type: "object", properties: { step_id: { type: "string", description: "The step's id (get_state)" }, weaken: { type: "object", properties: { reason: { type: "string", minLength: 1, maxLength: 2000 } }, required: ["reason"], additionalProperties: false, description: "Retracting a requirement that fails, conflicts or is unknown: why (the log keeps it)" }, ...META_PROPERTIES }, required: ["step_id", "intent", "expected_revision"], additionalProperties: false },
      annotations: MUTATING,
      async handler(args, ctx) {
        const tool = nameOf("retract");
        const outside = await stepOutside(ctx, tool, args["step_id"]);
        if (outside) return refusal(outside);
        const meta = metaOf(ctx, tool, args);
        if (isError(meta)) return refusal(meta);
        const weaken = args["weaken"] as { reason: string } | undefined;
        return mutation(ctx, { op: "retract", stepId: args["step_id"] as string, ...(weaken ? { weaken } : {}) }, meta);
      },
    },
    resolve: {
      description: "Answer a conflict (get_state's conflicts): rebind the reference to another entity, or retract the step that holds it.",
      inputSchema: {
        type: "object",
        properties: {
          conflict_key: { type: "string", description: "The conflict's key (get_state)" },
          choice: { type: "object", description: "{rebind: an entity reference} or {retract: true}" },
          ...META_PROPERTIES,
        },
        required: ["conflict_key", "choice", "intent", "expected_revision"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      async handler(args, ctx) {
        const tool = nameOf("resolve");
        const key = args["conflict_key"];
        if (typeof key !== "string" || !key) return refusal(badParams(tool, "/conflict_key", "a conflict's key from get_state", key));
        const outside = await conflictOutside(ctx, tool, key);
        if (outside) return refusal(outside);
        const meta = metaOf(ctx, tool, args);
        if (isError(meta)) return refusal(meta);
        return mutation(ctx, { op: "resolve", conflictKey: key, choice: args["choice"] as ResolutionChoice }, meta);
      },
    },
  };

  const tools: Tool[] = [];
  for (const t of DEFAULT_TOOLS) {
    if (!has(t)) continue;
    const base = defaults[t];
    const o = options.override?.[t];
    if (o?.annotations) {
      const looser = looserAnnotations(base.annotations, o.annotations);
      if (looser) throw new Error(`override of ${t}: ${looser}; an override may make annotations stricter, never looser`);
    }
    const description: Description = !o?.description
      ? base.description
      : typeof o.description === "string"
        ? o.description
        : typeof base.description === "string"
          ? o.description(base.description)
          : ((f, b) => (c: readonly CommandSummary[]) => f(b(c)))(o.description, base.description);
    tools.push(
      defineTool({
        name: nameOf(t),
        ...(o?.title !== undefined ? { title: o.title } : {}),
        description,
        inputSchema: base.inputSchema,
        annotations: { ...base.annotations, ...o?.annotations },
        handler: base.handler,
      }),
    );
  }
  const names = tools.map((t) => t.name);
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) throw new Error(`two tools are named ${twice}`);
  return tools;
}

/** A file-io or external command this server has no handler for: registered, but nothing here runs it. */
function unavailable(id: string, effects: string): ErrorBase {
  return {
    code: "Unavailable",
    what: `${id} is registered, but nothing in this server runs it (an ${effects} command needs a handler from the host)`,
    recovery: "use another command; the host must pass a handler for this one",
    sideEffects: "none",
    context: { id, effects },
  };
}

/** A read's answer ({value, revision}), with the pictures its value carries in `images` ([{mimeType, data: base64}], as
 *  inspect.compare_picture's overlay) sent as images for the model to look at; the value keeps each picture's type and
 *  size in bytes in their place. */
export function withImages(answered: unknown): ToolResult {
  const value = isRecord(answered) ? answered["value"] : undefined;
  const list = isRecord(value) ? value["images"] : undefined;
  if (!Array.isArray(list) || !list.every((i) => isRecord(i) && typeof i["mimeType"] === "string" && typeof i["data"] === "string")) return answer(answered);
  // atob, not the op layer's decoder: src/lib/mcp.ts loads no op layer.
  const images = (list as { mimeType: string; data: string }[]).map((i) => ({ mimeType: i.mimeType, data: Uint8Array.from(atob(i.data), (c) => c.charCodeAt(0)) }));
  const kept = { ...(value as Record<string, unknown>), images: images.map((i) => ({ mimeType: i.mimeType, bytes: i.data.length })) };
  return { ...answer({ ...(answered as Record<string, unknown>), value: kept }), images };
}

function internal(what: string): ErrorBase {
  return { code: "Internal", what, recovery: "retry; if it fails again, report it", sideEffects: "unknown", context: {} };
}


function describeText(d: { id: string; effects: string; summary: string; signature: string; params: unknown; result: unknown; supported: readonly string[]; rejected: readonly string[] }, tool: string): string {
  const lines = [`${d.signature} — ${d.effects}, call through ${tool}`];
  if (d.summary) lines.push(d.summary);
  lines.push(`params: ${JSON.stringify(d.params)}`);
  if (d.result) lines.push(`result: ${JSON.stringify(d.result)}`);
  if (d.supported.length) lines.push(`supported: ${d.supported.join("; ")}`);
  if (d.rejected.length) lines.push(`not supported: ${d.rejected.join("; ")}`);
  return lines.join("\n");
}

/** The server instructions NuoCAD's tools come with: how the tools fit together. A host extends or replaces the text. */
export function defaultInstructions(options: Pick<NuocadToolsOptions, "commands" | "prefix" | "override"> = {}): string {
  const n = (t: DefaultToolName): string => options.override?.[t]?.name ?? `${options.prefix ?? ""}${t}`;
  return [
    "NuoCAD: a parametric CAD design built from a history of steps (sketches, extrudes, fillets). Lengths are in mm, angles in degrees.",
    `Find commands with ${n("list_commands")} (filter by namespace: sketch.*, solid.*, inspect.*), and read one's params with ${n("describe_command")} before the first call to it.`,
    `${n("read")} runs read-only commands; ${n("execute")} runs commands that change the design. Every change carries an intent (why, one line) and the expected_revision it was decided on: take it from the last result or ${n("get_state")}. A stale revision is refused as a Conflict; read the state again and decide anew.`,
    `${n("batch")} runs several changes as one, all or none. ${n("get_history")} shows how the design was built; after a lost answer, ${n("get_operation")} says whether a change landed.`,
    `A refusal says what was wrong, the fix, and whether anything changed (side effects). ${n("amend")} changes a step already made, ${n("retract")} takes one out, ${n("resolve")} answers a conflict. A step an extension step generated is changed through that step's values.`,
    ...(!options.commands || matchesCommand("edit.try", options.commands) ? [`Unsure what a change does? ${n("read")} edit.try runs it on a copy and says what it would do to bodies, features and references, and how to make it.`] : []),
  ].join("\n");
}
