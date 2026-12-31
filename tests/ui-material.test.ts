// @vitest-environment happy-dom
// The Physical Material dialog (ui-egui dialogs_library.rs and material_editor.rs at 0b976da3bc24, src/ui/materialDialog.ts),
// the Center of Mass dialog (src/ui/centerOfMass.ts), Include in Mass, and the mass Measure and Properties show, through
// the app's store over an in-process runtime.

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { disabledReason, showComponentProperties, start, toggleInMass } from "../src/ui/actions.js";
import { centerText, newCenterOfMassDialog } from "../src/ui/centerOfMass.js";
import { DialogDock } from "../src/ui/dialogs/Dialogs.js";
import { pickBody } from "../src/ui/dialogs/bodyPicks.js";
import { assignsNothing, draftCall, duplicateDraft, editDraft, listBehind, materialCall, newDraft, newMaterialDialog, ownMassCall, parseDensity, parseMass, shownMaterial, targetBodies, type MaterialState } from "../src/ui/materialDialog.js";
import { useStore } from "../src/ui/store.js";
import { massText, readWeights, type Weights } from "../src/ui/weights.js";
import { connected, mutated } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Two blocks of 10 × 10 × 10 mm (1 cm³ each), 30 mm apart. */
async function two(): Promise<void> {
  await connected();
  for (const [name, x] of [["Base", 0], ["Lid", 30]] as const) {
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, `${name}'s sketch`);
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [x, 0], p1: [x + 10, 10] } }, "the outline");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 10, name } }, name);
  }
}

const weights = async (): Promise<Weights> => {
  const w = await readWeights();
  if ("error" in w) throw new Error(w.error);
  return w;
};
const dialog = () => useStore.getState().dialog as MaterialState;
const run = (id: string, params: Record<string, unknown>) => mutated({ op: "execute", id, params }, id);
const madeOf = async (body: string) => (await weights()).bodies.get(body)!.material;

/** The open dialog on the page: its text now, its controls, and a wait for `until`. */
function mounted() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(createElement(DialogDock)));
  const wait = async (until: () => boolean) => {
    for (const end = Date.now() + 30_000; Date.now() < end && !until(); ) await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(until(), host.textContent ?? "").toBe(true);
  };
  const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)!;
  return {
    text: () => host.textContent ?? "",
    wait,
    button,
    click: (name: string) => act(() => button(name).click()),
    pick: (label: string, value: string) => act(() => {
      const el = host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
      el.value = value;
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }),
    close: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
}

describe("Physical Material dialog", () => {
  it("opens on the selected bodies, takes body picks, and shows the material the bodies have in common", async () => {
    await connected();
    expect(disabledReason("material.assign")).toBe("there is no body to give a material yet");
    await two();
    expect(disabledReason("material.assign")).toBeNull();
    await start("material.create");
    expect(dialog().draft).toEqual(newDraft());
    useStore.getState().openDialog(null);
    useStore.getState().select({ kind: "face", body: "Base", index: 0 });
    await start("material.assign");
    expect(dialog()).toEqual({ kind: "material", bodies: ["Base"], component: null, material: null, draft: null, replace: null });
    await run("material.assign", { bodies: ["Lid"], material: "Steel" });
    const w = await weights();
    // A duplicate of a built-in material keeps its colour.
    expect(duplicateDraft(w.materials.find((m) => m.name === "Copper")!, w.materials)).toMatchObject({ name: "Copper copy", shown: true, color: "#cc7a50" });
    const shown = (d: MaterialState) => shownMaterial(d, w, targetBodies(d, w, () => "root"))?.name ?? null;
    expect(shown(dialog())).toBe("Default");
    pickBody("Lid");
    expect(dialog().bodies).toEqual(["Base", "Lid"]);
    // Default and Steel: none is shown, and OK waits for a choice (upstream mixed_materials).
    expect(shown(dialog())).toBeNull();
    expect(materialCall(dialog(), null, targetBodies(dialog(), w, () => "root"))).toBe("select a material: the bodies have different ones");
    pickBody("Base");
    expect(shown(dialog())).toBe("Steel");
    // The bodies have it already: OK lands no step.
    expect(assignsNothing(shownMaterial(dialog(), w, targetBodies(dialog(), w, () => "root")), targetBodies(dialog(), w, () => "root"))).toBe(true);
    // A choice stays whatever is picked next.
    expect(shown({ ...dialog(), material: "Brass", bodies: ["Base", "Lid"] })).toBe("Brass");
    useStore.getState().openDialog(null);
  });

  it("weighs the bodies with the material chosen and assigns it on OK", async () => {
    await two();
    useStore.getState().openDialog(newMaterialDialog([{ kind: "body", body: "Base" }, { kind: "body", body: "Lid" }]));
    const page = mounted();
    try {
      await page.wait(() => page.text().includes("Together"));
      // Nobody gave them a material: 1 cm³ of Default each, and the dialog says it is a guess.
      expect(page.text()).toContain("No material given to Base, Lid: they weigh as Default (1.29 g/cm³), which is a guess.");
      expect(page.text()).toContain("Together2.58 g");
      page.pick("Material", "Aluminum");
      expect(page.text()).toContain("Density2.7 g/cm³");
      expect(page.text()).toContain("Base2.70 g");
      expect(page.text()).toContain("Together5.40 g");
      expect(page.text()).not.toContain("guess");
      // OK waits for the preview, which shows the material's look on the bodies.
      await page.wait(() => useStore.getState().preview !== null);
      page.click("OK");
      await page.wait(() => useStore.getState().dialog === null);
      expect(await madeOf("Base")).toBe("Aluminum");
      expect(await madeOf("Lid")).toBe("Aluminum");
      expect(useStore.getState().snapshot!.bodies.find((b) => b.name === "Base")!.looks?.body).toMatchObject({ name: "Aluminum", color: "#ccd0d6" });
    } finally {
      page.close();
    }
  });

  it("keeps a material saved in it when it is cancelled, and gives a component's own bodies one", async () => {
    await two();
    await run("component.from_bodies", { bodies: ["Lid"] });
    const cover = useStore.getState().snapshot!.state.components!.find((c) => c.name === "Lid")!.id;
    useStore.getState().openDialog({ ...newMaterialDialog([], cover), draft: { ...newDraft(), name: "PETG", density: "1.27 g/cm³" } });
    const page = mounted();
    try {
      await page.wait(() => page.button("Save") !== undefined);
      page.click("Save");
      await page.wait(() => dialog().draft === null);
      expect(dialog().material).toBe("PETG");
      expect(page.text()).toContain("ComponentLid");
      // The list is read again after the save; OK waits for it (listBehind).
      await page.wait(() => page.text().includes("Lid1.27 g"));
      // Saved, not given to anything yet (upstream: Save then Cancel persists without assigning).
      expect(await madeOf("Lid")).toBe("Default");
      await page.wait(() => !page.button("OK").disabled && useStore.getState().preview !== null);
      page.click("OK");
      await page.wait(() => useStore.getState().dialog === null);
      expect([await madeOf("Base"), await madeOf("Lid")]).toEqual(["Default", "PETG"]);
    } finally {
      page.close();
    }
  });

  it("asks what the bodies get instead before it deletes a material they use", async () => {
    await two();
    await run("material.create", { name: "PETG", density_g_cm3: 1.27 });
    await run("material.assign", { bodies: ["Base"], material: "PETG" });
    useStore.getState().openDialog(newMaterialDialog([{ kind: "body", body: "Base" }]));
    const page = mounted();
    try {
      await page.wait(() => page.text().includes("Base1.27 g"));
      page.click("Delete");
      expect(page.text()).toContain("Base is made of PETG. Choose what to use instead, then press Delete again.");
      page.pick("Use instead", "Nylon");
      page.click("Delete");
      await page.wait(() => dialog().replace === null && !useStore.getState().busy);
      const w = await weights();
      expect(w.materials.some((m) => m.name === "PETG")).toBe(false);
      expect(w.bodies.get("Base")!.material).toBe("Nylon");
    } finally {
      page.close();
      useStore.getState().openDialog(null);
    }
  });

  it("asks again what to use instead when a body clicked changes the material shown", () => {
    const d: MaterialState = { ...newMaterialDialog([{ kind: "body", body: "Base" }]), replace: "Nylon" };
    useStore.getState().openDialog(d);
    pickBody("Lid");
    expect(dialog()).toMatchObject({ bodies: ["Base", "Lid"], replace: null });
    // A material chosen stays the one shown, whatever is clicked.
    useStore.getState().openDialog({ ...d, material: "PETG" });
    pickBody("Lid");
    expect(dialog().replace).toBe("Nylon");
    useStore.getState().openDialog(null);
  });

  it("offers a replacement too when only a body removed since is made of the material", async () => {
    await two();
    await run("material.create", { name: "PETG", density_g_cm3: 1.27 });
    await run("material.assign", { bodies: ["Lid"], material: "PETG" });
    await run("solid.remove", { bodies: ["Lid"] });
    useStore.getState().openDialog({ ...newMaterialDialog([{ kind: "body", body: "Base" }]), material: "PETG" });
    const page = mounted();
    try {
      await page.wait(() => page.button("Delete") !== undefined && !page.button("Delete").disabled);
      page.click("Delete");
      await page.wait(() => dialog().replace !== null);
      expect(page.text()).toContain("A body earlier in the history is made of PETG.");
      page.click("Delete");
      await page.wait(() => dialog().replace === null && !useStore.getState().busy);
      expect((await weights()).materials.some((m) => m.name === "PETG")).toBe(false);
    } finally {
      page.close();
      useStore.getState().openDialog(null);
    }
  });

  it("sends of an edit only what changed, and refuses a draft without a name or a density", async () => {
    const petg = { name: "PETG", density_g_cm3: 1.27, appearance: { name: "PETG", color: "#102030", opacity: 1 }, user: true as const };
    const edit = editDraft(petg);
    expect(draftCall(edit, petg)).toBeNull();
    expect(draftCall({ ...edit, density: "1.3" }, petg)).toMatchObject({ params: { material: "PETG", density_g_cm3: 1.3 } });
    expect((draftCall({ ...edit, shown: false }, petg) as { params: unknown }).params).toEqual({ material: "PETG", color: null });
    expect((draftCall({ ...edit, name: "PET" }, petg) as { params: unknown }).params).toEqual({ material: "PETG", name: "PET" });
    expect(draftCall(newDraft(), null)).toBe("give the material a name");
    expect(draftCall({ ...newDraft(), name: "x", density: "-1" }, null)).toBe("Density must be a number above 0, in g/cm³");
    expect([".5", "2.70", "7.85 g/cm3", "1,2", "0", ""].map(parseDensity)).toEqual([0.5, 2.7, 7.85, null, null, null]);
    expect(duplicateDraft(petg, [petg, { ...petg, name: "petg COPY" }])).toMatchObject({ of: null, name: "PETG copy 2", density: "1.27", shown: true, color: "#102030" });
  });
});

describe("Mass in the app", () => {
  it("shows the mass and the centre of the design with every placement, and names what is guessed or left out", async () => {
    await two();
    await run("component.from_bodies", { bodies: ["Lid"] });
    await run("material.assign", { bodies: ["Lid"], material: "Steel" });
    const at = useStore.getState().snapshot!.state.occurrences![0]!.id;
    await run("occurrence.copy", { occurrence: at });
    useStore.getState().select(null);
    await start("inspect.center_of_mass");
    expect(useStore.getState().dialog).toEqual(newCenterOfMassDialog([]));
    const page = mounted();
    try {
      await page.wait(() => page.text().includes("Mass"));
      // 1 cm³ of Default and 1 cm³ of steel in two places.
      expect(page.text()).toContain("Mass16.99 g");
      expect(page.text()).toContain("Lid (2 times)Steel, 15.70 g");
      expect(page.text()).toContain("No material given to Base");
      expect(useStore.getState().overlay!.gaps).toHaveLength(3);
      // It follows the design: the base left out counts no more.
      await act(() => toggleInMass(["Base"]));
      await page.wait(() => page.text().includes("Mass15.70 g"));
      expect(page.text()).toContain("Basenot counted: it is left out of the mass");
      act(() => void pickBody("Base"));
      await page.wait(() => useStore.getState().dialogError !== null);
      expect(useStore.getState().overlay).toBeNull();
      act(() => useStore.getState().openDialog({ kind: "measure", items: [{ kind: "body", body: "Base" }, { kind: "body", body: "Lid" }] }));
      await page.wait(() => page.text().includes("MassLeft out of the mass") || page.text().includes("Massleft out of the mass"));
      expect(page.text()).toContain("MaterialSteel");
      expect(page.text()).toContain("Mass7.85 g");
    } finally {
      page.close();
      useStore.getState().openDialog(null);
    }
  });

  it("says what a component weighs in its properties, and counts a body again", async () => {
    await two();
    useStore.getState().select({ kind: "body", body: "Base" });
    expect(disabledReason("body.mass")).toBeNull();
    await start("body.mass");
    expect(useStore.getState().status!.text).toBe("Base: left out of the mass");
    await showComponentProperties("root");
    expect(useStore.getState().status!.text).toContain("mass 1.29 g, center of mass 35.00, 5.00, 5.00 mm (no material, weighed as Default: Lid; left out: Base)");
    await start("body.mass");
    await showComponentProperties("root");
    expect(useStore.getState().status!.text).toContain("mass 2.58 g");
  });

  it("gives one body its own mass in the Physical Material dialog, shows it, and takes it away", async () => {
    await two();
    expect([parseMass("0.25"), parseMass("250 g"), parseMass("2e-3 kg"), parseMass("0"), parseMass("-1"), parseMass("heavy"), parseMass("2e9")]).toEqual([0.25, 0.25, 0.002, null, null, null, null]);
    useStore.getState().openDialog(newMaterialDialog([{ kind: "body", body: "Base" }]));
    const page = mounted();
    const type = (value: string) => act(() => {
      const el = document.querySelector<HTMLInputElement>('input[aria-label="Own mass"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    try {
      await page.wait(() => page.text().includes("Own mass"));
      type("none");
      page.click("Set");
      expect(useStore.getState().dialogError).toContain("in kg");
      type("0.25");
      page.click("Set");
      await page.wait(() => page.text().includes("250.00 g (own mass)"));
      // Its material weighs nothing in, so it is no guess; another material leaves the mass as given.
      expect(page.text()).not.toContain("No material given");
      page.pick("Material", "Steel");
      await page.wait(() => page.text().includes("7.85 g/cm³"));
      expect(page.text()).toContain("250.00 g (own mass)");
      const base = (await weights()).bodies.get("Base")!;
      expect(base).toMatchObject({ mass: 250, given: true, out: false });
      expect(ownMassCall(base, "250 g")).toBeNull();
      type("");
      page.click("Set");
      await page.wait(() => !page.text().includes("(own mass)"));
      expect((await weights()).bodies.get("Base")).toMatchObject({ given: false, mass: expect.closeTo(1.29, 9) });
      // Several bodies have no one mass to give.
      act(() => useStore.getState().openDialog(newMaterialDialog([{ kind: "body", body: "Base" }, { kind: "body", body: "Lid" }])));
      await page.wait(() => page.text().includes("Together"));
      expect(page.text()).not.toContain("Own mass");
    } finally {
      page.close();
      useStore.getState().openDialog(null);
    }
  });

  it("counts a surface body and a solid again together", async () => {
    await two();
    await run("sketch.create", { plane: "XY" });
    await run("sketch.line", { points: [[0, 40], [10, 40]] });
    await run("sketch.finish", {});
    await run("surface.extrude", { curves: ["l1"], distance: 5, name: "Skin" });
    const out = async () => [...(await weights()).bodies.values()].filter((b) => b.out).map((b) => b.name);
    await toggleInMass(["Skin", "Base"]);
    expect(await out()).toEqual(["Base", "Skin"]);
    await toggleInMass(["Skin", "Base"]);
    expect(await out()).toEqual([]);
  });

  it("waits with OK while the list does not have the material just saved", async () => {
    await two();
    const before = await weights(), d = { ...newMaterialDialog([{ kind: "body", body: "Lid" }]), material: "PETG" };
    await run("material.create", { name: "PETG", density_g_cm3: 1.27 });
    const now = useStore.getState().snapshot!.state.revision;
    expect([listBehind(d, before, now), listBehind(d, await weights(), now), listBehind({ ...d, material: "Steel" }, before, now)]).toEqual([true, false, false]);
    // Undone: the list was read again and has it no more, so the dialog goes back to what the bodies are made of.
    expect(listBehind(d, before, before.revision)).toBe(false);
  });

  it("writes masses in grams, or in kilograms from 1000 g on", () => {
    expect(centerText([-0.001, -0.01, 12.345])).toBe("0.00, -0.01, 12.35 mm");
    expect([0, 0.04213, 0.9999, 62.8, 999.994, 999.996, 1234.5].map(massText)).toEqual(["0 g", "0.0421 g", "1 g", "62.80 g", "999.99 g", "1.000 kg", "1.234 kg"]);
  });
});
