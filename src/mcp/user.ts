// Asking the user, and hearing what they do (docs/plans/2026-12-18-agent-views.md, step V12): the `user` tool and the
// event types nuocad-mcp offers through the MCP Events extension (src/mcp/events.ts). An agent that needs something only
// the user can point at or judge (which face, how thick) asks in the open app: user.ask shows a card with the question,
// the user picks geometry or drags a value and presses Done, and the answer comes back with the references and numbers
// the commands take, so the agent goes on from there.
//
// The app holds the open request and the feed of what the user did (src/ui/agent/ask.ts and events.ts), behind a user
// endpoint; without a tab the tool is listed and answers Unavailable, so the tool list is the same everywhere. No DOM and
// no SDK here.
//
// A wait ends within 50 s, whatever the user does: the relay answers Running past 60 s, and Codex gives a tool call about
// as long. The request stays open in the app, and user.answer waits on.

import type { ErrorCode } from "../ops/errors.js";
import { renderCompact } from "./render.js";
import { defineResource, type Resource } from "./resources.js";
import { answer, badArgument as bad, defineTool, refusal, type Tool, type ToolResult, type Wrapper } from "./tool.js";
import type { SelectionItem } from "./view.js";
import { isRecord } from "../util/json.js";
import { errorText } from "../util/error.js";

export const USER_TOOL = "user";

/** What the user may be asked to pick, by the kinds selection.get names. */
export const ASK_KINDS = ["body", "face", "edge", "vertex", "feature", "sketch", "profile", "sketch_point", "sketch_curve", "sketch_midpoint", "sketch_constraint", "plane", "axis", "point", "origin", "canvas", "component", "occurrence"] as const;
export type AskKind = (typeof ASK_KINDS)[number];

/** Geometry to pick: `kinds` null takes any; `max` null sets no limit. */
export interface AskPick {
  readonly kinds: readonly AskKind[] | null;
  readonly min: number;
  readonly max: number | null;
}

/** A value to set: a parameter of the design, or a value of a step (`param` as its params name it: `distance`,
 *  `translate/0` for the first of a list, a sketch dimension's `value`, `dimensions/width` of a shape drawn at typed
 *  sizes). `min` and `max` are limits the user's value keeps to; `by` is what the slider moves by. */
export interface AskValue {
  readonly parameter?: string;
  readonly step?: string;
  readonly param?: string;
  readonly label?: string;
  readonly min?: number;
  readonly max?: number;
  readonly by?: number;
}

export interface AskRequest {
  readonly prompt: string;
  readonly pick: AskPick | null;
  readonly values: readonly AskValue[];
}

/** A value as the user left it: millimetres, degrees or a plain number. */
export interface AnsweredValue {
  readonly parameter?: string;
  readonly step?: string;
  readonly param?: string;
  readonly label: string;
  readonly unit: "mm" | "deg" | "";
  readonly value: number;
  /** What it was when the agent asked; null for an expression that came to nothing. */
  readonly was: number | null;
}

/** `waiting`: the card is still open. `closed`: it went without the user's answer (another design opened, a step it
 *  names is gone, Agent access was turned off); `why` says which. */
export type AskState = "waiting" | "answered" | "declined" | "withdrawn" | "closed";

export interface AskAnswer {
  readonly ask: string;
  readonly state: AskState;
  readonly prompt: string;
  readonly picked?: readonly SelectionItem[];
  readonly values?: readonly AnsweredValue[];
  /** What the user wrote beside the answer. */
  readonly note?: string;
  readonly why?: string;
  /** The design's revision: a value the user changed has landed in it. */
  readonly revision: number;
}

/** What the feed holds. `selection`: the user selected something; `change`: the user changed the design; `design`: another
 *  design was opened; `answer`: the user answered, or declined, a request of user.ask. */
export const USER_EVENT_KINDS = ["selection", "change", "design", "answer"] as const;
export type UserEventKind = (typeof USER_EVENT_KINDS)[number];

export interface UserEvent {
  /** Stable: the same event read twice has the same id, `<feed>-<number>`. */
  readonly id: string;
  /** ISO 8601. */
  readonly at: string;
  readonly kind: UserEventKind;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface UserEventsPage {
  readonly events: readonly UserEvent[];
  /** Where the next read goes on. */
  readonly cursor: string;
  /** Events between the cursor given and the first here are gone (the feed holds the latest only, and starts anew when the
   *  page is reloaded). */
  readonly truncated: boolean;
  /** More wait past this page. */
  readonly more: boolean;
}

/** The cursor to read on from after `e`: `<feed>:<number>`, as a page that ended with it would give. */
export const cursorAfter = (e: UserEvent): string => e.id.replace("-", ":");

/** Events in one page at most. */
export const EVENTS_PAGE = 50;

/** A request the app refuses, with the refusal's code; `pointer` names the param of a BadParams. */
export class UserRefused extends Error {
  constructor(
    readonly code: ErrorCode,
    what: string,
    readonly recovery: string,
    readonly pointer?: string,
  ) {
    super(what);
  }
}

export interface UserEndpoint {
  /** Shows a request; answers its id. Refused with UserRefused (Busy: another agent's request is open). */
  ask(session: string | null, request: AskRequest): Promise<string>;
  /** A request's state once it is settled, or after `waitMs`. `ask` null: the session's latest. */
  answer(session: string | null, ask: string | null, waitMs: number): Promise<AskAnswer>;
  /** Takes a request back; one already settled answers as it was. */
  withdraw(session: string | null, ask: string | null): Promise<AskAnswer>;
  /** The events after `since` (a cursor; "" for the oldest held; null: after what the session read last), waiting up to
   *  `waitMs` for one. */
  events(session: string | null, since: string | null, kinds: readonly UserEventKind[] | null, waitMs: number): Promise<UserEventsPage>;
  /** The session's settled request whose answer it has not read, for the note on its other replies; null when none. */
  unread(session: string | null): string | null;
}

/** The longest a wait lasts, and how long one lasts unasked (seconds). */
export const MAX_WAIT_S = 50;
export const DEFAULT_WAIT_S = 45;
const MAX_PROMPT = 300;
const MAX_VALUES = 8;

export const USER_INSTRUCTIONS =
  "When the next step hangs on something only the user can point at or judge (which face, which edges, how thick), ask in the app instead of guessing: user.ask with a one-line prompt, and pick (the user selects the geometry) or values (the user drags or types them, the design following live). It waits for the answer up to 45 s; while it says waiting, call user.answer to wait on, or do other work and call it later. The answer carries the refs and values to go on with, and a value the user set is already in the design: use its revision. user.events lists what the user did on their own meanwhile (selected, changed, opened).";

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const text = (v: unknown, most: number): v is string => typeof v === "string" && v.trim() !== "" && v.length <= most;
const extraKey = (o: Record<string, unknown>, known: readonly string[]) => Object.keys(o).find((k) => !known.includes(k));

/** A wait in ms, or the refusal. */
function waitOf(v: unknown, otherwise: number): number | ToolResult {
  if (v === undefined) return otherwise * 1000;
  return num(v) && v >= 0 && v <= MAX_WAIT_S ? v * 1000 : bad(`wait_s is 0 to ${MAX_WAIT_S} seconds`, "/params/wait_s", v);
}

/** The request `p` asks for, or the refusal that says what is wrong. */
export function askRequest(p: Record<string, unknown>): AskRequest | ToolResult {
  const extra = extraKey(p, ["prompt", "pick", "values", "wait_s"]);
  if (extra !== undefined) return bad("user.ask takes prompt, pick, values and wait_s", `/params/${extra}`, p[extra]);
  if (!text(p["prompt"], MAX_PROMPT)) return bad(`prompt is the question the user reads, 1 to ${MAX_PROMPT} characters`, "/params/prompt", p["prompt"]);
  let pick: AskPick | null = null;
  const k = p["pick"];
  if (k !== undefined) {
    if (!isRecord(k)) return bad("pick is {kinds?, min?, max?}", "/params/pick", k);
    const other = extraKey(k, ["kinds", "min", "max"]);
    if (other !== undefined) return bad("pick takes kinds, min and max", `/params/pick/${other}`, k[other]);
    const kinds = k["kinds"], min = k["min"] ?? 1, max = k["max"] ?? null;
    if (kinds !== undefined && !(Array.isArray(kinds) && kinds.length > 0 && kinds.every((x) => (ASK_KINDS as readonly unknown[]).includes(x)))) return bad(`pick.kinds is a list of ${ASK_KINDS.join(", ")}`, "/params/pick/kinds", kinds);
    if (!(Number.isInteger(min) && (min as number) >= 1 && (min as number) <= 64)) return bad("pick.min is how many to pick at least, 1 (the default) to 64", "/params/pick/min", min);
    if (max !== null && !(Number.isInteger(max) && (max as number) >= (min as number) && (max as number) <= 64)) return bad("pick.max is how many to pick at most, min to 64", "/params/pick/max", max);
    pick = { kinds: (kinds as AskKind[] | undefined) ?? null, min: min as number, max: max as number | null };
  }
  const values: AskValue[] = [];
  const list = p["values"] ?? [];
  if (!Array.isArray(list) || list.length > MAX_VALUES || (p["values"] !== undefined && !list.length)) return bad(`values is a list of 1 to ${MAX_VALUES} values to set`, "/params/values", p["values"]);
  for (const [i, v] of list.entries()) {
    const at = `/params/values/${i}`;
    if (!isRecord(v)) return bad("a value is {parameter} or {step, param}, with label?, min?, max? and by?", at, v);
    const other = extraKey(v, ["parameter", "step", "param", "label", "min", "max", "by"]);
    if (other !== undefined) return bad("a value takes parameter, or step and param, and label, min, max and by", `${at}/${other}`, v[other]);
    const named = text(v["parameter"], 256) && v["step"] === undefined && v["param"] === undefined;
    const held = v["parameter"] === undefined && text(v["step"], 256) && text(v["param"], 256);
    if (!named && !held) return bad("a value names a parameter of the design ({parameter: \"width\"}) or a value of a step ({step: its id, param: \"distance\"})", at, v);
    if (v["label"] !== undefined && !text(v["label"], 80)) return bad("label is what the user reads beside the value, at most 80 characters", `${at}/label`, v["label"]);
    for (const key of ["min", "max", "by"]) if (v[key] !== undefined && !num(v[key])) return bad(`${key} is a number (mm, degrees or plain, as the value is)`, `${at}/${key}`, v[key]);
    if (num(v["min"]) && num(v["max"]) && v["min"] >= v["max"]) return bad("min is below max", `${at}/min`, v["min"]);
    if (num(v["by"]) && v["by"] <= 0) return bad("by, what the slider moves by, is above 0", `${at}/by`, v["by"]);
    values.push(v as unknown as AskValue);
  }
  const steps = new Set(values.map((v) => v.step ?? null));
  if (steps.size > 1) return bad("the values of one request are all parameters of the design, or all of one step, so they land as one undo step", "/params/values", p["values"]);
  const keys = values.map((v) => v.parameter ?? v.param);
  if (new Set(keys).size !== keys.length) return bad("a value is asked for once", "/params/values", p["values"]);
  if (!pick && !values.length) return bad("give pick (geometry to select), values (to set), or both: a question with neither is asked in the chat", "/params", p);
  return { prompt: (p["prompt"] as string).trim(), pick, values };
}

const round = (v: number) => Number(v.toFixed(4));
const valueLine = (v: AnsweredValue) => `${v.label}${v.parameter ? "" : ` (${v.param} of step ${v.step})`}: ${round(v.value)}${v.unit ? ` ${v.unit}` : ""}${v.was === null || v.was === v.value ? " (as it was)".repeat(v.was === null ? 0 : 1) : `, was ${round(v.was)}`}`;
const itemLine = (x: SelectionItem) => `${x.kind} ${x.label}${x.ref ? ` ref ${JSON.stringify(x.ref)}` : x.ref === null ? " (no command can name it)" : ""}`;

/** An answer as a tool result. */
function answered(a: AskAnswer): ToolResult {
  const lines: string[] = [];
  if (a.state === "waiting") lines.push(`The user has not answered yet; request ${a.ask} stays open in the app ("${a.prompt}"). Call user.answer to wait on, or go on with work that does not hang on it.`);
  if (a.state === "declined") lines.push(`The user declined request ${a.ask} ("${a.prompt}"). Don't ask the same again: go on without it, or ask in the chat what they want instead.`);
  if (a.state === "withdrawn") lines.push(`Request ${a.ask} was withdrawn${a.why ? `: ${a.why}` : ""}.`);
  if (a.state === "closed") lines.push(`Request ${a.ask} closed without an answer: ${a.why ?? "the app closed it"}. Read the state before you ask again.`);
  if (a.state === "answered") {
    lines.push(`The user answered request ${a.ask} (the design is at revision ${a.revision}).`);
    if (a.picked) lines.push("Picked:", ...a.picked.map((x) => `- ${itemLine(x)}`));
    if (a.values) lines.push("Set, and in the design already:", ...a.values.map((v) => `- ${valueLine(v)}`));
  }
  if (a.note) lines.push(`The user's note: ${JSON.stringify(a.note)}`);
  return { structured: a, text: lines.join("\n") };
}

function eventsText(page: UserEventsPage): string {
  const lines = page.events.map((e) => `- ${e.at} ${e.kind}: ${renderCompact(e.data)}`);
  return [
    ...(page.truncated ? ["Older events are gone: read the state (get_state, selection.get) if they matter."] : []),
    ...(lines.length ? lines : ["The user did nothing since."]),
    ...(page.more ? ["More follow: call again."] : []),
  ].join("\n");
}

interface UserCommand {
  readonly id: string;
  readonly does: string;
  readonly run: (p: Record<string, unknown>, session: string | null, e: UserEndpoint) => Promise<ToolResult>;
}

/** The id param of user.answer and user.withdraw, with the params they take besides. */
function askParam(id: string, p: Record<string, unknown>, more: readonly string[]): string | null | ToolResult {
  const extra = extraKey(p, ["ask", ...more]);
  if (extra !== undefined) return bad(`${id} takes ${["ask", ...more].join(" and ")}`, `/params/${extra}`, p[extra]);
  const ask = p["ask"];
  return ask === undefined ? null : text(ask, 64) ? ask : bad("ask is the id user.ask gave", "/params/ask", ask);
}

const COMMANDS: readonly UserCommand[] = [
  {
    id: "user.ask",
    does: `shows the user a request in the app and waits for the answer: {prompt, pick?: {kinds?: [${ASK_KINDS.slice(0, 5).join(", ")}…], min? (default 1), max? (at most 64)}, values?: [{parameter: name} or {step, param}, each with label?, min?, max?, by? (the slider's step)], wait_s? (default ${DEFAULT_WAIT_S}, at most ${MAX_WAIT_S})}. param is named as the step's params are: distance, translate/0 for the first of a list, value for a sketch dimension, dimensions/width for a shape drawn at typed sizes. The values of one request are parameters of the design, or values of one step; the design previews them as the user drags, and Done lands them as one undo step`,
    run: async (p, session, e) => {
      const r = askRequest(p);
      if ("structured" in r) return r;
      const wait = waitOf(p["wait_s"], DEFAULT_WAIT_S);
      if (typeof wait !== "number") return wait;
      return answered(await e.answer(session, await e.ask(session, r), wait));
    },
  },
  {
    id: "user.answer",
    does: `the answer to a request, waiting for it: {ask? (default your latest), wait_s?}. state: waiting, answered (picked, values, note), declined, withdrawn or closed`,
    run: async (p, session, e) => {
      const ask = askParam("user.answer", p, ["wait_s"]);
      if (ask !== null && typeof ask !== "string") return ask;
      const wait = waitOf(p["wait_s"], DEFAULT_WAIT_S);
      return typeof wait === "number" ? answered(await e.answer(session, ask, wait)) : wait;
    },
  },
  {
    id: "user.withdraw",
    does: "takes a request back when you no longer need it: {ask?}",
    run: async (p, session, e) => {
      const ask = askParam("user.withdraw", p, []);
      return ask !== null && typeof ask !== "string" ? ask : answered(await e.withdraw(session, ask));
    },
  },
  {
    id: "user.events",
    does: `what the user did in the app, oldest first, never what you did: {kinds?: [${USER_EVENT_KINDS.join(", ")}], since? (a cursor an earlier answer gave; default: after what you read last), wait_s? (waits for one; default 0)}. With kinds, the others are read past: give since to read them again`,
    run: async (p, session, e) => {
      const extra = extraKey(p, ["kinds", "since", "wait_s"]);
      if (extra !== undefined) return bad("user.events takes kinds, since and wait_s", `/params/${extra}`, p[extra]);
      const kinds = p["kinds"], since = p["since"];
      if (kinds !== undefined && !(Array.isArray(kinds) && kinds.length > 0 && kinds.every((k) => (USER_EVENT_KINDS as readonly unknown[]).includes(k)))) return bad(`kinds is a list of ${USER_EVENT_KINDS.join(", ")}`, "/params/kinds", kinds);
      if (since !== undefined && !(typeof since === "string" && since.length <= 128)) return bad("since is a cursor an earlier answer gave", "/params/since", since);
      const wait = waitOf(p["wait_s"], 0);
      if (typeof wait !== "number") return wait;
      const page = await e.events(session, (since as string | undefined) ?? null, (kinds as UserEventKind[] | undefined) ?? null, wait);
      return answer(page, eventsText(page));
    },
  },
];

/** The `user` tool, answered through `endpoint` (null: listed, and answers Unavailable). */
export function userTools(endpoint: UserEndpoint | null): Tool[] {
  return [
    defineTool({
      name: USER_TOOL,
      title: "Ask the user in the app",
      description: `Ask the user for something only they can point at or judge, in the open NuoCAD app, and go on with their answer; and see what they did there. Commands, by id with their params: ${COMMANDS.map((c) => `${c.id} (${c.does})`).join("; ")}.`,
      inputSchema: {
        type: "object",
        properties: { id: { type: "string", enum: COMMANDS.map((c) => c.id), description: "The command" }, params: { type: "object", description: "Its params" } },
        required: ["id"],
        additionalProperties: false,
      },
      // Not read-only: the values the user sets land in the design. It never runs behind another change (longCalls.ts).
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      handler: async (args, ctx) => {
        const c = COMMANDS.find((x) => x.id === args["id"]);
        if (!c) return bad(`id is one of ${COMMANDS.map((x) => x.id).join(", ")}`, "/id", args["id"]);
        const params = args["params"] ?? {};
        if (!isRecord(params)) return bad("params is an object", "/params", params);
        if (!endpoint) return refusal({ code: "Unavailable", what: `${c.id} needs the open NuoCAD app: no window is reachable here`, recovery: "ask the user in the chat, or ask them to open NuoCAD and turn on Agent access", sideEffects: "none", context: { id: c.id } });
        try {
          return await c.run(params, ctx.session ?? null, endpoint);
        } catch (e) {
          if (!(e instanceof UserRefused)) return refusal({ code: "Internal", what: `${c.id}: ${errorText(e)}`, recovery: "try again, or ask the user in the chat", sideEffects: "unknown", context: { id: c.id } });
          return refusal({ code: e.code, what: `${c.id}: ${e.message}`, recovery: e.recovery, sideEffects: "none", context: { id: c.id, ...(e.pointer ? { pointer: e.pointer } : {}) } });
        }
      },
    }),
  ];
}

/** A wrapper that tells a session, on its other replies, that the user settled a request whose answer it has not read. */
export function withUserAnswer(endpoint: UserEndpoint): Wrapper {
  return async (call, next) => {
    const r = await next(call);
    const ask = call.tool.name === USER_TOOL ? null : endpoint.unread(call.ctx.session ?? null);
    return ask === null ? r : { ...r, notes: [...(r.notes ?? []), `[The user settled your request ${ask} in the app: call user.answer for it.]`] };
  };
}

export const USER_EVENTS_URI = "nuocad://user/events";
/** The events after a cursor, `USER_EVENTS_URI/<cursor>`. */
export const eventsSince = (cursor: string): string => `${USER_EVENTS_URI}/${encodeURIComponent(cursor)}`;

/** The feed as a resource: a client that subscribes to `nuocad://user/events` hears when the user did something, and reads
 *  what since the cursor it holds. nuocad-mcp feeds the MCP Events extension from it (events.ts). */
export function userResources(endpoint: UserEndpoint | null): Resource[] {
  const read = async (since: string) => {
    if (!endpoint) throw new Error("the user's events need the open NuoCAD app: no window is linked");
    return { json: await endpoint.events(null, since, null, 0) };
  };
  const what = "What the user did in the open NuoCAD app (selected, changed, opened, answered), oldest first, never what an agent did";
  return [
    defineResource({ uri: USER_EVENTS_URI, name: "user-events", title: "What the user did", description: `${what}; subscribe to hear when there is more`, mimeType: "application/json", changesWith: ["user"], read: () => read("") }),
    defineResource({ uriTemplate: `${USER_EVENTS_URI}/{since}`, name: "user-events-since", title: "What the user did since", description: `${what}, after the cursor an earlier read gave`, mimeType: "application/json", changesWith: ["user"], read: (_uri, vars) => read(vars["since"]!) }),
  ];
}

// ---- the event types of the MCP Events extension ---------------------------------------------------------------------

/** An event type as the extension lists it, over the feed: which entries it carries, what a subscription may narrow it to,
 *  and the payload. */
export interface UserEventType {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly payloadSchema: Readonly<Record<string, unknown>>;
  /** The payload of a feed entry this type carries, or null for any other. */
  payload(e: UserEvent): Record<string, unknown> | null;
  /** Whether a subscription with `args` wants an event of this payload. */
  matches(data: Readonly<Record<string, unknown>>, args: Readonly<Record<string, unknown>>): boolean;
}

const object = (properties: Record<string, unknown>, required: readonly string[] = []) => ({ type: "object", properties, ...(required.length ? { required } : {}) });
const strings = (description: string, values?: readonly string[]) => ({ type: "array", items: { type: "string", ...(values ? { enum: values } : {}) }, minItems: 1, description });
const REVISION = { type: "integer", description: "The design's revision after it: read or change the design from there" };
const ITEMS = { type: "array", items: { type: "object" }, description: "Each item as selection.get gives it: kind, label, and the ref a command takes, or null where none can name it" };
const VALUES = { type: "array", items: object({ parameter: { type: "string" }, step: { type: "string" }, param: { type: "string" }, value: { type: ["number", "string", "null"] }, was: { type: ["number", "string", "null"] } }), description: "What was set: a parameter of the design by name, or a param of a step. A text is cut at 200 characters, then ends in …" };
const LEFT_OUT = { type: "array", items: object({ parameter: { type: "string" }, step: { type: "string" }, param: { type: "string" } }), description: "What else was set, past the 32 that values lists: read it with parameters.list or from the step" };
/** Whether `wanted` (an argument that lists what to hear of) leaves room for one of `has`. */
const among = (wanted: unknown, has: readonly unknown[]) => !Array.isArray(wanted) || has.some((x) => wanted.includes(x));
const records = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isRecord) : []);

export const USER_EVENT_TYPES: readonly UserEventType[] = [
  {
    name: "selection.changed",
    description: "The user selected something else in the open NuoCAD app, or nothing (count 0); once they pause, not at every click. What an agent selects is not told.",
    inputSchema: { ...object({ kinds: strings("Only selections that hold one of these kinds", ASK_KINDS) }), additionalProperties: false },
    payloadSchema: object({ count: { type: "integer", description: "How many are selected" }, kinds: { type: "array", items: { type: "string" }, description: "The kinds among them" }, items: { ...ITEMS, description: `${ITEMS.description}; the first 64` }, dialog: { type: ["string", "null"], description: "The dialog open while they picked" }, revision: REVISION }, ["count", "kinds", "items"]),
    payload: (e) => (e.kind === "selection" ? { ...e.data } : null),
    matches: (d, a) => among(a["kinds"], Array.isArray(d["kinds"]) ? d["kinds"] : []),
  },
  {
    name: "parameter.changed",
    description: "The user changed a parameter of the design, or a value of a feature (an extrude's distance): typed, dragged, or set in answer to user.ask.",
    inputSchema: { ...object({ parameters: strings("Only these parameters, by name"), steps: strings("Only values of these steps, by id") }), additionalProperties: false },
    payloadSchema: object({ values: VALUES, values_left_out: LEFT_OUT, command: { type: "string" }, revision: REVISION }, ["values", "revision"]),
    payload: (e) => (e.kind === "change" && records(e.data["values"]).length ? { ...e.data } : null),
    matches: (d, a) => {
      if (a["parameters"] === undefined && a["steps"] === undefined) return true;
      return [...records(d["values"]), ...records(d["values_left_out"])].some((v) => (Array.isArray(a["parameters"]) && a["parameters"].includes(v["parameter"])) || (Array.isArray(a["steps"]) && a["steps"].includes(v["step"])));
    },
  },
  {
    name: "design.changed",
    description: "The user changed the design in the open NuoCAD app, undo and redo and the changes parameter.changed tells included. What an agent changes is not told.",
    inputSchema: { ...object({ commands: strings("Only these commands, by id (solid.extrude, edit.undo)") }), additionalProperties: false },
    payloadSchema: object({ command: { type: "string", description: "The command, or amend or retract" }, does: { type: "string", description: "What it did, in the app's words" }, step: { type: "string" }, values: VALUES, values_left_out: LEFT_OUT, status: { type: "string", description: "How the step fared, when not ok" }, revision: REVISION }, ["command", "revision"]),
    payload: (e) => (e.kind === "change" ? { ...e.data } : null),
    matches: (d, a) => among(a["commands"], [d["command"]]),
  },
  {
    name: "design.opened",
    description: "Another design took the place of the open one in the NuoCAD app: step ids, bodies and revisions known from before no longer hold.",
    inputSchema: { ...object({}), additionalProperties: false },
    payloadSchema: object({ revision: REVISION }),
    payload: (e) => (e.kind === "design" ? { ...e.data } : null),
    matches: () => true,
  },
  {
    name: "request.answered",
    description: "The user answered or declined what user.ask asked, or the request closed without an answer: the event names the request; user.answer gives the whole of it.",
    inputSchema: { ...object({ ask: { type: "string", description: "Only this request, by the id user.ask gave" } }), additionalProperties: false },
    payloadSchema: object({ ask: { type: "string" }, state: { type: "string", enum: ["answered", "declined", "closed"] }, picked: ITEMS, values: VALUES, note: { type: "string" }, revision: REVISION }, ["ask", "state"]),
    payload: (e) => (e.kind === "answer" ? { ...e.data } : null),
    matches: (d, a) => a["ask"] === undefined || a["ask"] === d["ask"],
  },
];
