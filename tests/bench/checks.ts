// The checks a BenchCAD case gets (docs/plans/2026-12-21-benchcad-corpus.md, "The checks"; how to add one:
// tests/fixtures/benchcad/README.md). A case is a folder tests/fixtures/benchcad/<record_id>/ (BenchCAD's files and
// case.json) and a recording benchcad-<record_id>: in tests/sessions/ for the core set, which every run checks
// (tests/benchcad.test.ts), in tests/bench/sessions/ for the optional ones, which `scripts/test.sh --bench` checks
// (tests/bench/case.ts). The recording builds BenchCAD's original; from call `edit_from` on it makes BenchCAD's edit.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Body } from "../../src/kernel/types.js";
import type { State } from "../../src/ops/cadops.js";
import { LogPlayer } from "../../src/ops/player.js";
import type { ReplayState } from "../../src/ops/replay.js";
import type { CallsFile } from "../../src/runtime/record.js";
import { load } from "../sessions-recorded.js";
import { kernel, solver } from "../support.js";
import { benchcadIou, exactIou, gridIou, readReference, SAME_IOU } from "./score.js";

export const FIXTURES = path.resolve(import.meta.dirname, "../fixtures/benchcad");
/** Where a case's recording is: the core set's beside the other sessions, the optional ones' apart. */
export const CORE = path.resolve(import.meta.dirname, "../sessions");
export const OPTIONAL = path.resolve(import.meta.dirname, "sessions");

/** The plan's limit on the core set ("Run time"). */
export const MAX_CORE = 40;

/** A case's case.json: BenchCAD's record, then what NuoCAD's side adds to it. */
export interface Case {
  readonly record_id: string;
  readonly family: string;
  readonly standard: string | null;
  readonly category: "T1" | "T2" | "T3" | "T4" | "T5";
  readonly edit_type: string;
  readonly instruction: string;
  /** BenchCAD's voxel IoU of the original against the edited part. */
  readonly iou: number;
  /** The index in the calls file of the edit's first call; absent while the case holds only the original. */
  readonly edit_from?: number;
  /** The steps that ask at some point of the edit (a reference it orphaned), each by its intent: none unless the case says
   *  so. The edit answers them (`resolve`), except those in `left_asking`, which still ask at its end. */
  readonly asks?: readonly string[];
  readonly left_asking?: readonly string[];
  /** The named faces of the original the edit takes away: `<step>:<role>`, a step as `$<n>`, the call that made it. Every
   *  other face must keep its name. */
  readonly lost_faces?: readonly string[];
  /** How many solids the edited part is, when they stand apart (the part copied beside itself): one unless the case says
   *  so. The design still holds them as one body. */
  readonly pieces?: number;
  /** A looser comparison than the others get, and why. */
  readonly loosened?: {
    readonly why: string;
    /** Relative, for volume and area. */
    readonly relative?: number;
    /** For the bounding box. */
    readonly mm?: number;
    /** The IoU by sample points (gridIou, at least POINTS_IOU or the number given), where the kernel's booleans fail on
     *  the pair. */
    readonly iou?: "points" | number;
    /** NuoCAD's own [faces, edges] of the two parts, where it splits a wall the reference holds in one, or the reference
     *  holds slivers NuoCAD's part does not. */
    readonly counts?: { readonly orig: readonly [number, number]; readonly gt: readonly [number, number] };
  };
}

/** Volume and area relative to the reference's, the bounding box in mm. Both sides are OCCT's exact shapes: over the first
 *  ten cases they differ by 9e-12 and 1e-7 mm at most (2026-12-22). */
export const TOLERANCE = { relative: 1e-8, mm: 1e-6 };
/** The least IoU by sample points of one shape against itself made another way. */
const POINTS_IOU = 0.9999;
/** How far benchcadIou may lie from a record's `iou`: 111 of 116 records lie closer (the plan's "What B1 found"). */
const BENCHCAD_ERROR = 0.02;

const PREFIX = "benchcad-", CALLS = ".calls.json";
/** The record ids of the recordings in a folder. */
export const casesIn = (dir: string): string[] =>
  fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.startsWith(PREFIX) && f.endsWith(CALLS)).map((f) => f.slice(PREFIX.length, -CALLS.length)).sort() : [];
/** A case's recording. */
export const recordingOf = (dir: string, id: string): string => path.join(dir, `${PREFIX}${id}.nuocad`);

export const readCase = (id: string): Case => JSON.parse(fs.readFileSync(path.join(FIXTURES, id, "case.json"), "utf8")) as Case;
const referenceOf = (id: string, which: "orig" | "gt") => readReference(kernel, new Uint8Array(fs.readFileSync(path.join(FIXTURES, id, `${which}.step`))), which === "gt" ? (readCase(id).pieces ?? 1) : 1);

/** A recording's design after some of its calls. */
export interface Built {
  readonly state: State;
  readonly body: Body;
  /** The names of its body's faces (faceName), each step as `$<n>`, the call that made it. */
  readonly faces: readonly string[];
  /** The steps that asked after any of the calls from `from` on, by intent. */
  readonly asked: readonly string[];
}

const STEP_ID = "[0-9A-Z]{26}";
/** A position number in a role, alone or inside another (`blend(face:3|…)`): POSITIONAL_ROLE of src/ops/cadops.ts. */
const POSITIONAL = /(^|[:|(])(face|edge|vertex):\d+(?=$|[|)#])/;
/** A face's lasting name: the step that made its body, and its role on it. A later step that keeps the face reports it as
 *  its own: a boolean with the maker in the role (`<maker>:top`), a move, or a fillet or chamfer of a body no boolean
 *  changed, with the plain role (`top`). Null for a role that counts by position, which names nothing. */
function faceName(maker: string, role: string | undefined): string | null {
  if (role === undefined || POSITIONAL.test(role)) return null;
  return new RegExp(`^${STEP_ID}:`).test(role) ? role : `${maker}:${role}`;
}

/** The design after the recording's calls before `upTo` (after all of them without it), which steps asked since `from`. */
export function build(file: string, { upTo, from = 0 }: { readonly upTo?: number; readonly from?: number } = {}): Built {
  const { calls } = JSON.parse(fs.readFileSync(file.replace(/\.nuocad$/, CALLS), "utf8")) as CallsFile;
  const { entries, assets } = load(file);
  // A call that lands makes one entry; a read or a refused call makes none.
  const landed = calls.map((c) => "call" in c && c.refused === undefined);
  expect(entries.length, "one entry per call that lands").toBe(landed.filter(Boolean).length);
  const landedBefore = (call?: number) => landed.slice(0, call).filter(Boolean).length;
  const count = landedBefore(upTo);
  const player = new LogPlayer(kernel, solver, assets);
  const asked = new Set<string>();
  for (let n = landedBefore(from) + 1; n <= count; n++) for (const x of player.at(entries, n).getState().conflicts) asked.add(x.phrase);
  const ops = player.at(entries, count);
  const state = ops.getState();
  expect(state.bodies.map((b) => b.name), "one body").toHaveLength(1);
  const { body, maker } = [...(ops as unknown as { state: ReplayState }).state.bodies.values()][0]!;

  const callOf = new Map<string, number>();
  let next = 0;
  landed.forEach((yes, i) => {
    const entry = yes ? entries[next++]! : null;
    if (entry?.kind === "op") callOf.set(entry.stepId, i);
  });
  const names = ops.displayBodies().flatMap((b) => (b.topology?.faces ?? []).map((f) => faceName(maker, f.role))).filter((n) => n !== null);
  const faces = names.map((n) => n.replace(new RegExp(STEP_ID, "g"), (id) => (callOf.has(id) ? `$${callOf.get(id)}` : id))).sort();
  return { state, body, faces, asked: [...asked].sort() };
}

/** Checks 1 to 4: one closed solid with the reference's volume, area, bounding box, place (IoU) and face and edge counts. */
export function expectReference(id: string, which: "orig" | "gt", { state, body }: Built): void {
  const { loosened } = readCase(id);
  const want = referenceOf(id, which);
  const got = state.bodies[0]!.measures;
  expect(got.closed, "a closed solid").toBe(true);
  expect(got.volume_mm3!).toBeGreaterThan(0);
  const relative = loosened?.relative ?? TOLERANCE.relative, mm = loosened?.mm ?? TOLERANCE.mm;
  const near = (what: string, a: number, b: number, tol: number) => expect(Math.abs(a - b), `${what}: ${a}, BenchCAD's ${b}`).toBeLessThanOrEqual(tol);
  near("volume", got.volume_mm3!, want.measures.volume_mm3!, relative * want.measures.volume_mm3!);
  near("area", got.area_mm2, want.measures.area_mm2, relative * want.measures.area_mm2);
  for (const end of ["min", "max"] as const) for (const i of [0, 1, 2] as const) near(`bounding box ${end} ${"xyz"[i]}`, got.bbox[end][i], want.measures.bbox[end][i], mm);
  if (loosened?.iou !== undefined) expect(gridIou(kernel, body, want.body), "IoU by sample points").toBeGreaterThanOrEqual(loosened.iou === "points" ? POINTS_IOU : loosened.iou);
  else expect(exactIou(kernel, body, want.body).iou, "IoU").toBeGreaterThanOrEqual(SAME_IOU);
  expect([got.faces, got.edges], "faces and edges").toEqual(loosened?.counts?.[which] ?? [want.measures.faces, want.measures.edges]);
}

/** Every check of one case, as one describe; its recorded-session checks are tests/sessions-recorded.ts's. */
export function describeCase(dir: string, id: string): void {
  describe(id, () => {
    const file = recordingOf(dir, id);
    const c = readCase(id);
    // Each built once, in the first test that asks (the kernel loads before a test, not before a describe).
    let original: Built | undefined, edited: Built | undefined;
    const before = () => (original ??= build(file, c.edit_from === undefined ? {} : { upTo: c.edit_from }));
    const after = () => (edited ??= build(file, { from: c.edit_from ?? 0 }));

    it("builds BenchCAD's original", () => {
      expect(before().state.steps.filter((s) => s.status !== "ok"), "steps that do not build").toEqual([]);
      expectReference(id, "orig", before());
    });
    if (c.edit_from === undefined) return;

    it(`makes BenchCAD's edit (${c.category}): ${c.instruction}`, () => expectReference(id, "gt", after()));

    it("keeps what the edit did not touch", () => {
      const { state, faces, asked } = after();
      expect(before().asked, "the original asks nothing").toEqual([]);
      expect(asked, "steps the edit made ask").toEqual([...(c.asks ?? [])].sort());
      expect(state.conflicts.map((x) => x.phrase).sort(), "steps left asking").toEqual([...(c.left_asking ?? [])].sort());
      // A step that asks does not build, nor do the steps on it.
      const fine = new Set(["ok", "retracted", ...(c.left_asking ? ["conflict", "skipped"] : [])]);
      expect(state.steps.filter((s) => !fine.has(s.status)), "steps the edit broke").toEqual([]);
      expect(state.bodies[0]!.name, "the body's name").toBe(before().state.bodies[0]!.name);
      expect(before().faces.length, "the original's named faces").toBeGreaterThan(0);
      expect(before().faces.filter((f) => !faces.includes(f)), "faces that lost their name").toEqual([...(c.lost_faces ?? [])].sort());
    });
  });
}

/** Holds the scorer to BenchCAD's own number for a case: benchcadIou of the two STEP files is the record's `iou`. And the
 *  exact IoU of the two answers (it refuses booleans the sample points contradict), and tells them apart. */
export function describeScorer(id: string): void {
  it(`scores ${id}'s two STEP files as BenchCAD does`, () => {
    const c = readCase(id);
    const [orig, gt] = [referenceOf(id, "orig"), referenceOf(id, "gt")];
    expect(Math.abs(benchcadIou(kernel, orig.body, gt.body) - c.iou)).toBeLessThanOrEqual(BENCHCAD_ERROR);
    if (c.loosened?.iou === undefined) expect(exactIou(kernel, orig.body, gt.body).iou).toBeLessThan(SAME_IOU);
  });
}
