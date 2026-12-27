// UI input for tests and debugging (docs/plans/2026-12-18-agent-views.md, step V8), after upstream's `ui.click`,
// `ui.drag`, `ui.key`, `ui.text` and `ui.intent` (`docs/control-protocol.md` "UI") and its scenario harness
// (`crates/ui-egui/src/scenario.rs`): the `ui` tool sends a person's input to the open tab, as DOM events at the element
// under the point, one pointer event per animation frame, so the app handles them as it handles a person's. A point is
// CSS pixels of the window ({x, y}), a world point ({world: [x, y, z]}, through the user's camera) or a point on the
// open sketch ({sketch: [x, y]}). `ui.intent` starts a command as its toolbar button does, rather than at a pixel.
//
// Who may send input is decided (the plan, "Who may send UI input"): off unless the app runs in development mode or
// Preferences › Compute & MCP › MCP & Agent access › "Let the agent use the mouse and keyboard" is on. The tab's endpoint
// (src/ui/agent/input.ts) checks; without a tab (nuocad-mcp, the bridge with none linked) the tool is listed and
// answers Unavailable, so the tool list is the same everywhere.

import { badParams, type ErrorCode } from "../ops/errors.js";
import type { ToolContext } from "./context.js";
import { defineTool, refusal, type Tool, type ToolResult } from "./tool.js";
import { isRecord } from "../util/json.js";
import { errorText } from "../util/error.js";

/** A point of an input: CSS pixels of the window, a world point (mm) through the user's camera, or a point (mm) on the
 *  open sketch. */
export type UiPoint = { readonly x: number; readonly y: number } | { readonly world: readonly [number, number, number] } | { readonly sketch: readonly [number, number] };

export type UiButton = "left" | "right" | "middle";

export interface UiModifiers {
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

/** One input, checked. */
export type UiInput =
  | ({ readonly id: "ui.click"; readonly at: UiPoint; readonly button: UiButton; readonly double: boolean; readonly hold: boolean } & UiModifiers)
  | ({ readonly id: "ui.drag"; readonly from: UiPoint; readonly to: UiPoint; readonly via: readonly UiPoint[]; readonly button: UiButton; readonly steps: number } & UiModifiers)
  | ({ readonly id: "ui.key"; readonly key: string } & UiModifiers)
  | { readonly id: "ui.text"; readonly text: string }
  | { readonly id: "ui.intent"; readonly command: string };

export type UiInputId = UiInput["id"];
export const UI_INPUTS: readonly UiInputId[] = ["ui.click", "ui.drag", "ui.key", "ui.text", "ui.intent"];

/** What the tab did: the window points the pointer went to, the element each event went to, and the app's state
 *  after (the tool running, the dialog open, the selection's size, the design's revision). */
export interface UiAnswer {
  readonly points: readonly { readonly x: number; readonly y: number }[];
  /** The element the input went to, as `tag#id.class` (the first event's). */
  readonly target: string | null;
  readonly tool: string | null;
  readonly dialog: string | null;
  readonly selected: number;
  readonly revision: number | null;
}

/** An input the endpoint refuses, with the refusal's code: `Disabled` (input is off), `BadParams` (a point it cannot
 *  place: no sketch open, behind the camera, outside the window), `Busy`. */
export class UiRefused extends Error {
  constructor(
    readonly code: ErrorCode,
    what: string,
    readonly recovery: string,
    readonly fix?: string,
  ) {
    super(what);
  }
}

/** The tab's side of the `ui` tool. */
export interface UiEndpoint {
  input(i: UiInput): Promise<UiAnswer>;
}

const MAX_TEXT = 4096;
const MAX_VIA = 64;
const MAX_STEPS = 120;
const LIMIT = 1_000_000;

const bad = (tool: string, pointer: string, expected: string, got: unknown): ToolResult => refusal(badParams(tool, pointer, expected, got));
const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= LIMIT;

/** A point from params, or what is wrong with it. */
function point(v: unknown): UiPoint | string {
  const want = "{x, y} (CSS pixels of the window), {world: [x, y, z]} (mm) or {sketch: [x, y]} (mm on the open sketch)";
  if (!isRecord(v)) return want;
  const keys = Object.keys(v);
  if (keys.length === 2 && keys.includes("x") && keys.includes("y") && num(v["x"]) && num(v["y"])) return { x: v["x"] as number, y: v["y"] as number };
  const w = v["world"], s = v["sketch"];
  if (keys.length === 1 && Array.isArray(w) && w.length === 3 && w.every(num)) return { world: w as [number, number, number] };
  if (keys.length === 1 && Array.isArray(s) && s.length === 2 && s.every(num)) return { sketch: s as [number, number] };
  return want;
}

/** The input `id` with `params` asks for, or the refusal that says what is wrong. */
export function uiInput(id: unknown, params: unknown): UiInput | ToolResult {
  const tool = "ui";
  if (typeof id !== "string" || !(UI_INPUTS as readonly string[]).includes(id)) return bad(tool, "/id", `one of ${UI_INPUTS.join(", ")}`, id);
  const p = params ?? {};
  if (!isRecord(p)) return bad(tool, "/params", "an object", p);
  const known: Record<UiInputId, readonly string[]> = {
    "ui.click": ["at", "button", "double", "hold", "shift", "ctrl", "alt", "meta"],
    "ui.drag": ["from", "to", "via", "button", "steps", "shift", "ctrl", "alt", "meta"],
    "ui.key": ["key", "shift", "ctrl", "alt", "meta"],
    "ui.text": ["text"],
    "ui.intent": ["command"],
  };
  const extra = Object.keys(p).find((k) => !known[id as UiInputId].includes(k));
  if (extra !== undefined) return bad(tool, `/params/${extra}`, `${id} takes ${known[id as UiInputId].join(", ")}`, p[extra]);
  for (const k of ["shift", "ctrl", "alt", "meta", "double", "hold"]) if (p[k] !== undefined && typeof p[k] !== "boolean") return bad(tool, `/params/${k}`, "true or false", p[k]);
  const mods: UiModifiers = { shift: p["shift"] === true, ctrl: p["ctrl"] === true, alt: p["alt"] === true, meta: p["meta"] === true };
  const button = p["button"] ?? "left";
  if (button !== "left" && button !== "right" && button !== "middle") return bad(tool, "/params/button", `"left" (the default), "right" or "middle"`, button);
  switch (id as UiInputId) {
    case "ui.click": {
      const at = point(p["at"]);
      if (typeof at === "string") return bad(tool, "/params/at", at, p["at"]);
      if (p["hold"] === true && p["double"] === true) return bad(tool, "/params/hold", "a press held or a double click, not both", true);
      return { id: "ui.click", at, button, double: p["double"] === true, hold: p["hold"] === true, ...mods };
    }
    case "ui.drag": {
      const from = point(p["from"]), to = point(p["to"]);
      if (typeof from === "string") return bad(tool, "/params/from", from, p["from"]);
      if (typeof to === "string") return bad(tool, "/params/to", to, p["to"]);
      const rawVia = p["via"] ?? [];
      if (!Array.isArray(rawVia) || rawVia.length > MAX_VIA) return bad(tool, "/params/via", `a list of at most ${MAX_VIA} points passed through on the way`, rawVia);
      const via: UiPoint[] = [];
      for (const [i, v] of rawVia.entries()) {
        const q = point(v);
        if (typeof q === "string") return bad(tool, `/params/via/${i}`, q, v);
        via.push(q);
      }
      const steps = p["steps"] ?? 8;
      if (!(Number.isInteger(steps) && (steps as number) >= 1 && (steps as number) <= MAX_STEPS)) return bad(tool, "/params/steps", `pointer moves between two points, 1 to ${MAX_STEPS} (default 8), one a frame`, steps);
      return { id: "ui.drag", from, to, via, button, steps: steps as number, ...mods };
    }
    case "ui.key": {
      const key = p["key"];
      if (!(typeof key === "string" && key.length > 0 && key.length <= 32)) return bad(tool, "/params/key", 'a key as the browser names it: "Enter", "Escape", "Delete", "ArrowLeft", "l", "R"…', key);
      return { id: "ui.key", key, ...mods };
    }
    case "ui.text": {
      const text = p["text"];
      if (!(typeof text === "string" && text.length > 0 && text.length <= MAX_TEXT)) return bad(tool, "/params/text", `the text to type into what has focus, 1 to ${MAX_TEXT} characters`, text);
      return { id: "ui.text", text };
    }
    case "ui.intent": {
      const command = p["command"];
      if (!(typeof command === "string" && command.length > 0 && command.length <= 128)) return bad(tool, "/params/command", "a command id, as list_commands names it (sketch.line, solid.extrude…)", command);
      return { id: "ui.intent", command };
    }
  }
}

/** The reply's text: where the input went, and the app's state after. */
function answerText(i: UiInput, a: UiAnswer): string {
  const where = a.points.length ? ` at ${a.points.map((q) => `(${Math.round(q.x)}, ${Math.round(q.y)})`).join(" → ")}` : "";
  return [`${i.id}${where}${a.target ? ` on ${a.target}` : ""}.`, `Now: tool ${a.tool ?? "none"}, dialog ${a.dialog ?? "none"}, ${a.selected} selected${a.revision !== null ? `, revision ${a.revision}` : ""}.`].join("\n");
}

/** The `ui` tool, answered through `endpoint` (null: listed, and answers Unavailable). */
export function uiTools(endpoint: UiEndpoint | null): Tool[] {
  return [
    defineTool({
      name: "ui",
      title: "Mouse and keyboard",
      description:
        "A person's input in the open NuoCAD tab, for tests and debugging: ui.click {at, button?, double?, hold?, shift?, ctrl?, alt?, meta?} (hold: true keeps the button down long enough to open Select Other's list of everything under the pointer), ui.drag {from, to, via?, steps?, button?, modifiers} (from empty space with the left button it draws a selection box: left to right takes what is inside, right to left what it touches), ui.key {key, modifiers}, ui.text {text} (typed into what has focus), ui.intent {command} (starts a command as its toolbar button does). A point is {x, y} (CSS pixels of the window), {world: [x, y, z]} (mm, through the user's camera) or {sketch: [x, y]} (mm on the open sketch). Off unless the user lets the agent use the mouse and keyboard (Preferences › Compute & MCP › MCP & Agent access) or the app runs in development mode. Prefer execute: input is for checking what a person's clicks and keys do.",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string", enum: [...UI_INPUTS], description: "The input" }, params: { type: "object", description: "Its params" } },
        required: ["id"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      handler: async (args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> => {
        const i = uiInput(args["id"], args["params"]);
        if ("structured" in i) return i;
        if (!endpoint) {
          return refusal({ code: "Unavailable", what: "input needs the open NuoCAD tab: no window is reachable here", recovery: "use execute for the change; input is for the app open in a browser tab, with Agent access on", sideEffects: "none", context: { id: i.id } });
        }
        try {
          const a = await endpoint.input(i);
          return { structured: a, text: answerText(i, a) };
        } catch (e) {
          if (e instanceof UiRefused) return refusal({ code: e.code, what: `${i.id}: ${e.message}`, ...(e.fix ? { fix: e.fix } : {}), recovery: e.recovery, sideEffects: "none", context: { id: i.id } });
          // Some of the input may have reached the app before it failed.
          return refusal({ code: "Internal", what: `${i.id}: ${errorText(e)}`, recovery: "take a screenshot (source \"viewport\") or view.state to see where the app is", sideEffects: "unknown", context: { id: i.id, revision: ctx.revision } });
        }
      },
    }),
  ];
}
