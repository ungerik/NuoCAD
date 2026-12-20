// A face picked on a mesh body (step M2 of docs/plans/2026-11-18-extensions-mesh-assemblies.md): the body lights up and
// is selected, but the face names nothing a step can take, so a tool that wants a face says why in upstream's words
// (its face resolver: a mesh, not a solid).

import { useStore } from "./store";

/** Why a face of `body` cannot be taken, when `body` is a mesh body; null otherwise (the caller says its own reason). */
export function meshFaceRefusal(tool: string, body: string): string | null {
  const b = useStore.getState().snapshot?.bodies.find((x) => x.name === body);
  if (!b?.mesh) return null;
  return `${tool}: \`${b.name} · mesh\` is a face of mesh body \`${b.name}\` (a mesh, not a solid): use Convert Mesh to make it a solid first`;
}

/** Convert Mesh (upstream's mesh.convert, the faceted solid): the mesh body rebuilt as a solid under its name. */
export async function convertMesh(body: string): Promise<void> {
  const s = useStore.getState();
  const r = await s.mutate({ op: "execute", id: "mesh.convert", params: { body } }, `convert ${body} to a solid`);
  if (!r.ok) return s.say(`Convert Mesh: ${r.error.what.replace(/^mesh\.convert: /, "")}`, true);
  // The step landed but did not build (the store already says why): no solid to report.
  if (r.result.evaluation.status === "failed" || r.result.evaluation.status === "conflict") return;
  s.say(`Converted ${body} to a solid${r.result.warnings.length ? `; ${r.result.warnings[0]}` : ""}`);
}
