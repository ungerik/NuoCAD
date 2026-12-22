// The log out and in (docs/plans/2026-11-18-construction-replay.md step 1): the log file and its checking loader
// (src/log/file.ts), the project zip (src/project/container.ts), a fixed clock and id minter that make a script build
// the same log twice, redo read from the log's head entries, and the runtime's log, open and new requests.

import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { DocumentLog } from "../src/log/document.js";
import { LOG_CODES, LOG_SCHEMA, parseLog, serializeLog } from "../src/log/file.js";
import { COMMAND_IDS, loadedParamsError, PilotCadOps, type OpsOptions } from "../src/ops/cadops.js";
import type { History } from "../src/ops/player.js";
import { sha256Bytes } from "../src/util/sha256.js";
import { crc32 } from "../src/util/crc32.js";
import { assetName, isZip, MAX_ENTRIES, MAX_PART_BYTES, MAX_TOTAL_BYTES, newProject, PROJECT_CODES, ProjectBoundsError, readDesignFile, readProject, sessionsOf, writeProject } from "../src/project/container.js";
import { CadRuntime, growCall } from "../src/runtime/runtime.js";
import { box, kernel, meta, must, solver } from "./support.js";

/** A clock that ticks one second per read from a fixed start, and a seeded randomness: the same script, the same log. */
function fixed(): OpsOptions {
  let t = Date.UTC(2026, 10, 18, 9, 0, 0);
  let seed = 42;
  return {
    now: () => (t += 1000),
    random: () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31),
  };
}

/** A box with a fillet, an undo and a redo, an amend, and two undos left at the end (so redo has somewhere to go). */
function build(ops: PilotCadOps): void {
  const { extrude } = box(ops);
  must(ops.solid.fillet({ edges: { all: extrude.feature }, radius: 2 }, meta(ops, "round every edge")));
  must(ops.undo(meta(ops, "undo")));
  must(ops.redo(meta(ops, "redo")));
  must(ops.amend(extrude.feature, { distance: 12 }, meta(ops, "thinner")));
  must(ops.undo(meta(ops, "undo")));
  must(ops.undo(meta(ops, "undo")));
}

/** What a document builds, for comparing two documents. */
function built(ops: PilotCadOps) {
  const s = ops.getState();
  return {
    revision: s.revision,
    head: s.head,
    steps: s.steps.map((x) => [x.stepId, x.command, x.status]),
    bodies: s.bodies.map((b) => ({ name: b.name, volume: b.measures.volume_mm3, faces: b.measures.faces, edges: b.measures.edges })),
    sketches: ops.sketches().map((k) => [k.stepId, k.points.map((p) => p.id), k.curves.map((c) => c.id), k.report.dof]),
  };
}

describe("the log file", () => {
  // Value: protects=a saved log opens as the design it was: the same entries, the same bodies, sketches and statuses, and
  // written again byte for byte; fails_when=the serialiser drops a field (decided, intent, at), the loader recomputes a
  // record differently, or fromEntries replays other than the live document did; why_new=save and open are new;
  // seam=PilotCadOps.entries → serializeLog → parseLog → fromEntries; no_claim=the UI's Save and Open (below).
  it("round-trips a design through the file: same log, same result", () => {
    const ops = new PilotCadOps(kernel, solver, fixed());
    build(ops);
    const text = serializeLog(ops.entries(), "2026-11-18T10:00:00.000Z");
    expect(text.split("\n")[0]).toBe(JSON.stringify({ kind: "header", schema: LOG_SCHEMA, app: "NuoCAD", saved: "2026-11-18T10:00:00.000Z" }));
    const parsed = parseLog(text, COMMAND_IDS);
    if (!parsed.ok) throw new Error(parsed.error.what);
    expect(parsed.log.entries).toEqual(ops.entries());
    expect(parsed.log.warnings).toEqual([]);
    const loaded = PilotCadOps.fromEntries(kernel, solver, parsed.log.entries.map((r) => r.entry));
    expect(built(loaded)).toEqual(built(ops));
    expect(serializeLog(loaded.entries(), "2026-11-18T10:00:00.000Z")).toBe(text);
  });

  // Value: protects=a script that builds a design twice gets the same log (the plan's "stamps a test cannot fix");
  // fails_when=an entry's `at` or a step id reads the wall clock or Math.random behind the options; why_new=the clock and
  // minter are new options; seam=PilotCadOps options; no_claim=the runtime's operationIds (a session id of its own).
  it("builds the same log twice with a fixed clock and randomness", () => {
    const a = new PilotCadOps(kernel, solver, fixed());
    const b = new PilotCadOps(kernel, solver, fixed());
    build(a);
    build(b);
    // operationIds are the caller's (support.ts meta counts them across the file); everything the ops stamp is the same.
    const stamped = (o: PilotCadOps) => JSON.stringify(o.entries().map((r) => ({ ...r, entry: { ...r.entry, operationId: "" } })));
    expect(stamped(b)).toBe(stamped(a));
    expect(a.entries()[0]!.entry.at).toBe("2026-11-18T09:00:02.000Z"); // one tick for its step id, one for its stamp
  });

  // Value: protects=redo comes from the log's head entries, so a loaded document redoes what the saved one could, and an
  // edit after an undo still ends redo; fails_when=redo reads an in-memory stack again (a loaded document has nothing to
  // redo), or the stack read from the entries treats a redo as an undo; why_new=TODOS "get_state payload and redo from the
  // log" (its second half); seam=DocumentLog.redoTarget through PilotCadOps.redo; no_claim=redo across a preview (unchanged).
  it("redoes a loaded document's undos, and an edit ends redo", () => {
    const ops = new PilotCadOps(kernel, solver, fixed());
    build(ops);
    const loaded = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((r) => r.entry));
    const volume = (o: PilotCadOps) => o.getState().bodies[0]!.measures.volume_mm3;
    expect(volume(loaded)).toBeCloseTo(40 * 30 * 20, 3); // both undos: the box at 20 mm, no fillet
    for (const o of [ops, loaded]) {
      must(o.redo(meta(o, "redo")));
      must(o.redo(meta(o, "redo")));
    }
    expect(built(loaded)).toEqual(built(ops));
    expect(volume(loaded)).toBeLessThan(40 * 30 * 12); // filleted and 12 mm thick: both undos redone
    expect(loaded.redo(meta(loaded, "redo")).ok).toBe(false);
    must(loaded.undo(meta(loaded, "undo")));
    must(loaded.retract(loaded.foldedSteps().at(-1)!.stepId, meta(loaded, "an edit")));
    const r = loaded.redo(meta(loaded, "redo"));
    expect(r.ok ? null : r.error.code).toBe("Disabled");
  });

  // Value: protects=a preview never moves where redo goes: previewing an undo, a redo, a new step or a sketch edit (its
  // trial) after an undo leaves the redo the document had, now that the redo stack is read from the log's head entries;
  // fails_when=a preview or a trial appends to the open document's log, or DocumentLog.clone stops copying the redo
  // stack (the next redo is refused or goes elsewhere); why_new=PilotCadOps' save and restore of its own stack around
  // preview and trial went with this change, and the redo test above excludes previews; seam=none; no_claim=the UI's
  // preview queue (the store's previews call the same ops.preview).
  it("keeps redo through previews of undo, redo, a new step and a sketch edit", () => {
    const ops = new PilotCadOps(kernel, solver, fixed());
    const { extrude } = box(ops);
    must(ops.solid.fillet({ edges: { all: extrude.feature }, radius: 2 }, meta(ops, "round every edge")));
    must(ops.undo(meta(ops, "undo")));
    const entries = ops.entries().length;
    must(ops.preview((m) => ops.undo(m)));
    must(ops.preview((m) => ops.redo(m)));
    must(ops.preview((m) => ops.solid.fillet({ edges: { all: extrude.feature }, radius: 1 }, m)));
    expect(ops.entries().length).toBe(entries);
    must(ops.redo(meta(ops, "redo")));
    expect(ops.getState().steps.at(-1)!.command).toBe("solid.fillet");
    expect(ops.redo(meta(ops, "redo")).ok).toBe(false);
    // A sketch edit previewed in an open sketch runs its trial on a copy too.
    const sk = new PilotCadOps(kernel, solver, fixed());
    must(sk.sketch.create({ plane: "XY" }, meta(sk, "a sketch")));
    must(sk.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(sk, "a square")));
    must(sk.undo(meta(sk, "undo")));
    must(sk.preview((m) => sk.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 20] }, m)));
    must(sk.redo(meta(sk, "redo")));
    expect(sk.sketches()[0]!.curves).toHaveLength(4);
  });

  // Value: protects=each refusal the loader owes (TODOS "A log loader that checks what it loads", docs/design.md's two
  // refusals) with its stable code and line, and the torn last line dropped rather than refused; fails_when=a check goes
  // (a head past its own index would hang path(), a missing line would load a different design silently);
  // why_new=the loader is new; seam=parseLog; no_claim=params a replay refuses (replay checks what it reads).
  it("refuses what replay cannot survive, with a code and a line", () => {
    const ops = new PilotCadOps(kernel, solver, fixed());
    box(ops);
    must(ops.undo(meta(ops, "undo")));
    const lines = serializeLog(ops.entries(), "2026-11-18T10:00:00.000Z").trimEnd().split("\n");
    const text = (ls: string[]) => ls.join("\n") + "\n";
    const record = (i: number) => JSON.parse(lines[i]!) as { index: number; parent: number; revision: number; entry: Record<string, unknown> };
    const withRecord = (i: number, change: (r: ReturnType<typeof record>) => void) => {
      const r = record(i);
      change(r);
      return text(lines.map((l, k) => (k === i ? JSON.stringify(r) : l)));
    };
    const refusal = (t: string) => {
      const p = parseLog(t, COMMAND_IDS);
      return p.ok ? null : [p.error.code, p.error.line];
    };
    expect(refusal("")).toEqual([LOG_CODES.header, undefined]);
    // A one-line text file that is no log (no newline, so it is read as a torn line and dropped) is not called empty.
    expect(refusal("garbage")).toEqual([LOG_CODES.header, 1]);
    expect(refusal(text(lines.slice(1)))).toEqual([LOG_CODES.header, 1]);
    expect(refusal(text([JSON.stringify({ kind: "header", schema: LOG_SCHEMA + 1 }), ...lines.slice(1)]))).toEqual([LOG_CODES.newer, 1]);
    expect(refusal(text([...lines.slice(0, 2), "not json", ...lines.slice(2)]))).toEqual([LOG_CODES.line, 3]);
    expect(refusal(withRecord(1, (r) => (r.entry["command"] = "solid.not_a_command")))).toEqual([LOG_CODES.command, 2]);
    expect(refusal(withRecord(2, (r) => (r.entry["kind"] = "branch")))).toEqual([LOG_CODES.entry, 3]);
    expect(refusal(withRecord(2, (r) => delete r.entry["intent"]))).toEqual([LOG_CODES.entry, 3]);
    const last = lines.length - 1; // the undo
    expect(refusal(withRecord(last, (r) => (r.entry["to"] = last - 1)))).toEqual([LOG_CODES.head, last + 1]); // its own index
    expect(refusal(withRecord(last, (r) => (r.entry["to"] = -2)))).toEqual([LOG_CODES.head, last + 1]);
    expect(refusal(text([lines[0]!, ...lines.slice(2)]))).toEqual([LOG_CODES.order, 2]); // a line missing
    expect(refusal(text([lines[0]!, lines[2]!, lines[1]!, ...lines.slice(3)]))).toEqual([LOG_CODES.order, 2]); // two swapped
    expect(refusal(withRecord(2, (r) => (r.entry["operationId"] = record(1).entry["operationId"])))).toEqual([LOG_CODES.operation, 3]);
    // A torn last line is dropped with a warning; a whole last line without its newline is kept.
    const torn = parseLog(text(lines) + lines[1]!.slice(0, 30), COMMAND_IDS);
    expect(torn.ok && [torn.log.entries.length, torn.log.warnings.length]).toEqual([lines.length - 1, 1]);
    const unterminated = parseLog(lines.join("\n"), COMMAND_IDS);
    expect(unterminated.ok && [unterminated.log.entries.length, unterminated.log.warnings]).toEqual([lines.length - 1, []]);
  });

  // Value: protects=a head entry that names no earlier entry is refused when appended, and path() throws rather than
  // loops on a parent that does not point backwards; fails_when=either guard goes (one malformed entry hangs the
  // worker on every replay); why_new=TODOS "A log loader that checks what it loads"; seam=DocumentLog; no_claim=none.
  it("refuses a head entry past its own index and a cycle", () => {
    const log = new DocumentLog();
    const m = { intent: "x", operationId: "o", at: "2026-11-18T00:00:00.000Z" };
    log.append({ kind: "op", stepId: "S1", command: "sketch.create", params: { plane: "XY" }, ...m });
    expect(() => log.append({ kind: "head", to: 1, ...m, operationId: "o2" })).toThrow(RangeError);
    expect(() => log.append({ kind: "head", to: -2, ...m, operationId: "o3" })).toThrow(RangeError);
    log.append({ kind: "head", to: -1, ...m, operationId: "o4" });
    expect(log.redoTarget()).toBe(0);
    const cyclic = log as unknown as { entries: { index: number; parent: number }[] };
    cyclic.entries[0] = { ...cyclic.entries[0]!, parent: 0 };
    log.append({ kind: "head", to: 0, ...m, operationId: "o5" });
    expect(() => log.path()).toThrow(/parent comes before its child/);
  });
});

describe("the project file", () => {
  const log = () => {
    const ops = new PilotCadOps(kernel, solver, fixed());
    box(ops);
    return serializeLog(ops.entries(), "2026-11-18T10:00:00.000Z");
  };
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);

  // Value: protects=the container holds the log, assets by their hash, session tracks and files this app does not know,
  // and writes the same bytes for the same project; fails_when=an unknown file is dropped on save, an asset's name is not
  // its hash, or the writer is not deterministic; why_new=the project file is new; seam=writeProject/readProject;
  // no_claim=assets referenced from log entries (no command references one yet).
  it("round-trips the log, assets, sessions and unknown files", () => {
    const files = new Map([[assetName(png, "png"), png], ["sessions/s1.jsonl", new TextEncoder().encode('{"kind":"header"}\n')], ["thumbnails/later.bin", new Uint8Array([9])]]);
    const project = { manifest: { format: "nuocad-project/1", writer: "a later NuoCAD" }, log: log(), files };
    const bytes = writeProject(project);
    expect(isZip(bytes)).toBe(true);
    expect(writeProject(project)).toEqual(bytes);
    const r = readProject(bytes);
    if (!r.ok) throw new Error(r.error.what);
    expect(r.project.log).toBe(project.log);
    expect(r.project.manifest).toEqual(project.manifest);
    expect([...r.project.files.keys()].sort()).toEqual([...files.keys()].sort());
    expect(r.project.files.get(`assets/${sha256Bytes(png)}.png`)).toEqual(png);
    expect([...sessionsOf(r.project).keys()]).toEqual(["s1"]);
  });

  // Value: protects=the reader's refusals for hostile input (upstream's container bounds): traversal, a duplicate name, an
  // asset whose hash does not match, too many entries, ZIP64, a damaged CRC, a newer or foreign manifest, a missing log,
  // something that is not a zip; and (added by the /ship coverage audit) an entry that inflates past its declared size
  // (the zip-bomb guard), encryption, a compression method other than stored and deflate, several disks, a stored entry
  // whose two lengths differ, a manifest that is not JSON or names no version, a log that is not UTF-8; fails_when=any
  // check goes; why_new=the project file is new; seam=readProject on crafted bytes; no_claim=the 256/512 MiB bounds (they
  // share the size check with the entry count; a test file that size is too slow for the suite).
  it("refuses hostile and damaged zips", () => {
    const enc = new TextEncoder();
    const base = { "manifest.json": enc.encode('{"format":"nuocad-project/1"}'), "log.jsonl": enc.encode(log()) };
    const code = (bytes: Uint8Array) => {
      const r = readProject(bytes);
      return r.ok ? "ok" : r.error.code;
    };
    expect(code(zipSync(base))).toBe("ok");
    expect(code(zipSync({ ...base, "../evil.txt": enc.encode("x") }))).toBe(PROJECT_CODES.path);
    expect(code(zipSync({ ...base, "/etc/passwd": enc.encode("x") }))).toBe(PROJECT_CODES.path);
    expect(code(zipSync({ ...base, "a\\b.txt": enc.encode("x") }))).toBe(PROJECT_CODES.path);
    expect(code(zipSync({ ...base, [`assets/${"0".repeat(64)}.png`]: png }))).toBe(PROJECT_CODES.asset);
    expect(code(zipSync({ ...base, "assets/picture.png": png }))).toBe(PROJECT_CODES.asset);
    expect(code(zipSync({ ...base, "manifest.json": enc.encode('{"format":"nuocad-project/2"}') }))).toBe(PROJECT_CODES.newer);
    expect(code(zipSync({ ...base, "manifest.json": enc.encode('{"format":"solidcraft-container/1"}') }))).toBe(PROJECT_CODES.format);
    expect(code(zipSync({ "manifest.json": base["manifest.json"] }))).toBe(PROJECT_CODES.format);
    expect(code(enc.encode(log()))).toBe(PROJECT_CODES.zip);
    // A duplicate: two entries renamed alike in their local and central headers.
    const dup = zipSync({ ...base, "a.txt": enc.encode("1"), "b.txt": enc.encode("2") }, { level: 0 });
    for (let i = 0; i < dup.length - 4; i++) if (dup[i] === 0x62 && dup[i + 1] === 0x2e && dup[i + 2] === 0x74 && dup[i + 3] === 0x78) dup[i] = 0x61;
    expect(code(dup)).toBe(PROJECT_CODES.duplicate);
    // An entry named __proto__ (renamed in place: fflate cannot write one) would come back from Save under another name.
    const proto = zipSync({ ...base, "__proto_x": enc.encode("1") }, { level: 0 });
    for (let i = 0; i < proto.length - 9; i++) if (Buffer.from(proto.subarray(i, i + 9)).toString() === "__proto_x") proto[i + 8] = 0x5f;
    expect(code(proto)).toBe(PROJECT_CODES.path);
    // A damaged byte in a stored part: its CRC no longer matches.
    const stored = zipSync({ ...base, "notes.txt": enc.encode("hello hello") }, { level: 0 });
    const at = Buffer.from(stored).indexOf("hello hello");
    stored[at] = stored[at]! ^ 1;
    expect(code(stored)).toBe(PROJECT_CODES.crc);
    // ZIP64: the end record's entry count at its marker value.
    const z64 = zipSync(base);
    const eocd = z64.length - 22;
    z64[eocd + 8] = z64[eocd + 9] = z64[eocd + 10] = z64[eocd + 11] = 0xff;
    expect(code(z64)).toBe(PROJECT_CODES.unsupported);
    const many: Record<string, Uint8Array> = { ...base };
    for (let i = 0; i < MAX_ENTRIES; i++) many[`x/${i}`] = new Uint8Array();
    expect(code(zipSync(many, { level: 0 }))).toBe(PROJECT_CODES.bounds);
    expect(crc32(enc.encode("123456789"))).toBe(0xcbf43926); // the CRC-32 check value
    // A central directory field of entry `name` changed in place (offsets from its signature, APPNOTE 4.3.12).
    const patched = (files: Record<string, Uint8Array>, name: string, change: (v: DataView, at: number) => void, level: 0 | 6 = 6) => {
      const z = zipSync(files, { level });
      const v = new DataView(z.buffer, z.byteOffset, z.byteLength);
      for (let p = 0; p + 46 < z.length; p++) {
        if (v.getUint32(p, true) !== 0x02014b50) continue;
        if (new TextDecoder().decode(z.subarray(p + 46, p + 46 + v.getUint16(p + 28, true))) !== name) continue;
        change(v, p);
        return z;
      }
      throw new Error(`no central directory entry ${name}`);
    };
    const bomb = { ...base, "big.txt": enc.encode("a".repeat(100_000)) };
    // Declared 100 bytes, inflates to 100,000: refused after one byte past the declared length, not expanded in full.
    const inflated = readProject(patched(bomb, "big.txt", (v, p) => v.setUint32(p + 24, 100, true)));
    expect(inflated.ok ? "ok" : inflated.error.code).toBe(PROJECT_CODES.crc);
    expect(inflated.ok ? "" : inflated.error.what).toMatch(/"big\.txt" expands to more than .*says 100$/);
    expect(code(patched(base, "log.jsonl", (v, p) => v.setUint16(p + 8, v.getUint16(p + 8, true) | 1, true)))).toBe(PROJECT_CODES.unsupported); // encrypted
    expect(code(patched(base, "log.jsonl", (v, p) => v.setUint16(p + 10, 12, true)))).toBe(PROJECT_CODES.unsupported); // bzip2
    expect(code(patched(base, "log.jsonl", (v, p) => v.setUint16(p + 34, 1, true)))).toBe(PROJECT_CODES.unsupported); // on disk 2
    expect(code(patched({ ...base, "notes.txt": enc.encode("hello") }, "notes.txt", (v, p) => v.setUint32(p + 20, 4, true), 0))).toBe(PROJECT_CODES.zip);
    const disks = zipSync(base);
    disks[disks.length - 22 + 4] = 1; // the end record's own disk number
    expect(code(disks)).toBe(PROJECT_CODES.unsupported);
    expect(code(zipSync({ ...base, "manifest.json": enc.encode("not json") }))).toBe(PROJECT_CODES.format);
    expect(code(zipSync({ ...base, "manifest.json": enc.encode('{"format":"nuocad-project/x"}') }))).toBe(PROJECT_CODES.format);
    expect(code(zipSync({ ...base, "manifest.json": enc.encode("[]") }))).toBe(PROJECT_CODES.format);
    expect(code(zipSync({ ...base, "log.jsonl": new Uint8Array([0xff, 0xfe, 0x0a]) }))).toBe(PROJECT_CODES.format);
  });
});

describe("the runtime's log, open and new", () => {
  // Value: protects=Open replaces the document only with a log that loads, and New empties it; a refused file names its
  // code and leaves the design; fails_when=a refused open half-replaces the document, or the opened document is not the
  // saved one; why_new=the protocol requests are new; seam=CadRuntime.handle; no_claim=the browser's file pickers.
  it("answers the log, opens it in place of the design, and starts a new one", () => {
    const rt = new CadRuntime(kernel, solver, fixed());
    box(rt.ops);
    const saved = rt.handle({ kind: "log" });
    if (saved.kind !== "log") throw new Error(saved.kind);
    expect(saved.revision).toBe(4);
    const before = built(rt.ops);
    const fresh = rt.handle({ kind: "new" });
    expect(fresh.kind === "snapshot" && fresh.snapshot.state.revision).toBe(0);
    const refused = rt.handle({ kind: "open", log: saved.log.replace('"solid.extrude"', '"solid.not_a_command"') });
    expect(refused.kind === "opened" && !refused.ok && refused.error.context["code"]).toBe(LOG_CODES.command);
    expect(rt.ops.getState().revision).toBe(0);
    const opened = rt.handle({ kind: "open", log: saved.log });
    expect(opened.kind === "opened" && opened.ok && opened.snapshot.bodies.map((b) => b.name)).toEqual(["Box"]);
    expect(opened.kind === "opened" && opened.ok && Object.keys(opened.snapshot.meshes).length).toBe(1); // every mesh sent again
    expect(built(rt.ops)).toEqual(before);
    expect(newProject("x").manifest).toEqual({ format: "nuocad-project/1" });
  });

  // Value: protects=the runtime's side of the replay lock: while a replay runs it refuses open, new, preview and a second
  // replay.begin with Disabled and keeps the open document, snapshots answer for the prefix shown, replay.show is refused
  // without a replay or past its history, and replay.end answers the open document again; fails_when=the guard in
  // CadRuntime.answer loses a request kind (an Open replaces the document mid-replay), or replay.show adopts an
  // out-of-range prefix; why_new=the UI tests send only a mutate past the store, which refuses the rest before they reach
  // the runtime; seam=CadRuntime.handle; no_claim=the store's own refusals (tests/ui.test.ts "construction replay").
  it("refuses what changes the document while a replay runs, and a show out of range", () => {
    const rt = new CadRuntime(kernel, solver, fixed());
    box(rt.ops);
    const saved = rt.handle({ kind: "log" });
    if (saved.kind !== "log") throw new Error(saved.kind);
    expect(rt.handle({ kind: "replay.show", history: "everything", upTo: 0 })).toMatchObject({ kind: "replay.shown", ok: false, error: { code: "Disabled" } });
    const begun = rt.handle({ kind: "replay.begin" });
    expect(begun.kind === "replay.begun" && begun.ok && begun.histories.everything.length).toBe(4);
    const shown = rt.handle({ kind: "snapshot" });
    expect(shown.kind === "snapshot" && shown.snapshot.bodies.length).toBe(0); // the empty prefix, not the open design
    for (const req of [{ kind: "open", log: saved.log }, { kind: "new" }, { kind: "preview", call: { op: "undo" } }, { kind: "replay.begin" }] as const) {
      expect(rt.handle(req), req.kind).toMatchObject({ ok: false, error: { code: "Disabled" } });
    }
    for (const upTo of [-1, 5, 1.5]) {
      expect(rt.handle({ kind: "replay.show", history: "everything", upTo })).toMatchObject({ kind: "replay.shown", ok: false, error: { code: "BadParams" } });
    }
    expect(rt.handle({ kind: "replay.show", history: "path", upTo: 4 })).toMatchObject({ kind: "replay.shown", ok: true, upTo: 4 });
    // A history named after a key every object has is refused as a bad parameter, not failed as a defect.
    for (const history of ["constructor", "toString", "__proto__"] as unknown as History[]) {
      expect(rt.handle({ kind: "replay.show", history, upTo: 1 }), history).toMatchObject({ kind: "replay.shown", ok: false, error: { code: "BadParams" } });
      expect(rt.handle({ kind: "replay.grow", history, upTo: 1, fraction: 1 }), history).toMatchObject({ kind: "replay.grown", ok: false, error: { code: "BadParams" } });
    }
    const ended = rt.handle({ kind: "replay.end" });
    expect(ended.kind === "snapshot" && ended.snapshot.bodies.map((b) => b.name)).toEqual(["Box"]);
    expect([rt.replaying, rt.ops.getState().revision]).toEqual([false, 4]);
    expect(rt.handle({ kind: "new" }).kind).toBe("snapshot");
  });
});

describe("the runtime's replay growth", () => {
  // Value: protects=replay.grow draws an extrude or fillet entry at a fraction of its size over the design before it,
  // without showing or keeping anything, and refuses other entries and bad fractions; fails_when=the fraction is not
  // applied, the preview lands in the document, or a sketch entry is "grown"; why_new=plan step 4 (a feature that grows);
  // seam=CadRuntime.handle; no_claim=the animation timing in the app.
  it("previews an extrude at half its distance and a fillet at half its radius", () => {
    const rt = new CadRuntime(kernel, solver, fixed());
    const { extrude } = box(rt.ops);
    must(rt.ops.solid.fillet({ edges: { all: extrude.feature }, radius: 2 }, meta(rt.ops, "round it")));
    expect(rt.handle({ kind: "replay.begin" }).kind).toBe("replay.begun");
    const grown = rt.handle({ kind: "replay.grow", history: "everything", upTo: 4, fraction: 0.5 });
    if (grown.kind !== "replay.grown" || !grown.ok) throw new Error(JSON.stringify(grown));
    const mesh = Object.values(grown.preview.meshes)[0]!;
    const zs = [...mesh.positions].filter((_, i) => i % 3 === 2);
    expect(Math.max(...zs)).toBeCloseTo(10, 6); // half of 20 mm
    const fillet = rt.handle({ kind: "replay.grow", history: "everything", upTo: 5, fraction: 0.5 });
    expect(fillet.kind === "replay.grown" && fillet.ok && fillet.preview.result.evaluation.status).toBe("ok");
    expect(rt.handle({ kind: "replay.grow", history: "everything", upTo: 2, fraction: 0.5 })).toMatchObject({ ok: false, error: { code: "BadParams" } });
    expect(rt.handle({ kind: "replay.grow", history: "everything", upTo: 4, fraction: 0 })).toMatchObject({ ok: false });
    expect(rt.handle({ kind: "replay.grow", history: "everything", upTo: 9, fraction: 1 })).toMatchObject({ ok: false });
    // Nothing was shown or kept: the shown prefix is still the empty design, the document has its five entries.
    const shown = rt.handle({ kind: "snapshot" });
    expect(shown.kind === "snapshot" && shown.snapshot.state.steps.length).toBe(0);
    rt.handle({ kind: "replay.end" });
    expect(rt.ops.getState().revision).toBe(5);
    expect(growCall({ kind: "head", to: -1, intent: "", operationId: "x", at: "" }, 0.5)).toBeNull();
  });
});

describe("the runtime's replay growth of a chamfer", () => {
  it("previews both distances at half their size", () => {
    const rt = new CadRuntime(kernel, solver, fixed());
    const { extrude } = box(rt.ops);
    must(rt.ops.solid.chamfer({ edges: [{ step: extrude.feature!, role: "side:l1|top" }], distance: 2, distance2: 6 }, meta(rt.ops, "bevel it")));
    expect(rt.handle({ kind: "replay.begin" }).kind).toBe("replay.begun");
    const grown = rt.handle({ kind: "replay.grow", history: "everything", upTo: 5, fraction: 0.5 });
    if (grown.kind !== "replay.grown" || !grown.ok) throw new Error(JSON.stringify(grown));
    const points = [...Object.values(grown.preview.meshes)[0]!.positions];
    const front = points.filter((_, i) => i % 3 === 2 && Math.abs(points[i - 1]!) < 1e-6);
    const top = points.filter((_, i) => i % 3 === 1 && Math.abs(points[i + 1]! - 20) < 1e-6);
    expect(Math.max(...front)).toBeCloseTo(17, 5); // 3 mm down the front
    expect(Math.min(...top)).toBeCloseTo(1, 5); // 1 mm along the top
    rt.handle({ kind: "replay.end" });
    expect(rt.ops.getState().revision).toBe(5);
  });
});

describe("what a file may hand the app", () => {
  // Value: protects=a deflated entry that expands far past its declared size is refused after a bounded amount of work,
  // and an opened log's params are held to the bounds every live call's pass; fails_when=the reader inflates the whole
  // stream before checking (a crafted file freezes the tab), or a loaded log hands replay a list or number no call could;
  // why_new=/ship review (security specialist, 2026-11-18); seam=readProject, parseLog and CadRuntime.handle;
  // no_claim=the exact CPU bound (one 4 KiB inflate step).
  it("refuses an entry that expands past its size, and params out of bounds", () => {
    const enc = new TextEncoder();
    const zeros = new Uint8Array(32 * 2 ** 20);
    const base = { "manifest.json": enc.encode('{"format":"nuocad-project/1"}'), "log.jsonl": enc.encode(serializeLog([], "2026-11-18T10:00:00.000Z")) };
    const bomb = zipSync({ ...base, "notes.bin": zeros });
    // Rewrite the entry's declared size (central directory) to 100 bytes; its CRC no longer matters.
    const v = new DataView(bomb.buffer);
    for (let p = bomb.length - 22 - 1; p > 0; p--) {
      if (v.getUint32(p, true) === 0x02014b50 && new TextDecoder().decode(bomb.subarray(p + 46, p + 46 + 9)) === "notes.bin") {
        v.setUint32(p + 24, 100, true);
        break;
      }
    }
    const t0 = performance.now();
    const r = readProject(bomb);
    expect(r.ok ? null : [r.error.code, r.error.what]).toEqual([PROJECT_CODES.crc, 'entry "notes.bin" expands to more than 100 bytes where its directory says 100']);
    // gstack-timing-ok: the bound is the contract (a few inflate steps, not 32 MiB of output); generous for CI.
    expect(performance.now() - t0).toBeLessThan(2000);

    const ops = new PilotCadOps(kernel, solver, fixed());
    box(ops);
    const lines = serializeLog(ops.entries(), "2026-11-18T10:00:00.000Z").trimEnd().split("\n");
    const rec = JSON.parse(lines[2]!) as { entry: { params: Record<string, unknown> } };
    rec.entry.params["p1"] = [1e12, 30];
    lines[2] = JSON.stringify(rec);
    const text = lines.join("\n") + "\n";
    expect(parseLog(text, COMMAND_IDS).ok).toBe(true); // the shape is a log's
    const bounded = parseLog(text, COMMAND_IDS, loadedParamsError);
    expect(bounded.ok ? null : [bounded.error.code, bounded.error.line]).toEqual([LOG_CODES.entry, 3]);
    const rt = new CadRuntime(kernel, solver);
    expect(rt.handle({ kind: "open", log: text })).toMatchObject({ kind: "opened", ok: false, error: { context: { code: LOG_CODES.entry } } });
  });

  // Value: protects=a log the app wrote always opens again: params a live call accepted (a sketch and a body named
  // "on:…", a plane with large axis components) pass the load-time check, which is the same check the live call ran;
  // fails_when=the load-time bounds are stricter than a command's live check (a saved design would not open);
  // why_new=/ship review pass 2 (security specialist and Red Team); seam=parseLog with loadedParamsError;
  // no_claim=amends (their live check needs the path's state and is not repeated on load).
  it("opens every log a live session can write", () => {
    const ops = new PilotCadOps(kernel, solver, fixed());
    must(ops.sketch.create({ plane: { origin: [0, 0, 0], x_dir: [5e6, 0, 0], y_dir: [0, 5e6, 0] }, name: "on:lid" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "the outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5, name: "on:top" }, meta(ops, "thick")));
    const parsed = parseLog(serializeLog(ops.entries(), "2026-11-18T10:00:00.000Z"), COMMAND_IDS, loadedParamsError);
    expect(parsed.ok ? parsed.log.entries.length : parsed.error.what).toBe(4);
  });
});

describe("the loader's bounds, round 3", () => {
  // Value: protects=an amend in a loaded log is checked as its live call is (the step's params on its path, with the
  // amend applied, against the step's command), a fillet's reference count and entry text are bounded as a call's are,
  // and a bare log is bounded like a project's log; fails_when=a crafted amend hands replay a distance no call could
  // send, a log carries a megabyte intent or 1001 fillet references, or a bare log of any size is decoded;
  // why_new=/ship review round 3 (Codex and the native adversarial pass); seam=parseLog with loadedParamsError and
  // readDesignFile; no_claim=the CPU a refused file costs.
  it("refuses an out-of-bounds amend, an overlong text and too many fillet references", () => {
    const ops = new PilotCadOps(kernel, solver, fixed());
    const { extrude } = box(ops);
    must(ops.amend(extrude.feature, { distance: 12 }, meta(ops, "thinner")));
    must(ops.solid.fillet({ edges: { all: extrude.feature }, radius: 1 }, meta(ops, "round it")));
    const lines = serializeLog(ops.entries(), "2026-11-18T10:00:00.000Z").trimEnd().split("\n");
    const at = (i: number, change: (e: Record<string, unknown>) => void) => {
      const r = JSON.parse(lines[i]!) as { entry: Record<string, unknown> };
      change(r.entry);
      return [...lines.slice(0, i), JSON.stringify(r), ...lines.slice(i + 1)].join("\n") + "\n";
    };
    const code = (text: string) => {
      const p = parseLog(text, COMMAND_IDS, loadedParamsError);
      return p.ok ? "ok" : `${p.error.code}@${p.error.line}`;
    };
    expect(code(lines.join("\n") + "\n")).toBe("ok"); // the live session's own log, its amend included
    expect(code(at(5, (e) => ((e["params"] as Record<string, unknown>)["distance"] = 1e308)))).toBe(`${LOG_CODES.entry}@6`);
    expect(code(at(5, (e) => ((e["params"] as Record<string, unknown>)["color"] = "red")))).toBe(`${LOG_CODES.entry}@6`); // a key extrude does not take
    expect(code(at(2, (e) => (e["intent"] = "x".repeat(1001))))).toBe(`${LOG_CODES.entry}@3`);
    const refs = Array.from({ length: 1001 }, (_, i) => ({ step: extrude.feature, index: i }));
    expect(code(at(6, (e) => ((e["params"] as Record<string, unknown>)["edges"] = refs)))).toBe(`${LOG_CODES.entry}@7`);
    const big = readDesignFile(new Uint8Array(MAX_PART_BYTES + 1));
    expect(big.ok ? null : big.code).toBe(PROJECT_CODES.bounds);
  });
});

describe("the loader's amend check, round 4", () => {
  const head = '{"kind":"header","schema":1,"app":"NuoCAD","saved":"2026-11-18T10:00:00.000Z"}';
  /** A log written by hand: entries in order, index, parent and revision computed as DocumentLog does. */
  const logOf = (entries: Record<string, unknown>[]) => {
    const d = new DocumentLog();
    const lines = entries.map((e, i) => {
      const r = d.append({ intent: "x", at: "2026-11-18T10:00:00.000Z", operationId: `o${i}`, ...e } as never);
      return JSON.stringify(r);
    });
    return [head, ...lines].join("\n") + "\n";
  };
  const extrude = { kind: "op", stepId: "E", command: "solid.extrude", params: { sketch: "S", distance: 5 } };
  const amend = (params: Record<string, unknown>) => ({ kind: "amend", stepId: "E", params });
  const parse = (text: string) => {
    const p = parseLog(text, COMMAND_IDS, loadedParamsError);
    return p.ok ? "ok" : `${p.error.code}: ${p.error.what}`;
  };

  // Value: protects=an amend is judged on the branch it lands on (an undone amend's keys do not count) and refused when
  // its live call would be (a symmetric extent with a direction, an unknown key even set to null); fails_when=the check
  // merges amends in file order across an undo (refusing a valid log) or drops null keys before checking;
  // why_new=/ship fix-check (round 4); seam=parseLog with loadedParamsError; no_claim=amends of steps off the path.
  it("checks an amend on its own branch, keys as sent", () => {
    expect(parse(logOf([extrude, amend({ extent: "symmetric" }), amend({ direction: "positive" })]))).toMatch(/symmetric extent/);
    expect(parse(logOf([extrude, amend({ extent: "symmetric" }), { kind: "head", to: 0 }, amend({ direction: "positive" })]))).toBe("ok");
    expect(parse(logOf([extrude, amend({ color: null })]))).toMatch(/not color/);
  });

  // Value: protects=checking amends stays linear in a history without head moves, and a history that moves its head
  // between thousands of amends is refused within the folding budget instead of blocking the worker; fails_when=the
  // loader folds the log for every amend (20,000 amends took a minute) or folds without a budget;
  // why_new=/ship fix-check (round 4: quadratic amend check); seam=parseLog; no_claim=the exact budget in seconds.
  it("checks thousands of amends quickly and refuses a history that would need too much folding", () => {
    const many = [extrude, ...Array.from({ length: 20_000 }, (_, i) => amend({ distance: 1 + (i % 50) }))];
    let t0 = performance.now();
    expect(parse(logOf(many))).toBe("ok");
    // gstack-timing-ok: the contract is linear work; 20,000 amends folded each time took about a minute.
    expect(performance.now() - t0).toBeLessThan(3000);
    const zigzag = [extrude, ...Array.from({ length: 12_000 }, (_, i) => (i % 2 ? { kind: "head", to: 0 } : amend({ distance: 2 })))];
    t0 = performance.now();
    expect(parse(logOf(zigzag))).toMatch(new RegExp(`${LOG_CODES.entry}: line \\d+: the history moves its head between amends too often`));
    // gstack-timing-ok: the budget bounds the work; the refusal must come within seconds, not minutes.
    expect(performance.now() - t0).toBeLessThan(10_000);
  });
});

describe("writeProject's bounds", () => {
  // Value: protects=a save never writes a project readProject refuses: too many parts, one part past MAX_PART_BYTES, or
  // parts within it one by one that together pass MAX_TOTAL_BYTES (three 180 MiB STEP files) are refused before any
  // byte is written, with E_PROJECT_BOUNDS; fails_when=the writer zips them and the save replaces a good file with one
  // that does not open again; why_new=the 2026-12-20 outside review (finding 5); seam=writeProject; no_claim=the
  // compressed-size bound (the same check after zipping).
  it("refuses what the reader would refuse", () => {
    const refused = (files: Map<string, Uint8Array>) => {
      try {
        writeProject({ ...newProject(""), files });
      } catch (e) {
        expect(e).toBeInstanceOf(ProjectBoundsError);
        return (e as ProjectBoundsError).code;
      }
      return null;
    };
    const many = new Map(Array.from({ length: MAX_ENTRIES }, (_, k) => [`sessions/${k}.jsonl`, new Uint8Array(1)] as const));
    expect(refused(many)).toBe(PROJECT_CODES.bounds);
    expect(refused(new Map([["assets/a.step", new Uint8Array(MAX_PART_BYTES + 1)]]))).toBe(PROJECT_CODES.bounds);
    const third = Math.ceil(MAX_TOTAL_BYTES / 3) + 1;
    expect(third).toBeLessThan(MAX_PART_BYTES);
    expect(refused(new Map(["a", "b", "c"].map((n) => [`assets/${n}.step`, new Uint8Array(third)] as const)))).toBe(PROJECT_CODES.bounds);
    expect(refused(new Map([["assets/a.step", new Uint8Array(10)]]))).toBeNull();
  });
});

