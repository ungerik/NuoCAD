// Take over's project side (src/project/handover.ts; "Feature demos" D4 in docs/plans/2026-11-18-construction-replay.md):
// a demo's project cut at a revision opens to the design the replay showed there, with tracks and voice notes that
// stop there too.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { addAudio, audioOf } from "../src/project/audio.js";
import { assetsOf, readProject, writeProject, type Project } from "../src/project/container.js";
import { addEvidence, evidenceFile, evidenceOf, EVIDENCE_INDEX } from "../src/project/evidence.js";
import { projectUpTo } from "../src/project/handover.js";
import { logIdOf } from "../src/project/track-file.js";
import { compareFingerprints, fingerprint, type Golden } from "../src/ops/player.js";
import { DEMO_TRACK_ID } from "../src/runtime/demo-track.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { parseTrack } from "../src/ui/track.js";
import { DEFAULT_CAMERA } from "../src/ui/viewport/camera.js";
import { kernel, solver } from "./support.js";

const DEMOS = path.resolve(import.meta.dirname, "..", "demos");
const demos = fs.readdirSync(DEMOS).filter((f) => f.endsWith(".nuocad")).sort();

function demo(file: string): { project: Project; golden: Golden } {
  const r = readProject(new Uint8Array(fs.readFileSync(path.join(DEMOS, file))));
  if (!r.ok) throw new Error(r.error.what);
  return { project: r.project, golden: JSON.parse(fs.readFileSync(path.join(DEMOS, file.replace(/\.nuocad$/, ".golden.json")), "utf8")) as Golden };
}

const trackOf = (p: Project) => new TextDecoder().decode(p.files.get(`sessions/${DEMO_TRACK_ID}.jsonl`));

describe("a demo taken over", () => {
  // Value: protects=Take over at the first step, the middle and the end of every demo opens to the design the replay
  // showed there, as its golden file holds it; fails_when=the cut keeps an entry too many or too few, or drops the
  // log's header; why_new=D4 (owner, 2026-12-14: stop a demo and continue from there yourself); seam=projectUpTo, then
  // the app runtime's open; no_claim=the app's dialogs (tests/demos.test.ts).
  for (const file of demos) {
    it(`${file} opens, cut at the first, middle and last step, to the design shown there`, () => {
      const { project, golden } = demo(file);
      const n = golden.entries.length;
      for (const k of [1, Math.ceil(n / 2), n]) {
        const cut = projectUpTo(project, k);
        const rt = new CadRuntime(kernel, solver);
        const r = rt.handle({ kind: "open", log: cut.log, assets: assetsOf(cut) }); // as the app opens it (src/ui/file.ts)
        expect(r.kind === "opened" && r.ok, `${file} at ${k}`).toBe(true);
        expect(compareFingerprints(golden.entries[k - 1]!.fingerprint, fingerprint(rt.ops), golden.tolerances), `${file} at ${k}`).toEqual([]);
        expect(logIdOf(cut.log).revision).toBe(k);
      }
    });
  }

  // Value: protects=the copy's session track and voice notes end where the design does, so Replay Construction of it
  // still follows and narrates, and says nothing of a dropped step; fails_when=the cut track spans past the log (a
  // replay would drop it), keeps the next step's caption, tool or picks, or a voice note of a dropped step survives;
  // why_new=D4; seam=projectUpTo; no_claim=how a replay draws the events.
  it("keeps the track and the voice notes up to the step shown, and nothing of the steps dropped", () => {
    const { project } = demo("sketch-basics.nuocad");
    const wav = new Uint8Array(44);
    let p = project;
    for (const rev of [2, 4, 9]) {
      const added = addAudio(p, wav, { mime: "audio/wav", rev, durationMs: 500, at: "2026-01-01T00:00:00.000Z", id: `n${rev}` });
      if (!added.ok) throw new Error(added.what);
      p = added.project;
    }
    // A track of another sitting that begins after the cut goes; one whose header cannot be read too.
    const late = trackOf(p).replace('"from":0', '"from":7').replace(/^\{"rev":[0-6],.*\n/gm, "");
    p = { ...p, files: new Map([...p.files, ["sessions/late.jsonl", new TextEncoder().encode(late)], ["sessions/bad.jsonl", new TextEncoder().encode("not json\n")]]) };

    const cut = projectUpTo(p, 4);
    expect(audioOf(cut).clips.map((c) => c.id)).toEqual(["n2", "n4"]);
    expect(cut.files.has("sessions/late.jsonl")).toBe(false);
    expect(cut.files.has("sessions/bad.jsonl")).toBe(false);
    const parsed = parseTrack(trackOf(cut), logIdOf(cut.log));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.header.log.to).toBe(4);
    expect(parsed.events.every((e) => e.rev <= 4)).toBe(true);
    // The caption of step 4 (keyed at revision 3) stays; step 5's (at revision 4), its tool and its picks go, and the
    // tool step 4 was drawn with is put down there.
    expect(parsed.events.some((e) => e.kind === "caption" && e.rev === 3)).toBe(true);
    expect(parsed.events.filter((e) => e.rev === 4)).toMatchObject([{ kind: "tool", tool: null }]);
    // It is a project Save can write and Open read again.
    const again = readProject(writeProject(cut));
    expect(again.ok && again.project.log).toBe(cut.log);
    // The demo's own project is left as it was.
    expect(logIdOf(p.log).revision).toBe(11);
  });

  // Value: protects=a taken-over design keeps only the export records of revisions it still has: its log names other
  // content at the later ones once the person edits, so a record past the cut would trace a file to the wrong design
  // state; a line that is no record stays as read, an index left empty goes, and an id is never handed out twice;
  // fails_when=projectUpTo keeps
  // evidence.jsonl whole (as before the review fix), drops the records at or before the cut, or writes an empty index;
  // why_new=evidence records and Take over met when main was merged in; seam=none; no_claim=none beyond protects.
  it("keeps the export records up to the step shown, and none of the steps dropped", () => {
    const { project } = demo("sketch-basics.nuocad");
    let p = project;
    for (const rev of [2, 4, 9]) {
      const added = addEvidence(p, { rev, at: "2026-01-01T00:00:00.000Z", command: "file.save_mesh", params: {}, files: [evidenceFile(`r${rev}.stl`, new Uint8Array([rev]))] });
      if (!added.ok) throw new Error(added.what);
      p = added.project;
    }
    const text = new TextDecoder().decode(p.files.get(EVIDENCE_INDEX)!);
    p = { ...p, files: new Map([...p.files, [EVIDENCE_INDEX, new TextEncoder().encode(`${text}not json\n`)]]) };
    const cut = projectUpTo(p, 4);
    expect(evidenceOf(cut).records.map((r) => [r.id, r.rev])).toEqual([["x1", 2], ["x2", 4]]);
    expect(new TextDecoder().decode(cut.files.get(EVIDENCE_INDEX)!).trimEnd().split("\n").at(-1)).toBe("not json");
    expect(evidenceOf(p).records).toHaveLength(3); // the demo's own project is left as it was
    const clean = { ...p, files: new Map([...p.files, [EVIDENCE_INDEX, new TextEncoder().encode(text)]]) };
    expect(projectUpTo(clean, 1).files.has(EVIDENCE_INDEX)).toBe(false);
    expect(projectUpTo(clean, 9).files.get(EVIDENCE_INDEX)).toBe(clean.files.get(EVIDENCE_INDEX));
    // Records need not be in revision order (an export reads the revision it was made at, and finishes later): a cut
    // that keeps x2 alone leaves the next record x3, not a second x2.
    let q = demo("sketch-basics.nuocad").project;
    for (const rev of [9, 4]) {
      const added = addEvidence(q, { rev, at: "t", command: "c", params: {}, files: [evidenceFile("f", new Uint8Array([rev]))] });
      if (!added.ok) throw new Error(added.what);
      q = added.project;
    }
    const next = addEvidence(projectUpTo(q, 4), { rev: 4, at: "t", command: "c", params: {}, files: [evidenceFile("g", new Uint8Array([1]))] });
    expect(next.ok && evidenceOf(next.project).records.map((r) => r.id)).toEqual(["x2", "x3"]);
  });

  // Value: protects=a person's own track in the project keeps the view at the cut revision (camera,
  // selection) but not the next step's tool, and loses a line it cannot read; a Take over before the first step hands
  // over the empty design; fails_when=the VIEW_KINDS clause is dropped (the copy opens with the wrong view) or widened
  // to the tool, an unreadable event line survives the cut, or revision 0 keeps the first entry or a track no replay can place; why_new=the demo track
  // has no view events and the cuts above start at step 1; seam=none (projectUpTo, then the app runtime's open);
  // no_claim=how a replay applies the kept camera.
  it("keeps the view at the cut revision, drops unreadable events, and cuts to the empty design at 0", () => {
    const { project } = demo("sketch-basics.nuocad");
    const first = logIdOf(project.log).first;
    const header = JSON.stringify({ kind: "track", schema: 1, id: "own", started: "2026-01-01T00:00:00.000Z", log: { first, from: 0, to: 11 } });
    const own = [
      header,
      JSON.stringify({ rev: 3, t: 3000, kind: "tool", tool: "sketch.line" }),
      JSON.stringify({ rev: 4, t: 4000, kind: "camera", camera: DEFAULT_CAMERA }),
      JSON.stringify({ rev: 4, t: 4100, kind: "tool", tool: "sketch.arc.tangent" }),
      "{ not json",
      JSON.stringify({ rev: "3", t: 3500, kind: "camera", camera: DEFAULT_CAMERA }),
      JSON.stringify({ rev: 5, t: 5000, kind: "camera", camera: DEFAULT_CAMERA }),
    ].join("\n") + "\n";
    const p: Project = { ...project, files: new Map([...project.files, ["sessions/own.jsonl", new TextEncoder().encode(own)]]) };

    const cut = projectUpTo(p, 4);
    const kept = new TextDecoder().decode(cut.files.get("sessions/own.jsonl")).trim().split("\n");
    expect(kept.slice(1).map((l) => JSON.parse(l) as { rev: number; kind: string }).map((e) => `${e.rev}:${e.kind}`)).toEqual(["3:tool", "4:camera", "4:tool"]);
    expect(JSON.parse(kept.at(-1)!)).toMatchObject({ rev: 4, kind: "tool", tool: null }); // the line tool, put down at the cut
    const parsed = parseTrack(kept.join("\n") + "\n", logIdOf(cut.log));
    expect(parsed.ok && parsed.header.log.to).toBe(4);

    const empty = projectUpTo(p, 0);
    expect(logIdOf(empty.log).revision).toBe(0);
    const rt = new CadRuntime(kernel, solver);
    const r = rt.handle({ kind: "open", log: empty.log });
    expect(r.kind === "opened" && r.ok && r.snapshot.steps.length).toBe(0);
    // No track is left: each names the demo log's first entry, which the empty log has not.
    expect([...empty.files.keys()].filter((n) => n.startsWith("sessions/"))).toEqual([]);
  });

  // Value: protects=a cut right after a step made in a dialog (Extrude, Fillet) or with a sketch tool closes that dialog
  // and puts the tool down at the cut revision, so a later replay of the person's design shows no demo dialog card over
  // their own steps; fails_when=the cut drops the closes keyed at the cut revision with the next step's events and adds
  // none (the dialog stays open to the end of the track); why_new=the cuts above check which events stay, not the
  // dialog and tool they leave; seam=none (projectUpTo, then the track's last dialog and tool events); no_claim=how the
  // overlay draws a card.
  it("closes the dialog and the tool of the step at the cut", async () => {
    const { project } = demo("solid-modeling.nuocad");
    const last = (events: readonly { kind: string }[], kind: string) => events.filter((e) => e.kind === kind).at(-1) as Record<string, unknown> | undefined;
    const to = logIdOf(project.log).revision;
    // At 4 the Extrude just landed, at 30 the Fillet, at 2 the rectangle tool was out; the end closes what is open.
    for (const rev of [2, 4, 30, to]) {
      const cut = projectUpTo(project, rev);
      const parsed = parseTrack(trackOf(cut), logIdOf(cut.log));
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      expect(last(parsed.events, "dialog")?.["dialog"] ?? null, `dialog at ${rev}`).toBeNull();
      expect(last(parsed.events, "tool")?.["tool"] ?? null, `tool at ${rev}`).toBeNull();
      expect(parsed.events.every((e) => e.rev <= rev)).toBe(true);
    }
    // Value (extension): protects=the cut reads a track a replay would read: a `null` or non-object line is skipped, not
    // thrown on; a dialog event without its field is no close; a track that ended before the cut is left as it ended
    // (a close past its end would make the replay refuse it); a full track keeps room for its closes; fails_when=
    // projectUpTo throws on such a line, counts a malformed event as a close, or writes an event past the header's end
    // or past the reader's cap (Codex at ship, 2026-12-14); why_new=the cuts above read only well-formed tracks;
    // seam=projectUpTo; no_claim=the recorder's own cap.
    const first = logIdOf(project.log).first;
    const header = (to: number) => JSON.stringify({ kind: "track", schema: 1, id: "own", started: "2026-01-01T00:00:00.000Z", log: { first, from: 0, to } });
    const withOwn = (lines: string[]): Project => ({ ...project, files: new Map([...project.files, ["sessions/own.jsonl", new TextEncoder().encode(lines.join("\n") + "\n")]]) });
    const ownAfter = (p: Project, rev: number) => {
      const cut = projectUpTo(p, rev);
      const parsed = parseTrack(new TextDecoder().decode(cut.files.get("sessions/own.jsonl")), logIdOf(cut.log));
      if (!parsed.ok) throw new Error(parsed.what);
      return parsed.events;
    };
    const card = { kind: "fillet", radius: "1 mm", edges: [] };
    const odd = withOwn([header(10), "null", "[1]", JSON.stringify({ rev: 1, t: 10, kind: { toString: null } }), JSON.stringify({ rev: 2, t: 20, kind: "dialog", dialog: card }), JSON.stringify({ rev: 3, t: 30, kind: "dialog" })]);
    expect(last(ownAfter(odd, 4), "dialog")).toMatchObject({ rev: 4, dialog: null }); // the field-less event closed nothing
    const ended = withOwn([header(2), JSON.stringify({ rev: 1, t: 10, kind: "tool", tool: "sketch.line" })]);
    expect(ownAfter(ended, 4).map((e) => `${e.rev}:${e.kind}`)).toEqual(["1:tool"]);
    const { MAX_TRACK_EVENTS } = await import("../src/project/track-file.js");
    const full = withOwn([header(10), JSON.stringify({ rev: 1, t: 1, kind: "dialog", dialog: card }), ...Array.from({ length: MAX_TRACK_EVENTS }, (_, i) => JSON.stringify({ rev: 2, t: 2 + i, kind: "viewport", width: 800, height: 600 }))]);
    const read = ownAfter(full, 4);
    expect(read.length).toBe(MAX_TRACK_EVENTS);
    expect(last(read, "dialog")?.["dialog"]).toBeNull();

    // The uncut track opened them there: the cut is what closes them.
    const whole = parseTrack(trackOf(project), logIdOf(project.log));
    expect(whole.ok && whole.events.some((e) => e.kind === "dialog" && e.rev === 3 && (e as { dialog: unknown }).dialog !== null)).toBe(true);
  });
});
