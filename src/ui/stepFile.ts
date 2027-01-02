// File › Export STEP… and Insert STEP (steps X1 and X2 of docs/plans/2026-11-18-extensions-mesh-assemblies.md; upstream's
// File › Export STEP and SOLID › INSERT › Insert STEP, crates/ui-egui at b01cd9515700, which open a file picker at once).
//
// Export STEP saves the selected bodies (every body when none is selected) through file.export_step, a read that answers
// with the file's text, named after the design; the file leaves an evidence record with the design, as every export does
// (src/project/evidence.ts). A browser opens a save picker only shortly after a click, and the export is a worker round
// trip: when the picker is refused because the export took too long, the file stays made and the next Export STEP of the
// same design saves it at once.
//
// Insert STEP asks for a .step or .stp file, puts its bytes in the design's assets (asset.add) and lands file.insert_step
// named after the file: its bodies in a component of their own, one Import step per body. The import is linked (step
// A3a, src/ui/links.ts): the file's name and the id its handle is kept under, so File › Update Links… reads it again.

import { evidenceFile } from "../project/evidence";
import { isUnmet, type RequirementRow } from "../ops/requirements";
import type { ExportedStep } from "../ops/commands/file.export_step";
import { confirmRolledBack, confirmUnmet, pickFile, recordExport, saveExport, STEP_FILES } from "./file";
import { fileStem } from "./meshExport";
import { withBodies } from "./picked";
import { prefs } from "./prefs";
import { rolledTo, useStore, type Sel } from "./store";
import { forgetHandle, linkRecordFor } from "./links";
import { errorText } from "../util/error";

/** The bodies Export STEP writes: those selected (a body, or one of its faces or edges), else every body; without those in
 *  `hidden` (File › Visible bodies only, upstream #34582). */
export function stepExportBodies(selection: readonly Sel[], all: readonly { readonly name: string }[], hidden: ReadonlySet<string> = new Set()): string[] {
  const picked = [...new Set(selection.flatMap((x) => (x.kind === "body" || x.kind === "face" || x.kind === "edge" ? [x.body] : [])))];
  return (picked.length ? picked : all.map((b) => b.name)).filter((b) => !hidden.has(b));
}

/** The last file Export STEP made, kept until a save of it is not refused: the open document, its revision, bodies and
 *  name are the key, so a second Export STEP of the same design saves without waiting on the worker. */
let made: { doc: unknown; key: string; file: string; bytes: Uint8Array; params: Record<string, unknown>; revision: number; requirements: readonly RequirementRow[] } | null = null;

/** File › Export STEP…: the bodies as a STEP file, saved where the person picks. */
export async function exportStep(): Promise<void> {
  const s = useStore.getState();
  const snap = s.snapshot;
  if (!snap?.bodies.length) return s.say("Export STEP: there is no body to export yet", true);
  const visibleOnly = prefs().export_visible_only;
  const bodies = stepExportBodies(withBodies(s.selection, snap), snap.bodies, visibleOnly ? s.hiddenBodies : undefined);
  if (!bodies.length) return s.say("Export STEP: every body to export is hidden, and Visible bodies only is ticked in the File menu", true);
  const name = fileStem(s.doc.name);
  if (!confirmRolledBack("Export STEP")) return s.say("Export STEP: not exported, the history is rolled back (Roll to End shows the complete design)", true);
  // Requirements not met: the person decides (the plan's Q3), before anything is awaited.
  const requirements = snap.state.requirement_rows ?? [];
  const unmet = requirements.filter((r) => isUnmet(r.status));
  if (unmet.length && !confirmUnmet("Export STEP", unmet)) return s.say("Export STEP: not exported, requirements are not met (the Requirements list says which)", true);
  const params: Record<string, unknown> = { bodies, name, ...(unmet.length ? { proceed: true } : {}) };
  // The document (Open and New replace it) and the step ids tell this design from another opened since at the same
  // revision with the same name and bodies: a copy of the file changed elsewhere keeps its step ids.
  const key = JSON.stringify([snap.state.revision, rolledTo(s), snap.state.steps.map((x) => x.stepId), bodies, name, unmet.length > 0]);
  if (made?.key !== key || made.doc !== s.doc) {
    const r = await s.read("file.export_step", params);
    if (!r.ok) return s.say(`Export STEP: ${r.error.what.replace(/^file\.export_step: /, "")}`, true);
    const value = r.value as ExportedStep;
    made = { doc: s.doc, key, file: `${name}.step`, bytes: new TextEncoder().encode(value.data), params, revision: r.revision ?? snap.state.revision, requirements };
  }
  const file = made;
  let saved: Awaited<ReturnType<typeof saveExport>>;
  try {
    saved = await saveExport(file.file, file.bytes, STEP_FILES);
  } catch (e) {
    // A picker refused for want of a recent click: the file is made, and the next Export STEP saves it at once.
    const late = e instanceof Error && (e.name === "SecurityError" || e.name === "NotAllowedError");
    return s.say(late ? "Export STEP: the file is ready; choose Export STEP again to save it" : `Export STEP: ${errorText(e)}`, true);
  }
  if (saved === null) return; // cancelled
  made = null;
  const rec = recordExport("file.export_step", file.params, file.revision, saved.design, [evidenceFile(saved.name, file.bytes)], file.requirements);
  // The tick is kept from one export to the next: say it was on, so a forgotten tick is seen (upstream exported).
  const what = `${saved.name}: ${bodies.length === 1 ? bodies[0] : `${bodies.length} bodies`}${visibleOnly ? " (visible bodies only)" : ""}, ${file.bytes.length.toLocaleString("en")} bytes`;
  s.say("error" in rec ? `Exported ${what}; ${rec.error}` : `Exported ${what} (export record ${rec.id}, kept with the design when it is saved)`, "error" in rec);
}

/** The name an import takes from its file: the file name without its extension, cut to the 200 characters a name
 *  holds. */
export function importName(file: string): string {
  return file.replace(/\.[^.]*$/u, "").slice(0, 200).trim() || "Import";
}

/** Insert STEP: a STEP file's bodies brought into the design in a component named after the file. Cancelled: nothing
 *  changes. */
export async function insertStep(): Promise<void> {
  const picked = await pickFile(STEP_FILES);
  if (!picked) return;
  const s = useStore.getState();
  const added = await s.addAsset(picked.bytes, s.designs);
  if (!added.ok) return s.say(`Insert STEP: ${picked.name}: ${added.error.what}`, true);
  if (added.value.format !== "step") {
    // An image the picker let through: not kept, unless a canvas already shows it (dropAsset keeps an asset the log names).
    await s.dropAsset(added.value.asset);
    return s.say(`Insert STEP: ${picked.name} is not a STEP file (ISO 10303-21 text)`, true);
  }
  const name = importName(picked.name);
  const link = await linkRecordFor(picked);
  const r = await s.mutate({ op: "execute", id: "file.insert_step", params: { path: added.value.asset, name, link } }, `insert ${picked.name}`, s.designs);
  if (!r.ok) {
    await s.dropAsset(added.value.asset);
    await forgetHandle(link.handle);
    return s.say(`Insert STEP: ${r.error.what.replace(/^file\.insert_step: /, "")}`, true);
  }
  const bodies = r.result.created_bodies;
  s.say(`Inserted ${picked.name}: ${bodies.length === 1 ? bodies[0] : `${bodies.length} bodies`} in the component ${name}, linked to the file (File › Update Links… brings its changes in)${r.result.warnings.length ? `; ${r.result.warnings[0]}` : ""}`);
}
