// The UI's command model: solidcraft's registry (label, tab, panel, shortcut, icon, in registry order, which is
// toolbar order upstream) for the in-scope commands, and which of them NuoCAD's core implements yet. In local dev
// (SHOW_UNPORTED), unported commands stay visible as highlighted placeholders; in production builds they are omitted.

import registry from "./generated/commands.json";
import { OWN_COMMANDS } from "../ops/own-commands";
import { SHOW_UNPORTED, unported } from "./unported";

export interface Command {
  readonly id: string;
  readonly label: string;
  readonly tab: string;
  readonly panel: string;
  readonly shortcut: string | null;
  readonly icon: string;
}

/** Commands the registry at 54dafd85 moved off the panels this toolbar draws (SOLID and SKETCH as at e9b1a077): they
 *  keep their e9b1a077 place until stage 2 of docs/plans/2026-12-07-shell-redesign.md builds the ribbon from upstream's
 *  `SECTIONS` (workspace.rs:585), where they sit in SKETCH › REFERENCE. */
const OLD_PLACES: Readonly<Record<string, { readonly tab: string; readonly panel: string }>> = {
  "sketch.project": { tab: "SKETCH", panel: "CREATE" },
  "sketch.intersect": { tab: "SKETCH", panel: "CREATE" },
  "sketch.include_3d": { tab: "SKETCH", panel: "CREATE" },
};

/** NuoCAD's own commands (src/ops/own-commands.ts: no upstream id, so not in the generated list), each placed after the
 *  upstream command it names. */
function withOwn(commands: readonly Command[]): Command[] {
  const out = [...commands];
  for (const c of OWN_COMMANDS) {
    const at = out.findIndex((x) => x.id === c.after);
    out.splice(at < 0 ? out.length : at + 1, 0, { id: c.id, label: c.label, tab: c.tab, panel: c.panel, shortcut: null, icon: c.icon });
  }
  return out;
}

/** Commands the registry leaves placeless that NuoCAD's toolbar shows until the ribbon is built from upstream's
 *  `SECTIONS`: 3D Sketch sits by Create Sketch, as in upstream's MODEL › SKETCH section, and Compare Bodies in INSPECT, as
 *  in its INSPECT › CHECK section (workspace.rs at b01cd951). */
const NUOCAD_PLACES: Readonly<Record<string, { readonly tab: string; readonly panel: string }>> = {
  "sketch.create3d": { tab: "SOLID", panel: "CREATE" },
  "inspect.compare": { tab: "SOLID", panel: "INSPECT" },
  // Upstream lists it in the sketch's INSPECT, where no body is at hand.
  "inspect.center_of_mass": { tab: "SOLID", panel: "INSPECT" },
  // Upstream's POSITION panel holds it, which shows while parts stand off their places; Solve Joints has no button there,
  // as its joints move the parts after every edit.
  "component.capture_position": { tab: "SOLID", panel: "ASSEMBLE" },
  "joint.solve": { tab: "SOLID", panel: "ASSEMBLE" },
};

const PLACES = { ...OLD_PLACES, ...NUOCAD_PLACES };
export const COMMANDS: readonly Command[] = withOwn(registry.commands.map((c) => (PLACES[c.id] ? { ...c, ...PLACES[c.id] } : c)));
export const BY_ID: ReadonlyMap<string, Command> = new Map(COMMANDS.map((c) => [c.id, c]));

/** Commands the core implements (src/ops/cadops.ts KEYS) and the UI can start. */
export const IMPLEMENTED: ReadonlySet<string> = new Set([
  "select.all",
  "select.clear",
  "select.invert",
  "select.boundary",
  "select.edge_loop",
  "select.parallel_edges",
  "select.sharp_edges",
  "select.same_look",
  "select.mode",
  "select.filter",
  "select.dimensions_on_click",
  // Construction planes, axes and points: every construct.* command (src/ops/construct.ts).
  "construct.plane.offset",
  "construct.plane.at_angle",
  "construct.plane",
  "construct.axis",
  "construct.point",
  "construct.axis.through_cylinder",
  "construct.axis.normal_to_face",
  "construct.axis.two_planes",
  "construct.axis.two_points",
  "construct.axis.edge",
  "construct.point.vertex",
  "construct.point.two_edges",
  "construct.point.three_planes",
  "construct.point.center",
  "construct.point.edge_plane",
  "construct.point.along_path",
  "construct.point.average",
  "construct.plane.midplane",
  "construct.plane.two_edges",
  "construct.plane.axis_point",
  "construct.plane.three_points",
  "construct.plane.tangent",
  "construct.plane.along_path",
  "construct.plane.perpendicular",
  "construct.plane.square_to_line",
  "appearance.assign",
  "material.assign",
  // Upstream's command palette alone has these: here they open the Physical Material dialog, which does them.
  "material.create",
  "material.edit",
  "material.delete",
  "material.list",
  "material.inspect",
  "body.mass",
  "sketch.create",
  "sketch.create3d",
  "sketch.line",
  "sketch.rectangle.two_point",
  "sketch.circle.center",
  "sketch.arc.three_point",
  "sketch.arc.center_point",
  "sketch.rectangle.center",
  "sketch.rectangle.three_point",
  "sketch.circle.two_point",
  "sketch.circle.three_point",
  "sketch.polygon.inscribed",
  "sketch.polygon.circumscribed",
  "sketch.polygon.edge",
  "sketch.spline.fit_point",
  "sketch.spline.control_point",
  "sketch.ellipse",
  "sketch.slot.center_to_center",
  "sketch.slot.overall",
  "sketch.slot.center_point",
  "sketch.line.midpoint",
  "sketch.arc.tangent",
  "sketch.point",
  "sketch.dimension",
  "sketch.construction",
  "sketch.constraint.horizontal_vertical",
  "sketch.constraint.coincident",
  "sketch.constraint.tangent",
  "sketch.constraint.equal",
  "sketch.constraint.parallel",
  "sketch.constraint.perpendicular",
  "sketch.constraint.fix",
  "sketch.constraint.midpoint",
  "sketch.constraint.concentric",
  "sketch.constraint.collinear",
  "sketch.constraint.curvature",
  "sketch.constraint.symmetry",
  "sketch.constraint.polygon",
  "sketch.auto_constrain",
  "sketch.trim",
  "sketch.extend",
  "sketch.break",
  "sketch.fillet",
  "sketch.chamfer.equal_distance",
  "sketch.chamfer.two_distance",
  "sketch.chamfer.distance_angle",
  "sketch.rectangle.rounded",
  "sketch.mirror",
  "sketch.move",
  "sketch.project",
  "sketch.intersect",
  "sketch.include_3d",
  "sketch.redefine",
  "sketch.pattern.rectangular",
  "sketch.pattern.circular",
  "sketch.offset",
  "sketch.finish",
  "sketch.cancel",
  "sketch.edit",
  "solid.extrude",
  "solid.fillet",
  "solid.chamfer",
  "solid.combine",
  "solid.remove",
  "solid.move",
  "solid.mirror",
  "solid.pattern.rectangular",
  "solid.pattern.circular",
  "solid.emboss",
  "solid.engrave",
  "solid.pipe",
  "solid.sweep",
  "solid.coil",
  "solid.rib",
  "solid.web",
  "solid.box",
  "solid.cylinder",
  "solid.cone",
  "solid.sphere",
  "solid.torus",
  "solid.wedge",
  "solid.thread",
  "solid.shell",
  "solid.split_body",
  "solid.hole",
  "inspect.measure",
  "inspect.interference",
  "inspect.section",
  "inspect.compare",
  "inspect.compare_designs",
  "inspect.center_of_mass",
  "sketch.inspect",
  "sketch.toggle_driven",
  "sketch.toggle_diameter",
  "sketch.delete",
  "sketch.break_link",
  "sketch.export_dxf",
  "file.save_mesh",
  "file.export_step",
  "file.insert_step",
  "file.insert_mesh",
  "mesh.convert",
  "document.metadata",
  "document.metadata.set",
  "parameters.change",
  "sketch.insert_svg",
  "sketch.insert_dxf",
  "canvas.insert",
  "canvas.decal",
  "canvas.edit",
  "canvas.frame_sketch",
  "canvas.calibrate",
  "canvas.straighten",
  "canvas.delete",
  "canvas.to_sketch",
  "edit.undo",
  "edit.redo",
  "component.create",
  "component.activate",
  "component.activate.parent",
  "component.list",
  "component.rename",
  "component.delete",
  "component.from_bodies",
  "component.move_features",
  "component.move_bodies",
  "component.properties",
  // Occurrences (step A1): reached from the browser's Placements rows, the command line and the S box.
  "occurrence.copy",
  "occurrence.move",
  "occurrence.ground",
  "occurrence.reparent",
  "occurrence.properties",
  "component.paste_new",
  "component.mirror",
  // Joints between placed parts (src/ui/joints.ts, dialogs/joint.ts); occurrence.drag is a drag of a part in the view.
  "joint.create",
  "joint.rigid_group",
  "joint.delete",
  "joint.list",
  "joint.solve",
  "occurrence.drag",
  "component.unlock",
  "component.capture_position",
  // Linked STEP files (step A3a): File › Update Links…, the browser's context menu and the S box open the Update Links
  // dialog (src/ui/links.ts), which lists the links (component.links) with Relink… and Break Link on each row.
  "component.links",
  "component.update_links",
  "component.relink",
  "component.break_link",
]);

export function label(id: string): string {
  return BY_ID.get(id)?.label ?? id;
}

/** Tabs and panels of the DESIGN workspace (ui-egui workspace.rs:99, toolbar.rs:26). */
const ALL_SOLID_PANELS = ["CREATE", "MODIFY", "ASSEMBLE", "CONFIGURE", "CONSTRUCT", "INSPECT", "INSERT", "SELECT"] as const;
const ALL_SKETCH_PANELS = ["CREATE", "MODIFY", "PATTERN", "CONSTRAINTS", "INSPECT", "INSERT", "SELECT", "FINISH SKETCH"] as const;

/** The panels drawn for a tab: all upstream panels in local dev, or only panels with implemented commands in production. */
export function panelsFor(tab: "SOLID" | "SKETCH"): readonly string[] {
  const all = tab === "SKETCH" ? ALL_SKETCH_PANELS : ALL_SOLID_PANELS;
  // SELECT holds the selection mode and the filters, and no command of its own.
  return SHOW_UNPORTED ? all : all.filter((p) => p === "SELECT" || panelCommands(tab, p).length > 0);
}

/** Promoted buttons per panel (toolbar.rs:38-47, workspace.rs:109-124); explicit lists where upstream names them. */
const PROMOTED_COUNT: Record<string, number> = {
  "SOLID/CREATE": 4,
  "SKETCH/CONSTRAINTS": 6,
  "SKETCH/PATTERN": 3,
};
const PROMOTED_IDS: Record<string, readonly string[]> = {
  // The registry's first four: 3D Sketch (placed here by NUOCAD_PLACES) stays in the panel's menu.
  "SOLID/CREATE": ["sketch.create", "solid.extrude", "solid.revolve", "solid.sweep"],
  "SKETCH/CREATE": ["sketch.line", "sketch.rectangle.two_point", "sketch.circle.center", "sketch.arc.three_point", "sketch.slot.center_to_center", "sketch.polygon.inscribed", "sketch.spline.fit_point", "sketch.point"],
  // Upstream promotes Bill of Materials here too, outside the port scope.
  "SOLID/INSPECT": ["inspect.measure", "inspect.interference", "inspect.section"],
  "SOLID/CONFIGURE": ["parameters.change"],
  "SOLID/ASSEMBLE": ["joint.create", "joint.rigid_group", "joint.solve"],
  // As upstream's SECTIONS at 54dafd85 (workspace.rs:869-917, MODEL › MODIFY at :676): the registry's order would
  // promote commands NuoCAD has not ported ahead of these.
  "SOLID/MODIFY": ["solid.fillet", "solid.chamfer", "solid.shell", "solid.press_pull"],
  "SKETCH/MODIFY": ["sketch.trim", "sketch.offset", "sketch.fillet"],
  "SKETCH/INSPECT": ["sketch.inspect"],
  "SKETCH/FINISH SKETCH": ["sketch.finish", "sketch.cancel"],
};

// The registry is fixed, so each panel's lists are worked out once: the toolbar asks for them on every render, and it
// renders on every step of a window resize.
const PANEL_COMMANDS = new Map<string, readonly Command[]>();
const PROMOTED = new Map<string, readonly Command[]>();

/** Every in-scope command of a toolbar panel, in registry order. Parameters live in CONFIGURE upstream (toolbar.rs:861). */
export function panelCommands(tab: string, panel: string): readonly Command[] {
  const key = `${tab}/${panel}`;
  let all = PANEL_COMMANDS.get(key);
  if (!all) {
    const raw = tab === "SOLID" && panel === "CONFIGURE"
      ? ["parameters.change"].flatMap((id) => (BY_ID.has(id) ? [BY_ID.get(id)!] : []))
      : COMMANDS.filter((c) => c.tab === tab && c.panel === panel);
    all = SHOW_UNPORTED ? raw : raw.filter((c) => IMPLEMENTED.has(c.id));
    PANEL_COMMANDS.set(key, all);
  }
  return all;
}

/** The commands a panel shows as buttons when there is room, in their order. */
export function promoted(tab: string, panel: string): readonly Command[] {
  const key = `${tab}/${panel}`;
  let shown = PROMOTED.get(key);
  if (!shown) {
    const all = panelCommands(tab, panel);
    const ids = PROMOTED_IDS[key];
    const picked = ids ? ids.flatMap((id) => all.filter((c) => c.id === id)) : [];
    shown = picked.length > 0 || (ids && SHOW_UNPORTED) ? picked : all.slice(0, PROMOTED_COUNT[key] ?? 2);
    PROMOTED.set(key, shown);
  }
  return shown;
}

export const SOLID_PANELS: readonly string[] = panelsFor("SOLID");
export const SKETCH_PANELS: readonly string[] = panelsFor("SKETCH");

/** The S box's score (ui-egui shortcut_box.rs:63-130): prefix, word start, substring, letters in order. */
export function matchScore(text: string, query: string): number {
  const t = text.toLowerCase(), q = query.toLowerCase();
  if (!q) return 0;
  if (t.startsWith(q)) return 1000 - t.length;
  if (t.split(/[^a-z0-9]+/).some((w) => w.startsWith(q))) return 800;
  if (t.includes(q)) return 600;
  let at = -1, gaps = 0;
  for (const ch of q) {
    const i = t.indexOf(ch, at + 1);
    if (i < 0) return 0;
    if (at >= 0 && i > at + 1) gaps++;
    at = i;
  }
  return Math.max(10, 300 - 20 * gaps);
}

/** Written help for the ribbon tooltips (command_help.rs and en.json `help.<id>`, upstream #2758): two short sentences
 *  shown under the tool's name. */
export const COMMAND_HELP: Readonly<Record<string, string>> = {
  // en.json help.construct.* at 0b976da3.
  "construct.plane.offset": "Creates a construction plane parallel to a plane or flat face, at a distance or through a point. Use it to sketch at a set height above a face.",
  "construct.plane.at_angle": "Creates a tilted plane for sketching an angled bracket, for example. Pick a plane or planar face and a rotation axis. Without a base plane, pick an origin axis, construction axis, straight edge with an adjacent flat face along it, or 2D sketch line. Use axis direction only requires a base plane: it projects the axis onto that plane and pivots about a point on it (the plane origin by default).",
  "construct.plane": "Creates a construction plane with the method your picks call for: offset from a plane, through a point, between two planes, through lines or points, tangent to a curved face, or square to a path. Use it when you know the references and not the method.",
  "construct.axis": "Creates a construction axis with the method your picks call for: along an edge or line, through a hole or round face, where two planes meet, through two points, or square to a face through a point. Use it when you know the references and not the method.",
  "construct.point": "Creates a construction point with the method your picks call for: at a vertex, at the center of a circle or sphere, along an edge, where two lines or three planes meet, or where a line crosses a plane. Use it when you know the references and not the method.",
  "construct.axis.through_cylinder": "Creates a construction axis through the center of a cylinder, cone or torus face, or a circular edge. Use it to turn or pattern features around a round part.",
  "construct.axis.normal_to_face": "Creates a construction axis through a point, square to a face. Use it as an axis that stands straight out of a surface.",
  "construct.axis.two_planes": "Creates a construction axis where two planes or flat faces meet. Use it when the axis you need is the line between two faces.",
  "construct.axis.two_points": "Creates a construction axis through two points, vertices or sketch points. Use it for an axis that runs between two known positions.",
  "construct.axis.edge": "Creates a construction axis along a straight edge or sketch line. Use it as the axis for a revolve, a circular pattern or a joint.",
  "construct.point.vertex": "Creates a construction point on a vertex or sketch point. Use it as a reference that stays when the sketch or body around it is hidden.",
  "construct.point.two_edges": "Creates a construction point where two edges or lines meet, or come closest. Use it as a reference at a virtual corner.",
  "construct.point.three_planes": "Creates a construction point where three planes or flat faces meet. Use it as a corner reference, even where the model has no vertex.",
  "construct.point.center": "Creates a construction point at the center of a circular edge, sketch circle or arc, sphere or torus. Use it as a reference for holes, axes and joints.",
  "construct.point.edge_plane": "Creates a construction point where an edge or line passes through a plane or flat face. Use it to mark where a path crosses a plane.",
  "construct.point.along_path": "Creates a construction point at a position along an edge or curve. Use it as a reference partway along a path.",
  "construct.point.average": "Creates a construction point at the average of two or more points you pick; with two points that is the point halfway between them. The new point follows the points you picked when they move.",
  "construct.plane.midplane": "Creates a construction plane halfway between two planes or flat faces, or bisecting them where they meet at an angle. Use it as a symmetry plane for mirroring.",
  "construct.plane.two_edges": "Creates a construction plane through two straight edges or lines that lie in one plane. Use it for a plane across a part, such as through two opposite edges.",
  "construct.plane.axis_point": "Creates a construction plane containing an axis and a point off that axis. Pick an origin or construction axis, a straight edge or sketch line, then a vertex, sketch point or construction point. A point on the axis cannot define a unique plane.",
  "construct.plane.three_points": "Creates a construction plane through three points. Use it for a plane set by positions on the model, such as three corners.",
  "construct.plane.tangent": "Creates a construction plane that touches a curved face at a point: a cylinder, cone, sphere or torus, or the shaped face of a loft, sweep or patch. Use it to sketch on the side of a round or shaped part.",
  "construct.plane.along_path": "Creates a construction plane square to an edge or curve, at a position along it. Use it to sketch a profile for a sweep or a section of a path.",
  "construct.plane.perpendicular": "Creates a construction plane that holds a line or edge and stands square to a plane or face. Use it to sketch upright on a model along an edge.",
  "construct.plane.square_to_line": "Creates a construction plane through a picked point, square to a picked straight edge, sketch line or axis. Pick the line, then a vertex, sketch point or construction point; the point can lie on the line or off it. Use it to sketch at the end of an edge, or where a plane must sit square to a line at a picked point.",
  // Six more (upstream f11ad0ce, #4592); the tools are not ported yet, so they show with the disabled reason.
  // en.json help.parameters.change (upstream #2758).
  "parameters.change": "Opens the table of named values and expressions that drive the dimensions of the design. Use it to change a size in one place and let every feature that uses it follow.",
  // en.json help.material.assign and help.inspect.center_of_mass at 0b976da3bc24; upstream's says "at uniform density",
  // while the command weighs each body by its material's, as here.
  "material.assign": "Sets what the selected bodies are made of, such as steel, aluminum or ABS. Use it so that the mass and weight match the real part.",
  "inspect.center_of_mass": "Shows the mass and the center of mass of bodies, each on its own and all together, by the density of their materials. Use it to see what a design weighs and where it balances.",
  // en.json help.inspect.compare at b01cd951, with what lines the bodies up.
  "inspect.compare": "Compares two bodies and shows where one has material the other does not, with volume and deviation. Use it to check a changed or imported part against the original. The bodies are compared where they stand: line them up with Move/Copy first.",
  "inspect.compare_designs": "Compares two designs and lists the bodies that were added, removed or changed, with the steps that differ. Use it to see what an edit did since the last save or an earlier step, or how a file you were sent differs from yours.",
  "solid.combine": "Joins bodies, cuts them out of a target body, or keeps only the volume they share, and can keep the tool bodies. Use it to merge parts, to cut one shape with another or to find where two bodies overlap.",
  "solid.loft": "Blends a smooth solid between two or more sketch profiles, or from a profile to a point. Use it for transitions, funnels, handles and any shape that changes section along its length.",
  // Upstream says "bodies or features"; NuoCAD's Mirror takes bodies (features are not ported).
  "solid.mirror": "Makes a mirrored copy of the selected bodies across a plane, and can merge it with the original. Use it for symmetric parts, so that you model one half and get both.",
  "solid.pattern.circular": "Repeats the selected objects around an axis, for the count and total angle you set. Use it for bolt circles, spokes, fins and teeth.",
  "solid.pattern.rectangular": "Repeats the selected objects in one or two directions with the count and spacing you set. Use it for rows and grids of holes, ribs, pins or feet.",
  "solid.box": "Creates a box from a length, width and height, from a corner point or centered on a point. Use it for a quick block, a placeholder or a body to cut features into.",
  "solid.cylinder": "Creates a cylinder from a radius or diameter and a height, standing on a point along an axis. Use it for shafts, pins, bosses and round blanks.",
  "solid.cone": "Creates a cone from a base circle, a top circle and a height; a top of 0 ends it in a point. Use it for tips, funnels, tapered pins and countersunk shapes.",
  "solid.sphere": "Creates a sphere from a radius or diameter around a center point. Use it for balls, knobs and rounded ends.",
  "solid.torus": "Creates a ring from a major radius around its axis and a minor radius for its round section. Use it for O-rings, handles and round beads.",
  "solid.wedge": "Creates a box whose far side is drawn in to a smaller face or to an edge. Use it for ramps, door stops, tapered blocks and roof shapes.",
  "solid.coil": "Creates a helical body, such as a spring, from a diameter, turns, height or pitch and a round, square or triangular section, or a shape drawn in a sketch. Use it for springs, worms, coils and helical ridges.",
  "solid.rib": "Adds a thin wall along an open sketch curve, filled out to the next faces of the body. Use it to stiffen walls and corners, for example in molded or printed parts.",
  "solid.web": "Adds a thin wall along each open sketch curve, each filled out to the next faces of the body. Use it for a grid of supporting walls inside housings and trays.",
  "solid.thread": "Adds a screw thread to a cylindrical face, either as a cosmetic thread or cut into the body. Use it for bolts, threaded holes and printed screw parts.",
  "solid.sweep": "Drags a sketch profile along a path to make a solid. Use it for pipes, rails, handles and any part of constant section that follows a curve.",
  "solid.chamfer": "Cuts the selected edges with a flat bevel of the distance you set. Use it to break sharp edges or to ease the entry of a pin or screw.",
  // A getter: its last words come from the wording the build shows (unported.ts).
  get "solid.emboss"() { return `Raises sketch profiles, such as text or a logo, out of a face, or sinks them into it. Use it for lettering, labels and markings on flat faces ${unported().embossRoundFaces}.`; },
  "solid.engrave": "Cuts a groove along sketch curves with a V, ball or flat engraving bit. Use it for engraved lines, lettering, decorative grooves and V-carving on flat faces (round faces are not supported yet).",
  "solid.extrude": "Pushes a sketch profile into 3D along a distance, adding or removing material. Use it to turn a flat outline into a block, a boss or a pocket.",
  "solid.fillet": "Rounds the selected edges with a smooth circular blend of the radius you set. Use it to soften sharp edges for strength, comfort or looks.",
  "solid.hole": "Drills a round hole of the diameter you set at a chosen point on a face. Use it for screw clearances, pins and other simple round openings.",
  "solid.revolve": "Spins a sketch profile around an axis to make a round solid. Use it for shafts, knobs, bowls and any part that is round about a centre line.",
  "solid.split_body": "Cuts a body into separate bodies with a plane, the face of another body or sketch curves (a line, an arc, a spline or a chain of them). Use it to make parts that are printed, machined or colored on their own.",
  "solid.shell": "Hollows out a solid, leaving walls of the thickness you set, and can open the faces you pick. Use it for boxes, covers and other thin-walled parts.",
};

/** Commands for agents only, never offered in the UI (workspace.rs:583 AGENT_ONLY at 54dafd85): sketches solve on every
 *  edit, and the others have no place a person reaches them from. */
export const AGENT_ONLY: ReadonlySet<string> = new Set(["sketch.solve", "sketch.move3d", "surface.offset_curve", "view.toolbar_reset_all"]);

export function searchCommands(query: string, enabled: (id: string) => boolean, recent: readonly string[]): Command[] {
  const scored = COMMANDS.filter((c) => !AGENT_ONLY.has(c.id) && (SHOW_UNPORTED || IMPLEMENTED.has(c.id))).map((c) => {
    let s = query
      ? Math.max(matchScore(c.label, query), matchScore(c.id, query) * 0.9, matchScore(c.tab, query) / 3, matchScore(c.panel, query) / 3)
      : 0;
    if (query && s === 0) return { c, s: -1 };
    if (enabled(c.id)) s += 150;
    const r = recent.indexOf(c.id);
    if (r >= 0) s += query ? (2000 - r) / 20 : 2000 - r;
    return { c, s };
  }).filter((x) => x.s >= 0);
  scored.sort((a, b) => b.s - a.s || a.c.label.localeCompare(b.c.label));
  return scored.slice(0, 80).map((x) => x.c);
}
