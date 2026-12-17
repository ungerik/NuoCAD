// The complete example sequence (plan D3), TypeScript surface. FUTURE RUNTIME: this file type-checks
// against spec/cad-api.ts and is never executed; the pilot in src/ runs the same six steps today
// (tests/pilot.test.ts). The same sequence in batch JSON is spec/examples/plate.batch.json; the MCP
// tool-call form is in docs/cad-api.md.
//
// A 40 x 30 plate, 20 thick, its four vertical corners rounded, measured, then widened by a parameter.

import type { CadOps, EntityRef, Meta, OpResult, Result } from "../cad-api.js";

/** How a client mints meta: the intent is the author's sentence, the revision is the last one seen,
 *  the operationId is new per attempt and reused on a retry. */
function meta(lastSeenRevision: number, intent: string, attempt: string): Meta {
  return { intent, expected_revision: lastSeenRevision, operationId: attempt };
}

function must<T>(r: Result<T>): T {
  if (r.ok) return r.value;
  // Errors are values; a client decides from `code`, `recovery` and `sideEffects` what to do next.
  throw new Error(`${r.error.code}: ${r.error.what} → ${r.error.recovery}`);
}

export function buildPlate(ops: CadOps): { readonly plate: OpResult; readonly volumeBefore: number; readonly volumeAfter: number } {
  let rev = ops.getState().revision;

  // 1. sketch.create → returns the sketch step; the plane is a named frame (XY: z up).
  const sketch = must(ops.sketch.create({ plane: "XY", name: "PlateSketch" }, meta(rev, "sketch the plate outline on the ground plane", "op-1")));
  rev = sketch.revision;

  // 2. sketch.rectangle.two_point → returns created ids (p1…p4, l1…l4, c1…c4), stable and never reused.
  const rect = must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(rev, "a 40 by 30 plate", "op-2")));
  rev = rect.revision;
  const sides: readonly string[] = rect.created?.curves ?? []; // ["l1","l2","l3","l4"]

  // 3. sketch.finish → solves the sketch; evaluation.sketch carries dof and the solver's name.
  const finished = must(ops.sketch.finish({}, meta(rev, "done with the outline", "op-3")));
  rev = finished.revision;

  // 4. solid.extrude → a body, and the faces and edges it exposes, by role:
  //    faces top, bottom, side:l1…side:l4; edges "<roleA>|<roleB>" (sorted), e.g. "side:l1|side:l2".
  const plate = must(ops.solid.extrude({ distance: 20, name: "Plate" }, meta(rev, "give the plate its thickness", "op-4")));
  rev = plate.revision;
  const vertical: EntityRef[] = (plate.edges ?? [])
    .filter((e) => e.role.startsWith("side:") && e.role.includes("|side:"))
    .map((e) => ({ step: plate.feature, role: e.role }));
  if (vertical.length !== 4) throw new Error(`expected four vertical edges, got ${vertical.length} from ${sides.length} sides`);

  // 5. solid.fillet → bound to the four edges by role; a role that does not exist is refused with
  //    UnresolvedReference and the roles that do exist; nothing is appended on a refusal.
  const fillet = must(ops.solid.fillet({ edges: vertical, radius: 5 }, meta(rev, "round the vertical corners", "op-5")));
  rev = fillet.revision;

  // 6. inspect.measure → a read: no meta, no entry, no revision change.
  const before = must(ops.inspect.measure({ body: "Plate" })).bodies[0]!.measures;

  // 7. A parameter edit that replays: amend the rectangle. The fillet's role bindings survive; the
  //    extrude and fillet memos miss; the body is rebuilt; revision advances by one.
  const amended = must(ops.amend(rect.feature, { p1: [50, 30] }, meta(rev, "make the plate 50 wide", "op-6")));
  rev = amended.revision;
  const after = must(ops.inspect.measure({ body: "Plate" })).bodies[0]!.measures;

  // 8. A retry with the same operationId is idempotent: the committed result comes back, nothing is appended.
  const retry = must(ops.amend(rect.feature, { p1: [50, 30] }, meta(rev - 1, "make the plate 50 wide", "op-6")));
  if (retry.revision !== amended.revision) throw new Error("a retry must not append");

  // 9. A stale expected_revision is refused loudly with the changelog since then.
  const stale = ops.solid.fillet({ edges: vertical, radius: 1 }, meta(0, "a stale write", "op-7"));
  if (stale.ok || stale.error.code !== "Conflict") throw new Error("a stale revision must be a Conflict");

  // The plate is a solid: its volume is never null.
  return { plate, volumeBefore: before.volume_mm3!, volumeAfter: after.volume_mm3! };
}
