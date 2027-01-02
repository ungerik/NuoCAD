// The view tools (docs/plans/2026-12-18-agent-views.md, step V2): `screenshot`, upstream's tool (crates/mcp/src/tools.rs
// at b01cd951), and `view`, the view commands as `read` and `execute` take theirs. They answer through a view endpoint,
// which the open tab gives (src/ui/agent/view.ts), or a runtime with no tab (src/view/headless.ts, its pictures drawn
// in software): the agent looks through a canvas of its own, a camera kept per MCP session, and its looking never moves
// the user's view. Without an endpoint (the bridge's relay while no tab is linked) the tools answer Unavailable. No DOM
// and no SDK here: the host builds the endpoint, this file checks the arguments and writes the reply.
//
// Departures from upstream, each in the plan: angles in degrees (every NuoCAD parameter is); `source` is "model" (the
// agent canvas, the default) or "viewport" (what the user sees, upstream's "window"); no `path` (the picture travels in
// the reply); at most 2048 pixels on the long side.

import type { ErrorBase, ErrorCode } from "../ops/errors.js";
import type { PictureSection } from "../ops/section-params.js";
import type { ToolContext } from "./context.js";
import { appOnly, uiMeta } from "./apps.js";
import { refText, resolveInScene, SCENE_TOOL, type SceneAnswer } from "./app/scene.js";
import { renderCompact } from "./render.js";
import { defineResource, type Resource } from "./resources.js";
import { badArgument as bad, defineTool, refusal, type Tool, type ToolResult, type Wrapper } from "./tool.js";
import { isRecord } from "../util/json.js";
import { errorText } from "../util/error.js";
import { eyeAngles } from "../view/orbit.js";
import { PICTURE_STYLES, type PictureStyle } from "../view/pictureStyles.js";
import type { ViewListResult } from "../ops/commands/view.js";
import type { EdgesResult } from "../ops/commands/inspect.edges.js";
import { SELECT_RULES, SELECT_SETTINGS, SelectRefused, type SelectRule, type SelectSetting } from "../view/selectNames.js";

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

/** Bodies a picture's `isolate` or `hide` names: by name (a further place of a component's body by its world name,
 *  "Block (Bracket:2)"), or by the paths of the occurrences they stand in (occurrence ids from the design down). */
export interface BodyTargets {
  readonly names: readonly string[];
  readonly paths: readonly (readonly string[])[];
}

/** What one picture shows differently from the design, applied in this order (src/view/shown.ts). */
export interface PictureShown {
  /** Only these, those the user hid too. */
  readonly isolate?: BodyTargets;
  readonly hide?: BodyTargets;
  /** How opaque these are drawn, 0 (left out) to 100 (as their appearance says). */
  readonly opacity?: readonly { readonly percent: number; readonly bodies: readonly string[]; readonly paths: readonly (readonly string[])[] }[];
  /** The planes that cut this picture alone, in place of the section on show (src/view/pictureSection.ts). */
  readonly section?: PictureSection;
  /** How the bodies `isolate` does not name are drawn, in place of not at all. */
  readonly rest?: (typeof REST)[number];
  /** All there is: bodies, sketches and construction geometry the user hid or that features used up. */
  readonly all?: true;
  readonly style?: PictureStyle;
  /** Which construction geometry and sketches are drawn: all, none, or these by step id or name. Absent: as the view has it. */
  readonly reference?: Readonly<Partial<Record<(typeof REFERENCE)[number], boolean | readonly string[]>>>;
  /** Colours, lines and points of this picture alone: an analysis' answer, or the caller's own. */
  readonly paint?: readonly PaintEntry[];
}

export const REST = ["hidden", "transparent", "wireframe"] as const;
export const REFERENCE = ["planes", "axes", "points", "sketches"] as const;

/** Something a picture draws in a colour (src/ops/agent/paint.ts). */
export interface PaintEntry {
  readonly color: string;
  readonly means?: string;
  readonly bodies?: readonly string[];
  readonly faces?: readonly { readonly body: string; readonly index: number }[];
  readonly lines?: readonly (readonly (readonly [number, number, number])[])[];
  readonly points?: readonly (readonly [number, number, number])[];
}

/** Whether a picture is drawn in a way the app's own viewport does not draw: the software renderer draws it there too, so
 *  that it looks the same wherever it is asked for. */
export const drawnApart = (s: PictureShown | undefined): boolean => Boolean(s && (s.style || s.reference || s.paint || s.all || (s.rest && s.rest !== "hidden")));

export interface RenderRequest {
  /** Whose camera: the MCP session (null: the one camera of a caller without a session). */
  readonly session: string | null;
  readonly source: "model" | "viewport";
  readonly view?: ViewName;
  readonly camera?: ViewCamera;
  readonly width: number;
  readonly height: number;
  readonly labels: LabelKind | "none";
  readonly grid: boolean;
  readonly axes: boolean;
  /** No background: clear pixels around what is drawn. */
  readonly transparent?: true;
  /** Bodies this picture alone shows, leaves out or fades. */
  readonly shown?: PictureShown;
  /** The design's revision the caller has seen (its last change): the tab draws once it shows that revision (V5). */
  readonly revision?: number;
}

/** What a picture's labels name: the bodies (by name), their faces (F1, F2…), their edges (E1, E2…), or the points and
 *  curves of the open sketch, or with none open of the sketches drawn (by their ids). */
export type LabelKind = "bodies" | "faces" | "edges" | "sketch";
export const LABEL_KINDS: readonly LabelKind[] = ["bodies", "faces", "edges", "sketch"];
/** Labels written on one picture at most: the largest seen first. */
export const MAX_LABELS = 60;

/** A sketch entity: the sketch's step and the point's or curve's id in it. */
export interface SketchEntityRef {
  readonly sketch: string;
  readonly id: string;
}

/** What a label names: a body, a face or edge of one (its index, and its stable ref when the step names one), or a
 *  sketch point or curve. */
export interface PictureEntity {
  readonly kind: "body" | "face" | "edge" | "sketch_point" | "sketch_curve";
  readonly body?: string;
  /** The face's or edge's index in the body's display mesh, as view.pick and selection.get number them; get_state's
   *  topology may number edges otherwise, so a command takes the ref. */
  readonly index?: number;
  readonly ref?: Ref | SketchEntityRef;
}

/** A label drawn on the picture: its tag, what it names and where (pixels of the picture, from its top left). */
export interface PictureLabel extends PictureEntity {
  readonly label: string;
  readonly pixel: readonly [number, number];
}

export interface RenderAnswer {
  readonly png: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly source: "model" | "viewport";
  /** The camera the picture was taken from (the agent's, which keeps it, for "model"; the user's for "viewport"). */
  readonly camera: ViewCamera;
  /** What drew it: "webgl" (the tab's renderer) or "software" (a runtime with no tab, src/view/render.ts). */
  readonly renderer: string;
  readonly labelled: readonly PictureLabel[];
  /** Seen, but with no room for a label. */
  readonly unlabelled: readonly PictureEntity[];
  /** Seen, but past the cap of labels (MAX_LABELS). */
  readonly more?: number;
  /** Not seen in this picture: behind other bodies or under 12 visible pixels ("covered"), hidden by the user, or wholly on
   *  the side a Section Analysis cuts away. What the request itself left out is not listed. */
  readonly hidden: readonly { readonly body: string; readonly why: "covered" | "hidden by the user" | "cut away by the section" }[];
  readonly warning?: string;
  /** What the colours of `paint` mean. */
  readonly legend?: readonly { readonly color: string; readonly means: string }[];
}

/** What the user has selected, one item each, as the commands that take it name it. */
export interface SelectionItem {
  /** body, face, edge, vertex, feature, sketch, profile (a region of a finished sketch), sketch_point, sketch_curve (of the
   *  open sketch, or with `sketch_name` of a finished one), sketch_constraint, sketch_midpoint, plane (an origin plane or,
   *  with its step id, a construction plane), axis, point (a construction axis or point with its step id), origin, canvas,
   *  component or occurrence (one place of a component). */
  readonly kind: string;
  /** How the app names it ("Plate · face 3"). */
  readonly label: string;
  /** The stable reference a command takes: for a face, edge or corner `{step, role}` (a role survives edits; an index is
   *  as it was then), for a finished sketch's curve or point `{sketch, curve}` or `{sketch, point}`. */
  readonly ref?: { readonly step: string; readonly role?: string; readonly index?: number } | { readonly sketch: string; readonly curve?: string; readonly point?: string } | null;
  readonly [field: string]: unknown;
}

export interface SelectionAnswer {
  /** Everything selected; `items` lists the first MAX_SELECTION_ITEMS. */
  readonly count: number;
  readonly items: readonly SelectionItem[];
  /** The open dialog, or null: a pick dialog's picks are the selection while it is open (the selection it took is
   *  held for its Cancel). */
  readonly dialog: string | null;
}

/** At most this many selected items in a reply's block and in selection.get (upstream's 64). */
export const MAX_SELECTION_ITEMS = 64;

/** Where a camera moves to: a standard view (fitted), a camera given outright, a fit (of the entities `refs` names, or
 *  of everything), or Home. */
export type MoveTo = { readonly view: ViewName } | { readonly camera: ViewCamera } | { readonly fit: readonly unknown[] | null };

export interface MoveRequest {
  readonly session: string | null;
  /** Whose camera: the agent's own (the session's), or the user's, which moves animated, to show the user the work. */
  readonly target: "agent" | "user";
  readonly to: MoveTo;
  /** Why, for the user: the app's chip says it while the user's view moves ("showing the new boss"). */
  readonly why: string | null;
  /** As RenderRequest's: the tab frames once it shows that revision (a fit of a body just made). */
  readonly revision?: number;
}

export interface MoveAnswer {
  readonly target: "agent" | "user";
  /** Where the camera is going (an animated user move ends there). */
  readonly camera: ViewCamera;
  /** A fit of `refs`: those it framed, and those it found nothing for. */
  readonly framed?: { readonly found: number; readonly missing: readonly unknown[] };
}

/** A view request the endpoint refuses, with the refusal's code: `Busy` (the user is moving the view), `Disabled` (the
 *  user does not let the agent move it), `UnresolvedReference` (a fit found none of its refs). */
export class ViewRefused extends Error {
  constructor(
    readonly code: ErrorCode,
    what: string,
    readonly recovery: string,
  ) {
    super(what);
  }
}

/** What view.pick asks: pixels of a picture (`frame` "model": the session's last picture; "viewport": the user's view,
 *  in CSS pixels), or rays in the world (mm). */
export type PickRequest = (
  | { readonly session: string | null; readonly pixels: readonly (readonly [number, number])[]; readonly frame: "model" | "viewport" }
  | { readonly session: string | null; readonly rays: readonly { readonly origin: readonly [number, number, number]; readonly dir: readonly [number, number, number] }[] }
) & {
  /** Lists everything the pixels or rays pass too, not only what they meet first (Select Other). */
  readonly through?: boolean;
  /** As RenderRequest's: the tab picks once it shows that revision. */
  readonly revision?: number;
};

type Ref = { readonly step: string; readonly role?: string; readonly index?: number } | null;

/** What a pixel or ray meets first: a body's face (upstream's fields), and the edge or corner it passes through. */
export interface PickHit {
  readonly body: string;
  /** The face's index in the body, null where the ray only grazes an edge or corner. */
  readonly face: number | null;
  readonly face_ref?: Ref;
  /** The cut face of a Section Analysis, which is no face of the body: the id of the plane that cut it. */
  readonly section_cap?: true;
  readonly section_plane?: number;
  readonly edge?: number;
  readonly edge_ref?: Ref;
  readonly vertex?: number;
  readonly vertex_ref?: Ref;
  readonly point: readonly [number, number, number];
  /** The face's normal there, toward the ray's origin; absent without a face. */
  readonly normal?: readonly [number, number, number];
  /** Along the ray from its origin (mm). */
  readonly depth: number;
}

export interface PickAnswer {
  readonly frame: "model" | "viewport" | "rays";
  /** One per pixel or ray, null where it meets nothing. */
  readonly hits: readonly (PickHit | null)[];
  /** With `through`: per pixel or ray everything it passes, as selection.get lists it and select.set takes it. */
  readonly under?: readonly (readonly SelectionItem[])[];
  /** The picture the pixels are of. */
  readonly width?: number;
  readonly height?: number;
  readonly camera?: ViewCamera;
}

export interface HighlightAnswer {
  /** How many entities are lit now (0 after a clear). */
  readonly lit: number;
  readonly missing: readonly unknown[];
  /** Where the marks show, when not in the open app (a runtime with no tab: the live 3D view of show_design only). */
  readonly shownIn?: string;
  /** The app plays a replay: the refs were looked up in the step it shows, which may lack what the design has. */
  readonly replaying?: true;
}

/** Where the bodies a change created or rebuilt lie for the user: in their frame, outside it, behind other bodies. */
export interface UserView {
  readonly visible: number;
  readonly outside: number;
  readonly hidden: number;
}

/** A change watched from before it is made: where its bodies lie for the user once the tab shows `revision` (null when
 *  it does not in time). */
export interface ChangeWatch {
  userView(revision: number): Promise<UserView | null>;
}

export interface ViewEndpoint {
  render(r: RenderRequest): Promise<RenderAnswer>;
  /** Both cameras, the canvas sizes, the selection, the open sketch and dialog, the hidden bodies. */
  state(session: string | null): Promise<Record<string, unknown>>;
  /** The user's selection now. */
  selection(): Promise<SelectionAnswer>;
  /** Moves a camera: the session's own, or the user's (refused with ViewRefused when it may not move now). */
  move(r: MoveRequest): Promise<MoveAnswer>;
  /** What pixels or rays meet (refused with ViewRefused when there is no picture yet to pick in). */
  pick(r: PickRequest): Promise<PickAnswer>;
  /** Lights entities for the user in the agent's colour, with a note beside them (null `refs`: clears them), once the
   *  view shows `revision`, the caller's last change (absent: as it is). */
  highlight(refs: readonly unknown[] | null, note: string | null, revision?: number): Promise<HighlightAnswer>;
  /** Runs a select command (docs/plans/2026-12-27-selection-tools.md) on the selection: the user's, in the app, or with no
   *  app open the one this design's agents share. `edges` reads a body's edges and faces (inspect.edges); `revision` as
   *  highlight's. Refused with SelectRefused (the params) or ViewRefused. Absent: the selection cannot be set here. */
  select?(id: SelectRule | SelectSetting, params: Readonly<Record<string, unknown>>, edges: (body: string) => Promise<EdgesResult>, revision?: number): Promise<{ readonly selected?: number; readonly [field: string]: unknown }>;
  /** Watches a change about to be made, for the userView its reply carries (absent: replies carry none). */
  watch?(): ChangeWatch;
  /** The design as the live 3D view draws it, and what the agent lit (step V11): without the scene when `since` is
   *  the key it has now, and once the view shows `revision` when one is given. Absent: no live view here (show_design and
   *  design_scene answer Unavailable). */
  scene?(since: string | null, revision?: number): Promise<SceneAnswer>;
}

/** The live 3D view's MCP App (step V11): the HTML a client that shows MCP Apps renders below show_design's call. The page
 *  comes with the server and the scene from the tab, which may be of another release: a scene that an older page would
 *  misread (ScenePayload, Built) takes a new address, and the tab then offers show_design only where that page is served. */
export const VIEWER_URI = "ui://nuocad/viewer.html";
/** The tool that shows it, for the model; the tool only the view calls, for the scene. */
export const SHOW_TOOL = "show_design";
export { SCENE_TOOL };

export const DEFAULT_WIDTH = 960;
export const DEFAULT_HEIGHT = 600;
export const MAX_SIDE = 2048;
export const MIN_SIDE = 16;


const unavailable = (what: string, recovery: string, sideEffects: ErrorBase["sideEffects"] = "none"): ToolResult => refusal({ code: "Unavailable", what, recovery, sideEffects, context: {} });

/** The camera an argument gives, in one of upstream's two forms (view.apply's camera_form, #33683 at 0b976da3): by its
 *  angles, or by the point it looks from (`eye`, with `target` and optionally the direction of the screen's up). Or the
 *  refusal that says what is wrong. All four angle keys make it the angle form, whatever `eye` or `position` it also has. */
function cameraRequest(c: unknown): ViewCamera | ToolResult {
  if (!isRecord(c)) return bad(CAMERA_FORMS, "/camera", c);
  const num = (k: string) => (typeof c[k] === "number" && Number.isFinite(c[k]) ? (c[k] as number) : undefined);
  const vec = (k: string) => {
    const v = c[k];
    return Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x)) ? (v as [number, number, number]) : null;
  };
  const target = vec("target"), roll = num("roll"), fov = num("fov");
  if (c["fov"] !== undefined && !(fov !== undefined && fov >= 0 && fov < 170)) return bad("camera.fov is the perspective's vertical angle in degrees, 0 (parallel) to 170", "/camera/fov", c["fov"]);
  if (c["roll"] !== undefined && roll === undefined) return bad("camera.roll is a number of degrees", "/camera/roll", c["roll"]);
  const lens = fov !== undefined ? { fov } : {};
  const byAngles = ["target", "yaw", "pitch", "distance"].every((k) => c[k] !== undefined);
  if (byAngles || c["eye"] === undefined) {
    if (!byAngles && c["position"] !== undefined) return bad("camera.position is not read: give the point the camera looks from as eye, with target", "/camera/position", c["position"]);
    const yaw = num("yaw"), pitch = num("pitch"), distance = num("distance");
    if (!target || yaw === undefined || pitch === undefined || distance === undefined || !(distance > 0)) return bad(CAMERA_FORMS, "/camera", c);
    if (c["up"] !== undefined) return bad("camera.up goes with eye: with yaw and pitch, roll turns the picture", "/camera/up", c["up"]);
    return { target, yaw, pitch, distance, ...(roll !== undefined ? { roll } : {}), ...lens };
  }
  for (const k of ["yaw", "pitch", "distance"]) if (c[k] !== undefined) return bad(`camera.${k} is not read with eye: the eye and the target give the direction and the distance`, `/camera/${k}`, c[k]);
  if (c["up"] !== undefined && c["roll"] !== undefined) return bad("give camera.up or camera.roll, not both", "/camera/roll", c["roll"]);
  const from = vec("eye"), up = c["up"] === undefined ? null : vec("up");
  if (!from) return bad("camera.eye is the point the camera looks from, [x, y, z] in mm", "/camera/eye", c["eye"]);
  if (!target) return bad("camera.target is the point looked at, [x, y, z] in mm, and goes with eye", "/camera/target", c["target"]);
  if (c["up"] !== undefined && !up) return bad("camera.up is a direction in the world, [x, y, z], that is up in the picture", "/camera/up", c["up"]);
  const a = eyeAngles(from, target, up);
  if ("refused" in a) return a.refused === "eye" ? bad("camera.eye must be away from camera.target", "/camera/eye", c["eye"]) : bad("camera.up must not be zero or point along the line from eye to target", "/camera/up", c["up"]);
  const turn = roll ?? deg(a.roll);
  return { target, yaw: deg(a.yaw), pitch: deg(a.pitch), distance: a.distance, ...(turn !== 0 ? { roll: turn } : {}), ...lens };
}

const deg = (radians: number) => (radians * 180) / Math.PI;
const CAMERA_FORMS = "camera is {eye: [x, y, z], target: [x, y, z], up?, fov?} or {target, yaw, pitch, distance, roll?, fov?}: mm and degrees, distance above 0";

/** What a list names at most, and how deep a path goes (upstream's limits). */
const MAX_TARGETS = 10_000;
const MAX_OPACITIES = 1_000;
const MAX_PATH = 64;

const isName = (v: unknown): v is string => typeof v === "string" && v !== "";
const isPath = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.length <= MAX_PATH && v.every(isName);
/** A list of 1 to `most` of what `is` takes, or null. */
const listOf = <T>(v: unknown, is: (x: unknown) => x is T, most: number): T[] | null => (Array.isArray(v) && v.length > 0 && v.length <= most && v.every(is) ? v : null);

/** What `section` of a picture takes, in a refusal's words. */
export const PICTURE_SECTION_WORDS = "false, a saved section's name, {plane, offset?, at?, flip?, slice?, hatch?} with inspect.section's meanings, or a list of these";

/** `isolate`, `hide`, `opacity` and `section` of a render (upstream crates/engine/src/view.rs picture_shown), undefined when none is
 *  given, or the refusal that says what is wrong. Whether the names name anything is found where the design is. */
function pictureShown(args: Record<string, unknown>): PictureShown | undefined | ToolResult {
  const targets = (k: "isolate" | "hide"): BodyTargets | undefined | ToolResult => {
    const v = args[k];
    if (v === undefined || v === null) return undefined;
    const list = listOf(v, (x): x is string | string[] => isName(x) || isPath(x), MAX_TARGETS);
    if (!list) return bad(`${k} must list 1 to ${MAX_TARGETS} body names or occurrence paths ([ids])`, `/${k}`, v);
    return { names: list.filter(isName), paths: list.filter(isPath) };
  };
  const isolate = targets("isolate");
  if (isolate && "structured" in isolate) return isolate;
  if (isolate?.names.length && isolate.paths.length) return bad("isolate takes body names or occurrence paths, not both", "/isolate", args["isolate"]);
  const hide = targets("hide");
  if (hide && "structured" in hide) return hide;
  const asked = args["opacity"] ?? undefined;
  let opacity: PictureShown["opacity"];
  if (asked !== undefined) {
    if (!Array.isArray(asked) || !asked.length || asked.length > MAX_OPACITIES) return bad(`opacity must list 1 to ${MAX_OPACITIES} {percent, bodies?, paths?}`, "/opacity", asked);
    const entries: { percent: number; bodies: string[]; paths: string[][] }[] = [];
    for (const [i, o] of asked.entries()) {
      const at = `/opacity/${i}`;
      if (!isRecord(o)) return bad("each opacity entry is {percent, bodies?, paths?}", at, o);
      const extra = Object.keys(o).find((k) => !["percent", "bodies", "paths"].includes(k));
      if (extra !== undefined) return bad("each opacity entry is {percent, bodies?, paths?}", `${at}/${extra}`, o[extra]);
      const percent = o["percent"];
      if (!Number.isInteger(percent) || (percent as number) < 0 || (percent as number) > 100) return bad("percent must be a whole number from 0 to 100", `${at}/percent`, percent);
      const bodies = o["bodies"] === undefined ? [] : listOf(o["bodies"], isName, MAX_TARGETS), paths = o["paths"] === undefined ? [] : listOf(o["paths"], isPath, MAX_TARGETS);
      if (!bodies) return bad(`bodies must list 1 to ${MAX_TARGETS} body names`, `${at}/bodies`, o["bodies"]);
      if (!paths) return bad(`paths must list 1 to ${MAX_TARGETS} occurrence paths ([ids])`, `${at}/paths`, o["paths"]);
      if (!bodies.length && !paths.length) return bad("give bodies, paths or both", at, o);
      entries.push({ percent: percent as number, bodies, paths });
    }
    opacity = entries;
  }
  const section = args["section"] ?? undefined;
  // Its planes are checked where the picture is made (src/view/pictureSection.ts): this layer loads no op.
  if (section !== undefined && section !== false && typeof section !== "string" && !isRecord(section) && !Array.isArray(section)) return bad(`section must be ${PICTURE_SECTION_WORDS}`, "/section", section);
  const more = pictureLooks(args, isolate !== undefined);
  if (more && "structured" in more) return more;
  return more || isolate || hide || opacity || section !== undefined ? { ...more, ...(isolate ? { isolate } : {}), ...(hide ? { hide } : {}), ...(opacity ? { opacity } : {}), ...(section !== undefined ? { section: section as PictureSection } : {}) } : undefined;
}

const MAX_PAINT = 1_000, MAX_MARKS = 200_000;

/** `style`, `rest`, `show_all`, `reference` and `paint` of a render, undefined when none is given. */
function pictureLooks(args: Record<string, unknown>, isolates: boolean): PictureShown | undefined | ToolResult {
  const { style, rest, show_all: all, reference, paint } = args;
  if (args["analysis"] !== undefined) return bad("analysis is worked out where the design is read: give its answer's paint here", "/analysis", args["analysis"]);
  if (style !== undefined && !(PICTURE_STYLES as readonly unknown[]).includes(style)) return bad(`style must be one of ${PICTURE_STYLES.join(", ")}`, "/style", style);
  if (rest !== undefined && !(REST as readonly unknown[]).includes(rest)) return bad(`rest must be one of ${REST.join(", ")}`, "/rest", rest);
  if (rest !== undefined && !isolates) return bad("rest goes with isolate: it says how the bodies isolate does not name are drawn", "/rest", rest);
  if (all !== undefined && typeof all !== "boolean") return bad("show_all is true or false", "/show_all", all);
  if (reference !== undefined) {
    const words = `reference is {${REFERENCE.join(", ")}}, each true (all), false (none) or a list of step ids or names`;
    if (!isRecord(reference)) return bad(words, "/reference", reference);
    for (const [k, v] of Object.entries(reference)) if (!(REFERENCE as readonly string[]).includes(k) || !(typeof v === "boolean" || (Array.isArray(v) && v.length <= MAX_TARGETS && v.every(isName)))) return bad(words, `/reference/${k}`, v);
  }
  if (paint !== undefined) {
    if (!Array.isArray(paint) || !paint.length || paint.length > MAX_PAINT) return bad(`paint must list 1 to ${MAX_PAINT} {color, means?, bodies?, faces?, lines?, points?}`, "/paint", paint);
    let marks = 0;
    const isPoint = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x));
    for (const [i, e] of paint.entries()) {
      const at = `/paint/${i}`;
      if (!isRecord(e)) return bad("each paint entry is {color, means?, bodies?, faces?, lines?, points?}", at, e);
      if (typeof e["color"] !== "string" || !/^#[0-9a-f]{6}$/i.test(e["color"])) return bad("color is #rrggbb", `${at}/color`, e["color"]);
      const extra = Object.keys(e).find((k) => !["color", "means", "bodies", "faces", "lines", "points"].includes(k));
      if (extra !== undefined) return bad("each paint entry is {color, means?, bodies?, faces?, lines?, points?}", `${at}/${extra}`, e[extra]);
      if (e["means"] !== undefined && typeof e["means"] !== "string") return bad("means is a text", `${at}/means`, e["means"]);
      const { bodies = [], faces = [], lines = [], points = [] } = e;
      if (!Array.isArray(bodies) || !bodies.every(isName)) return bad("bodies lists body names", `${at}/bodies`, bodies);
      if (!Array.isArray(faces) || !faces.every((f) => isRecord(f) && isName(f["body"]) && Number.isInteger(f["index"]))) return bad("faces lists {body, index}, as model.faces counts them", `${at}/faces`, faces);
      if (!Array.isArray(lines) || !lines.every((l) => Array.isArray(l) && l.every(isPoint))) return bad("lines lists rows of points [x, y, z]", `${at}/lines`, null);
      if (!Array.isArray(points) || !points.every(isPoint)) return bad("points lists [x, y, z]", `${at}/points`, null);
      marks += bodies.length + faces.length + points.length + lines.reduce((n: number, l: unknown[]) => n + l.length, 0);
      if (marks > MAX_MARKS) return bad(`paint holds at most ${MAX_MARKS} bodies, faces and points`, at, marks);
    }
  }
  const asked: PictureShown = { ...(style !== undefined ? { style: style as PictureStyle } : {}), ...(rest !== undefined ? { rest: rest as (typeof REST)[number] } : {}), ...(all ? { all } : {}), ...(reference !== undefined ? { reference: reference as NonNullable<PictureShown["reference"]> } : {}), ...(paint !== undefined ? { paint: paint as unknown as PaintEntry[] } : {}) };
  return Object.keys(asked).length ? asked : undefined;
}

/** The render request the arguments ask for, or the refusal that says what is wrong. */
export function renderRequest(args: Record<string, unknown>, session: string | null): RenderRequest | ToolResult {
  const source = args["source"] ?? "model";
  if (source !== "model" && source !== "viewport") return bad(`source must be "model" (the agent's own canvas) or "viewport" (what the user sees)`, "/source", source);
  const view = args["view"];
  if (view !== undefined && !(VIEW_NAMES as readonly unknown[]).includes(view)) return bad(`view must be one of ${VIEW_NAMES.join(", ")}`, "/view", view);
  if (view !== undefined && args["camera"] !== undefined) return bad("give view or camera, not both", "/camera", args["camera"]);
  let camera: ViewCamera | undefined;
  if (args["camera"] !== undefined) {
    const c = cameraRequest(args["camera"]);
    if ("structured" in c) return c;
    camera = c;
  }
  const side = (k: "width" | "height", d: number): number | ToolResult => {
    const v = args[k] ?? d;
    return Number.isInteger(v) && (v as number) >= MIN_SIDE && (v as number) <= MAX_SIDE ? (v as number) : bad(`${k} is a whole number of pixels, ${MIN_SIDE} to ${MAX_SIDE}`, `/${k}`, v);
  };
  const width = side("width", DEFAULT_WIDTH), height = side("height", DEFAULT_HEIGHT);
  if (typeof width !== "number") return width;
  if (typeof height !== "number") return height;
  const labels = args["labels"] ?? "none";
  if (labels !== "none" && !LABEL_KINDS.includes(labels as LabelKind)) return bad(`labels is "bodies", "faces", "edges" or "sketch" (tags on what is seen, with a table of what each names), or "none"`, "/labels", labels);
  for (const k of ["grid", "axes", "transparent"] as const) if (args[k] !== undefined && typeof args[k] !== "boolean") return bad(`${k} is true or false`, `/${k}`, args[k]);
  const shown = pictureShown(args);
  if (shown && "structured" in shown) return shown;
  const transparent = args["transparent"] === true;
  if (transparent && labels !== "none") return bad("transparent and labels cannot be used together", "/transparent", true);
  if (source === "viewport" && (shown || transparent)) return bad("isolate, hide, opacity, section, style, rest, show_all, reference, paint, analysis and transparent are for the agent's own canvas (source \"model\")", "/source", source);
  if (source === "viewport" && (view !== undefined || camera !== undefined || labels !== "none" || args["grid"] !== undefined || args["axes"] !== undefined)) {
    return bad("a viewport picture is what the user sees: view, camera, labels, grid and axes are for the agent's own canvas (source \"model\")", "/source", source);
  }
  return { session, source, ...(view !== undefined ? { view: view as ViewName } : {}), ...(camera ? { camera } : {}), width, height, labels: labels as LabelKind | "none", grid: args["grid"] !== false, axes: args["axes"] !== false, ...(transparent ? { transparent } : {}), ...(shown ? { shown } : {}) };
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
    ...(a.more ? { more: a.more } : {}),
    hidden: a.hidden,
    ...(a.legend?.length ? { legend: a.legend } : {}),
    ...(a.warning ? { warning: a.warning } : {}),
  };
  const lines = [`${a.source === "model" ? "The agent's canvas" : "The user's viewport"}: ${a.width} × ${a.height} px PNG (${a.png.length} bytes), from ${cameraText(a.camera)}.`];
  if (a.labelled.length) lines.push(renderCompact({ labelled: a.labelled.map((l) => ({ label: l.label, ...(l.kind === "body" ? { body: l.body } : { names: entityText(l) }), x: l.pixel[0], y: l.pixel[1] })) }));
  if (a.unlabelled.length) lines.push(`unlabelled (no room): ${a.unlabelled.map(entityText).join(", ")}`);
  if (a.more) lines.push(`${a.more} more seen, past the ${MAX_LABELS} labels a picture takes: narrow the view, or use view.pick`);
  if (a.hidden.length) lines.push(`not seen: ${a.hidden.map((h) => `${h.body} (${h.why})`).join(", ")}`);
  if (a.legend?.length) lines.push(`colours: ${a.legend.map((l) => `${l.color} ${l.means}`).join("; ")}`);
  if (a.warning) lines.push(`warning: ${a.warning}`);
  return { structured, text: lines.join("\n"), images: [{ mimeType: "image/png", data: a.png }] };
}

const POINT = { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 } as const;
const SCREENSHOT_PROPERTIES = {
  view: { type: "string", enum: [...VIEW_NAMES], description: "Turn your camera to a standard view, or fit it keeping its direction. Both frame the design, or with isolate or hide the bodies this picture shows" },
  camera: {
    type: "object",
    description: "Look from this camera instead: {eye: [x, y, z], target: [x, y, z] (mm), up? (the world direction that is up in the picture, default +Z)}, or {target, yaw, pitch, distance (mm)} (degrees; yaw 0 looks along +Y, 90 along +X; pitch 90 is Top); roll? with either, not with up; fov? (degrees, 0 parallel). view.state gives the cameras",
    properties: { eye: { ...POINT, description: "The point the camera looks from" }, target: POINT, up: POINT, yaw: { type: "number" }, pitch: { type: "number" }, roll: { type: "number" }, distance: { type: "number", exclusiveMinimum: 0 }, fov: { type: "number", minimum: 0 } },
    required: ["target"],
  },
  source: { type: "string", enum: ["model", "viewport"], description: "model (default): your own canvas, from your own camera; viewport: exactly what the user sees now, overlays included" },
  width: { type: "integer", minimum: MIN_SIDE, maximum: MAX_SIDE, description: `Picture width in pixels (default ${DEFAULT_WIDTH})` },
  height: { type: "integer", minimum: MIN_SIDE, maximum: MAX_SIDE, description: `Picture height in pixels (default ${DEFAULT_HEIGHT})` },
  labels: { type: "string", enum: [...LABEL_KINDS, "none"], description: `Write tags on what is seen, at most ${MAX_LABELS}, largest first, and answer a table of what each tag names (its ref for commands): bodies (their names; also which bodies are not seen), faces (F1, F2…), edges (E1, E2…), sketch (the ids of the open sketch's points and curves, or of the sketches drawn)` },
  grid: { type: "boolean", description: "false: leave the ground grid out (default true)" },
  axes: { type: "boolean", description: "false: leave the origin's axes out (default true)" },
  isolate: { type: "array", description: `This picture only: show just these bodies, those the user hid too: names, or occurrence paths ([ids], each with everything in it), not both. A body's name means every place its component stands in; "Block (Bracket:2)" is one further place`, items: {} },
  hide: { type: "array", description: "This picture only: leave these bodies out: names and occurrence paths ([ids]). Applied after isolate", items: {} },
  opacity: {
    type: "array",
    description: "This picture only: draw these see-through, e.g. [{percent: 25, bodies: [\"Shell\"]}] (paths: [[ids]] for placements; 0 leaves them out). Applied last; what shows through is labelled too",
    items: { type: "object", properties: { percent: { type: "integer", minimum: 0, maximum: 100 }, bodies: { type: "array", items: { type: "string" } }, paths: { type: "array", items: { type: "array", items: { type: "string" } } } }, required: ["percent"], additionalProperties: false },
  },
  section: {
    description: "This picture only: cut the model open to see inside, without changing the section the user sees: {plane: \"XZ\", offset?, at?, flip?, slice?, hatch?} with inspect.section's meanings, a list of up to 6 of these, or a saved section's name. false: whole, without the section on show",
    anyOf: [{ type: "boolean", const: false }, { type: "string" }, { type: "object", properties: { plane: {}, offset: { type: "number" }, at: { type: "number" }, flip: { type: "boolean" }, slice: { type: "number", minimum: 0 }, hatch: { type: "boolean" } }, required: ["plane"], additionalProperties: false }, { type: "array", minItems: 1, maxItems: 6, items: { type: "object" } }],
  },
  style: { type: "string", enum: [...PICTURE_STYLES], description: "This picture only: how bodies are drawn (default shaded_with_edges). wireframe: edges alone; shaded_with_hidden_edges: those behind too, faintly; shaded_with_sharp_edges: without the edges where the surface runs on smoothly; shaded_with_faint_tangents: those faintly" },
  rest: { type: "string", enum: [...REST], description: "With isolate: how the other bodies are drawn, to see a part in its place: hidden (default), transparent or wireframe" },
  show_all: { type: "boolean", description: "This picture only: everything there is, also bodies, planes, axes, points and sketches the user hid, and the sketches features used" },
  reference: { type: "object", description: "This picture only: which construction geometry and sketches are drawn, whatever the user's view has on: {planes?, axes?, points?, sketches?}, each true (all), false (none) or a list of step ids or names. The origin: axes", properties: Object.fromEntries(REFERENCE.map((k) => [k, { anyOf: [{ type: "boolean" }, { type: "array", items: { type: "string" } }] }])), additionalProperties: false },
  analysis: { description: "This picture only: run this read and draw its answer in colours, with what they mean in the reply's legend: \"inspect.surface_types\", \"inspect.colored_components\", or {id, params} for these and inspect.overhang, inspect.control_net, inspect.curvature_comb. The numbers: read it", anyOf: [{ type: "string" }, { type: "object", properties: { id: { type: "string" }, params: { type: "object" } }, required: ["id"], additionalProperties: false }] },
  paint: { type: "array", description: "This picture only: colours of your own: [{color: \"#rrggbb\", means?, bodies?: [names], faces?: [{body, index}], lines?: [[[x, y, z], …]], points?: [[x, y, z]]}], in mm. Later entries win", items: { type: "object" } },
  transparent: { type: "boolean", description: "true: no background, clear pixels around what is drawn (grid: false and axes: false leave those out too). Not with labels" },
} as const;

/** Instructions that come with the view tools (the relay adds them to the server instructions). */
export const VIEW_INSTRUCTIONS = [
  "Look before you claim: after a change you describe to the user, take a screenshot and check it shows what you say. screenshot draws your own canvas, from your own camera (view or camera turn it; it keeps where you left it), and never moves the user's view; source \"viewport\" shows exactly what the user sees.",
  "labels: \"bodies\" names the bodies on the picture and tells which are not seen from there; \"faces\", \"edges\" or \"sketch\" tag those (F3, E12, l1) and the reply's table gives each tag's ref, which view.fit, view.highlight and the commands take. view.pick says what a pixel of your last picture shows. To see inside or behind a part, cut the picture open (section: {plane: \"XZ\", offset}) or hide or fade bodies in it (hide, opacity, isolate), never in the design; inspect.section cuts the view the user sees too.",
  "Move the user's view only to show the user your work (a body you built beside the old one, a feature on the back): view.fit with target \"user\", the refs you made and a short why. A reply says what the user has selected while something is: \"this edge\" is the one listed there. The selection is the user's: set it (select.set, or by a rule: select.sharp_edges, select.edge_loop, select.boundary) when they ask for it, or to fill the inputs of the dialog they have open. view.pick with through: true lists every body, face, edge and corner under a pixel, hidden bodies and the faces behind included.",
  `${SHOW_TOOL} shows the design as a live 3D view in the chat too, where the client shows MCP Apps: it follows every change and shows what view.highlight lights.`,
].join("\n");

/** The headless view instructions of the agent's own canvas, for a server without show_design (nuocad-mcp --tools). */
export const HEADLESS_CANVAS_INSTRUCTIONS = [
  "Look before you claim: after a change, take a screenshot and check it shows what you meant. screenshot draws your own canvas from your own camera (view or camera turn it; it keeps where you left it). No NuoCAD app is open on this server's design: there is no user's view or selection to read.",
  "labels: \"bodies\" names the bodies on the picture and tells which are not seen from there; \"faces\", \"edges\" or \"sketch\" tag those (F3, E12, l1) and the reply's table gives each tag's ref, which view.fit and the commands take. view.pick says what a pixel of your last picture shows. To see inside or behind a part, cut the picture open (section: {plane: \"XZ\", offset}) or hide or fade bodies in it (hide, opacity, isolate), never in the design; inspect.section cuts every picture from then on.",
  "To pick entities by a rule rather than one by one, keep a selection of your own: select.sharp_edges, select.edge_loop, select.boundary, select.parallel_edges and select.set fill it, and selection.get gives its refs, which a command takes. view.pick with through: true lists every body, face, edge and corner under a pixel, the faces behind included.",
].join("\n");

/** The view instructions where no one is looking (src/view/headless.ts): the agent's own canvas only, and the live 3D
 *  view a client with MCP Apps shows. */
export const HEADLESS_VIEW_INSTRUCTIONS = [
  HEADLESS_CANVAS_INSTRUCTIONS,
  `To show the user the design, call ${SHOW_TOOL}: a client that shows MCP Apps draws a live 3D view in the chat, which follows every change, shows what view.highlight lights, and lets the user click entities, whose refs reach you with their next message. A client without MCP Apps shows only its text.`,
].join("\n");

const KIND_HEADINGS: Readonly<Record<string, string>> = {
  body: "Bodies",
  face: "Faces",
  edge: "Edges",
  vertex: "Corners",
  feature: "Features",
  sketch: "Sketches",
  profile: "Sketch regions",
  sketch_point: "Sketch points",
  sketch_curve: "Sketch curves",
  sketch_midpoint: "Sketch midpoints",
  sketch_constraint: "Sketch constraints",
  plane: "Planes",
  axis: "Axes",
  point: "Construction points",
  origin: "Origin",
  canvas: "Canvases",
  component: "Components",
  occurrence: "Placed components",
};

/** What a label names, in a few words: "Plate", "Plate face 3 {step: s4, role: top}", "sketch s9 curve l1". */
function entityText(e: PictureEntity): string {
  if (e.kind === "body") return e.body ?? "";
  if (e.ref && "sketch" in e.ref) return `sketch ${e.ref.sketch} ${e.kind === "sketch_point" ? "point" : "curve"} ${e.ref.id}`;
  // The ref, not the index, when there is one: the index is the display's numbering, which get_state's need not share.
  return `${e.body} ${e.kind} ${e.ref ? refText(e.ref) : e.index}`;
}

/** An item's reference as text: a step's by its role, a finished sketch's curve or point as the commands take it. */
const itemRef = (ref: NonNullable<SelectionItem["ref"]>): string => ("sketch" in ref ? JSON.stringify(ref) : refText(ref));

/** The block a reply carries while something is selected (upstream's reply_block, selection_context.rs), or null. */
export function selectionBlock(a: SelectionAnswer): string | null {
  if (a.count === 0) return null;
  const lines = [
    `[Selected in NuoCAD right now: ${a.count} item(s)${a.dialog ? `, while the ${a.dialog} dialog is open` : ""}. A ref goes on naming its face, edge or corner when the model is edited, though the edited model may give it a newer one; indices are as they were then (selection.get, through view, gives the items as JSON).]`,
  ];
  const kinds = [...new Set(a.items.map((i) => i.kind))].sort((x, y) => Object.keys(KIND_HEADINGS).indexOf(x) - Object.keys(KIND_HEADINGS).indexOf(y));
  for (const k of kinds) {
    lines.push(`${KIND_HEADINGS[k] ?? k}:`);
    for (const i of a.items.filter((x) => x.kind === k)) lines.push(`- ${i.label}${i.ref ? ` ${itemRef(i.ref)}` : ""}`);
  }
  if (a.count > a.items.length) lines.push(`(and ${a.count - a.items.length} more, not listed)`);
  return lines.join("\n");
}

/** A call that asks for the selection itself, whose reply needs no block. */
const asksSelection = (call: { tool: Tool; args: Record<string, unknown> }) => (call.tool.name === "view" || call.tool.name === "read") && call.args["id"] === "selection.get";

/** Around every tool of a surface with a view: `read` answers `selection.get` from the view (the runtime does not hold
 *  the user's selection), and a reply that is no refusal carries the selection block while something is selected
 *  (upstream server.rs selection). */
export function withSelection(endpoint: ViewEndpoint): Wrapper {
  return async (call, next) => {
    if (call.tool.name === "read" && call.args["id"] === "selection.get") return selectionResult(endpoint);
    const r = await next(call);
    if (r.isError || asksSelection(call) || appOnly(call.tool._meta)) return r;
    try {
      const block = selectionBlock(await endpoint.selection());
      return block ? { ...r, notes: [...(r.notes ?? []), block] } : r;
    } catch {
      return r;
    }
  };
}

/** A wrapper that adds `userView` to the reply of every change to the design (a tool that is not read-only, not
 *  destructive, not open-world), and a note when something it made is not in sight. */
export function withUserView(endpoint: ViewEndpoint): Wrapper {
  return async (call, next) => {
    const a = call.tool.annotations;
    const watch = a.readOnlyHint === false && !a.destructiveHint && !a.openWorldHint ? endpoint.watch?.() : undefined;
    const r = await next(call);
    if (!watch || r.isError || !isRecord(r.structured) || typeof r.structured["revision"] !== "number") return r;
    let u: UserView | null;
    try {
      u = await watch.userView(r.structured["revision"]);
    } catch {
      return r;
    }
    if (!u || u.visible + u.outside + u.hidden === 0) return r;
    const note = userViewNote(u);
    return { ...r, structured: { ...r.structured, userView: u }, ...(note ? { notes: [...(r.notes ?? []), note] } : {}) };
  };
}

/** The note a reply carries when the user cannot see all a change made, or null when they can. */
export function userViewNote(u: UserView): string | null {
  if (!u.outside && !u.hidden) return null;
  const n = u.visible + u.outside + u.hidden;
  const parts = [u.outside ? `${u.outside} outside it` : "", u.hidden ? `${u.hidden} behind other bodies or hidden` : ""].filter(Boolean);
  const how = [u.outside ? `view.fit with target "user", the refs and a short why brings what is outside into the user's view` : "", u.hidden ? `what is behind other bodies may show from another side (view.apply with target "user"), or say where it is` : ""].filter(Boolean);
  return `[The user's view: of the ${n} ${n === 1 ? "body" : "bodies"} this change made or changed, ${parts.join(" and ")}${u.visible ? `, ${u.visible} in sight` : ""}. To show the user the work: ${how.join("; ")}.]`;
}

async function selectionResult(endpoint: ViewEndpoint): Promise<ToolResult> {
  try {
    const a = await endpoint.selection();
    return { structured: a, text: selectionBlock(a) ?? "Nothing is selected." };
  } catch (e) {
    return unavailable(`the selection could not be read: ${errorText(e)}`, "try again");
  }
}

/** `nuocad://selection`: the user's selection, as selection.get gives it; subscribers hear when it changes. */
export function viewResources(endpoint: ViewEndpoint | null): Resource[] {
  return [
    defineResource({
      uri: "nuocad://selection",
      name: "selection",
      title: "The user's selection",
      description: "What the user has selected in the open NuoCAD tab, each item with the reference a command takes; subscribe to hear when it changes",
      mimeType: "application/json",
      changesWith: ["selection"],
      read: async () => {
        if (!endpoint) throw new Error("the selection needs the open NuoCAD tab: no tab is linked");
        return { json: await endpoint.selection() };
      },
    }),
  ];
}

/** The pick view.pick asks for, or the refusal that says what is wrong. */
export function pickRequest(p: Record<string, unknown>, session: string | null): PickRequest | ToolResult {
  const extra = Object.keys(p).find((k) => !["pixels", "frame", "rays", "through"].includes(k));
  if (extra !== undefined) return bad("view.pick takes pixels and frame, or rays, and through", `/params/${extra}`, p[extra]);
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  const vec = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every(num);
  if (p["through"] !== undefined && typeof p["through"] !== "boolean") return bad("through is true or false", "/params/through", p["through"]);
  const more = p["through"] === true ? { through: true } : {};
  if ((p["pixels"] === undefined) === (p["rays"] === undefined)) return bad("give pixels or rays, one of them", "/params", p);
  if (p["pixels"] !== undefined) {
    const px = p["pixels"];
    if (!(Array.isArray(px) && px.length > 0 && px.length <= 1024 && px.every((x) => vec(x, 2)))) return bad("pixels is a list of 1 to 1024 [x, y], from the picture's top left", "/params/pixels", px);
    const frame = p["frame"] ?? "model";
    if (frame !== "model" && frame !== "viewport") return bad(`frame is "model" (your last picture, the default) or "viewport" (the user's view, CSS pixels)`, "/params/frame", frame);
    return { session, pixels: px as [number, number][], frame, ...more };
  }
  if (p["frame"] !== undefined) return bad("frame goes with pixels: rays are in the world", "/params/frame", p["frame"]);
  const rays = p["rays"];
  const ok = Array.isArray(rays) && rays.length > 0 && rays.length <= 1024 && rays.every((r) => isRecord(r) && Object.keys(r).every((k) => k === "origin" || k === "dir") && vec(r["origin"], 3) && vec(r["dir"], 3) && (r["dir"] as number[]).some((v) => v !== 0));
  if (!ok) return bad("rays is a list of 1 to 1024 {origin: [x, y, z], dir: [x, y, z]} (mm; dir not zero)", "/params/rays", rays);
  return { session, rays: rays as { origin: [number, number, number]; dir: [number, number, number] }[], ...more };
}

/** The move a view.apply, view.fit or view.home asks for, or the refusal that says what is wrong. */
export function moveRequest(id: "view.apply" | "view.fit" | "view.home", p: Record<string, unknown>, session: string | null): MoveRequest | ToolResult {
  const target = p["target"] ?? "agent";
  if (target !== "agent" && target !== "user") return bad(`target is "agent" (your own camera, the default) or "user" (the user's view, to show the work)`, "/params/target", target);
  const why = p["why"] ?? null;
  if (why !== null && !(typeof why === "string" && why.length <= 200)) return bad("why is a short phrase for the user (at most 200 characters)", "/params/why", why);
  const known = { "view.apply": ["view", "camera"], "view.fit": ["refs"], "view.home": [] }[id];
  const extra = Object.keys(p).find((k) => !["target", "why", ...known].includes(k));
  if (extra !== undefined) return bad(`${id} takes ${[...known, "target", "why"].join(", ")}`, `/params/${extra}`, p[extra]);
  let to: MoveTo;
  if (id === "view.home") to = { view: "home" };
  else if (id === "view.fit") {
    const refs = p["refs"];
    if (refs !== undefined && !(Array.isArray(refs) && refs.length > 0 && refs.length <= 200)) return bad("refs is a list of 1 to 200 entities: a body's name, {step, role} (or {step, index}) of a face, edge or corner, {sketch: step id}, {plane: step id or name}, or a construction axis or point ({axis} or {construct_point}: step id or name)", "/params/refs", refs);
    to = { fit: (refs as unknown[] | undefined) ?? null };
  } else {
    if ((p["view"] === undefined) === (p["camera"] === undefined)) return bad("give view or camera, one of them", "/params", p);
    const r = renderRequest({ ...(p["view"] !== undefined ? { view: p["view"] } : { camera: p["camera"] }) }, session);
    if ("structured" in r) return r;
    to = r.view ? { view: r.view } : { camera: r.camera! };
  }
  return { session, target, to, why: why as string | null };
}

/** A move's reply. */
function moveResult(a: MoveAnswer): ToolResult {
  const lines = [`${a.target === "user" ? "The user's view moves" : "Your camera is"} at ${cameraText(a.camera)}.`];
  if (a.framed?.missing.length) lines.push(`not found, so not framed: ${a.framed.missing.map((m) => JSON.stringify(m)).join(", ")}`);
  return { structured: a, text: lines.join("\n") };
}

/** A view command: its id, what it does and what it takes (for the tool's description), and how it runs. */
interface ViewCommand {
  readonly id: string;
  readonly does: string;
  readonly run: (params: Record<string, unknown>, ctx: ToolContext, endpoint: ViewEndpoint) => Promise<ToolResult>;
}

/** What each select command does, for the tool's description (upstream's words, crates/engine/src/cmd/edit.rs). */
const SELECT_DOES: Readonly<Record<SelectRule | SelectSetting, string>> = {
  "select.set": "selects items, in place of the selection or with add: true beside it: {items: [a body's name, {step, role} of a face, edge or corner, {sketch: step id}, an item as selection.get lists it, {sketch, curve | point} of a finished sketch, {type: profile, sketch, index}, {type: occurrence, path}, {type: joint, id}, or {type: body | face | edge | vertex | feature | sketch | sketch_curve | sketch_point | plane | axis | point} with body and index or point [x, y, z], or id, step or name], add?}",
  "select.clear": "selects nothing",
  "select.all": "every shown body, or in an open sketch its own curves and lone points",
  "select.invert": "the other faces or edges of the bodies whose faces or edges are selected, or the other shown bodies",
  "select.boundary": "the edges round a set of faces, or a surface body's free edges: {body?, faces?: [indices] (default: the selected faces), holes?: true takes the inner loops too, add?}",
  "select.edge_loop": "the loop of one of an edge's faces that holds it: {body?, edge?: index (default: the selected edge), face?, add?}",
  "select.parallel_edges": "a body's straight edges parallel to one: {body?, edge?: index (default: the selected edge)}",
  "select.sharp_edges": "the edges of solids where the faces turn by more than an angle, the ones to break or round: {angle_deg?: 1 to 179 (default 30), body?, convexity?: convex (outward corners) | concave | any, add?}",
  "select.same_look": "the bodies with the look of a body or face: {body?, face?: index (default: the selected one)}",
  "select.mode": "what the user's click picks: {mode: faces | bodies | features | parts | components | sketch}",
  "select.filter": "the same for a body, a face or a component: {mode: body | face | component}",
  "select.dimensions_on_click": "whether the user's click on a face also shows the dimensions that made it, to type or drag: {on?} (absent: switches it)",
};

/** The arguments of a picture with its `analysis` read and added to `paint`. */
async function withAnalysis(args: Record<string, unknown>, ctx: ToolContext): Promise<{ readonly args: Record<string, unknown> } | ToolResult> {
  const { analysis, ...rest } = args;
  if (analysis === undefined) return { args };
  const call = typeof analysis === "string" ? { id: analysis, params: {} } : analysis;
  if (!isRecord(call) || typeof call["id"] !== "string" || Object.keys(call).some((k) => k !== "id" && k !== "params") || (call["params"] !== undefined && !isRecord(call["params"]))) return bad(`analysis is a read's id, or {id, params}: ${ANALYSES.join(", ")}`, "/analysis", analysis);
  if (!(ANALYSES as readonly string[]).includes(call["id"])) return bad(`analysis is one of the reads that say what a picture draws of them: ${ANALYSES.join(", ")}`, typeof analysis === "string" ? "/analysis" : "/analysis/id", call["id"]);
  const r = await ctx.read(call["id"], { ...(call["params"] as Record<string, unknown> | undefined), paint: true });
  if (!r.ok) return refusal({ ...r.error, context: { ...r.error.context, pointer: `/analysis/params${(r.error.context as { pointer?: string } | undefined)?.pointer ?? ""}` } });
  const found = ((r.value.value as { paint?: unknown }).paint ?? []) as unknown[], own = rest["paint"];
  if (own !== undefined && !Array.isArray(own)) return { args: rest };
  return { args: found.length || own ? { ...rest, paint: [...found, ...((own as unknown[] | undefined) ?? [])] } : rest };
}

/** The reads that answer a picture's `paint`. */
export const ANALYSES = ["inspect.surface_types", "inspect.colored_components", "inspect.overhang", "inspect.control_net", "inspect.curvature_comb"] as const;

/** `screenshot` and `view`, answered through `endpoint` (null: the tools are listed, and answer Unavailable). */
export function viewTools(endpoint: ViewEndpoint | null): Tool[] {
  const session = (ctx: ToolContext) => ctx.session ?? null;
  const noTab = () => unavailable("pictures need the open NuoCAD tab: no view is reachable here", "ask the user to open NuoCAD and turn on Agent access, or work from get_state");
  const render = async (args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> => {
    if (!endpoint) return noTab();
    const analysed = await withAnalysis(args, ctx);
    if ("structured" in analysed) return analysed as unknown as ToolResult;
    const r = renderRequest(analysed.args, session(ctx));
    if ("structured" in r) return r;
    try {
      return renderResult(await endpoint.render({ ...r, revision: ctx.revision }));
    } catch (e) {
      if (e instanceof ViewRefused) return refusal({ code: e.code, what: `screenshot: ${e.message}`, recovery: e.recovery, sideEffects: "none", context: {} });
      return unavailable(`the picture could not be drawn: ${errorText(e)}`, "try again; in the app the viewport may be hidden or still starting: ask the user to show NuoCAD's window");
    }
  };
  const commands: readonly ViewCommand[] = [
    {
      id: "view.state",
      does: "your camera and the user's, the canvas sizes, the selection, the open sketch and dialog, the hidden bodies",
      run: async (_p, ctx, e) => {
        try {
          const state = await e.state(session(ctx));
          return { structured: state, text: renderCompact(state) };
        } catch (err) {
          return unavailable(`the view could not be read: ${errorText(err)}`, "try again");
        }
      },
    },
    { id: "view.render", does: "a picture, with the params screenshot takes", run: (p, ctx) => render(p, ctx) },
    { id: "view.apply", does: "turns a camera to a standard view (fitted) or to a camera (as screenshot takes it: eye and target, or angles) or a saved view (view.save), which is refused once what it was saved to show has changed: {view | camera | saved, stale?, target?, why?}", run: (p, ctx, e) => move("view.apply", p, ctx, e) },
    { id: "view.fit", does: "frames entities, or the whole design: {refs?: [a body's name, {step, role} of a face, edge or corner, {sketch: step id}, {plane: step id or name}, {axis: step id or name}, {construct_point: step id or name}], target?, why?}", run: (p, ctx, e) => move("view.fit", p, ctx, e) },
    { id: "view.home", does: "Home: the iso view, fitted: {target?, why?}", run: (p, ctx, e) => move("view.home", p, ctx, e) },
    {
      id: "view.pick",
      does: "what pixels of your last picture meet ({pixels: [[x, y]], frame?: \"model\" (default) | \"viewport\" for the user's view}) or world rays meet ({rays: [{origin, dir}]}): per pixel the body, face, edge or corner with its ref, the point, normal and depth, or null. through: true adds `under`, everything there and not only the first: per pixel the bodies nearest first, hidden ones too, each with its corners, edges and faces, those behind it included, as select.set takes them",
      run: async (p, ctx, e) => {
        const r = pickRequest(p, session(ctx));
        if ("structured" in r) return r;
        return guarded("view.pick", async () => {
          const a = await e.pick({ ...r, revision: ctx.revision });
          // The ref, not the index, when there is one (entityText says why).
          const named = (index: number, ref: Ref | undefined) => (ref ? refText(ref) : String(index));
          const lines = a.hits.map((h, i) => `${i}: ${h ? `${h.body}${h.face !== null ? ` face ${named(h.face, h.face_ref)}` : ""}${h.edge !== undefined ? `, edge ${named(h.edge, h.edge_ref)}` : ""}${h.vertex !== undefined ? `, corner ${named(h.vertex, h.vertex_ref)}` : ""} at [${h.point.map((v) => round(v)).join(", ")}]` : "nothing"}`);
          const under = (a.under ?? []).map((items, i) => `${i} under it: ${items.map((x) => (x.ref ? `${x.kind} ${itemRef(x.ref)}` : `${x.kind} ${x.label}`)).join(", ") || "nothing"}`);
          return { structured: a, text: [...lines, ...under].join("\n") };
        });
      },
    },
    {
      id: "view.highlight",
      does: "lights entities for the user in the agent's colour, with a short note beside them, until replaced, cleared or the user clicks: {refs: [as view.fit takes them], note?} or {clear: true}; the user's selection stays as it is",
      run: async (p, ctx, e) => {
        const extra = Object.keys(p).find((k) => !["refs", "note", "clear"].includes(k));
        if (extra !== undefined) return bad("view.highlight takes refs and note, or clear", `/params/${extra}`, p[extra]);
        if (p["clear"] !== undefined) {
          if (p["clear"] !== true || p["refs"] !== undefined || p["note"] !== undefined) return bad("clear is {clear: true} alone: it takes the marks away", "/params/clear", p["clear"]);
          return guarded("view.highlight", async () => ({ structured: await e.highlight(null, null), text: "Cleared." }));
        }
        const refs = p["refs"], note = p["note"] ?? null;
        if (!(Array.isArray(refs) && refs.length > 0 && refs.length <= 200)) return bad("refs is a list of 1 to 200 entities (as view.fit takes them), or give {clear: true} alone", "/params/refs", refs);
        if (note !== null && !(typeof note === "string" && note.length <= 200)) return bad("note is a short text shown beside the entities (at most 200 characters)", "/params/note", note);
        return guarded("view.highlight", async () => {
          const a = await e.highlight(refs, note as string | null, ctx.revision);
          return { structured: a, text: `Lit ${a.lit} for the user${a.shownIn ? ` (${a.shownIn})` : ""}${a.missing.length ? `; not found: ${a.missing.map((m) => JSON.stringify(m)).join(", ")}` : ""}.${a.replaying ? " The app plays a replay, and the refs were looked up in the step it shows: light them again when it has ended." : ""}` };
        });
      },
    },
    { id: "selection.get", does: "what the user has selected, each item with the reference a command takes (read takes it too)", run: (_p, _ctx, e) => selectionResult(e) },
    ...[...SELECT_RULES, ...SELECT_SETTINGS].map((id): ViewCommand => ({ id, does: SELECT_DOES[id], run: (p, ctx, e) => select(id, p, ctx, e) })),
  ];
  const ids = commands.map((c) => c.id);
  async function select(id: SelectRule | SelectSetting, p: Record<string, unknown>, ctx: ToolContext, e: ViewEndpoint): Promise<ToolResult> {
    if (!e.select) return unavailable(`${id}: the selection cannot be set here`, "ask the user to update and reload NuoCAD");
    const edges = async (body: string) => {
      const r = await ctx.read("inspect.edges", { body });
      if (!r.ok) throw new SelectRefused(r.error.what, "/params/body");
      return r.value.value as EdgesResult;
    };
    return guarded(id, async () => {
      const a = await e.select!(id, p, edges, ctx.revision);
      const { selected, ...rest } = a;
      const more = Object.keys(rest).length ? ` ${renderCompact(rest)}` : "";
      return { structured: a, text: `${selected === undefined ? "" : selected === 0 ? "Nothing is selected." : `Selected ${selected}.`}${more}`.trim() };
    }, p);
  }
  /** Runs `f`, turning a ViewRefused into its refusal and any other throw into Unavailable. */
  async function guarded(id: string, f: () => Promise<ToolResult>, params: unknown = null): Promise<ToolResult> {
    try {
      return await f();
    } catch (err) {
      if (err instanceof ViewRefused) return refusal({ code: err.code, what: `${id}: ${err.message}`, recovery: err.recovery, sideEffects: "none", context: {} });
      if (err instanceof SelectRefused) return bad(`${id}: ${err.message}`, err.pointer, params);
      return unavailable(`${id}: no answer: ${errorText(err)}`, "try again");
    }
  }
  /** view.apply {saved}: the saved view's camera as the design stands now (view.list), or why it is not to be trusted. */
  async function savedCamera(p: Record<string, unknown>, ctx: ToolContext): Promise<{ readonly camera: unknown; readonly said: string; readonly row: Record<string, unknown> } | ToolResult> {
    const { saved, stale } = p;
    if (typeof saved !== "string" || !saved) return bad("saved is a saved view's name (read view.list lists them)", "/params/saved", saved);
    if (p["view"] !== undefined || p["camera"] !== undefined) return bad("give saved, view or camera, one of them", "/params", p);
    if (stale !== undefined && stale !== "refuse" && stale !== "use") return bad('stale is "refuse" (the default) or "use", which looks from where the view was saved though what it showed has changed', "/params/stale", stale);
    const r = await ctx.read("view.list", { name: saved });
    if (!r.ok) return refusal({ ...r.error, context: { ...r.error.context, pointer: "/params/saved" } });
    const row = (r.value.value as ViewListResult).views[0]!, off = row.targets.filter((t) => t.status === "changed" || t.status === "missing");
    const why = off.length ? off.map((t) => `${t.label}: ${t.what ?? t.status}`).join("; ") : "what it shows has moved apart";
    if (row.status === "stale" && stale !== "use") return refusal({ code: "UnresolvedReference", what: `view.apply: the saved view "${saved}" no longer shows what it was saved to show: ${why}`, recovery: 'look at the targets in context, then save it anew (view.save with replace: true), or look from there all the same (stale: "use")', sideEffects: "none", context: { pointer: "/params/saved", saved_at_revision: row.saved_at_revision, targets: row.targets } });
    const said = row.status === "moved" ? "It went along with what it shows, which has moved since." : row.status === "stale" ? `It looks from where it was saved, though ${why}.` : row.status === "untied" ? "It was saved without a target, so nothing says whether it still shows the same." : "What it shows is as it was when it was saved.";
    return { camera: row.camera_now ?? row.camera, said, row: { name: saved, status: row.status, saved_at_revision: row.saved_at_revision } };
  }
  async function move(id: "view.apply" | "view.fit" | "view.home", p: Record<string, unknown>, ctx: ToolContext, e: ViewEndpoint): Promise<ToolResult> {
    if (id === "view.apply" && p["saved"] !== undefined) {
      const from = await savedCamera(p, ctx);
      if ("text" in from) return from;
      const { saved: _saved, stale: _stale, ...rest } = p;
      void _saved, void _stale;
      const r = await move(id, { ...rest, camera: from.camera }, ctx, e);
      return r.isError ? r : { ...r, structured: { ...(r.structured as Record<string, unknown>), saved: from.row }, text: `${r.text}\n${from.said}` };
    }
    const r = moveRequest(id, p, session(ctx));
    if ("structured" in r) return r;
    try {
      return moveResult(await e.move({ ...r, revision: ctx.revision }));
    } catch (err) {
      if (err instanceof ViewRefused) return refusal({ code: err.code, what: `${id}: ${err.message}`, recovery: err.recovery, sideEffects: "none", context: {} });
      return unavailable(`the view could not be moved: ${errorText(err)}`, "try again");
    }
  }
  return [
    defineTool({
      name: "screenshot",
      title: "Look at the design",
      description:
        "A picture of the design, returned as an image to look at or show the user. With no arguments: your own canvas from your own camera (at first the user's), 960 × 600. view turns your camera to a standard view fitted to the design (iso, front, top…) or fits it; camera sets it outright (degrees, mm). Your camera never moves the user's view. source \"viewport\" is exactly what the user sees now, sketch overlays included. labels: \"bodies\" writes each visible body's name on it and lists the bodies labelled and not seen. isolate, hide and opacity show some bodies alone, leave some out or fade them for this one picture (with view, isolate and hide frame what is left): the design and what the user sees stay as they are.",
      inputSchema: { type: "object", properties: SCREENSHOT_PROPERTIES, additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      handler: render,
    }),
    defineTool({
      name: "view",
      title: "The view",
      description: `View commands, by id with their params: ${commands.map((c) => `${c.id} (${c.does})`).join("; ")}. target "agent" (the default) moves your own camera, which screenshot draws from; target "user" moves the user's view, animated, to show the user your work (why: a short phrase the app shows while it moves); never move it only to look.`,
      inputSchema: {
        type: "object",
        properties: { id: { type: "string", enum: ids, description: "The view command" }, params: { type: "object", description: "Its params (view.render: as screenshot takes them)" } },
        required: ["id"],
        additionalProperties: false,
      },
      // Not read-only: view.apply, view.fit and view.home move the user's camera when asked to (target: "user").
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      handler: async (args, ctx) => {
        const params = args["params"] ?? {};
        if (!isRecord(params)) return bad("params is an object", "/params", params);
        const c = commands.find((x) => x.id === args["id"]);
        if (!c) return bad(`id is one of ${ids.join(", ")}`, "/id", args["id"]);
        if (c.id === "view.render") return c.run(params, ctx, endpoint as ViewEndpoint);
        if (!endpoint) return noTab();
        return c.run(params, ctx, endpoint);
      },
    }),
    ...appTools(endpoint),
  ];
}

/** show_design's params checked: a standard view to open with, and entities to frame. */
function showRequest(args: Record<string, unknown>): { view: ViewName | null; refs: unknown[] | null } | ToolResult {
  const extra = Object.keys(args).find((k) => k !== "view" && k !== "refs");
  if (extra !== undefined) return bad(`${SHOW_TOOL} takes view and refs`, `/${extra}`, args[extra]);
  const view = args["view"];
  if (view !== undefined && !(VIEW_NAMES as readonly unknown[]).includes(view)) return bad(`view must be one of ${VIEW_NAMES.join(", ")}`, "/view", view);
  const refs = args["refs"];
  if (refs !== undefined && !(Array.isArray(refs) && refs.length > 0 && refs.length <= 200)) return bad("refs is a list of 1 to 200 entities to frame (as view.fit takes them)", "/refs", refs);
  return { view: (view as ViewName | undefined) ?? null, refs: (refs as unknown[] | undefined) ?? null };
}

/** The live 3D view's tools (step V11): `show_design`, which the model calls and a client with MCP Apps draws the view
 *  below, and `design_scene`, which only the view calls (its meshes would fill a model's context for nothing). Both are
 *  read-only, so a host runs the view's calls without asking. */
function appTools(endpoint: ViewEndpoint | null): Tool[] {
  const none = () => unavailable("there is no live 3D view here: no view of the design is reachable", "take a screenshot instead, or ask the user to open NuoCAD and turn on Agent access");
  return [
    defineTool({
      name: SHOW_TOOL,
      title: "Show the design in 3D",
      description:
        "Show the user the design as a live, interactive 3D view in the chat (clients that show MCP Apps draw it below this call; others show only this reply's text). The view follows every change to the design, shows what view.highlight lights with its note, and lets the user turn it, toggle bodies, and click bodies, faces, edges, corners and sketch curves, whose refs reach you with the user's next message. view: the standard view it opens with (default iso); refs: entities to frame (as view.fit takes them). It never moves the user's view in the app, and is no way for you to look: take a screenshot for that.",
      inputSchema: {
        type: "object",
        properties: {
          view: { type: "string", enum: [...VIEW_NAMES], description: "The standard view it opens with (default iso)" },
          refs: { type: "array", minItems: 1, maxItems: 200, description: "Entities to frame: a body's name, {step, role} of a face, edge or corner, {sketch: step id}, {plane: step id or name}, or a construction axis or point ({axis} or {construct_point}: step id or name)" },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: uiMeta({ resourceUri: VIEWER_URI }),
      handler: async (args, ctx) => {
        if (!endpoint?.scene) return none();
        const r = showRequest(args);
        if ("structured" in r) return r;
        const st = await ctx.state();
        if (!st.ok) return refusal(st.error);
        const bodies = st.value.bodies.map((b) => b.name);
        // What the view does not show or cannot frame, found as the view finds it, so the agent does not take it for shown.
        const { scene, revision: shows, replaying, ...at } = await endpoint.scene(null, st.value.revision);
        // An app that is behind, or plays a replay (of another file, maybe), shows another design: that one says nothing of
        // what this one lacks.
        const behind = replaying === true || shows < st.value.revision;
        const omitted = behind ? [] : (scene?.omitted ?? []);
        const missing = scene && !behind ? (r.refs ?? []).filter((ref) => !resolveInScene(ref, scene, st.value.steps).length) : [];
        // The open app's design is its user's to save: the view says it there, this reply does not.
        const unsaved = at.where === "headless" && at.unsaved === true;
        const structured = { viewer: VIEWER_URI, revision: st.value.revision, bodies, view: r.view ?? "iso", ...(r.refs ? { refs: r.refs } : {}), ...(behind ? { shows_revision: shows } : {}), ...(omitted.length ? { omitted } : {}), ...(missing.length ? { missing } : {}), ...(unsaved ? { unsaved } : {}) };
        const text = [
          `A live 3D view of the design (revision ${st.value.revision}, ${bodies.length} ${bodies.length === 1 ? "body" : "bodies"}${bodies.length ? `: ${bodies.slice(0, 12).join(", ")}${bodies.length > 12 ? ", …" : ""}` : ""}) is shown to the user below this call where the client shows MCP Apps. It follows the design as it changes and shows view.highlight's marks; what the user clicks in it reaches you with their next message.`,
          ...(behind ? [`The app ${replaying ? "plays a replay" : `shows revision ${shows}, an earlier one,`} now, and so does the view until the app shows the latest.`] : []),
          ...(omitted.length ? [`Left out, since they are too large for the view: ${omitted.join(", ")}. A screenshot shows them.`] : []),
          ...(missing.length ? [`Not framed, since the view shows nothing by these refs: ${missing.map((m) => JSON.stringify(m)).join(", ")}.`] : []),
          ...(unsaved ? ["The design has changes no file holds, and the view says \"not saved\": they are gone when the session ends."] : []),
          "A client without MCP Apps shows only this text: take a screenshot to see the design, and describe it to the user.",
        ].join("\n");
        return { structured, text };
      },
    }),
    defineTool({
      name: SCENE_TOOL,
      title: "The 3D view's scene",
      description: `For the live 3D view of show_design alone. Do not call it: its answer is meshes, megabytes of them, and nothing you can read; use get_state or screenshot. The design as the view draws it, and what the agent lit. since: the key of the scene the view holds; while it holds, the answer leaves the scene out.`,
      inputSchema: { type: "object", properties: { since: { type: "string", maxLength: 512, description: "The key of the scene the view holds" } }, additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: uiMeta({ resourceUri: VIEWER_URI, visibility: ["app"] }),
      handler: async (args) => {
        if (!endpoint?.scene) return none();
        const since = args["since"] ?? null;
        if (since !== null && !(typeof since === "string" && since.length <= 512)) return bad("since is the key a scene answer gave", "/since", since);
        try {
          const a = await endpoint.scene(since as string | null);
          const n = a.scene?.bodies.length;
          return { structured: a, text: `Scene ${a.key}${a.scene ? `: ${n} ${n === 1 ? "body" : "bodies"}` : ": unchanged"}${a.marks ? `; ${a.marks.found.length} lit` : ""}.` };
        } catch (err) {
          return unavailable(`the scene could not be read: ${errorText(err)}`, "try again");
        }
      },
    }),
  ];
}
