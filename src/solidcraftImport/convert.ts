// A solidcraft design as a NuoCAD design (docs/plans/2026-12-28-solidcraft-files.md): its parameters, components and
// features become NuoCAD steps one by one, so the design keeps its history and can be edited. What NuoCAD cannot build
// yet is left out and reported, and so is whatever comes out different.

import { framePoint } from "../geom/frame.js";
import { IDENTITY_MAT, invertRigid, mulMat } from "../geom/placement.js";
import type { Frame, Vec3 } from "../geom/types.js";
import { dot, sub } from "../geom/vec3.js";
import { crashOf, restartsOf } from "../kernel/restarts.js";
import type { Kernel } from "../kernel/kernel.js";
import type { Vec2 } from "../kernel/types.js";
import { builtDesign, type DesignOps } from "../ops/cadops.js";
import { unitInfo } from "../ops/expr.js";
import { usableId, type InsertedConstraint, type InsertedCurve, type InsertedPoint } from "../sketch/insertGeometry.js";
import type { SketchCurve, SketchModel } from "../sketch/model.js";
import { Context, frameFrom, LeftOut, SolverGone, TooLarge, matrixOf, nameOf, planeOfFrame, ROOT, sameFrame, vec3 } from "./context.js";
import { CONVERTERS, separatePieces } from "./features.js";
import { errorText } from "../util/error.js";
import { isObject, objects, SOLIDCRAFT_FORMAT, strings, text, type Json, type SolidcraftFile } from "./file.js";
import { isSet, unreadNote } from "./reads.js";
import { drawnSketch, type DrawnSketch, type SketchSource } from "./sketch.js";

/** What became of a solidcraft design. */
export interface SolidcraftReport {
  /** The file's document format (solidcraft/<n>). */
  readonly format: number;
  /** The design's name in the file. */
  readonly name: string;
  /** How many features the file holds, and how many of them NuoCAD built. */
  readonly features: number;
  readonly converted: number;
  /** The features, parameters and other parts that are not in the design, each with the reason. */
  readonly left_out: readonly { readonly feature: string; readonly type: string; readonly why: string }[];
  /** What is there but not as solidcraft has it. */
  readonly changed: readonly { readonly feature: string; readonly what: string }[];
}

/** Runs `make`, or reports why it could not. */
type Part = (feature: string, type: string, make: () => void) => boolean;

type LeftOutEntry = SolidcraftReport["left_out"][number];

/** How far a drawn point may end from where upstream had it before the report says so (mm). */
const DRIFT = 1e-3;
/** How near a projected point or curve must lie to upstream's to be the same one (mm). */
const SAME = 1e-3;
/** Degrees in a radian: solidcraft keeps a canvas's angle in radians, canvas.insert takes degrees. */
const DEG = 180 / Math.PI;

/** How long to wait for a sketch solver that crashed to be there again (ms), and how often to look. */
const SOLVER_WAIT = 25, SOLVER_LOOKS = 200;

/** How often in a row the kernel may crash on what is converted already before the conversion goes on without it. */
const KERNEL_LOOKS = 20;
/** Why what comes after a crash that the kernel did not get over is not in the design. */
const KERNEL_GONE = "OpenCascade crashed before it, and the design could not be built again";

/** How often a long conversion says how far it is (ms). */
const TELL_EVERY = 500;

/** Builds the design of `file` on `ops`, a new empty document. Waits only where the solver did not take a sketch.
 *  `progress` hears of a long conversion now and then: how many of the file's features are done. */
export async function convertSolidcraft(file: SolidcraftFile, ops: DesignOps, kernel: Kernel, progress?: (done: number, features: number) => void): Promise<SolidcraftReport> {
  const c = new Context(file, ops, kernel);
  const leftOut: LeftOutEntry[] = [];
  const leave = (feature: string, type: string, why: string) => void leftOut.push({ feature, type, why });

  const reasonOf = (e: unknown): string => (e instanceof LeftOut || e instanceof SolverGone ? e.message : `it could not be read (${errorText(e)})`);

  const kernelGone = (): boolean => crashOf(kernel) !== null || ops.outdated;
  /** It did not come back: what is left is not converted, as it would be built on a design that is not there. */
  let givenUp = false;
  /** Starts the kernel again where it crashed, and builds what is converted so far on it anew; false when that fails. */
  const kernelBack = async (): Promise<boolean> => {
    for (let look = 0; kernelGone(); look++) {
      if (givenUp || look === KERNEL_LOOKS) return !(givenUp = true);
      try {
        await restartsOf(kernel)?.restart();
      } catch {
        return !(givenUp = true);
      }
      try {
        if (ops.outdated) ops.rebuild();
      } catch {
        // Still the bodies of before (DesignOps.outdated): tried again, up to the limit.
      }
    }
    return true;
  };

  /** Converts a feature. One that crashes the kernel is tried once more on a new one. Where the solver does not take its sketch, once more without what would have to be solved; and as
   *  often as it takes while the solver only starts again after a crash. */
  const feature = async (x: Json, type: string, convert: (c: Context, x: Json) => void): Promise<boolean> => {
    const mark = c.mark;
    let kernelCrashed = false;
    for (let look = 0; look < SOLVER_LOOKS; look++) {
      if (!(await kernelBack())) {
        leave(nameOf(x), type, KERNEL_GONE);
        return false;
      }
      const crashes = ops.solverCrashes;
      let took: string | null;
      try {
        convert(c, x);
        separatePieces(c, x);
        if (kernelGone()) throw new LeftOut("OpenCascade crashed on it");
        for (const u of c.reads.unread(x)) c.note(unreadNote(u));
        return true;
      } catch (e) {
        if (kernelGone()) {
          if (await kernelBack()) c.backTo(mark);
          if (!kernelGone() && !kernelCrashed) {
            kernelCrashed = true;
            continue;
          }
          leave(nameOf(x), type, "OpenCascade crashed on it");
          return false;
        }
        if (!(e instanceof SolverGone)) {
          leave(nameOf(x), type, reasonOf(e));
          return false;
        }
        took = e instanceof TooLarge ? "it is too large for NuoCAD's sketch solver" : ops.solverCrashes > crashes ? "NuoCAD's sketch solver crashed on it" : null;
      }
      if (!(await takeBack(mark))) break;
      if (took === null) continue;
      const had = c.unsolved.get(x);
      if (had !== undefined) {
        leave(nameOf(x), type, `${had}; without its constraints it crashed the solver`);
        return false;
      }
      c.unsolved.set(x, took);
    }
    leave(nameOf(x), type, "NuoCAD's sketch solver crashed and did not start again");
    return false;
  };

  /** Takes back what a feature made, once the solver had a moment to start again; false when it does not. */
  const takeBack = async (mark: number): Promise<boolean> => {
    for (let look = 0; look < SOLVER_LOOKS; look++) {
      await new Promise((r) => setTimeout(r, SOLVER_WAIT));
      try {
        c.backTo(mark);
        return true;
      } catch (e) {
        if (!(e instanceof SolverGone)) throw e;
      }
    }
    return false;
  };

  /** Runs `make`, or reports why it could not: what a damaged or unforeseen file brings up costs this part only. */
  const part: Part = (feature, type, make) => {
    try {
      make();
      return true;
    } catch (e) {
      leave(feature, type, reasonOf(e));
      return false;
    }
  };

  addParameters(c, part);
  addComponents(c, part);

  const marker = typeof file.document["marker"] === "number" ? file.document["marker"] : Infinity;
  let converted = 0, told = Date.now();
  const raw = file.document["features"], broken = Array.isArray(raw) ? raw.length - c.features.length : 0;
  if (broken) leave(broken === 1 ? "A feature" : `${broken} features`, "unknown", "the file is damaged there");
  for (const [i, x] of c.features.entries()) {
    const type = text(x["type"]) ?? "unknown";
    c.current = x;
    if (progress && Date.now() - told > TELL_EVERY) {
      told = Date.now();
      progress(i, c.features.length);
    }
    const convert = type === "sketch" ? convertSketch : CONVERTERS[type];
    // Before anything is made: what it makes is kept, and taken back, by its number.
    if (x["id"] !== null && typeof x["id"] === "object") leave(nameOf(x), type, "the file is damaged there");
    else if (i >= marker) leave(nameOf(x), type, "it is rolled back in solidcraft: the design stands before it");
    else if (x["suppressed"] === true) leave(nameOf(x), type, "it is suppressed in solidcraft");
    else if (!Object.hasOwn(CONVERTERS, type) && type !== "sketch") leave(nameOf(x), type, BUILT_NOT_READ.has(type) ? "NuoCAD can build it, but does not read it from a solidcraft design yet" : `NuoCAD has no ${type.replaceAll("_", " ")} yet`);
    else if (await feature(x, type, convert!)) {
      converted++;
      if (typeof x["component"] === "number" && !c.components.has(x["component"])) c.note("its component is not in the design: it stands in the design itself, unplaced");
    }
    else if (typeof x["id"] === "number" && c.steps.get(x["id"])?.length) c.note("only a part of it was built", x);
  }

  c.current = {};
  const notMade: Part = (feature, type) => (leave(feature, type, KERNEL_GONE), false);
  for (const add of [moveBodies, addPlacements, addLooks, addCanvases]) {
    const how = (await kernelBack()) ? part : notMade;
    part("Where the bodies stand and how they look", "unknown", () => add(c, how));
  }
  await kernelBack();
  leaveTheRest(c, leave);
  if (file.format > SOLIDCRAFT_FORMAT) c.note(`the file is of format ${file.format}, newer than the ${SOLIDCRAFT_FORMAT} NuoCAD was written for: check the design against solidcraft`, { name: "The file" });
  checkBodies(c);
  c.letGoOfAssets();
  ops.setActiveComponent(ROOT);
  return { format: file.format, name: text(file.document["name"]) ?? "Untitled", features: c.features.length + broken, converted, left_out: leftOut, changed: c.changed };
}

/** The design's own parameters, those that read others after them. */
function addParameters(c: Context, part: Part): void {
  const add = (p: Json): void => {
    const comment = text(p["comment"]);
    c.run("parameters.add", { name: p["name"], ...inNuocadsUnit(c, p), ...(comment !== undefined ? { comment } : {}) });
  };
  let waiting = objects(c.document["params"]).filter((p) => p["model"] !== true && text(p["name"]) !== undefined);
  const texts = objects(c.document["text_params"]);
  for (let before = Infinity; waiting.length && waiting.length < before; ) {
    before = waiting.length;
    waiting = waiting.filter((p) => {
      try {
        add(p);
        return false;
      } catch (e) {
        if (e instanceof LeftOut || e instanceof SolverGone) return true;
        throw e;
      }
    });
  }
  for (const p of waiting) part(String(p["name"]), "parameter", () => add(p));
  for (const t of texts) part(String(t["name"]), "parameter", () => void c.run("parameters.add", { name: t["name"], expression: String(t["text"] ?? ""), unit: "text" }));
}

/** A parameter's expression and unit: NuoCAD keeps lengths in mm and angles in degrees, and reads the numbers in an
 *  expression so. */
function inNuocadsUnit(c: Context, p: Json): { expression: string; unit?: string } {
  const e = c.expr(p["expr"], "plain"), unit = text(p["unit"])?.trim();
  if (unit === undefined) return { expression: String(e), ...(typeof p["unit"] === "string" ? { unit: p["unit"] } : {}) };
  const kind = unitInfo(unit)?.kind, own = kind === "length" ? "mm" : kind === "angle" ? "deg" : unit;
  if (own === unit) return { expression: String(e), unit };
  if (typeof e === "number") return { expression: `${e} ${unit}`, unit: own };
  return { expression: String(c.readIn(e, unit, { name: p["name"] })), unit: own };
}

/** The occurrences of each component, in the file's order: the first is the one its component is made with. */
function occurrencesOf(c: Context, component: unknown): Json[] {
  return objects(c.document["occurrences"]).filter((o) => o["component"] === component);
}

function addComponents(c: Context, part: Part): void {
  let waiting = objects(c.document["components"]);
  for (let before = Infinity; waiting.length && waiting.length < before; ) {
    before = waiting.length;
    waiting = waiting.filter((k) => {
      const parent = c.components.get(Number(k["parent"] ?? 0));
      if (parent === undefined || typeof k["id"] !== "number") return true;
      const first = occurrencesOf(c, k["id"])[0], placed = first && matrixOf(first["transform"]);
      part(text(k["name"]) ?? "Component", "component", () => {
        const made = c.run("component.create", { ...(text(k["name"]) !== undefined ? { name: k["name"] } : {}), parent, activate: false, grounded: first?.["grounded"] === true, ...(placed ? { transform: placed } : {}) });
        c.components.set(k["id"] as number, made.feature);
        if (first && isSet(first["transform"]) && !placed) c.note("it is mirrored or scaled, which a placement in NuoCAD cannot be: it stands at its parent's origin", { name: text(k["name"]) ?? "Component" });
      });
      return false;
    });
  }
  // Below a component that is not there, or in one another.
  for (const k of waiting) {
    part(text(k["name"]) ?? "Component", "component", () => {
      throw new LeftOut("the component it lies in is not in the design");
    });
  }
}

/** Puts the bodies in other components than their feature's, as the file has them. component.move_bodies keeps a body
 *  where it stands in the design: one the file has elsewhere then is left out. */
function moveBodies(c: Context, part: Part): void {
  const groups = new Map<string, string[]>();
  const { first } = c.ops.displayPlacements(), at = (id: string) => first.get(id) ?? IDENTITY_MAT;
  for (const [body, to] of c.movedBodies()) {
    const from = builtDesign(c.ops).bodies.get(body)!.component;
    if (from === to) continue;
    const offset = c.offsetOf(body), kept = mulMat(invertRigid(at(to)), at(from));
    if (offset === null || (offset !== "no placement" && offset.every((v, k) => Math.abs(v - kept[k]!) <= 1e-6))) groups.set(to, [...(groups.get(to) ?? []), body]);
    else
      part(body, "component", () => {
        throw new LeftOut("its component is placed differently from the one it was made in, and the file has it stand elsewhere than it would here");
      });
  }
  for (const [component, bodies] of groups) part(bodies.join(", "), "component", () => void c.run("component.move_bodies", { bodies, component }));
}

/** Every placement of a component after its first. */
function addPlacements(c: Context, part: Part): void {
  for (const k of objects(c.document["components"])) {
    const component = typeof k["id"] === "number" ? c.components.get(k["id"]) : undefined;
    if (component === undefined) continue;
    for (const o of occurrencesOf(c, k["id"]).slice(1)) {
      part(text(o["name"]) ?? "Component", "occurrence", () => {
        const transform = matrixOf(o["transform"]);
        if (!transform) throw new LeftOut("it is mirrored or scaled, which a placement in NuoCAD cannot be");
        c.run("occurrence.copy", { component, parent: c.componentOf(o["parent"]), transform, ...(o["grounded"] === true ? { grounded: true } : {}) });
      });
    }
  }
}

function addLooks(c: Context, part: Part): void {
  const groups = new Map<string, { look: Json; bodies: string[] }>();
  const looks = isObject(c.document["appearances"]) ? c.document["appearances"] : {};
  for (const [name, look] of Object.entries(isObject(looks["bodies"]) ? looks["bodies"] : {})) {
    const body = c.findBody(name);
    if (body === undefined || !isObject(look)) continue;
    const key = JSON.stringify([look["name"], look["color"], look["opacity"]]);
    groups.set(key, { look, bodies: [...(groups.get(key)?.bodies ?? []), body] });
  }
  for (const { look, bodies } of groups.values()) {
    part(text(look["name"]) ?? "Look", "appearance", () => {
      const color = vec3(look["color"]);
      if (!color) return;
      c.run("appearance.assign", { bodies, color: `#${color.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`, ...(typeof look["opacity"] === "number" && look["opacity"] < 1 ? { opacity: look["opacity"] } : {}) });
    });
  }

  const materials = new Map<string, string[]>();
  for (const [name, material] of Object.entries(isObject(c.document["materials"]) ? c.document["materials"] : {})) {
    const body = c.findBody(name);
    if (body !== undefined && typeof material === "string") materials.set(material, [...(materials.get(material) ?? []), body]);
  }
  for (const m of objects(c.document["user_materials"])) {
    const name = text(m["name"]);
    if (name === undefined || !materials.has(name) || typeof m["density"] !== "number") continue;
    part(name, "material", () => void c.run("material.create", { name, density_g_cm3: m["density"] }));
  }
  for (const [material, bodies] of materials) part(material, "material", () => void c.run("material.assign", { material, bodies }));
  const names = c.document["massless_bodies"];
  const massless = (Array.isArray(names) ? names : []).flatMap((n) => (typeof n === "string" ? (c.findBody(n) ?? []) : []));
  if (massless.length) part("Bodies without mass", "material", () => void c.run("body.mass", { bodies: massless, include: false }));
  for (const [name, mass] of Object.entries(isObject(c.document["body_masses"]) ? c.document["body_masses"] : {})) {
    const body = c.findBody(name);
    // One a design leaves out weighs nothing, whatever mass it holds for it.
    if (body !== undefined && !massless.includes(body)) part(name, "material", () => void c.run("body.mass", { body, mass }));
  }

  const metadata = isObject(c.document["metadata"]) ? c.document["metadata"] : {};
  for (const key of PROPERTIES) {
    const value = text(metadata[key]);
    if (value !== undefined) part(key, "metadata", () => void c.run("document.metadata.set", { key, value }));
  }
  const others = Object.keys(metadata).filter((key) => !PROPERTIES.includes(key) && isSet(metadata[key]));
  if (others.length) c.note(`these properties of it are left out: ${others.slice(0, 5).join(", ")}${others.length > 5 ? "…" : ""}`, THE_DESIGN);
}
const PROPERTIES: readonly string[] = ["project", "part_number", "revision", "author", "organization", "description", "material", "finish", "license"];
/** What the report calls the design as a whole. */
const THE_DESIGN: Json = { name: "The design" };

/** Features NuoCAD has commands for (src/ops/bodySteps.ts) that no converter reads yet. */
const BUILT_NOT_READ: ReadonlySet<string> = new Set(["align", "scale", "split_face", "offset_face", "replace_face", "transform_face", "delete_face", "boundary_fill", "bounding_solid", "repair", "solid_sweep"]);

/** What a design holds beside its features that NuoCAD has no place for, and what the report says of it. */
const NO_PLACE: Readonly<Record<string, readonly [name: string, type: string, why: string]>> = {
  assembly: ["Joints", "assembly", "joints are not read from such a file yet: the components stand where it has them, and joint.create joins them"],
  drawings: ["Drawings", "drawing", "NuoCAD has no drawings yet"],
  configs: ["Configurations", "configuration", "NuoCAD has no configurations yet: the design is the one that was active"],
  links: ["Linked designs", "link", "they are as they were saved, and follow the files they came from no longer"],
  parts: ["Standard parts", "part", "they are plain bodies here, not made from their sizes again"],
  gears: ["Gears", "part", "they are plain bodies here, not made from their sizes again"],
  point_clouds: ["Point clouds", "point cloud", "NuoCAD has no point clouds yet"],
  cable_routes: ["Cable routes", "route", "NuoCAD has no cable routes yet"],
  welds: ["Welds", "weld", "NuoCAD has no welds yet"],
  weld_bodies: ["Welds", "weld", "NuoCAD has no welds yet"],
  notes: ["Notes", "note", "NuoCAD has no notes on the model yet"],
  bend_notes: ["Notes", "note", "NuoCAD has no notes on the model yet"],
  annotations: ["Annotations", "annotation", "NuoCAD has no annotations on the model yet"],
  design_notes: ["Design notes", "note", "they are left out"],
  named_views: ["Named views", "view", "they are left out"],
  home_view: ["Home view", "view", "it is left out"],
  view_frame: ["View directions", "view", "the design's own front and top are left out"],
  named_selections: ["Named selections", "selection", "they are left out"],
  saved_sections: ["Section analyses", "section", "they are left out"],
  browser_groups: ["Groups in the browser", "group", "they are left out"],
  timeline_groups: ["Groups in the timeline", "group", "they are left out"],
  user_parameter_groups: ["Parameter groups", "group", "they are left out: the parameters stand by themselves"],
  param_comments: ["Comments on dimensions", "parameter", "they are left out"],
  render: ["Render settings", "render", "they are left out"],
  plugin_data: ["Plugin data", "plugin", "it is left out"],
  plugin_screens: ["Plugin data", "plugin", "it is left out"],
  collision_shapes: ["Shapes for simulation", "simulation", "they are left out"],
  print_faces: ["Print faces", "print", "the faces that lie on the print bed are left out"],
};
/** What of a design is taken over elsewhere, or says nothing of the model. */
const NO_LOSS = new Set([
  "format", "format_pending", "name", "units", "metadata", "params", "text_params", "features", "marker", "components", "occurrences", "canvases", "materials", "user_materials", "massless_bodies", "body_masses", "appearances", "body_components", "visibility",
  "next_id", "next_component_color_index", "reserved_body_names", "deleted_feature_names", "first_box_picks", "pieces_named_before", "joins_saved_as_one", "certify_geometry", "kernel", "file_materials", "kept_faces", "body_offsets", "sheet", "plastic",
  "linked_bodies_left_out", "favorites", "plane_extents", "browser_order", "edgeless_bodies", "triangle_edge_bodies", "hidden_sketch_copies", "weld_standard", "weld_symbol_look", "weld_execution_class", "weld_sequence", "drawing_parts",
]);

/** Reports what the design holds that did not come over. */
function leaveTheRest(c: Context, leave: (feature: string, type: string, why: string) => void): void {
  const told = new Set<string>();
  for (const [key, v] of Object.entries(c.document)) {
    if (NO_LOSS.has(key) || !isSet(v)) continue;
    const known = Object.hasOwn(NO_PLACE, key) ? NO_PLACE[key]! : ([key.replaceAll("_", " "), "unknown", "NuoCAD does not know what this is"] as const);
    if (!told.has(known[0])) leave(...known);
    told.add(known[0]);
  }
  const looks = isObject(c.document["appearances"]) ? c.document["appearances"] : {};
  if (isSet(looks["faces"])) leave("Colours of single faces", "appearance", "they are left out: the bodies keep theirs");
  if (isSet(looks["components"])) leave("Colours of components", "appearance", "they are left out: the bodies keep theirs");
  const shown = isObject(c.document["visibility"]) ? c.document["visibility"] : {};
  if (["hidden_bodies", "hidden_occurrences", "disabled_occurrences"].some((key) => isSet(shown[key]))) c.note("what is hidden in solidcraft shows here", THE_DESIGN);
  const unit = text(c.document["units"])?.trim() ?? "mm";
  if (unit !== "mm") c.note(`it is in ${unit} in solidcraft, and shows in mm here`, THE_DESIGN);
}

function addCanvases(c: Context, part: Part): void {
  for (const k of objects(c.document["canvases"])) {
    const name = text(k["name"]) ?? "Canvas";
    part(name, "canvas", () => {
      // Its plane is in its component's coordinates.
      c.current = { name, component: k["component"] };
      const blob = text(k["image_blob"]), bytes = blob ? c.file.blob(blob) : { what: "its image is not in the file" };
      if ("what" in bytes) throw new LeftOut(bytes.what);
      const center = Array.isArray(k["center"]) ? { x: Number(k["center"][0]), y: Number(k["center"][1]) } : null;
      insertCanvas(c, k["plane"], { path: c.asset(bytes), ...(center ? { center } : {}), ...(typeof k["width"] === "number" ? { width: k["width"] } : {}), ...(typeof k["angle"] === "number" ? { angle: k["angle"] * DEG } : {}), ...(k["flip"] === true ? { flip: true } : {}), ...(typeof k["opacity"] === "number" ? { opacity: k["opacity"] } : {}), ...(text(k["name"]) ? { name: k["name"] } : {}) });
      if (typeof k["component"] === "number" && !c.components.has(k["component"])) c.note("its component is not in the design: it stands in the design itself, unplaced");
      if (typeof k["height"] === "number") c.note("it is stretched in solidcraft, and keeps its image's shape here");
      if (isSet(k["anchor"])) c.note("it stays where it was: it follows the points of its sketch no longer");
      if (k["visible"] === false) c.note("it is hidden in solidcraft, and shows here");
    });
  }
  c.current = {};
}

/** Puts an image on the plane `ref`, its axes as upstream has them: NuoCAD turns an image on XZ upright, which upstream does
 *  by the plane it saves, and may lay the axes on a face another way. */
function insertCanvas(c: Context, ref: unknown, params: Json): void {
  let frame = c.frameOf(ref);
  const type = isObject(ref) ? ref["type"] : undefined;
  if (type === "construction" && frame) {
    c.note("it stays at the place its construction plane has now: a canvas follows none");
    c.run("canvas.insert", { ...params, plane: planeOfFrame(frame) });
    return;
  }
  c.run("canvas.insert", { ...params, plane: c.plane(ref) });
  const at = c.ops.getState().canvases.at(-1)!.plane;
  if (!frame) return;
  // A face can have moved along its normal since the image was laid on it, and took the image along.
  const up = type === "face" && dot(at.normal, frame.normal) > 1 - 1e-9 ? dot(sub(at.origin, frame.origin), frame.normal) : 0;
  if (up) frame = { ...frame, origin: framePoint(frame, [0, 0, up]) };
  if (sameFrame(at, frame)) return;
  if (type === "face") c.note("it stays where it was, no longer on its face: NuoCAD lays the axes on this face another way");
  if (!c.undo()) throw new LeftOut("NuoCAD could not lay it as solidcraft does");
  c.run("canvas.insert", { ...params, plane: planeOfFrame(frame) });
}

/** Compares the bodies with those the file says the design has, where it does. */
function checkBodies(c: Context): void {
  const had = c.file.cache?.bodies;
  if (!had) return;
  const missing = [...new Set(had)].filter((n) => c.findBody(n) === undefined);
  const has = builtDesign(c.ops).bodies.size;
  if (missing.length) c.note(`${missing.length === 1 ? "one" : missing.length} of the ${had.length} bodies solidcraft shows ${missing.length === 1 ? "is" : "are"} not here: ${missing.slice(0, 5).map((n) => JSON.stringify(n)).join(", ")}${missing.length > 5 ? "…" : ""}`, THE_DESIGN);
  else if (has > had.length) c.note(`there are ${has} bodies where solidcraft shows ${had.length}`, THE_DESIGN);
}

// Sketches.

function convertSketch(c: Context, x: Json): void {
  const sketch = isObject(x["sketch"]) ? c.reads.raw(x["sketch"]) : {};
  const drawn = drawnSketch(sketch);
  const step = createSketch(c, x);
  try {
    drawSketch(c, x, step, sketch, drawn);
  } catch (e) {
    if (!(e instanceof SolverGone)) closeSketch(c, step);
    throw e;
  }
}

/** Whatever happened to its drawing, the sketch is not left open: nothing else could be built then. */
function closeSketch(c: Context, step: string): void {
  const open = () => builtDesign(c.ops).sketches.get(step)?.closed === false;
  if (open()) c.attempt("sketch.finish", { sketch: step });
  while (open() && c.undo());
  if (builtDesign(c.ops).sketches.has(step)) return;
  // Taken back whole: nothing later finds it.
  const id = Number(c.current["id"]), steps = c.steps.get(id) ?? [];
  c.sketches.delete(id);
  c.steps.set(id, steps.slice(0, Math.max(0, steps.indexOf(step))));
}

function drawSketch(c: Context, x: Json, step: string, sketch: Json, drawn: DrawnSketch): void {
  const state = () => builtDesign(c.ops).sketches.get(step)!;
  const frame = state().frame;
  const ids = new Map<string, string>([["origin", "origin"]]);
  // Known from here on, so that a sketch that fails halfway still serves what uses the part that was drawn.
  c.sketches.set(Number(x["id"]), { step, frame, ids });

  const used = usedIds(c, x, drawn);
  const kept: { points: InsertedPoint[]; curves: InsertedCurve[]; fixed: InsertedConstraint[] } = { points: [], curves: [], fixed: [] };
  for (const link of drawn.links) takeLink(c, step, link, ids, used, kept);

  // The rest in one go; an id a projection has taken gets another.
  const model = state().model;
  const taken = new Set([...model.points.map((p) => p.id), ...model.curves.map((k) => k.id)]);
  const claim = (id: string): string => {
    const base = id.replace(/[^A-Za-z0-9_.-]/g, "_").replace(/^(?=[^A-Za-z])/, "u").slice(0, 50);
    let mine = id;
    for (let n = 2; taken.has(mine) || !usableId(mine); n++) mine = n === 2 ? base : `${base}_${n - 1}`;
    taken.add(mine);
    ids.set(id, mine);
    return mine;
  };
  // A sketch the solver does not take is drawn where upstream had it, on points that do not move.
  const plain = c.unsolved.get(x);
  const points = [...kept.points, ...drawn.points].map((p) => ({ ...p, id: claim(p.id!), ...(plain ? { fixed: true } : {}) }));
  const named = (id: string): string => ids.get(id) ?? id;
  const curves = [...kept.curves, ...drawn.curves].map((k) => renamed(k, claim(k.id!), named));
  const constraints = [...kept.fixed, ...drawn.constraints].filter((k) => references(k).every((r) => ids.has(r) || r === "x" || r === "y")).map((k) => rename(k, named));
  if (points.length || curves.length || constraints.length) insert(c, step, points, curves, plain ? [] : constraints, ids);
  if (drawn.constraints.length + kept.fixed.length > constraints.length) c.note(`${drawn.constraints.length + kept.fixed.length - constraints.length} constraints on geometry that is not here are left out`);

  if (plain) c.note(`${plain}: its ${drawn.constraints.length} constraints and ${drawn.dimensions.length} dimensions are left out, and its points are fixed where they were`);
  else addDimensions(c, step, drawn, ids);
  addWires(c, step, objects(sketch["wires"]), ids);
  for (const n of drawn.notes) c.note(n);
  c.run("sketch.finish", { sketch: step });
  noteDrift(c, state().model, drawn, ids);
}

/** Opens the sketch on the plane upstream has it on. */
function createSketch(c: Context, x: Json): string {
  const ref = x["plane"], had = c.file.cache?.planes.get(Number(x["id"]));
  // Where upstream drew it: as it was last placed, else as the reference says.
  const frame = (had && frameFrom(had)) ?? c.frameOf(ref);
  let plane: string | Record<string, unknown>, flip: string | undefined;
  const flipped = isObject(ref) && ref["type"] === "flipped" ? ref : null, on = flipped ? flipped["base"] : ref;
  const beside = isObject(on) && on["type"] === "offset" ? offsetPlane(c, x, on) : null;
  try {
    plane = beside ?? c.plane(on);
    if (flipped) flip = flipped["about_y"] === true ? "y" : "x";
  } catch (e) {
    if (!(e instanceof LeftOut) || !frame) throw e;
    c.note(`its plane stays where it was: ${e.message}`);
    plane = planeOfFrame(frame);
  }
  const name = text(x["name"]);
  const follows = typeof plane === "string" ? !["XY", "XZ", "YZ"].includes(plane) : "face" in plane;
  if (frame && (follows || flip)) {
    const at = previewFrame(c, { plane, ...(flip ? { flip } : {}) });
    if (!at || !sameFrame(at, frame)) {
      c.note(typeof plane === "string" ? "its plane stays where it was: NuoCAD turns this construction plane's axes another way" : "its plane stays where it was: NuoCAD lays a sketch's axes on this face another way");
      plane = planeOfFrame(frame);
      flip = undefined;
      // The construction plane made for it serves nothing then.
      if (beside !== null && c.undo()) c.steps.delete(Number(x["id"]));
    }
  }
  const params = { plane, ...(flip ? { flip } : {}) };
  let r = c.attempt("sketch.create", { ...params, ...(name !== undefined ? { name } : {}) });
  if (typeof r === "string" && name !== undefined) r = c.attempt("sketch.create", params);
  if (typeof r === "string") throw new LeftOut(r);
  return r.feature;
}

/** A construction plane for a sketch at a distance from another plane, where that distance or that plane can change: what
 *  the sketch lies on follows them then. Null where it cannot be made, or nothing would change it. */
function offsetPlane(c: Context, x: Json, ref: Json): string | null {
  const base = isObject(ref["base"]) ? ref["base"] : {}, type = base["type"];
  if (type !== "face" && type !== "construction" && !(type === "origin" && c.varies(ref["distance"]))) return null;
  try {
    const plane = c.plane(base);
    if (typeof plane !== "string" && !("face" in plane)) return null;
    const params = { base: plane, offset: c.expr(ref["distance"]) }, name = `${nameOf(x)} plane`;
    const r = c.attempt("construct.plane.offset", { ...params, name });
    return (typeof r === "string" ? c.run("construct.plane.offset", params) : r).feature;
  } catch (e) {
    if (e instanceof LeftOut) return null;
    throw e;
  }
}

function previewFrame(c: Context, params: Record<string, unknown>): Frame | null {
  c.ops.setActiveComponent(c.component);
  const before = new Set(builtDesign(c.ops).sketches.keys());
  const r = c.ops.preview((meta) => c.ops.execute("sketch.create", params, meta));
  return r.ok ? (r.value.sketches.find((s) => !before.has(s.stepId))?.frame ?? null) : null;
}

/** The ids of linked geometry that something reads: the sketch's own curves, constraints and dimensions, and the profiles
 *  and paths of the features after it. */
function usedIds(c: Context, x: Json, drawn: DrawnSketch): Set<string> {
  const used = new Set<string>();
  for (const k of drawn.curves) for (const p of pointsOf(k)) used.add(p);
  for (const k of drawn.constraints) for (const r of references(k)) used.add(r);
  for (const d of drawn.dimensions) for (const r of strings(d.params["entities"])) used.add(r);
  const id = x["id"], linked = new Set(drawn.links.flatMap((l) => [...l.points, ...l.curves].map((e) => e.id!)));
  const visit = (v: unknown): void => {
    if (typeof v === "string") {
      if (linked.has(v)) used.add(v);
    } else if (Array.isArray(v)) v.forEach(visit);
    else if (isObject(v)) Object.values(v).forEach(visit);
  };
  for (const watched of c.features) {
    const f = c.reads.raw(watched);
    if (watched === x || f["type"] === "sketch") continue;
    if ([f["sketch"], f["path_sketch"]].includes(id) || objects(f["sections"]).some((s) => s["sketch"] === id)) for (const key of ["profiles", "curves", "path", "sections", "points", "axis", "line"]) visit(f[key]);
  }
  return used;
}

/** Projects what a link was made from and finds upstream's curves and points in what comes; what is not found, or cannot
 *  be projected, is drawn and held in place where something uses it. */
function takeLink(c: Context, step: string, link: SketchSource, ids: Map<string, string>, used: ReadonlySet<string>, kept: { points: InsertedPoint[]; curves: InsertedCurve[]; fixed: InsertedConstraint[] }): void {
  const wanted = [...link.points, ...link.curves].some((e) => used.has(e.id!));
  // The outline of the face a sketch lies on, which nothing took up: only there to draw against.
  if (link.outline && !wanted) return;
  let why = "";
  try {
    const refs = [linkRef(c, link)];
    const r = c.run(link.kind === "intersect" ? "sketch.intersect" : link.kind === "include" ? "sketch.include_3d" : "sketch.project", { refs, sketch: step, ...(link.outline ? { outline: true } : {}), ...(link.curves.length > 0 && link.curves.every((k) => k.construction) && link.kind === "project" ? { construction: true } : {}) });
    const model = builtDesign(c.ops).sketches.get(step)!.model, made = new Set([...(r.created?.points ?? []), ...(r.created?.curves ?? [])]);
    match(link, model, made, ids);
  } catch (e) {
    if (!(e instanceof LeftOut)) throw e;
    why = e.message;
  }
  const curves = link.curves.filter((k) => !ids.has(k.id!));
  // What a curve hangs on goes in with it.
  const needed = new Set(curves.flatMap((k) => pointsOf(k)));
  const points = link.points.filter((p) => !ids.has(p.id!) && (needed.has(p.id!) || !link.curves.length || used.has(p.id!)));
  if (!points.length && !curves.length) return;
  kept.points.push(...points);
  kept.curves.push(...curves);
  kept.fixed.push(...points.map((p): InsertedConstraint => ({ type: "fix", point: p.id! })));
  const what = link.kind === "text" ? "its text" : link.kind === "project" ? "projected geometry" : `geometry taken by ${link.kind}`;
  c.note(`${what} (${link.points.length} points, ${link.curves.length} curves) is drawn as it was and follows its source no longer${why ? `: ${why}` : ""}`);
}

function linkRef(c: Context, link: SketchSource): unknown {
  const s = link.source;
  switch (s["type"]) {
    case "face": return { face: c.face(s["at"], link.name, s["body"]) };
    case "edge": return { edge: c.edge(s["at"], link.name, s["body"]) };
    case "vertex": return { vertex: c.vertex(s["at"], s["body"]) };
    case "sketch_curve":
    case "curve": return { sketch: c.sketch(s["sketch"]).step, curve: c.sketchId(s["sketch"], s["curve"]) };
    case "sketch_point": return { sketch: c.sketch(s["sketch"]).step, point: c.sketchId(s["sketch"], s["point"]) };
    case "origin": return "origin";
    case "axis": return { axis: String(s["axis"] ?? s["name"]).toUpperCase() };
    case "plane": return { plane: String(s["name"] ?? s["plane"]).toUpperCase() };
    case "text": throw new LeftOut("NuoCAD keeps no text in a sketch, only its outlines");
    case "sketch_axis": throw new LeftOut("NuoCAD keeps no curve for a sketch's own axis");
  }
  throw new LeftOut(`NuoCAD has no projection of the kind ${JSON.stringify(s["type"])}`);
}

const dist = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Gives each of the link's points and curves the id of the one among `made` in the same place. */
function match(link: SketchSource, model: Readonly<SketchModel>, made: ReadonlySet<string>, ids: Map<string, string>): void {
  const at = new Map(link.points.map((p) => [p.id, p.at as Vec2]));
  const mine = model.points.filter((p) => made.has(p.id) || model.curves.some((k) => made.has(k.id) && pointsOfModel(k).includes(p.id)));
  const pos = new Map(model.points.map((p) => [p.id, p.pos]));
  const same = (a: string, b: string): boolean => {
    const p = at.get(a) ?? (a === "origin" ? ([0, 0] as Vec2) : undefined), q = pos.get(b);
    return p !== undefined && q !== undefined && dist(p, q) < SAME;
  };
  const free = new Set(model.curves.filter((k) => made.has(k.id)));
  for (const k of link.curves) {
    const hit = [...free].find((m) => {
      if (k.type === "line" && m.type === "line") return (same(k.start, m.start) && same(k.end, m.end)) || (same(k.start, m.end) && same(k.end, m.start));
      if (k.type === "circle" && m.type === "circle") return same(k.center, m.center) && Math.abs(k.radius - m.r) < SAME;
      // Both run counter-clockwise from start to end: with its ends the other way round it is the rest of the circle.
      if (k.type === "arc" && m.type === "arc") return same(k.center, m.center) && same(k.start, m.start) && same(k.end, m.end);
      return false;
    });
    if (!hit) continue;
    free.delete(hit);
    ids.set(k.id!, hit.id);
  }
  for (const p of link.points) {
    const hit = mine.find((q) => dist(q.pos, p.at as Vec2) < SAME);
    if (hit) ids.set(p.id!, hit.id);
  }
}

const pointsOf = (k: InsertedCurve): string[] => {
  switch (k.type) {
    case "line": return [k.start, k.end];
    case "circle": return [k.center];
    case "arc": return [k.center, k.start, k.end];
    case "ellipse": return [k.center, k.major];
    case "spline": return [...k.points, ...(k.handles ?? [])];
  }
};
const pointsOfModel = (k: SketchCurve): string[] => (k.type === "line" ? [k.start, k.end] : k.type === "circle" ? [k.center] : k.type === "arc" ? [k.center, k.start, k.end] : k.type === "spline" ? [...k.points, ...(k.handles ?? [])] : []);

function renamed(k: InsertedCurve, id: string, named: (id: string) => string): InsertedCurve {
  switch (k.type) {
    case "line": return { ...k, id, start: named(k.start), end: named(k.end) };
    case "circle": return { ...k, id, center: named(k.center) };
    case "arc": return { ...k, id, center: named(k.center), start: named(k.start), end: named(k.end) };
    case "ellipse": return { ...k, id, center: named(k.center), major: named(k.major) };
    case "spline": return { ...k, id, points: k.points.map(named), ...(k.handles ? { handles: k.handles.map(named) } : {}) };
  }
}

const REFERENCE_KEYS = ["a", "b", "point", "curve"] as const;
const references = (k: InsertedConstraint): string[] => REFERENCE_KEYS.flatMap((key) => (k[key] !== undefined ? [k[key] as string] : []));
const rename = (k: InsertedConstraint, named: (id: string) => string): InsertedConstraint => ({ ...k, ...Object.fromEntries(REFERENCE_KEYS.filter((key) => k[key] !== undefined).map((key) => [key, named(k[key] as string)])) });

/** Draws the points, curves and constraints; where NuoCAD refuses them together, one by one. */
function insert(c: Context, step: string, points: InsertedPoint[], curves: InsertedCurve[], constraints: InsertedConstraint[], ids: Map<string, string>): void {
  const all = c.attempt("sketch.insert_geometry", { points, curves, constraints, sketch: step });
  if (typeof all !== "string") return;
  const drawn = c.attempt("sketch.insert_geometry", { points, curves, sketch: step });
  const refused: string[] = [];
  if (typeof drawn === "string") {
    if (points.length) c.run("sketch.insert_geometry", { points, sketch: step });
    for (const k of curves) {
      const r = c.attempt("sketch.insert_geometry", { curves: [k], sketch: step });
      if (typeof r !== "string") continue;
      c.note(`a curve (${k.type}) could not be drawn: ${r}`);
      refused.push(k.id!);
    }
    for (const [from, to] of [...ids]) if (refused.includes(to)) ids.delete(from);
  }
  let lost = 0, why = "";
  for (const k of constraints) {
    if (references(k).some((r) => refused.includes(r))) lost++;
    else {
      const r = c.attempt("sketch.insert_geometry", { constraints: [k], sketch: step });
      if (typeof r === "string") {
        lost++;
        why ||= r;
      }
    }
  }
  if (lost) c.note(`${lost} constraint${lost === 1 ? "" : "s"} left out${why ? `: ${why}` : ""}`);
}

function addDimensions(c: Context, step: string, drawn: DrawnSketch, ids: ReadonlyMap<string, string>): void {
  let lost = 0, why = "";
  for (const d of drawn.dimensions) {
    const entities = strings(d.params["entities"]).map((e) => ids.get(e)), far = strings(d.params["far"]).map((e) => ids.get(e));
    if ([...entities, ...far].some((e) => e === undefined)) {
      lost++;
      why ||= "what it measures is not here";
      continue;
    }
    const params = { ...d.params, entities, ...(far.length ? { far } : {}), sketch: step };
    if (d.driven) {
      if (typeof c.attempt("sketch.dimension", { ...params, driven: true }) === "string") lost++;
      continue;
    }
    let value: unknown = Math.abs(d.value);
    if (d.signed) value = d.value;
    if (d.param !== undefined) {
      try {
        const e = c.parameter(d.param);
        value = !d.signed && c.num(e) < 0 ? c.negated(e) : e;
      } catch (e) {
        if (!(e instanceof LeftOut)) throw e;
        c.note(`dimension ${d.label} is the number ${d.value}: ${e.message}`);
      }
    }
    const r = c.attempt("sketch.dimension", { ...params, value, if_redundant: "driven" });
    if (typeof r === "string") {
      lost++;
      why ||= r;
    }
  }
  if (lost) c.note(`${lost} of its ${drawn.dimensions.length} dimensions left out${why ? `: ${why}` : ""}`);
}

/** The curves upstream draws in space. Their points are in the component's coordinates, NuoCAD's commands take the
 *  design's. */
function addWires(c: Context, step: string, wires: readonly Json[], ids: Map<string, string>): void {
  if (!wires.length) return;
  c.run("sketch.options", { sketch_3d: true, sketch: step });
  for (const w of wires) {
    const id = text(w["id"]) ?? "wire", list = (v: unknown) => (Array.isArray(v) ? v.map(vec3).filter((p): p is Vec3 => p !== null) : []);
    // `fit`: the points it was drawn through; `pts`: points along it, all there is of a projected one.
    const fit = list(w["fit"]), along = list(w["pts"]), arc = isObject(w["arc"]) || w["arc"] === true;
    const world = (p: Vec3) => (w["space"] === "component" ? c.toWorld(p) : p);
    const points = (fit.length > 1 ? fit : thinned(along, 60)).map(world);
    const command = points.length < 2 ? null : arc && points.length === 3 ? "sketch.arc3d" : w["control"] === true && points.length > 2 ? "sketch.spline3d.control_point" : points.length === 2 ? "sketch.line3d" : "sketch.spline3d";
    if (!command) {
      c.note(`3D curve ${id} could not be drawn`);
      continue;
    }
    if (fit.length < 2 && points.length > 2) c.note(`3D curve ${id} is a smooth curve through ${points.length} points of it`);
    if (text(w["link"]) !== undefined) c.note(`3D curve ${id} follows its source no longer`);
    const r = c.attempt(command, { sketch: step, ...(command === "sketch.arc3d" ? { start: points[0], through: points[1], end: points[2] } : { points }) });
    if (typeof r === "string") c.note(`3D curve ${id} could not be drawn: ${r}`);
    else if (r.created?.wires?.[0]) ids.set(id, r.created.wires[0]);
  }
}

/** At most `most` of the points, evenly picked, both ends among them. */
const thinned = (points: readonly Vec3[], most: number): Vec3[] => (points.length <= most ? [...points] : Array.from({ length: most }, (_, i) => points[Math.round((i * (points.length - 1)) / (most - 1))]!));

/** Says when solving moved the drawing off the place upstream had it. */
function noteDrift(c: Context, model: Readonly<SketchModel>, drawn: DrawnSketch, ids: ReadonlyMap<string, string>): void {
  const pos = new Map(model.points.map((p) => [p.id, p.pos]));
  let most = 0;
  for (const p of drawn.points) {
    const q = pos.get(ids.get(p.id) ?? "");
    if (q) most = Math.max(most, dist(q, p.at as Vec2));
  }
  if (most > DRIFT) c.note(`its drawing came out up to ${most.toFixed(3)} mm from where solidcraft has it`);
}
