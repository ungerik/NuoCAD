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
// - STL and 3MF (src/ops/threemf.ts); not ported: 3MF with face tags (`3mf-tagged`), 3MF objects with parts
//   (`objects: component`, which waits for components), the slicer hand-off and laying bodies on their print faces.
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

import { KernelFailure, type Body, type PrintTessellation } from "../../kernel/types.js";
import { isMeshBody } from "../../kernel/meshbody.js";
import { assetImages, meanLooks } from "../importedPaint.js";
import { ROOT_COMPONENT } from "../../log/document.js";
import { applyPoint, isIdentityMat, type Mat34 } from "../../geom/placement.js";
import { componentInstances, componentNameOf, placementLabel } from "../occurrences.js";
import { exportGateError } from "../dxfops.js";
import { unmetRow } from "../requirement-params.js";
import { requirementsGate, unmetRequirements } from "../requirements.js";
import { badParams, fail, kernelFailed, ok, unresolvedReference, disabled } from "../errors.js";
import { defineCommand } from "../registry.js";
import { array, flag, integer, nullable, number, object, oneOf, optional, string, text, type Infer, type Schema } from "../schema.js";
import { asciiWord, float32Loss, NOTHING_WRITTEN, STL_UNITS, stlAscii, stlBinary, toBase64, type StlUnit } from "../stl.js";
import { write3mf, type MeshLook, type MeshObject } from "../threemf.js";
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

const params = object({
  path: optional(nullable(text(1000, EXPORT_PATH))),
  format: optional(nullable(caseless(["stl", "3mf"], "stl (the default) or 3mf (one object per body, in the unit `units` names; 3mf-tagged is not ported); null is the default"))),
  bodies: optional(nullable(array(text(), { max: 10_000 }, "the bodies to save, by name (default: every body); all go into one solid"))),
  ascii: optional(nullable(flag("STL only: true writes ASCII STL (default false: binary)"))),
  quality: optional(nullable(caseless(["standard", "fine", "finest"], "how closely the mesh follows curved faces: a chord tolerance of 2e-4, 5e-5 or 1e-5 of each body's size (its box diagonal), at least 0.001 mm; default standard"))),
  chord: optional(nullable(between(MIN_CHORD, MAX_CHORD, "instead of quality: the farthest a facet may stand off a curved face, in mm, the same for every body; coarser gives fewer triangles"))),
  units: optional(nullable(caseless(UNITS, "the unit one coordinate in the file is: mm (default), cm, m, in or ft; the coordinates are scaled to it; a 3MF names it (`<model unit>`), a binary STL's header text names it, since STL itself has no unit field"))),
  proceed: optional(nullable(flag("true: export although a requirement fails, conflicts or is unknown (ask the user first); without it such an export writes nothing and lists them (requirements_not_met)"))),
  name: optional(nullable(text(200, "the solid's name, as the file's stem would give it (ASCII STL: `solid <name>`, one ASCII word; binary STL: the header text; not written into a 3MF, whose Title, Designer, Description and LicenseTerms come from the design properties: document.metadata.set); default the one body's name, else \"design\""))),
});

const result = object({
  format: oneOf(["StlBinary", "StlAscii", "ThreeMf"], "the file's format, as upstream names it"),
  units: oneOf(UNITS, "the unit one coordinate in the file is"),
  name: string("the solid's name (STL: as written; 3MF: the name asked for, which the file does not hold)"),
  encoding: oneOf(["base64", "text"], "how `data` holds the file: base64 for binary STL and 3MF, the text itself for ASCII STL"),
  data: string("the file"),
  bytes: integer("the file's size in bytes"),
  triangles: integer("how many triangles the file holds (one whose corners meet at 32-bit precision is left out)"),
  bodies: array(object({ name: text(), placement: optional(text(200, "the occurrence that places this copy of the body (`Bracket:2`), when its component stands in more than one place")), triangles: integer("its triangles in the print tessellation"), chord: number("the chord tolerance it was meshed at, mm") })),
  requirements_unmet: optional(array(unmetRow, {}, "with proceed: the requirements the file went out with unmet")),
  warnings: array(string("a text the file holds changed: control characters, lone surrogates and noncharacters written as U+FFFD, invisible ones left out (3MF only)")),
});

export type SaveMeshParams = Infer<typeof params>;
export type SavedMesh = Infer<typeof result>;

/** The kernel's refusal of a mesh that is not closed (src/kernel/replicad.ts tessellate). */
const NOT_CLOSED = /^the print mesh is not closed: (.*)$/;

export const fileSaveMesh = defineCommand({
  id: ID,
  effects: "read-only",
  summary: "The bodies as an STL (binary or ASCII) or 3MF file at a chosen mesh quality and unit, returned for the caller to save; refused while a step does not build or a body's mesh is not closed.",
  params,
  result,
  supported: ["format stl|3mf", "bodies (default all)", "ascii (STL)", "quality standard|fine|finest", "chord (mm, 0.001 to 1000)", "units mm|cm|m|in|ft (NuoCAD's)", "name (the solid's name, for the path's file stem)", "3MF model metadata from the design properties (Title, Designer, Description, LicenseTerms)", "3MF CreationDate and ModificationDate from the log (NuoCAD's)", "3MF partnumber on each object: its body's component's, else the design's (NuoCAD's)", "path through the `file` tool of a host that writes files (nuocad-mcp): the format from its extension (.stl, .3mf), the name from its stem"],
  rejected: [
    "format 3mf-tagged (3MF with each triangle's B-rep face is not ported)",
    "slicer, single_instance (no slicer hand-off: the app saves the file)",
    "objects (one 3MF object per body is all there is: `objects: component` waits for components)",
    "lay_on_print_faces (body.print_face is not ported)",
    "flat_faces (OCCT meshes a flat face from its boundary, as upstream's compact; upstream's shaped faces come from its own mesher)",
    "curved_faces (shaped|chord, upstream ef26d25133: OCCT's tessellation is set by quality or chord alone)",
    "solids: face (file.export_stl's per-face ASCII solids)",
  ],
  check: (p) => {
    if (p.quality != null && p.chord != null) return badParams(ID, "/chord", "absent when `quality` is given: `chord` sets the tolerance `quality` would (give one, not both)", p.chord);
    if (p.ascii === true && p.format?.trim().toLowerCase() === "3mf") return badParams(ID, "/ascii", "absent or false with `format: 3mf`: ASCII is a kind of STL, and a 3MF is a zip of XML", p.ascii);
    return null;
  },
  read: (p, doc) => {
    // Checked here, not in `check`: the host's file tool checks the same params before it runs this read without them.
    if (typeof p.path === "string") return fail(pathRefused(ID, p.path));
    // The gate answers before the bodies are looked up, as sketch.export_dxf's does.
    const intents = new Map(doc.folded.steps.map((s) => [s.stepId, s.intent]));
    const gate = exportGateError(doc.state.steps.map((s) => ({ stepId: s.stepId, command: s.command, status: s.status, intent: intents.get(s.stepId) ?? "" })), ID);
    if (gate) return fail(gate);
    const unmet = requirementsGate(ID, doc.state.requirements, p.proceed === true);
    if (unmet) return fail(unmet);
    const unmetNow = unmetRequirements(doc.state.requirements);
    const went = unmetNow.length ? { requirements_unmet: unmetNow } : {};
    const all = [...doc.state.bodies.keys()];
    if (!all.length) return fail(disabled(ID, "the design has no body to save", "solid.extrude"));
    const asked = p.bodies ?? [];
    const unknown = asked.find((b) => !doc.state.bodies.has(b));
    if (unknown !== undefined) return fail({ ...unresolvedReference(unknown, unknown, all, "bodies"), context: { pointer: `/bodies/${asked.indexOf(unknown)}`, ref: unknown, candidates: all } });
    // In the design's order, each once (upstream: the bodies as the design places them).
    const names = asked.length ? all.filter((n) => asked.includes(n)) : all;
    const quality: MeshQuality | { chord: number } = p.chord != null ? { chord: p.chord } : ((p.quality?.trim().toLowerCase() ?? "standard") as MeshQuality);
    const units = (p.units?.trim().toLowerCase() ?? "mm") as StlUnit;
    const threeMf = p.format?.trim().toLowerCase() === "3mf";
    const meshes: PrintTessellation[] = [];
    const objects: string[] = [];
    const bodies: { name: string; placement?: string; triangles: number; chord: number }[] = [];
    // A component's body once per place it stands in the world (step A1), moved there.
    const instances = componentInstances(doc.state.occurrences);
    const nameOf = (c: string) => componentNameOf(doc.state, c);
    const losses: [string, string | null][] = [];
    for (const name of names) {
      const { body, component } = doc.state.bodies.get(name)!;
      const { min, max } = doc.replayer.measure(body).bbox;
      const chord = chordFor(quality, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]));
      try {
        const mesh = doc.replayer.printMesh(body, chord);
        // The file holds 32-bit floats: a body that is no closed solid at that precision is refused as an open one is,
        // rather than written as a surface (NuoCAD's own; upstream writes it without a word). One that writes no
        // triangle at all is refused below with upstream's words when no body writes any. Each placement is checked where
        // it stands, since a float's resolution falls with the distance from the origin.
        const places = component === ROOT_COMPONENT ? [] : (instances.get(component) ?? []);
        if (places.length <= 1) {
          const placed = places[0] ? placePrintMesh(mesh, places[0].world) : mesh;
          losses.push([name, float32Loss(placed, STL_UNITS[units])]);
          meshes.push(placed);
          objects.push(name);
          bodies.push({ name, triangles: mesh.indices.length / 3, chord });
          continue;
        }
        for (const place of places) {
          const placement = placementLabel(doc.state.occurrences, nameOf, place.path);
          const placed = placePrintMesh(mesh, place.world);
          losses.push([name, float32Loss(placed, STL_UNITS[units])]);
          meshes.push(placed);
          objects.push(`${name} (${placement})`);
          bodies.push({ name, placement, triangles: mesh.indices.length / 3, chord });
        }
      } catch (e) {
        if (!(e instanceof KernelFailure)) throw e;
        const open = NOT_CLOSED.exec(e.detail);
        // Upstream writes such a body with this warning (io mesh_topology_note); STL export here takes closed solids only.
        if (open) return fail(kernelFailed(ID, `${name}: the mesh written is not a clean closed surface (${open[1]}); ${threeMf ? "3MF" : "STL"} export takes closed solids only, as a slicer would report or repair it`, `leave ${name} out of \`bodies\`, or close it into a solid`, e.message));
        return fail(kernelFailed(ID, `${name}: ${e.detail}`, `leave ${name} out of \`bodies\`, or change it so it meshes`, e.message));
      }
    }
    const lost = losses.every(([, l]) => l === NOTHING_WRITTEN) ? undefined : losses.find(([, l]) => l !== null);
    if (lost) {
      const [name, why] = lost;
      return fail(kernelFailed(ID, `${name}: the mesh written is not a closed solid at the 32-bit float precision of ${threeMf ? "a 3MF" : "an STL"} file in ${units} (${why}); ${threeMf ? "3MF" : "STL"} export takes closed solids only`, `move ${name} nearer the origin (a 32-bit float keeps about 7 significant digits) or make it thicker, or leave it out of \`bodies\``, why!));
    }
    const named = p.name ?? (names.length === 1 ? names[0]! : "design");
    if (threeMf) {
      const designPn = textOf(doc.state.metadata, PART_NUMBER);
      const partnumber = (name: string) => {
        const c = doc.state.bodies.get(name)!.component;
        return (c === ROOT_COMPONENT ? null : partText(doc.state.components.get(c)?.metadata, PART_NUMBER)) ?? designPn;
      };
      // An object per placement, each with its body's look and part number (`bodies` holds the body of each, in step).
      const images = assetImages((n) => doc.assets.get(n));
      const items = objects.map((name, k) => ({ ...meshObject(name, meshes[k]!, doc.state.looks.get(bodies[k]!.name), doc.state.bodies.get(bodies[k]!.name)!.body, images), partnumber: partnumber(bodies[k]!.name) }));
      const { bytes, triangles, warnings } = write3mf(items, units, threemfMetadata(doc.state.metadata, doc.dates));
      const total = triangles.reduce((a, b) => a + b, 0);
      if (!total) return fail(kernelFailed(ID, "3MF export produced no triangles at 32-bit float precision", "export larger bodies, or in a smaller unit"));
      return ok({ format: "ThreeMf" as const, units, name: named, encoding: "base64" as const, data: toBase64(bytes), bytes: bytes.length, triangles: total, bodies, warnings, ...went });
    }
    const solid = asciiWord(named);
    const ascii = p.ascii === true;
    if (ascii) {
      // ASCII: one byte per character.
      const { text: stl, triangles } = stlAscii(meshes, solid, units);
      if (!triangles) return fail(kernelFailed(ID, "STL export produced no triangles at 32-bit float precision", "export larger bodies, or in a smaller unit"));
      return ok({ format: "StlAscii" as const, units, name: solid, encoding: "text" as const, data: stl, bytes: stl.length, triangles, bodies, warnings: [], ...went });
    }
    const { bytes, triangles } = stlBinary(meshes, solid, units);
    if (!triangles) return fail(kernelFailed(ID, "STL export produced no triangles at 32-bit float precision", "export larger bodies, or in a smaller unit"));
    return ok({ format: "StlBinary" as const, units, name: solid, encoding: "base64" as const, data: toBase64(bytes), bytes: bytes.length, triangles, bodies, warnings: [], ...went });
  },
});

/** A print mesh where a placement puts it: the points moved (a placement is rigid, so the triangles keep their winding). */
function placePrintMesh(mesh: PrintTessellation, world: Mat34): PrintTessellation {
  if (isIdentityMat(world)) return mesh;
  const positions = new Float32Array(mesh.positions.length);
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const p = applyPoint(world, [mesh.positions[i]!, mesh.positions[i + 1]!, mesh.positions[i + 2]!]);
    positions[i] = p[0];
    positions[i + 1] = p[1];
    positions[i + 2] = p[2];
  }
  return { ...mesh, positions, faces: mesh.faces.map((f) => ({ ...f, center: applyPoint(world, f.center) })) };
}
