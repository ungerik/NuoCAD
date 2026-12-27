// Design links as text (src/project/link.ts, docs/plans/2026-12-27-design-links.md): what the reader takes and refuses,
// that what is made reads back, and what a link's file leaves out. No page and no kernel but for the kept links, which
// must open for good: tests/links/kept.json holds links as released versions made them.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { newProject, readDesignFile, writeProject } from "../src/project/container.js";
import { builtOtherwise, designLink, fileNameIn, fromBase64Url, linkHash, linkProject, linkResult, linkResultOf, LINKED_FILE_EXPANDED, MAX_FILE_TEXT, readLinkHash, readLinkText, resultsDiffer, toBase64Url, type LinkResult } from "../src/project/link.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { kernel, solver } from "./support.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const refusal = (hash: string) => {
  const r = readLinkHash(hash);
  return r.ok ? null : r.what;
};
const linkOf = (hash: string) => {
  const r = readLinkHash(hash);
  if (!r.ok || !r.link) throw new Error(r.ok ? "no link" : r.what);
  return r.link;
};

describe("reading a link", () => {
  it("reads each source with its options", () => {
    expect(linkOf("#demo=ribs&loop&pace=recorded&speed=2")).toEqual({ source: { kind: "demo", name: "ribs" }, options: { loop: true, pace: "recorded", speed: 2 }, ignored: [] });
    expect(linkOf("mode=view&name=Lid%20%2B%20base&cam=top&file=UEsDBA")).toEqual({ source: { kind: "file", data: "UEsDBA" }, options: { mode: "view", name: "Lid + base", cam: "top" }, ignored: [] });
    expect(linkOf("#url=https://example.com/a+b.nuocad?v=1%26w=2").source).toEqual({ kind: "url", url: "https://example.com/a+b.nuocad?v=1&w=2" });
  });

  it("takes an address without a design as the page's own", () => {
    for (const h of ["", "#", "#section", "#loop", "#mode=play", "#%zz"]) expect(readLinkHash(h)).toEqual({ ok: true, link: null });
  });

  it("refuses what is ambiguous, damaged or past its bound", () => {
    expect(refusal("#demo=ribs&demo=webs")).toMatch(/"demo" twice/);
    expect(refusal("#demo=ribs&file=UEsD")).toMatch(/names 2 designs/);
    expect(refusal("#demo=ribs&name=%E0%A4")).toMatch(/damaged/);
    expect(refusal("#demo=../../etc")).toMatch(/names no demo/);
    expect(refusal("#demo=__proto__")).toMatch(/names no demo/);
    expect(refusal("#file=")).toMatch(/cut/);
    expect(refusal(`#file=${"A".repeat(MAX_FILE_TEXT + 1)}`)).toMatch(/more than/);
    expect(refusal("#file=" + "A".repeat(MAX_FILE_TEXT + 20_000))).toMatch(/more than a link may be/);
    expect(refusal("#gh=ungerik/NuoCAD:demos/ribs.nuocad")).toMatch(/GitHub, which this version/);
  });

  it("refuses an address that is not plain https", () => {
    for (const [url, why] of [
      ["http://example.com/a.nuocad", /https:\/\/ address only/],
      ["file:///etc/passwd", /https:\/\/ address only/],
      ["javascript:alert(1)", /https:\/\/ address only/],
      ["https://me:secret@example.com/a", /user name or password/],
      ["https://example.com:8443/a", /port 8443/],
      ["not an address", /no web address/],
    ] as const)
      expect(refusal(`#url=${encodeURIComponent(url)}`)).toMatch(why);
  });

  it("turns a GitHub page of a file into its file server's address", () => {
    for (const page of ["blob", "raw"]) expect(linkOf(`#url=https://github.com/ungerik/NuoCAD/${page}/main/demos/ribs.nuocad`).source).toEqual({ kind: "url", url: "https://raw.githubusercontent.com/ungerik/NuoCAD/main/demos/ribs.nuocad" });
    expect(linkOf("#url=https://github.com.evil.example/a/b/blob/main/x").source).toEqual({ kind: "url", url: "https://github.com.evil.example/a/b/blob/main/x" });
  });

  it("reads the file's name out of an address, as a person reads it", () => {
    for (const [url, name] of [["https://example.com/a/My%20Part.nuocad?x=1", "My Part.nuocad"], ["https://example.com/a%E2%80%AEb%0Ac", "a b c"], ["https://example.com/50%25", "50%"], ["https://example.com/5%", "5%"], ["https://example.com/", ""]] as const) expect(fileNameIn(new URL(url))).toBe(name);
  });

  it("leaves out, and names, an option or a value it does not know", () => {
    const l = linkOf("#demo=ribs&mode=vr&p.width=40&speed=1e9&at=-1&step=0&cam=iso");
    expect(l.options).toEqual({ cam: "iso" });
    expect(l.ignored).toEqual(["mode=vr", "p.width=40", "speed=1e9", "at=-1", "step=0"]);
  });

  it("gives a name as one plain line", () => {
    expect(linkOf(`#demo=ribs&name=${encodeURIComponent("a\n\u202eb\u0000c")}`).options.name).toBe("a b c");
    expect([...linkOf(`#demo=ribs&name=${"x".repeat(500)}`).options.name!].length).toBe(200);
  });

  it("reads a pasted link of any host, a nuocad:// address and a design's own address", () => {
    const demo = { kind: "demo", name: "ribs" };
    for (const t of ["https://nuocad.com/#demo=ribs", " http://localhost:5173/#demo=ribs\n", "nuocad://open#demo=ribs", "#demo=ribs"]) expect(readLinkText(t)).toMatchObject({ ok: true, link: { source: demo } });
    expect(readLinkText("https://example.com/a.nuocad")).toMatchObject({ ok: true, link: { source: { kind: "url", url: "https://example.com/a.nuocad" } } });
    for (const t of ["", "hello", "https://nuocad.com/#", "javascript:x#demo=ribs", "http://example.com/a.nuocad"]) expect(readLinkText(t).ok).toBe(false);
  });
});

describe("making a link", () => {
  it("reads back what it wrote, the file last", () => {
    const options = { mode: "play", pace: "even", step: 0.5, at: 3, loop: true, paused: true, ui: "none", cam: "front", name: "A & B = 100% +ü" } as const;
    const bytes = new Uint8Array([0, 255, 254, 62, 63, 1, 2]);
    const hash = linkHash({ kind: "file", data: toBase64Url(bytes) }, options);
    expect(hash).toMatch(/&file=[A-Za-z0-9_-]+$/);
    const l = linkOf(hash);
    expect(l.options).toEqual(options);
    expect(l.ignored).toEqual([]);
    expect(l.source.kind === "file" && fromBase64Url(l.source.data)).toEqual(bytes);
    expect(designLink({ kind: "url", url: "https://example.com/a&b.nuocad?x=1#y" })).toBe("https://nuocad.com/#url=https://example.com/a%26b.nuocad%3Fx%3D1%23y");
  });

  it("reads every length of base64url, and refuses other characters", () => {
    for (let n = 0; n < 9; n++) {
      const b = Uint8Array.from({ length: n }, (_, i) => 251 - i * 7);
      expect(fromBase64Url(toBase64Url(b))).toEqual(b);
    }
    expect(fromBase64Url("ab*d")).toBeNull();
  });

  it("leaves out the author's sessions, voice notes and exports unless asked", () => {
    const used = "a".repeat(64), voice = "b".repeat(64);
    const b = new Uint8Array([1]);
    const p = { ...newProject(`{"kind":"header"}\n{"path":"assets/${used}.png"}\n`), files: new Map([[`assets/${used}.png`, b], [`assets/${voice}.webm`, b], ["audio.jsonl", b], ["sessions/s1.jsonl", b], ["evidence.jsonl", b], ["notes.txt", b]]) };
    const bare = linkProject(p, null);
    expect([...bare.project.files.keys()]).toEqual([`assets/${used}.png`]);
    expect([...bare.left].sort()).toEqual(["export records", "other files", "session tracks", "voice notes"]);
    expect(linkProject(p, null, true)).toMatchObject({ project: { files: p.files }, left: [] });
  });

  it("keeps a result in the manifest, and tells a real difference from rounding", () => {
    const made: LinkResult = { version: "0.12.0", bodies: 1, volume: 24000, bounds: [0, 0, 0, 40, 30, 20] };
    const { project } = linkProject(newProject('{"kind":"header"}\n'), made);
    const back = readDesignFile(writeProject(project));
    expect(back.ok && linkResultOf(back.project)).toEqual(made);
    expect(resultsDiffer(made, { ...made, version: "9.9.9", volume: 24000.01, bounds: [0, 0, 0, 40.0002, 30, 20] })).toBe(false);
    expect(resultsDiffer(made, { ...made, volume: 24010 })).toBe(true);
    expect(resultsDiffer(made, { ...made, bodies: 2 })).toBe(true);
    expect(resultsDiffer(made, { ...made, bounds: [0, 0, 0, 40, 30, 21] })).toBe(true);
    expect(linkResultOf({ ...project, manifest: { ...project.manifest, link: { version: 1 } } })).toBeNull();
  });

  it("holds a recorded result against the design it was made of only", () => {
    const made: LinkResult = { version: "0.12.0", bodies: 1, volume: 24000, bounds: [0, 0, 0, 40, 30, 20] };
    const { project } = linkProject(newProject('{"kind":"header"}\n'), made);
    expect(builtOtherwise(project, { bodies: [] }, "0.13.0")).toBe("0.12.0");
    // Edited since, or cut at a step: what it builds now says nothing of the version.
    const edited = { ...project, log: `${project.log}{"kind":"entry"}\n` };
    expect([linkResultOf(edited), builtOtherwise(edited, { bodies: [] }, "0.13.0")]).toEqual([null, null]);
    expect(linkProject(edited, null).project.manifest["link"], "an old record does not go into the next link").toBeUndefined();
  });

  it("holds a linked file to tighter bounds than a file's own", () => {
    const big = writeProject({ ...newProject('{"kind":"header"}\n'), files: new Map([["zeros.txt", new Uint8Array(LINKED_FILE_EXPANDED)]]) });
    expect(big.length).toBeLessThan(200_000);
    expect(readDesignFile(big, { file: MAX_FILE_TEXT, total: LINKED_FILE_EXPANDED })).toMatchObject({ ok: false, code: "E_PROJECT_BOUNDS" });
    expect(readDesignFile(big).ok).toBe(true);
  });
});

describe("links stay valid", () => {
  const demos = fs.readdirSync(path.join(ROOT, "demos")).filter((f) => f.endsWith(".nuocad"));

  // A demo's name is part of its links: one renamed or dropped breaks them. Add to the list; never take from it.
  it("keeps every demo name a link may hold", () => {
    const kept = JSON.parse(fs.readFileSync(path.join(ROOT, "tests/links/demos.json"), "utf8")) as string[];
    expect(kept.filter((n) => !demos.includes(`${n}.nuocad`))).toEqual([]);
    expect(demos.map((d) => d.slice(0, -7)).filter((n) => !kept.includes(n)), "new demos: add them to tests/links/demos.json").toEqual([]);
    for (const n of kept) expect(linkOf(`#demo=${n}`).source).toEqual({ kind: "demo", name: n });
  });

  it("finds a link that was cut, at any length", () => {
    const data = toBase64Url(new Uint8Array(fs.readFileSync(path.join(ROOT, "demos", demos[0]!))));
    for (let n = 1; n < data.length; n += 37) {
      const bytes = fromBase64Url(data.slice(0, n))!;
      const r = readDesignFile(bytes);
      expect(r.ok ? !r.zip : ["E_PROJECT_ZIP", "E_PROJECT_FORMAT"].includes(r.code), `cut to ${n}`).toBe(true);
    }
  });

  // Each kept link opens and builds what it did. One that builds something else is a change to decide on: note it here
  // (`changed`: the version and why) rather than make the link again.
  it("opens every kept link with the result it was made with", () => {
    const kept = JSON.parse(fs.readFileSync(path.join(ROOT, "tests/links/kept.json"), "utf8")) as { link: string; changed?: string }[];
    expect(kept.length).toBeGreaterThan(0);
    for (const { link, changed } of kept) {
      const l = readLinkText(link);
      if (!l.ok || l.link?.source.kind !== "file") throw new Error(`not read: ${link.slice(0, 80)}`);
      const read = readDesignFile(fromBase64Url(l.link.source.data)!, { file: MAX_FILE_TEXT, total: LINKED_FILE_EXPANDED });
      if (!read.ok) throw new Error(read.what);
      const opened = new CadRuntime(kernel, solver).handle({ kind: "open", log: read.project.log });
      if (opened.kind !== "opened" || !opened.ok) throw new Error("not opened");
      const made = linkResultOf(read.project)!;
      expect(resultsDiffer(made, linkResult(opened.snapshot.state, "now")), `${l.link.options.name}`).toBe(changed !== undefined);
    }
  });
});
