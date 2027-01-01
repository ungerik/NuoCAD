// The recorded-session checks (docs/plans/2026-11-18-construction-replay.md step 2), run by `scripts/test.sh` and CI on
// every change. Every project file under tests/sessions/ and demos/ gets the same checks, so a recording added for one
// feature guards every later change (tests/sessions/README.md and demos/README.md say how to add one):
//
//   golden       replayed entry by entry, each entry builds what its golden file recorded (bodies' measures within
//                tolerances, step statuses, sketch ids and freedom, open conflicts); a failure names the first entry
//   file         the log reads back and writes again byte for byte, and through the zip unchanged
//   cold         the whole log on a fresh replayer builds the recorded final design (where backwards starts)
//   backwards    stepping from the end to the start gives each entry's recorded design (the memo carries nothing over)
//   path         the entries the final design is built from, alone, build the same design (a log that never went back is
//                its own path, which cold builds)
//   undo/redo    undoing every step empties the design and redoing them all brings it back
//   reopen       opening any one of its sketches again and finishing it unchanged leaves the design as it was
//   runtime      the app's Open of the log shows the recorded design
//   re-record    a session written from a calls file (<name>.calls.json) records the same log again: what the app
//                decides when a step lands (snaps, ids, picked regions) has not changed; a demo, the same track too
//
// The checks are split over test files by kind (PARTS), tests/sessions-<part>.test.ts, so vitest runs them on as many
// workers at once: in one file they ran one after another, and that file alone set the length of the whole run (past
// CI's 15 minutes once the surfaces slices' demos came in). A split by kind is even where a split by recording is not:
// one demo can cost as much as a dozen sessions. CI splits by recording as well, over its jobs: each runs every part on
// its share of the recordings, a different one for each part (tests/shards.ts). tests/sessions.test.ts holds the demos' own
// checks, the coverage gates, the player's, and the check that every kind runs in one part.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, inject, it } from "vitest";
import type { Entry } from "../src/log/document.js";
import { parseLog, serializeLog } from "../src/log/file.js";
import { DesignOps, loadableCommands, loadedParamsError } from "../src/ops/cadops.js";
import { checkGolden, compareFingerprints, fingerprint, historyOf, LogPlayer, type Fingerprint, type Golden } from "../src/ops/player.js";
import { AssetStore } from "../src/ops/assets.js";
import { heldBodies } from "../src/ops/held.js";
import { keepsBodies } from "../src/kernel/keeps.js";
import { assetsOf, readProject, writeProject } from "../src/project/container.js";
import { DEMO_TRACK_ID } from "../src/runtime/demo-track.js";
import { recordCalls, type CallsFile } from "../src/runtime/record.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { shardOf } from "./shards.js";
import { kernel, meta, must, solver } from "./support.js";

export const SESSIONS = path.resolve(import.meta.dirname, "sessions");
export const DEMOS = path.resolve(import.meta.dirname, "..", "demos");
const projectsIn = (dir: string) => fs.readdirSync(dir).filter((f) => f.endsWith(".nuocad")).sort().map((f) => path.join(dir, f));
export const demos = projectsIn(DEMOS);
/** Every recording, by path: the sessions, then the demos. */
export const recordings = [...projectsIn(SESSIONS), ...demos];
/** A recording's name in the test titles: its file name, a demo's under demos/. */
export const nameOf = (file: string) => path.relative(SESSIONS, file).startsWith("..") ? path.relative(path.dirname(DEMOS), file) : path.basename(file);

/** A recording, by path: its log text, the parsed records and its golden file. */
export function load(file: string) {
  const r = readProject(new Uint8Array(fs.readFileSync(file)));
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.what}`);
  const parsed = parseLog(r.project.log, loadableCommands(), loadedParamsError);
  if (!parsed.ok) throw new Error(`${parsed.error.code}: ${parsed.error.what}`);
  const golden = JSON.parse(fs.readFileSync(file.replace(/\.nuocad$/, ".golden.json"), "utf8")) as Golden;
  // The assets its steps name (canvas images, STEP files), as Open loads them.
  const assets = new AssetStore();
  assets.load(Object.entries(assetsOf(r.project)));
  return { project: r.project, log: parsed.log, entries: parsed.log.entries.map((x) => x.entry), golden, assets };
}

/** The design a fingerprint describes, without where the head and the revision counter stand (the path and an undo/redo
 *  round trip reach the same design through other entries). */
export function design(f: Fingerprint) {
  const { revision: _r, head: _h, ...rest } = f;
  return rest;
}

/** What differs between two designs, compared with the golden tolerances; the steps' and sketches' lists exactly. */
export function designDiff(want: Fingerprint, got: Fingerprint): string[] {
  return compareFingerprints({ ...want, revision: 0, head: 0 }, { ...got, revision: 0, head: 0 });
}

/** Runs steps that build, and after each frees every body that `roots` no longer reach, as the app's runtime does now and
 *  then (CadRuntime.tidy): a body freed while something still has it fails the step that asks for it. */
function tidying(roots: () => readonly unknown[]): <T>(step: () => T) => T {
  const keeper = keepsBodies(kernel), ledger = keeper?.ledger();
  return (step) => {
    if (!keeper || !ledger) return step();
    const made = keeper.madeFor(ledger, step);
    keeper.letGo(ledger, heldBodies([...roots(), made], [kernel, solver]));
    return made;
  };
}

/** A player that keeps no body it needs no longer. */
class TidyPlayer extends LogPlayer {
  private readonly tidied = tidying(() => [this]);

  override at(entries: readonly Entry[], upTo: number): DesignOps {
    return this.tidied(() => super.at(entries, upTo));
  }
}

/** What a check of one recording is: its test title, and the test, which reads the recording at `file` itself. `when`
 *  says which recordings it has something to check on: a calls file to record again, a step the final design left out. */
export interface Check {
  readonly title: string;
  readonly when?: (file: string) => boolean;
  /** Milliseconds, where vitest.config.ts's limit is too short. */
  readonly timeout?: number;
  readonly run: (file: string) => void;
}

/** A recording's calls file, made beside it. */
const callsOf = (file: string) => file.replace(/\.nuocad$/, ".calls.json");

/** Whether the log holds steps its final design is not built from (undone, or on a branch left behind). Without any, the
 *  path is the whole log, which the backwards check builds cold against the same golden entry. A recording that does not
 *  load gets the check, which then fails under its name: thrown here, while vitest collects the tests, the error would
 *  take every other recording's checks in the file with it. */
function leftSteps(file: string): boolean {
  try {
    const { log, entries } = load(file);
    const path = historyOf(log.entries, "path");
    // Entry by entry: a path of the same length in another order is not the log.
    return path.length !== entries.length || path.some((e, i) => e !== entries[i]);
  } catch {
    return true;
  }
}

/** Every check every recording gets, by kind (the table in the header). */
export const CHECKS = {
  golden: {
    title: "builds what it recorded, entry by entry",
    run: (file) => {
      const { entries, golden, assets } = load(file);
      const failed = checkGolden(new TidyPlayer(kernel, solver, assets), entries, golden);
      expect(failed, failed ?? "").toBeNull();
    },
  },
  file: {
    title: "reads back and writes again unchanged",
    run: (file) => {
      const { project, log } = load(file);
      expect(serializeLog(log.entries, log.header.saved, log.header.app)).toBe(project.log);
      const again = readProject(writeProject(project));
      expect(again.ok && again.project.log).toBe(project.log);
      expect(log.warnings).toEqual([]);
    },
  },
  backwards: {
    title: "builds the end cold, and steps back to the start through the recorded designs",
    run: (file) => {
      const { entries, golden, assets } = load(file);
      // On a fresh player, so its first step, the whole log, is the cold build.
      const player = new TidyPlayer(kernel, solver, assets);
      for (let k = entries.length; k >= 1; k--) {
        const diff = compareFingerprints(golden.entries[k - 1]!.fingerprint, fingerprint(player.at(entries, k)), golden.tolerances);
        expect(diff, `stepping back, entry ${k - 1} ("${entries[k - 1]!.intent}")`).toEqual([]);
      }
    },
  },
  path: {
    title: "builds the same design from its final path alone",
    when: leftSteps,
    run: (file) => {
      const { log, golden, assets } = load(file);
      const path = historyOf(log.entries, "path");
      expect(designDiff(golden.entries.at(-1)!.fingerprint, fingerprint(new LogPlayer(kernel, solver, assets).at(path, path.length)))).toEqual([]);
    },
  },
  undo: {
    title: "undoes every step and redoes them all back to the same design",
    run: (file) => {
      const { entries, golden, assets } = load(file);
      let ops: DesignOps | undefined;
      const tidied = tidying(() => [ops]);
      ops = tidied(() => DesignOps.fromEntries(kernel, solver, entries, { assets }));
      let n = 0;
      while (ops.getState().head >= 0) tidied(() => must(ops!.undo(meta(ops!, `undo ${++n}`))));
      expect([ops.getState().bodies.length, ops.getState().steps.length]).toEqual([0, 0]);
      for (let i = 0; i < n; i++) tidied(() => must(ops!.redo(meta(ops!, `redo ${i + 1}`))));
      expect(ops.redo(meta(ops, "one redo too many")).ok).toBe(false);
      expect(designDiff(golden.entries.at(-1)!.fingerprint, fingerprint(ops))).toEqual([]);
    },
  },
  reopen: {
    title: "stays the same when a sketch is opened again and finished unchanged, each sketch in turn",
    // It builds a threaded part once per sketch: 18 s of computing for coil-and-thread (2026-12-27).
    timeout: 180_000,
    run: (file) => {
      const { entries, assets } = load(file);
      const player = new TidyPlayer(kernel, solver, assets);
      const op = (command: string, sketch: string): Entry => ({ kind: "op", stepId: `reopened-${command}`, intent: "opened again", operationId: `reopened-${command}`, at: "2026-12-27T00:00:00.000Z", command, params: { sketch } });
      const recorded = player.at(entries, entries.length);
      // A recording that ends in an open sketch: only one can be open, so that one is finished first.
      const open = recorded.getState().activeSketch;
      const base = open ? [...entries, { ...op("sketch.finish", open), stepId: "finished-first" }] : entries;
      const ops = open ? player.at(base, base.length) : recorded;
      const steps = ops.getState().steps;
      // Sketches are listed as they are built: one that waits for nothing comes before one that does.
      const built = (o: DesignOps) => {
        const f = fingerprint(o);
        return { ...f, steps: f.steps.slice(0, steps.length), sketches: [...f.sketches].sort((a, b) => (a.step < b.step ? -1 : 1)) };
      };
      const before = built(ops);
      for (const { stepId } of steps.filter((s) => s.command === "sketch.create" && s.status === "ok")) {
        const again = player.at([...base, op("sketch.edit", stepId), op("sketch.finish", stepId)], base.length + 2);
        const why = `sketch ${stepId} (step ${steps.findIndex((s) => s.stepId === stepId)}) opened again and finished`;
        expect(again.getState().steps.slice(steps.length).map((s) => [s.command, s.status, s.error]), why).toEqual([["sketch.edit", "ok", undefined], ["sketch.finish", "ok", undefined]]);
        expect(designDiff(before, built(again)), why).toEqual([]);
      }
    },
  },
  runtime: {
    title: "opens in the app's runtime as the recorded design",
    run: (file) => {
      const { project, golden } = load(file);
      const rt = new CadRuntime(kernel, solver);
      const r = rt.handle({ kind: "open", log: project.log, assets: assetsOf(project) });
      expect(r.kind === "opened" && r.ok).toBe(true);
      rt.tidy(true);
      expect(r.kind === "opened" && r.ok && r.warnings.filter((w) => w.startsWith("E_ASSET"))).toEqual([]);
      expect(compareFingerprints(golden.entries.at(-1)!.fingerprint, fingerprint(rt.ops), golden.tolerances)).toEqual([]);
      // Each body once, at its first place: a component placed more than once is drawn once per place (step A1).
      if (r.kind === "opened" && r.ok) expect(r.snapshot.bodies.filter((b) => b.placement === undefined).map((b) => b.name)).toEqual(golden.entries.at(-1)!.fingerprint.bodies.map((b) => b.name));
    },
  },
  rerecord: {
    title: "records the same log again from its calls",
    when: (file) => fs.existsSync(callsOf(file)),
    run: (file) => {
      const r = recordCalls(kernel, solver, JSON.parse(fs.readFileSync(callsOf(file), "utf8")) as CallsFile);
      if (!r.ok) throw new Error(r.what);
      const { project } = load(file);
      // The images its canvases show are saved beside the log, and only those.
      expect(Object.keys(r.assets).sort()).toEqual(Object.keys(assetsOf(project)).sort());
      // A difference is what the app now decides when a step lands; if it is meant, record the session again
      // (`bun scripts/project.ts record <calls>`) and review the golden diff.
      const want = project.log.split("\n"), got = r.log.split("\n");
      const first = want.findIndex((l, i) => l !== got[i]);
      expect(first, first < 0 ? "" : `line ${first + 1} differs:\n  recorded ${want[first]}\n  now      ${got[first]}`).toBe(-1);
      expect(got.length).toBe(want.length);
      // A demo's generated track (src/runtime/demo-track.ts) comes out the same too.
      if (r.track !== undefined) expect(new TextDecoder().decode(project.files.get(`sessions/${DEMO_TRACK_ID}.jsonl`))).toBe(r.track);
    },
  },
} satisfies Record<string, Check>;

/** The kinds of check, in the header's order. */
export type CheckKind = keyof typeof CHECKS;

/** The test files the checks are split over, tests/sessions-<part>.test.ts, and the kinds each runs: every kind in
 *  exactly one (tests/sessions.test.ts checks it). */
export const PARTS = {
  golden: ["golden", "file", "path"],
  backwards: ["backwards"],
  "undo-runtime": ["undo", "runtime"],
  reopen: ["reopen"],
  rerecord: ["rerecord"],
} as const satisfies Record<string, readonly CheckKind[]>;

/** The checks of the kinds part `part` runs, one describe per recording: every recording, or under `vitest --shard` the
 *  shard's share of them. */
export function describeRecordings(part: keyof typeof PARTS): void {
  const kinds: readonly CheckKind[] = PARTS[part];
  describe(`recorded sessions (${kinds.join(", ")})`, () => {
    // Value: protects=every recorded session, hand-made or scripted, against every change: the golden, file, backwards,
    // cold, path, undo/redo, reopen, runtime and re-record checks in the header; fails_when=a change moves what any recorded entry
    // builds, breaks reading or writing a log, lets the memo carry state between prefixes, makes the path or redo build
    // something else, or changes what a scripted call decides when it lands; why_new=the corpus is new (owner request
    // 2026-11-18: generic tests from replay for every change); seam=the project file → parseLog → LogPlayer, DesignOps,
    // CadRuntime, recordCalls; no_claim=re-deciding a hand-made recording's steps (its calls are not kept: "Not in this plan").
    it("has recordings", () => expect(recordings.length).toBeGreaterThan(0));
    for (const file of shardOf(recordings, inject("shard"), `sessions-${part}.test.ts`, nameOf)) {
      // A recording none of the part's kinds applies to (a hand-made one, in the re-record part) gets no describe.
      const checks = kinds.map((kind): Check => CHECKS[kind]).filter((c) => !c.when || c.when(file));
      if (checks.length === 0) continue;
      describe(nameOf(file), () => {
        for (const check of checks) it(check.title, () => check.run(file), check.timeout);
      });
    }
  });
}
