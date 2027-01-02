// file.save_mesh (upstream crates/engine/src/cmd/file.rs save_mesh, chord_quality and named_bodies, and
// crates/io/src/lib.rs MeshQuality, at 0d753a903ace19a2d8c0ddee6f98d845df70b223, MIT OR Apache-2.0, taken under MIT; see
// NOTICE and ATTRIBUTION.md): the bodies as an STL or 3MF file, meshed from the print tessellation (step M4 of
// docs/plans/2026-11-18-extensions-mesh-assemblies.md). Its parameters, defaults and refusals are upstream's.
//
// Where NuoCAD differs:
// - The core writes no files, so it is a read (no log entry): the file comes back as `data` (base64 for binary, the text
//   for ASCII), which the app saves (File › Save as mesh…), as sketch.export_dxf does. A `path` is refused here; a host
//   that writes files takes it through its `file` tool (src/mcp/files.ts: nuocad-mcp writes the file inside its directory,
//   the format from the extension when none is given, and the solid's name from the file stem, as upstream). With no
//   path to name the file, `name` gives the solid's name (upstream: the path's file stem). A 3MF's model metadata
//   comes from the design properties, as upstream's (Title from the project, Designer, Description, LicenseTerms); `name`
//   is not written into a 3MF. NuoCAD's own (owner, 2026-12-20): the 3MF's CreationDate and ModificationDate, the UTC
//   dates of the log's first entry and of the entry the head is on, and each object's `partnumber`, its body's
//   component's part number (component.metadata.set), else the design's.
// - A 3MF carries the bodies' and faces' looks (appearance.*, extensions plan AP2) as upstream's does, and an imported
//   mesh's own materials, one colour each (NuoCAD's, decision 69); an STL carries none.
// - STL, 3MF (src/ops/threemf.ts), OBJ (src/ops/obj.ts) and GLB (src/ops/glb.ts): what upstream spreads over file.export,
//   file.export_stl, file.export_3mf and file.export_obj (docs/plans/2027-01-01-shared-agent-operations.md). Their
//   `objects`, `solids` and `lay_on_print_faces` are `objects`, `solids` and `lay_on`, which names the faces in the call
//   where upstream keeps one a body in the design. Not ported: 3MF with face tags (`3mf-tagged`) and the slicer hand-off.
// - `units` (NuoCAD's): STL names no unit, so the export says which it writes (docs/design.md, units are explicit on
//   export); upstream always writes mm. The unit goes in a binary STL's header text and in a 3MF's `<model unit>`.
// - `ascii: true` with 3MF is refused (upstream ignores `ascii` unless the format is STL).
// - Export is refused while a step does not build (docs/design.md, the failure table), and a body whose mesh is not
//   closed is refused (docs/plans/2026-12-07-surfaces.md), with upstream's warning as the reason; upstream writes it.
//   So is a body that is no closed solid at the 32-bit float precision the file is written in (src/ops/stl.ts
//   float32Loss: a body thinner than a float resolves that far from the origin flattens, or vanishes beside bodies that
//   are written); upstream leaves the collapsed triangles out without a word.
// - A 3MF's metadata texts (Title, Designer, Description, LicenseTerms) and object names are cleaned and escaped so they read back as written (src/ops/threemf.ts xmlText),
//   and `warnings` names each text that changed; upstream drops control characters without a word.
// - `ascii` is read whenever the format is STL; upstream's save_mesh reads it only with `format: stl` given (with no
//   path extension to go by, an absent format is STL here).

import { leavesOut } from "../rolledBack.js";
import { KernelFailure, type Body, type PrintTessellation } from "../../kernel/types.js";
import { isMeshBody } from "../../kernel/meshbody.js";
import { assetImages, meanLooks } from "../importedPaint.js";
import { ROOT_COMPONENT } from "../../log/document.js";
import { isIdentityMat } from "../../geom/placement.js";
import { uniqueBodyName } from "../bodyMotion.js";
import { boxOf, laidOn, placePrintMesh, shareRoom } from "../bed.js";
import { componentInstances, componentNameOf, placementLabel } from "../occurrences.js";
import { writeGlb } from "../glb.js";
import { writeObj } from "../obj.js";
import { exportGate } from "../exportGate.js";
import { unmetRow } from "../requirement-params.js";
import { badParams, fail, kernelFailed, ok, unresolvedReference, disabled } from "../errors.js";
import { defineCommand } from "../registry.js";
import { array, flag, integer, nullable, number, object, oneOf, optional, point3, string, text, type Infer, type Schema } from "../schema.js";
import { asciiWord, float32Loss, NOTHING_WRITTEN, STL_UNITS, stlAscii, stlAsciiSolids, stlBinary, toBase64, type StlUnit } from "../stl.js";
import { write3mf, type MeshLook, type MeshObject, type MeshPart } from "../threemf.js";
import { featureNamesOf } from "../replay.js";
import { designGivesLook, type BodyLooks } from "../appearance.js";
import type { PaintImages } from "../../view/paintTextures.js";
import { PART_NUMBER, textOf, threemfMetadata } from "../metadata.js";
import { partText } from "../partprops.js";
import { EXPORT_PATH, pathRefused } from "../exportPath.js";

const ID = "file.save_mesh";

/** A body as a 3MF object with its looks (extensions plan AP2; upstream io mesh_object): its own or its component's look,
 *  one entry for each face with a look of its own, in face order, and each triangle's entry by the face it lies on. */
function meshObject(name: string, mesh: PrintTessellation, looks: BodyLooks | undefined, body: Body, images: PaintImages): MeshObject {
  // An imported mesh its file painted, where the design gives it no look: each material as one colour (the mean of its
  // image), since a 3MF's base materials hold no images. Its print mesh is its own triangles, in their order.
  const painted = isMeshBody(body) && !designGivesLook(looks) ? meanLooks(body.mesh, images) : null;
  if (painted && painted.of.length === mesh.indices.length / 3) {
    if (painted.looks.length === 1) return { name, mesh, look: painted.looks[0]! };
    return { name, mesh, look: null, looks: painted.looks, triLooks: painted.of.map((k) => k + 1) };
  }
  if (!looks || (!looks.body && !looks.faces.size)) return { name, mesh };
  const look = (l: { color: string; opacity: number }): MeshLook => ({ color: l.color, opacity: l.opacity });
  const faceLooks: MeshLook[] = [];
  const triLooks = new Uint32Array(Math.floor(mesh.indices.length / 3));
  for (const [face, l] of [...looks.faces].sort((a, b) => a[0] - b[0])) {
    const range = mesh.faces[face];
    if (!range) continue;
    faceLooks.push(look(l));
    triLooks.fill(faceLooks.length, range.start / 3, (range.start + range.count) / 3);
  }
  return { name, mesh, look: looks.body ? look(looks.body) : null, ...(faceLooks.length ? { looks: faceLooks, triLooks } : {}) };
}

/** How closely the mesh follows curved faces (upstream MeshQuality): a share of each body's size (its box diagonal). */
export const MESH_QUALITIES = { standard: 2e-4, fine: 5e-5, finest: 1e-5 } as const;
export type MeshQuality = keyof typeof MESH_QUALITIES;
/** The finest and coarsest chord tolerance `chord` takes, in mm (upstream MIN_CHORD and MAX_CHORD); a quality's chord
 *  is never finer than MIN_CHORD either. */
export const MIN_CHORD = 1e-3;
export const MAX_CHORD = 1e3;

/** The chord tolerance in mm for a body whose box diagonal is `size` (upstream MeshQuality::chord). */
export function chordFor(quality: MeshQuality | { readonly chord: number }, size: number): number {
  const chord = typeof quality === "string" ? size * MESH_QUALITIES[quality] : Math.min(quality.chord, MAX_CHORD);
  return Math.max(chord, MIN_CHORD);
}

/** A string matched to one of `values` with ASCII case and surrounding spaces ignored (upstream reads the names so). */
function caseless<const V extends readonly string[]>(values: V, description: string): Schema<V[number]> {
  const base = oneOf(values, description);
  const expected = `one of ${values.join(", ")} (ASCII case ignored)`;
  return { ...base, check: (v, at) => (typeof v === "string" && values.includes(v.trim().toLowerCase()) ? null : { pointer: at, expected, got: v }) };
}

/** A number from `min` to `max` mm (the schema builder has no ranged number). */
function between(min: number, max: number, description: string): Schema<number> {
  const base = number(description);
  const expected = `a number of mm from ${min} to ${max}`;
  return {
    ...base,
    check: (v, at) => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? null : { pointer: at, expected, got: v }),
    json: () => ({ ...base.json(), minimum: min, maximum: max }),
  };
}

const UNITS = Object.keys(STL_UNITS) as StlUnit[];

const wordOf = (v: string | null | undefined): string | undefined => v?.trim().toLowerCase();

const params = object({
  path: optional(nullable(text(1000, EXPORT_PATH))),
  format: optional(nullable(caseless(["stl", "3mf", "obj", "glb"], "stl (the default), 3mf (bodies as objects with their colours and part numbers), obj (shapes alone, as text) or glb (shapes and colours, always in metres and with Y up, as glTF has it); null is the default"))),
  bodies: optional(nullable(array(text(), { max: 10_000 }, "the bodies to save, by name (default: every body); an STL holds them as one solid"))),
  objects: optional(nullable(caseless(["body", "component"], "3MF and GLB: body (default) writes one object per body; component writes the bodies of a placed component that has two or more as one object with those parts, which a slicer moves together"))),
  lay_on: optional(nullable(array(object({ step: text(200), role: text(4096), body: optional(text(200, "the body, where several have a face of that name")) }), { max: 10_000 }, "flat faces that are to lie on the print bed, as model.faces names them, one an object: the object is turned until the face looks down and lies at Z = 0, and stays over the same place. Default: everything as it stands in the design"))),
  ascii: optional(nullable(flag("STL only: true writes ASCII STL (default false: binary)"))),
  solids: optional(nullable(caseless(["body", "face"], "ASCII STL: body (default) writes one solid; face one named solid for each face, as flow meshers take their patches; `solids` in the answer says which is which"))),
  quality: optional(nullable(caseless(["standard", "fine", "finest"], "how closely the mesh follows curved faces: a chord tolerance of 2e-4, 5e-5 or 1e-5 of each body's size (its box diagonal), at least 0.001 mm; default standard"))),
  chord: optional(nullable(between(MIN_CHORD, MAX_CHORD, "instead of quality: the farthest a facet may stand off a curved face, in mm, the same for every body; coarser gives fewer triangles"))),
  units: optional(nullable(caseless(UNITS, "the unit one coordinate in the file is: mm (default; m in a GLB, which has no other), cm, m, in or ft; the coordinates are scaled to it; a 3MF names it (`<model unit>`), a binary STL's header text names it, since STL itself has no unit field"))),
  proceed: optional(nullable(flag("true: export although a requirement fails, conflicts or is unknown (ask the user first); without it such an export writes nothing and lists them (requirements_not_met)"))),
  name: optional(nullable(text(200, "the solid's name, as the file's stem would give it (ASCII STL: `solid <name>`, one ASCII word; binary STL: the header text; not written into a 3MF, whose Title, Designer, Description and LicenseTerms come from the design properties: document.metadata.set); default the one body's name, else \"design\""))),
});

const result = object({
  format: oneOf(["StlBinary", "StlAscii", "ThreeMf", "Obj", "Glb"], "the file's format, as upstream names it"),
  units: oneOf(UNITS, "the unit one coordinate in the file is"),
  name: string("the solid's name (STL: as written; 3MF: the name asked for, which the file does not hold)"),
  encoding: oneOf(["base64", "text"], "how `data` holds the file: base64 for binary STL, 3MF and GLB, the text itself for ASCII STL and OBJ"),
  data: string("the file"),
  bytes: integer("the file's size in bytes"),
  triangles: integer("how many triangles the file holds (one whose corners meet at 32-bit precision is left out)"),
  bodies: array(object({ name: text(), placement: optional(text(200, "the occurrence that places this copy of the body (`Bracket:2`), when its component stands in more than one place")), triangles: integer("its triangles in the print tessellation"), chord: number("the chord tolerance it was meshed at, mm"), box: object({ min: point3(), max: point3() }, "how it stands in the file, mm"), laid: optional(flag("true: turned with a face of `lay_on`")), object: optional(string("with `objects: component`: the object it is a part of")) })),
  solids: optional(array(object({ name: string(), body: string(), index: integer("the face's place in the body's order"), face: nullable(object({ step: string(), role: string() }), "null: it has no name of its own"), placement: optional(string()) }), {}, "with `solids: face`: the file's solids in order")),
  requirements_unmet: optional(array(unmetRow, {}, "with proceed: the requirements the file went out with unmet")),
  warnings: array(string("a text the file holds changed: control characters, lone surrogates and noncharacters written as U+FFFD, invisible ones left out (3MF only); or two objects stand in each other, or one reaches below the print bed, after it was laid down")),
});

export type SaveMeshParams = Infer<typeof params>;
export type SavedMesh = Infer<typeof result>;

/** The kernel's refusal of a mesh that is not closed (`tessellate`). */
const NOT_CLOSED = /^the print mesh is not closed: (.*)$/;

export const fileSaveMesh = defineCommand({
  id: ID,
  effects: "read-only",
  summary: "The bodies as an STL, 3MF, OBJ or GLB file to print or to use elsewhere: mesh quality, unit, one object per body or component, chosen faces laid on the print bed. Returned for the caller to save; refused while a step does not build or a body's mesh is not closed.",
  params,
  result,
  supported: ["format stl|3mf|obj|glb", "bodies (default all)", "objects body|component (3MF, GLB)", "lay_on: faces that go on the bed (NuoCAD's, for upstream's lay_on_print_faces)", "ascii (STL)", "solids body|face (ASCII STL)", "quality standard|fine|finest", "chord (mm, 0.001 to 1000)", "units mm|cm|m|in|ft (NuoCAD's)", "name (the solid's name, for the path's file stem)", "3MF model metadata from the design properties (Title, Designer, Description, LicenseTerms)", "3MF CreationDate and ModificationDate from the log (NuoCAD's)", "3MF partnumber on each object: its body's component's, else the design's (NuoCAD's)", "path through the `file` tool of a host that writes files (nuocad-mcp): the format from its extension (.stl, .3mf, .obj, .glb), the name from its stem"],
  rejected: [
    "format 3mf-tagged (3MF with each triangle's B-rep face is not ported)",
    "slicer, single_instance (no slicer hand-off: the app saves the file)",
    "visible_only (what a view shows is no part of the design: name the `bodies`)",
    "lay_on_print_faces (no print face is kept in the design: `lay_on` names them)",
    "flat_faces (OCCT meshes a flat face from its boundary, as upstream's compact; upstream's shaped faces come from its own mesher)",
    "curved_faces (shaped|chord, upstream ef26d25133: OCCT's tessellation is set by quality or chord alone)",
    "a colour in an OBJ (it would need a second file)",
  ],
  check: (p) => {
    if (p.quality != null && p.chord != null) return badParams(ID, "/chord", "absent when `quality` is given: `chord` sets the tolerance `quality` would (give one, not both)", p.chord);
    const format = wordOf(p.format) ?? "stl";
    if (p.ascii === true && format !== "stl") return badParams(ID, "/ascii", `absent or false with \`format: ${format}\`: ASCII is a kind of STL${format === "3mf" ? ", and a 3MF is a zip of XML" : ""}`, p.ascii);
    if (wordOf(p.objects) === "component" && format !== "3mf" && format !== "glb") return badParams(ID, "/objects", "component with `format: 3mf` or `glb`: other formats have no parts", p.objects);
    if (wordOf(p.solids) === "face" && p.ascii !== true) return badParams(ID, "/solids", "face with `format: stl` and `ascii: true`: only that file holds a name for each solid", p.solids);
    if (format === "glb" && p.units != null && wordOf(p.units) !== "m") return badParams(ID, "/units", "m or absent with `format: glb`: glTF is in metres", p.units);
    return null;
  },
  read: (p, doc) => {
    // Checked here, not in `check`: the host's file tool checks the same params before it runs this read without them.
    if (typeof p.path === "string") return fail(pathRefused(ID, p.path));
    // The gate answers before the bodies are looked up, as sketch.export_dxf's does.
    const gate = exportGate(ID, doc, p.proceed === true);
    if (!gate.ok) return gate;
    const went = gate.value;
    const all = [...doc.state.bodies.keys()];
    if (!all.length) return fail(disabled(ID, "the design has no body to save", "solid.extrude"));
    const asked = p.bodies ?? [];
    const unknown = asked.find((b) => !doc.state.bodies.has(b));
    if (unknown !== undefined) return fail({ ...unresolvedReference(unknown, unknown, all, "bodies"), context: { pointer: `/bodies/${asked.indexOf(unknown)}`, ref: unknown, candidates: all } });
    // In the design's order, each once (upstream: the bodies as the design places them).
    const names = asked.length ? all.filter((n) => asked.includes(n)) : all;
    const quality: MeshQuality | { chord: number } = p.chord != null ? { chord: p.chord } : ((p.quality?.trim().toLowerCase() ?? "standard") as MeshQuality);
    const format = wordOf(p.format) ?? "stl", units = (wordOf(p.units) ?? (format === "glb" ? "m" : "mm")) as StlUnit;
    const kind = { stl: "STL", "3mf": "3MF", obj: "OBJ", glb: "GLB" }[format]!;
    // The faces that go on the bed, by body.
    const down = new Map<string, number>();
    for (const [k, face] of (p.lay_on ?? []).entries()) {
      const pointer = `/lay_on/${k}`, among = face.body === undefined ? names : names.filter((n) => n === face.body);
      const found = among.flatMap((n) => { const at = isMeshBody(doc.state.bodies.get(n)!.body) ? null : doc.replayer.faceIndexOn(doc.state, n, { step: face.step, role: face.role }); return at && "index" in at ? [{ name: n, index: at.index }] : []; });
      if (found.length !== 1) return fail(badParams(ID, pointer, found.length ? `a face of one body: name one of ${found.map((x) => x.name).join(", ")} as its \`body\`` : "a face of a body that is exported, as model.faces names it", face));
      const { name, index } = found[0]!;
      if (doc.replayer.ask({ op: "faceForms", body: doc.state.bodies.get(name)!.body })[index]?.kind !== "plane") return fail(badParams(ID, pointer, "a flat face: nothing stands on a round one", face));
      if (down.has(name)) return fail(badParams(ID, pointer, `one face of ${name}: it can lie on one alone`, face));
      down.set(name, index);
    }
    const rows: { readonly name: string; readonly object: string; readonly placement?: string; readonly group: string; readonly place: string; mesh: PrintTessellation; readonly chord: number; laid?: true; part?: string }[] = [];
    // A component's body once per place it stands in the world (step A1), moved there.
    const instances = componentInstances(doc.state.occurrences);
    const nameOf = (c: string) => componentNameOf(doc.state, c);
    for (const name of names) {
      const { body, component } = doc.state.bodies.get(name)!;
      const { min, max } = doc.replayer.measure(body).bbox;
      const chord = chordFor(quality, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]));
      try {
        const mesh = doc.replayer.printMesh(body, chord);
        const places = component === ROOT_COMPONENT ? [] : (instances.get(component) ?? []);
        for (const place of places.length ? places : [null]) {
          const placement = place && placementLabel(doc.state.occurrences, nameOf, place.path), several = placement !== null && places.length > 1;
          rows.push({ name, object: several ? `${name} (${placement})` : name, ...(several ? { placement } : {}), group: placement ?? "", place: place ? place.path.join("/") : "", mesh: place && !isIdentityMat(place.world) ? placePrintMesh(mesh, place.world) : mesh, chord });
        }
      } catch (e) {
        if (!(e instanceof KernelFailure)) throw e;
        const open = NOT_CLOSED.exec(e.detail);
        // Upstream writes such a body with this warning (io mesh_topology_note); STL export here takes closed solids only.
        if (open) return fail(kernelFailed(ID, `${name}: the mesh written is not a clean closed surface (${open[1]}); ${kind} export takes closed solids only, as a slicer would report or repair it`, `leave ${name} out of \`bodies\`, or close it into a solid`, e));
        return fail(kernelFailed(ID, `${name}: ${e.detail}`, `leave ${name} out of \`bodies\`, or change it so it meshes`, e));
      }
    }
    // The bodies of a placed component as one object, where there are two or more of them (upstream component_parts).
    const parts: MeshPart[] = [];
    if (wordOf(p.objects) === "component") {
      for (const place of new Set(rows.map((r) => r.place))) {
        const members = [...rows.keys()].filter((k) => place && rows[k]!.place === place);
        if (members.length < 2) continue;
        // Components of one name are told apart, as their placements' labels do not.
        const group = uniqueBodyName(rows[members[0]!]!.group, (x) => parts.some((q) => q.name === x));
        parts.push({ name: group, members });
        for (const k of members) rows[k]!.part = group;
      }
    }
    const warnings: string[] = doc.rolledBack ? [leavesOut(doc.rolledBack)] : [];
    if (down.size) {
      const inPart = new Set(parts.flatMap((x) => x.members));
      const objectsOf = [...parts.map((x) => x.members), ...[...rows.keys()].filter((k) => !inPart.has(k)).map((k) => [k])];
      for (const members of objectsOf) {
        const faces = members.filter((k) => down.has(rows[k]!.name));
        if (faces.length > 1) return fail(badParams(ID, "/lay_on", `one face for the object ${rows[faces[0]!]!.part}, which turns as a whole: it has ${faces.map((k) => rows[k]!.name).join(" and ")}`, p.lay_on));
        if (!faces.length) continue;
        const at = laidOn(rows[faces[0]!]!.mesh, down.get(rows[faces[0]!]!.name)!);
        for (const k of members) {
          const mesh = placePrintMesh(rows[k]!.mesh, at);
          // What the turn leaves a rounding away from the bed lies on it.
          mesh.positions.forEach((z, i) => { if (i % 3 === 2 && Math.abs(z) < 1e-5) mesh.positions[i] = 0; });
          Object.assign(rows[k]!, { mesh, laid: true });
        }
      }
      for (const members of objectsOf) {
        const low = Math.min(...members.map((k) => boxOf(rows[k]!.mesh).min[2])), r = rows[members[0]!]!;
        if (r.laid && low < -1e-3 && warnings.length < 20) warnings.push(`${r.part ?? r.object} reaches ${Number((-low).toFixed(3))} mm below the print bed with that face on it: pick a face it can stand on`);
      }
      const boxes = objectsOf.map((members) => { const b = members.map((k) => boxOf(rows[k]!.mesh)); return { laid: rows[members[0]!]!.laid, name: rows[members[0]!]!.part ?? rows[members[0]!]!.object, min: [0, 1, 2].map((i) => Math.min(...b.map((x) => x.min[i]!))) as [number, number, number], max: [0, 1, 2].map((i) => Math.max(...b.map((x) => x.max[i]!))) as [number, number, number] }; });
      boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => { if ((a.laid || b.laid) && warnings.length < 20 && shareRoom(a, b)) warnings.push(`${a.name} and ${b.name} share room as they lie now: let the slicer arrange them, or export them apart`); }));
    }
    const meshes = rows.map((r) => r.mesh), objects = rows.map((r) => r.object);
    const bodies = rows.map((r) => ({ name: r.name, ...(r.placement ? { placement: r.placement } : {}), triangles: r.mesh.indices.length / 3, chord: r.chord, box: boxOf(r.mesh), ...(r.laid ? { laid: true as const } : {}), ...(r.part ? { object: r.part } : {}) }));
    // The file holds 32-bit floats: a body that is no closed solid at that precision is refused as an open one is, rather
    // than written as a surface (NuoCAD's own; upstream writes it without a word). One that writes no triangle at all is
    // refused below with upstream's words when no body writes any. Each placement is checked where it stands, since a
    // float's resolution falls with the distance from the origin.
    const losses = rows.map((r): [string, string | null] => [r.name, float32Loss(r.mesh, STL_UNITS[units])]);
    const lost = losses.every(([, l]) => l === NOTHING_WRITTEN) ? undefined : losses.find(([, l]) => l !== null);
    if (lost) {
      const [name, why] = lost;
      return fail(kernelFailed(ID, `${name}: the mesh written is not a closed solid at the 32-bit float precision of ${kind === "3MF" || kind === "GLB" ? "a" : "an"} ${kind} file in ${units} (${why}); ${kind} export takes closed solids only`, `move ${name} nearer the origin (a 32-bit float keeps about 7 significant digits) or make it thicker, or leave it out of \`bodies\``, why!));
    }
    const named = p.name ?? (names.length === 1 ? names[0]! : "design");
    if (format !== "stl") {
      const designPn = textOf(doc.state.metadata, PART_NUMBER);
      const partnumber = (name: string) => {
        const c = doc.state.bodies.get(name)!.component;
        return (c === ROOT_COMPONENT ? null : partText(doc.state.components.get(c)?.metadata, PART_NUMBER)) ?? designPn;
      };
      // An object per placement, each with its body's look and part number (`bodies` holds the body of each, in step).
      const images = assetImages((n) => doc.assets.get(n));
      const items = objects.map((name, k) => ({ ...meshObject(name, meshes[k]!, doc.state.looks.get(bodies[k]!.name), doc.state.bodies.get(bodies[k]!.name)!.body, images), partnumber: partnumber(bodies[k]!.name) }));
      const obj = format === "obj" ? writeObj(items, units) : null, glb = format === "glb" ? writeGlb(items, parts) : null;
      const file = obj ? { ...obj, bytes: new TextEncoder().encode(obj.text), warnings: [] } : glb ? { ...glb, warnings: [] } : write3mf(items, units, threemfMetadata(doc.state.metadata, doc.dates), parts);
      const total = file.triangles.reduce((a, b) => a + b, 0);
      if (!total) return fail(kernelFailed(ID, `${kind} export produced no triangles at 32-bit float precision`, "export larger bodies, or in a smaller unit"));
      const held = { units, name: named, bytes: file.bytes.length, triangles: total, bodies, warnings: [...file.warnings, ...warnings], ...went };
      return ok(obj ? { format: "Obj" as const, encoding: "text" as const, data: obj.text, ...held } : { format: glb ? ("Glb" as const) : ("ThreeMf" as const), encoding: "base64" as const, data: toBase64(file.bytes), ...held });
    }
    const solid = asciiWord(named);
    const ascii = p.ascii === true;
    if (wordOf(p.solids) === "face") {
      const features = featureNamesOf(doc.folded);
      const faces = rows.flatMap((r) => r.mesh.faces.map((range, index) => {
        const face = doc.replayer.facesNamed(doc.state, r.name, [index])[0] ?? null;
        return { body: r.name, ...(r.placement ? { placement: r.placement } : {}), index, face, name: `${rows.length > 1 ? `${r.object}_` : ""}${face ? `${features.get(face.step) ?? face.step}:${face.role}` : `face_${index}`}`, mesh: { positions: r.mesh.positions, indices: r.mesh.indices.subarray(range.start, range.start + range.count) } };
      }));
      const { text: stl, triangles, names: written } = stlAsciiSolids(faces, units);
      if (!triangles) return fail(kernelFailed(ID, "STL export produced no triangles at 32-bit float precision", "export larger bodies, or in a smaller unit"));
      const solids = faces.flatMap(({ mesh: _, ...f }, k) => (written[k] === null ? [] : [{ ...f, name: written[k]! }]));
      return ok({ format: "StlAscii" as const, units, name: solid, encoding: "text" as const, data: stl, bytes: stl.length, triangles, bodies, solids, warnings, ...went });
    }
    if (ascii) {
      // ASCII: one byte per character.
      const { text: stl, triangles } = stlAscii(meshes, solid, units);
      if (!triangles) return fail(kernelFailed(ID, "STL export produced no triangles at 32-bit float precision", "export larger bodies, or in a smaller unit"));
      return ok({ format: "StlAscii" as const, units, name: solid, encoding: "text" as const, data: stl, bytes: stl.length, triangles, bodies, warnings, ...went });
    }
    const { bytes, triangles } = stlBinary(meshes, solid, units);
    if (!triangles) return fail(kernelFailed(ID, "STL export produced no triangles at 32-bit float precision", "export larger bodies, or in a smaller unit"));
    return ok({ format: "StlBinary" as const, units, name: solid, encoding: "base64" as const, data: toBase64(bytes), bytes: bytes.length, triangles, bodies, warnings, ...went });
  },
});
