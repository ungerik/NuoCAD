// Shared test helpers for the pilot slice: the kernel and solver (loaded once per test file), the Meta triad,
// Result unwrapping, refusals, tolerant comparison, and the sketch → rectangle → finish → extrude box.

import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect } from "vitest";
import { initReplicadKernel } from "../src/kernel/replicad.js";
import { initPlanegcsSolver } from "../src/sketch/planegcs.js";
import { getOC } from "replicad";
import { parseLog, serializeLog } from "../src/log/file.js";
import { loadableCommands, loadedParamsError, PilotCadOps, type Meta, type OpResult } from "../src/ops/cadops.js";
import type { ErrorBase, ErrorCode, Result } from "../src/ops/errors.js";
import type { ReplayState } from "../src/ops/replay.js";
import type { ToolContext } from "../src/mcp/context.js";
import type { OpCall } from "../src/runtime/protocol.js";
import { CallRecorder } from "./kernel-gate/recorder.js";

export let kernel: Awaited<ReturnType<typeof initReplicadKernel>>;
export let solver: Awaited<ReturnType<typeof initPlanegcsSolver>>;

beforeAll(async () => {
  kernel = await initReplicadKernel();
  if (recorder) kernel = recorder.watch(kernel);
  solver = await initPlanegcsSolver();
});

/** KERNEL_RECORD=<directory>: which kernel methods each test calls is written there (tests/kernel-gate/recorder.ts). */
const recorder = process.env.KERNEL_RECORD ? new CallRecorder() : null;
if (recorder) {
  beforeEach(({ task }) => recorder.start(task.fullTestName));
  afterEach(({ task }) => recorder.end(task.result?.state ?? "run"));
  afterAll(() => recorder.write(process.env.KERNEL_RECORD!, path.relative(path.resolve(import.meta.dirname, ".."), expect.getState().testPath!)));
}

/** Changes to the design of `ctx`, each on the revision it has then: the feature the change made, or an error with what
 *  refused it. */
export function driven(ctx: ToolContext): { run(id: string, params: Record<string, unknown>): Promise<string>; mutate(call: OpCall): Promise<string> } {
  const change = async (f: () => ReturnType<typeof ctx.execute>): Promise<string> => {
    await ctx.state(); // the revision the change is decided on
    const r = await f();
    if (!r.ok) throw new Error(r.error.what);
    return r.value.feature ?? "";
  };
  return { run: (id, params) => change(() => ctx.execute(id, params, ctx.meta(id))), mutate: (call) => change(() => ctx.mutate(call, ctx.meta(call.op))) };
}

let opCounter = 0;
/** Meta at the document's current revision with a fresh operationId. */
export function meta(ops: PilotCadOps, intent: string): Meta {
  return { intent, expected_revision: ops.getState().revision, operationId: `op-${++opCounter}` };
}

export function must<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.what}\n${r.error.recovery}`);
  return r.value;
}

/** The refusal of a failed Result: the expected code and nothing committed; throws when the call succeeded. */
export function refused<T>(r: Result<T>, code: ErrorCode): ErrorBase {
  if (r.ok) throw new Error(`expected a ${code} refusal, got a committed result at revision ${(r.value as { revision?: number }).revision}`);
  expect(r.error.code).toBe(code);
  expect(r.error.sideEffects).toBe("none");
  return r.error;
}

/** The design as it opens from its saved log: with other `entries` than it holds, or its text changed by `edit`, as an
 *  older version saved it. */
export function reopened(ops: PilotCadOps, { entries = ops.entries(), edit = (text) => text }: { entries?: ReturnType<PilotCadOps["entries"]>; edit?: (text: string) => string } = {}): PilotCadOps {
  const saved = parseLog(edit(serializeLog(entries, "2026-12-23T00:00:00.000Z")), loadableCommands(), loadedParamsError);
  if (!saved.ok) throw new Error(saved.error.what);
  return PilotCadOps.fromEntries(kernel, solver, saved.log.entries.map((e) => e.entry));
}

/** `actual` within `tol` (relative past 1) of `expected`, element by element. A null `actual` (a surface body's volume
 *  or centre of mass) fails: the caller expected a number. */
export function expectClose(actual: readonly number[] | number | null, expected: readonly number[] | number, tol = 1e-6) {
  expect(actual).not.toBeNull();
  const a = Array.isArray(actual) ? actual : [actual as number];
  const e = Array.isArray(expected) ? expected : [expected as number];
  a.forEach((x, i) => expect(Math.abs(x - e[i]!)).toBeLessThanOrEqual(tol * Math.max(1, Math.abs(e[i]!))));
}

export interface BoxOptions {
  plane?: unknown;
  p0?: [number, number];
  p1?: [number, number];
  distance?: number;
  extent?: "symmetric";
  direction?: "positive" | "negative";
  name?: string;
}

/** A rectangle on a plane (default XY, 40 × 30 from the origin) extruded `distance` (default 20 mm) into a body (default "Box"). */
export function box(ops: PilotCadOps, o: BoxOptions = {}): { sketch: OpResult; rect: OpResult; extrude: OpResult } {
  const sketch = must(ops.sketch.create({ plane: o.plane ?? "XY" }, meta(ops, "a sketch")));
  const rect = must(ops.sketch.rectangleTwoPoint({ p0: o.p0 ?? [0, 0], p1: o.p1 ?? [40, 30] }, meta(ops, "the outline")));
  must(ops.sketch.finish({}, meta(ops, "done sketching")));
  const extrude = must(ops.solid.extrude({ distance: o.distance ?? 20, ...(o.extent ? { extent: o.extent } : {}), ...(o.direction ? { direction: o.direction } : {}), name: o.name ?? "Box" }, meta(ops, "thickness")));
  return { sketch, rect, extrude };
}

/** The kernel's calls a fake kernel built around the real one passes through: what a projection or a section asks, a
 *  boolean, and the kernel calls no fake stands in for (among them extrudeSheet, thicken and openEdges). */
export function kernelReads(k: typeof kernel): Pick<
  typeof kernel,
  | "edgeCurve"
  | "faceInside"
  | "facesAmong"
  | "faceGeometry"
  | "section" | "sectionRegions"
  | "silhouette"
  | "boolean"
  | "lumps"
  | "faceSetTool"
  | "meets"
  | "distance"
  | "faceSurfaces"
  | "faceDescriptors"
  | "edgeTopology"
  | "facesShare"
  | "signedDistances"
  | "faceStays"
  | "facesAt"
  | "faceNormal"
  | "edgePieces"
  | "edgesAt"
  | "edgeEnds"
  | "faceNearest"
  | "smoothFaces"
  | "faceSlab"
  | "wrap"
  | "sweep"
  | "sweepPath"
  | "screwSweep"
  | "primitive"
  | "revolve"
  | "extrudeSheet"
  | "thicken"
  | "openEdges"
  | "readStep"
  | "writeStep"
  | "meshToSolid"
  | "writeStepAssembly"
  | "transform"
  | "stitch"
  | "unstitch"
  | "reverseFaces"
  | "offsetFaces"
  | "patchRegions"
  | "patchEdges"
  | "trim"
  | "untrim"
  | "extend"
  | "revolveProfiles"
  | "revolveSheet"
  | "sweepSheet"
  | "loftProfiles"
  | "loftSheet"
  | "ruled"
  | "blend"
  | "boundaryLoop"
  | "boundaryNetwork"
  | "surfaceCorner"
  | "chamfer"
  | "fullRound"
  | "split"
  | "holds"
  | "shell"
  | "fairFaces"
  | "matchSurface"
  | "triangles"
  | "where"
  | "draftFaces"
> {
  return {
    edgeCurve: k.edgeCurve.bind(k),
    faceInside: k.faceInside.bind(k),
    facesAmong: k.facesAmong.bind(k),
    faceGeometry: k.faceGeometry.bind(k),
    section: k.section.bind(k),
    sectionRegions: k.sectionRegions.bind(k),
    silhouette: k.silhouette.bind(k),
    boolean: k.boolean.bind(k),
    lumps: k.lumps.bind(k),
    faceSetTool: k.faceSetTool.bind(k),
    meets: k.meets.bind(k),
    triangles: k.triangles.bind(k),
    where: k.where.bind(k),
    draftFaces: k.draftFaces.bind(k),
    distance: k.distance.bind(k),
    faceSurfaces: k.faceSurfaces.bind(k),
    faceDescriptors: k.faceDescriptors.bind(k),
    edgeTopology: k.edgeTopology.bind(k),
    facesShare: k.facesShare.bind(k),
    signedDistances: k.signedDistances.bind(k),
    faceStays: k.faceStays.bind(k),
    facesAt: k.facesAt.bind(k),
    faceNormal: k.faceNormal.bind(k),
    edgePieces: k.edgePieces.bind(k),
    edgesAt: k.edgesAt.bind(k),
    edgeEnds: k.edgeEnds.bind(k),
    faceNearest: k.faceNearest.bind(k),
    smoothFaces: k.smoothFaces.bind(k),
    faceSlab: k.faceSlab.bind(k),
    wrap: k.wrap.bind(k),
    sweep: k.sweep.bind(k),
    sweepPath: k.sweepPath.bind(k),
    screwSweep: k.screwSweep.bind(k),
    primitive: k.primitive.bind(k),
    revolve: k.revolve.bind(k),
    extrudeSheet: k.extrudeSheet.bind(k),
    thicken: k.thicken.bind(k),
    openEdges: k.openEdges.bind(k),
    readStep: k.readStep.bind(k),
    writeStep: k.writeStep.bind(k),
    meshToSolid: k.meshToSolid.bind(k),
    writeStepAssembly: k.writeStepAssembly.bind(k),
    transform: k.transform.bind(k),
    stitch: k.stitch.bind(k),
    unstitch: k.unstitch.bind(k),
    reverseFaces: k.reverseFaces.bind(k),
    offsetFaces: k.offsetFaces.bind(k),
    patchRegions: k.patchRegions.bind(k),
    patchEdges: k.patchEdges.bind(k),
    trim: k.trim.bind(k),
    untrim: k.untrim.bind(k),
    revolveProfiles: k.revolveProfiles.bind(k),
    revolveSheet: k.revolveSheet.bind(k),
    sweepSheet: k.sweepSheet.bind(k),
    loftProfiles: k.loftProfiles.bind(k),
    loftSheet: k.loftSheet.bind(k),
    ruled: k.ruled.bind(k),
    blend: k.blend.bind(k),
    boundaryLoop: k.boundaryLoop.bind(k),
    boundaryNetwork: k.boundaryNetwork.bind(k),
    surfaceCorner: k.surfaceCorner.bind(k),
    chamfer: k.chamfer.bind(k),
    fullRound: k.fullRound.bind(k),
    split: k.split.bind(k),
    holds: k.holds.bind(k),
    shell: k.shell.bind(k),
    fairFaces: k.fairFaces.bind(k),
    matchSurface: k.matchSurface.bind(k),
    extend: k.extend.bind(k),
  };
}

/** The outline of the plan's bracket fixture (docs/plans/2026-11-21-agent-interface.md, stage 1 acceptance): an L of six
 *  points, 60 × 40 with legs 10 wide. */
export const L_OUTLINE: [number, number][] = [[0, 0], [60, 0], [60, 10], [10, 10], [10, 40], [0, 40]];

/** The plan's "loose L": a sketch named Bracket on XY holding the L as one closed sketch.line, no constraints inferred. */
export function looseL(ops: PilotCadOps): { sketch: OpResult; line: OpResult } {
  const sketch = must(ops.sketch.create({ plane: "XY", name: "Bracket" }, meta(ops, "the bracket's sketch")));
  const line = must(ops.sketch.line({ points: L_OUTLINE, closed: true }, meta(ops, "the L outline")));
  return { sketch, line };
}

/** The plan's "bracket": the L drawn with `infer: true` (horizontals, verticals and the tie to the origin, k1 to k7),
 *  l1 dimensioned to 60 (k8) and l5 to 10 (k9), and, unless `circle` is false, a circle of radius 2.5 at (45, 5). The
 *  sketch stays open. */
export function bracket(ops: PilotCadOps, o: { circle?: boolean } = {}): { sketch: OpResult } {
  const sketch = must(ops.sketch.create({ plane: "XY", name: "Bracket" }, meta(ops, "the bracket's sketch")));
  must(ops.sketch.line({ points: L_OUTLINE, closed: true, infer: true }, meta(ops, "the L outline")));
  must(ops.sketch.dimension({ entities: ["l1"], value: 60 }, meta(ops, "the long leg is 60")));
  must(ops.sketch.dimension({ entities: ["l5"], value: 10 }, meta(ops, "the short leg's end is 10")));
  if (o.circle !== false) must(ops.sketch.circleCenter({ center: [45, 5], radius: 2.5 }, meta(ops, "a bolt hole")));
  return { sketch };
}

/** Body `name`'s volume and centre of mass by OCCT's Gauss–Kronrod integration run to 1e-12, apart from the kernel's
 *  own choice of integration (volumeProperties): the reference a body's measures are checked against. */
export function gaussKronrod(ops: PilotCadOps, name: string): { volume: number; centre: [number, number, number] } {
  const body = (ops as unknown as { state: ReplayState }).state.bodies.get(name)!.body as unknown as { shape: { wrapped: unknown } };
  const o = getOC() as unknown as {
    GProp_GProps: new () => { Mass(): number; CentreOfMass(): { X(): number; Y(): number; Z(): number; delete(): void }; delete(): void };
    BRepGProp: { VolumePropertiesGK(s: unknown, p: unknown, eps: number, onlyClosed: boolean, isUseSpan: boolean, cgFlag: boolean, iFlag: boolean, skipShared: boolean): number };
  };
  const props = new o.GProp_GProps();
  try {
    o.BRepGProp.VolumePropertiesGK(body.shape.wrapped, props, 1e-12, false, true, true, false, false);
    const c = props.CentreOfMass();
    try {
      return { volume: props.Mass(), centre: [c.X(), c.Y(), c.Z()] };
    } finally {
      c.delete();
    }
  } finally {
    props.delete();
  }
}
