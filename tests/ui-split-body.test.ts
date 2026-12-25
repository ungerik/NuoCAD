// @vitest-environment happy-dom
// The Split Body dialog (upstream dialogs.rs Kind::Split, dialogs_dense.rs, dialogs_split_trim.rs at 0b976da3) through the
// app's store over an in-process runtime: what the selection fills, planes one and several, Cut with, a sketch curve, the
// piece to keep chosen in the preview, and Edit Feature.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { dialogOf } from "../src/runtime/demo-track.js";
import type { OpCall } from "../src/runtime/protocol.js";
import { disabledReason, start } from "../src/ui/actions.js";
import { DialogDock } from "../src/ui/dialogs/Dialogs.js";
import { pickBody, pickedBodies } from "../src/ui/dialogs/bodyPicks.js";
import { chosenPiece, knownPieces, newSplitBody, pieceIndex, splitBodyCall, withResult, type SplitBodyState } from "../src/ui/dialogs/splitCalls.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { useStore, type Sel } from "../src/ui/store.js";
import { dialogFields, eventShapeOk, type TrackEvent } from "../src/ui/track.js";
import { choosesPiece, splitAccepts, splitDialogClick, splitDialogHover, splitPick } from "../src/ui/viewport/splitPick.js";
import { useReference } from "../src/ui/sketch/reference.js";
import { projector } from "../src/ui/sketch/tools.js";
import { connected, mutated } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const snap = () => useStore.getState().snapshot!;
const dialog = (): SplitBodyState => {
  const d = useStore.getState().dialog;
  expect(d?.kind).toBe("splitBody");
  return d as SplitBodyState;
};
const patch = (p: Partial<SplitBodyState>) => useStore.getState().patchDialog(p);
const make = async (id: string, params: Record<string, unknown>) => (await mutated({ op: "execute", id, params }, id)).feature;
const names = () => snap().state.bodies.map((b) => b.name).sort();
const volume = (name: string) => snap().state.bodies.find((b) => b.name === name)!.measures.volume_mm3!;
const said = () => useStore.getState().messages.at(-1)?.text;
const faceOf = (body: string, normal: "top" | string): Sel => {
  const view = snap().bodies.find((b) => b.name === body)!, index = view.faces.findIndex((f) => f.ref?.role === normal);
  expect(index, `${normal} of ${body}: ${view.faces.map((f) => f.ref?.role).join(" ")}`).toBeGreaterThanOrEqual(0);
  return { kind: "face", body, index };
};
const click = (sel: Sel, add = false) => splitPick(dialog(), sel, add);
/** OK's call, landed. */
const ok = (d = dialog()) => mutated(splitBodyCall(d) as OpCall, "split");
const block = () => make("solid.box", { corner: [0, 0, 0], length: 40, width: 30, height: 20, name: "Block" });

let root: Root | null = null;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
});
/** The dialog drawn, with its previews answered. */
async function drawn(): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(DialogDock)));
  await settled();
  return host;
}
const settled = async () => {
  for (let i = 0; i < 12; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
};

describe("the Split Body dialog", () => {
  it("splits the design's one body by a plane, and edits the split", async () => {
    await connected();
    expect(disabledReason("solid.split_body")).toBe("there is no body to split");
    await block();
    expect(disabledReason("solid.split_body")).toBeNull();
    const plane = await make("construct.plane.offset", { base: "YZ", offset: 10 });
    await start("solid.split_body");
    expect(dialog()).toMatchObject({ body: "Block", tools: [], keepOne: false, cutWith: "extended", active: "tool" });
    expect(splitBodyCall(dialog())).toMatch(/^select the splitting tool/);
    expect(click({ kind: "cplane", step: plane })).toBe(true);
    expect(splitBodyCall(dialog())).toEqual({ op: "execute", id: "solid.split_body", params: { body: "Block", plane } });
    // A plain click takes another plane instead.
    click({ kind: "plane", name: "XZ" });
    expect(dialog().tools).toEqual([{ kind: "plane", value: "XZ", label: "XZ plane" }]);
    click({ kind: "cplane", step: plane });
    const split = (await ok()).feature;
    expect(names()).toEqual(["Block", "Block (1)"]);
    expect([volume("Block"), volume("Block (1)")].map(Math.round)).toEqual([18000, 6000]);

    await editFeature(split);
    expect(dialog()).toMatchObject({ editing: split, body: "Block", tools: [{ kind: "plane", value: plane, label: "Plane1" }] });
    // A second plane joins with Ctrl/Cmd: both cut.
    const across = await make("construct.plane.offset", { base: "XZ", offset: 15 });
    void across;
    await editFeature(split);
    click({ kind: "plane", name: "XY" }, true);
    expect(splitBodyCall(dialog())).toMatchObject({ op: "amend", stepId: split, params: { plane: null, trim_planes: [plane, "XY"], trim_piece: null } });
    // With several there, a plain click adds a plane or takes it out again.
    click({ kind: "plane", name: "XY" });
    expect(dialog().tools).toHaveLength(1);
  });

  it("fills its inputs with the selection: a body, and planes, a face or another body to cut it", async () => {
    await connected();
    await block();
    await make("solid.box", { corner: [10, 10, -5], length: 5, width: 5, height: 30, name: "Post" });
    const s = useStore.getState();
    await start("solid.split_body");
    expect(dialog()).toMatchObject({ body: null, active: "body" });
    s.openDialog(null);
    const open = async (...sel: Sel[]) => {
      s.openDialog(null);
      sel.forEach((x) => s.select(x, "toggle"));
      await start("solid.split_body");
      return dialog();
    };
    expect(await open({ kind: "body", body: "Block" }, { kind: "body", body: "Post" })).toMatchObject({ body: "Block", tools: [{ kind: "body", body: "Post" }], bodies: [] });
    expect(await open({ kind: "body", body: "Block" }, { kind: "plane", name: "XY" }, { kind: "plane", name: "YZ" })).toMatchObject({ body: "Block", tools: [{ value: "XY" }, { value: "YZ" }] });
    const side = snap().bodies.find((b) => b.name === "Post")!.faces[0]!.ref!.role!;
    expect(await open({ kind: "body", body: "Block" }, faceOf("Post", side))).toMatchObject({ body: "Block", tools: [{ kind: "face", flat: true, body: "Post", ref: { role: side } }] });
  });

  it("cuts with a whole body, picked by itself or by a face, and with the faces picked", async () => {
    await connected();
    await block();
    const post = await make("solid.box", { corner: [10, 10, -5], length: 5, width: 5, height: 30, name: "Post" });
    await make("solid.box", { corner: [25, 10, -5], length: 5, width: 5, height: 30, name: "Peg" });
    useStore.getState().openDialog(newSplitBody());
    expect(splitAccepts(dialog())).toEqual(["body"]);
    expect(pickBody("Block")).toBe(true);
    expect(dialog()).toMatchObject({ body: "Block", active: "tool" });
    pickBody("Block");
    expect(said()).toBe("The body to split cannot be its own splitting tool.");
    expect(dialog().tools).toEqual([]);
    pickBody("Post");
    expect(splitBodyCall(dialog())).toEqual({ op: "execute", id: "solid.split_body", params: { body: "Block", tool: { body: "Post" } } });
    patch({ active: "more" });
    pickBody("Peg");
    expect(splitBodyCall(dialog())).toMatchObject({ params: { tool: { body: "Post" }, tool_bodies: ["Peg"] } });
    expect(pickedBodies(dialog()).map((x) => (x as { body: string }).body)).toEqual(["Block", "Post", "Peg"]);

    // A face: its plane, the faces as they are, or its whole body.
    const [a, b] = snap().bodies.find((v) => v.name === "Post")!.faces.map((f) => f.ref!.role!);
    patch({ active: "tool" });
    click(faceOf("Post", a!));
    expect(dialog().bodies).toEqual([]);
    expect(splitBodyCall(dialog())).toMatchObject({ params: { tool: { step: post, role: a }, tool_plane: true } });
    patch({ cutWith: "faces", active: "more" });
    expect(splitAccepts(dialog())).toEqual(["face"]);
    click(faceOf("Peg", a!));
    expect(said()).toBe("Split Body: pick the other tool faces on the splitting tool's body");
    click(faceOf("Post", b!));
    expect(splitBodyCall(dialog())).toEqual({ op: "execute", id: "solid.split_body", params: { body: "Block", tool: { step: post, role: a }, tool_sheet: "faces", tool_faces: [{ step: post, role: b }] } });
    patch({ cutWith: "body" });
    pickBody("Peg");
    const split = (await ok()).feature;
    expect(names()).toEqual(["Block", "Block (1)", "Block (2)", "Peg", "Post"]);

    // The edit names the bodies as they are called now.
    await mutated({ op: "amend", stepId: post, params: { name: "Pin" } }, "rename");
    await editFeature(split);
    expect(dialog()).toMatchObject({ body: "Block", tools: [{ kind: "body", body: "Pin", label: "Pin" }], bodies: ["Peg"] });
    patch({ bodies: [] });
    await ok();
    // The plug of the pin stays the body it was.
    expect(names()).toEqual(["Block", "Block (2)", "Peg", "Pin"]);
    // A face the split made is no tool of it.
    await editFeature(split);
    click(faceOf("Block", snap().bodies.find((v) => v.name === "Block")!.faces[0]!.ref!.role!));
    expect(said()).toContain("made by the split being edited");
  });

  it("takes a curve of a finished sketch, lit under the pointer, and keeps an edited split's chain", async () => {
    await connected();
    await block();
    const sketch = (await mutated({ op: "sketch.create", params: { plane: "XY", name: "Cut" } }, "sketch")).feature;
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[5, 5], [5, 12], [12, 12]] } }, "lines");
    await mutated({ op: "sketch.finish", params: {} }, "finish");
    const sk = snap().sketches[0]!, [l1, l2] = sk.curves.map((c) => c.id);
    await start("solid.split_body");
    const at = projector(sk)([5, 8])!;
    expect(splitDialogHover(at.x, at.y)).toBe(true);
    expect(useReference.getState().hover?.label).toContain("Cut");
    expect(splitDialogClick(at.x, at.y, false, () => null)).toBe(true);
    expect(splitBodyCall(dialog())).toEqual({ op: "execute", id: "solid.split_body", params: { body: "Block", sketch, line: l1 } });
    await ok();
    expect([volume("Block"), volume("Block (1)")].map(Math.round).sort((a, b) => a - b)).toEqual([3000, 21000]);
    const step = snap().steps.find((x) => x.command === "solid.split_body")!.stepId;
    await mutated({ op: "amend", stepId: step, params: { line: null, curves: [l1, l2] } }, "a chain");
    await editFeature(step);
    expect(dialog().tools).toMatchObject([{ kind: "curve", sketch, curve: l1, curves: [l1, l2] }]);
    expect(splitBodyCall(dialog())).toMatchObject({ params: { sketch, curves: [l1, l2], line: null } });
  });

  it("keeps the one piece clicked in the preview, or chosen in the list", async () => {
    await connected();
    await block();
    const across = await make("construct.plane.offset", { base: "YZ", offset: 10 });
    const up = await make("construct.plane.offset", { base: "XZ", offset: 12 });
    await start("solid.split_body");
    patch(withResult(dialog(), true));
    click({ kind: "cplane", step: across });
    click({ kind: "cplane", step: up });
    const host = await drawn();
    expect(host.textContent).toContain("SPLIT BODY");
    expect(host.textContent).toContain("Trimming Planes");
    // Every piece is previewed, none kept yet: OK waits, and says what for.
    const list = knownPieces(dialog())!;
    expect(list).toHaveLength(4);
    expect(host.textContent).toContain("select the piece to keep");
    expect(host.querySelector<HTMLButtonElement>("button.ok")!.disabled).toBe(true);
    expect(choosesPiece(dialog())).toBe(true);
    expect(splitAccepts(dialog())).toContain("body");
    const wanted = list.findIndex((p) => p.at![0] < 10 && p.at![1] > 12);
    await act(async () => void click({ kind: "body", body: list[wanted]!.name }));
    await settled();
    expect(pieceIndex(list, chosenPiece(dialog()))).toBe(wanted);
    expect(choosesPiece(dialog())).toBe(false);
    expect(useStore.getState().preview!.snapshot.bodies).toHaveLength(1);
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Piece to Keep"]')!.value).toBe(String(wanted));
    const button = host.querySelector<HTMLButtonElement>("button.ok")!;
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    await settled();
    expect(useStore.getState().dialog).toBeNull();
    expect(names()).toEqual(["Block"]);

    // An edit opens on the piece kept; another plane asks again.
    const step = snap().steps.at(-1)!;
    expect(step.params).toMatchObject({ trim_planes: [across, up], trim_piece: { sides: list[wanted]!.sides } });
    await editFeature(step.stepId);
    expect(chosenPiece(dialog())).toEqual({ sides: list[wanted]!.sides });
    await settled();
    expect(knownPieces(dialog())).toHaveLength(4);
    expect(useStore.getState().preview!.snapshot.bodies).toHaveLength(1);
    click({ kind: "cplane", step: up });
    expect(chosenPiece(dialog())).toBeNull();
    click({ kind: "cplane", step: up });
    expect(chosenPiece(dialog())).not.toBeNull();
    // Every piece again, each a body.
    patch(withResult(dialog(), false));
    await ok();
    expect(names()).toHaveLength(4);
  });

  it("is a card of a recording, with its fields", () => {
    const card = dialogOf({ op: "execute", id: "solid.split_body", params: { body: "Block", tool: { step: "s1", role: "top" }, tool_plane: true } })!;
    expect(dialogFields(card)).toEqual([["Result", "Keep All Pieces"], ["Body to split", "Block"], ["Splitting tool", "face top"], ["Cut with", "Face, extended"]]);
    expect(eventShapeOk({ rev: 1, t: 0, kind: "dialog", dialog: card } as TrackEvent)).toBe(true);
    expect(eventShapeOk({ rev: 1, t: 0, kind: "dialog", dialog: { ...card, tools: "all" } } as unknown as TrackEvent)).toBe(false);
  });
});
