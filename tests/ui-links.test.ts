// @vitest-environment happy-dom
// Linked STEP files in the app (step A3a, src/ui/links.ts; decisions 56 and 57 and "In the browser" of
// docs/plans/2026-11-18-extensions-mesh-assemblies.md): Insert STEP keeps the file's handle under a link id; the badges
// (Linked, Changed, Missing, Unchecked) read only files the browser lets the page read without asking; Update Links
// asks for permission, adds the changed copies and makes one component.apply_link_update; Relink and Break Link; the
// notice on open. The browser's file handles and their store are stand-ins (setFileIO, setLinkHandles).

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops";
import { setFileIO } from "../src/ui/file";
import { breakLink, linkNotice, linkStates, noticeLinksOnOpen, openUpdateLinks, refreshLinks, relinkLink, setLinkHandles, updateLinks, useLinks, type LinkHandle, type LinkView } from "../src/ui/links";
import { insertStep } from "../src/ui/stepFile";
import { Browser } from "../src/ui/shell/Browser";
import { DialogDock } from "../src/ui/dialogs/Dialogs";
import { useStore } from "../src/ui/store";
import { box, kernel, must, solver } from "./support";
import { connected, mutated } from "./ui-support";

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
function stepOf(build: (ops: PilotCadOps) => void): Uint8Array {
  const src = new PilotCadOps(kernel, solver, { now: () => Date.UTC(2026, 11, 20, 9, 48, 18) });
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

/** A stand-in for the IndexedDB store of handles. */
function handleStore(): Map<string, unknown> {
  const map = new Map<string, unknown>();
  setLinkHandles({ put: async (id, h) => void map.set(id, h), get: async (id) => map.get(id) });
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
    expect(kept.get(link.handle)).toBe(h);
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
    expect(out.failed).toEqual([{ component: base.component, name: "Base", error: expect.stringMatching(/^keeps its bodies: base\.step: the file is gone/u) }]);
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
    expect(kept.get(link.handle)).toBe(moved);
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
