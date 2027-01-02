// component.paste_from_design: components and bodies of another design, at a revision of it, put in here as this design's own.
// A component comes with its steps, as component.break_link brings a linked design's, or as what came of them; a body comes
// as its exact shape. That design is opened on its own and stays as it is.

import { IDENTITY_MAT, invertRigid, isPlacement, mulMat, type Mat34 } from "../../geom/placement.js";
import { ROOT_COMPONENT } from "../../log/document.js";
import { isMeshBody } from "../../kernel/meshbody.js";
import { designContent } from "../../project/content.js";
import type { Meta, OpResult } from "../cadops.js";
import { DEFAULT_ROOT_NAME } from "../components.js";
import { worldOf } from "../entities.js";
import { badParams, disabled, fail, ok, type ErrorBase, type Result } from "../errors.js";
import { componentBy, sceneNow } from "../joints/change.js";
import { placeOf, type PlaceGiven } from "../joints/sides.js";
import { componentNameOf, placementLabel } from "../occurrences.js";
import type { WorldBody } from "../worldBodies.js";
import { withContext, type AgentHost } from "./host.js";
import { carryLooks, landShape, stepOf } from "./snapshot.js";

const ID = "component.paste_from_design";

export type PastedObject = { readonly component: string } | { readonly occurrence: PlaceGiven } | { readonly body: string };
export interface PasteFromDesignParams {
  readonly path: string;
  readonly revision?: number;
  readonly source?: string;
  readonly objects: readonly PastedObject[];
  readonly history?: "steps" | "result";
  readonly into?: string;
  readonly placement?: "source" | "origin";
  readonly matrix?: readonly number[];
}

/** One component of the other design and where it is to stand. */
interface Part {
  readonly component: string;
  /** Its places there that come along. */
  readonly at: { readonly path: readonly string[]; readonly world: Mat34 }[];
  readonly object: number;
}

const inside = (path: readonly string[], of: readonly string[]) => of.every((o, k) => path[k] === o);

export function pasteFromDesign(h: AgentHost, p: PasteFromDesignParams, meta: Meta): Result<OpResult> {
  const before = h.now(), { state } = before;
  const no = (pointer: string, expected: string, got: unknown, context: Record<string, unknown> = {}) => fail(withContext(badParams(ID, pointer, expected, got), context));
  if (state.openSketch) return fail(disabled(ID, "a sketch is being edited", "sketch.finish"));

  // Where it goes.
  const to = componentBy(h, ID, p.into ?? h.activeComponent(), "/into");
  if ("error" in to) return fail(to.error);
  const into = to.component;
  if (h.linkOf(into)) return no("/into", `a component whose contents are this design's own: ${componentNameOf(state, into)} shows a linked design, which component.edit_in_place changes`, p.into ?? into);
  const here = sceneNow(h), homes = into === ROOT_COMPONENT ? [{ path: [] as readonly string[], world: IDENTITY_MAT }] : (here.places.get(into) ?? []);
  if (!homes.length) return no("/into", `a component that is placed: ${componentNameOf(state, into)} stands nowhere`, p.into ?? into);
  const shift = (p.matrix as Mat34 | undefined) ?? IDENTITY_MAT, intoHome = mulMat(invertRigid(homes[0]!.world), shift);

  // What comes.
  const bytes = h.designBytes(p.path);
  if (!bytes) return no("/path", "a design file (the MCP server takes a file path), or an asset of this design, assets/<sha256>.nuocad", p.path);
  const opened = h.openDesign(bytes, p.revision);
  if ("error" in opened) return no(opened.pointer ? `/${opened.pointer}` : "/path", opened.error, opened.pointer ? p.revision : p.path);
  const { design } = opened, there = design.host, source = there.now(), src = sceneNow(there), rp = there.replayer();
  const label = p.source ?? (source.state.rootName !== DEFAULT_ROOT_NAME ? source.state.rootName : "another design"), revision = there.revision();
  const world = worldOf({ ...source, replayer: rp });
  const parts: Part[] = [], bodies: { readonly body: WorldBody; readonly object: number }[] = [];
  for (const [i, o] of p.objects.entries()) {
    const at = `/objects/${i}`;
    if ("body" in o) {
      const b = world.bodies.get(o.body);
      if (!b) return no(`${at}/body`, "a body of that design, by its name there", o.body, { candidates: [...world.bodies.keys()].slice(0, 50) });
      if (p.history === "steps") return no(at, `a component, with history: "steps": the steps of ${o.body} are those of ${componentNameOf(source.state, b.component)}${b.component === ROOT_COMPONENT ? " itself, which component.insert_design and component.break_link bring whole" : ""}`, o.body);
      if (isMeshBody(b.body)) return no(`${at}/body`, "an exact body: this one is a mesh (bring the component it is in, with its steps)", o.body);
      bodies.push({ body: b, object: i });
      continue;
    }
    const one = "occurrence" in o ? placeOf(src, ID, o.occurrence, `${at}/occurrence`) : componentBy(there, ID, o.component, `${at}/component`);
    if ("error" in one) return fail(one.error);
    const component = "component" in one ? one.component : one.path.length ? source.state.occurrences.get(one.path.at(-1)!)!.component : ROOT_COMPONENT;
    if (component === ROOT_COMPONENT) return no(at, "a component or a body: the design as a whole comes in with component.insert_design, and its steps with component.break_link after it", "root");
    const places = "path" in one ? [{ path: one.path, world: one.world }] : (src.places.get(component) ?? []);
    if (!places.length) return no(at, `a component that is placed there: ${componentNameOf(source.state, component)} stands nowhere`, o);
    const known = parts.find((x) => x.component === component);
    if (known) known.at.push(...places.filter((x) => !known.at.some((y) => y.path.join() === x.path.join())));
    else parts.push({ component, at: [...places], object: i });
  }
  const at = (w: Mat34): Mat34 => (p.placement === "origin" ? shift : mulMat(intoHome, w));
  for (const part of parts) {
    if (p.placement === "origin") part.at.length = 1;
    const odd = part.at.find((x) => !isPlacement(at(x.world)));
    if (odd) return no(`/objects/${part.object}`, `a component that stands unmirrored: ${placementLabel(source.state.occurrences, (c) => componentNameOf(source.state, c), odd.path)} is a mirror image`, p.objects[part.object]);
  }

  const had = new Set(h.assets.names());
  const landed = h.unit(meta, (next) => {
    const pasted: Record<string, unknown>[] = [], notices: string[] = [], warnings: string[] = [], renamed: { component: string; from: string; to: string }[] = [], features: string[] = [];
    const say = (i: number, e: ErrorBase): Result<never> => fail(withContext(e, { object: i, ...(e.context?.["pointer"] === undefined ? { pointer: `/objects/${i}` } : {}) }));
    for (const part of parts) {
      const name = componentNameOf(source.state, part.component), i = part.object, first = at(part.at[0]!.world), from = `${name}, pasted from ${label} at revision ${revision}`;
      let made: string, row: Record<string, unknown>;
      if (p.history !== "result") {
        const own = design.part(ID, part.component, `/objects/${i}`, p.objects[i]);
        if (!own.ok) return own;
        const asset = h.addFile(own.value.bytes);
        if (!asset.ok) return say(i, asset.error);
        const r = h.bringIn(asset.value, { name, parent: into, transform: first, structure: own.value.structure }, (intent) => next(intent ?? from));
        if (!r.ok) return say(i, r.error);
        const b = r.value;
        made = b.component;
        features.push(...b.features);
        notices.push(...own.value.notices, ...b.notices);
        renamed.push(...b.renamed.map((x) => ({ component: made, ...x })));
        row = { history: "steps", features: b.features.length, parameters: [...b.parameters], ids: Object.fromEntries([...b.ids].filter(([, now]) => now !== made)), joints: [...b.joints], poses: [...b.poses], links: [...b.links] };
        if (b.links.length) notices.push(`${name}: ${b.links.length} of its steps link files, as they did there: component.links names them`);
      } else {
        const c = h.execute("component.create", { name, parent: into, activate: false, transform: [...first] }, next(from));
        if (!c.ok) return say(i, c.error);
        made = c.value.component!;
        const back = invertRigid(part.at[0]!.world), snaps: Record<string, unknown>[] = [];
        for (const b of world.bodies.values()) {
          if (!inside(b.path, part.at[0]!.path) || !b.path.length) continue;
          if (isMeshBody(b.body)) {
            notices.push(`${b.name} is a mesh body and stays: bring ${name} with its steps, or file.save_mesh and file.insert_mesh`);
            continue;
          }
          const s = snapshot(b, mulMat(back, b.world), made, next);
          if (!s.ok) return say(i, s.error);
          snaps.push(s.value);
        }
        if (!snaps.length) return say(i, badParams(ID, `/objects/${i}`, `a component with an exact body: ${name} has none`, p.objects[i]));
        const about = source.state.components.get(part.component)!;
        if (Object.keys(about.metadata).length) {
          const r = h.execute("component.metadata.set", { component: made, values: { ...about.metadata } }, next(`${name}: its part properties`));
          if (!r.ok) notices.push(`its part properties stay there: ${r.error.what}`);
        }
        row = { history: "result", bodies_made: snaps };
      }
      for (const place of part.at.slice(1)) {
        const r = h.execute("occurrence.copy", { component: made, parent: into, transform: [...at(place.world)] }, next(from));
        if (!r.ok) return say(i, r.error);
      }
      const now = h.now().state, stands = [...now.occurrences.values()].filter((o) => o.component === made);
      pasted.push({
        object: i,
        component: made,
        name: componentNameOf(now, made),
        from: { component: part.component, name },
        bodies: [...now.bodies].filter(([, b]) => b.component === made || within(now.components, b.component, made)).map(([n]) => n),
        placements: stands.map((o, k) => ({ occurrence: o.id, from_path: [...(part.at[k]?.path ?? [])], transform: [...o.transform] })),
        ...row,
      });
    }
    for (const { body, object } of bodies) {
      const s = snapshot(body, p.placement === "origin" ? shift : mulMat(intoHome, body.world), into, next);
      if (!s.ok) return say(object, s.error);
      pasted.push({ object, component: into, history: "result", bodies: [s.value["body"]], bodies_made: [s.value] });
    }
    const last = h.reply(meta, state, String(pasted.at(-1)!["component"] === into ? "" : pasted.at(-1)!["component"]));
    return ok({
      ...last,
      source: { path: p.path, ...(p.source !== undefined ? { file: p.source } : {}), name: source.state.rootName, revision, content: designContent(bytes)! },
      into,
      pasted,
      renamed_parameters: renamed,
      notices,
      warnings: [...last.warnings, ...warnings, ...(homes.length > 1 ? [`${componentNameOf(state, into)} stands in ${homes.length} places, and what was pasted into it in each: its place was worked out for the first`] : [])],
    } as unknown as OpResult);

    /** A body of that design landed as its exact shape in `component`, which stands so that `m` takes the body's own frame to it. */
    function snapshot(b: WorldBody, m: Mat34, component: string, nextOf: typeof next): Result<Record<string, unknown>> {
      const body = rp.placedBody(b.own, m), want = h.measure(body), now = h.now();
      const taken = new Set([...now.state.bodies.keys(), ...now.folded.steps.flatMap((s) => (typeof s.params["name"] === "string" ? [s.params["name"]] : []))]);
      let name = b.source;
      for (let k = 2; taken.has(name); k++) name = `${b.source} (${k})`;
      const r = landShape(h, ID, { bytes: stepOf(there, name, body), name, component, want, provenance: { kind: "design", body: b.source, maker: b.maker, step: b.step, revision, file: designContent(bytes!)! } }, nextOf(`${name}, as it is in ${label} at revision ${revision}`));
      if (!r.ok) return r;
      for (const l of carryLooks(h, source, b.source, name, nextOf, m)) notices.push(`${name}: ${l}`);
      return ok({ body: name, from: b.name, maker: b.maker, step: r.value.step, deviation: r.value.deviation });
    }
  });
  if (!landed.ok) for (const name of h.assets.names()) if (!had.has(name)) h.assets.drop(name);
  return landed;
}

/** Whether component `c` is one inside `of`. */
function within(components: ReadonlyMap<string, { readonly parent: string }>, c: string, of: string): boolean {
  for (let x = components.get(c)?.parent, n = 0; x !== undefined && n < 1000; x = components.get(x)?.parent, n++) if (x === of) return true;
  return false;
}
