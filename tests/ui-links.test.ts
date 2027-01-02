// @vitest-environment happy-dom
// Linked STEP files in the app (step A3a, src/ui/links.ts; decisions 56 and 57 and "In the browser" of
// docs/plans/2026-11-18-extensions-mesh-assemblies.md): Insert STEP keeps the file's handle under a link id; the badges
// (Linked, Changed, Missing, Unchecked) read only files the browser lets the page read without asking; Update Links
// asks for permission, adds the changed copies and makes one component.apply_link_update; Relink and Break Link; the
// notice on open. The browser's file handles and their store are stand-ins (setFileIO, setLinkHandles).

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { DesignOps } from "../src/ops/cadops";
import { newDesign, openHandedOver, saveDesign, setFileIO } from "../src/ui/file";
import { breakLink, linkNotice, linkStates, noticeLinksOnOpen, openUpdateLinks, pruneLinkHandles, readAtText, refreshLinks, relinkLink, setLinkHandles, TAB, tickedLinks, updateLinks, useLinks, type LinkHandle, type LinkHost, type LinkOutcome, type LinkView } from "../src/ui/links";
import { readLink } from "../src/ui/linkHandles";
import { bringInLinks } from "../src/mcp/links";
import { MAX_STEP_BYTES } from "../src/ops/assets";
import { insertStep } from "../src/ui/stepFile";
import { Browser } from "../src/ui/shell/Browser";
import { DialogDock } from "../src/ui/dialogs/Dialogs";
import { useStore } from "../src/ui/store";
import { box, kernel, must, solver } from "./support";
import { connected, mutated } from "./ui-support";
import { newProject } from "../src/project/container";
import { toolContext } from "../src/mcp/context";
import { nuocadResources } from "../src/mcp/resources";
import { nuocadTools } from "../src/mcp/tools";
import { callTool, wrapTools } from "../src/mcp/tool";
import { APP_FILE_TOOL, appLinkHandlers, withAppLinkStates } from "../src/ui/agent/links";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mounted: { root: Root; el: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted!.root.unmount());
    mounted.el.remove();
    mounted = null;
  }
  setFileIO(null);
  setLinkHandles(null);
  useLinks.setState({ links: [], error: null, notice: null, outcome: null });
});

function render(fn: () => ReturnType<typeof createElement>): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  act(() => root.render(fn()));
  mounted = { root, el };
  return el;
}

async function until(pred: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (pred()) return;
    await act(() => new Promise((r) => setTimeout(r, 10)));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** A design exported as a STEP file at a fixed time, so the same design gives the same bytes. */
function stepOf(build: (ops: DesignOps) => void): Uint8Array {
  const src = new DesignOps(kernel, solver, { now: () => Date.UTC(2026, 11, 20, 9, 48, 18) });
  build(src);
  return new TextEncoder().encode(must(src.file.exportStep({ name: "Fixture" })).data);
}

/** Box (40 × 30 × 20) and Peg (10 × 10 × 20), and the supplier's next revision with Peg moved 2 mm; made once the
 *  kernel is up (tests/support.ts loads it before the tests). */
let FIRST: Uint8Array;
let SECOND: Uint8Array;
beforeAll(() => {
  FIRST = stepOf((ops) => {
    box(ops);
    box(ops, { p0: [50, 0], p1: [60, 10], name: "Peg" });
  });
  SECOND = stepOf((ops) => {
    box(ops);
    box(ops, { p0: [52, 0], p1: [62, 10], name: "Peg" });
  });
});

/** A stand-in file handle: its bytes (or an error with the DOMException name `gone` gives), the permission it answers,
 *  and what was asked of it. */
function handle(bytes: () => Uint8Array, o: { permission?: string; grant?: string; gone?: string } = {}): LinkHandle & { asked: number; permission: string } {
  const h = {
    asked: 0,
    permission: o.permission ?? "granted",
    async queryPermission() {
      return h.permission;
    },
    async requestPermission() {
      h.asked++;
      h.permission = o.grant ?? "granted";
      return h.permission;
    },
    async getFile() {
      if (o.gone) throw Object.assign(new Error("A requested file or directory could not be found"), { name: o.gone });
      const b = bytes();
      return { size: b.length, lastModified: 1, arrayBuffer: async () => b.slice().buffer };
    },
  };
  return h;
}

/** A stand-in for the IndexedDB store of handles; `live` the pages it says are open (default this one; null: the
 *  browser cannot tell). */
function handleStore(live: () => ReadonlySet<string> | null = () => new Set([TAB])): Map<string, unknown> {
  const map = new Map<string, unknown>();
  setLinkHandles({ put: async (id, h) => void map.set(id, h), get: async (id) => map.get(id), delete: async (id) => void map.delete(id), entries: async () => [...map], liveTabs: async () => live() });
  return map;
}

/** The asset a file's bytes go in, and an import of it linked as the app records it. */
async function linkedImport(name: string, bytes: Uint8Array, link: { file: string; handle?: string }): Promise<{ step: string; component: string; asset: string }> {
  const added = await useStore.getState().addAsset(bytes);
  if (!added.ok) throw new Error(added.error.what);
  const r = await mutated({ op: "execute", id: "file.insert_step", params: { path: added.value.asset, name, link } }, `insert ${name}`);
  return { step: r.feature!, component: r.component!, asset: added.value.asset };
}

const stepParams = (step: string) => useStore.getState().snapshot!.steps.find((s) => s.stepId === step)!.params;

async function states(): Promise<LinkView[]> {
  const r = await linkStates();
  if ("error" in r) throw new Error(r.error);
  return r;
}

describe("Insert STEP keeps a link", () => {
  // Value: protects=the handle the picker gives is kept under a fresh id that the link record names, so Update Links can
  // read the file again; fails_when=Insert STEP inserts unlinked (X2's behaviour) or the record names an id under which
  // nothing is kept; seam=insertStep through setFileIO and setLinkHandles; no_claim=IndexedDB itself.
  it("records the file's name and the id its handle is kept under", async () => {
    await connected();
    const kept = handleStore();
    const h = handle(() => FIRST);
    setFileIO({ pick: async () => ({ name: "bracket.step", bytes: FIRST, handle: h }), save: async () => null, confirm: () => true });
    await insertStep();
    const step = useStore.getState().snapshot!.steps.find((s) => s.command === "file.insert_step")!;
    const link = step.params["link"] as { file: string; handle: string };
    expect(link.file).toBe("bracket.step");
    expect(link.handle).toMatch(/^[0-9a-f-]{16,}$/u);
    expect(kept.get(link.handle)).toEqual({ handle: h, tab: TAB, saved: false });
    expect(useStore.getState().status?.text).toContain("linked to the file");
    expect(await states()).toEqual([expect.objectContaining({ step: step.stepId, file: "bracket.step", badge: "linked" })]);
  });

  // Value: protects=a browser without file handles (Firefox, Safari, the input fallback) still links, with only `file`,
  // so its badge is Unchecked and Relink picks the file; fails_when=the import comes in unlinked there, or a handle id
  // that nothing keeps is written; seam=linkRecordFor; no_claim=which of the two the owner prefers (the plan's "In the
  // browser" is followed).
  it("links with only the file's name where the browser gives no handle", async () => {
    await connected();
    const kept = handleStore();
    setFileIO({ pick: async () => ({ name: "cover.step", bytes: FIRST }), save: async () => null, confirm: () => true });
    await insertStep();
    const step = useStore.getState().snapshot!.steps.find((s) => s.command === "file.insert_step")!;
    expect(step.params["link"]).toEqual({ file: "cover.step" });
    expect(kept.size).toBe(0);
    expect(await states()).toEqual([expect.objectContaining({ badge: "unchecked", reason: expect.stringContaining("Relink") })]);
  });
});

describe("link states and the notice", () => {
  // Value: protects=decision 56's four badges from what the browser allows without asking: the same bytes Linked, other
  // bytes Changed, a NotFoundError Missing, a handle not granted or none at all Unchecked, and no permission prompt on
  // looking; the notice names the changed and missing files and counts the rest; fails_when=a state is guessed without
  // reading, a prompt opens on open, or the notice lists unchecked files as changed; seam=linkStates, linkNotice,
  // noticeLinksOnOpen; no_claim=the browser's own permission rules.
  it("tells Linked, Changed, Missing and Unchecked apart and names them in the notice", async () => {
    await connected();
    const kept = handleStore();
    const asked = handle(() => SECOND, { permission: "prompt" });
    kept.set("a", handle(() => FIRST)).set("b", handle(() => SECOND)).set("c", handle(() => FIRST, { gone: "NotFoundError" })).set("d", asked);
    await linkedImport("Same", FIRST, { file: "same.step", handle: "a" });
    await linkedImport("Bracket", FIRST, { file: "bracket.step", handle: "b" });
    await linkedImport("Base", FIRST, { file: "base.step", handle: "c" });
    await linkedImport("Lid", FIRST, { file: "lid.step", handle: "d" });
    await linkedImport("Cover", FIRST, { file: "/parts/cover.step" });
    const byName = Object.fromEntries((await states()).map((l) => [l.name, l.badge]));
    expect(byName).toEqual({ Same: "linked", Bracket: "changed", Base: "missing", Lid: "unchecked", Cover: "unchecked" });
    expect(asked.asked).toBe(0);
    const notice = await noticeLinksOnOpen();
    expect(notice).toBe("1 linked file changed: bracket.step; 1 linked file missing: base.step; 2 linked files not checked");
    expect(useLinks.getState().notice).toBe(notice);
    expect(asked.asked).toBe(0);
  });

  // Value: protects=the notice's wording: plural counts, a long list cut, nothing when every file is its copy;
  // fails_when=a design whose links are all Linked opens with a notice; seam=linkNotice; no_claim=none.
  it("words the notice for many files and says nothing when all are linked", () => {
    const v = (file: string, badge: LinkView["badge"]): LinkView => ({ component: file, name: file, step: file, path: "assets/x.step", file, importer: { format: "step" }, badge });
    expect(linkNotice([v("a.step", "linked")])).toBeNull();
    expect(linkNotice(["a", "b", "c", "d", "e", "f", "g"].map((n) => v(`/x/${n}.step`, "changed")))).toBe("7 linked files changed: a.step, b.step, c.step, d.step, e.step and 2 more");
    expect(linkNotice([v("a.step", "unchecked"), v("b.step", "unchecked"), v("c.step", "unchecked")])).toBe("3 linked files not checked");
  });
});

describe("Update Links, Relink and Break Link", () => {
  // Value: protects=Update Links asks for permission (a click), adds each changed copy and lands ONE
  // component.apply_link_update for all ticked links, so one undo takes every import back; the report comes back per
  // file; fails_when=one mutation per file (an undo per file), or a file not granted is skipped without asking;
  // seam=updateLinks over the store's mutate; no_claim=the matching itself (tests/link-update.test.ts).
  it("brings every ticked file in with one apply_link_update that one undo takes back", async () => {
    await connected();
    const kept = handleStore();
    const asked = handle(() => SECOND, { permission: "prompt" });
    kept.set("b", handle(() => SECOND)).set("d", asked);
    const one = await linkedImport("Bracket", FIRST, { file: "bracket.step", handle: "b" });
    const two = await linkedImport("Lid", FIRST, { file: "lid.step", handle: "d" });
    const calls: string[] = [];
    const real = useStore.getState().mutate;
    useStore.setState({ mutate: (call, intent) => (calls.push(call.op === "execute" ? call.id : call.op), real(call, intent)) });
    let out;
    try {
      out = await updateLinks(await states());
    } finally {
      useStore.setState({ mutate: real });
    }
    expect(asked.asked).toBe(1);
    expect(calls).toEqual(["component.apply_link_update"]);
    expect(out.failed).toEqual([]);
    expect(out.report.map((r) => r.name).sort()).toEqual(["Bracket", "Lid"]);
    expect(out.report[0]!.bodies.kept.length).toBe(2);
    expect(out.text).toBe("Update Links: 2 linked files updated");
    const second = stepParams(one.step)["path"];
    expect(second).not.toBe(one.asset);
    expect(stepParams(two.step)["path"]).toBe(second);
    expect((await states()).map((l) => l.badge)).toEqual(["linked", "linked"]);
    await mutated({ op: "undo" }, "undo the update");
    expect(stepParams(one.step)["path"]).toBe(one.asset);
    expect(stepParams(two.step)["path"]).toBe(two.asset);
  });

  // An import saved by a version that read its inch as 1 mm (upstream #40672, src/ops/stepUnits.ts), its file unchanged:
  // Keep Saved Size leaves it alone, else Update gives it its real size and says so, and Relink does not resize it.
  it("gives an older inch import its real size, unless it keeps its saved one", async () => {
    await connected();
    const text = new TextDecoder().decode(FIRST);
    const inch = text.replace(/\( ?LENGTH_UNIT\(\) NAMED_UNIT\(\*\) SI_UNIT\(\.MILLI\.,\.METRE\.\) ?\)/gu, "( CONVERSION_BASED_UNIT('INCH',#9400) LENGTH_UNIT() NAMED_UNIT(*) )").replace(/ENDSEC;\s*END-ISO-10303-21;/u, "#9400=(LENGTH_MEASURE_WITH_UNIT()MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#9401));\n#9401=( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );\nENDSEC;\nEND-ISO-10303-21;");
    expect(inch).toContain("#9401=");
    const file = new TextEncoder().encode(inch);
    handleStore().set("i", handle(() => file));
    const added = await useStore.getState().addAsset(file);
    if (!added.ok) throw new Error(added.error.what);
    await mutated({ op: "execute", id: "file.insert_step", params: { path: added.value.asset, name: "Inch", link: { file: "inch.step", handle: "i" }, complex_unit_factors: false } }, "as an older version did");
    const size = () => useStore.getState().snapshot!.state.bodies.find((b) => b.name === "Peg")!.measures.volume_mm3!;
    expect(size()).toBeCloseTo(2000, 6);
    const [link] = await states();
    expect(link).toMatchObject({ badge: "linked", older_units: true });
    // Not ticked by itself: its file did not change.
    expect(tickedLinks(null, [link!])).toEqual([]);
    expect((await updateLinks([link!], true)).unchanged.map((u) => u.name)).toEqual(["Inch"]);
    expect(size()).toBeCloseTo(2000, 6);
    setFileIO({ pick: async () => ({ name: "again.step", bytes: file, handle: handle(() => file) }), save: async () => null, confirm: () => true });
    expect((await relinkLink(link!))!.error).toBe(false);
    expect(size()).toBeCloseTo(2000, 6);
    const out = await updateLinks(await states());
    expect(out).toMatchObject({ error: false, text: "Update Links: 1 linked file updated", warnings: [expect.stringContaining("take out a scale")] });
    expect(size()).toBeCloseTo(2000 * 25.4 ** 3, 2);
    expect((await states())[0]!.older_units).toBeUndefined();
  });

  // The files were read while another design took the place of the one they are linked in.
  it("leaves the design opened meanwhile alone, and does not name the other one's files in it", async () => {
    await connected();
    const kept = handleStore();
    kept.set("b", handle(() => (void useStore.getState().replaceDocument({ kind: "new" }), SECOND)));
    kept.set("c", handle(() => FIRST, { gone: "NotFoundError" }));
    await linkedImport("Bracket", FIRST, { file: "bracket.step", handle: "b" });
    await linkedImport("Base", FIRST, { file: "base.step", handle: "c" });
    const links = await states();
    const out = await updateLinks(links);
    expect(out).toEqual({ text: "Update Links: another design was opened meanwhile", error: true, report: [], failed: [], unchanged: [], warnings: [] });
    expect(useStore.getState().snapshot!.steps).toEqual([]);
  });

  // Value: protects=a file that cannot be read keeps its bodies and is named in failed while the others update, as
  // upstream's; an unchanged file is not sent to the kernel; fails_when=one missing file stops the whole update or the
  // unchanged copy is matched again; seam=updateLinks; no_claim=none.
  it("updates the others past a missing file and leaves an unchanged one alone", async () => {
    await connected();
    const kept = handleStore();
    kept.set("b", handle(() => SECOND)).set("c", handle(() => FIRST, { gone: "NotFoundError" })).set("a", handle(() => FIRST));
    await linkedImport("Bracket", FIRST, { file: "bracket.step", handle: "b" });
    const base = await linkedImport("Base", FIRST, { file: "base.step", handle: "c" });
    await linkedImport("Same", FIRST, { file: "same.step", handle: "a" });
    const out = await updateLinks(await states());
    expect(out.report.map((r) => r.name)).toEqual(["Bracket"]);
    expect(out.unchanged.map((u) => u.name)).toEqual(["Same"]);
    expect(out.failed).toEqual([{ component: base.component, name: "Base", step: base.step, error: expect.stringMatching(/^keeps its bodies: base\.step: the file is gone/u) }]);
    expect(stepParams(base.step)["path"]).toBe(base.asset);
    expect(useStore.getState().status).toMatchObject({ error: true, text: expect.stringContaining("1 linked file updated; 1 linked file unchanged; Base keeps its bodies") });
  });

  // Value: protects=Relink picks the new place, keeps its handle under a new id and applies the new file with the new
  // record as an update, which undo takes back to the old record; fails_when=Relink reuses the old handle id (undo
  // would then name the new file) or leaves the copy as it was; seam=relinkLink; no_claim=the picker's look.
  it("relinks to a picked file under a new handle id, undoable", async () => {
    await connected();
    const kept = handleStore();
    kept.set("c", handle(() => FIRST, { gone: "NotFoundError" }));
    const base = await linkedImport("Base", FIRST, { file: "base.step", handle: "c" });
    const moved = handle(() => SECOND);
    setFileIO({ pick: async () => ({ name: "base-v2.step", bytes: SECOND, handle: moved }), save: async () => null, confirm: () => true });
    const [view] = await states();
    expect(view!.badge).toBe("missing");
    const out = await relinkLink(view!);
    expect(out?.error).toBe(false);
    expect(out?.report.map((r) => r.name)).toEqual(["Base"]);
    const link = stepParams(base.step)["link"] as { file: string; handle: string };
    expect(link.file).toBe("base-v2.step");
    expect(link.handle).not.toBe("c");
    expect(kept.get(link.handle)).toMatchObject({ handle: moved, saved: false });
    expect(stepParams(base.step)["path"]).not.toBe(base.asset);
    expect((await states())[0]!.badge).toBe("linked");
    await mutated({ op: "undo" }, "undo the relink");
    expect(stepParams(base.step)["link"]).toEqual({ file: "base.step", handle: "c" });
    expect(stepParams(base.step)["path"]).toBe(base.asset);
  });

  // Value: protects=Break Link removes the record and keeps every body (component.break_link); fails_when=the bodies go
  // with the link or the link stays listed; seam=breakLink; no_claim=upstream's notice wording.
  it("breaks a link and keeps the bodies", async () => {
    await connected();
    handleStore();
    const base = await linkedImport("Base", FIRST, { file: "base.step" });
    const bodies = useStore.getState().snapshot!.state.bodies.map((b) => b.name).sort();
    const out = await breakLink({ component: base.component, name: "Base" });
    expect(out.error).toBe(false);
    expect(out.text).toMatch(/^Broke the link of Base/u);
    expect(stepParams(base.step)["link"]).toBeUndefined();
    expect(await states()).toEqual([]);
    expect(useStore.getState().snapshot!.state.bodies.map((b) => b.name).sort()).toEqual(bodies);
  });
});

describe("the browser's badges and the Update Links dialog", () => {
  // Value: protects=a linked import's component row shows its badge, and the dialog opens with the Changed ones ticked
  // and Update enabled; fails_when=the tree shows no badge, or the dialog ticks nothing (or everything) by default;
  // seam=Browser (watchLinks) and DialogDock rendered over the store; no_claim=the styling.
  it("shows Changed on the component row and ticks it in the dialog", async () => {
    await connected();
    const kept = handleStore();
    kept.set("b", handle(() => SECOND)).set("a", handle(() => FIRST));
    await linkedImport("Bracket", FIRST, { file: "bracket.step", handle: "b" });
    await linkedImport("Same", FIRST, { file: "same.step", handle: "a" });
    const el = render(() => createElement("div", null, createElement(Browser), createElement(DialogDock)));
    const badge = (name: string) => [...el.querySelectorAll(".brow")].find((r) => r.querySelector(".label")?.textContent === name)?.querySelector(".badge.link")?.textContent;
    await until(() => badge("Bracket") === "Changed" && badge("Same") === "Linked", "the badges");
    await act(async () => openUpdateLinks());
    await refreshLinks();
    await until(() => el.querySelectorAll(".dialog .links .link").length === 2, "the dialog's rows");
    const boxes = [...el.querySelectorAll<HTMLInputElement>(".dialog .links input[type=checkbox]")].map((b) => [b.getAttribute("aria-label"), b.checked]);
    expect(boxes).toEqual([["Update Bracket", true], ["Update Same", false]]);
    expect(el.querySelector<HTMLButtonElement>(".dialog .btn.ok")!.disabled).toBe(false);
  });
});

describe("the dialog's Read column, warnings and conflicts", () => {
  // Value: protects=each row says when its copy was read in (component.links read_at), in the person's locale, and
  // nothing when the log does not say; fails_when=read_at is dropped between the core and the dialog, or an unknown time
  // shows as "Invalid Date"; seam=linkStates and the dialog over the store; no_claim=the locale's own format.
  it("shows when each copy was read in", async () => {
    await connected();
    handleStore().set("a", handle(() => FIRST));
    await linkedImport("Same", FIRST, { file: "same.step", handle: "a" });
    const [view] = await states();
    expect(view!.read_at).toMatch(/^\d{4}-\d\d-\d\dT/u);
    expect(readAtText(undefined)).toBe("");
    expect(readAtText("not a time")).toBe("");
    const el = render(() => createElement(DialogDock));
    await act(async () => openUpdateLinks());
    await until(() => el.querySelector(".dialog .links .link .read") !== null, "the dialog's row");
    expect(el.querySelector(".dialog .links .link .read")!.textContent).toBe(`read ${readAtText(view!.read_at)}`);
  });

  // Value: protects=the update's warnings (the project's assets near the project file's limits, decision 56) reach the
  // report, and each conflict row offers Pick again…, which selects the step and opens it as a double-click does;
  // fails_when=link_update.warnings is dropped, or a conflict can only be found by double-clicking; seam=updateLinks over
  // the store's mutate, and the dialog's report; no_claim=when the core warns (tests/link-update.test.ts).
  it("reports the update's warnings and picks a conflict again", async () => {
    await connected();
    handleStore().set("b", handle(() => SECOND));
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [5, 5] } }, "a square");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const sketch = useStore.getState().snapshot!.steps.find((x) => x.command === "sketch.create")!.stepId;
    await linkedImport("Bracket", FIRST, { file: "bracket.step", handle: "b" });
    const real = useStore.getState().mutate;
    const near = "the project's parts are 900 bytes together, 90% of the 1000 a project may hold";
    useStore.setState({
      mutate: async (call, intent) => {
        const r = await real(call, intent);
        return r.ok && r.result.link_update ? { ...r, result: { ...r.result, link_update: { ...r.result.link_update, warnings: [near], report: r.result.link_update.report.map((x) => ({ ...x, conflicts: [sketch] })) } } } : r;
      },
    });
    let out: LinkOutcome;
    try {
      out = await updateLinks(await states());
    } finally {
      useStore.setState({ mutate: real });
    }
    expect(out.warnings).toEqual([near]);
    const el = render(() => createElement(DialogDock));
    await act(async () => useStore.getState().openDialog({ kind: "updateLinks", ticked: null }));
    await act(async () => useLinks.setState({ outcome: out }));
    await until(() => el.querySelector(".dialog .results .group.warn") !== null, "the warnings");
    expect(el.querySelector(".dialog .results .group.warn .warning")!.textContent).toBe(near);
    const again = el.querySelector<HTMLButtonElement>(".dialog .results .conflict .pick-again")!;
    expect(again.textContent).toBe("Pick again…");
    await act(async () => again.click());
    await until(() => useStore.getState().snapshot?.state.activeSketch === sketch, "the sketch open again");
    expect(useStore.getState().selection).toEqual([{ kind: "feature", step: sketch }]);
  });

  // Value: protects=what an update did not take is told by its import's step, not its component (two imports may share
  // one): only that import's copy is let go and the other counts as updated; fails_when=notTaken is keyed by component,
  // dropping both copies and counting neither; seam=bringInLinks with a stand-in host; no_claim=how the core matches.
  it("tells the updates not taken by their step", async () => {
    const entry = (step: string) => ({ component: "C1", name: "Shared", step, path: `assets/${"0".repeat(64)}.step`, file: `${step}.step`, importer: { format: "step" as const } });
    const dropped: string[] = [];
    const host: LinkHost = {
      add: async (b) => `assets/${String(b[0]).padStart(64, "0")}.step`,
      drop: async (a) => void dropped.push(a),
      apply: async () => ({ ok: true, report: [], failed: [{ component: "C1", name: "Shared", step: "s2", error: "keeps its bodies: its one body is not in the new file" }], warnings: ["near"] }),
    };
    const b = await bringInLinks([{ link: entry("s1"), read: { bytes: new Uint8Array([1]), hash: "1" } }, { link: entry("s2"), read: { bytes: new Uint8Array([2]), hash: "2" } }], host, false);
    expect(b.updated).toEqual([{ component: "C1", name: "Shared" }]);
    expect(b.failed.map((f) => f.step)).toEqual(["s2"]);
    expect(dropped).toEqual([`assets/${"2".padStart(64, "0")}.step`]);
    expect(b.warnings).toEqual(["near"]);
  });

  // Value: protects=readLink fails fast before allocating arrayBuffer when a granted local file exceeds MAX_STEP_BYTES;
  // fails_when=readLink loads an oversized file into memory on focus/update; seam=readLink with stub LinkHandle; no_claim=OS file sizes.
  it("refuses files larger than MAX_STEP_BYTES without calling arrayBuffer", async () => {
    let allocated = false;
    handleStore().set("huge", {
      name: "huge.step",
      queryPermission: async () => "granted",
      getFile: async () => ({
        size: MAX_STEP_BYTES + 1,
        lastModified: 1,
        arrayBuffer: async () => {
          allocated = true;
          return new ArrayBuffer(0);
        },
      }),
    });
    const r = await readLink({ handle: "huge", importer: { format: "step" } }, true);
    expect(r).toMatchObject({ badge: "unchecked", unread: "unreadable" });
    expect(allocated).toBe(false);
  });
});

describe("the notice after Take over and New Design", () => {
  // Value: protects=the links notice follows every way a design is put in place, not only File › Open: a taken-over
  // design with a gone file names it, and New Design (no links) clears it; fails_when=Take over opens silently or New
  // Design keeps the old design's notice; seam=openHandedOver and newDesign over the store; no_claim=the demo banner.
  it("names a taken-over design's missing file and clears on New Design", async () => {
    await connected();
    handleStore().set("c", handle(() => FIRST, { gone: "NotFoundError" }));
    setFileIO({ pick: async () => null, save: async () => null, confirm: () => true });
    await linkedImport("Base", FIRST, { file: "base.step", handle: "c" });
    const log = await useStore.getState().fetchLog();
    if (!log.ok) throw new Error(log.error.what);
    const project = { ...newProject(log.log), files: new Map(Object.entries(log.assets)) };
    await act(async () => void (await newDesign()));
    await until(() => useStore.getState().snapshot?.steps.length === 0, "the new design");
    expect(useLinks.getState().notice).toBeNull();
    expect(await openHandedOver(project, "Base (from demo)")).not.toBeNull();
    await until(() => useLinks.getState().notice !== null, "the notice");
    expect(useLinks.getState().notice).toBe("1 linked file missing: base.step");
    await act(async () => void (await newDesign()));
    await until(() => useLinks.getState().notice === null && useLinks.getState().links.length === 0, "the notice cleared");
  });
});

describe("pruning kept file handles", () => {
  const OTHER = "another-page";
  const rec = (tab: string, saved: boolean) => ({ handle: handle(() => FIRST), tab, saved });

  // Value: protects=rules 1 to 3 of src/ui/links.ts HandleRecord: a refused Insert STEP's handle goes at once; a Save
  // marks the handles its log names and they stay; the handles of a design dropped unsaved go when another is put in its
  // place; fails_when=handles pile up for refused or unsaved inserts, or one a saved file names is deleted;
  // seam=insertStep, saveDesign and newDesign over a stand-in store; no_claim=IndexedDB itself.
  it("drops a refused insert's handle, keeps saved ones and drops a dropped design's unsaved ones", async () => {
    await connected();
    const kept = handleStore();
    let saves = 0;
    setFileIO({ pick: async () => ({ name: "bracket.step", bytes: FIRST, handle: handle(() => FIRST) }), save: async (n) => (saves++, { name: n, handle: null }), confirm: () => true });
    const real = useStore.getState().mutate;
    useStore.setState({ mutate: async (call, intent) => (call.op === "execute" && call.id === "file.insert_step" ? { ok: false, error: { code: "Disabled", what: "file.insert_step: refused here", recovery: "none", sideEffects: "none", context: {} } } : real(call, intent)) });
    try {
      await insertStep();
    } finally {
      useStore.setState({ mutate: real });
    }
    expect(kept.size).toBe(0);
    await insertStep();
    const first = [...kept.keys()];
    expect(first.length).toBe(1);
    expect(await saveDesign()).toBe(true);
    expect(saves).toBe(1);
    expect(kept.get(first[0]!)).toMatchObject({ tab: TAB, saved: true });
    await insertStep();
    const second = [...kept.keys()].find((k) => k !== first[0])!;
    expect(kept.get(second)).toMatchObject({ saved: false });
    await act(async () => void (await newDesign()));
    await until(() => !kept.has(second), "the unsaved handle gone");
    expect(kept.has(first[0]!)).toBe(true);
  });

  // Value: protects=rule 4: another page's handle no save marked goes only when that page is gone and the opened log
  // does not name it; a live page's, a saved one, one the log names, a value kept before records, and everything of other
  // pages where the browser cannot tell which live, stay; fails_when=a handle another open tab still needs, or one a
  // saved file names, is deleted; seam=pruneLinkHandles over a stand-in store; no_claim=Web Locks.
  it("drops a gone page's unsaved handles the opened log does not name", async () => {
    let live: ReadonlySet<string> | null = new Set([TAB, "live-page"]);
    const kept = handleStore(() => live);
    kept.set("gone", rec(OTHER, false)).set("named", rec(OTHER, false)).set("saved", rec(OTHER, true)).set("live", rec("live-page", false)).set("bare", handle(() => FIRST));
    await pruneLinkHandles('{"entry":{"params":{"link":{"file":"a.step","handle":"named"}}}}');
    expect([...kept.keys()].sort()).toEqual(["bare", "live", "named", "saved"]);
    kept.set("gone", rec(OTHER, false));
    live = null;
    await pruneLinkHandles("");
    expect(kept.has("gone")).toBe(true);
  });
});

describe("an agent on the app's Agent access", () => {
  const tools = () => wrapTools(nuocadTools({ files: appLinkHandlers(), override: { file: APP_FILE_TOOL } }), withAppLinkStates);

  // Value: protects=agent parity: component.links answers the host's found, changed, state and reason from the handles the
  // page may read without asking, as the MCP server's do, and never prompts; fails_when=the agent sees no host fields, or
  // reading them opens a permission prompt; seam=the read tool over the app's tools and an agent session (toolContext);
  // no_claim=the MCP server's own reader (tests/link-update.test.ts).
  it("reads component.links with what the page finds of each file", async () => {
    const rt = await connected();
    const kept = handleStore();
    const asked = handle(() => SECOND, { permission: "prompt" });
    kept.set("a", handle(() => FIRST)).set("b", handle(() => SECOND)).set("c", handle(() => FIRST, { gone: "NotFoundError" })).set("d", asked);
    await linkedImport("Same", FIRST, { file: "same.step", handle: "a" });
    await linkedImport("Bracket", FIRST, { file: "bracket.step", handle: "b" });
    await linkedImport("Base", FIRST, { file: "base.step", handle: "c" });
    await linkedImport("Lid", FIRST, { file: "lid.step", handle: "d" });
    await linkedImport("Cover", FIRST, { file: "cover.step" });
    const ctx = toolContext(rt);
    try {
      const r = await callTool(tools(), "read", { id: "component.links" }, ctx);
      expect(r.isError).toBeFalsy();
      const links = (r.structured as { value: { links: Record<string, unknown>[] } }).value.links;
      const by = Object.fromEntries(links.map((l) => [l["name"], { found: l["found"], changed: l["changed"], state: l["state"] }]));
      expect(by).toEqual({
        Same: { found: true, changed: false, state: undefined },
        Bracket: { found: true, changed: true, state: undefined },
        Base: { found: false, changed: null, state: "missing" },
        Lid: { found: null, changed: null, state: "needs_permission" },
        Cover: { found: null, changed: null, state: "needs_permission" },
      });
      expect(links.find((l) => l["name"] === "Lid")!["reason"]).toContain("Update in File › Update Links…");
      expect(links.find((l) => l["name"] === "Cover")!["reason"]).toContain("Relink…");
      expect(asked.asked).toBe(0);
    } finally {
      ctx.dispose();
    }
  });

  // Value: protects=component.update_links from an agent reads the granted files, adds the changed copies and lands ONE
  // component.apply_link_update in the agent's session; a file that needs the person's permission is named in failed
  // with its step and the click that gives it, never prompted; the result has the MCP server's shape; fails_when=the
  // app refuses the command, prompts, or updates per file; seam=the file tool over an agent session; no_claim=matching.
  it("updates the granted files and names the ones that need the person's permission", async () => {
    const rt = await connected();
    const kept = handleStore();
    const asked = handle(() => SECOND, { permission: "prompt" });
    kept.set("b", handle(() => SECOND)).set("a", handle(() => FIRST)).set("d", asked);
    const bracket = await linkedImport("Bracket", FIRST, { file: "bracket.step", handle: "b" });
    await linkedImport("Same", FIRST, { file: "same.step", handle: "a" });
    const lid = await linkedImport("Lid", FIRST, { file: "lid.step", handle: "d" });
    const ctx = toolContext(rt);
    try {
      const r = await callTool(tools(), "file", { id: "component.update_links", params: {} }, ctx);
      expect(r.isError).toBeFalsy();
      const out = r.structured as { updated: unknown[]; unchanged: unknown[]; failed: { step: string; error: string }[]; warnings: string[]; report: { name: string }[]; revision: number };
      expect(out.updated).toEqual([{ component: bracket.component, name: "Bracket" }]);
      expect(out.unchanged).toEqual([expect.objectContaining({ name: "Same" })]);
      expect(out.failed).toEqual([{ component: lid.component, name: "Lid", step: lid.step, error: expect.stringContaining("the person's permission") }]);
      expect(out.warnings).toEqual([]);
      expect(out.report.map((x) => x.name)).toEqual(["Bracket"]);
      expect(typeof out.revision).toBe("number");
      expect(asked.asked).toBe(0);
      // The agent's session holds the design the person's view is pushed (not relayed by this test's transport).
      const after = await ctx.read("component.links", {});
      if (!after.ok) throw new Error(after.error.what);
      const paths = Object.fromEntries((after.value.value as { links: { step: string; path: string }[] }).links.map((l) => [l.step, l.path]));
      expect(paths[bracket.step]).not.toBe(bracket.asset);
      expect(paths[lid.step]).toBe(lid.asset);
    } finally {
      ctx.dispose();
    }
  });

  // Value: protects=component.relink from an agent is refused with a recovery the person can act on (a browser opens its
  // picker only on the person's click and reads no path), clipping long inputs per cad-api.md §3 and carrying
  // Unavailable's context fields (id, effects); fails_when=the app hides the command, leaks unclipped paths or omits
  // context fields, or changes the link; seam=the file tool; no_claim=none.
  it("refuses component.relink, naming the person's Relink… and clipping long paths", async () => {
    const rt = await connected();
    handleStore();
    const base = await linkedImport("Base", FIRST, { file: "base.step" });
    const ctx = toolContext(rt);
    const longPath = `/parts/${"a".repeat(350)}.step`;
    try {
      const r = await callTool(tools(), "file", { id: "component.relink", params: { component: "Base", path: longPath } }, ctx);
      expect(r.isError).toBe(true);
      const e = (r.structured as { error: { code: string; what: string; recovery: string; context: Record<string, unknown> } }).error;
      expect(e.code).toBe("Unavailable");
      expect(e.recovery).toContain("Relink… in File › Update Links…");
      expect(e.what).not.toContain(longPath);
      expect(e.what).toContain("… (");
      expect(e.context).toMatchObject({ id: "component.relink", effects: "file-io", component: "Base" });
      expect(String(e.context["path"])).not.toContain(longPath);
      expect(stepParams(base.step)["link"]).toEqual({ file: "base.step" });
    } finally {
      ctx.dispose();
    }
  });

  // Value: protects=nuocad://commands served with appLinkHandlers() lists the app's linked-file commands alongside
  // list_commands; fails_when=nuocadResources omits files and nuocad://commands hides component.update_links/relink;
  // seam=nuocadResources({ files: appLinkHandlers() }); no_claim=bridge transport.
  it("lists component.update_links and component.relink in nuocad://commands", async () => {
    const rt = await connected();
    const ctx = toolContext(rt);
    try {
      const res = nuocadResources({ files: appLinkHandlers() }).find((r) => r.uri === "nuocad://commands")!;
      const raw = await res.read("nuocad://commands", {}, ctx);
      const body = (typeof raw === "string" ? JSON.parse(raw) : (raw as { json: unknown }).json) as { commands: { id: string }[] };
      const ids = body.commands.map((c) => c.id);
      expect(ids).toContain("component.update_links");
      expect(ids).toContain("component.relink");
    } finally {
      ctx.dispose();
    }
  });
});
