// The faces and edges of the design's bodies as the reads for agents list them (model.faces, model.edges, model.select and
// the inspections): the reference {step, role} a command takes for each, what made it, and what the kernel says it is.
//
// Upstream gives each face and edge one persistent name; NuoCAD's is the step that built the body and the role it gave the
// face (docs/design.md). So a row's `ref` stands where upstream's `name` does, and is null where no name leads back to that
// face or edge alone.

import { applyPoint } from "../geom/placement.js";
import { isMeshBody } from "../kernel/meshbody.js";
import { KernelFailure, type Body, type Vec3 } from "../kernel/types.js";
import type { EdgeShape, FaceForm } from "../kernel/generated/api.js";
import { badParams, fail, kernelFailed, unresolvedReference, type ErrorBase, type Result } from "./errors.js";
import { EDGE_BLENDS } from "./edgeRefs.js";
import type { ReadContext } from "./registry.js";
import type { ReplayState, StepPart } from "./replay.js";
import { makerStep } from "./roles.js";
import { featureByKey, featuresOf, groupOf } from "./timeline.js";
import { worldBodies, worldState, type WorldBody } from "./worldBodies.js";

export type Ref = { readonly step: string; readonly role: string };
export type SurfaceWord = "plane" | "cylinder" | "cone" | "sphere" | "torus" | "spline" | "other";
export type CurveWord = "line" | "circle" | "ellipse" | "polyline" | "spline" | "other";
export const SURFACE_WORDS = ["plane", "cylinder", "cone", "sphere", "torus", "spline", "other"] as const;
export const CURVE_WORDS = ["line", "circle", "ellipse", "polyline", "spline", "other"] as const;

export const surfaceWord = (kind: FaceForm["kind"]): SurfaceWord => (kind === "bezier" ? "spline" : (SURFACE_WORDS as readonly string[]).includes(kind) ? (kind as SurfaceWord) : "other");
export const curveWord = (kind: EdgeShape["kind"]): CurveWord => ((CURVE_WORDS as readonly string[]).includes(kind) ? (kind as CurveWord) : "other");

/** The bodies a read looks at: a state as the world shows it, and each body in it by its world name. */
export interface World {
  readonly state: ReplayState;
  readonly bodies: ReadonlyMap<string, WorldBody>;
}

/** `read`, with what the kernel would not measure as a refusal of `id`. */
export function measured<T>(id: string, read: () => Result<T>, recovery = "look at the body named (body.repair closes small gaps), or leave it out"): Result<T> {
  try {
    return read();
  } catch (e) {
    if (!(e instanceof KernelFailure)) throw e;
    return fail(kernelFailed(id, `the kernel could not measure it: ${e.detail}`, recovery, e));
  }
}

/** What finding a body, a face or an edge needs of a read's design: a change has it too, half way through (agent/host.ts). */
export type Scene = Pick<ReadContext, "state" | "folded" | "replayer">;

export function worldOf(doc: Scene, state: ReplayState = doc.state): World {
  const bodies = worldBodies(state, doc.replayer);
  return { state: worldState(state, doc.replayer, bodies), bodies };
}

/** No body `name`: refused with the bodies there are. */
export const unknownBody = (world: World, name: string, pointer = "/body"): ErrorBase => ({ ...unresolvedReference(name, name, [...world.bodies.keys()], "bodies"), context: { pointer, ref: name, candidates: [...world.bodies.keys()] } });

/** The body `name` of `world`, or the refusal: no such body, or a mesh, which has no faces or edges to name. */
export function exactBody(id: string, world: World, name: string, pointer = "/body"): WorldBody | { readonly error: ErrorBase } {
  const b = world.bodies.get(name);
  if (!b) return { error: unknownBody(world, name, pointer) };
  if (isMeshBody(b.body)) return { error: badParams(id, pointer, "an exact body: a mesh body has no faces or edges to name", name) };
  return b;
}

/** The design as it stood right after a feature, for the reads that take `at`: its bodies under the names they had then, its
 *  placements as they are now. */
export function stateAfter(doc: ReadContext, id: string, at: string): { readonly state: ReplayState; readonly name: string } | { readonly error: ErrorBase } {
  const { state, folded } = doc, f = featureByKey(featuresOf(state, folded), folded, at);
  if ("error" in f) return { error: badParams(id, "/at", `a feature of the timeline, by its step id or its name: ${f.error}`, at) };
  const order = new Map(folded.steps.map((s, k) => [s.stepId, k])), last = Math.max(...[...groupOf(folded, f.id)].map((s) => order.get(s) ?? 0));
  const bodies = new Map<string, { readonly body: Body; readonly step: string; readonly maker: string; readonly component: string }>();
  for (const [maker, events] of state.history) {
    const then = events.filter((e) => e.order <= last).at(-1);
    if (then?.body) bodies.set(then.name, { body: then.body, step: then.by, maker, component: then.component });
  }
  // A name leads to where its face was then: the body's moves since are left out.
  const motions = new Map([...state.motions].map(([maker, all]) => [maker, all.filter((m) => m.order <= last)]));
  return { name: f.name, state: { ...state, bodies, motions } };
}

/** The step that made what `role` names on a body of `maker`: the last of the steps the role starts with (a boolean writes
 *  its target's before the tool's own), else the body's own; of a copied body, the step that copied it unless a later one
 *  made the face. `place`: each step's place in the log. */
export function makerOfRole(role: string, maker: string, state: Pick<ReplayState, "copied">, place: ReadonlyMap<string, number>): string {
  const words = role.split(":"), end = words.findIndex((w) => !place.has(makerStep(w)));
  const steps = [maker, ...words.slice(0, Math.max(0, end))].map(makerStep), last = steps.at(-1)!;
  return steps.filter((s) => state.copied.has(s) && place.get(s)! > (place.get(last) ?? 0)).at(-1) ?? last;
}

export interface FaceRow {
  readonly index: number;
  readonly ref: Ref | null;
  /** The step that made it; null for a face without a name. */
  readonly madeBy: string | null;
  readonly form: FaceForm;
}

export interface EdgeRow {
  /** Its place in the body's order of edges, which inspect.edges and a selection give too. */
  readonly index: number;
  readonly ref: Ref | null;
  readonly shape: EdgeShape;
}

/** The feature of the timeline that each step belongs to, by its id and its name. */
export function featureOfStep(doc: Pick<ReadContext, "state" | "folded">): (step: string) => { id: string; name: string } {
  const of = new Map(featuresOf(doc.state, doc.folded).flatMap((f) => [...groupOf(doc.folded, f.id)].map((s) => [s, { id: f.id, name: f.name }] as const)));
  return (step) => of.get(step) ?? { id: step, name: step };
}

type Reads = Pick<ReadContext["replayer"], "ask" | "facesNamed">;

/** The names of the faces of world body `name` by index. */
export function faceRefsOf(rp: Pick<ReadContext["replayer"], "facesNamed">, world: World, name: string, indices: readonly number[]): (Ref | null)[] {
  return indices.map((k) => rp.facesNamed(world.state, name, [k])[0] ?? null);
}

/** Every face of world body `name`, where the world shows it. */
export function faceRows(doc: { readonly replayer: Reads; readonly folded: ReadContext["folded"] }, world: World, name: string): FaceRow[] {
  const b = world.bodies.get(name)!, forms = doc.replayer.ask({ op: "faceForms", body: b.body });
  const place = new Map(doc.folded.steps.map((s, k) => [s.stepId, k]));
  const refs = faceRefsOf(doc.replayer, world, name, forms.map((_, k) => k));
  return forms.map((form, index) => ({ index, ref: refs[index]!, madeBy: refs[index] ? makerOfRole(refs[index]!.role, b.maker, world.state, place) : null, form }));
}

const near = (a: Vec3, b: Vec3, tol = 1e-6): boolean => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;

/** The steps whose names an edge of a body can go by: the last one that named all its edges, then the fillets and chamfers
 *  since, which name the edges they made (as src/runtime/runtime.ts names a pick). */
function namingParts(state: ReplayState, b: WorldBody, partAt: (p: StepPart) => StepPart): { readonly step: string; readonly part: StepPart }[] {
  const order = new Map(state.steps.map((s, k) => [s.stepId, k])), last = order.get(b.step) ?? Infinity;
  const own = [...state.parts].flatMap(([step, parts]) => parts.filter((p) => p.maker === b.maker).map((part) => ({ step, part }))).filter((x) => (order.get(x.step) ?? Infinity) <= last).sort((x, y) => order.get(x.step)! - order.get(y.step)!);
  const command = new Map(state.steps.map((s) => [s.stepId, s.command]));
  let from = own.length - 1;
  while (from > 0 && EDGE_BLENDS.has(command.get(own[from]!.step)!)) from--;
  return own.slice(Math.max(0, from)).map((x) => ({ step: x.step, part: partAt(x.part) }));
}

/** Every edge of world body `name`, where the world shows it. */
export function edgeRows(doc: { readonly replayer: Reads & Pick<ReadContext["replayer"], "partAt"> }, world: World, name: string): EdgeRow[] {
  const b = world.bodies.get(name)!, rp = doc.replayer, shapes = rp.ask({ op: "edgeShapes", body: b.body });
  const own = b.own === b.body ? shapes : rp.ask({ op: "edgeShapes", body: b.own });
  const parts = namingParts(world.state, b, (p) => rp.partAt(p, world.state.motions));
  const refs = new Map<number, Ref>();
  if (parts.length) {
    const [base, ...blends] = parts as [(typeof parts)[number], ...typeof parts];
    /** The edges of the body now that each edge a step named lies on, by the step's own roles. */
    const lies = (x: (typeof parts)[number]): Map<number, string[]> => {
      const out = new Map<number, string[]>(), put = (k: number, role: string) => void (out.get(k)?.push(role) ?? out.set(k, [role]));
      for (const t of x.part.topology.edges) {
        const k = own.findIndex((e) => near(e.mid, t.midpoint));
        if (k >= 0) put(k, t.role);
        else for (const at of rp.ask({ op: "edgesAt", body: b.own, at: t.midpoint })) put(own.findIndex((e) => near(e.mid, at.mid)), t.role);
      }
      return out;
    };
    const now = blends.length ? blends.at(-1)!.part.topology.edges : [];
    const named = parts.map(lies);
    for (const [k, e] of own.entries()) {
      const role = now.find((t) => near(t.midpoint, e.mid))?.role;
      const by = role === undefined ? -1 : named.findIndex((m) => m.get(k)?.includes(role));
      const first = named[0]!.get(k)?.[0];
      if (by >= 0) refs.set(k, { step: parts[by]!.step, role: role! });
      else if (first !== undefined) refs.set(k, { step: base.step, role: first });
    }
  }
  return shapes.map((shape, k) => ({ index: shape.index, ref: refs.get(k) ?? null, shape }));
}

/** Where the centre of face `index` lies in the world: of a flat face on its plane, of a round one on its axis. */
export const centreOf = (b: WorldBody, center: Vec3): Vec3 => (b.own === b.body ? center : applyPoint(b.world, center));

/** -0 as 0, which a normal square to an axis comes with. */
export const plain = (v: Vec3): [number, number, number] => [v[0] + 0, v[1] + 0, v[2] + 0];

/** A face or an edge as a call names it: by reference, or by its place in a named body's order. */
export type Named = Ref | { readonly body: string; readonly index: number };

/** The body and the place in its order of the face or edge `n` names: on body `on` when the call gives one, else on the
 *  first body that has it. */
export function findEntity(doc: Scene, world: World, id: string, kind: "face" | "edge", n: Named, pointer: string, on?: string): { readonly body: string; readonly index: number } | { readonly error: ErrorBase } {
  if ("index" in n) {
    const b = exactBody(id, world, n.body, `${pointer}/body`);
    if ("error" in b) return b;
    const count = kind === "face" ? doc.replayer.ask({ op: "faceForms", body: b.body }).length : Math.max(0, ...doc.replayer.ask({ op: "edgeShapes", body: b.body }).map((e) => e.index + 1));
    return n.index >= 0 && n.index < count ? { body: n.body, index: n.index } : { error: badParams(id, `${pointer}/index`, `one of the ${count} ${kind}s of ${n.body}, counted from 0`, n.index) };
  }
  let why = `no body has an ${kind} of that name`;
  for (const name of on === undefined ? world.bodies.keys() : [on]) {
    if (isMeshBody(world.bodies.get(name)!.body)) continue;
    if (kind === "face") {
      const at = doc.replayer.faceIndexOn(world.state, name, n);
      if ("index" in at) return { body: name, index: at.index };
      if (on !== undefined) why = at.error;
    } else {
      const at = edgeRows(doc, world, name).find((e) => e.ref?.step === n.step && e.ref.role === n.role);
      if (at) return { body: name, index: at.index };
      // A name an earlier step gave it, which later steps did not take up.
      const was = doc.replayer.edgeIndexOn(world.state, name, n);
      if ("index" in was) return { body: name, index: was.index };
      if (on !== undefined) why = was.error;
    }
  }
  return { error: badParams(id, pointer, `a${kind === "edge" ? "n edge" : " face"} as model.${kind}s names it now: ${why.replace("an face", "a face")}`, { step: n.step, role: n.role }) };
}
