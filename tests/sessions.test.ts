// The recorded-session lane (docs/plans/2026-11-18-construction-replay.md step 2), run by `scripts/test.sh` and CI on
// every change. Every project file under tests/sessions/ and demos/ gets the same checks, so a recording added for one
// feature guards every later change (tests/sessions/README.md and demos/README.md say how to add one):
//
//   golden       replayed entry by entry, each entry builds what its golden file recorded (bodies' measures within
//                tolerances, step statuses, sketch ids and freedom, open conflicts); a failure names the first entry
//   file         the log reads back and writes again byte for byte, and through the zip unchanged
//   backwards    stepping from the end to the start gives each entry's recorded design (the memo carries nothing over)
//   cold         the whole log on a fresh replayer builds the recorded final design
//   path         the entries the final design is built from, alone, build the same design
//   undo/redo    undoing every step empties the design and redoing them all brings it back
//   runtime      the app's Open of the log shows the recorded design
//   re-record    a session written from a calls file (<name>.calls.json) records the same log again: what the app
//                decides when a step lands (snaps, ids, picked regions) has not changed; a demo, the same track too
//
// Below that, the demos' own checks (a title, a group, a caption per step, no refusal, no failed step), a coverage gate
// (every command a log can name appears in some recording), and the player itself.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Entry } from "../src/log/document.js";
import { parseLog, serializeLog } from "../src/log/file.js";
import { loadableCommands, loadedParamsError, PilotCadOps } from "../src/ops/cadops.js";
import { checkGolden, compareFingerprints, fingerprint, goldenOf, goldenText, historyOf, LogPlayer, replayLog, type Fingerprint, type Golden } from "../src/ops/player.js";
import { AssetStore } from "../src/ops/assets.js";
import { assetsOf, newProject, readProject, writeProject } from "../src/project/container.js";
import { decodeOwnPng } from "../src/project/png.js";
import { logIdOf } from "../src/project/track-file.js";
import { DEMO_TRACK_ID } from "../src/runtime/demo-track.js";
import { demoThumbnail, THUMB_HEIGHT, THUMB_WIDTH } from "../src/runtime/thumbnail.js";
import { demoProblem, isDemo, recordCalls, type CallsFile } from "../src/runtime/record.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { box, kernel, meta, must, solver } from "./support.js";

const SESSIONS = path.resolve(import.meta.dirname, "sessions");
const DEMOS = path.resolve(import.meta.dirname, "..", "demos");
const projectsIn = (dir: string) => fs.readdirSync(dir).filter((f) => f.endsWith(".nuocad")).sort().map((f) => path.join(dir, f));
const demos = projectsIn(DEMOS);
/** Every recording, by path: the sessions, then the demos. */
const recordings = [...projectsIn(SESSIONS), ...demos];
/** A recording's name in the test titles: its file name, a demo's under demos/. */
const nameOf = (file: string) => path.relative(SESSIONS, file).startsWith("..") ? path.relative(path.dirname(DEMOS), file) : path.basename(file);

/** A recording, by path: its log text, the parsed records and its golden file. */
function load(file: string) {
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
function design(f: Fingerprint) {
  const { revision: _r, head: _h, ...rest } = f;
  return rest;
}

/** What differs between two designs, compared with the golden tolerances; the steps' and sketches' lists exactly. */
function designDiff(want: Fingerprint, got: Fingerprint): string[] {
  return compareFingerprints({ ...want, revision: 0, head: 0 }, { ...got, revision: 0, head: 0 });
}

describe("recorded sessions", () => {
  // Value: protects=every recorded session, hand-made or scripted, against every change: the golden, file, backwards,
  // cold, path, undo/redo, runtime and re-record checks in the header; fails_when=a change moves what any recorded entry
  // builds, breaks reading or writing a log, lets the memo carry state between prefixes, makes the path or redo build
  // something else, or changes what a scripted call decides when it lands; why_new=the corpus is new (owner request
  // 2026-11-18: generic tests from replay for every change); seam=the project file → parseLog → LogPlayer, PilotCadOps,
  // CadRuntime, recordCalls; no_claim=re-deciding a hand-made recording's steps (its calls are not kept: "Not in this plan").
  it("has recordings", () => expect(recordings.length).toBeGreaterThan(0));
  for (const file of recordings) {
    describe(nameOf(file), () => {
      it("builds what it recorded, entry by entry", () => {
        const { entries, golden, assets } = load(file);
        const failed = checkGolden(new LogPlayer(kernel, solver, assets), entries, golden);
        expect(failed, failed ?? "").toBeNull();
      });

      it("reads back and writes again unchanged", () => {
        const { project, log } = load(file);
        expect(serializeLog(log.entries, log.header.saved, log.header.app)).toBe(project.log);
        const again = readProject(writeProject(project));
        expect(again.ok && again.project.log).toBe(project.log);
        expect(log.warnings).toEqual([]);
      });

      it("steps back to the start through the recorded designs, and builds the end cold", () => {
        const { entries, golden, assets } = load(file);
        const player = new LogPlayer(kernel, solver, assets);
        for (let k = entries.length; k >= 1; k--) {
          const diff = compareFingerprints(golden.entries[k - 1]!.fingerprint, fingerprint(player.at(entries, k)), golden.tolerances);
          expect(diff, `stepping back, entry ${k - 1} ("${entries[k - 1]!.intent}")`).toEqual([]);
        }
        const cold = fingerprint(new LogPlayer(kernel, solver, assets).at(entries, entries.length));
        expect(compareFingerprints(golden.entries.at(-1)!.fingerprint, cold, golden.tolerances)).toEqual([]);
      });

      it("builds the same design from its final path alone", () => {
        const { log, golden, assets } = load(file);
        const path = historyOf(log.entries, "path");
        expect(designDiff(golden.entries.at(-1)!.fingerprint, fingerprint(new LogPlayer(kernel, solver, assets).at(path, path.length)))).toEqual([]);
      });

      it("undoes every step and redoes them all back to the same design", () => {
        const { entries, golden, assets } = load(file);
        const ops = PilotCadOps.fromEntries(kernel, solver, entries, { assets });
        let n = 0;
        while (ops.getState().head >= 0) must(ops.undo(meta(ops, `undo ${++n}`)));
        expect([ops.getState().bodies.length, ops.getState().steps.length]).toEqual([0, 0]);
        for (let i = 0; i < n; i++) must(ops.redo(meta(ops, `redo ${i + 1}`)));
        expect(ops.redo(meta(ops, "one redo too many")).ok).toBe(false);
        expect(designDiff(golden.entries.at(-1)!.fingerprint, fingerprint(ops))).toEqual([]);
      });

      it("opens in the app's runtime as the recorded design", () => {
        const { project, golden } = load(file);
        const rt = new CadRuntime(kernel, solver);
        const r = rt.handle({ kind: "open", log: project.log, assets: assetsOf(project) });
        expect(r.kind === "opened" && r.ok).toBe(true);
        expect(r.kind === "opened" && r.ok && r.warnings.filter((w) => w.startsWith("E_ASSET"))).toEqual([]);
        expect(compareFingerprints(golden.entries.at(-1)!.fingerprint, fingerprint(rt.ops), golden.tolerances)).toEqual([]);
        // Each body once, at its first place: a component placed more than once is drawn once per place (step A1).
        if (r.kind === "opened" && r.ok) expect(r.snapshot.bodies.filter((b) => b.placement === undefined).map((b) => b.name)).toEqual(golden.entries.at(-1)!.fingerprint.bodies.map((b) => b.name));
      });

      const calls = file.replace(/\.nuocad$/, ".calls.json");
      if (fs.existsSync(calls)) {
        it("records the same log again from its calls", () => {
          const r = recordCalls(kernel, solver, JSON.parse(fs.readFileSync(calls, "utf8")) as CallsFile);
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
        });
      }
    });
  }
});

describe("demos", () => {
  const callsOf = (file: string) => JSON.parse(fs.readFileSync(file.replace(/\.nuocad$/, ".calls.json"), "utf8")) as CallsFile;

  // Value: protects=every demo in demos/ is scripted, named for the gallery, captioned step by step, and shows only what
  // works, at every entry and at its end; and demos/README.md lists each one; fails_when=a demo loses its calls file,
  // title, group, order or a caption, gains a refused call, ends with a failed step or an open conflict, or is missing
  // from the README; why_new=the demo corpus is new (owner, 2026-12-13: one demo per feature group, each also a test);
  // seam=demos/*.calls.json, the golden files, the generated track, demos/README.md; no_claim=how a demo plays in the app
// (tests/ui.test.ts, the replay's presentation).
  it("has demos", () => expect(demos.length).toBeGreaterThan(0));
  for (const file of demos) {
    it(`${nameOf(file)} is a scripted demo that shows only what works`, () => {
      expect(fs.existsSync(file.replace(/\.nuocad$/, ".calls.json")), "a demo is recorded from its calls file").toBe(true);
      const calls = callsOf(file);
      expect(isDemo(calls), "a demo's calls file has a title").toBe(true);
      expect(demoProblem(calls)).toBeNull();
      const { golden } = load(file);
      for (const [i, e] of golden.entries.entries()) {
        // A retracted step is history a demo may show (an amend taken back); failed, conflict and skipped are not.
        const failed = e.fingerprint.steps.filter((x) => x.status !== "ok" && x.status !== "retracted");
        expect(failed, `entry ${i}: every step builds`).toEqual([]);
      }
      expect(golden.entries.at(-1)!.fingerprint.conflicts).toEqual([]);
      // Its project holds the track a replay of it follows (captions, tools, dialogs, clicks), made for this log.
      const { project } = load(file);
      const track = project.files.get(`sessions/${DEMO_TRACK_ID}.jsonl`);
      expect(track, "a demo's project holds its generated track: record it again").toBeDefined();
      const header = JSON.parse(new TextDecoder().decode(track).split("\n")[0]!) as { log: { first: string; to: number } };
      expect(header.log).toMatchObject({ first: logIdOf(project.log).first, to: golden.entries.length });
    });

    // Value: protects=every demo carries the gallery's picture of its finished part, of the size the gallery shows, and
    // it still shows what the demo builds; fails_when=a demo is recorded without its picture, or a change moves what the
    // part looks like without the picture being drawn again; why_new=the gallery's pictures (owner, 2026-12-14);
    // seam=demoThumbnail over the demo's log; no_claim=how the picture looks in the app's theme.
    it(`${nameOf(file)} has the gallery's picture of its finished part`, () => {
      // Drawn again from the log, it differs from the stored one in few pixels (a tessellation or float change moves
      // an edge by a sample); more, and the part looks otherwise: record the demo again and look at the picture.
      const picture = file.replace(/\.nuocad$/, ".png");
      expect(fs.existsSync(picture), "a demo's picture is recorded beside it: record it again").toBe(true);
      const stored = decodeOwnPng(new Uint8Array(fs.readFileSync(picture)));
      const { project } = load(file);
      const fresh = decodeOwnPng(demoThumbnail(kernel, solver, project.log, assetsOf(project)));
      expect([stored.width, stored.height]).toEqual([THUMB_WIDTH, THUMB_HEIGHT]);
      let moved = 0, drawn = 0;
      for (let i = 0; i < fresh.rgba.length; i += 4) {
        if (fresh.rgba[i + 3]! > 0) drawn++;
        if ([0, 1, 2, 3].some((c) => Math.abs(fresh.rgba[i + c]! - stored.rgba[i + c]!) > 24)) moved++;
      }
      expect(drawn / (THUMB_WIDTH * THUMB_HEIGHT), "the part fills the picture").toBeGreaterThan(0.15);
      expect(moved / (THUMB_WIDTH * THUMB_HEIGHT), "pixels that moved").toBeLessThan(0.005);
    });
  }

  it("has one calls file per demo, unique titles and orders, and a README line for each", () => {
    const scripts = fs.readdirSync(DEMOS).filter((f) => f.endsWith(".calls.json")).map((f) => f.replace(/\.calls\.json$/, ""));
    expect(scripts.sort()).toEqual(demos.map((f) => path.basename(f, ".nuocad")).sort());
    const all = demos.map(callsOf);
    expect(new Set(all.map((c) => c.title)).size).toBe(all.length);
    expect(new Set(all.map((c) => c.order)).size).toBe(all.length);
    const readme = fs.readFileSync(path.join(DEMOS, "README.md"), "utf8");
    for (const f of demos) expect(readme, `demos/README.md lists ${path.basename(f)}`).toContain(`\`${path.basename(f, ".nuocad")}\``);
  });
});

/** Commands no demo shows yet. The list may only shrink: a demo that shows one fails the gate until its name goes,
 *  and a new command fails it until a demo shows it (demos/README.md). */
// The plan-scans commands (docs/plans/2026-12-13-plan-scans.md) landed on main while the demos were built: their demo
// waits (TODOS.md, "Feature demos").
const DEMO_UNCOVERED: ReadonlySet<string> = new Set([
  "sketch.insert_svg",
  "sketch.insert_dxf",
  "solid.emboss",
  "solid.engrave",
  "canvas.insert",
  "canvas.edit",
  "canvas.frame_sketch",
  "canvas.calibrate",
  "canvas.straighten",
  "canvas.delete",
  "canvas.to_sketch",
  // Requirements and intended contacts (docs/plans/2026-12-16-clearance-requirements.md): a demo comes with their UI (R6).
  "requirement.clearance",
  "requirement.no_overlap",
  "requirement.rationale",
  "assembly.intended_contact.add",
  "assembly.intended_contact.remove",
  // STEP import (docs/plans/2026-11-18-extensions-mesh-assemblies.md, step X2): its demo waits for a look at Insert STEP
  // in the app (TODOS.md, "Feature demos"); tests/sessions/step-import covers both.
  "file.insert_step",
  "file.import_body",
  // The design's parameters (step P1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md): their demo is still to
  // come (TODOS.md).
  "parameters.add",
  "parameters.change",
  "parameters.rename",
  "parameters.delete",
  "parameters.favorite",
  "parameters.move",
  "parameters.comment",
  "parameters.group.create",
  "parameters.group.rename",
  "parameters.group.delete",
  "parameters.group.assign",
  "parameters.name_driven",
  "parameters.import",
  // Mesh import (same plan, steps M3 and M5): its demo waits for a look at Insert Mesh in the app (TODOS.md, "Feature
  // demos"); tests/sessions/mesh-import covers all three.
  "file.insert_mesh",
  "file.import_mesh",
  "mesh.convert",
  // Remove (step PN1 of the same plan's Paste New of moved work): its demo comes with the Paste New steps that use it;
  // tests/sessions/solid-remove covers it.
  "solid.remove",
  // Paste lands the look appearance.copy (a read) kept, and a demo holds no read: the appearances recording calls it.
  "appearance.paste",
]);

describe("demo coverage", () => {
  // Value: protects=every construction command a log can name, and the op, amend and undo/redo entries, is shown by
  // some demo in the gallery (owner, 2026-12-14: a handful of demos covering every major construction feature), and the
  // list of gaps only shrinks; fails_when=a command is added without a demo that shows it, or a gap is closed without
  // taking it off the list; why_new=the demo gallery's coverage (plan step D5); seam=the demos' logs against cadops.ts
  // loadableCommands(); no_claim=which parameters a demo calls a command with.
  it("shows every command and entry kind in some demo, and lists only real gaps", () => {
    const seen = new Set<string>();
    for (const file of demos) {
      for (const e of load(file).entries as Entry[]) {
        seen.add(`entry:${e.kind}`);
        if (e.kind === "op") seen.add(e.command);
        if (e.kind === "requirement") seen.add(e.check ? `requirement.${e.check}` : "requirement.rationale");
      }
    }
    const wanted = [...[...loadableCommands()].filter((c) => !NOT_LOGGED.has(c)), ...["op", "amend", "head"].map((k) => `entry:${k}`)];
    const missing = wanted.filter((c) => !seen.has(c) && !DEMO_UNCOVERED.has(c));
    const closed = [...DEMO_UNCOVERED].filter((c) => seen.has(c));
    expect(missing, "no demo shows these: add them to the demo of their group (demos/README.md)").toEqual([]);
    expect(closed, "a demo shows these now: take them off DEMO_UNCOVERED").toEqual([]);
  });
});

/** Commands a log never names: the queries, undo and redo (head entries) and Cancel Sketch (a retract of its opener). */
// sketch.redefine lands as an amend of its sketch's sketch.create (owner decision 2026-11-19), never as an op of its own.
// sketch.create3d lands as a sketch.create and a sketch.options {sketch_3d: true} in one unit (cadops.ts create3d).
// selection.delete lands as the canvas.delete steps of one unit (src/ops/selectionops.ts); the canvases recording calls it.
// canvas.decal lands as a canvas.insert step on the face (cadops.ts insertDecal); the decals recording calls it.
// component.activate and component.activate.parent update session state with no log entry; component.from_bodies lands
// component.create + component.move_bodies steps in one unit (components.calls.json and demos/components.calls.json call all three).
// Occurrences (step A1): occurrence.move, .ground and .reparent amend the entry that placed the occurrence (owner decision
// 2026-12-20: a move is no step); component.paste_new lands a copy of the component's steps in one unit;
// component.mirror lands occurrence.copy (as instance) or component.create and component.mirror.body steps (as
// opposite_hand). occurrences.calls.json calls all five.
const NOT_LOGGED: ReadonlySet<string> = new Set(["sketch.create3d", "inspect.measure", "sketch.inspect", "sketch.solve", "sketch.export_dxf", "edit.undo", "edit.redo", "sketch.cancel", "sketch.redefine", "selection.delete", "canvas.decal", "component.activate", "component.activate.parent", "component.from_bodies", "occurrence.move", "occurrence.ground", "occurrence.reparent", "component.paste_new", "component.mirror"]);
/** Commands and entry kinds no recording covers yet. The list may only shrink: a recording that covers one fails this
 *  test until its name goes, and a new command fails it until a recording covers it (tests/sessions/README.md). */
const UNCOVERED: ReadonlySet<string> = new Set(["entry:resolution"]);

describe("recording coverage", () => {
  // Value: protects=every command a log can name, and every entry kind, is replayed by some recording, so the golden and
  // invariant checks above guard it; and the list of gaps only shrinks; fails_when=a command is added to the core without
  // a recording that uses it, or a gap is closed without taking it off the list; why_new=owner request 2026-11-18 (future
  // work keeps the replay tests); seam=the corpus's logs against cadops.ts loadableCommands(); no_claim=which params a command
  // was called with.
  it("covers every command and entry kind, and lists only real gaps", () => {
    const seen = new Set<string>();
    for (const file of recordings) {
      for (const e of load(file).entries as Entry[]) {
        seen.add(`entry:${e.kind}`);
        if (e.kind === "op") seen.add(e.command);
        // A requirement entry is what requirement.clearance, .no_overlap or .rationale lands.
        if (e.kind === "requirement") seen.add(e.check ? `requirement.${e.check}` : "requirement.rationale");
      }
    }
    const wanted = [...[...loadableCommands()].filter((c) => !NOT_LOGGED.has(c)), ...["op", "amend", "retract", "resolution", "head", "requirement"].map((k) => `entry:${k}`)];
    const missing = wanted.filter((c) => !seen.has(c) && !UNCOVERED.has(c));
    const closed = [...UNCOVERED].filter((c) => seen.has(c));
    expect(missing, "no recording uses these: add one (tests/sessions/README.md)").toEqual([]);
    expect(closed, "covered now: take them off UNCOVERED").toEqual([]);
  });
});

describe("the log player", () => {
  const session = () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops);
    must(ops.solid.fillet({ edges: { all: extrude.feature }, radius: 2 }, meta(ops, "round every edge")));
    must(ops.undo(meta(ops, "undo the fillet")));
    must(ops.amend(extrude.feature, { distance: 8 }, meta(ops, "thinner")));
    return ops;
  };

  // Value: protects=a prefix replays to the design as it stood then, on a document of its own, and the two histories:
  // everything (the undone fillet and its undo seen) and the path (only what the final design is built from);
  // fails_when=a prefix reaches the open document, the path keeps the undone dead end or its undo, or loses a step;
  // why_new=the player is new; seam=LogPlayer.at, historyOf; no_claim=the app's player (step 3).
  it("replays any prefix, of everything or of the path", () => {
    const ops = session();
    const all = historyOf(ops.entries(), "everything");
    const path = historyOf(ops.entries(), "path");
    expect(all.map((e) => e.intent)).toEqual(["a sketch", "the outline", "done sketching", "thickness", "round every edge", "undo the fillet", "thinner"]);
    expect(path.map((e) => e.intent)).toEqual(["a sketch", "the outline", "done sketching", "thickness", "thinner"]);
    const player = new LogPlayer(kernel, solver);
    expect(player.at(all, 5).getState().steps.at(-1)!.command).toBe("solid.fillet");
    expect(player.at(all, 6).getState().steps.map((s) => s.command)).not.toContain("solid.fillet");
    expect(fingerprint(player.at(path, path.length)).bodies).toEqual(fingerprint(ops).bodies);
    expect(fingerprint(player.at(all, all.length))).toEqual(fingerprint(ops));
    expect(fingerprint(replayLog(kernel, solver, all, 0)).steps).toEqual([]);
    expect(ops.getState().revision).toBe(7); // untouched
  });

  // Value: protects=stepping forwards and back through a log gives the same fingerprint at each entry (the memo answers,
  // nothing accumulates between prefixes); fails_when=a shared replayer carries one prefix's state into another;
  // why_new=the player shares one Replayer across prefixes; seam=LogPlayer.at; no_claim=timing.
  it("gives the same design at an entry whichever way it is reached", () => {
    const all = historyOf(session().entries(), "everything");
    const player = new LogPlayer(kernel, solver);
    const forwards = all.map((_, i) => fingerprint(player.at(all, i + 1)));
    const backwards = all.map((_, i) => fingerprint(player.at(all, all.length - i))).reverse();
    expect(backwards).toEqual(forwards);
  });

  // Value: protects=a replay that builds something else fails naming the first such entry, its intent and what moved,
  // and a golden of another length is refused; fails_when=the comparison ignores a measure, a count or a status, or
  // names a later entry; why_new=the golden files are new; seam=checkGolden on a changed golden; no_claim=none.
  it("names the first entry that builds something else", () => {
    const all = historyOf(session().entries(), "everything");
    const player = new LogPlayer(kernel, solver);
    const golden = goldenOf(player, all);
    expect(checkGolden(player, all, golden)).toBeNull();
    expect(JSON.parse(goldenText(golden))).toEqual(golden);
    const moved: Golden = JSON.parse(goldenText(golden));
    const fp = moved.entries[3]!.fingerprint as unknown as { bodies: { volume: number; bbox: number[] }[] };
    fp.bodies[0]!.volume += 1;
    fp.bodies[0]!.bbox[5] = 21;
    expect(checkGolden(player, all, moved)).toBe('entry 3 (op, "thickness") builds something else:\n  body Box volume: recorded 24001, replayed 24000\n  body Box bounding box max z: recorded 21, replayed 20');
    expect(checkGolden(player, all.slice(1), golden)).toMatch(/records 7 entries, the log has 6/);
    // Within the tolerances: no difference.
    const near = structuredClone(golden.entries[3]!.fingerprint) as unknown as { bodies: { volume: number }[] };
    near.bodies[0]!.volume *= 1 + 1e-9;
    expect(compareFingerprints(golden.entries[3]!.fingerprint, near as never)).toEqual([]);
  });
});

describe("recording from a calls file", () => {
  // Value: protects=a calls file that names what an earlier call made is refused, naming the call, when the reference
  // points past the calls so far, at a call that was refused, or at a value its result does not have, and an expected
  // refusal with another code is refused too; fails_when=substitute passes an unresolved `$n` on as a string or
  // undefined (the corpus records a session that builds something other than its calls say), or any `refused` code is
  // accepted; why_new=the re-record test and the script fixtures cover only calls whose references resolve and an unmet
  // or plain refusal; seam=recordCalls; no_claim=writing the project and golden files (scripts/project.ts record).
  it("refuses a reference that names no landed call or no value, and a refusal with another code", () => {
    const sketch = { intent: "a sketch", call: { op: "sketch.create", params: { plane: "XY" } } } as const;
    const record = (...calls: CallsFile["calls"]) => recordCalls(kernel, solver, { description: "x", calls });
    expect(record(sketch, { intent: "finish it", call: { op: "sketch.finish", params: { sketch: "$5" } } as never })).toEqual({ ok: false, what: 'call 1 ("finish it"): $5 names call 5, which is not an earlier call that landed' });
    expect(record(sketch, { intent: "a point", call: { op: "sketch.edit", command: "sketch.point", params: { at: "$0.created.points.9" } } as never })).toEqual({ ok: false, what: 'call 1 ("a point"): $0.created.points.9: call 0\'s result has no created.points.9' });
    const finishNothing = { intent: "finish nothing", refused: "Disabled", call: { op: "sketch.finish", params: {} } } as const;
    expect(record(finishNothing, { intent: "use it", call: { op: "sketch.finish", params: { sketch: "$0" } } as never })).toMatchObject({ ok: false, what: expect.stringContaining("$0 names call 0, which is not an earlier call that landed") });
    expect(record({ ...finishNothing, refused: "BadParams" })).toMatchObject({ ok: false, what: expect.stringMatching(/^call 0 \("finish nothing"\) was refused with Disabled, not BadParams: /) });
    expect(record(finishNothing, sketch)).toMatchObject({ ok: true });
  });

  // Value: protects=a read in a calls file (file.save_mesh between the steps) is checked, not just run: a result that departs
  // from `expect` (a value, a list's length, a nested key) fails the recording naming the read and where, and so do a read
  // marked `refused` that answers, a refusal with another code and an unexpected refusal; fails_when=departure() passes
  // every value, or recordCalls ignores `refused` on a read, so stl-export.calls.json's expect blocks guard nothing;
  // why_new=stl-export is the only corpus file with reads and only its passing path runs; seam=recordCalls;
  // no_claim=the corpus's own expect values (the re-record test runs those).
  it("checks a read's result against `expect`, and its refusal against `refused`", () => {
    const record = (...calls: CallsFile["calls"]) => recordCalls(kernel, solver, { description: "x", calls });
    const block: CallsFile["calls"] = [
      { intent: "a sketch", call: { op: "sketch.create", params: { plane: "XY" } } },
      { intent: "the outline", call: { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } } as never },
      { intent: "done", call: { op: "sketch.finish", params: {} } },
      { intent: "the block", call: { op: "solid.extrude", params: { distance: 20, name: "Block" } } },
    ];
    const save = (rest: Omit<Extract<CallsFile["calls"][number], { read: string }>, "read" | "intent">) => ({ intent: "save it", read: "file.save_mesh", ...rest });
    expect(record(...block, save({ expect: { triangles: 12, bodies: [{ name: "Block", triangles: 12 }] } }))).toMatchObject({ ok: true });
    expect(record(...block, save({ expect: { triangles: 13 } }))).toEqual({ ok: false, what: 'read 4 ("save it") answered otherwise than the file expects at /triangles: expected 13, got 12' });
    expect(record(...block, save({ expect: { bodies: [{ name: "Block" }, { name: "Pin" }] } }))).toMatchObject({ ok: false, what: expect.stringContaining("at /bodies: expected a list of 2, got ") });
    expect(record(...block, save({ expect: { bodies: [{ name: "Lid" }] } }))).toMatchObject({ ok: false, what: expect.stringContaining('at /bodies/0/name: expected "Lid", got "Block"') });
    expect(record(...block, save({ refused: "BadParams" }))).toEqual({ ok: false, what: 'read 4 ("save it") answered; the file says it is refused with BadParams' });
    expect(record(...block, save({ params: { chord: 0 }, refused: "Disabled" }))).toMatchObject({ ok: false, what: expect.stringMatching(/^read 4 \("save it"\) was refused with BadParams, not Disabled: /) });
    expect(record(save({}))).toMatchObject({ ok: false, what: expect.stringMatching(/^read 0 \("save it"\) was refused: Disabled: /) });
    expect(record(save({ refused: "Disabled" }), ...block)).toMatchObject({ ok: true });
  });

  // Value: protects=a view read in a calls file (agent views V4) is answered from a picture drawn without the app and
  // checked like any read: its label table against `expect`, its refusal against `refused`, and the camera it moves kept
  // for the next view read; fails_when=recordCalls sends view.* to the runtime (which knows no such read), checks
  // nothing, or starts each view read from a fresh camera; why_new=view reads are new; seam=recordCalls → viewRead;
  // no_claim=agent-views.calls.json's own values (the re-record test runs those).
  it("answers a view read from a picture drawn without the app, and checks it like any read", () => {
    const record = (...calls: CallsFile["calls"]) => recordCalls(kernel, solver, { description: "x", calls });
    const block: CallsFile["calls"] = [
      { intent: "a sketch", call: { op: "sketch.create", params: { plane: "XY" } } },
      { intent: "the outline", call: { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } } as never },
      { intent: "done", call: { op: "sketch.finish", params: {} } },
      { intent: "the block", call: { op: "solid.extrude", params: { distance: 20, name: "Block" } } },
    ];
    const look = (rest: Omit<Extract<CallsFile["calls"][number], { read: string }>, "intent">) => ({ intent: "look", ...rest });
    expect(record(...block, look({ read: "view.render", params: { view: "top", labels: "faces" }, expect: { renderer: "software", labelled: [{ label: "F1", body: "Block", ref: { role: "top" } }] } }))).toMatchObject({ ok: true });
    // expect names a step as params do: "$3" is the block's extrude.
    expect(record(...block, look({ read: "view.render", params: { view: "top", labels: "faces" }, expect: { labelled: [{ ref: { step: "$3", role: "top" } }] } }))).toMatchObject({ ok: true });
    expect(record(...block, look({ read: "view.render", params: { view: "top", labels: "faces" }, expect: { labelled: [{ ref: { step: "$2" } }] } }))).toMatchObject({ ok: false, what: expect.stringContaining("at /labelled/0/ref/step: expected ") });
    expect(record(...block, look({ read: "view.render", params: { view: "top", labels: "faces" }, expect: { labelled: [{ ref: { role: "bottom" } }] } }))).toMatchObject({ ok: false, what: expect.stringContaining('read 4 ("look") answered otherwise than the file expects at /labelled/0/ref/role: expected "bottom", got "top"') });
    expect(record(...block, look({ read: "view.render", params: { source: "viewport" }, refused: "BadParams" }))).toMatchObject({ ok: false, what: expect.stringMatching(/^read 4 \("look"\) was refused with Unavailable, not BadParams: /) });
    expect(record(...block, look({ read: "view.highlight", params: { refs: ["Block"] } }))).toMatchObject({ ok: false, what: expect.stringMatching(/^read 4 \("look"\) was refused: UnknownCommand: /) });
    // view.apply turns the recording's one camera; the next picture is taken from it.
    expect(record(...block, look({ read: "view.apply", params: { view: "front" } }), look({ read: "view.render", params: {}, expect: { camera: { yaw: 0, pitch: 0 } } }))).toMatchObject({ ok: true });
    // Value: protects=a view read's `refused` passes when the refusal matches and fails when the read answers, a pick
    // before any picture is refused Disabled, view.state answers with no user, and an expect naming no earlier call
    // fails naming the read; fails_when=the view branch skips the refused checks, or expect's substitution error
    // escapes as a throw; why_new=the assertions above cover a mismatched refusal only; seam=none;
    // no_claim=none beyond protects.
    expect(record(...block, look({ read: "view.render", params: { source: "viewport" }, refused: "Unavailable" }))).toMatchObject({ ok: true });
    expect(record(...block, look({ read: "view.render", params: { view: "top" }, refused: "Unavailable" }))).toEqual({ ok: false, what: 'read 4 ("look") answered; the file says it is refused with Unavailable' });
    expect(record(...block, look({ read: "view.pick", params: { pixels: [[10, 10]] }, refused: "Disabled" }))).toMatchObject({ ok: true });
    expect(record(...block, look({ read: "view.state", params: {}, expect: { user: null, bodies: ["Block"], selection: { count: 0 } } }))).toMatchObject({ ok: true });
    expect(record(...block, look({ read: "view.render", params: {}, expect: { labelled: [{ ref: { step: "$9" } }] } }))).toEqual({ ok: false, what: 'read 4 ("look"): $9 names call 9, which is not an earlier call that landed' });
  });
});
