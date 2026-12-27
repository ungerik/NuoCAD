// @vitest-environment happy-dom
// Section Analysis in the app (src/ui/section/): the dialog's plane, preview and Save, Edit from what was left or from the
// cut's geometry, the rings and arrows, the browser's Analysis folder, the status item, the saved sections in the dialog,
// and what a click meets when the model is cut. The values are upstream's own (crates/ui-egui/src/section_browser_tests.rs
// and viewport_status.rs at 0b976da3bc2406ccde5b057f049805e1a13a8ab6, MIT OR Apache-2.0, taken under MIT). The commands
// themselves are in tests/section.test.ts, the drawing in tests/section-view.test.ts.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import * as THREE from "three";
import { dot, sub } from "../src/geom/vec3.js";
import type { Vec3 } from "../src/kernel/types.js";
import type { SectionPlane } from "../src/ops/section.js";
import { start } from "../src/ui/actions.js";
import { DialogDock, SketchPalette } from "../src/ui/dialogs/Dialogs.js";
import { analysisItems, applySection, deleteSaved, editOnCard, editSavedSection, editSectionPlane, planeItems, renameSection, savedItems, sectionCutItems, sectionViewItem, showAnalysis, showSavedSection, startSection } from "../src/ui/section/actions.js";
import { analysisRows } from "../src/ui/section/analysisRows.js";
import { isSectionDialog, newSectionDialog, originBase, PICK_A_PLANE, ringDrag, sectionArrow, sectionCentre, sectionDialogCall, sectionPreview, sectionRings, sectionSquares, stickyAngle, thicknessOf, type SectionDialogState } from "../src/ui/section/dialog.js";
import { sectionSetting } from "../src/ui/section/card.js";
import { pickSectionBase, rememberPlace } from "../src/ui/section/picks.js";
import { SectionStatus } from "../src/ui/section/SectionStatus.js";
import { cutDesign, shownSection } from "../src/ui/section/shown.js";
import { useStore, type Sel } from "../src/ui/store.js";
import { eventShapeOk, logIdOf, TrackRecorder } from "../src/ui/track.js";
import { installKeys } from "../src/ui/keys.js";
import { Browser } from "../src/ui/shell/Browser.js";
import { cornerMarkForPicture, edgeMarkForPicture } from "../src/ui/viewport/AgentMarks.js";
import { camera } from "../src/ui/viewport/camera.js";
import { canvasAt } from "../src/ui/viewport/canvasPick.js";
import { cutFaceItems } from "../src/ui/planeActions.js";
import { pickAt, sectionPlaneAt, type PickInput } from "../src/ui/viewport/pick.js";
import { modelKinds } from "../src/ui/viewport/selectMode.js";
import { syncCamera, toScreen } from "../src/ui/viewport/view.js";
import { sectionedScene } from "../src/view/section.js";
import type { CadRuntime } from "../src/runtime/runtime.js";
import { tabViewEndpoint } from "../src/ui/agent/view.js";
import { connected, mutated } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const state = () => useStore.getState();
const design = () => state().snapshot!.state;
const planes = (): readonly SectionPlane[] => design().section?.planes ?? [];
const names = () => (design().savedSections ?? []).map((x) => x.name);
const run = (id: string, params: Record<string, unknown>) => mutated({ op: "execute", id, params }, id);
const plane = (name: "XY" | "XZ" | "YZ"): Sel => ({ kind: "plane", name });

function dialog(): SectionDialogState {
  const d = state().dialog;
  if (!isSectionDialog(d)) throw new Error(`not the section dialog: ${JSON.stringify(d)}`);
  return d;
}
/** The saved section the open dialog keeps its plane as, by its name now. */
const goesTo = () => design().savedSections?.find((x) => x.step === dialog().saved)?.name ?? null;
/** The plane the open dialog places, as the view cuts by it. */
const preview = () => sectionPreview(dialog(), design().section);

/** Save, as the dialog's button does. */
async function save(): Promise<void> {
  const d = dialog(), call = sectionDialogCall(d, design().savedSections ?? [], design().section);
  if (typeof call === "string") throw new Error(call);
  await applySection(d, call);
}

/** A 40 × 30 × 20 mm box with a corner at the origin, and Section Analysis started on `on`. */
async function boxed(on?: Sel): Promise<CadRuntime> {
  const rt = await connected();
  await run("solid.box", { length: 40, width: 30, height: 20, corner: [0, 0, 0], name: "Box" });
  if (!on) return rt;
  state().select(on);
  startSection();
  return rt;
}

function show(what: () => ReturnType<typeof createElement> | null): void {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(what)));
}
const button = (label: string) => {
  const b = [...host.querySelectorAll("button")].find((x) => x.textContent === label || x.getAttribute("aria-label") === label);
  if (!b) throw new Error(`no button ${label} in ${[...host.querySelectorAll("button")].map((x) => x.textContent).join(" | ")}`);
  return b;
};
/** Clicks, and waits for the commands the click runs. */
const click = (label: string) =>
  act(async () => {
    button(label).click();
    for (let i = 0; i < 200 && (i < 2 || state().busy); i++) await new Promise((r) => setTimeout(r, 5));
  });

describe("the Section Analysis dialog", () => {
  it("moves the cut against the plane's normal, shows it before Save, and Done leaves the section as it was", async () => {
    await boxed(plane("XY"));
    expect(dialog()).toMatchObject({ base: { label: "XY plane" }, distance: "0 mm", keep: "this", hatch: true, editing: null });
    expect(state().selection).toEqual([]);
    state().patchDialog({ distance: "-12 mm" });
    expect(preview().plane).toMatchObject({ origin: [0, 0, 12], normal: [0, 0, 1] });
    expect(shownSection(state())?.planes).toHaveLength(1);
    state().cancelDialog();
    expect([planes(), names(), shownSection(state())]).toEqual([[], [], null]);
  });

  it("asks for a plane first", async () => {
    await boxed();
    startSection();
    expect(dialog().base).toBeNull();
    expect(sectionDialogCall(dialog(), [])).toBe(PICK_A_PLANE);
  });

  it("turns the plane about its own x, then about its y as X Angle left it, the distance along the turned normal", async () => {
    await boxed(plane("XZ"));
    state().patchDialog({ distance: "5 mm", xAngle: "30 deg", yAngle: "30 deg" });
    await save();
    const [cut] = planes();
    [0.5, 0.75, Math.sqrt(0.75) / 2].forEach((v, k) => expect(cut!.normal[k]).toBeCloseTo(v, 9));
    expect(dot(cut!.normal, cut!.origin)).toBeCloseTo(-5, 9);
  });

  it("keeps each plane it saves as the next saved section and stays open, unturned, for another", async () => {
    await boxed(plane("XZ"));
    state().patchDialog({ xAngle: "20 deg", yAngle: "10 deg" });
    await save();
    expect(dialog()).toMatchObject({ base: null, distance: "0 mm", xAngle: "0 deg", yAngle: "0 deg", editing: null });
    pickSectionBase(plane("YZ"));
    await save();
    expect([names(), planes().length]).toEqual([["Section 1", "Section 2"], 2]);
    expect(design().savedSections!.map((x) => x.planes.length)).toEqual([1, 1]);
  });

  it("joins the planes on show with their hatch, and shows them all while it is open", async () => {
    await boxed();
    await run("inspect.section", { plane: { origin: [0, 15, 0], normal: [0, -1, 0] }, hatch: false });
    state().select({ kind: "face", body: "Box", index: state().snapshot!.bodies[0]!.faces.findIndex((f) => f.flat && f.flat.normal[0] > 0.9) });
    startSection();
    expect(dialog()).toMatchObject({ hatch: false, keep: "this" });
    state().patchDialog({ distance: "20 mm" });
    expect(preview().state).toMatchObject({ hatch: false, planes: [{ normal: [0, -1, 0] }, { origin: [20, expect.anything(), expect.anything()], normal: [1, 0, 0] }] });
    await save();
    expect(planes().map((c) => c.normal)).toEqual([[0, -1, 0], [1, 0, 0]]);
    expect(design().section!.hatch).toBe(false);
  });

  it("keeps a slice of the thickness typed and opens on it as one", async () => {
    await boxed(plane("XZ"));
    state().patchDialog({ keep: "slice", thickness: "-1 mm" });
    expect(sectionDialogCall(dialog(), [])).toBe("Thickness must be 0 or more");
    state().patchDialog({ thickness: "3 mm" });
    await save();
    expect(planes()[0]!.slice).toBe(3);
    editSectionPlane(1);
    expect(dialog()).toMatchObject({ keep: "slice", thickness: "3 mm" });
  });

  it("sends an expression as it was typed, and cuts where the design's parameters put it", async () => {
    await boxed(plane("XY"));
    await run("parameters.add", { name: "depth", expression: "8 mm" });
    show(DialogDock);
    await act(async () => {
      state().patchDialog({ distance: "-depth / 2" });
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(preview().plane?.origin).toEqual([0, 0, 4]);
    expect(sectionDialogCall(dialog(), [])).toMatchObject({ params: { offset: "-depth / 2" } });
    await act(async () => {
      state().patchDialog({ distance: "nothing" });
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(state().dialogError).toMatch(/^Distance must be a length/);
    expect(button("Save").disabled).toBe(true);
  });

  it("takes a construction plane where it lies and says that the cut stays there; a curved face is refused", async () => {
    await boxed();
    await run("construct.plane.offset", { base: "XY", offset: 7, name: "Shelf" });
    await run("solid.cylinder", { radius: 5, height: 10, base: [80, 0, 0], name: "Rod" });
    startSection();
    show(DialogDock);
    act(() => pickSectionBase({ kind: "cplane", step: state().snapshot!.planes![0]!.id }));
    expect(preview().plane).toMatchObject({ origin: [0, 0, 7], normal: [0, 0, 1] });
    expect(host.textContent).toContain("Shelf");
    expect(host.textContent).toContain("Editing or deleting the construction plane leaves this cut where it is.");
    const rod = state().snapshot!.bodies.find((b) => b.name === "Rod")!;
    act(() => pickSectionBase({ kind: "face", body: "Rod", index: rod.faces.findIndex((f) => f.curved) }));
    expect(state().status).toMatchObject({ error: true, text: expect.stringContaining("this face is not flat") });
    expect(dialog().base!.label).toBe("Shelf");
  });
});

describe("Edit Section Analysis", () => {
  it("goes on from the fields as they were left, angles and all, and moves that plane alone", async () => {
    await boxed(plane("YZ"));
    state().patchDialog({ distance: "-6 mm", xAngle: "20 deg", yAngle: "-10 deg" });
    await save();
    state().cancelDialog();
    await run("inspect.section", { plane: "XZ", at: 9, add: true });
    editSectionPlane(1);
    expect(dialog()).toMatchObject({ base: { name: "YZ" }, distance: "-6 mm", xAngle: "20 deg", yAngle: "-10 deg", editing: 1 });
    expect(goesTo()).toBe("Section 1");
    const [first, second] = planes();
    expect(preview().state.planes).toEqual([first, second]);
    state().patchDialog({ xAngle: "0 deg", yAngle: "0 deg", distance: "-30 mm" });
    await save();
    expect(state().dialog).toBeNull();
    expect(planes()).toEqual([expect.objectContaining({ id: 1, origin: [30, 0, 0], normal: [1, 0, 0] }), second]);
    expect(names()).toEqual(["Section 1"]);
  });

  // The three cuts upstream reopens (editing_programmatic_sections_…, a_section_reopened_from_its_geometry_…).
  it.each([
    { plane: "XY", at: -25.4, flip: true, hatch: false },
    { plane: { origin: [7, -12, 4], normal: [-3, -4, 0] }, offset: 5, hatch: false },
    { plane: { origin: [7, -12, 4], normal: [0, 0, -1] }, offset: -5, flip: true },
    { plane: "XY", at: 10 / 3, slice: 2 / 3 },
  ])("opens on the cut an agent made, where it stands, with its arrow on it: %j", async (params) => {
    await boxed();
    await run("inspect.section", params);
    const [cut] = planes(), hatch = design().section!.hatch;
    editSectionPlane();
    const now = preview();
    [0, 1, 2].forEach((k) => (expect(now.plane!.origin[k]).toBeCloseTo(cut!.origin[k]!, 9), expect(now.plane!.normal[k]).toBeCloseTo(cut!.normal[k]!, 9)));
    expect(now.plane!.slice ?? 0).toBeCloseTo(cut!.slice ?? 0, 9);
    expect(now.state.hatch).toBe(hatch);
    const centre = sectionCentre(dialog(), now.plane, [3, 4, 5])!, arrow = sectionArrow(dialog(), centre)!;
    const tip = arrow.base.map((v, k) => v + arrow.n[k]! * arrow.length) as unknown as Vec3;
    tip.forEach((v, k) => expect(v).toBeCloseTo(centre[k]!, 9));
    expect(dot(sub(tip, cut!.origin), cut!.normal)).toBeCloseTo(0, 9);
    state().patchDialog({ distance: "30 mm" });
    await save();
    expect(planes()[0]!.origin).not.toEqual(cut!.origin);
    cut!.normal.forEach((v, k) => expect(planes()[0]!.normal[k]).toBeCloseTo(v, 9));
  });

  it("on one of two saved sections with the same cut saves that one", async () => {
    await boxed();
    await run("inspect.section", { plane: "XY", at: 10, save: "A" });
    await run("inspect.section.save", { name: "B", plane: 1 });
    await editSavedSection("B");
    expect(dialog()).toMatchObject({ editing: 1 });
    expect(goesTo()).toBe("B");
    state().patchDialog({ distance: "-4 mm" });
    await save();
    expect(design().savedSections!.map((x) => [x.name, x.planes[0]!.origin[2]])).toEqual([["A", 10], ["B", 4]]);
  });

  it("on a saved section that is not on show opens on the plane it keeps and shows it again", async () => {
    await boxed();
    await run("inspect.section", { plane: "XY", at: 10, save: "A" });
    await run("inspect.section", { clear: true });
    await editSavedSection("A");
    expect(dialog()).toMatchObject({ editing: null, distance: "-10 mm" });
    expect(goesTo()).toBe("A");
    await save();
    expect([planes().map((c) => c.origin[2]), names()]).toEqual([[10], ["A"]]);
  });
});

describe("a saved section of several planes", () => {
  /** "Quarter": XZ at 15 and YZ at 20, on show. */
  const quarter = async () => {
    await boxed();
    await run("inspect.section", { plane: "XZ", at: 15 });
    await run("inspect.section", { plane: "YZ", at: 20, add: true });
    await run("inspect.section.save", { name: "Quarter" });
  };
  const kept = () => design().savedSections!.map((x) => [x.name, ...x.planes.map((c) => Math.max(...c.origin))]);

  it("keeps the others when the dialog or the card moves one", async () => {
    await quarter();
    await editSavedSection("Quarter");
    state().patchDialog({ distance: "-12 mm" });
    await save();
    expect(kept()).toEqual([["Quarter", 12, 20]]);
    await editOnCard(1, { distance: 10 });
    expect([kept(), planes().length]).toEqual([[["Quarter", 10, 20]], 2]);
  });

  it("is shown before one of its planes is edited, so that Save keeps the others", async () => {
    await quarter();
    await run("inspect.section", { clear: true });
    await editSavedSection("Quarter");
    expect([planes().length, goesTo(), dialog().editing]).toEqual([2, "Quarter", 1]);
    state().patchDialog({ distance: "-12 mm" });
    await save();
    expect(kept()).toEqual([["Quarter", 12, 20]]);
  });

  it("is the one the card changes, not a saved section that shares its first plane", async () => {
    await boxed();
    await run("inspect.section", { plane: "XZ", at: 15, save: "Along the axis" });
    await run("inspect.section", { plane: "YZ", at: 20, save: "From the side" });
    await run("inspect.section", { plane: "XZ", at: 15 });
    await run("inspect.section", { plane: "YZ", at: 20, add: true });
    await run("inspect.section.save", { name: "Quarter" });
    await editOnCard(1, { distance: 10 });
    expect(kept()).toEqual([["Along the axis", 15], ["From the side", 20], ["Quarter", 10, 20]]);
    await editSectionPlane(2);
    expect(goesTo()).toBe("Quarter");
  });

  it("is not saved from the dialog once another section took its place on show", async () => {
    await quarter();
    await editSavedSection("Quarter");
    await run("inspect.section", { plane: "XY", at: 5 });
    await expect(save()).rejects.toThrow("`Quarter` is not on show as it was");
    expect(kept()).toEqual([["Quarter", 15, 20]]);
    // Picked in the list, it is on show again and Save goes on.
    await editSavedSection("Quarter");
    state().patchDialog({ distance: "-12 mm" });
    await save();
    expect(kept()).toEqual([["Quarter", 12, 20]]);
  });

  it("is not saved from the dialog either once a deleted section took the plane off the view", async () => {
    await quarter();
    await run("inspect.section.save", { name: "Along", plane: 1 });
    await editSavedSection("Quarter");
    show(DialogDock);
    await act(async () => deleteSaved("Along"));
    expect(state().dialogError).toContain("`Quarter` is not on show as it was");
    await expect(save()).rejects.toThrow("`Quarter` is not on show as it was");
    expect(kept()).toEqual([["Quarter", 15, 20]]);
  });

  it("keeps its planes under the name an agent gives it while the dialog is open", async () => {
    await quarter();
    await editSavedSection("Quarter");
    await run("inspect.section.rename", { section: "Quarter", name: "Agent" });
    state().patchDialog({ distance: "-12 mm" });
    await save();
    expect(kept()).toEqual([["Agent", 12, 20]]);
  });

  it("hides and comes back as one step of Undo", async () => {
    await quarter();
    await showSavedSection(design().savedSections![0]!, false);
    expect(planes()).toEqual([]);
    await mutated({ op: "undo" }, "undo");
    expect(planes()).toHaveLength(2);
  });
});

describe("the handles", () => {
  it("a ring turns the plane about the rings' centre, held at every 5 degrees", async () => {
    await boxed(plane("XY"));
    state().patchDialog({ distance: "10 mm", pivot: [5, 8, -10] });
    const centre = sectionCentre(dialog(), preview().plane, [0, 0, 0])!;
    expect(centre).toEqual([5, 8, -10]);
    state().patchDialog(ringDrag(dialog(), [0, 0], 0, 29.4, false, centre));
    expect(dialog().xAngle).toBe("30 deg");
    const { plane: cut } = preview();
    expect(dot(cut!.normal, sub(centre, cut!.origin))).toBeCloseTo(0, 3);
    expect(ringDrag(dialog(), [0, 0], 1, 29.4, true, centre).yAngle).toBe("29.4 deg");
    expect([stickyAngle(44.2), stickyAngle(43.9), stickyAngle(-91)]).toEqual([45, 43.9, -90]);
    // X Angle turns about the plane's own x; Y Angle's ring stands where X Angle turned it.
    const [x, y] = sectionRings(dialog(), 30);
    expect(x).toEqual([1, 0, 0]);
    [0, Math.cos(Math.PI / 6), 0.5].forEach((v, k) => expect(y[k]).toBeCloseTo(v, 12));
  });

  it("a slice's arrow writes the whole thickness, and both its walls are drawn", async () => {
    expect([thicknessOf(1.6, 1, false), thicknessOf(1.6, 1, true), thicknessOf(0, 1, false)]).toEqual(["3 mm", "3.2 mm", "0 mm"]);
    const at = (slice?: number) => sectionSquares({ id: 1, origin: [0, 0, 5], normal: [0, 0, 1], hidden: false, ...(slice !== undefined ? { slice } : {}) }, [1, 2, 5], 4).map((q) => q[0]![2]);
    expect([at(), at(4)]).toEqual([[5], [7, 3]]);
  });
});

describe("the status item", () => {
  it("says where the first plane cuts and how it is turned", () => {
    const setting = (origin: Vec3, normal: Vec3) => sectionSetting({ origin, normal });
    expect(setting([0, 0, 4], [0, 0, 1])).toBe("Z · 4.0 mm");
    expect(setting([0, 0, 4], [0, 0, -1])).toBe("Z · 4.0 mm");
    expect(setting([-25.4, 3, 3], [1, 0, 0])).toBe("X · -25.4 mm");
    const c = Math.cos(Math.PI / 9), s = Math.sin(Math.PI / 9);
    expect(setting([0, 0, 0], [0, -s, c])).toMatch(/^Z · 0\.0 mm · 20° \/ 0°$/);
  });

  it("opens the dialog on the plane it names from its card; × hides every plane, and the folder's eye brings them back", async () => {
    await boxed();
    await run("inspect.section", { plane: "XY", at: 4 });
    await run("inspect.section", { plane: "YZ", at: 2, add: true });
    show(SectionStatus);
    expect(host.textContent).toContain("Section Z · 4.0 mm");
    await click("Hide the section view");
    expect([planes().map((c) => c.hidden), shownSection(state()), host.textContent]).toEqual([[true, true], null, ""]);
    await act(async () => void (await showAnalysis(true)));
    expect(planes().map((c) => c.hidden)).toEqual([false, false]);
    await click("Section Z · 4.0 mm");
    await click("Edit Section Analysis");
    expect(dialog().editing).toBe(1);
    expect(host.querySelector(".section-card")).toBeNull();
    // The dialog's end does not bring the card back.
    await act(async () => state().openDialog(null));
    expect(host.querySelector(".section-card")).toBeNull();
  });

  /** Types into a field of the card and leaves it, as Tab does. */
  const type = (label: string, text: string, key?: string) =>
    act(async () => {
      const f = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
      f.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(f, text);
      f.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 0));
      if (key) f.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      if (key !== "Escape") f.blur();
      for (let i = 0; i < 200 && (i < 4 || state().busy); i++) await new Promise((r) => setTimeout(r, 5));
    });
  const field = (label: string) => host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!.value;
  const close = (v: readonly number[], to: readonly number[]) => v.forEach((x, i) => expect(x).toBeCloseTo(to[i]!, 6));

  it("changes its first plane on its card, each change one undo step", async () => {
    await boxed();
    await run("parameters.add", { name: "deep", expression: "6 mm" });
    await run("inspect.section", { plane: { origin: [3, 4, 5], normal: [0, 0, -1] }, save: "Across" });
    await run("inspect.section", { plane: "YZ", at: 2, add: true });
    show(SectionStatus);
    await click("Section Z · 5.0 mm");
    expect(host.querySelector(".caption")!.textContent).toBe("Across");
    expect([field("Distance"), field("X Angle"), field("Y Angle"), host.querySelector<HTMLInputElement>('[aria-label="Flip"]')!.checked]).toEqual(["5 mm", "0 deg", "0 deg", true]);
    const history = () => state().snapshot!.steps.length;
    const steps = history();
    await type("Distance", "8", "Enter");
    // One change, though Enter and leaving the field both take it; the point moves along the normal, the side stays, and
    // the saved section and the other plane are kept.
    expect(history()).toBe(steps + 1);
    expect(planes()).toEqual([{ id: 1, origin: [3, 4, 8], normal: [0, 0, -1], hidden: false }, expect.objectContaining({ id: 2, normal: [1, 0, 0] })]);
    expect([names(), design().savedSections![0]!.planes[0]!.origin]).toEqual([["Across"], [3, 4, 8]]);
    await type("Distance", "deep * 2");
    expect(planes()[0]!.origin).toEqual([3, 4, 12]);
    // What does not read changes nothing and says so; what is left as it was is no change.
    await type("Distance", "wide and deep");
    expect([planes()[0]!.origin[2], field("Distance")]).toEqual([12, "12 mm"]);
    expect(state().messages.at(-1)!.text).toContain("Distance must be a length");
    await type("X Angle", "20");
    const s = Math.sin(Math.PI / 9), c = Math.cos(Math.PI / 9);
    close(planes()[0]!.normal, [0, s, -c]);
    close(planes()[0]!.origin, [0, -12 * s, 12 * c]);
    // The distance is along the normal whose first part is positive, as the status item gives it: the plane stays put.
    expect([field("Distance"), field("X Angle"), field("Y Angle")]).toEqual(["-12 mm", "20 deg", "0 deg"]);
    await mutated({ op: "undo" }, "undo");
    expect(planes()[0]!.origin).toEqual([3, 4, 12]);
    // Escape leaves without what was typed.
    await type("Distance", "1", "Escape");
    expect([planes()[0]!.origin[2], host.querySelector(".section-card")]).toEqual([12, null]);
  });

  it("closes its card at Esc in the view, before Esc drops the selection", async () => {
    await boxed();
    await run("inspect.section", { plane: "XY", at: 5 });
    const off = installKeys();
    show(SectionStatus);
    await click("Section Z · 5.0 mm");
    (document.activeElement as HTMLElement).blur();
    act(() => state().select(plane("XY")));
    const esc = () => act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    esc();
    expect([host.querySelector(".section-card"), state().selection.length]).toEqual([null, 1]);
    esc();
    expect(state().selection).toEqual([]);
    off();
  });

  it("keeps what is typed on its card while the change before it is made", async () => {
    await boxed();
    await run("inspect.section", { plane: "XY", at: 5 });
    show(SectionStatus);
    await click("Section Z · 5.0 mm");
    const input = host.querySelector<HTMLInputElement>('[aria-label="Distance"]')!;
    const put = (text: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    act(() => put("8"));
    act(() => void input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    act(() => put("9.5"));
    await act(async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 5)); });
    expect([planes()[0]!.origin[2], input.value]).toEqual([8, "9.5"]);
  });

  it("takes the other axes, the side, the hatch and a slice's thickness on its card", async () => {
    await boxed();
    await run("inspect.section", { plane: { origin: [3, 4, 5], normal: [0, 0, 1] }, slice: 2 });
    show(SectionStatus);
    await click("Section Z · 5.0 mm");
    await click("X");
    expect(planes()[0]).toMatchObject({ origin: [5, 4, 0], normal: [1, 0, 0], slice: 2 });
    await type("Thickness", "3 mm");
    expect(planes()[0]!.slice).toBe(3);
    await type("Thickness", "-3");
    expect(planes()[0]!.slice).toBe(0);
    for (const label of ["Flip", "Hatch lines"]) await act(async () => { host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!.click(); for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 5)); });
    expect([planes()[0]!.normal.map((v) => v + 0), design().section!.hatch]).toEqual([[-1, 0, 0], false]);
  });
});

describe("the browser's Analysis folder", () => {
  const rows = () => analysisRows(design(), true, null);
  const labels = () => rows().map((r) => r.label);
  /** Runs what a row's eye or a menu item does, to its end. */
  const wait = async (f: () => unknown) => {
    f();
    for (let i = 0; i < 200 && (i < 2 || state().busy); i++) await new Promise((r) => setTimeout(r, 5));
  };
  const item = (items: ReturnType<typeof planeItems>, label: string) => {
    const it = items.find((x) => typeof x === "object" && "label" in x && x.label === label);
    if (!it || typeof it !== "object" || !("run" in it)) throw new Error(`no ${label}`);
    return it.run!;
  };

  it("is there while there is a section, a saved plane under its own name alone", async () => {
    await boxed();
    expect(rows()).toEqual([]);
    await run("inspect.section", { plane: "XZ", offset: 5, save: "First cut" });
    await run("inspect.section", { plane: "YZ", offset: 3, add: true, save: "Second cut" });
    expect(labels()).toEqual(["Analysis", "First cut", "Second cut"]);
    await wait(rows()[1]!.eye!.toggle);
    expect([planes().length, labels()]).toEqual([1, ["Analysis", "First cut", "Second cut"]]);
    await wait(rows()[1]!.eye!.toggle);
    expect(planes()).toHaveLength(2);

    const second = () => design().savedSections!.find((x) => x.name === "Second cut")!;
    item(savedItems(second()), "Edit Section Analysis")();
    state().patchDialog({ distance: "8 mm" });
    await save();
    expect(second().planes[0]!.origin[0]).toBeCloseTo(-8, 9);

    await wait(item(savedItems(design().savedSections![0]!), "Delete"));
    expect([planes().length, names()]).toEqual([1, ["Second cut"]]);

    await run("inspect.section", { plane: "XY", offset: 2, add: true });
    // The lowest free number: the first cut's.
    const id = 1;
    expect(labels()).toEqual(["Analysis", "Second cut", `Section ${id}`]);
    await wait(item(planeItems(planes().find((c) => c.id === id)!), "Save"));
    expect(names()).toEqual(["Second cut", "Section 1"]);
  });

  it("hides one plane or all, and takes one out or all", async () => {
    await boxed();
    await run("inspect.section", { plane: "XY", at: 4 });
    await run("inspect.section", { plane: "YZ", at: 2, add: true });
    await wait(rows()[1]!.eye!.toggle);
    expect(planes().map((c) => c.hidden)).toEqual([true, false]);
    await wait(item(sectionCutItems(2), "Turn Off Section View"));
    expect(planes().map((c) => c.id)).toEqual([1]);
    await wait(item(analysisItems(), "Turn Off Section View"));
    expect([planes(), rows()]).toEqual([[], []]);
  });

  it("each change is a step of Undo", async () => {
    await boxed();
    await run("inspect.section", { plane: "XY", at: 4, save: "A" });
    await run("inspect.section", { plane: "YZ", at: 2, add: true });
    await mutated({ op: "undo" }, "undo");
    expect([planes().length, names()]).toEqual([1, ["A"]]);
    await mutated({ op: "undo" }, "undo");
    expect([planes().length, names()]).toEqual([0, []]);
    await mutated({ op: "redo" }, "redo");
    expect([planes().length, names()]).toEqual([1, ["A"]]);
  });
});

describe("the keys on a row of the Analysis folder", () => {
  const rows = () => [...host.querySelectorAll<HTMLElement>(".brow")];
  const row = (label: string) => rows().find((r) => r.querySelector(".label")?.textContent === label)!;
  const picked = () => rows().filter((r) => r.classList.contains("selected")).map((r) => r.querySelector(".label")?.textContent ?? "(renaming)");
  const settle = async () => { for (let i = 0; i < 200 && (i < 4 || state().busy); i++) await new Promise((r) => setTimeout(r, 5)); };
  const press = (key: string, more: KeyboardEventInit = {}) => act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...more })); await settle(); });
  const pick = (label: string) => act(async () => row(label).click());
  let off: (() => void) | null = null;
  afterEach(() => (off?.(), (off = null)));

  it("V shows and hides the one picked, F2 renames a saved one, and a click elsewhere or Esc lets go of it", async () => {
    await boxed();
    await run("inspect.section", { plane: "XY", at: 4, save: "Low" });
    await run("inspect.section", { plane: "YZ", at: 2, add: true });
    off = installKeys();
    show(Browser);
    expect(picked()).toEqual([]);
    await pick("Low");
    expect(picked()).toEqual(["Low"]);
    // A saved section off the view, and back beside the other plane; the row stays the one picked.
    await press("v");
    expect(planes().map((c) => c.id)).toEqual([2]);
    await press("V", { repeat: true });
    expect(planes()).toHaveLength(1);
    await press("v");
    expect([planes().length, picked()]).toEqual([2, ["Low"]]);
    // F2 opens its name; under the new one it is still picked.
    await press("F2");
    const f = host.querySelector<HTMLInputElement>('input[aria-label="Section name"]')!;
    expect(f.value).toBe("Low");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(f, "Shelf");
      f.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 0));
      f.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await settle();
    });
    expect([names(), picked()]).toEqual([["Shelf"], ["Shelf"]]);
    // A plane that is not saved has the eye alone; F2 is nothing there.
    await pick("Section 2");
    await press("v");
    expect(planes().map((c) => c.hidden)).toContain(true);
    await press("F2");
    expect(host.querySelector('input[aria-label="Section name"]')).toBeNull();
    await press("v");
    expect(planes().map((c) => c.hidden)).toEqual([false, false]);
    await pick("Analysis");
    await press("v");
    expect(shownSection(state())).toBeNull();
    await press("v");
    expect(planes().map((c) => c.hidden)).toEqual([false, false]);
    // Let go of: V is no key of the section's any more.
    await press("Escape");
    expect(picked()).toEqual([]);
    await pick("Shelf");
    await act(async () => state().select({ kind: "body", body: "Box" }));
    expect(picked()).not.toContain("Shelf");
    await press("v");
    expect(planes().map((c) => c.hidden)).toEqual([false, false]);
  });
});

describe("the dialog's saved sections", () => {
  it("shows one in place of the section on show, renames, deletes, and keeps what is on show under a name", async () => {
    await boxed();
    await run("inspect.section", { plane: "XZ", at: 30, save: "Cut A" });
    await run("inspect.section", { plane: "XY", at: 10 });
    startSection();
    show(DialogDock);
    expect(host.textContent).toContain("The plane joins the section: what lies beyond any of its planes is hidden.");
    expect(button("Done")).toBeTruthy();
    await click("Cut A");
    expect(planes().map((c) => c.origin)).toEqual([[0, 30, 0]]);
    expect(button("Cut A").getAttribute("aria-pressed")).toBe("true");
    expect(dialog()).toMatchObject({ editing: planes()[0]!.id });
    expect(goesTo()).toBe("Cut A");
    expect(host.textContent).toContain("Edits one plane of the section: its other planes stay as they are.");

    // Deleted while it is the plane edited, the dialog goes on as a new plane (upstream #32599).
    await click("Delete Cut A");
    expect([planes(), names()]).toEqual([[], []]);
    expect(dialog()).toMatchObject({ saved: null, editing: null });
    await save();
    expect(names()).toEqual(["Section 1"]);
  });
});

describe("a saved section picked in the open dialog", () => {
  it("has its expressions worked out again, so that Save works", async () => {
    await boxed();
    await run("parameters.add", { name: "width", expression: "20 mm" });
    startSection();
    state().patchDialog({ ...newSectionDialog(design().section, originBase("XY")), distance: "-width / 2" });
    show(DialogDock);
    const settled = () => act(async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5)); });
    await settled();
    await act(save);
    await act(async () => editSavedSection("Section 1"));
    await settled();
    expect([dialog().distance, preview().plane!.origin[2]]).toEqual(["-width / 2", 10]);
    await click("Section 1");
    await settled();
    expect(preview().plane?.origin[2]).toBe(10);
    expect(button("Save").disabled).toBe(false);
  });
});

describe("the dialog on a saved section that is renamed", () => {
  it("keeps it under the new name", async () => {
    await boxed();
    await run("inspect.section", { plane: "XY", at: 10, save: "Old" });
    await editSavedSection("Old");
    await renameSection("Old", "New");
    state().patchDialog({ distance: "-4 mm" });
    await save();
    expect(names()).toEqual(["New"]);
  });

  it.each([true, false])("keeps it under the old name once Undo took the rename back, and no other with the same plane (on show: %s)", async (onShow) => {
    await boxed();
    await run("inspect.section", { plane: "XY", at: 10, save: "Other" });
    await run("inspect.section.save", { name: "Old" });
    if (!onShow) await run("inspect.section", { clear: true });
    await editSavedSection("Old");
    await renameSection("Old", "New");
    await mutated({ op: "undo" }, "undo");
    state().patchDialog({ distance: "-4 mm" });
    await save();
    expect(design().savedSections!.map((x) => [x.name, x.planes[0]!.origin[2]])).toEqual([["Other", 10], ["Old", 4]]);
  });

  it("keeps it under the name Undo brings back that it had before the dialog opened", async () => {
    await boxed();
    await run("inspect.section", { plane: "XY", at: 10, save: "Old" });
    await renameSection("Old", "New");
    await editSavedSection("New");
    await mutated({ op: "undo" }, "undo");
    state().patchDialog({ distance: "-4 mm" });
    await save();
    expect(design().savedSections!.map((x) => [x.name, x.planes[0]!.origin[2]])).toEqual([["Old", 4]]);
  });
});

describe("a look right after an agent cut the view", () => {
  // The section on show moves no revision, so waiting for the revision alone met the design before the cut.
  it("meets the cut", async () => {
    const rt = await boxed(), revision = design().revision;
    const r = rt.handle({ kind: "apply", mutation: { call: { op: "execute", id: "inspect.section", params: { plane: "XY", at: 8 } }, intent: "cut it", expectedRevision: revision } }, rt.connect());
    expect(r).toMatchObject({ kind: "applied", ok: true, revision });
    expect(design().section).toBeUndefined();
    const a = await tabViewEndpoint().pick({ rays: [{ origin: [20, 15, 50], dir: [0, 0, -1] }], revision } as never);
    expect(a.hits[0]!.point[2]).toBeCloseTo(8, 5);
  });
});

describe("what an agent lit, in a picture with a cut of its own", () => {
  it("is the part of an edge the cut leaves, and no corner it takes away", async () => {
    await boxed();
    const s = sectionedScene({ ...cutDesign(state()), cut: { planes: [{ id: 1, origin: [0, 0, 10], normal: [0, 0, 1], hidden: false }], hatch: true, folder: null } });
    const b = s.snapshot!.bodies[0]!, whole = state().meshes.get(b.meshId)!;
    const tops = whole.edges.map((e, k) => ({ k, z: Array.from(whole.lines.slice(3 * e.start, 3 * (e.start + e.count))).filter((_, i) => i % 3 === 2) }));
    const gone = tops.find((e) => e.z.every((z) => z === 20))!, upright = tops.find((e) => Math.min(...e.z) === 0 && Math.max(...e.z) === 20)!;
    expect(edgeMarkForPicture(s, b, gone.k)).toBeNull();
    const left = edgeMarkForPicture(s, b, upright.k)!;
    expect(new THREE.Box3().setFromObject(left.object).max.z).toBeCloseTo(10, 4);
    left.free();
    expect(cornerMarkForPicture(s, b, [0, 0, 20])).toBeNull();
    cornerMarkForPicture(s, b, [0, 0, 0])!.free();
    expect(cornerMarkForPicture({ ...s, hiddenBodies: new Set(["Box"]) }, b, [0, 0, 0])).toBeNull();
  });
});

describe("a click on a model that is cut", () => {
  const selects = (sketching: boolean) => modelKinds({ mode: "faces", off: new Set(["vertices"]), lasso: false }, sketching);
  const input = (accept: Sel["kind"][]): PickInput => {
    const s = state(), cut = cutDesign(s);
    return { bodies: s.snapshot!.bodies, meshes: cut.meshes, section: cut.section, hidden: s.hiddenBodies, planeSize: 0, accept: new Set(accept), wireframe: false } as unknown as PickInput;
  };
  /** Looks straight down from above. */
  const above = () => {
    camera.set({ ...camera.get(), target: [20, 15, 0], yaw: 0, pitch: Math.PI / 2, distance: 120 } as never);
    syncCamera(camera.get());
  };

  it("meets the cut face, which is the body's and no face of it, and nothing the cut hides", async () => {
    await boxed();
    await run("solid.box", { length: 10, width: 10, height: 5, corner: [15, 10, 40], name: "Lid" });
    above();
    const at = toScreen([20, 15, 0])!;
    expect(pickAt(at.x, at.y, input(["body"]))?.sel).toEqual({ kind: "body", body: "Lid" });
    await run("inspect.section", { plane: "XY", at: 10 });
    expect(pickAt(at.x, at.y, input(["body"]))?.sel).toEqual({ kind: "body", body: "Box" });
    expect(pickAt(at.x, at.y, input(["body"]))!.point.z).toBeCloseTo(10, 6);
    expect(pickAt(at.x, at.y, input(["face"]))).toBeNull();
    // In an open sketch it picks nothing, so that its menu leaves the sketch's selection alone.
    expect(pickAt(at.x, at.y, input([...selects(true)]))).toBeNull();
    // With no dialog open a click there selects the body, and one on a face still the face.
    expect(pickAt(at.x, at.y, input([...selects(false)]))?.sel).toEqual({ kind: "body", body: "Box" });
    expect(sectionPlaneAt(at.x, at.y, input(["face"]))).toBe(1);
    expect(sectionCutItems(1).map((x) => (typeof x === "object" && "label" in x ? x.label : x))).toEqual(["Edit Section View", "Turn Off Section View"]);
    // Off again, the lid is there to click.
    await run("inspect.section", { clear: true });
    expect([sectionPlaneAt(at.x, at.y, input(["face"])), pickAt(at.x, at.y, input(["body"]))?.sel]).toEqual([null, { kind: "body", body: "Lid" }]);
    expect(pickAt(at.x, at.y, input([...selects(false)]))?.sel).toMatchObject({ kind: "face", body: "Lid" });
  });

  it("offers a construction point's own menu over a cut face, below the section's two items", async () => {
    await boxed();
    await run("construct.point.vertex", { point: { point: [20, 15, 5] }, name: "Mark" });
    await run("inspect.section", { plane: "XY", at: 10 });
    above();
    const at = toScreen([20, 15, 5])!, step = state().snapshot!.points![0]!.id;
    const over = { ...input([...selects(false)]), points: state().snapshot!.points! } as unknown as PickInput;
    const labels = (items: ReturnType<typeof cutFaceItems>) => items.map((x) => (typeof x === "object" && "label" in x ? x.label : x));
    // The point shows through the cut face, so the pointer is on both.
    const picked = pickAt(at.x, at.y, over)!.sel, cut = sectionPlaneAt(at.x, at.y, over)!;
    expect([picked, cut]).toEqual([{ kind: "cpoint", step }, 1]);
    expect(labels(cutFaceItems(cut, picked))).toEqual(["Edit Section View", "Turn Off Section View", "sep", "Edit Feature", "Rename", "Show/Hide", "sep", "Delete"]);
    // So does a construction plane in front of the cut face.
    await run("construct.plane.offset", { base: "XY", offset: 30, name: "Above" });
    expect(labels(cutFaceItems(cut, { kind: "cplane", step: state().snapshot!.planes![0]!.id }))).toEqual(["Edit Section View", "Turn Off Section View", "sep", "Create Sketch", "Offset Plane", "Plane at Angle", "Section View", "sep", "Edit Feature", "Rename", "Show/Hide", "sep", "Delete"]);
    // Beside them the cut face has its own menu only.
    const beside = toScreen([5, 5, 10])!, body = pickAt(beside.x, beside.y, over)!.sel;
    expect(body).toEqual({ kind: "body", body: "Box" });
    expect(labels(cutFaceItems(cut, body))).toEqual(["Edit Section View", "Turn Off Section View"]);
  });

  it("follows the open dialog's cut", async () => {
    await boxed(plane("XY"));
    above();
    const at = toScreen([20, 15, 0])!;
    state().patchDialog({ distance: "-6 mm" });
    expect(pickAt(at.x, at.y, input(["body"]))!.point.z).toBeCloseTo(6, 6);
  });

  it("starts the dialog on the face in the place it was clicked in", async () => {
    await connected();
    await run("component.create", { name: "Part" });
    const part = design().components!.at(-1)!.id;
    await run("solid.box", { length: 10, width: 10, height: 20, corner: [0, 0, 0], name: "Post" });
    await run("component.activate", { component: "root" });
    await run("occurrence.copy", { component: part, translate: [0, 0, 100] });
    const again = state().snapshot!.bodies.find((b) => b.placement !== undefined)!;
    const face: Sel = { kind: "face", body: again.name, index: again.faces.findIndex((f) => f.flat && f.flat.normal[2] > 0.9) };
    for (const [placement, z] of [[again.placement, 120], [undefined, 20]] as const) {
      const sel = { ...face };
      rememberPlace(sel, placement);
      state().select(sel);
      startSection();
      expect(dialog().base!.origin[2]).toBeCloseTo(z, 6);
      state().openDialog(null);
    }
  });

  it("meets no decal on a face it cuts away", async () => {
    await boxed();
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 40, 0, 0, 0, 20, 8, 6, 0, 0, 0, 0, 0, 0, 0]);
    const image = await state().addAsset(bytes);
    if (!image.ok) throw new Error(image.error.what);
    await run("canvas.decal", { path: image.value.asset, face: [20, 15, 20], width: 20, name: "Label" });
    above();
    const at = toScreen([20, 15, 20])!;
    expect(canvasAt(at.x, at.y)?.id).toBe(design().canvases[0]!.id);
    await run("inspect.section", { plane: "XY", at: 10 });
    expect(canvasAt(at.x, at.y)).toBeNull();
    // Cut in its own plane, the face stays and so does its decal.
    await run("inspect.section", { plane: "XY", at: 20 });
    expect(canvasAt(at.x, at.y)).not.toBeNull();
  });

  it("Section View on a face starts the dialog on that face's plane", async () => {
    await boxed();
    const top = state().snapshot!.bodies[0]!.faces.findIndex((f) => f.flat && f.flat.normal[2] > 0.9);
    const it = sectionViewItem({ kind: "face", body: "Box", index: top });
    if (typeof it !== "object" || !("run" in it)) throw new Error("no item");
    it.run!();
    expect(dialog()).toMatchObject({ distance: "0 mm", keep: "this", editing: null });
    state().patchDialog({ distance: "5 mm" });
    await save();
    expect([planes()[0]!.origin[2], planes()[0]!.normal]).toEqual([15, [0, 0, 1]]);
  });
});

describe("Slice in the sketch palette", () => {
  it("cuts the view at the open sketch, in place of the section on show and behind the dialog's preview", async () => {
    await boxed();
    await run("construct.plane.offset", { base: "XY", offset: 10, name: "Mid" });
    await run("inspect.section", { plane: "XZ", offset: 15 });
    await run("sketch.create", { plane: "Mid" });
    show(SketchPalette);
    expect(button("Slice").getAttribute("aria-pressed")).toBe("false");
    await click("Slice");
    expect(button("Slice").getAttribute("aria-pressed")).toBe("true");
    expect(shownSection(state())!.planes.map((c) => [c.id, c.origin, c.normal])).toEqual([[0, [0, 0, 10], [0, 0, 1]]]);
    // One object for one state of the design, so nothing is drawn again for nothing.
    expect(shownSection(state())).toBe(shownSection(state()));
    expect(cutDesign(state()).section!.state.planes[0]!.id).toBe(0);
    // Edit Section shows what it will leave.
    await act(async () => editSectionPlane(1));
    expect(shownSection(state())!.planes[0]!.normal).toEqual([0, 1, 0]);
    await act(async () => state().openDialog(null));
    expect(shownSection(state())!.planes[0]!.id).toBe(0);
    // An option of the sketch: undone like any edit of it.
    await act(async () => mutated({ op: "undo" }, "undo"));
    expect(shownSection(state())!.planes[0]!.normal).toEqual([0, 1, 0]);
    await click("Slice");
    await click("Slice");
    expect(shownSection(state())!.planes[0]!.id).toBe(1);
  });
});

describe("a replay of a recorded session", () => {
  it("shows the section that was on show at each step, whoever turns the view, and gives the open design its own back", async () => {
    await connected();
    const rec = new TrackRecorder(() => 0);
    rec.start();
    const sections = () => rec.recorded().flatMap((e) => (e.kind === "section" ? [[e.rev, e.section?.planes.map((c) => c.origin[2]) ?? null]] : []));
    await run("solid.box", { length: 40, width: 30, height: 20, corner: [0, 0, 0], name: "Box" });
    // Not a step of the log; another at the same revision; then one that is a step.
    await run("inspect.section", { plane: "XY", at: 4 });
    await run("inspect.section", { plane: "XY", at: 6 });
    await run("inspect.section", { plane: "XY", at: 8, save: "Low" });
    await run("solid.box", { length: 5, width: 5, height: 5, corner: [60, 0, 0], name: "Pin" });
    await run("inspect.section", { clear: true });
    const at = (n: number) => state().snapshot!.steps.length === n;
    expect([sections(), at(3)]).toEqual([[[1, [4]], [1, [6]], [2, [8]], [3, null]], true]);
    const text = rec.text(logIdOf((await state().fetchLog() as { log: string }).log).first)!.text;
    rec.dispose();
    const log = (await state().fetchLog()) as { log: string };
    await run("inspect.section", { plane: "YZ", at: 1 });
    const { seek, setFollow, startReplay, stopReplay } = await import("../src/ui/replay.js");
    expect(await startReplay({ text: log.log, source: "a recording", tracks: [text] })).toBe(true);
    const on = () => shownSection(state())?.planes.map((c) => c.origin[2]) ?? null;
    const seen: unknown[] = [on()];
    for (const n of [1, 2, 3, 2]) await seek(n), seen.push(on());
    expect(seen).toEqual([null, [6], [8], null, [8]]);
    // The browser and the status item say so too, and the camera let go of the recording changes nothing of it.
    setFollow(false);
    await seek(1);
    expect(on()).toEqual([6]);
    show(SectionStatus);
    expect(host.textContent).toContain("Z · 6.0 mm");
    expect(button("Section Z · 6.0 mm").hasAttribute("disabled")).toBe(true);
    await act(async () => stopReplay());
    expect(planes().map((c) => c.normal)).toEqual([[1, 0, 0]]);
  });

  it("drops a section of another shape from a file, and a sitting on a design with steps says that it opens whole", async () => {
    const e = (section: unknown) => eventShapeOk({ rev: 0, t: 0, kind: "section", section } as never);
    const plane = { id: 1, origin: [0, 0, 1], normal: [0, 0, 1], hidden: false };
    expect([e(null), e({ planes: [plane], hatch: true, folder: null }), e({ planes: [{ ...plane, hidden: true }], hatch: false, folder: [1] })]).toEqual([true, true, true]);
    for (const bad of [undefined, {}, { planes: [], hatch: true, folder: null }, { planes: [{ ...plane, normal: [0, 0, 9] }], hatch: true, folder: null }, { planes: [plane, plane], hatch: true, folder: null }, { planes: [plane], hatch: true, folder: "1" }]) expect(e(bad), JSON.stringify(bad)).toBe(false);
    await boxed();
    const rec = new TrackRecorder(() => 0);
    rec.start();
    expect(rec.recorded().filter((x) => x.kind === "section")).toEqual([expect.objectContaining({ rev: 1, section: null })]);
    rec.dispose();
  });
});

describe("the command", () => {
  it("starts from the toolbar once there is a body", async () => {
    await boxed();
    await start("inspect.section");
    expect(dialog().editing).toBeNull();
  });
});
