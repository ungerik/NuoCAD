// inspect.section.list and inspect.section.measure. Adapted from solidcraft crates/engine/src/cmd/section.rs (list,
// measure) at 0b976da3bc2406ccde5b057f049805e1a13a8ab6 (MIT OR Apache-2.0, taken under MIT; see NOTICE and
// ATTRIBUTION.md): the saved Section Analyses, and the area, perimeter and centroid of each region where a plane cuts
// the bodies, on their exact faces. The commands that change the section are cadops.ts's (section.ts, sectionCalls.ts).
//
// Where NuoCAD differs: `bodies` defaults to every body the plane cuts, whether hidden or not. Which bodies the user hid
// is the open tab's, which the runtime does not know (as inspect.silhouette's).

import { KernelFailure } from "../../kernel/types.js";
import { isMeshBody } from "../../kernel/meshbody.js";
import { fail, ok, unresolvedReference } from "../errors.js";
import { defineCommand } from "../registry.js";
import { array, flag, integer, nullable, number, object, optional, point3, string, type Infer } from "../schema.js";
import { MAX_SECTION_PLANES, movedPlane, planeRows, shownSaved } from "../section.js";
import { givenPlane, sectionRefused } from "../sectionCalls.js";
import { sectionListParams, sectionMeasureParams } from "../section-params.js";
import { worldBodies } from "../worldBodies.js";

const planeRow = object({
  id: integer("its number in the section, which `replace`, `remove`, `hide` and `show` take"),
  origin: point3("a point on it, mm"),
  normal: point3("a unit vector: what lies on this side is hidden"),
  hidden: flag("it stays in the section and cuts nothing"),
  slice: optional(number("the slab's thickness, mm: both sides are hidden")),
});

const listResult = object({
  sections: array(object({ name: string(), planes: array(planeRow, { max: MAX_SECTION_PLANES }), hatch: flag() }), {}, "the saved sections in the order they were made"),
  shown: nullable(string("the saved section that is on show exactly as saved; null while the Analysis folder is hidden, too")),
});

export type SectionListResult = Infer<typeof listResult>;

export const inspectSectionList = defineCommand({
  id: "inspect.section.list",
  effects: "read-only",
  summary: "The Section Analyses saved with the design, each with its planes, slices and hatch, and which one is on show.",
  params: sectionListParams,
  result: listResult,
  supported: ["the saved sections in the order they were made", "shown: the saved one on show exactly as saved"],
  read: (_p, doc) =>
    ok({
      sections: doc.state.savedSections.map((x) => ({ name: x.name, planes: planeRows(x.planes), hatch: x.hatch })),
      shown: shownSaved(doc.section, doc.state.savedSections),
    } as SectionListResult),
});

const measureResult = object({
  origin: point3("a point on the plane measured, mm"),
  normal: point3("its unit normal"),
  area_mm2: number("the area of the cut, every listed body's summed"),
  bodies: array(
    object({
      body: string("a body by name (a further place of a component's body by its world name)"),
      area_mm2: number(),
      perimeter_mm: number("the outer loops and the holes"),
      region_count: integer(),
      regions: array(object({ area_mm2: number(), perimeter_mm: number(), centroid: point3("in the world, mm"), holes: integer() }), {}, "the separate regions, largest first"),
    }),
  ),
  unmeasured: array(object({ body: string(), reason: string() }), {}, "bodies left out of area_mm2: mesh bodies, open bodies and sections that can't be read exactly"),
});

export type SectionMeasured = Infer<typeof measureResult>;

export const inspectSectionMeasure = defineCommand({
  id: "inspect.section.measure",
  effects: "read-only",
  summary: "The area a plane cuts from the bodies, on their exact faces: each body's separate regions with area, perimeter, centroid and holes. Shows nothing and leaves the section on show as it is.",
  params: sectionMeasureParams,
  result: measureResult,
  supported: ["plane (XY, XZ, YZ, a construction plane, or {origin, normal})", "offset or at, as inspect.section takes them", "bodies (by name; a further place of a component's body by its world name)", "a plane within 1e-6 mm of a flat face measures that face"],
  read: (p, doc) => {
    const id = "inspect.section.measure";
    const given = givenPlane(p.plane, doc.sectionPlanes);
    if ("refused" in given) return fail(sectionRefused(id, given.refused, p.plane));
    const plane = movedPlane(given, p);
    if ("refused" in plane) return fail(sectionRefused(id, plane.refused));
    const world = worldBodies(doc.state, doc.replayer);
    const named = p.bodies?.length ? new Set(p.bodies) : null;
    for (const name of named ?? []) if (!world.has(name)) return fail({ ...unresolvedReference(name, name, [...world.keys()], "bodies"), context: { pointer: "/bodies", ref: name, candidates: [...world.keys()] } });
    const bodies: SectionMeasured["bodies"][number][] = [], unmeasured: SectionMeasured["unmeasured"][number][] = [];
    for (const b of world.values()) {
      if (named && !named.has(b.name)) continue;
      if (isMeshBody(b.body)) {
        unmeasured.push({ body: b.name, reason: "mesh body: it has no exact faces to section" });
        continue;
      }
      if (!doc.replayer.measure(b.own).closed) {
        unmeasured.push({ body: b.name, reason: "open body: its section encloses no area" });
        continue;
      }
      try {
        const regions = doc.replayer.sectionRegions(b.body, plane);
        // A body the plane misses is listed only when asked for by name.
        if (!regions.length && !named) continue;
        const sum = (k: "area_mm2" | "perimeter_mm") => regions.reduce((n, r) => n + r[k], 0);
        bodies.push({ body: b.name, area_mm2: sum("area_mm2"), perimeter_mm: sum("perimeter_mm"), region_count: regions.length, regions: [...regions] });
      } catch (e) {
        if (!(e instanceof KernelFailure)) throw e;
        unmeasured.push({ body: b.name, reason: e.message });
      }
    }
    return ok({ origin: plane.origin, normal: plane.normal, area_mm2: bodies.reduce((n, b) => n + b.area_mm2, 0), bodies, unmeasured } as SectionMeasured);
  },
});
