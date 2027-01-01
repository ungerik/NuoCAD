// component.edit_in_place: a linked design changed from the design that shows it. The change runs on a copy of the linked
// design, opened with its whole history; only what comes of it is brought here, as an update of its links. The file itself is
// the host's to write (src/mcp/definition.ts), after this design took the change and while the file still says what it was
// edited from.

import { applyDir, applyPoint, invertRigid, mulMat, type Mat34 } from "../../geom/placement.js";
import { cross, dot, sub } from "../../geom/vec3.js";
import type { Vec3 } from "../../geom/types.js";
import { ROOT_COMPONENT, type FoldedStep } from "../../log/document.js";
import { designContent } from "../../project/content.js";
import { sha256Bytes } from "../../util/sha256.js";
import type { Meta, OpResult } from "../cadops.js";
import { badParams, disabled, fail, ok, type ErrorBase, type Result } from "../errors.js";
import { INSERT_DESIGN } from "../linkedDesign.js";
import type { LinkRecord } from "../commands/file.insert_step.js";
import { EDIT_IN_PLACE } from "../commands/otherDesigns.js";
import { componentBy, sceneNow } from "../joints/change.js";
import { unitOf } from "../joints/exact.js";
import type { JointScene } from "../joints/model.js";
import { placeOf, type PlaceGiven } from "../joints/sides.js";
import { componentInstances, componentNameOf, componentWorld, placementLabel } from "../occurrences.js";
import { substituteRefs } from "../refs.js";
import { withContext, type AgentHost, type DesignLink, type OtherDesign } from "./host.js";
import { harmOf, impactOf } from "./impact.js";
import { lookAt, targetSchema, type Target } from "./looked.js";

const ID = EDIT_IN_PLACE;
/** Placements one answer lists. */
const MAX_PLACES = 200;

export type DefinitionStep =
  | { readonly id: string; readonly params?: Record<string, unknown>; readonly intent?: string }
  | { readonly amend: string; readonly params: Record<string, unknown>; readonly intent?: string }
  | { readonly retract: string; readonly intent?: string };

export interface EditInPlaceParams {
  readonly component?: string;
  readonly occurrence?: PlaceGiven;
  readonly expected_definition: string;
  readonly steps: readonly DefinitionStep[];
  readonly destination?: "file" | "new_file" | "here";
  readonly path?: string;
  readonly update?: "all" | "this";
  readonly breaking?: "refuse" | "keep";
  /** What a host that writes files found of those it may write. */
  readonly host?: readonly HostFile[];
}

/** A file as the host that will write it found it: the one a link reads (`step`), or a new one. */
export interface HostFile {
  readonly step?: string;
  readonly file: string;
  readonly relative?: string;
  /** What the design in it says (designContent); null: nothing yet, or nothing that opens. */
  readonly content: string | null;
  /** Why it can't be written. */
  readonly problem?: string;
}

/** A refusal on its way out of a walk through params. */
class Wrong extends Error {
  constructor(readonly error: ErrorBase) {
    super(error.what);
  }
}

/** The values of a step's params that are taken from here, by the one key of the object that stands for them. */
const IN_CONTEXT = ["$point", "$direction", "$sketch_point"] as const;
type InContext = (typeof IN_CONTEXT)[number];
const inContext = (v: unknown): InContext | null => {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  const keys = Object.keys(v);
  return keys.length === 1 && (IN_CONTEXT as readonly string[]).includes(keys[0]!) ? (keys[0] as InContext) : null;
};
/** A refusal whose way on is no command to run first. */
const unable = (why: string, recovery: string): ErrorBase => {
  const { fix: _fix, ...e } = disabled(ID, why, "");
  void _fix;
  return { ...e, recovery, context: { id: ID, precondition: why } };
};
const round = (v: number): number => { const x = Math.round(v * 1e9) / 1e9; return x === 0 ? 0 : x; };

/** The links that read the same file as `link` does, by whether they read the same copy of it. */
function linksLike(h: AgentHost, link: DesignLink): { readonly same: FoldedStep[]; readonly others: FoldedStep[] } {
  const fileOf = (s: FoldedStep) => (s.params["link"] as LinkRecord | null | undefined)?.file, file = fileOf(link.step), { folded } = h.now();
  const all = folded.steps.filter((s) => s.command === INSERT_DESIGN && !folded.retracted.has(s.stepId) && h.linkOf(String(s.decided?.["component"]))?.step === s);
  return {
    same: all.filter((s) => s.params["path"] === link.step.params["path"] && fileOf(s) === file),
    others: file === undefined ? [] : all.filter((s) => fileOf(s) === file && s.params["path"] !== link.step.params["path"]),
  };
}

export function editInPlace(h: AgentHost, p: EditInPlaceParams, meta: Meta): Result<OpResult> {
  const before = h.now(), { state } = before;
  if (state.openSketch) return fail(disabled(ID, "a sketch is being edited here", "sketch.finish"));
  const no = (pointer: string, expected: string, got: unknown, context: Record<string, unknown> = {}) => fail(withContext(badParams(ID, pointer, expected, got), context));
  const nameOf = (c: string) => componentNameOf(state, c);

  // Which link, and from where it is looked at.
  let scene: JointScene | null = null;
  const world = () => (scene ??= sceneNow(h));
  let path: readonly string[] | null = null, component: string;
  if (p.occurrence !== undefined) {
    const at = placeOf(world(), ID, p.occurrence, "/occurrence");
    if ("error" in at) return fail(at.error);
    if (!at.path.length) return no("/occurrence", "a placement of a linked component, not the design itself", p.occurrence);
    path = at.path;
    component = state.occurrences.get(at.path.at(-1)!)!.component;
    if (p.component !== undefined) {
      const c = componentBy(h, ID, p.component, "/component");
      if ("error" in c) return fail(c.error);
      if (c.component !== component) return no("/occurrence", `a placement of ${nameOf(c.component)}: this is one of ${nameOf(component)}`, p.occurrence);
    }
  } else {
    const c = componentBy(h, ID, p.component!, "/component");
    if ("error" in c) return fail(c.error);
    component = c.component;
  }
  const pointer = p.occurrence !== undefined ? "/occurrence" : "/component", named = p.occurrence ?? p.component;
  const link = h.linkOf(component);
  if (!link) return no(pointer, `a component linked to a design, or one inside it: ${nameOf(component)}'s steps are this design's own (amend, execute), or it is a linked STEP file, which has none`, named);
  const places = componentInstances(state.occurrences).get(component) ?? [];
  const chosen = path ?? (places.length === 1 ? places[0]!.path : null);

  const bytes = h.designBytes(String(link.step.params["path"])), content = bytes ? designContent(bytes) : null;
  if (!bytes || content === null) return fail(disabled(ID, "this design holds no copy of the linked design that opens", "component.update_links"));
  const definition = nameOf(link.component);
  if (p.expected_definition !== content) {
    return fail({ code: "Conflict", what: `${ID}: the copy of ${definition} here says ${content}, not ${p.expected_definition}`, recovery: "read the linked design as it is now (component.links gives its `content`), then send the edit again with that", sideEffects: "none", context: { pointer: "/expected_definition", expected: p.expected_definition, current: content } });
  }

  // Where the change goes.
  const destination = p.destination ?? "file", record = link.step.params["link"] as LinkRecord | null | undefined;
  if (destination === "file" && !record) return no("/destination", `"new_file" or "here": ${definition} is linked to no file, this design alone holds it`, destination);
  const host = destination === "here" ? undefined : p.host?.find((f) => f.step === (destination === "file" ? link.step.stepId : undefined));
  if (destination !== "here" && !host) return fail(unable(`nothing here writes files, so ${destination === "file" ? "the linked file" : "a new file"} can't be changed along with this design`, 'send it with destination: "here", which keeps the changed design in this one alone, or over a server that writes files (nuocad-mcp)'));
  if (host?.problem !== undefined) return fail(withContext(unable(`${host.file} can't be written: ${host.problem}`, 'send it with destination "new_file", or "here", which keeps the changed design in this one alone'), { pointer: "/destination", file: host.file }));
  if (destination === "file" && host!.content !== content) {
    return fail({ code: "Conflict", what: `${ID}: ${host!.file} says something else than the copy of it here, which the edit was made for`, recovery: 'bring the file\'s changes in first (component.update_links), look at the linked design again, then send the edit with its new `content`; or keep the edit out of the file with destination: "here"', sideEffects: "none", context: { pointer: "/destination", file: host!.file, file_content: host!.content, current: content } });
  }

  const opened = h.openDesign(bytes);
  if ("error" in opened) return fail(unable(`the linked design does not open: ${opened.error}`, "open its file and mend it there, then bring it in with component.update_links"));
  const { design } = opened, there = design.host, was = there.now(), wasRevision = there.revision();
  if (was.state.openSketch) return fail(unable(`a sketch is open in ${definition}'s own file`, "finish it in that design, then bring it in with component.update_links"));
  if (link.inner !== null) design.activate(link.inner);

  // The steps, each with what it takes from here put in the linked design's own coordinates.
  const converted: { step: number; pointer: string; from: unknown; value: number[] }[] = [];
  const frameHere = (c: string): Mat34 => {
    if (!chosen) throw new Wrong(withContext(badParams(ID, pointer, `\`occurrence\`: one placement of ${nameOf(component)}, as a step takes a place from here and it stands in ${places.length}`, named), { candidates: places.slice(0, 50).map((i) => i.path) }));
    const s = world(), at = chosen.findIndex((o) => s.doc.state.occurrences.get(o)?.component === link.component);
    const top = (s.places.get(link.component) ?? []).find((i) => i.path.length === at + 1 && i.path.every((o, k) => o === chosen[k]))!.world;
    return c === link.inner ? places.find((i) => i.path.length === chosen.length && i.path.every((o, k) => o === chosen[k]))!.world : mulMat(top, componentWorld(there.now().state.occurrences, c));
  };
  const take = (key: InContext, given: unknown, step: number, at: string): number[] => {
    const where = `/steps/${step}/params${at}/${key}`, s = world();
    let point: Vec3 | null = null, way: Vec3 | null = null;
    if (Array.isArray(given)) {
      if (given.length !== 3 || !given.every((x) => typeof x === "number" && Number.isFinite(x))) throw new Wrong(badParams(ID, where, "[x, y, z] in the world here, or something of this design", given));
      if (key === "$direction") way = given as unknown as Vec3;
      else point = given as unknown as Vec3;
    } else {
      const fault = targetSchema.check(given, where);
      if (fault) throw new Wrong(badParams(ID, fault.pointer, `${fault.expected} (or [x, y, z] in the world here)`, fault.got));
      const l = lookAt(s.doc, s.world, ID, given as Target, where);
      if ("error" in l) throw new Wrong(l.error);
      point = l.at;
      way = l.way ?? l.axis ?? null;
    }
    const sketch = there.now().state.openSketch;
    if (key === "$sketch_point") {
      const k = sketch === null ? undefined : there.now().state.sketches.get(sketch);
      if (!k) throw new Wrong(badParams(ID, where, "a step while a sketch of the linked design is open (sketch.create before it)", given));
      const q = sub(applyPoint(invertRigid(frameHere(k.component)), point!), k.frame.origin), { xDir, normal } = k.frame;
      return [dot(q, xDir), dot(q, cross(normal, xDir))].map(round);
    }
    const back = invertRigid(frameHere(there.activeComponent()));
    if (key === "$point") return applyPoint(back, point!).map(round);
    if (!way || !(Math.sqrt(dot(way, way)) > 1e-9)) throw new Wrong(badParams(ID, where, "something with a direction: a flat or round face, a straight edge or a circle, a sketch, a plane or an axis", given));
    return applyDir(back, unitOf(way)).map(round);
  };
  const taken = (v: unknown, step: number, at: string): unknown => {
    const key = inContext(v);
    if (key) {
      const from = (v as Record<string, unknown>)[key], value = take(key, from, step, at);
      converted.push({ step, pointer: `/steps/${step}/params${at}`, from: { [key]: from }, value });
      return value;
    }
    if (Array.isArray(v)) return v.map((x, k) => taken(x, step, `${at}/${k}`));
    return v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, taken(x, step, `${at}/${k}`)])) : v;
  };

  const done: OpResult[] = [], rows: Record<string, unknown>[] = [];
  const ran = runSteps(design, p, meta, taken, done, rows);
  if (!ran.ok) return ran;
  const now = there.now();
  if (now.state.openSketch) return no(`/steps/${p.steps.length - 1}`, "steps that leave no sketch open: end with sketch.finish", now.state.openSketch);
  const made = design.bytes(), contentNow = designContent(made)!;
  if (there.revision() === wasRevision) return no("/steps", "steps that change the linked design: these leave it as it is", p.steps.length);
  const inside = impactOf(was, now, there.replayer());
  if (p.breaking !== "keep" && harmOf(inside)) return refuseHarm(`in ${definition} itself`, { definition_impact: inside, steps: rows });

  // Every link that reads this copy, or this one alone.
  const { same, others } = linksLike(h, link), all = (p.update ?? (destination === "file" ? "all" : "this")) === "all";
  const go = all ? same : [link.step], stay = [...same.filter((s) => !go.includes(s)), ...others];
  const had = h.assets.has(`assets/${sha256Bytes(made)}.nuocad`);
  const asset = h.addFile(made);
  if (!asset.ok) return asset;
  const to: LinkRecord | null | undefined = destination === "file" ? undefined : destination === "here" ? (record ? null : undefined) : { file: host!.file, ...(host!.relative !== undefined ? { relative: host!.relative } : {}) };
  const componentOf = (s: FoldedStep) => String(s.decided?.["component"]);
  const r = h.unit(meta, (next) => {
    const u = h.linkUpdate(ID, go.map((s) => ({ step: s.stepId, path: asset.value, ...(to !== undefined ? { link: to } : {}) })), next());
    if (!u.ok) return u;
    const lost = u.value.link_update?.failed ?? [];
    if (lost.length) return fail(unable(`${lost[0]!.name} could not take the change: ${lost[0]!.error}`, 'send another edit, or this one with update: "this"'));
    const after = h.now(), impact = impactOf(before, after, h.replayer());
    if (p.breaking !== "keep" && harmOf(impact)) return refuseHarm("here", { impact, definition_impact: inside, steps: rows });
    const instances = componentInstances(after.state.occurrences);
    const stands = go.flatMap((s) => (instances.get(componentOf(s)) ?? []).map((i) => ({ component: componentOf(s), path: [...i.path], label: placementLabel(after.state.occurrences, (c) => componentNameOf(after.state, c), i.path), transform: [...i.world] })));
    const bodyRows = u.value.link_update?.report ?? [];
    return ok({
      ...u.value,
      feature: link.step.stepId,
      component: link.component,
      definition: { name: definition, content_before: content, content: contentNow, revision_before: wasRevision, revision: there.revision(), copy: asset.value, edited_in: link.inner ?? ROOT_COMPONENT },
      steps: rows,
      taken_from_here: converted,
      destination: { kind: destination, ...(host ? { file: host.file } : {}) },
      propagation: {
        updated: go.map((s) => ({ component: componentOf(s), name: nameOf(componentOf(s)), step: s.stepId })),
        left: stay.map((s) => ({ component: componentOf(s), name: nameOf(componentOf(s)), step: s.stepId, why: s.params["path"] === link.step.params["path"] ? "it goes on with the design as it was" : "it reads another copy of the file, from before or after this one: component.update_links brings it up to the file" })),
        report: bodyRows,
      },
      placements: stands.slice(0, MAX_PLACES),
      ...(stands.length > MAX_PLACES ? { placements_omitted: stands.length - MAX_PLACES } : {}),
      definition_impact: inside,
      impact,
      operationId: meta.operationId,
      warnings: [
        ...u.value.warnings,
        ...(u.value.link_update?.warnings ?? []),
        ...(converted.length ? ["what the steps took from here are numbers in the linked design: they do not follow this design when it changes"] : []),
        ...(destination === "file" ? ["an undo here takes the change out of this design, not out of the file, and other designs that link the file keep their copies until their own component.update_links (inspect.where_used finds them)"] : []),
      ],
    } as unknown as OpResult);
  });
  if (!r.ok && !had) h.assets.drop(asset.value);
  return r;

  function refuseHarm(where: string, context: Record<string, unknown>): Result<never> {
    return no("/breaking", `"keep" (what breaks stays, unbuilt, for an amend or a resolve): with "refuse" the edit may break nothing ${where}, and this one does (see \`impact\`)`, p.breaking ?? "refuse", context);
  }
}

/** Runs the steps in the linked design as one change of it. */
function runSteps(design: OtherDesign, p: EditInPlaceParams, meta: Meta, taken: (v: unknown, step: number, at: string) => unknown, done: OpResult[], rows: Record<string, unknown>[]): Result<OpResult> {
  const there = design.host;
  try {
    return there.unit({ ...meta, expected_revision: there.revision() }, (next) => {
      for (const [i, st] of p.steps.entries()) {
        const at = (e: ErrorBase): Result<never> => {
          const inner = typeof e.context?.["pointer"] === "string" && !e.context["pointer"].startsWith("/steps/") ? `/params${e.context["pointer"].replace(/^\/params/, "")}` : "";
          return fail({ ...e, what: `step ${i} in the linked design: ${e.what}`, recovery: `fix step ${i} and send the edit again; nothing was changed`, sideEffects: "none", context: { ...e.context, index: i, pointer: inner ? `/steps/${i}${inner}` : (e.context?.["pointer"] ?? `/steps/${i}`) } });
        };
        const now = there.now();
        if ("id" in st) {
          if (st.id === ID || st.id === "component.extract") return at(badParams(ID, `/steps/${i}/id`, "a command that changes that design alone: this one writes another file", st.id));
          const wrong = design.check({ command: st.id, ...(st.params ? { params: st.params } : {}), ...(st.intent !== undefined ? { intent: st.intent } : {}) }, i);
          if (wrong) return fail({ ...wrong, context: { ...wrong.context, pointer: String(wrong.context?.["pointer"] ?? `/steps/${i}`).replace(/\/command$/, "/id") } });
        } else {
          const key = "amend" in st ? st.amend : st.retract;
          if (!now.folded.steps.some((s) => s.stepId === key && !now.folded.retracted.has(key)) && !key.startsWith("$")) return at(withContext(badParams(ID, `/steps/${i}/${"amend" in st ? "amend" : "retract"}`, "a step of the linked design, by its id there: a face of one of its bodies here names it between the colons of its role", key), { candidates: now.folded.steps.filter((s) => !now.folded.retracted.has(s.stepId)).slice(-50).map((s) => ({ step: s.stepId, command: s.command, intent: s.intent })) }));
        }
        let params: Record<string, unknown>, key = "";
        try {
          params = taken(substituteRefs("params" in st ? (st.params ?? {}) : {}, done as unknown as Record<string, unknown>[]), i, "") as Record<string, unknown>;
          if (!("id" in st)) key = String(substituteRefs("amend" in st ? st.amend : st.retract, done as unknown as Record<string, unknown>[]));
        } catch (e) {
          if (e instanceof Wrong) return fail(withContext(e.error, { index: i }));
          return at(badParams(ID, `/steps/${i}/params`, "a reference $<n> or $<n>.<path> to an earlier step of this edit", e instanceof Error ? e.message : String(e)));
        }
        const r = "id" in st ? there.execute(st.id, params, next(st.intent)) : "amend" in st ? there.amend(key, params, next(st.intent)) : there.retract(key, next(st.intent));
        if (!r.ok) return at(r.error);
        const unbuilt = "retract" in st ? null : design.notBuilt("id" in st ? st.id : "the step", r.value);
        if (unbuilt && p.breaking !== "keep") return at(unbuilt);
        done.push(r.value);
        const { revision: _r, head: _h, operationId: _o, ...said } = r.value as unknown as Record<string, unknown>;
        void _r, void _h, void _o;
        rows.push({ index: i, ...said });
      }
      return ok(done.at(-1)!);
    });
  } catch (e) {
    if (e instanceof Wrong) return fail(e.error);
    throw e;
  }
}
