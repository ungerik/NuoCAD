// What a design that holds a link takes of the linked design once that is built (linkedDesign.ts): its finished bodies with
// the names of their faces, their looks, materials and threads, its components and where they stand, and what it leaves
// out. Nothing is built here. Part of step A3b of docs/plans/2026-11-18-extensions-mesh-assemblies.md.

import type { Folded } from "../log/document.js";
import type { Topology } from "../kernel/types.js";
import type { ImportedPaint } from "./appearance.js";
import { rolesThrough } from "./bodyMotion.js";
import { isText } from "./parameters.js";
import { kindOf } from "./expr.js";
import { assignedMaterial, materialOf } from "./materials.js";
import { componentInstances } from "./occurrences.js";
import { TOO_DEEP, type LinkedBody, type LinkedDesign } from "./linkedDesign.js";
import { parameterValues, type Replayer, type ReplayState } from "./replay.js";

/** How many failed steps of the linked design a warning names. */
const NAMED_FAILURES = 3;

export function linkedDesignOf(state: ReplayState, folded: Folded, replayer: Replayer, hash: string): LinkedDesign {
  const own = new Set(folded.steps.map((s) => s.stepId));
  const held = (role: string) => own.has(role.slice(0, Math.max(0, role.indexOf(":"))));
  const roled = (maker: string) => (role: string) => role.split("|").map((r) => (held(r) ? r : `${maker}:${r}`)).join("|");
  const bodies: LinkedBody[] = [], leftOut: string[] = [];
  for (const [name, b] of state.bodies) {
    if (!replayer.measure(b.body).closed) {
      leftOut.push(name);
      continue;
    }
    const named = state.named.get(name) ?? replayer.ask({ op: "topology", body: b.body });
    const role = roled(b.maker), topology: Topology = rolesThrough(named, role);
    const looks = state.looks.get(name);
    const shown = looks?.body && looks.source !== "material" ? looks.body : null;
    const faces = looks ? [...looks.faces].flatMap(([index, look]) => topology.faces.filter((f) => f.index === index).map((f) => ({ role: f.role, point: f.center, look }))) : [];
    const paint: ImportedPaint | null = shown || faces.length ? { body: shown, faces, ...(shown && looks!.source !== "imported" ? { own: true as const } : {}) } : null;
    const ref = assignedMaterial(state.materials, b.maker), material = ref && materialOf(state.materials, ref);
    bodies.push({
      maker: b.maker,
      name,
      component: b.component,
      body: b.body,
      topology,
      paint,
      threads: [...state.threads, ...state.drilled].filter((t) => t.maker === b.maker),
      material: material && { name: material.name, density: material.density, look: material.look, card: "card" in material ? material.card : null, own: "step" in ref ? ref.step : null },
      leftOut: state.materials.leftOut.has(b.maker),
      mass: state.materials.given.get(b.maker) ?? null,
    });
  }
  const steps = new Map(folded.steps.map((s) => [s.stepId, s]));
  // Only what the names of faces lead through: the designs linked in this one are built already.
  const inner = new Map(folded.steps.flatMap((s) => { const at = folded.retracted.has(s.stepId) ? undefined : replayer.linkedSources(s); return at ? [[s.stepId, at] as const] : []; }));
  // A parent before its children, as they were made.
  const occurrences = [...state.occurrences.values()];
  const components = [...state.components.values()].filter((c) => occurrences.some((o) => o.component === c.id));
  const values = parameterValues(state);
  const failed = state.steps.filter((s) => s.status === "failed" || s.status === "conflict" || s.status === "skipped");
  const said = (s: (typeof failed)[number]) => {
    const name = folded.steps.find((x) => x.stepId === s.stepId)?.params["name"];
    return `${typeof name === "string" ? `${name} (${s.command})` : s.command}${s.error ? `: ${s.error}` : ""}`;
  };
  const warnings = [
    ...(failed.length ? [`${failed.length} ${failed.length === 1 ? "feature does" : "features do"} not build in it: ${failed.slice(0, NAMED_FAILURES).map(said).join("; ")}${failed.length > NAMED_FAILURES ? "; …" : ""}`] : []),
    ...(leftOut.length ? [`its surface ${leftOut.length === 1 ? "body" : "bodies"} ${leftOut.join(", ")} ${leftOut.length === 1 ? "is" : "are"} left out: a link holds solid bodies`] : []),
  ];
  return {
    name: state.rootName,
    bodies,
    components,
    occurrences,
    instances: componentInstances(state.occurrences),
    metadata: state.metadata,
    parameters: state.parameters.params.map((p) => {
      const v = values.values.get(p.name);
      return { name: p.name, kind: isText(p) ? "text" : v ? kindOf(v) : null };
    }),
    warnings,
    tooDeep: state.steps.some((s) => s.error?.includes(TOO_DEEP)),
    sources: { step: (id) => steps.get(id), maker: (id) => state.makerOf.get(id), inner: (id) => inner.get(id) },
    hash,
  };
}
