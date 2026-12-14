// Take over's project side (src/project/handover.ts; "Feature demos" D4 in docs/plans/2026-11-18-construction-replay.md):
// a demo's project cut at a revision opens to the design the replay showed there, with tracks and voice notes that
// stop there too.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { addAudio, audioOf } from "../src/project/audio.js";
import { readProject, writeProject, type Project } from "../src/project/container.js";
import { projectUpTo } from "../src/project/handover.js";
import { logIdOf } from "../src/project/track-file.js";
import { compareFingerprints, fingerprint, type Golden } from "../src/ops/player.js";
import { DEMO_TRACK_ID } from "../src/runtime/demo-track.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { parseTrack } from "../src/ui/track.js";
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
        const r = rt.handle({ kind: "open", log: cut.log });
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
    // The caption of step 4 (keyed at revision 3) stays; step 5's (at revision 4), its tool and its picks go.
    expect(parsed.events.some((e) => e.kind === "caption" && e.rev === 3)).toBe(true);
    expect(parsed.events.filter((e) => e.rev === 4).map((e) => e.kind)).toEqual([]);
    // It is a project Save can write and Open read again.
    const again = readProject(writeProject(cut));
    expect(again.ok && again.project.log).toBe(cut.log);
    // The demo's own project is left as it was.
    expect(logIdOf(p.log).revision).toBe(11);
  });
});
