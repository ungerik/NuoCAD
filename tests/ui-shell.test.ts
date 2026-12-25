// @vitest-environment happy-dom
// The Shell dialog (upstream dialogs.rs Kind::Shell at b01cd951) through the app's store over an in-process runtime:
// opening with faces or a body selected, what it sends, picking faces in the view while the shell is edited, and the
// timeline's item.

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { dialogOf } from "../src/runtime/demo-track.js";
import type { BodyView, OpCall } from "../src/runtime/protocol.js";
import { disabledReason, start } from "../src/ui/actions.js";
import { DialogDock } from "../src/ui/dialogs/Dialogs.js";
import { pickBody, pickedBodies } from "../src/ui/dialogs/bodyPicks.js";
import { picksFace, shelledBody } from "../src/ui/dialogs/facePicks.js";
import { newShellDialog, shellCall, shellFacePick, type ShellDialogState } from "../src/ui/dialogs/shellCalls.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { featureList } from "../src/ui/shell/features.js";
import { useStore } from "../src/ui/store.js";
import { dialogFields, eventShapeOk, type TrackEvent } from "../src/ui/track.js";
import { connected, mutated } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const snap = () => useStore.getState().snapshot!;
const dialog = (): ShellDialogState => {
  const d = useStore.getState().dialog;
  expect(d?.kind).toBe("shell");
  return d as ShellDialogState;
};
const body = (name = "Box"): BodyView => snap().bodies.find((b) => b.name === name)!;
const faceOf = (role: string, name = "Box"): number => {
  const k = body(name).faces.findIndex((f) => f.ref?.role === role);
  expect(k, `${role} of ${name}`).toBeGreaterThanOrEqual(0);
  return k;
};
const volume = (name = "Box") => snap().state.bodies.find((b) => b.name === name)!.measures.volume_mm3;
/** A click on face `role` of the body as the view shows it, into the open dialog. */
const click = (role: string): string | null => {
  const picked = shellFacePick(dialog(), snap(), body(), faceOf(role));
  if (typeof picked === "string") return picked;
  useStore.getState().patchDialog(picked);
  return null;
};
/** The roles of the faces lit in the view: those the dialog holds. */
const lit = () => body().faces.flatMap((f) => (dialog().faces.some((p) => picksFace(p, "Box", f.ref, shelledBody(dialog(), snap())?.maker)) ? [f.ref!.role] : [])).sort();

async function box(): Promise<string> {
  await connected();
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [60, 40] } }, "outline");
  await mutated({ op: "sketch.finish", params: {} }, "finish");
  return (await mutated({ op: "solid.extrude", params: { distance: 30, name: "Box" } }, "extrude")).feature;
}

describe("the Shell dialog", () => {
  it("opens with the selected faces, shells the body, and edits the step it made", async () => {
    await connected();
    expect(disabledReason("solid.shell")).toBe("no body to shell yet");
    const step = await box();
    expect(disabledReason("solid.shell")).toBeNull();
    useStore.getState().select({ kind: "face", body: "Box", index: faceOf("top") });
    await start("solid.shell");
    expect(dialog()).toMatchObject({ thickness: "2 mm", direction: "inside", tangentChain: true, body: null, faces: [{ body: "Box", ref: { step, role: "top" } }] });
    const call = shellCall(dialog()) as OpCall;
    expect(call).toEqual({ op: "execute", id: "solid.shell", params: { faces: [{ step, role: "top" }], thickness: 2, tangent_chain: true } });
    const made = await mutated(call, "hollow it");
    expect(volume()).toBeCloseTo(60 * 40 * 30 - 56 * 36 * 28, 6);
    expect(featureList(snap()).at(-1)).toMatchObject({ command: "solid.shell", icon: "shell", name: "Shell1" });

    // The view now names every face by the shell; the opened face is the rim, and is lit.
    await editFeature(made.feature);
    expect(dialog()).toMatchObject({ editing: made.feature, thickness: "2 mm", direction: "inside", tangentChain: true, faces: [{ body: "Box", ref: { step, role: "top" }, label: "top" }] });
    expect(lit()).toEqual(["top"]);
    // Another face goes in as the step before the shell names it; the rim comes out; an inner face is the shell's own.
    expect(click("side:l1")).toBeNull();
    expect(lit()).toEqual(["side:l1", "top"]);
    expect(click("top")).toBeNull();
    expect(click(`${made.feature}:inner(side:l3)`)).toContain("made by the shell being edited");
    expect(dialog().faces.map((f) => f.ref)).toEqual([{ step, role: "side:l1" }]);
    useStore.getState().patchDialog({ thickness: "3", direction: "both", tangentChain: false });
    await mutated(shellCall(dialog()) as OpCall, "open a side instead");
    // 1.5 mm to each side; the opened side at y = 0 stays where it is.
    expect(volume()).toBeCloseTo(63 * 41.5 * 33 - 57 * 38.5 * 27, 4);
    expect(snap().steps.find((s) => s.stepId === made.feature)!.params).toEqual({ faces: [{ step, role: "side:l1" }], thickness: 3, direction: "both" });
    await editFeature(made.feature);
    expect(dialog()).toMatchObject({ thickness: "3 mm", direction: "both", tangentChain: false });
  });

  it("hollows a body picked in the browser, and takes faces instead of it", async () => {
    const step = await box();
    useStore.getState().select({ kind: "body", body: "Box" });
    await start("solid.shell");
    expect(dialog()).toMatchObject({ body: "Box", faces: [] });
    expect(pickedBodies(dialog())).toEqual([{ kind: "body", body: "Box" }]);
    expect(pickBody("Box")).toBe(true);
    expect(shellCall(dialog())).toMatch(/^select faces to open/);
    pickBody("Box");
    const made = await mutated(shellCall(dialog()) as OpCall, "closed");
    expect(volume()).toBeCloseTo(60 * 40 * 30 - 56 * 36 * 26, 6);
    await editFeature(made.feature);
    expect(dialog()).toMatchObject({ body: "Box", faces: [], editing: made.feature });
    expect(click("top")).toBeNull();
    expect(dialog()).toMatchObject({ body: null, faces: [{ ref: { step, role: "top" } }] });
    await mutated(shellCall(dialog()) as OpCall, "open the top");
    expect(volume()).toBeCloseTo(60 * 40 * 30 - 56 * 36 * 28, 6);
    // And back to a closed one, under the name the body has now.
    await mutated({ op: "amend", stepId: step, params: { name: "Case" } }, "rename");
    await editFeature(made.feature);
    expect(dialog().faces).toMatchObject([{ body: "Case" }]);
    pickBody("Case");
    await mutated(shellCall(dialog()) as OpCall, "closed again");
    expect(volume("Case")).toBeCloseTo(60 * 40 * 30 - 56 * 36 * 26, 6);
  });

  it("edits a shell a later step changed, and refuses a face made since", async () => {
    const step = await box();
    const shell = (await mutated({ op: "execute", id: "solid.shell", params: { faces: [{ step, role: "top" }], thickness: 2 } }, "shell")).feature;
    const fillet = (await mutated({ op: "solid.fillet", params: { edges: [{ step, role: "side:l1|side:l2" }], radius: 5 } }, "round")).feature;
    await editFeature(shell);
    expect(lit()).toEqual(["top"]);
    expect(body().faces[faceOf("side:l3")]!.ref!.step).toBe(fillet);
    expect(click("side:l3")).toBeNull();
    expect(dialog().faces.map((f) => f.ref)).toEqual([{ step, role: "top" }, { step, role: "side:l3" }]);
    const round = body().faces.find((f) => f.ref?.role?.startsWith(fillet) || f.ref?.role?.startsWith("fillet"));
    expect(round).toBeDefined();
    expect(click(round!.ref!.role!)).toContain("made after the shell being edited");
  });

  it.each(["after", "before and after"])("edits a shell with a hole drilled %s it, whose body's id is then before the roles", async (when) => {
    const step = await box();
    const drill = (x: number, y: number) => mutated({ op: "execute", id: "solid.hole", params: { position: [x, 0, y], direction: [0, 1, 0], diameter: 4, depth: 40 } }, "a hole");
    const before = when === "after" ? step : (await drill(15, 15)).feature;
    const shell = (await mutated({ op: "execute", id: "solid.shell", params: { faces: [{ step, role: "top" }], thickness: 2 } }, "shell")).feature;
    const hole = (await drill(45, 15)).feature;
    await editFeature(shell);
    expect(lit()).toEqual([`${step}:top`]);
    expect(click(`${step}:side:l2`)).toBeNull();
    expect(dialog().faces.map((f) => f.ref)).toEqual([{ step, role: "top" }, { step: before, role: before === step ? "side:l2" : `${step}:side:l2` }]);
    await mutated(shellCall(dialog()) as OpCall, "open a side too");
    await editFeature(shell);
    expect(lit()).toEqual([`${step}:side:l2`, `${step}:top`]);
    expect(click(`${step}:top`)).toBeNull();
    expect(lit()).toEqual([`${step}:side:l2`]);
    expect(click(body().faces.find((f) => f.ref?.role?.includes(`${hole}:`))!.ref!.role!)).toContain("made after the shell being edited");
    expect(click(body().faces.find((f) => f.ref?.role?.startsWith(`${shell}:inner(`))!.ref!.role!)).toContain("made by the shell being edited");
  });

  it("names the faces of a copied body as its own step does, some with its id before the role and some not", async () => {
    const step = await box();
    await mutated({ op: "solid.fillet", params: { edges: [{ step, role: "side:l1|side:l2" }], radius: 5 } }, "round");
    const copy = (await mutated({ op: "execute", id: "solid.move", params: { bodies: ["Box"], translate: [0, 100, 0], copy: true, name: "Copy" } }, "a copy")).feature;
    const plain = (role: string) => role.replace(`${copy}:`, "");
    const of = (role: string) => body("Copy").faces.findIndex((f) => plain(f.ref?.role ?? "") === role);
    const top = body("Copy").faces[of("top")]!.ref!;
    const shell = (await mutated({ op: "execute", id: "solid.shell", params: { faces: [{ step: top.step, role: top.role }], thickness: 2 } }, "shell")).feature;
    await mutated({ op: "execute", id: "solid.hole", params: { position: [15, 100, 15], direction: [0, 1, 0], diameter: 4, depth: 10, targets: ["Copy"] } }, "a hole");
    await editFeature(shell);
    const picked = shellFacePick(dialog(), snap(), body("Copy"), of("side:l4"));
    expect(typeof picked).toBe("object");
    useStore.getState().patchDialog(picked as Partial<ShellDialogState>);
    await mutated(shellCall(dialog()) as OpCall, "open a side too");
    expect(snap().steps.find((s) => s.stepId === shell)!.params["faces"]).toHaveLength(2);
  });

  it("takes the rim round a pocket in the middle of a shell's rim for itself, though both have one centre", async () => {
    const step = await box();
    await mutated({ op: "execute", id: "solid.hole", params: { position: [30, 20, 30], diameter: 16, depth: 8, tip_angle: 180 } }, "a pocket");
    await mutated({ op: "execute", id: "solid.shell", params: { faces: [{ step, role: "top" }], thickness: 2 } }, "shell");
    const before = volume(), rims = body().faces.flatMap((f, k) => (/(^|:)top(#\d+)?$/.test(f.ref?.role ?? "") ? [k] : []));
    expect(new Set(rims.map((k) => body().faces[k]!.ref!.role)).size).toBe(2);
    // The cup round the pocket stands apart from the box: hollowed from its own rim, it loses what is 0.5 mm inside it.
    useStore.getState().select({ kind: "face", body: "Box", index: rims.find((k) => body().faces[k]!.ref!.role!.endsWith("#2"))! });
    await start("solid.shell");
    useStore.getState().patchDialog({ thickness: "0.5" });
    await mutated(shellCall(dialog()) as OpCall, "hollow the cup's wall");
    expect(before! - volume()!).toBeCloseTo(Math.PI * ((9.5 ** 2 - 8.5 ** 2) * 8.5 + 9.5 ** 2), 3);
  });

  it("shells on OK and closes, and stays open with the reason when the walls do not fit", async () => {
    await box();
    useStore.getState().select({ kind: "face", body: "Box", index: faceOf("top") });
    await act(() => start("solid.shell"));
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const until = async (done: () => boolean) => {
      for (let i = 0; i < 1000 && !done(); i++) await act(() => new Promise<void>((r) => setTimeout(r, 10)));
      expect(done()).toBe(true);
    };
    const press = () => act(() => host.querySelector<HTMLButtonElement>("button.ok")!.click());
    try {
      act(() => root.render(createElement(DialogDock)));
      expect([...host.querySelectorAll(".lbl")].map((x) => x.textContent)).toEqual(["Faces/Body", "Thickness", "Direction", "Tangent Chain"]);
      act(() => useStore.getState().patchDialog({ thickness: "25" }));
      await until(() => (host.textContent ?? "").includes("25 mm"));
      press();
      await until(() => !useStore.getState().busy);
      expect(dialog()).toMatchObject({ thickness: "25" });
      expect(snap().steps.at(-1)!.command).toBe("solid.extrude");

      act(() => useStore.getState().patchDialog({ thickness: "2" }));
      press();
      await until(() => useStore.getState().dialog === null && !useStore.getState().busy);
      expect(snap().steps.at(-1)).toMatchObject({ command: "solid.shell", params: { thickness: 2, tangent_chain: true } });
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it("says what a field needs, keeps an expression, and shows its card in a replay", () => {
    const d = newShellDialog({ faces: [{ body: "Box", index: 0, ref: { step: "E1", role: "top" }, label: "top" }] });
    expect(shellCall({ ...d, thickness: "0" })).toContain("Thickness must be a positive length");
    expect(shellCall({ ...d, thickness: "" })).toContain("Thickness must be a positive length");
    expect(shellCall({ ...d, thickness: "height / 15", direction: "outside", tangentChain: false })).toEqual({ op: "execute", id: "solid.shell", params: { faces: [{ step: "E1", role: "top" }], thickness: "height / 15", direction: "outside" } });
    const card = dialogOf({ op: "execute", id: "solid.shell", params: { faces: [{ step: "E1", role: "top" }], thickness: 2, tangent_chain: true } })!;
    expect(card).not.toHaveProperty("editing");
    expect(dialogFields(card)).toEqual([["Faces/Body", "top"], ["Thickness", "2 mm"], ["Direction", "Inside"], ["Tangent Chain", "yes"]]);
    expect(dialogFields(dialogOf({ op: "execute", id: "solid.shell", params: { body: "Box", thickness: 2 } })!)[0]).toEqual(["Faces/Body", "Box"]);
    // A replay keeps a card of this shape, and drops one it cannot draw.
    const kept = (dialog: unknown) => eventShapeOk({ rev: 1, t: 0, kind: "dialog", dialog } as unknown as TrackEvent);
    expect(kept(card)).toBe(true);
    expect(kept(d)).toBe(true);
    expect(kept({ ...card, direction: "sideways" })).toBe(false);
  });
});
