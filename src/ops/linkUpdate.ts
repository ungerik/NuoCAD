// The matching phase of a linked STEP file's update (step A3a, "Matching bodies and faces when the file changes",
// decision 55 of docs/plans/2026-11-18-extensions-mesh-assemblies.md): what component.apply_link_update reads of the old
// and the new file through the kernel, and the values it writes on the import so its builder (file.insert_step) keeps
// the local name, so the step id, of every part, placement and body it found again. NuoCAD's own: upstream binds a
// linked face by its place in the file (crates/doc/src/face_anchor.rs at b01cd9515700).
//
// The decisions themselves are linkMatch.ts's (pure); this module turns reads into their descriptions and their answers
// into the import's values and the report.

import type { Body, FaceDescriptor, Measures, StepFrame, StepUp, Topology, Vec3 } from "../kernel/types.js";
import type { EntityRef } from "../log/document.js";
import { isMeshBody } from "../kernel/meshbody.js";
import { triangleCount } from "../mesh/trimesh.js";
import type { StepFileRead } from "./replay.js";
import type { StepPlan } from "./stepAssembly.js";
import { importPlan, localMaps, type InsertStepParams, type LocalMaps } from "./commands/file.insert_step.js";
import { MATCH, matchBodies, matchFaces, matchParts, matchUses, type BodyDesc, type FaceDesc, type FaceMatch, type PartDesc, type UseDesc } from "./linkMatch.js";

/** What the matching reads through: the replayer's cached STEP reads, its measures, and the kernel's face descriptors. */
export interface LinkReader {
  stepFile(asset: string, up: StepUp, frame: StepFrame, factors: boolean): StepFileRead | { readonly error: string };
  measure(body: Body): Measures;
  faceDescriptors(body: Body): FaceDescriptor[];
}

/** One body of a read as an import_body step reads it: the asset, the solid (1-based), the frame, `up`, and whether its
 *  units are read by their factors (`complex_unit_factors`). */
export interface BodySite {
  readonly asset: string;
  readonly solid: number;
  readonly frame: StepFrame;
  readonly up: StepUp;
  readonly factors: boolean;
}

/** A local name's tag as file.insert_step writes it: a virtual top's negative number as `top<n>`. */
const tag = (n: number): string => (n < 0 ? `top${-n}` : String(n));
/** The number a local name ends in, unless it is a `top` one. */
const LOCAL_NUMBER = /^(?:body|part|use)-([1-9][0-9]*)$/u;

const diagonal = (b: { readonly min: Vec3; readonly max: Vec3 }): number => Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);

/** The descriptions and matches of one update's reads, each made once (a face match between two bodies is asked for by
 *  every reference picked on them). */
export class LinkMatcher {
  private readonly faces = new Map<string, readonly FaceDesc[] | null>();
  private readonly matches = new Map<string, FaceMatch | null>();

  constructor(private readonly reader: LinkReader) {}

  /** The read of `asset` (cached by the replayer), or why not. */
  read(asset: string, up: StepUp, frame: StepFrame, factors: boolean): StepFileRead | { readonly error: string } {
    return this.reader.stepFile(asset, up, frame, factors);
  }

  /** The face descriptions of one body (null for a mesh body, a body the read lacks, or a file that does not read). */
  facesOf(site: BodySite): readonly FaceDesc[] | null {
    const key = `${site.asset}\u0000${site.solid}\u0000${site.frame}\u0000${site.up}\u0000${site.factors}`;
    if (this.faces.has(key)) return this.faces.get(key)!;
    const read = this.reader.stepFile(site.asset, site.up, site.frame, site.factors);
    const shape = "error" in read ? undefined : read.shapes[site.solid - 1];
    let out: readonly FaceDesc[] | null = null;
    if (shape && !isMeshBody(shape.body)) {
      const descs = this.reader.faceDescriptors(shape.body);
      const faces = [...shape.topology.faces].sort((a, b) => a.index - b.index);
      const neighbours = new Map<string, Set<string>>(faces.map((f) => [f.role, new Set<string>()]));
      for (const e of shape.topology.edges) {
        const [a, b, more] = e.role.replace(/#[0-9]+$/u, "").split("|");
        if (a === undefined || b === undefined || more !== undefined) continue;
        neighbours.get(a)?.add(b);
        neighbours.get(b)?.add(a);
      }
      out = faces.map((f, i) => {
        const d = descs[i];
        return {
          role: f.role,
          type: d?.type ?? "other",
          area: d?.area ?? 0,
          center: f.center,
          normal: f.normal,
          ...(d?.axis ? { axis: d.axis.direction } : {}),
          ...(d?.radius !== undefined ? { radius: d.radius } : {}),
          neighbours: [...neighbours.get(f.role)!].sort(),
        };
      });
    }
    this.faces.set(key, out);
    return out;
  }

  /** The roles of one body's faces, edges and corners (empty for a body the read lacks). */
  rolesOf(site: BodySite): Set<string> {
    const read = this.reader.stepFile(site.asset, site.up, site.frame, site.factors);
    const t = "error" in read ? undefined : read.shapes[site.solid - 1]?.topology;
    return new Set(t ? [...t.faces, ...t.edges, ...(t.vertices ?? [])].map((x) => x.role) : []);
  }

  /** How the faces of the body at `from` match those at `to`, or null when either is a mesh body or missing. */
  faceMatch(from: BodySite, to: BodySite): FaceMatch | null {
    const key = JSON.stringify([from, to]);
    if (this.matches.has(key)) return this.matches.get(key)!;
    const a = this.facesOf(from), b = this.facesOf(to);
    let m: FaceMatch | null = null;
    if (a && b) {
      const read = this.reader.stepFile(from.asset, from.up, from.frame, from.factors);
      const shape = "error" in read ? undefined : read.shapes[from.solid - 1];
      m = matchFaces(a, b, shape ? diagonal(this.reader.measure(shape.body).bbox) : 0);
    }
    this.matches.set(key, m);
    return m;
  }

  /** The bodies of a read as the matching compares them; `partOf` gives each body's (0-based) product definition. */
  bodiesOf(read: StepFileRead, partOf: ReadonlyMap<number, number>): BodyDesc[] {
    return read.shapes.map((s, k) => {
      const m = this.reader.measure(s.body);
      const mesh = isMeshBody(s.body);
      const name = s.entity === null ? undefined : read.text.named.get(s.entity);
      return {
        solid: k + 1,
        kind: mesh ? "mesh" : s.solid ? "solid" : "surface",
        name: name ?? null,
        part: partOf.get(k) ?? null,
        volume: m.volume_mm3,
        area: m.area_mm2,
        center: m.center_of_mass,
        bbox: m.bbox,
        faces: m.faces,
        triangles: mesh ? triangleCount(s.body.mesh) : null,
      };
    });
  }

  /** The whole read's bounding-box diagonal (the placements' reach is a share of it). */
  extentOf(read: StepFileRead): number {
    let lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const s of read.shapes) {
      const b = this.reader.measure(s.body).bbox;
      lo = [Math.min(lo[0], b.min[0]), Math.min(lo[1], b.min[1]), Math.min(lo[2], b.min[2])];
      hi = [Math.max(hi[0], b.max[0]), Math.max(hi[1], b.max[1]), Math.max(hi[2], b.max[2])];
    }
    return Number.isFinite(lo[0]) ? diagonal({ min: lo, max: hi }) : 0;
  }
}

/** What the matching decided for one import: its new values, and what it kept, added and lost by local name. */
export interface LinkPlan {
  /** The import's new values: `path`, the maps, `next`, and `body_index` for an import of one body. */
  readonly values: { path: string; bodies: { local: string; solid: number; name?: string }[]; parts?: { local: string; product: number }[]; uses?: { local: string; usage: number }[]; next: number; body_index?: number };
  /** Old body local → its body before and after (kept), new bodies by solid, old locals gone. */
  readonly bodies: { readonly kept: ReadonlyMap<string, { readonly from: BodySite; readonly to: BodySite }>; readonly added: readonly string[]; readonly gone: readonly string[] };
  readonly parts: { readonly kept: readonly string[]; readonly added: readonly string[]; readonly gone: readonly string[] };
  readonly placements: { readonly kept: readonly string[]; readonly added: readonly string[]; readonly gone: readonly string[] };
}

/** An import the update leaves as it was: its one body (`body_index`) is not in the new file, or a file does not read. */
export interface LinkPlanFailure {
  readonly error: string;
}

/** The part each body (0-based) belongs to in `plan`, the top's own bodies under the top. */
function partsOfBodies(plan: StepPlan | null): Map<number, number> {
  const out = new Map<number, number>();
  for (const [pd, p] of plan?.parts ?? []) for (const k of p.bodies) out.set(k, pd);
  return out;
}

/** The frame an import_body step of body `k` reads in: a part's own below the top, the file's in the top and flat. */
function frameOf(plan: StepPlan | null, partOf: ReadonlyMap<number, number>, k: number): StepFrame {
  return plan && partOf.get(k) !== plan.top ? "part" : "file";
}

/** The old side's local names, as the import's builder gave them: from its maps, else by place and entity number. */
function oldLocal(maps: LocalMaps | null, kind: "body" | "part" | "use", n: number): string | undefined {
  if (!maps) return `${kind}-${kind === "body" ? n : tag(n)}`;
  return kind === "body" ? maps.bodies.get(n)?.local : kind === "part" ? maps.parts.get(n) : maps.uses.get(n);
}

const translation = (m: readonly number[]): Vec3 => [m[3] ?? 0, m[7] ?? 0, m[11] ?? 0];

/**
 * The matching of one import, old file against new: parts by name, part number and bodies; placements by name and
 * place; bodies by solid name and geometry, within each matched part; and the maps written so the builder keeps each
 * matched local. `values` are the import's values now (numbers evaluated), `path` the new asset, `bodyIndex` a
 * `body_index` sent with it (a place in the new file), `names` the names the import's body steps hold now by local.
 */
export function planLinkUpdate(matcher: LinkMatcher, values: InsertStepParams, path: string, bodyIndex: number | undefined, names: ReadonlyMap<string, string>, extra: Readonly<Record<string, unknown>> = {}): LinkPlan | LinkPlanFailure {
  const up: StepUp = values.up ?? "z";
  // The other values an amend changes with the file (flatten, up, body_index cleared): the new file is read with them.
  const newValues = { ...values, ...extra, path, ...(bodyIndex !== undefined ? { body_index: bodyIndex } : {}) } as InsertStepParams;
  for (const [k, v] of Object.entries(newValues)) if (v === null) delete (newValues as Record<string, unknown>)[k];
  const newUp: StepUp = newValues.up ?? "z";
  const [factors, newFactors] = [values.complex_unit_factors === true, newValues.complex_unit_factors === true];
  const oldFile = matcher.read(values.path, up, "file", factors);
  if ("error" in oldFile) return { error: `the copy kept of the file does not read: ${oldFile.error}` };
  const newFile = matcher.read(path, newUp, "file", newFactors);
  if ("error" in newFile) return { error: `the new file does not read: ${newFile.error}` };
  const oldPlan = importPlan(values, oldFile.plan);
  const maps = localMaps(values);
  const oldPartOf = partsOfBodies(oldPlan);
  const oldAll = matcher.bodiesOf(oldFile, oldPartOf);
  // Each body as its step reads it: a part's own frame below the top (the geometry a moved placement does not touch).
  const geometry = (asset: string, readUp: StepUp, byFactors: boolean, plan: StepPlan | null, partOf: ReadonlyMap<number, number>, all: BodyDesc[]): BodyDesc[] => {
    if (!plan) return all;
    const parted = matcher.read(asset, readUp, "part", byFactors);
    if ("error" in parted) return all;
    const inPart = matcher.bodiesOf(parted, partOf);
    return all.map((b, k) => (frameOf(plan, partOf, k) === "part" ? inPart[k] ?? b : b));
  };
  const oldBodies = geometry(values.path, up, factors, oldPlan, oldPartOf, oldAll);
  // The old bodies the import generated: one with body_index; in an assembly, each part's own (a part placed again is
  // read again by the kernel, a body the builder makes no step of); else all.
  const madeOf = (plan: StepPlan | null, all: BodyDesc[]): BodyDesc[] => (plan ? all.filter((b) => partsOfBodies(plan).has(b.solid - 1)) : all);
  const generated = values.body_index !== undefined && !oldPlan ? oldBodies.filter((b) => b.solid === values.body_index! + 1) : madeOf(oldPlan, oldBodies);
  let next = values.next ?? 1;
  for (const l of [...(maps?.bodies.values() ?? [])].map((b) => b.local).concat([...(maps?.parts.values() ?? []), ...(maps?.uses.values() ?? [])])) {
    const m = LOCAL_NUMBER.exec(l);
    if (m) next = Math.max(next, Number(m[1]) + 1);
  }
  // Without maps the old locals are numbered by place (bodies) and by STEP entity (parts, placements): a new local takes a
  // number none of them holds.
  if (!maps) {
    for (const b of generated) next = Math.max(next, b.solid + 1);
    for (const [pd, p] of oldPlan?.parts ?? []) {
      if (pd >= 0) next = Math.max(next, pd + 1);
      for (const u of p.uses) if (u.id >= 0) next = Math.max(next, u.id + 1);
    }
  }
  const fresh = (kind: "body" | "part" | "use") => `${kind}-${next++}`;
  const site = (asset: string, plan: StepPlan | null, partOf: ReadonlyMap<number, number>, solid: number): BodySite => {
    const old = asset === values.path && plan === oldPlan;
    return { asset, solid, frame: frameOf(plan, partOf, solid - 1), up: old ? up : newUp, factors: old ? factors : newFactors };
  };

  // One body on its own (body_index): the one sent, else the old body found again among all the new file's.
  if (values.body_index !== undefined && newValues.body_index !== undefined && !oldPlan) {
    const old = generated[0];
    const newAll = matcher.bodiesOf(newFile, new Map());
    const local = old ? oldLocal(maps, "body", old.solid) ?? fresh("body") : fresh("body");
    let solid: number | undefined;
    if (bodyIndex !== undefined || newValues.body_index !== values.body_index) solid = newValues.body_index! + 1;
    else if (old) solid = matchBodies([old], newAll).get(old.solid);
    if (solid === undefined || solid > newAll.length) return { error: `its body (body ${values.body_index + 1} of the copy kept) is not found in the new file: the import keeps its copy; pick the body with body_index` };
    // Another body of the same file is another body: a step of its own, the old one gone.
    if (old && path === values.path && newUp === up && solid !== old.solid) {
      const other = fresh("body");
      return {
        values: { path, bodies: [{ local: other, solid }], next, body_index: solid - 1 },
        bodies: { kept: new Map(), added: [other], gone: [local] },
        parts: { kept: [], added: [], gone: [] },
        placements: { kept: [], added: [], gone: [] },
      };
    }
    const name = names.get(local);
    const kept = new Map<string, { from: BodySite; to: BodySite }>();
    if (old) kept.set(local, { from: site(values.path, null, new Map(), old.solid), to: site(path, null, new Map(), solid) });
    return {
      values: { path, bodies: [{ local, solid, ...(name !== undefined ? { name } : {}) }], next, body_index: solid - 1 },
      bodies: { kept, added: old ? [] : [local], gone: [] },
      parts: { kept: [], added: [], gone: [] },
      placements: { kept: [], added: [], gone: [] },
    };
  }

  const newPlan = importPlan(newValues, newFile.plan);
  const newPartOf = partsOfBodies(newPlan);
  const newAllBodies = geometry(path, newUp, newFactors, newPlan, newPartOf, matcher.bodiesOf(newFile, newPartOf));
  const newBodies = madeOf(newPlan, newAllBodies);
  const bodyMap = new Map<number, number>();
  const partMap = new Map<number, number>();
  const useMap = new Map<number, number>();
  if (oldPlan && newPlan) {
    // Parts by name, part number, then the bodies they hold (a match across the whole import votes).
    const describe = (plan: StepPlan): PartDesc[] => [...plan.parts].filter(([pd]) => pd !== plan.top).map(([pd, p]) => ({ product: pd, name: p.name, number: p.number ?? "", bodies: p.bodies.map((k) => k + 1) }));
    const votes = matchBodies(generated, newBodies);
    for (const [o, n] of matchParts(describe(oldPlan), describe(newPlan), votes)) partMap.set(o, n);
    partMap.set(oldPlan.top, newPlan.top);
    // Bodies within each matched part, in the part's own frame.
    for (const [o, n] of partMap) {
      const ob = oldPlan.parts.get(o)!.bodies.map((k) => oldBodies[k]!), nb = newPlan.parts.get(n)!.bodies.map((k) => newAllBodies[k]!);
      for (const [a, b] of matchBodies(ob, nb)) bodyMap.set(a, b);
    }
    // Placements of a matched part in a matched parent, by name, then by where they stand (a share of the file's size).
    const reach = MATCH.placementReach * Math.max(matcher.extentOf(oldFile), 1e-9);
    for (const [o, n] of partMap) {
      const ou = oldPlan.parts.get(o)!.uses, nu = newPlan.parts.get(n)!.uses;
      for (const child of new Set(ou.map((u) => u.child))) {
        const target = partMap.get(child);
        if (target === undefined) continue;
        const desc = (u: (typeof ou)[number]): UseDesc => ({ usage: u.id, child: u.child, name: u.name ?? String(u.id), at: translation(u.placement) });
        for (const [a, b] of matchUses(ou.filter((u) => u.child === child).map(desc), nu.filter((u) => u.child === target).map(desc), reach)) useMap.set(a, b);
      }
    }
  } else {
    // Flat on either side: no parts, the bodies matched across the whole import.
    for (const [a, b] of matchBodies(generated, newBodies)) bodyMap.set(a, b);
  }

  // The new maps: a matched entry keeps its old local (and a body its name), a new one takes the next number.
  const back = new Map([...bodyMap].map(([a, b]) => [b, a]));
  const kept = new Map<string, { from: BodySite; to: BodySite }>();
  const bodies: LinkPlan["values"]["bodies"] = [];
  const addedBodies: string[] = [];
  for (const b of newBodies) {
    const from = back.get(b.solid);
    const was = from !== undefined ? oldLocal(maps, "body", from) : undefined;
    const local = was ?? fresh("body");
    const name = was !== undefined ? names.get(was) : undefined;
    bodies.push({ local, solid: b.solid, ...(name !== undefined ? { name } : {}) });
    if (was !== undefined) kept.set(was, { from: site(values.path, oldPlan, oldPartOf, from!), to: site(path, newPlan, newPartOf, b.solid) });
    else addedBodies.push(local);
  }
  let goneBodies = generated.filter((b) => !bodyMap.has(b.solid)).map((b) => oldLocal(maps, "body", b.solid)).filter((l): l is string => l !== undefined);
  const out: LinkPlan["values"] = { path, bodies, next: 0 };
  // A body_index sent to an import that took every body: the one body at that place in the new file stays (its local
  // the old body's it matched, if any), the others go.
  if (newValues.body_index !== undefined && values.body_index === undefined) {
    const solid = newValues.body_index + 1;
    if (solid > newBodies.length) return { error: `body_index ${newValues.body_index}: the new file holds ${newBodies.length} ${newBodies.length === 1 ? "body" : "bodies"}` };
    const one = bodies.filter((b) => b.solid === solid);
    goneBodies = [...goneBodies, ...bodies.filter((b) => b.solid !== solid && kept.has(b.local)).map((b) => b.local)];
    for (const b of bodies) if (b.solid !== solid) kept.delete(b.local);
    out.bodies = one;
    out.body_index = newValues.body_index;
    addedBodies.splice(0, addedBodies.length, ...addedBodies.filter((l) => one.some((b) => b.local === l)));
  }
  const parts = { kept: [] as string[], added: [] as string[], gone: [] as string[] };
  const placements = { kept: [] as string[], added: [] as string[], gone: [] as string[] };
  if (newPlan) {
    const partBack = new Map([...partMap].map(([a, b]) => [b, a]));
    const useBack = new Map([...useMap].map(([a, b]) => [b, a]));
    out.parts = [];
    out.uses = [];
    for (const [pd, p] of newPlan.parts) {
      if (pd !== newPlan.top) {
        const from = partBack.get(pd);
        const was = from !== undefined ? oldLocal(maps, "part", from) : undefined;
        const local = was ?? fresh("part");
        out.parts.push({ local, product: pd });
        (was !== undefined ? parts.kept : parts.added).push(local);
      }
      for (const u of p.uses) {
        const from = useBack.get(u.id);
        const was = from !== undefined ? oldLocal(maps, "use", from) : undefined;
        const local = was ?? fresh("use");
        out.uses.push({ local, usage: u.id });
        (was !== undefined ? placements.kept : placements.added).push(local);
      }
    }
  }
  if (oldPlan) {
    for (const pd of oldPlan.parts.keys()) if (pd !== oldPlan.top && !partMap.has(pd)) parts.gone.push(oldLocal(maps, "part", pd) ?? `part-${tag(pd)}`);
    for (const p of oldPlan.parts.values()) for (const u of p.uses) if (!useMap.has(u.id)) placements.gone.push(oldLocal(maps, "use", u.id) ?? `use-${tag(u.id)}`);
  }
  out.next = next;
  return { values: out, bodies: { kept, added: addedBodies, gone: goneBodies }, parts, placements };
}

/** An imported face's role as the import names it (replicad.ts readStep). */
const IMPORTED_FACE = /^f[1-9][0-9]*$/u;

/**
 * A reference's role in the new files: each imported face it names (`f7`, an operand's `<import>:f7`, an edge's or a
 * corner's faces) replaced by its match, the parts of an edge or corner sorted as the kernel names them. `matches` holds
 * the face match of each changed import the reference's sources name, by the import's step id; a step's qualifier or a
 * role's own prefix (`seam:f3`, `side:l1`) keeps its head and maps what follows. Null when a face did not match, or a
 * bare face may belong to more than one changed import. `moved`: one of its faces matched in the moved tier. Whether the role still names one entity is the caller's
 * check (its topology before and after).
 */
export function mapRole(role: string, matches: ReadonlyMap<string, FaceMatch>, isStep?: (id: string) => boolean): { role: string; moved: boolean } | null {
  if (role.includes("#") || role.startsWith("edge:")) return null;
  let moved = false;
  const only = matches.size === 1 ? [...matches.values()][0]! : null;
  const face = (m: FaceMatch, f: string): string | null => {
    const to = m.map.get(f);
    if (to !== undefined && m.moved.has(f)) moved = true;
    return to ?? null;
  };
  const part = (p: string, depth: number): string | null => {
    if (depth > 32) return null;
    const colon = p.indexOf(":");
    if (colon > 0) {
      const head = p.slice(0, colon), rest = p.slice(colon + 1);
      const m = matches.get(head);
      if (m) {
        if (!IMPORTED_FACE.test(rest)) return null;
        const to = face(m, rest);
        return to === null ? null : `${head}:${to}`;
      }
      // Another, unchanged step's qualifier (e.g. a second operand of a boolean): keep verbatim, never apply another
      // import's FaceMatch to its faces.
      if (isStep?.(head)) return p;
      // A role's own prefix (`seam:f3`, a closed wall's seam on face f3; `side:l1`): what follows is mapped as a role of
      // its own, so an imported face under a prefix moves with its face.
      const to = part(rest, depth + 1);
      return to === null ? null : `${head}:${to}`;
    }
    if (!IMPORTED_FACE.test(p)) return p;
    if (matches.size === 0) return p;
    return only ? face(only, p) : null;
  };
  const parts = role.split("|").map((p) => part(p, 0));
  if (parts.some((p) => p === null)) return null;
  return { role: parts.length === 1 ? parts[0]! : (parts as string[]).slice().sort().join("|"), moved };
}

/** A role numbered as the sibling of another that names the same faces: `fA|fB#2` (replicad.ts numberRepeats). */
const SIBLING = /^(.+\|.+)#([1-9][0-9]*)$/u;

/**
 * A reference into a changed import as it reads in the new file, or null (it stays a conflict): its role mapped by
 * mapRole, and then what mapRole cannot do alone, read off the step's topology before the update (`before`) and after it
 * (`after`). A reference by index is given here as the role it meant when its step landed (the caller's, from what the
 * step recorded: a fillet's edge picks); one with no role stays a conflict, as an index alone does not say whether it
 * counts faces or edges.
 * - An edge or a corner that shares its faces with another (`fA|fB` and `fA|fB#2`, numbered in position order, so a
 *   new file may number them the other way) is the one of its new siblings nearest where it was, moved as its faces
 *   moved; the siblings must be as many as before and the nearest clearly nearest.
 * The role must name an entity of `after`.
 */
export function mapReference(ref: EntityRef, matches: ReadonlyMap<string, FaceMatch>, before: Topology | undefined, after: Topology | undefined, isStep?: (id: string) => boolean): { role: string; moved: boolean } | null {
  const role = ref.role;
  if (!after || role === undefined) return null;
  const sib = SIBLING.exec(role);
  const base = sib ? sib[1]! : role;
  if (base.includes("#")) return null;
  const mapped = mapRole(base, matches, isStep);
  if (!mapped) return null;
  const bars = base.split("|").length - 1;
  const list = <T extends { readonly role: string }>(t: Topology | undefined, kind: "faces" | "edges" | "vertices"): readonly T[] => ((t?.[kind] ?? []) as unknown as readonly T[]);
  const kind = bars === 0 ? "faces" : bars === 1 ? "edges" : "vertices";
  const of = (t: Topology | undefined, r: string) => list<{ role: string; midpoint?: Vec3; point?: Vec3; center?: Vec3 }>(t, kind).filter((x) => x.role === r || (x.role.startsWith(`${r}#`) && SIBLING.exec(x.role)?.[1] === r));
  const now = of(after, mapped.role);
  if (bars === 0 || (!sib && now.length <= 1 && of(before, base).length <= 1)) return now.some((x) => x.role === mapped.role) ? mapped : null;
  // Siblings: the one nearest where the reference's entity was, moved as its faces moved.
  const was = of(before, base);
  if (was.length !== now.length || now.length < 2) return null;
  const at = (x: { midpoint?: Vec3; point?: Vec3; center?: Vec3 }): Vec3 | undefined => x.midpoint ?? x.point ?? x.center;
  const old = was.find((x) => x.role === role);
  const from = old && at(old);
  if (!from) return null;
  // How its faces moved: the mean shift of each face the role names, from its old place to its match's.
  const mappedParts = mapped.role.split("|");
  const shift: [number, number, number] = [0, 0, 0];
  let n = 0;
  for (const p of base.split("|")) {
    const q = mapRole(p, matches, isStep)?.role;
    const a = before?.faces.find((f) => f.role === p)?.center, b = q !== undefined && mappedParts.includes(q) ? after.faces.find((f) => f.role === q)?.center : undefined;
    if (!a || !b) continue;
    for (let k = 0; k < 3; k++) shift[k] = shift[k]! + (b[k]! - a[k]!);
    n++;
  }
  if (!n) return null;
  const target: Vec3 = [from[0] + shift[0] / n, from[1] + shift[1] / n, from[2] + shift[2] / n];
  const dist = (p: Vec3, q: Vec3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  const ranked = now.map((x) => ({ role: x.role, d: at(x) ? dist(at(x)!, target) : Infinity })).sort((x, y) => x.d - y.d);
  // Clearly the one: nearer than a quarter of the gap between it and any other sibling.
  const best = ranked[0]!;
  const p = now.find((x) => x.role === best.role)!;
  const gap = Math.min(...now.filter((x) => x !== p).map((x) => (at(x) && at(p) ? dist(at(x)!, at(p)!) : Infinity)));
  if (!Number.isFinite(best.d) || !(best.d < gap / 4)) return null;
  return { role: best.role, moved: mapped.moved };
}

/** What Update Links answers per import (decision 56): its component, the file, and what the matching kept, added and lost. */
export interface LinkReport {
  readonly component: string;
  readonly name: string;
  readonly step: string;
  readonly file: string | null;
  readonly parts: { readonly kept: readonly string[]; readonly new: readonly string[]; readonly gone: readonly string[] };
  readonly placements: { readonly kept: readonly string[]; readonly new: readonly string[]; readonly gone: readonly string[]; readonly user_moved: readonly string[] };
  readonly bodies: { readonly kept: readonly string[]; readonly new: readonly string[]; readonly gone: readonly string[] };
  readonly faces: { readonly kept: number; readonly moved: number; readonly new: number; readonly gone: number };
  /** Each part property of the top product the new file changed, and whether a value the user set hides it. */
  readonly properties: readonly { readonly property: string; readonly from: string | null; readonly to: string | null; readonly hidden: boolean }[];
  /** The steps whose references into the import are conflicts after the update, to be picked again. */
  readonly conflicts: readonly string[];
  /** Each reference rebound to a face that moved (within tolerance): the step, its role before and after. */
  readonly moved_refs: readonly { readonly step: string; readonly from: string; readonly to: string }[];
}
