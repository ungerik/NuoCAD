// browser.find and browser.show_hidden_at. Their ids are upstream's (crates/engine/src/cmd/browser.rs at
// ca999a7d371d45aae4e5380d6d927442a1d949fd), their interfaces NuoCAD's own (docs/plans/2027-01-01-agent-command-interfaces.md):
// a match comes with the reference the next call takes instead of a row of a tree, and a hidden body is told of, never shown.
// Upstream's rule for the text of a search is kept: without * or ? it is what the name holds, with them the whole name.

import type { Vec3 } from "../../geom/types.js";
import { dot, unit } from "../../geom/vec3.js";
import { isMeshBody } from "../../kernel/meshbody.js";
import { MAX_ID_CHARS, ROOT_COMPONENT } from "../../log/document.js";
import { withContext } from "../agent/host.js";
import { groupsOf } from "../agent/history.js";
import { placesOf, targetSchema, type Target } from "../agent/looked.js";
import { crossingsOf, meetsBox } from "../agent/rays.js";
import { faceRefsOf, measured, plain, unknownBody, worldOf } from "../entities.js";
import { badParams, fail, ok, unresolvedReference } from "../errors.js";
import { componentInstances, componentNameOf, occurrenceName, placementLabel } from "../occurrences.js";
import { defineCommand } from "../registry.js";
import { array, count, flag, integer, nullable, number, object, oneOf, optional, point3, string, text, type Infer } from "../schema.js";
import { featuresOf } from "../timeline.js";
import { ref } from "./model.js";

const KINDS = ["component", "body", "sketch", "construction", "canvas", "feature", "group", "view", "joint"] as const;
type Kind = (typeof KINDS)[number];
const MAX_FOUND = 1000;

const match = object({
  kind: oneOf(KINDS),
  what: optional(string("more closely: plane, axis or point of a construction, the command of a feature, solid or mesh of a body")),
  name: string("its name; a further placement's as the world names it, \"Block (Bracket:2)\""),
  id: string("what stays when it is renamed: the id of the step that made it, of a component, a group; a saved view goes by its name"),
  component: optional(string("the component it belongs to, by id; absent for the design's own")),
  path: array(string(), {}, "the placement it stands in, occurrence ids from the design down; empty in the design itself"),
  placed: flag("false: its component stands nowhere, so this is where it was built"),
  ref: nullable(targetSchema, "what later calls take as a target (view.normal_to, view.save); null: it has no place of its own"),
  status: optional(string("of a feature: ok, suppressed, failed …")),
});

/** Whether a name is what `text` asks for. */
function matcher(asked: string): (name: string) => boolean {
  const low = asked.toLowerCase();
  if (!/[*?]/.test(low)) return (name) => name.toLowerCase().includes(low);
  // By hand, not by a regular expression: a pattern of many stars would take one for ever.
  return (name) => {
    const s = [...name.toLowerCase()], p = [...low];
    let i = 0, k = 0, star = -1, from = 0;
    while (i < s.length) {
      if (k < p.length && (p[k] === "?" || p[k] === s[i]) && p[k] !== "*") i++, k++;
      else if (p[k] === "*") (star = k++), (from = i);
      else if (star >= 0) (k = star + 1), (i = ++from);
      else return false;
    }
    while (p[k] === "*") k++;
    return k === p.length;
  };
}

export const browserFind = defineCommand({
  id: "browser.find",
  effects: "read-only",
  summary: "Finds what the design holds by name and kind: components, bodies, sketches, construction geometry, canvases, features, groups, saved views and joints, every placement by itself, each with the reference later calls take.",
  params: object({
    text: optional(text(256, "what the name holds, in any letter case; with * (any text) or ? (any one character) it must match the whole name; an id finds what has it")),
    kinds: optional(array(oneOf(KINDS), { min: 1, max: KINDS.length }, "only these; default every kind. Give `text`, `kinds` or both")),
    component: optional(text(MAX_ID_CHARS, "only what belongs to this component, by id or name (\"root\": to the design itself)")),
    within: optional(array(text(MAX_ID_CHARS), { min: 1, max: 64 }, "only what stands in this placement, occurrence ids from the design down")),
    limit: optional(count(1, MAX_FOUND, "matches listed at most; default 100")),
    offset: optional(count(0, 1_000_000, "matches to pass over, for the next page; default 0")),
  }),
  result: object({
    revision: integer("the design's revision it was read at"),
    found: array(match, {}, "in the order above, and each kind in the design's order"),
    total: integer("all matches"),
    incomplete: flag("whether there are more than are listed: raise `offset`"),
  }),
  supported: ["* and ?", "every placement of a component and of what is in it as a match of its own", "ids as well as names"],
  rejected: ["upstream's `item` for select.set: selection.get and the select commands are about the view"],
  check: (p) => (!p.text?.trim() && !p.kinds ? badParams("browser.find", "/text", "what to look for: `text`, `kinds` or both", p.text) : null),
  read: (p, doc) => {
    const ID = "browser.find", { state, folded } = doc, nameOf = (c: string) => componentNameOf(state, c), asked = p.text?.trim();
    let component: string | null = null;
    if (p.component !== undefined) {
      const hits = p.component === ROOT_COMPONENT ? [ROOT_COMPONENT] : state.components.has(p.component) ? [p.component] : [...state.components.values()].filter((c) => c.name === p.component).map((c) => c.id);
      if (hits.length !== 1) return fail(withContext(badParams(ID, "/component", hits.length ? `one component: ${hits.length} are called that, give the id` : "a component, by id or name, or \"root\"", p.component), { candidates: hits.length ? hits : [ROOT_COMPONENT, ...[...state.components.values()].map((c) => c.name)].slice(0, 50) }));
      component = hits[0]!;
    }
    if (p.within && ![...componentInstances(state.occurrences).values()].flat().some((i) => i.path.length === p.within!.length && i.path.every((x, k) => x === p.within![k]))) return fail({ ...unresolvedReference(p.within, p.within.at(-1)!, [...state.occurrences.keys()], "steps"), what: `no placement ${JSON.stringify(p.within)}`, context: { pointer: "/within", ref: p.within, candidates: [...state.occurrences.keys()].slice(0, 50) } });
    const wanted = new Set<Kind>(p.kinds ?? KINDS), is = asked ? matcher(asked) : () => true, all: Infer<typeof match>[] = [];
    const put = (kind: Kind, row: { what?: string; name: string; id: string; of: string; path: readonly string[]; placed?: boolean; ref: Target | null; status?: string }) => {
      if (!wanted.has(kind) || (component !== null && row.of !== component) || (p.within && !p.within.every((x, k) => row.path[k] === x))) return;
      if (!is(row.name) && row.id !== asked) return;
      all.push({ kind, ...(row.what ? { what: row.what } : {}), name: row.name, id: row.id, ...(row.of !== ROOT_COMPONENT ? { component: row.of } : {}), path: [...row.path], placed: row.placed ?? true, ref: row.ref, ...(row.status ? { status: row.status } : {}) });
    };
    /** Every place of something that belongs to a component; one without, where the component stands nowhere. */
    const everywhere = (of: string, name: string, one: (path: string[] | undefined) => Target | null, row: Omit<Parameters<typeof put>[1], "name" | "of" | "path" | "ref" | "placed">, kind: Kind) => {
      const places = placesOf(doc, of);
      if (!places.length) return put(kind, { ...row, name, of, path: [], placed: false, ref: one(undefined) });
      for (const [k, at] of places.entries()) put(kind, { ...row, name: k === 0 ? name : `${name} (${placementLabel(state.occurrences, nameOf, at.path)})`, of, path: at.path, ref: one(at.path.length ? [...at.path] : undefined) });
    };
    const instances = componentInstances(state.occurrences);
    for (const c of state.components.values()) {
      const places = instances.get(c.id) ?? [];
      if (!places.length) put("component", { name: c.name, id: c.id, of: c.id, path: [], placed: false, ref: null });
      for (const at of places) put("component", { name: occurrenceName(c.name, state.occurrences.get(at.path.at(-1)!)!.number), id: c.id, of: c.id, path: at.path, ref: { occurrence: [...at.path] } });
    }
    for (const b of worldOf(doc).bodies.values()) put("body", { what: isMeshBody(b.body) ? "mesh" : doc.replayer.measure(b.own).closed ? "solid" : "surface", name: b.name, id: b.maker, of: b.component, path: b.path, placed: b.component === ROOT_COMPONENT || b.path.length > 0, ref: { body: b.name } });
    const names = new Map(folded.steps.map((s) => [s.stepId, typeof s.params["name"] === "string" ? s.params["name"] : null]));
    for (const s of state.sketches.values()) everywhere(s.component, names.get(s.stepId) ?? s.stepId, (path) => ({ sketch: s.stepId, ...(path ? { path } : {}) }), { id: s.stepId }, "sketch");
    for (const x of state.planes.values()) everywhere(x.component, x.name, (path) => ({ plane: x.stepId, ...(path ? { path } : {}) }), { id: x.stepId, what: "plane" }, "construction");
    for (const x of state.axes.values()) everywhere(x.component, x.name, (path) => ({ axis: x.stepId, ...(path ? { path } : {}) }), { id: x.stepId, what: "axis" }, "construction");
    for (const x of state.points.values()) everywhere(x.component, x.name, (path) => ({ point: x.stepId, ...(path ? { path } : {}) }), { id: x.stepId, what: "point" }, "construction");
    for (const x of state.canvases.values()) everywhere(state.stepComponent.get(x.id) ?? ROOT_COMPONENT, x.name, () => null, { id: x.id }, "canvas");
    const results = new Map(state.steps.map((s) => [s.stepId, s.status]));
    for (const f of featuresOf(state, folded)) put("feature", { what: f.step.command, name: f.name, id: f.id, of: f.step.component ?? ROOT_COMPONENT, path: [], ref: null, status: folded.rolledBack?.has(f.id) ? "rolled_back" : folded.suppressed?.has(f.id) ? "suppressed" : (results.get(f.id) ?? "ok") });
    for (const g of groupsOf(doc)) put("group", { name: g.name, id: g.group, of: ROOT_COMPONENT, path: [], ref: null });
    for (const v of folded.views?.keys() ?? []) put("view", { name: v, id: v, of: ROOT_COMPONENT, path: [], ref: null });
    for (const j of folded.joints?.values() ?? []) put("joint", { what: j.kind, name: j.name, id: j.id, of: j.component, path: [], ref: null });
    const from = p.offset ?? 0, found = all.slice(from, from + (p.limit ?? 100));
    return ok({ revision: doc.revision, found, total: all.length, incomplete: from + found.length < all.length });
  },
});

const MAX_HITS = 1000;
const end = { point: point3("where, in the world"), distance_mm: number("along the ray from `origin`"), face: nullable(ref, "the face there; null: no name leads to it, or it is a mesh"), face_index: integer("its place in the body's order of faces; of a mesh the triangle") };

export const browserShowHiddenAt = defineCommand({
  id: "browser.show_hidden_at",
  effects: "read-only",
  summary: "Everything a ray passes, in order: which body it meets first, which lie hidden behind it or are hidden in a view, where it enters and leaves each. Reads the exact faces and shows nothing.",
  params: object({
    origin: point3("where the ray starts, in the world, mm"),
    direction: point3("which way it goes, in the world"),
    hidden: optional(array(text(1000), { max: 10_000 }, "bodies that are not shown, by world name (view.state lists those the user hid as hiddenBodies): they count as hidden wherever they lie, and hide nothing")),
    bodies: optional(array(text(1000), { min: 1, max: 10_000 }, "look at these bodies alone; default every body")),
    within_mm: optional(number("how far to look, above 0; default without an end")),
    limit: optional(count(1, MAX_HITS, "passages listed at most; default 100")),
  }),
  result: object({
    revision: integer(),
    origin: point3(),
    direction: point3("unit long"),
    hits: array(
      object({
        body: string("its world name"),
        component: optional(string("its component, by id")),
        path: array(string(), {}, "the placement it stands in"),
        state: oneOf(["first", "behind", "not_shown"], "first: nothing that is shown lies before it; behind: covered by `in_front`; not_shown: named in `hidden`"),
        in_front: array(string(), {}, "the shown bodies the ray meets before it"),
        enter: nullable(object(end), "null: the ray starts inside it"),
        leave: nullable(object(end), "null: the ray ends, or only touches it, or the body is open there"),
        thickness_mm: nullable(number("through the material, this passage alone")),
      }),
      {},
      "one entry each time the ray passes through a body, nearest first",
    ),
    total: integer("all passages"),
    hidden: array(string(), {}, "the hidden bodies on the ray, nearest first"),
    looked_at: integer("bodies whose faces were asked"),
    unread: array(object({ body: string(), why: string() }), {}, "bodies not followed to the end"),
  }),
  supported: ["solids, surface bodies and meshes, where their components place them", "a ray that starts inside a body"],
  rejected: ["showing the body, which upstream does: a picture's `hide` and `isolate` look past what is in front", "sketches and construction geometry: they hide nothing"],
  check: (p) => (!(Math.hypot(...p.direction) > 1e-9) ? badParams("browser.show_hidden_at", "/direction", "a direction that is not zero", p.direction) : p.within_mm !== undefined && !(p.within_mm > 0) ? badParams("browser.show_hidden_at", "/within_mm", "a length above 0", p.within_mm) : null),
  read: (p, doc) => measured("browser.show_hidden_at", () => {
    const world = worldOf(doc), way = plain(unit(p.direction)), reach = p.within_mm ?? Infinity;
    for (const [key, list] of [["hidden", p.hidden], ["bodies", p.bodies]] as const) for (const [k, n] of (list ?? []).entries()) if (!world.bodies.has(n)) return fail(unknownBody(world, n, `/${key}/${k}`));
    const off = new Set(p.hidden), only = p.bodies && new Set(p.bodies), unread: { body: string; why: string }[] = [], passes: Pass[] = [];
    let asked = 0;
    for (const b of world.bodies.values()) {
      if (only && !only.has(b.name)) continue;
      const near = meetsBox(p.origin, way, doc.replayer.measurePlaced(b.own, b.world).bbox);
      if (near === null || near > reach) continue;
      asked++;
      const { crossings, cut } = crossingsOf(doc.replayer, b, p.origin, way);
      if (cut) unread.push({ body: b.name, why: "the ray passes more faces than are followed" });
      const solid = doc.replayer.measure(b.own).closed;
      let open: Pass | null = null;
      for (const c of crossings) {
        if (c.distance > reach) break;
        const into = dot(c.normal, way) < 0, at: End = { point: plain(c.at), distance_mm: c.distance, face: isMeshBody(b.body) ? null : faceRefsOf(doc.replayer, world, b.name, [c.face])[0]!, face_index: c.face };
        // A skin has no inside: each face it passes is a passage of its own.
        if (!solid) passes.push({ body: b.name, component: b.component, path: b.path, from: c.distance, enter: at, leave: null });
        else if (into || !open) {
          // A face that looks along the ray with no way in before it: the ray began inside.
          const pass: Pass = { body: b.name, component: b.component, path: b.path, from: into ? c.distance : 0, enter: into ? at : null, leave: into ? null : at };
          if (!into && passes.some((x) => x.body === b.name)) (pass.enter = at), (pass.leave = null), (pass.from = c.distance);
          passes.push(pass);
          open = into ? pass : null;
        } else (open.leave = at), (open = null);
      }
    }
    passes.sort((a, b) => a.from - b.from || (a.body < b.body ? -1 : 1));
    const seen: string[] = [], hits = passes.map((x) => {
      const hides = off.has(x.body), in_front = seen.filter((n) => n !== x.body);
      if (!hides && !seen.includes(x.body)) seen.push(x.body);
      const thick = x.leave && (x.enter || x.from === 0) ? x.leave.distance_mm - (x.enter?.distance_mm ?? 0) : null;
      return { body: x.body, ...(x.component !== ROOT_COMPONENT ? { component: x.component } : {}), path: [...x.path], state: hides ? ("not_shown" as const) : in_front.length ? ("behind" as const) : ("first" as const), in_front, enter: x.enter, leave: x.leave, thickness_mm: thick };
    });
    const hidden = [...new Set(hits.filter((h) => h.state !== "first").map((h) => h.body))].filter((n) => off.has(n) || !hits.some((h) => h.body === n && h.state === "first"));
    return ok({ revision: doc.revision, origin: p.origin, direction: way, hits: hits.slice(0, p.limit ?? 100), total: hits.length, hidden, looked_at: asked, unread });
  }),
});

type End = { point: Vec3; distance_mm: number; face: Infer<typeof ref> | null; face_index: number };
type Pass = { body: string; component: string; path: readonly string[]; from: number; enter: End | null; leave: End | null };
