// body.remove_history, and what it shares with timeline.use_rebuilt: a body's exact shape kept as a step of its own, which
// reads nothing of the steps that built it. The shape goes into the design's files as STEP, as an import's does, and the
// step says where it came from (`provenance`).

import { applyPoint, IDENTITY_MAT, type Mat34 } from "../../geom/placement.js";
import { ROOT_COMPONENT } from "../../log/document.js";
import { isMeshBody } from "../../kernel/meshbody.js";
import type { Body, Measures } from "../../kernel/types.js";
import type { Look } from "../appearance.js";
import type { Meta, OpResult } from "../cadops.js";
import { badParams, disabled, fail, kernelFailed, ok, type Result } from "../errors.js";
import { references } from "../expr.js";
import { assignedMaterial, materialOf } from "../materials.js";
import { withStepHeader } from "../step.js";
import { number, object } from "../schema.js";
import { featuresOf, groupOf, usedBy } from "../timeline.js";
import type { AgentHost } from "./host.js";
import { measuresOf } from "./impact.js";
import type { Provenance } from "./provenance.js";

/** How far a shape written as STEP and read again may measure from itself (relative past 1). */
const SAME = 1e-6;
const near = (a: number | null, b: number | null) => a === b || (a !== null && b !== null && Math.abs(a - b) <= SAME * Math.max(1, Math.abs(a), Math.abs(b)));
export const deviation = (a: Measures, b: Measures) => ({ volume_mm3: a.volume_mm3 === null || b.volume_mm3 === null ? null : Math.abs(a.volume_mm3 - b.volume_mm3), area_mm2: Math.abs(a.area_mm2 - b.area_mm2) });
export const deviationShape = object({ volume_mm3: { ...number("null for a surface body"), check: () => null }, area_mm2: number() }, "how far the copy's measures are from the original's");
export const sameMeasures = (a: Measures, b: Measures): boolean =>
  near(a.volume_mm3, b.volume_mm3) && near(a.area_mm2, b.area_mm2) && a.faces === b.faces && [0, 1, 2].every((i) => near(a.bbox.min[i]!, b.bbox.min[i]!) && near(a.bbox.max[i]!, b.bbox.max[i]!));

/** A body's exact shape as a STEP file's bytes. */
export const stepOf = (h: Pick<AgentHost, "replayer">, name: string, body: Body): Uint8Array =>
  new TextEncoder().encode(withStepHeader(h.replayer().stepText(name, [{ name, body }]), { fileName: `${name}.step` }));

/** Lands the STEP file `bytes`, which holds one body, as the body `name` of `component`, and checks that it measures as
 *  `want`. */
export function landShape(h: AgentHost, id: string, o: { readonly bytes: Uint8Array; readonly name: string; readonly component: string; readonly provenance: Provenance; readonly want: Measures }, meta: Meta): Result<{ step: string; measures: Measures; deviation: ReturnType<typeof deviation> }> {
  const asset = h.addFile(o.bytes);
  if (!asset.ok) return asset;
  const step = h.mintStep();
  const r = h.appendOp("file.import_body", { path: asset.value, solid: 1, name: o.name, provenance: o.provenance }, meta, step, o.component);
  if (!r.ok) return r;
  const made = [...h.now().state.bodies.values()].find((b) => b.maker === step);
  if (!made) return fail(kernelFailed(id, `the shape of ${o.name} could not be read back: ${h.now().state.steps.find((s) => s.stepId === step)?.error ?? "no body came of it"}`, "keep the body as it is"));
  const measures = h.measure(made.body);
  if (!sameMeasures(measures, o.want)) return fail(kernelFailed(id, `the shape of ${o.name} did not come back as it was (${measures.faces} faces, ${measures.volume_mm3 ?? "no"} mm³, against ${o.want.faces} faces, ${o.want.volume_mm3 ?? "no"} mm³)`, "keep the body as it is"));
  return ok({ step, measures, deviation: deviation(measures, o.want) });
}

/** Gives the body `to` the material and the looks the body `from` had in `side`; what could not be given is named. `at`: how
 *  `to` stands to `from`, where it was moved. */
export function carryLooks(h: AgentHost, side: ReturnType<AgentHost["now"]>, from: string, to: string, next: (intent?: string) => Meta, at: Mat34 = IDENTITY_MAT): string[] {
  const b = side.state.bodies.get(from);
  if (!b) return [];
  const lost: string[] = [], give = (id: string, params: Record<string, unknown>, what: string) => {
    const r = h.execute(id, params, next(`${to}: ${what}, as ${from} has it`));
    if (!r.ok) lost.push(`${what}: ${r.error.what}`);
  };
  const t = side.state.materials, ref = assignedMaterial(t, b.maker), material = ref && materialOf(t, ref);
  if (material) give("material.assign", { bodies: [to], material: material.name }, `material ${material.name}`);
  const looks = side.state.looks.get(from), of = (look: Look) => ({ color: look.color, opacity: look.opacity, name: look.name });
  if (looks?.body && looks.source !== "material") give("appearance.assign", { bodies: [to], ...of(looks.body) }, `appearance ${looks.body.name}`);
  for (const [k, look] of looks?.faces ?? []) {
    const point = h.replayer().pointInFace(b.body, k);
    if (point) give("appearance.assign", { faces: [{ body: to, point: applyPoint(at, point) }], ...of(look) }, `a face's appearance ${look.name}`);
  }
  return lost;
}

export interface RemoveHistoryParams {
  readonly body: string;
  readonly name?: string;
  readonly component?: string;
}

/** A copy of a body that reads nothing of its history, beside the body. */
export function removeHistory(h: AgentHost, p: RemoveHistoryParams, meta: Meta): Result<OpResult> {
  const id = "body.remove_history", before = h.now(), { state, folded } = before;
  if (state.openSketch) return fail(disabled(id, `sketch ${state.openSketch} is being edited`, "sketch.finish"));
  const b = state.bodies.get(p.body);
  if (!b) return fail(badParams(id, "/body", `a body of the design: ${[...state.bodies.keys()].join(", ") || "it has none"}`, p.body));
  if (isMeshBody(b.body)) return fail(badParams(id, "/body", "an exact body: a mesh body is kept as its triangles already (file.save_mesh writes them, file.insert_mesh reads them)", p.body));
  const component = p.component ?? b.component;
  if (component !== ROOT_COMPONENT && !state.components.has(component)) return fail(badParams(id, "/component", `a component's id, or "root" for the design: ${[...state.components.keys()].join(", ") || "it has none"}`, p.component));
  const taken = new Set([...state.bodies.keys(), ...folded.steps.flatMap((s) => (typeof s.params["name"] === "string" ? [s.params["name"]] : []))]);
  let name = p.name ?? `${p.body} copy`;
  if (p.name !== undefined ? state.bodies.has(p.name) : false) return fail(badParams(id, "/name", `a name no other body has (${[...state.bodies.keys()].join(", ")})`, p.name));
  for (let n = 2; p.name === undefined && taken.has(name); n++) name = `${p.body} copy ${n}`;

  // What it is built from, which the copy no longer reads.
  const made = h.read("model.body_features", { body: p.body });
  if (!made.ok) return made;
  const features = (made.value as { bodies: { features: { id: string; name: string }[] }[] }).bodies[0]?.features ?? [];
  const steps = new Set(features.flatMap((f) => [...groupOf(folded, f.id)]));
  const parameters = state.parameters.params.map((x) => x.name), read = new Set<string>();
  const texts = (v: unknown): void => {
    if (typeof v === "string") for (const n of references(v)) if (parameters.includes(n)) read.add(n);
    if (Array.isArray(v)) v.forEach(texts);
    else if (v !== null && typeof v === "object") Object.values(v).forEach(texts);
  };
  for (const s of h.stored().steps) if (steps.has(s.stepId)) texts(s.params);
  const ids = new Set(folded.steps.map((s) => s.stepId));
  const files = new Set(folded.steps.filter((s) => steps.has(s.stepId)).flatMap((s) => (JSON.stringify(s.params).match(/assets\/[0-9a-f]{64}\.[a-z0-9]+/g) ?? [])));
  const outside = new Set([...steps].flatMap((s) => [...usedBy(folded.steps.find((x) => x.stepId === s)!, ids)]).filter((s) => !steps.has(s)));
  // What goes on with the original, not with the copy.
  const users = featuresOf(state, folded).filter((f) => !features.some((x) => x.id === f.id) && [...groupOf(folded, f.id)].some((s) => [...usedBy(folded.steps.find((x) => x.stepId === s)!, ids)].some((u) => u === b.maker || steps.has(u))));
  const requirements = state.requirements.filter((r) => JSON.stringify(folded.requirements?.find((x) => x.stepId === r.step)?.params ?? {}).includes(b.maker)).map((r) => r.step);

  return h.unit(meta, (next) => {
    const want = h.measure(b.body);
    const r = landShape(h, id, { bytes: stepOf(h, p.body, b.body), name, component, want, provenance: { kind: "snapshot", body: p.body, maker: b.maker, step: b.step, revision: h.revision() } }, next(`${name}: ${p.body} without its history`));
    if (!r.ok) return r;
    const lost = carryLooks(h, before, p.body, name, next);
    const reply = h.reply(meta, state, r.value.step);
    return ok({
      ...reply,
      body: name,
      component,
      measures: measuresOf(r.value.measures),
      deviation: r.value.deviation,
      provenance: { body: p.body, maker: b.maker, step: b.step, revision: meta.expected_revision },
      no_longer_reads: { features: features.map((f) => ({ feature: f.id, name: f.name })), parameters: [...read], files: [...files], other_steps: [...outside].map((s) => ({ step: s, command: folded.steps.find((x) => x.stepId === s)!.command })) },
      stays_with_original: { features: users.map((f) => ({ feature: f.id, name: f.name })), requirements },
      warnings: [...reply.warnings, ...lost, ...(component === b.component ? [`${name} stands exactly where ${p.body} does: move it, or leave one out of masses and clearances`] : [])],
    } as unknown as OpResult);
  });
}
