// Design properties (upstream #1015; crates/doc/src/metadata.rs and crates/engine/src/cmd/metadata.rs at
// 0d753a903ace19a2d8c0ddee6f98d845df70b223): document.metadata, document.metadata.set and document.metadata.remove,
// called through PilotCadOps as an agent calls them (execute for the changes, read for the read). The cases and the
// refusals' wording are upstream's tests', checked on the design rather than on a bare Metadata value; NuoCAD's
// differences (steps of the log, the keys it refuses for what it lacks) have tests of their own.

import { describe, expect, it } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import { loadableCommands, loadedParamsError, PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import { alsoExportOf, MAX_KEYS, MAX_TOTAL_BYTES, MAX_VALUE_BYTES, MAX_VALUE_DEPTH } from "../src/ops/metadata.js";
import type { Result } from "../src/ops/errors.js";
import { box, kernel, meta, must, refused, solver } from "./support.js";

const set = (ops: PilotCadOps, params: Record<string, unknown>, intent = "set design properties"): Result<OpResult> => ops.execute("document.metadata.set", params, meta(ops, intent));
const remove = (ops: PilotCadOps, params: Record<string, unknown>, intent = "remove design properties"): Result<OpResult> => ops.execute("document.metadata.remove", params, meta(ops, intent));
const read = (ops: PilotCadOps) => must(ops.read("document.metadata")) as { metadata: Record<string, unknown>; properties: Record<string, string | null> };
/** The refusal's reason, without the command's name in front. */
const reason = (r: Result<OpResult>) => refused(r, "BadParams").what.replace(/^document\.metadata\.(set|remove): /, "");

describe("document.metadata.set, .remove and the read", () => {
  // Value: protects=upstream's properties_set_read_and_remove_in_one_undo_step_each: several keys are one step, a call
  // that changes nothing appends nothing, remove lists only the keys that were there, and undo and redo walk the changes
  // back and forth; the change report names the keys; fails_when=a call lands one entry per key, a no-op adds an undo
  // step, or undo leaves a property behind; why_new=new commands; seam=replay.ts (the properties are what the path's
  // steps leave); no_claim=the dialog.
  it("sets, reads and removes in one undo step each", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops);
    const start = ops.getState().revision;
    const r = must(set(ops, { values: { author: "Jane Doe", part_number: "ACME-1042", "com.acme.shop": { shop_id: 88123 } } }));
    expect(r.changed?.metadata).toEqual(["author", "com.acme.shop", "part_number"]);
    expect(r.metadata).toEqual({ author: "Jane Doe", "com.acme.shop": { shop_id: 88123 }, part_number: "ACME-1042" });
    expect(Object.keys(r.metadata!)).toEqual(["author", "com.acme.shop", "part_number"]);
    expect(r.revision).toBe(start + 1);
    expect(r.created_bodies).toEqual([]);
    const got = read(ops);
    expect(got.properties).toEqual({ project: null, part_number: "ACME-1042", revision: null, author: "Jane Doe", organization: null, description: null, material: null, finish: null, license: null });
    expect(got.metadata["com.acme.shop"]).toEqual({ shop_id: 88123 });

    // Setting what is already there changes nothing: no entry.
    const same = must(set(ops, { key: "author", value: "Jane Doe" }));
    expect(same.revision).toBe(start + 1);
    expect(same.feature).toBe("");
    expect(same.changed).toBeUndefined();
    expect(ops.getState().revision).toBe(start + 1);

    const gone = must(remove(ops, { keys: ["author", "author", "not.there"] }));
    expect(gone.changed?.metadata).toEqual(["author"]);
    expect(ops.foldedSteps().at(-1)).toMatchObject({ command: "document.metadata.remove", params: { keys: ["author"] } });
    expect(read(ops).properties["author"]).toBeNull();
    expect(must(remove(ops, { key: "nothing.here" })).revision).toBe(start + 2);

    const undone = must(ops.undo(meta(ops, "undo the remove")));
    expect(undone.changed?.metadata).toEqual(["author"]);
    expect(read(ops).properties["author"]).toBe("Jane Doe");
    must(ops.undo(meta(ops, "undo the set")));
    expect(read(ops).metadata).toEqual({});
    must(ops.redo(meta(ops, "redo the set")));
    expect(read(ops).properties["part_number"]).toBe("ACME-1042");
  });

  // Value: protects=a step records only what the call changed, as saved (empty text as null), so the log reads as the
  // change; the set's two forms (key and value, values) land alike; fails_when=a step records unchanged keys (a later
  // amend or retract of an earlier step would then change them back silently) or empty text; why_new=NuoCAD records the
  // properties as steps; seam=the log; no_claim=none beyond protects.
  it("records only the keys a call changed, empty text as null", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(set(ops, { key: "project", value: "Bracket" }));
    expect(ops.foldedSteps().at(-1)).toMatchObject({ command: "document.metadata.set", params: { values: { project: "Bracket" } } });
    must(set(ops, { values: { project: "Bracket", revision: "B", author: "" } }));
    expect(ops.foldedSteps().at(-1)!.params).toEqual({ values: { revision: "B" } });
    must(set(ops, { values: { project: "", revision: null } }));
    expect(ops.foldedSteps().at(-1)!.params).toEqual({ values: { project: null, revision: null } });
    expect(read(ops).metadata).toEqual({});
  });

  // Value: protects=upstream's a_design_carries_its_own_material_and_finish: free text in any script, the same rules as
  // every text key, a refusal leaving the properties as they were, and a saved design opening with them; fails_when=a
  // value of another kind lands, or a property is lost on save and open; why_new=new commands; seam=serializeLog,
  // parseLog, loadedParamsError; no_claim=none beyond protects.
  it("carries a material and a finish, refuses hostile values, and opens again with them", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops);
    const r = must(set(ops, { values: { material: "CRS, 16 ga", finish: "Zinc plate, clear" } }));
    expect(r.changed?.metadata).toEqual(["finish", "material"]);
    for (const hostile of ["a\u0007b", 5, { a: 1 }]) {
      const before = ops.getState().revision;
      refused(set(ops, { key: "finish", value: hostile }), "BadParams");
      expect(ops.getState().revision).toBe(before);
    }
    must(set(ops, { values: { finish: "研磨 #4 🔧", material: null } }));
    const text = serializeLog(ops.entries(), "2026-12-17T00:00:00.000Z");
    const parsed = parseLog(text, loadableCommands(), loadedParamsError);
    if (!parsed.ok) throw new Error(parsed.error.what);
    const opened = PilotCadOps.fromEntries(kernel, solver, parsed.log.entries.map((e) => e.entry));
    expect(read(opened).metadata).toEqual({ finish: "研磨 #4 🔧" });
    // A file whose property step holds what no call could have set is refused on open.
    const tampered = text.replace('"finish":"研磨 #4 🔧"', '"finish":42');
    expect(tampered).not.toBe(text);
    expect(parseLog(tampered, loadableCommands(), loadedParamsError)).toMatchObject({ ok: false, error: { what: expect.stringContaining("`finish` takes text") } });
    // Nor does a file open with an amend of a property step, which no call can make (amend refuses it).
    const step = ops.getState().steps.at(-1)!.stepId;
    const lines = text.trimEnd().split("\n");
    const last = JSON.parse(lines.at(-1)!) as { index: number; parent: number; revision: number; entry: Record<string, unknown> };
    const amendEntry = { ...last.entry, kind: "amend", stepId: step, params: { values: { finish: "Brushed" } } };
    delete (amendEntry as Record<string, unknown>)["command"];
    const amended = `${[...lines, JSON.stringify({ index: last.index + 1, parent: last.index, revision: last.revision + 1, entry: amendEntry })].join("\n")}\n`;
    expect(loadedParamsError("document.metadata.set", { values: { finish: "Brushed" } }, { values: { finish: "Brushed" } })).toContain("an amend does not change");
    expect(parseLog(amended, loadableCommands(), loadedParamsError)).toMatchObject({ ok: false, error: { what: expect.stringContaining("an amend does not change") } });
  });
});

describe("design property checks (upstream metadata.rs)", () => {
  // Value: protects=upstream's set_checks_keys_kinds_and_sizes and a_text_key_takes_up_to_its_limit: text keys take text
  // of any length (NuoCAD: upstream stops at 4096 bytes) with line breaks and tabs, a tool's reverse-DNS key holds an object, unprefixed keys are reserved,
  // each refusal in upstream's words and changing nothing; fails_when=a bound moves, a control character or a number
  // lands, or a refused call lands part of its values; why_new=new commands; seam=metadata.ts; no_claim=none.
  it("checks keys, kinds and sizes in upstream's words", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(set(ops, { key: "author", value: "Jane" }));
    must(set(ops, { key: "com.acme.tool", value: { shop_id: 88123, tags: ["a", null, 1.5] } }));
    expect(reason(set(ops, { key: "author", value: 42 }))).toBe("`author` takes text");
    expect(reason(set(ops, { key: "author", value: "a\u0007b" }))).toBe("`author` has a control character");
    must(set(ops, { key: "description", value: "two\nlines\tand a tab" }));
    expect(reason(set(ops, { key: "com.acme.tool", value: "text" }))).toBe("`com.acme.tool` must hold an object (a tool keeps its own data as an object under its reverse-DNS key)");
    expect(reason(set(ops, { key: "colour", value: "red" }))).toBe(
      "`colour` is not a design property: NuoCAD's are project, part_number, revision, author, organization, description, material, finish, license; another tool's data goes under a reverse-DNS key such as `com.example.tool`",
    );
    for (const bad of ["", "com.", ".com", "com..x", "com.ex ample", "com.é", "single", "Author", "author "]) refused(set(ops, { key: bad, value: {} }), "BadParams");
    // A whole licence text (GPL 3 is about 35 KB) is one property; only the whole object's limit bounds a text.
    const licence = `© 2026 Jane Doe\n\n${"Permission is hereby granted… ".repeat(1200)}`;
    must(set(ops, { key: "license", value: licence }));
    expect(read(ops).properties.license).toBe(licence);
    expect(reason(set(ops, { key: "description", value: "é".repeat(MAX_TOTAL_BYTES / 2) }))).toBe("design properties are limited to 256 keys and 256 KiB");
    for (const c of ["\u0000", "\u001b", "\u007f", "\u0085"]) expect(reason(set(ops, { key: "author", value: `a${c}b` }))).toBe("`author` has a control character");
    must(set(ops, { key: "author", value: "a\nb\r\nc\td" }));
    expect(reason(set(ops, { key: "org.big", value: { a: "x".repeat(MAX_VALUE_BYTES) } }))).toBe("`org.big` is larger than 64 KiB");
    let deep: unknown = {};
    for (let i = 0; i < MAX_VALUE_DEPTH; i++) deep = { a: deep };
    expect(reason(set(ops, { key: "org.deep", value: deep }))).toBe("`org.deep` is nested more than 32 levels deep");
    // All or nothing: one bad value refuses the call, the good ones with it.
    const before = read(ops).metadata;
    refused(set(ops, { values: { project: "P", revision: 3 } }), "BadParams");
    expect(read(ops).metadata).toEqual(before);
    // The call's shapes, in upstream's words.
    expect(reason(set(ops, {}))).toBe("give `key` and `value`, or `values`: {key: value, …}");
    expect(reason(set(ops, { key: "author" }))).toBe("`value` is required (null removes the key)");
    expect(reason(set(ops, { key: 7, value: "x" }))).toBe("`key` must be text");
    expect(reason(remove(ops, {}))).toBe("give `key`, or `keys`: a list of at most 256 keys");
    expect(reason(remove(ops, { keys: ["a", 7] }))).toBe("`keys` must be a list of keys");
    refused(set(ops, { values: { author: "x" }, colour: "red" }), "BadParams");
  });

  // Value: protects=NuoCAD's refusals of upstream's keys it has nothing for, each naming what is missing, and the shown
  // key cut to 64 characters; fails_when=a part-only key or a design-only setting lands and is then silently ignored by
  // NuoCAD; why_new=a part-only key belongs to component.metadata.set; NuoCAD has no parameters, compression level or Also save as; seam=metadata.ts;
  // no_claim=none beyond protects.
  it("refuses the keys NuoCAD has nothing for, saying why", () => {
    const ops = new PilotCadOps(kernel, solver);
    expect(reason(set(ops, { key: "bom_type", value: "phantom" }))).toContain("is a component's part property");
    expect(reason(set(ops, { key: "virtual", value: true }))).toContain("set it with component.metadata.set");
    expect(reason(set(ops, { key: "cache_level", value: 6 }))).toContain("no compression level");
    expect(reason(set(ops, { key: "part_number_expression", value: "'A-' + n" }))).toContain("parameters");
    expect(reason(set(ops, { key: "k".repeat(300), value: "x" }))).toMatch(new RegExp(`^\`${"k".repeat(64)}\` is not a design property`));
  });

  // Upstream's also_export check (crates/doc/src/metadata.rs, b01cd9515700): a list of stl, 3mf and step in any case,
  // saved lower case, each once, in that order; null or an empty list removes it; anything else is refused with
  // upstream's wording and leaves the old value. alsoExportOf reads a saved list as upstream's also_export() does,
  // skipping a word this build does not know.
  it("takes also_export as upstream checks it", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(set(ops, { key: "also_export", value: ["STEP", "stl", "Stl"] }));
    expect(ops.getState().metadata).toEqual({ also_export: ["stl", "step"] });
    for (const bad of ["stl", ["obj"], [1], { stl: true }]) {
      expect(reason(set(ops, { key: "also_export", value: bad })), JSON.stringify(bad)).toBe("`also_export` is a list of formats: stl, 3mf, step");
    }
    expect(ops.getState().metadata).toEqual({ also_export: ["stl", "step"] });
    must(set(ops, { key: "also_export", value: [] }));
    expect(ops.getState().metadata).toBeUndefined();
    must(set(ops, { key: "also_export", value: ["3mf"] }));
    must(set(ops, { key: "also_export", value: null }));
    expect(ops.getState().metadata).toBeUndefined();
    expect(alsoExportOf({ also_export: ["3MF", "obj", 4, "stl"] })).toEqual(["stl", "3mf"]);
    expect(alsoExportOf({ also_export: "stl" })).toEqual([]);
  });

  // Value: protects=upstream's the_limits_refuse_growth: at most 256 keys and 256 KiB, a refusal naming the design's
  // properties; fails_when=the design grows past either limit; why_new=new commands; seam=metadata.ts withValues;
  // no_claim=a design a retract left past the limits (its own test below).
  it("refuses growth past 256 keys", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(set(ops, { values: Object.fromEntries(Array.from({ length: MAX_KEYS }, (_, i) => [`org.k${i}`, {}])) }));
    expect(reason(set(ops, { key: "org.one_more", value: {} }))).toBe("design properties are limited to 256 keys and 256 KiB");
    expect(reason(set(ops, { values: Object.fromEntries(Array.from({ length: MAX_KEYS + 1 }, (_, i) => [`org.x${i}`, {}])) }))).toBe("`values` can hold at most 256 keys");
    // Replacing a key keeps the count: allowed.
    must(set(ops, { key: "org.k1", value: { replaced: true } }));
    must(remove(ops, { key: "org.k0" }));
    must(set(ops, { key: "author", value: "Jane" }));
  });

  // Value: protects=a call's result is checked against the limits once, whatever its keys' order: at the cap, a call
  // that removes one key and adds another lands whether the new key sorts before or after the old one; fails_when=the
  // limits are checked after each key in sorted order (a call adding `org.a` and removing `org.z` at 256 keys was
  // refused; the reverse landed), or once per key over the whole object; why_new=adversarial review; seam=metadata.ts
  // withValues; no_claim=the byte limit's own order (the same check).
  it("checks the limits on a call's result, not key by key", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(set(ops, { values: Object.fromEntries(Array.from({ length: MAX_KEYS }, (_, i) => [`org.k${String(i).padStart(3, "0")}`, {}])) }));
    must(set(ops, { values: { "org.a": {}, "org.k255": null } }));
    must(set(ops, { values: { "org.a": null, "org.z": {} } }));
    expect(Object.keys(read(ops).metadata)).toHaveLength(MAX_KEYS);
    expect(reason(set(ops, { values: { "org.b": {}, "org.c": {}, "org.z": null } }))).toBe("design properties are limited to 256 keys and 256 KiB");
  });

  // Value: protects=another tool's data is JSON as the log will hold it: a Map, a Date, a class instance, undefined or
  // a number that is not finite is refused (JSON would save it as something else, or drop it, and the design would
  // open different); the same data with its keys in another order changes nothing (no step); a key to remove is no
  // longer than any key the metadata can hold; fails_when=such a value lands and replays changed, a reordered object
  // lands an empty step, or a remove carries a key of any length; why_new=adversarial review; seam=metadata.ts checkValue,
  // removeKeys, util/json.ts canonical; no_claim=values that come over the wire (JSON already).
  it("keeps another tool's data as JSON, whatever its key order", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const bad of [new Map([["a", 1]]), new Date(0), { when: new Date(0) }, { n: Number.NaN }, { n: Infinity }, { u: undefined }, { s: new Set([1]) }]) {
      expect(reason(set(ops, { key: "com.acme.tool", value: bad }))).toMatch(/^`com\.acme\.tool` must hold (an object|JSON)/);
    }
    expect(ops.getState().revision).toBe(0);
    must(set(ops, { key: "com.acme.tool", value: { a: 1, b: { c: 2, d: [1, { e: 3, f: 4 }] } } }));
    const before = ops.getState().revision;
    const same = must(set(ops, { key: "com.acme.tool", value: { b: { d: [1, { f: 4, e: 3 }], c: 2 }, a: 1 } }));
    expect(same.feature).toBe("");
    expect(ops.getState().revision).toBe(before);
    expect(reason(remove(ops, { key: "x".repeat(129) }))).toBe("a key is at most 128 bytes");
    expect(reason(remove(ops, { keys: ["author", "x".repeat(129)] }))).toBe("a key is at most 128 bytes");
  });
});

describe("design property steps in the log", () => {
  // Value: protects=a property step is no feature: amend refuses it naming the commands that change properties, a retract
  // takes its change back and later steps keep theirs, and it moves no body; fails_when=an amend lands on a property
  // step, a retract leaves its keys, or a property step rebuilds geometry; why_new=NuoCAD records properties in the log;
  // seam=cadops.ts amend, replay.ts; no_claim=the timeline (property steps are not listed there).
  it("is no feature: amend refuses it, retract takes it back", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops);
    const first = must(set(ops, { values: { project: "Bracket", author: "Jane" } }));
    must(set(ops, { key: "revision", value: "A" }));
    expect(refused(ops.amend(first.feature, { values: { project: "Other" } }, meta(ops, "amend a property step")), "Disabled").what).toContain("changed design properties");
    const r = must(ops.retract(first.feature, meta(ops, "take the first change back")));
    expect(r.changed?.metadata).toEqual(["author", "project"]);
    expect(read(ops).metadata).toEqual({ revision: "A" });
    expect(r.changed_bodies).toEqual([]);
    // Geometry amended after property steps builds as before.
    must(ops.amend(extrude.feature, { distance: 30 }, meta(ops, "taller")));
    expect(ops.getState().steps.every((s) => s.status === "ok" || s.status === "retracted")).toBe(true);
  });

  // Value: protects=the byte limit is the object's compact JSON to the byte, from an empty design, one with keys, and a
  // call that adds and replaces keys at once; fails_when=withValues' size counted from the changed entries is off by the
  // braces or a comma (it adds them instead of serialising the whole object again); why_new=code review: the limit check
  // serialised the whole object twice per call; seam=metadata.ts withValues; no_claim=replay (no limit there).
  it("counts the 256 KiB limit to the byte", () => {
    // {"description":"…"} is 18 bytes around the text.
    const fill = (n: number) => "x".repeat(n);
    const empty = new PilotCadOps(kernel, solver);
    expect(reason(set(empty, { key: "description", value: fill(MAX_TOTAL_BYTES - 17) }))).toBe("design properties are limited to 256 keys and 256 KiB");
    must(set(empty, { key: "description", value: fill(MAX_TOTAL_BYTES - 18) }));
    expect(JSON.stringify(read(empty).metadata).length).toBe(MAX_TOTAL_BYTES);

    // {"author":"A","description":"…"}: the author's entry and a comma more.
    const keyed = new PilotCadOps(kernel, solver);
    must(set(keyed, { key: "author", value: "A" }));
    const room = MAX_TOTAL_BYTES - JSON.stringify({ author: "A", description: "" }).length;
    expect(reason(set(keyed, { key: "description", value: fill(room + 1) }))).toBe("design properties are limited to 256 keys and 256 KiB");
    must(set(keyed, { values: { author: "AB", description: fill(room - 1) } }));
    expect(JSON.stringify(read(keyed).metadata).length).toBe(MAX_TOTAL_BYTES);
    // At the limit, a call that removes one key and grows another by its entry and comma lands; one byte more does not.
    expect(reason(set(keyed, { values: { author: null, description: fill(room + 14) } }))).toBe("design properties are limited to 256 keys and 256 KiB");
    must(set(keyed, { values: { author: null, description: fill(room + 13) } }));
    expect(JSON.stringify(read(keyed).metadata).length).toBe(MAX_TOTAL_BYTES);
  });

  // Value: protects=a batch whose last step is a property step that changes nothing still reports the step that landed:
  // its feature and change report; fails_when=the batch copies its last step's result (an empty feature, no change
  // report, though an entry landed); why_new=code review: before property steps every batch step that returned ok
  // landed an entry; seam=cadops.ts batch; no_claim=a batch's change report across several landed steps.
  it("reports the step that landed when a batch ends with a property step that changes nothing", () => {
    const ops = new PilotCadOps(kernel, solver);
    const step = { command: "document.metadata.set", params: { key: "author", value: "X" }, intent: "set the author" };
    const r = must(ops.batch([step, step], meta(ops, "set the author twice")));
    expect(r.feature).not.toBe("");
    expect(r.feature).toBe(r.batch![0]!.feature);
    expect(r.batch![1]!.feature).toBe("");
    expect(r.changed?.metadata).toEqual(["author"]);
  });

  // Value: protects=a refusal's pointer names a key holding `/` or `~` as RFC 6901 escapes it; fails_when=the key goes
  // into the pointer raw (`/values/a/b` points at key b inside a); why_new=code review; seam=metadata.ts setEntries;
  // no_claim=the reason's wording.
  it("escapes a refused key in the error's pointer", () => {
    const ops = new PilotCadOps(kernel, solver);
    expect(refused(set(ops, { values: { "a/b": "x" } }), "BadParams").context?.["pointer"]).toBe("/values/a~1b");
    expect(refused(set(ops, { values: { "x~y": "x" } }), "BadParams").context?.["pointer"]).toBe("/values/x~0y");
  });

  // Value: protects=replay applies what a property step records, whatever the whole object's size: a retract of an earlier
  // remove that brings keys back leaves a later set past 256 keys or 256 KiB, and that step still builds, so the export
  // gate is not shut by a step the timeline does not show (no row to amend or delete); the next call that grows the
  // object is refused, one that shrinks it lands; fails_when=applyMetadataStep checks the limits on replay again (the
  // step fails and file.save_mesh refuses, naming it); why_new=code review: a retract left an unfixable export refusal;
  // seam=metadata.ts applyMetadataStep, dxfops.ts exportGateError; no_claim=the 3MF bytes.
  it("keeps a later step a retract left past the limits, and the export open", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops);
    must(set(ops, { values: Object.fromEntries(Array.from({ length: MAX_KEYS }, (_, i) => [`org.k${i}`, {}])) }));
    const removed = must(remove(ops, { key: "org.k0" }));
    const later = must(set(ops, { key: "org.new", value: {} }));
    must(ops.retract(removed.feature, meta(ops, "bring org.k0 back")));
    expect(ops.getState().steps.find((s) => s.stepId === later.feature)!.status).toBe("ok");
    expect(Object.keys(read(ops).metadata)).toHaveLength(MAX_KEYS + 1);
    must(ops.file.saveMesh());
    expect(reason(set(ops, { key: "org.one_more", value: {} }))).toBe("design properties are limited to 256 keys and 256 KiB");
    must(remove(ops, { key: "org.new" }));

    // The reviewer's case, by size: 60 KiB values brought back by a retract push a later set past 256 KiB.
    const big = (tag: string) => ({ blob: tag.repeat(60 * 1024) });
    const sized = new PilotCadOps(kernel, solver);
    box(sized);
    must(set(sized, { values: { "com.a.a": big("a"), "com.a.b": big("b"), "com.a.c": big("c") } }));
    const gone = must(remove(sized, { keys: ["com.a.a", "com.a.b"] }));
    const grown = must(set(sized, { values: { "com.b.a": big("d"), "com.b.b": big("e") } }));
    must(sized.retract(gone.feature, meta(sized, "bring the first two back")));
    expect(sized.getState().steps.find((s) => s.stepId === grown.feature)!.status).toBe("ok");
    expect(JSON.stringify(read(sized).metadata).length).toBeGreaterThan(MAX_TOTAL_BYTES);
    must(sized.file.saveMesh());
  });

  // Value: protects=a step a retract left with nothing to change keeps every other key on replay; fails_when=
  // applyMetadataStep empties the metadata when the step changes nothing (it did: `next` was the object it cleared, so the
  // design lost every property and other tools' data); why_new=the other retract tests only replay steps that still
  // change something; seam=metadata.ts applyMetadataStep; no_claim=none beyond protects.
  it("keeps the other keys when a retract leaves a later step nothing to change", () => {
    const ops = new PilotCadOps(kernel, solver);
    const first = must(set(ops, { key: "project", value: "P" }));
    must(set(ops, { values: { author: "Jane", "org.example.tool": { a: 1 } } }));
    must(remove(ops, { key: "project" }));
    must(ops.retract(first.feature, meta(ops, "take project back")));
    expect(read(ops).metadata).toEqual({ author: "Jane", "org.example.tool": { a: 1 } });
    expect(ops.getState().steps.every((s) => s.status === "ok" || s.status === "retracted")).toBe(true);
  });

  // Value: protects=a design property set while a sketch is open does not take sketch.cancel away, and the cancel leaves
  // the property; fails_when=cancelBlocker counts the property step as a change outside the sketch (it did: the cancel
  // was refused); why_new=property steps are new in the log, upstream keeps them outside the timeline; seam=cadops.ts
  // cancelBlocker; no_claim=an undo of the property step mid-sketch (a head entry blocks the cancel, as for any undo).
  it("lets a sketch opened before a property change be cancelled, keeping the property", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(set(ops, { key: "author", value: "Jane" }));
    must(ops.sketch.cancel({}, meta(ops, "never mind the sketch")));
    expect(ops.getState().activeSketch).toBeNull();
    expect(read(ops).metadata).toEqual({ author: "Jane" });
  });

  // Value: protects=NuoCAD refuses `values` given together with `value` (upstream ignores the `value`), so an agent's
  // ambiguous call changes nothing; fails_when=the shape check lets one form win silently; why_new=a NuoCAD difference no
  // test names; seam=metadata.ts setEntries; no_claim=none beyond protects.
  it("refuses values given with value", () => {
    const ops = new PilotCadOps(kernel, solver);
    expect(reason(set(ops, { values: { author: "A" }, value: "B" }))).toBe("give `key` and `value`, or `values`: {key: value, …}");
    expect(reason(set(ops, { key: "author", value: "A", values: { project: "P" } }))).toBe("give `key` and `value`, or `values`: {key: value, …}");
    expect(read(ops).metadata).toEqual({});
  });
});
