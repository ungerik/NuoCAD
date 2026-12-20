// The view tools (docs/plans/2026-12-18-agent-views.md, step V2): `screenshot`, upstream's tool (crates/mcp/src/tools.rs
// at b01cd951), and `view`, the view commands as `read` and `execute` take theirs. They answer through a view endpoint,
// which the open tab gives (src/ui/agent/view.ts): the agent looks through a canvas of its own, a camera kept per MCP
// session, and its looking never moves the user's view. Without an endpoint (a headless runtime, until V4's renderer)
// the tools answer Unavailable. No DOM and no SDK here: the tab builds the endpoint, this file checks the arguments and
// writes the reply.
//
// Departures from upstream, each in the plan: angles in degrees (every NuoCAD parameter is); `source` is "model" (the
// agent canvas, the default) or "viewport" (what the user sees, upstream's "window"); no `path` (the picture travels in
// the reply); at most 2048 pixels on the long side.

import type { ErrorBase } from "../ops/errors.js";
import type { ToolContext } from "./context.js";
import { renderCompact } from "./render.js";
import { defineTool, refusal, type Tool, type ToolResult } from "./tool.js";
import { isRecord } from "../util/json.js";
import { errorText } from "../util/error.js";

/** A camera as the view tools take and give it: where it looks, from which direction (degrees), how far (mm), and the
 *  perspective's vertical field of view (degrees; 0 or absent: parallel). Yaw 0 looks along +Y (the Front view). */
export interface ViewCamera {
  readonly target: readonly [number, number, number];
  readonly yaw: number;
  readonly pitch: number;
  readonly roll?: number;
  readonly distance: number;
  readonly fov?: number;
}

/** The standard views and fit, as upstream names them. */
export const VIEW_NAMES = ["iso", "home", "front", "back", "top", "bottom", "left", "right", "fit"] as const;
export type ViewName = (typeof VIEW_NAMES)[number];

export interface RenderRequest {
  /** Whose camera: the MCP session (null: the one camera of a caller without a session). */
  readonly session: string | null;
  readonly source: "model" | "viewport";
  readonly view?: ViewName;
  readonly camera?: ViewCamera;
  readonly width: number;
  readonly height: number;
  readonly labels: "bodies" | "none";
  readonly grid: boolean;
  readonly axes: boolean;
}

/** A label drawn on the picture: what it names and where (pixels of the picture, from its top left). */
export interface PictureLabel {
  readonly label: string;
  readonly kind: "body";
  readonly body: string;
  readonly pixel: readonly [number, number];
}

export interface RenderAnswer {
  readonly png: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly source: "model" | "viewport";
  /** The camera the picture was taken from (the agent's, which keeps it, for "model"; the user's for "viewport"). */
  readonly camera: ViewCamera;
  /** What drew it: "webgl" (the tab's renderer). */
  readonly renderer: string;
  readonly labelled: readonly PictureLabel[];
  /** Drawn, but with no room for a label. */
  readonly unlabelled: readonly { readonly body: string }[];
  /** Not seen in this picture: behind other bodies or under 12 visible pixels ("covered"), or hidden by the user. */
  readonly hidden: readonly { readonly body: string; readonly why: "covered" | "hidden by the user" }[];
  readonly warning?: string;
}

export interface ViewEndpoint {
  render(r: RenderRequest): Promise<RenderAnswer>;
  /** Both cameras, the canvas sizes, the selection, the open sketch and dialog, the hidden bodies. */
  state(session: string | null): Promise<Record<string, unknown>>;
}

export const DEFAULT_WIDTH = 960;
export const DEFAULT_HEIGHT = 600;
export const MAX_SIDE = 2048;
export const MIN_SIDE = 16;

/** A refusal for wrong arguments. */
const bad = (what: string, pointer: string, got: unknown): ToolResult =>
  refusal({ code: "BadParams", what, recovery: "fix the argument and call again", sideEffects: "none", context: { pointer, got } });

const unavailable = (what: string, recovery: string, sideEffects: ErrorBase["sideEffects"] = "none"): ToolResult => refusal({ code: "Unavailable", what, recovery, sideEffects, context: {} });

/** The render request the arguments ask for, or the refusal that says what is wrong. */
export function renderRequest(args: Record<string, unknown>, session: string | null): RenderRequest | ToolResult {
  const source = args["source"] ?? "model";
  if (source !== "model" && source !== "viewport") return bad(`source must be "model" (the agent's own canvas) or "viewport" (what the user sees)`, "/source", source);
  const view = args["view"];
  if (view !== undefined && !(VIEW_NAMES as readonly unknown[]).includes(view)) return bad(`view must be one of ${VIEW_NAMES.join(", ")}`, "/view", view);
  if (view !== undefined && args["camera"] !== undefined) return bad("give view or camera, not both", "/camera", args["camera"]);
  let camera: ViewCamera | undefined;
  if (args["camera"] !== undefined) {
    const c = args["camera"];
    const num = (k: string) => (isRecord(c) && typeof c[k] === "number" && Number.isFinite(c[k]) ? (c[k] as number) : undefined);
    const t = isRecord(c) ? c["target"] : undefined;
    const target = Array.isArray(t) && t.length === 3 && t.every((x) => typeof x === "number" && Number.isFinite(x)) ? (t as [number, number, number]) : null;
    const yaw = num("yaw"), pitch = num("pitch"), distance = num("distance"), roll = num("roll"), fov = num("fov");
    if (!target || yaw === undefined || pitch === undefined || distance === undefined || !(distance > 0)) return bad("camera is {target: [x, y, z], yaw, pitch, distance, roll?, fov?}: mm and degrees, distance above 0", "/camera", c);
    if (fov !== undefined && !(fov >= 0 && fov < 170)) return bad("camera.fov is the perspective's vertical angle in degrees, 0 (parallel) to 170", "/camera/fov", fov);
    camera = { target, yaw, pitch, distance, ...(roll !== undefined ? { roll } : {}), ...(fov !== undefined ? { fov } : {}) };
  }
  const side = (k: "width" | "height", d: number): number | ToolResult => {
    const v = args[k] ?? d;
    return Number.isInteger(v) && (v as number) >= MIN_SIDE && (v as number) <= MAX_SIDE ? (v as number) : bad(`${k} is a whole number of pixels, ${MIN_SIDE} to ${MAX_SIDE}`, `/${k}`, v);
  };
  const width = side("width", DEFAULT_WIDTH), height = side("height", DEFAULT_HEIGHT);
  if (typeof width !== "number") return width;
  if (typeof height !== "number") return height;
  const labels = args["labels"] ?? "none";
  if (labels !== "bodies" && labels !== "none") return bad(`labels is "bodies" (names on the visible bodies, with a table of them) or "none"`, "/labels", labels);
  for (const k of ["grid", "axes"] as const) if (args[k] !== undefined && typeof args[k] !== "boolean") return bad(`${k} is true or false`, `/${k}`, args[k]);
  if (source === "viewport" && (view !== undefined || camera !== undefined || labels !== "none" || args["grid"] !== undefined || args["axes"] !== undefined)) {
    return bad("a viewport picture is what the user sees: view, camera, labels, grid and axes are for the agent's own canvas (source \"model\")", "/source", source);
  }
  return { session, source, ...(view !== undefined ? { view: view as ViewName } : {}), ...(camera ? { camera } : {}), width, height, labels, grid: args["grid"] !== false, axes: args["axes"] !== false };
}

const round = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;
const cameraText = (c: ViewCamera) =>
  `target [${c.target.map((v) => round(v)).join(", ")}] mm, yaw ${round(c.yaw, 1)}°, pitch ${round(c.pitch, 1)}°${c.roll ? `, roll ${round(c.roll, 1)}°` : ""}, distance ${round(c.distance, 1)} mm, ${c.fov ? `perspective ${round(c.fov, 1)}°` : "parallel"}`;

/** A render's reply: the picture, upstream's fields and the label table as JSON, and a text block for the model. */
export function renderResult(a: RenderAnswer): ToolResult {
  const structured = {
    source: a.source,
    width: a.width,
    height: a.height,
    bytes: a.png.length,
    renderer: a.renderer,
    camera: a.camera,
    labelled: a.labelled,
    unlabelled: a.unlabelled,
    hidden: a.hidden,
    ...(a.warning ? { warning: a.warning } : {}),
  };
  const lines = [`${a.source === "model" ? "The agent's canvas" : "The user's viewport"}: ${a.width} × ${a.height} px PNG (${a.png.length} bytes), from ${cameraText(a.camera)}.`];
  if (a.labelled.length) lines.push(renderCompact({ labelled: a.labelled.map((l) => ({ label: l.label, body: l.body, x: l.pixel[0], y: l.pixel[1] })) }));
  if (a.unlabelled.length) lines.push(`unlabelled (no room): ${a.unlabelled.map((u) => u.body).join(", ")}`);
  if (a.hidden.length) lines.push(`not seen: ${a.hidden.map((h) => `${h.body} (${h.why})`).join(", ")}`);
  if (a.warning) lines.push(`warning: ${a.warning}`);
  return { structured, text: lines.join("\n"), images: [{ mimeType: "image/png", data: a.png }] };
}

const SCREENSHOT_PROPERTIES = {
  view: { type: "string", enum: [...VIEW_NAMES], description: "Turn your camera to a standard view (fitted to the design), or fit it keeping its direction" },
  camera: {
    type: "object",
    description: "Look from this camera instead: {target: [x, y, z] (mm), yaw, pitch, roll? (degrees; yaw 0 looks along +Y), distance (mm), fov? (degrees, 0 parallel)}; view.state gives the cameras",
    properties: { target: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 }, yaw: { type: "number" }, pitch: { type: "number" }, roll: { type: "number" }, distance: { type: "number", exclusiveMinimum: 0 }, fov: { type: "number", minimum: 0 } },
    required: ["target", "yaw", "pitch", "distance"],
  },
  source: { type: "string", enum: ["model", "viewport"], description: "model (default): your own canvas, from your own camera; viewport: exactly what the user sees now, overlays included" },
  width: { type: "integer", minimum: MIN_SIDE, maximum: MAX_SIDE, description: `Picture width in pixels (default ${DEFAULT_WIDTH})` },
  height: { type: "integer", minimum: MIN_SIDE, maximum: MAX_SIDE, description: `Picture height in pixels (default ${DEFAULT_HEIGHT})` },
  labels: { type: "string", enum: ["bodies", "none"], description: "bodies: write each visible body's name on it, and answer which bodies are labelled, unlabelled (no room) and not seen" },
  grid: { type: "boolean", description: "false: leave the ground grid out (default true)" },
  axes: { type: "boolean", description: "false: leave the origin's axes out (default true)" },
} as const;

/** Instructions that come with the view tools (the relay adds them to the server instructions). */
export const VIEW_INSTRUCTIONS = [
  "Look before you claim: after a change you describe to the user, take a screenshot and check it shows what you say. screenshot draws your own canvas, from your own camera (view or camera turn it; it keeps where you left it), and never moves the user's view; source \"viewport\" shows exactly what the user sees.",
  "labels: \"bodies\" names the bodies on the picture and tells which are not seen from there.",
].join("\n");

/** `screenshot` and `view`, answered through `endpoint` (null: the tools are listed, and answer Unavailable). */
export function viewTools(endpoint: ViewEndpoint | null): Tool[] {
  const session = (ctx: ToolContext) => ctx.session ?? null;
  const noTab = () => unavailable("pictures need the open NuoCAD tab: no view is reachable here", "ask the user to open NuoCAD and turn on Agent access, or work from get_state");
  const render = async (args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> => {
    if (!endpoint) return noTab();
    const r = renderRequest(args, session(ctx));
    if ("structured" in r) return r;
    try {
      return renderResult(await endpoint.render(r));
    } catch (e) {
      return unavailable(`the tab could not draw the picture: ${errorText(e)}`, "the viewport may be hidden or still starting: try again, or ask the user to show NuoCAD's window");
    }
  };
  return [
    defineTool({
      name: "screenshot",
      title: "Look at the design",
      description:
        "A picture of the design, returned as an image to look at or show the user. With no arguments: your own canvas from your own camera (at first the user's), 960 × 600. view turns your camera to a standard view fitted to the design (iso, front, top…) or fits it; camera sets it outright (degrees, mm). Your camera never moves the user's view. source \"viewport\" is exactly what the user sees now, sketch overlays included. labels: \"bodies\" writes each visible body's name on it and lists the bodies labelled and not seen.",
      inputSchema: { type: "object", properties: SCREENSHOT_PROPERTIES, additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      handler: render,
    }),
    defineTool({
      name: "view",
      title: "The view",
      description:
        "View commands, by id with their params: view.state (your camera and the user's, the canvas sizes, the selection, the open sketch and dialog, the hidden bodies); view.render (a picture, with the params screenshot takes). Your camera is your own: it never moves the user's view.",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string", enum: ["view.state", "view.render"], description: "The view command" }, params: { type: "object", description: "Its params (view.render: as screenshot takes them)" } },
        required: ["id"],
        additionalProperties: false,
      },
      // Not read-only: later view commands move the user's camera when asked to (target: "user").
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      handler: async (args, ctx) => {
        const params = args["params"] ?? {};
        if (!isRecord(params)) return bad("params is an object", "/params", params);
        if (args["id"] === "view.render") return render(params, ctx);
        if (args["id"] !== "view.state") return bad("id is view.state or view.render", "/id", args["id"]);
        if (!endpoint) return noTab();
        try {
          const state = await endpoint.state(session(ctx));
          return { structured: state, text: renderCompact(state) };
        } catch (e) {
          return unavailable(`the tab could not read its view: ${errorText(e)}`, "try again");
        }
      },
    }),
  ];
}
