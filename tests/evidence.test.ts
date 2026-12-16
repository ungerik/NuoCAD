// Evidence records in the project file (src/project/evidence.ts): each export's files hashed and tied to the log
// revision they came from, in evidence.jsonl, append-only, read leniently, never rewritten by an app that cannot read it.

import { describe, expect, it } from "vitest";
import { addEvidence, evidenceFile, evidenceOf, EVIDENCE_INDEX, findEvidence, MAX_EVIDENCE } from "../src/project/evidence.js";
import { newProject, readProject, writeProject, type Project } from "../src/project/container.js";
import { sha256Bytes } from "../src/ops/sha256.js";

const enc = (s: string) => new TextEncoder().encode(s);
const indexText = (p: Project) => new TextDecoder().decode(p.files.get(EVIDENCE_INDEX)!);
const added = (p: Project, rev: number, bytes: Uint8Array, name = "part.stl") => {
  const r = addEvidence(p, { rev, at: "2026-12-16T10:00:00.000Z", command: "file.save_mesh", params: { units: "mm" }, files: [evidenceFile(name, bytes)] });
  if (!r.ok) throw new Error(r.what);
  return r;
};

describe("evidence records", () => {
  // Value: protects=a record holds the export's command, params, the revision it read and each file's name, size and
  // SHA-256; records are appended with ids x1, x2…, the lines already there kept byte for byte, and the index survives
  // the container's write and read; fails_when=an earlier line is rewritten, the hash is of other bytes, or the file is
  // dropped on save; why_new=owner request 2026-12-16; seam=writeProject/readProject; no_claim=signing (not asked).
  it("appends each export's files, hashed, with the revision they came from", () => {
    const stl = enc("solid a\nendsolid a\n");
    const first = added(newProject("log"), 7, stl);
    expect(first.record).toEqual({ id: "x1", rev: 7, at: "2026-12-16T10:00:00.000Z", command: "file.save_mesh", params: { units: "mm" }, files: [{ name: "part.stl", bytes: stl.length, sha256: sha256Bytes(stl) }] });
    const before = indexText(first.project);
    expect(before.split("\n")[0]).toBe('{"kind":"evidence","schema":1}');
    const second = added(first.project, 9, enc("other"), "lid.stl");
    expect(second.record.id).toBe("x2");
    expect(indexText(second.project).startsWith(before)).toBe(true);
    expect(first.project.files.get(EVIDENCE_INDEX)).toBeDefined(); // the first project is not changed in place
    expect(evidenceOf(first.project).records).toHaveLength(1);
    const read = readProject(writeProject(second.project));
    expect(read.ok && evidenceOf(read.project).records.map((r) => [r.id, r.rev])).toEqual([["x1", 7], ["x2", 9]]);
  });

  // Value: protects=a file found later is traced to its record by its bytes alone, an archive's members too, and a
  // changed file to none; fails_when=matching uses names, or members are not searched; why_new=evidence's purpose;
  // seam=findEvidence; no_claim=none beyond protects.
  it("traces a file, or an archive's member, to its record by its bytes", () => {
    const a = enc("a"), b = enc("b"), zip = enc("zip");
    let p = added(newProject("log"), 3, a).project;
    const r = addEvidence(p, { rev: 5, at: "t", command: "file.save_mesh", params: {}, files: [evidenceFile("parts.zip", zip, [evidenceFile("B.stl", b)])] });
    if (!r.ok) throw new Error(r.what);
    p = r.project;
    expect(findEvidence(p, a).map((f) => [f.record.id, f.file.name])).toEqual([["x1", "part.stl"]]);
    expect(findEvidence(p, b).map((f) => [f.record.id, f.record.rev, f.file.name])).toEqual([["x2", 5, "B.stl"]]);
    expect(findEvidence(p, zip).map((f) => f.file.name)).toEqual(["parts.zip"]);
    expect(findEvidence(p, enc("a "))).toEqual([]);
    expect(findEvidence(null, a)).toEqual([]);
  });

  // Value: protects=a hostile or damaged index is read leniently (a bad line skipped with a warning, kept in the file),
  // and one from a newer app is never written over; fails_when=a bad line throws, is dropped from the file on the next
  // record, or a newer schema is rewritten as schema 1; why_new=the reader takes files from anywhere; seam=none;
  // no_claim=none beyond protects.
  it("skips lines it cannot read, keeps them, and never writes an index it does not know", () => {
    const damaged = { ...newProject("log"), files: new Map([[EVIDENCE_INDEX, enc('{"kind":"evidence","schema":1}\nnot json\n{"id":"x2","rev":-1}\n')]]) };
    expect(evidenceOf(damaged)).toEqual({ records: [], warnings: [`${EVIDENCE_INDEX} line 2 is not JSON; skipped`, `${EVIDENCE_INDEX} line 3: its rev is not a revision; skipped`] });
    const next = added(damaged, 1, enc("x"));
    expect(next.record.id).toBe("x3");
    expect(indexText(next.project)).toContain("not json\n");
    const newer = { ...newProject("log"), files: new Map([[EVIDENCE_INDEX, enc('{"kind":"evidence","schema":2}\n')]]) };
    expect(evidenceOf(newer).warnings[0]).toContain("newer than this app's 1");
    const refused = addEvidence(newer, { rev: 1, at: "t", command: "c", params: {}, files: [evidenceFile("f", enc("f"))] });
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.what).toContain("no record of this export was added");
    expect(MAX_EVIDENCE).toBeGreaterThan(1000);
  });
});
