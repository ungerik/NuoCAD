// The appearance reads (upstream crates/engine/src/cmd/inspect.rs `appearance_library`, `appearance_list`,
// `appearance_chain`, `appearance_copy`, crates/engine/src/cmd/appearance_gestures.rs and crates/engine/src/cmd/render_ui.rs
// `appearance.paint`, `appearance.pick_up`, at b01cd9515700fedc2f2bc2051b472dc93859d65e; behaviour re-implemented from
// reading, see ATTRIBUTION.md). The looks a design gives are kept by appearance.assign, .paste and .replace
// (src/ops/appearance.ts, cadops.ts); these answer from them and change nothing. appearance.copy's look is what
// appearance.paste then gives: the ops keep it for the session (cadops.ts), never in the log.

import { ROOT_COMPONENT } from "../../log/document.js";
import { isMeshBody } from "../../kernel/meshbody.js";
import type { Body } from "../../kernel/types.js";
import { category, DEFAULT_LOOK, LIBRARY, lookParam, sameLook, type BodyLooks, type Look } from "../appearance.js";
import { importedMaterials } from "../importedPaint.js";
import { chainParams, copyParams, favoriteParams, libraryParams, listParams, paintParams, pickUpParams, type ChainTarget } from "../appearance-params.js";
import { resolveComponent } from "../components.js";
import { badParams, fail, ok, type Result } from "../errors.js";
import { defineCommand, type ReadContext } from "../registry.js";
import { bodyMaterial } from "../materials.js";
import { nameOfMaker } from "../requirements.js";
import { array, flag, nullable, number, object, oneOf, optional, string, tuple, union } from "../schema.js";

const lookReply = object({ name: string("the library appearance's name, or the look's label (`Custom` for a plain colour)"), color: string('"#rrggbb"'), opacity: number("0 (clear) to 1 (opaque)") });
const spot = object({ body: string(), point: tuple([number(), number(), number()]) });

export const appearanceLibrary = defineCommand({
  id: "appearance.library",
  effects: "read-only",
  summary: "The plain appearances appearance.assign takes by name: each look with its category.",
  params: libraryParams,
  result: object({ appearances: array(object({ name: string(), color: string(), opacity: number(), category: string() })) }),
  supported: ["upstream's twenty plain appearances (library.rs)"],
  rejected: ["the six PBR finishes and the forty starter recipes: NuoCAD draws no PBR (extensions plan, decision 60)"],
  read: () => ok({ appearances: LIBRARY.map((l) => ({ ...l, category: category(l.name) })) }),
});

/** A target of chain, copy and pick_up as the design has it now: the body (its maker and component) or the component. */
function targetOf(id: string, t: ChainTarget, doc: ReadContext): Result<{ body?: { name: string; maker: string; component: string; face?: number }; component?: string }> {
  if ("component" in t) {
    const c = resolveComponent(doc.state, t.component);
    return "error" in c ? fail(badParams(id, "/target/component", c.error, t.component)) : ok({ component: c.id });
  }
  const b = doc.state.bodies.get(t.body);
  if (!b) return fail(badParams(id, "/target/body", `a body of the design: no body \`${t.body}\``, t.body));
  const face = "face" in t ? (t as { face: number }).face : undefined;
  if (face !== undefined) {
    const faces = doc.replayer.measure(b.body).faces;
    if (face >= faces) return fail(badParams(id, "/target/face", `a face index of ${t.body} below ${faces}`, face));
  }
  return ok({ body: { name: t.body, maker: b.maker, component: b.component, ...(face !== undefined ? { face } : {}) } });
}

/** The chain of a target (upstream AppearanceChain): its own look at each step, in precedence order, and the step that
 *  wins. A component's material step holds a look only when the material of each of its own bodies has that same look. A
 *  body with a colour from the file it came from shows its material's look over it, as NuoCAD's imports bring no
 *  materials: whoever gave it one did so since. */
function chainOf(id: string, target: ChainTarget, doc: ReadContext): Result<{ steps: { step: string; look: Look | null }[]; active: string | null }> {
  const t = targetOf(id, target, doc);
  if (!t.ok) return t;
  const a = doc.state.appearances;
  const steps: { step: string; look: Look | null }[] = [];
  const materialLook = (maker: string) => bodyMaterial(doc.state.materials, maker).look;
  let material: Look | null;
  if (t.value.component !== undefined) {
    const looks = [...doc.state.bodies.values()].filter((b) => b.component === t.value.component).map((b) => materialLook(b.maker));
    material = looks.length && looks.every((l) => sameLook(l, looks[0])) ? looks[0]! : null;
    steps.push({ step: "component", look: a.components.get(t.value.component) ?? null });
  } else {
    const b = t.value.body!;
    material = materialLook(b.maker);
    if (b.face !== undefined) {
      // The face's own look: the design's, never a colour the file it was imported from gives it (outside the chain).
      const shown = doc.state.looks.get(b.name);
      steps.push({ step: "face", look: shown?.importedFaces?.has(b.face) ? null : (shown?.faces.get(b.face) ?? null) });
    }
    steps.push({ step: "body", look: a.bodies.get(b.maker)?.look ?? null }, { step: "component", look: a.components.get(b.component) ?? null });
  }
  steps.push({ step: "material", look: material });
  return ok({ steps, active: steps.find((s) => s.look)?.step ?? null });
}

const chainResult = object({ steps: array(object({ step: oneOf(["face", "body", "component", "material"]), look: nullable(lookReply) })), active: nullable(oneOf(["face", "body", "component", "material"])) });

export const appearanceChain = defineCommand({
  id: "appearance.chain",
  effects: "read-only",
  summary: "Which look a body, a face of it or a component shows: its own at each step (face, body, component, material) in precedence order, and the step that wins.",
  params: chainParams,
  result: chainResult,
  supported: ["{body}, {body, face: index}, {component}"],
  rejected: ["a placed copy's name (no occurrences yet)"],
  read: (p, doc) => chainOf("appearance.chain", p.target, doc),
});

/** The look a target shows (upstream appearance_gestures resolved): its chain's winner, else the colour the file it was
 *  imported from gives the body or the face (outside the chain, as the display's fallback), else upstream's Default. */
function resolved(id: string, target: ChainTarget, doc: ReadContext): Result<{ look: Look }> {
  const c = chainOf(id, target, doc);
  if (!c.ok) return c;
  const won = c.value.steps.find((s) => s.look)?.look;
  if (won) return ok({ look: won });
  const shown = "body" in target ? doc.state.looks.get(target.body) : undefined;
  const face = "face" in target ? (target as { face: number }).face : undefined;
  return ok({ look: (face !== undefined ? shown?.faces.get(face) : undefined) ?? shown?.body ?? DEFAULT_LOOK });
}

export const appearanceCopy = defineCommand({
  id: "appearance.copy",
  effects: "read-only",
  summary: "Copies the look a body, face or component shows, for appearance.paste: kept by the session, not the design.",
  params: copyParams,
  result: object({ look: lookReply }),
  read: (p, doc) => resolved("appearance.copy", p.target, doc),
});

export const appearancePickUp = defineCommand({
  id: "appearance.pick_up",
  effects: "read-only",
  summary: "The look a body, face or component shows (`Default` when none); without a target, asks the app for its sampling tool.",
  params: pickUpParams,
  result: object({ look: optional(lookReply), tool: optional(string('"pick_up" without a target: the app starts its pick-up tool')) }),
  read: (p, doc) => (p.target ? resolved("appearance.pick_up", p.target, doc) : ok({ tool: "pick_up" })),
});

/** The look keys of paint and favorite checked as appearance.assign checks them. */
function lookKeys(id: string, p: Record<string, unknown>, at = ""): Result<Look | null> {
  const r = lookParam(p);
  return "refused" in r ? fail(badParams(id, `${at}${r.refused.pointer}`, r.refused.expected, r.refused.got)) : ok(r.look);
}

export const appearancePaint = defineCommand({
  id: "appearance.paint",
  effects: "read-only",
  summary: "Checks a look for the app's paint tool, which gives it to each face or body clicked (one appearance.assign each); done: true ends the tool.",
  params: paintParams,
  result: object({ look: optional(lookReply), done: optional(flag("true: the paint tool ends")) }),
  read: (p) => {
    if (p.done === true) return ok({ done: true });
    const { done: _done, ...keys } = p;
    const l = lookKeys("appearance.paint", keys);
    if (!l.ok) return l;
    return l.value ? ok({ look: l.value }) : fail(badParams("appearance.paint", "/", "a look: appearance or color", undefined));
  },
});

export const appearanceFavorite = defineCommand({
  id: "appearance.favorite",
  effects: "read-only",
  summary: "Checks a look for the app's favourites (a preference of the app, not the design): the look and whether it is marked.",
  params: favoriteParams,
  result: object({ look: lookReply, favorite: flag() }),
  read: (p) => {
    const l = lookKeys("appearance.favorite", p.look as Record<string, unknown>, "/look");
    if (!l.ok) return l;
    return l.value ? ok({ look: l.value, favorite: p.favorite }) : fail(badParams("appearance.favorite", "/look", "a look: appearance or color", p.look));
  },
});

const importedMaterial = object({
  name: string(),
  color: string('"#rrggbb"; multiplies the colour image where there is one'),
  opacity: number(),
  metalness: number("0 to 1"),
  roughness: number("0 (a mirror) to 1 (matt)"),
  images: array(oneOf(["color", "normal", "surface", "emissive", "occlusion"]), {}, "what images draw: its colour, its bumps, its roughness and metalness, its glow, its shaded corners"),
  triangles: number("how many of the body's triangles have it"),
});

const inDesign = object({
  name: string(),
  color: string(),
  opacity: number(),
  sources: array(oneOf(["assigned", "material", "imported"])),
  bodies: array(string()),
  faces: array(spot),
  components: array(string()),
  material_bodies: array(string()),
  imported_bodies: array(string()),
  imported_faces: array(object({ body: string(), face: number() })),
});

/** The materials a mesh body's file gave it, and whether they show. */
function materialsOf(body: Body, shown: BodyLooks | undefined) {
  if (!isMeshBody(body) || !body.mesh.paint) return {};
  const materials = importedMaterials(body.mesh).map((m) => ({ ...m, images: [...m.images] }));
  return { materials, materials_shown: !shown?.body || shown.source === "imported" };
}

export const appearanceList = defineCommand({
  id: "appearance.list",
  effects: "read-only",
  summary: "The looks the design gives, by look (in_design) and by target; with body, that body's resolved look and its faces'.",
  params: listParams,
  result: object({
    in_design: array(inDesign),
    bodies: array(object({ body: string(), appearance: lookReply })),
    faces: array(object({ body: string(), point: tuple([number(), number(), number()]), appearance: lookReply })),
    components: array(object({ component: string(), appearance: lookReply })),
    inactive_bodies: optional(array(string())),
    body: optional(object({ name: string(), appearance: nullable(lookReply), faces: array(object({ face: number(), appearance: lookReply })), materials: optional(array(importedMaterial, {}, "an imported mesh's own materials, as its file gave them")), materials_shown: optional(flag("whether the body is drawn in them: a look the design gives it covers them")) })),
  }),
  supported: ["body, active_only", "materials of an imported mesh (NuoCAD's)"],
  rejected: ["a placed copy's name (no occurrences yet)"],
  read: (p, doc) => {
    const st = doc.state, a = st.appearances;
    if (p.body != null && !st.bodies.has(p.body)) return fail(badParams("appearance.list", "/body", `a body of the design: no body \`${p.body}\``, p.body));
    const activeOnly = p.active_only === true;
    const inactive: string[] = [];
    const bodies: { body: string; appearance: Look }[] = [];
    for (const [maker, b] of a.bodies) {
      const now = nameOfMaker(st, maker);
      if (now === null) inactive.push(b.body);
      if (now !== null || !activeOnly) bodies.push({ body: now ?? b.body, appearance: b.look });
    }
    bodies.sort((x, y) => (x.body < y.body ? -1 : x.body > y.body ? 1 : 0));
    const faces = a.faces.flatMap((f) => {
      const now = nameOfMaker(st, f.maker);
      return now === null && activeOnly ? [] : [{ body: now ?? f.body, point: [...f.point] as [number, number, number], appearance: f.look }];
    });
    const components = [...a.components].flatMap(([id, look]) => (activeOnly && id !== ROOT_COMPONENT && !st.components.has(id) ? [] : [{ component: id, appearance: look }]));
    // Each look once, with where it is given (upstream LookInDesign): in the order first met.
    const looks: { look: Look; bodies: string[]; faces: { body: string; point: [number, number, number] }[]; components: string[] }[] = [];
    const entry = (l: Look) => looks.find((x) => sameLook(x.look, l)) ?? (looks.push({ look: l, bodies: [], faces: [], components: [] }), looks[looks.length - 1]!);
    for (const b of bodies) entry(b.appearance).bodies.push(b.body);
    for (const f of faces) entry(f.appearance).faces.push({ body: f.body, point: f.point });
    for (const c of components) entry(c.appearance).components.push(c.component);
    // The colours files give that show (upstream shown_unassigned_looks): a body's where no look of the design covers it,
    // each face's where no face look does.
    const imported: { look: Look; bodies: string[]; faces: { body: string; face: number }[] }[] = [];
    const importedEntry = (l: Look) => imported.find((x) => sameLook(x.look, l)) ?? (imported.push({ look: l, bodies: [], faces: [] }), imported[imported.length - 1]!);
    for (const [name, shown] of [...st.looks].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0))) {
      if (shown.source === "imported" && shown.body) importedEntry(shown.body).bodies.push(name);
      for (const k of [...(shown.importedFaces ?? [])].sort((x, y) => x - y)) importedEntry(shown.faces.get(k)!).faces.push({ body: name, face: k });
    }
    for (const x of imported) entry(x.look);
    // The bodies that show their physical material's look.
    const byMaterial = [...st.looks].flatMap(([name, shown]) => (shown.source === "material" ? [{ name, look: shown.body! }] : [])).sort((x, y) => (x.name < y.name ? -1 : 1));
    for (const x of byMaterial) entry(x.look);
    const in_design = looks.map((x) => {
      const from = imported.find((i) => sameLook(i.look, x.look));
      const assigned = x.bodies.length + x.faces.length + x.components.length > 0;
      const material = byMaterial.filter((m) => sameLook(m.look, x.look)).map((m) => m.name);
      const sources = [...(assigned ? ["assigned" as const] : []), ...(material.length ? ["material" as const] : []), ...(from ? ["imported" as const] : [])];
      return { ...x.look, sources, bodies: x.bodies, faces: x.faces, components: x.components, material_bodies: material, imported_bodies: from?.bodies ?? [], imported_faces: from?.faces ?? [] };
    });
    const shown = p.body != null ? st.looks.get(p.body) : undefined;
    const body = p.body != null ? { name: p.body, appearance: shown?.body ?? null, faces: [...(shown?.faces ?? new Map<number, Look>())].sort((x, y) => x[0] - y[0]).map(([face, look]) => ({ face, appearance: look })), ...materialsOf(st.bodies.get(p.body)!.body, shown) } : undefined;
    return ok({ in_design, bodies, faces, components, ...(inactive.length && !activeOnly ? { inactive_bodies: inactive } : {}), ...(body ? { body } : {}) });
  },
});

