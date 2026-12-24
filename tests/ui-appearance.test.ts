// @vitest-environment happy-dom
// The Appearance dialog (ui-egui dialogs_appearance.rs at b01cd9515700, the plain looks; step AP1 of
// docs/plans/2026-11-18-extensions-mesh-assemblies.md) through the app's store over an in-process runtime, and how a
// body's looks are drawn (src/ui/viewport/looks.ts, upstream viewport.rs:4443-4500).

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { disabledReason, start } from "../src/ui/actions.js";
import { appearanceCall, appearanceIntent, chooseLook, facePick, newAppearanceDialog, parseOpacity, pointOnFace, removeOverrideCall, removeOverrideIntent, toggleBody, toggleFace, unchanged, type AppearanceState } from "../src/ui/appearanceDialog.js";
import { AppearanceDialog } from "../src/ui/dialogs/AppearanceDialog.js";
import { pickBody } from "../src/ui/dialogs/bodyPicks.js";
import { useStore } from "../src/ui/store.js";
import { lookGroups, MIN_ALPHA } from "../src/ui/viewport/looks.js";
import type { DisplayTessellation } from "../src/kernel/types.js";
import { connected, mutated } from "./ui-support.js";

/** Two boxes, Base (40 × 30 × 10) and Lid beside it. */
async function two(): Promise<void> {
  await connected();
  const box = async (p0: [number, number], p1: [number, number], name: string) => {
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, `${name}'s sketch`);
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0, p1 } }, "the outline");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 10, name } }, name);
  };
  await box([0, 0], [40, 30], "Base");
  await box([50, 0], [70, 30], "Lid");
}

const dialog = () => {
  const d = useStore.getState().dialog;
  expect(d?.kind).toBe("appearance");
  return d as AppearanceState;
};
const bodyView = (name: string) => useStore.getState().snapshot!.bodies.find((b) => b.name === name)!;
/** The top face of `name` (its extrude's role "top"), by index. */
const topOf = (name: string) => bodyView(name).faces.findIndex((f) => f.ref?.role === "top");

describe("Appearance dialog", () => {
  // Value: protects=SOLID › MODIFY › Appearance (A) opens upstream's dialog on the selected bodies, is off with no body,
  // a body clicked goes into Bodies and out again, and OK lands one appearance.assign that the body then shows;
  // fails_when=the button stays "not ported", the selection is ignored, or the look never reaches the body view;
  // why_new=AP1; seam=actions start/disabledReason, pickBody, appearanceCall, BodyView.looks; no_claim=the drawing (WebGL).
  it("opens on the selected bodies, takes body picks, and lands the look", async () => {
    await connected();
    expect(disabledReason("appearance.assign")).toBe("there is no body to give a look yet");
    await two();
    expect(disabledReason("appearance.assign")).toBeNull();
    useStore.getState().select({ kind: "body", body: "Base" });
    await start("appearance.assign");
    expect(dialog()).toMatchObject({ faces: false, bodies: ["Base"], picks: [], look: "Aluminum - Satin", color: "#ccd0d6", opacity: "1" });
    pickBody("Lid");
    expect(dialog().bodies).toEqual(["Base", "Lid"]);
    pickBody("Base");
    expect(dialog().bodies).toEqual(["Lid"]);
    useStore.getState().patchDialog(chooseLook(dialog(), "ABS - Red"));
    const call = appearanceCall(dialog());
    expect(call).toEqual({ op: "execute", id: "appearance.assign", params: { bodies: ["Lid"], appearance: "ABS - Red" } });
    const before = useStore.getState().snapshot!.state.revision;
    await mutated(call as Exclude<typeof call, string>, "red lid");
    expect(useStore.getState().snapshot!.state.revision).toBe(before + 1);
    expect(bodyView("Lid").looks).toEqual({ body: { name: "ABS - Red", color: "#c42828", opacity: 1 }, faces: [] });
    expect(bodyView("Base").looks).toBeUndefined();
    // Opened again on the Lid, the dialog starts from the look it has.
    useStore.getState().openDialog(null);
    useStore.getState().select({ kind: "body", body: "Lid" });
    await start("appearance.assign");
    expect(dialog()).toMatchObject({ look: "ABS - Red", color: "#c42828" });
    const html = renderToStaticMarkup(createElement(AppearanceDialog, { d: dialog() }));
    for (const row of ["APPEARANCE", "Apply to", "Lid", "ABS - Red", "Opacity", "Remove Override"]) expect(html).toContain(row);
  });

  it("still lands nothing on OK after an agent renamed a body it opened on", async () => {
    await connected();
    await two();
    await mutated({ op: "execute", id: "appearance.assign", params: { bodies: ["Lid"], appearance: "ABS - Red" } }, "red lid");
    const step = useStore.getState().snapshot!.state.bodies.find((b) => b.name === "Lid")!.step;
    for (const sel of [[{ kind: "body", body: "Lid" }, { kind: "body", body: "Base" }], [{ kind: "face", body: "Lid", index: topOf("Lid") }]] as const) {
      const name = bodyView("Lid") ? "Lid" : "Cover";
      useStore.setState({ selection: sel.map((x) => ({ ...x })) });
      await start("appearance.assign");
      expect(unchanged(dialog())).toBe(true);
      await mutated({ op: "amend", stepId: step, params: { name: "Cover" } }, "another name");
      expect(JSON.stringify([dialog().bodies, dialog().picks])).toContain("Cover");
      expect(unchanged(dialog())).toBe(true);
      // Changed by hand and back again, it shows what it opened on.
      const was = dialog().opacity;
      useStore.getState().patchDialog({ opacity: "0.5" });
      expect(unchanged(dialog())).toBe(false);
      await mutated({ op: "amend", stepId: step, params: { name: "Lid" } }, "its first name");
      useStore.getState().patchDialog({ opacity: was });
      expect(unchanged(dialog())).toBe(true);
      useStore.getState().openDialog(null);
      expect(name).toBe("Lid");
    }
  });

  // Value: protects=Apply to Faces: a selected face opens the dialog on faces, named by its step and role (so a rename
  // or an edit upstream keeps it), a face clicked again comes out, and a colour typed by hand is a Custom look;
  // fails_when=faces go by index (which an edit renumbers), or a hand colour is sent under a library name;
  // why_new=AP1; seam=newAppearanceDialog, facePick, toggleFace, appearanceCall; no_claim=the viewport's ray pick.
  it("picks faces by step and role and sends a hand colour as Custom", async () => {
    await two();
    const top = topOf("Base");
    useStore.getState().select({ kind: "face", body: "Base", index: top });
    await start("appearance.assign");
    const d = dialog();
    expect(d.faces).toBe(true);
    expect(d.picks).toHaveLength(1);
    const ref = bodyView("Base").faces[top]!.ref!;
    expect(d.picks[0]!.spot).toEqual({ step: ref.step, role: ref.role });
    const custom = { ...d, color: "#123456", opacity: "0.5", look: null };
    expect(appearanceCall(custom)).toEqual({ op: "execute", id: "appearance.assign", params: { faces: [{ step: ref.step, role: ref.role }], color: "#123456", opacity: 0.5 } });
    const r = await mutated(appearanceCall(custom) as never, "a see-through top");
    expect(r.appearance).toBeDefined();
    expect(bodyView("Base").looks!.faces).toEqual([[top, { name: "Custom", color: "#123456", opacity: 0.5 }]]);
    // The same face clicked again comes out; then there is nothing to send.
    const again = facePick(bodyView("Base"), top, undefined)!;
    expect(toggleFace(d, again).picks).toEqual([]);
    expect(appearanceCall(toggleFace(d, again))).toBe("select faces");
    // Remove Override sends the face back to what is under it.
    const clear = removeOverrideCall(d);
    await mutated(clear as never, "the top back");
    expect(bodyView("Base").looks).toBeUndefined();
  });

  // Value: protects=the dialog's live preview: the look shows on the preview's body before OK, without an error (OK
  // waits for a clean preview of the current fields), and nothing lands until OK; fails_when=a preview of a property
  // step fails or lands an entry, so OK never enables; why_new=AP1; seam=requestPreview over appearance.assign;
  // no_claim=the drawing.
  it("previews the look before OK and lands nothing until then", async () => {
    await two();
    useStore.getState().select({ kind: "body", body: "Lid" });
    await start("appearance.assign");
    const d = chooseLook(dialog(), "Glass - Clear");
    const call = appearanceCall(d);
    if (typeof call === "string") throw new Error(call);
    const before = useStore.getState().snapshot!.state.revision;
    useStore.getState().requestPreview(call);
    for (let i = 0; i < 50 && useStore.getState().previewFor === null && useStore.getState().previewError === null; i++) await new Promise((r) => setTimeout(r, 10));
    const s = useStore.getState();
    expect(s.previewError).toBeNull();
    expect(s.preview!.snapshot.bodies.find((b) => b.name === "Lid")!.looks).toEqual({ body: { name: "Glass - Clear", color: "#bedce4", opacity: 0.25 }, faces: [] });
    // The body's mesh is the committed one, so the view draws it untinted, in the previewed look (previewLooks).
    expect(s.preview!.snapshot.bodies.find((b) => b.name === "Lid")!.meshId).toBe(bodyView("Lid").meshId);
    expect(s.snapshot!.state.revision).toBe(before);
    expect(bodyView("Lid").looks).toBeUndefined();
  });

  // Value: protects=the fields read as upstream's: opacity 0 to 1, a library look sent by name only while its colour
  // and opacity are the library's; fails_when=a stray opacity is sent, or "ABS - Red" is sent for a changed colour;
  // why_new=AP1; seam=parseOpacity, appearanceCall, toggleBody; no_claim=none.
  it("reads opacity and colour as upstream's dialog does", () => {
    const d: AppearanceState = { kind: "appearance", faces: false, bodies: ["A"], picks: [], look: "Glass - Clear", color: "#bedce4", opacity: "0.25" };
    expect(appearanceCall(d)).toEqual({ op: "execute", id: "appearance.assign", params: { bodies: ["A"], appearance: "Glass - Clear" } });
    expect(appearanceCall({ ...d, opacity: "0.3" })).toEqual({ op: "execute", id: "appearance.assign", params: { bodies: ["A"], color: "#bedce4", opacity: 0.3 } });
    expect(appearanceCall({ ...d, opacity: "1.5" })).toBe("Opacity must be a number from 0 to 1");
    expect(appearanceCall({ ...d, color: "red" })).toBe("Color must be #rrggbb");
    expect(appearanceCall(toggleBody(d, "A"))).toBe("select bodies");
    expect([parseOpacity(".5"), parseOpacity("1"), parseOpacity("-0"), parseOpacity("x")]).toEqual([0.5, 1, null, null]);
    expect(newAppearanceDialog([], [], () => undefined)).toMatchObject({ faces: false, bodies: [], look: "Aluminum - Satin" });
    // A body whose look carries a library name at another opacity opens as Custom, so the list never names a look whose
    // colour or opacity the fields do not show.
    const glass = { name: "A", step: "s", maker: "s", meshId: "m", faces: [], edges: [], vertices: [], looks: { body: { name: "Glass - Clear", color: "#bedce4", opacity: 0.5 }, faces: [] } };
    expect(newAppearanceDialog([{ kind: "body", body: "A" }], [glass], () => undefined)).toMatchObject({ look: null, color: "#bedce4", opacity: "0.5" });
  });

  // Value: protects=a named look outside the library (a copied or an imported one) keeps its name when the dialog is
  // accepted on another body with its colour untouched, accepting what the dialog opened on lands no step, and a long
  // selection's intents stay within MAX_INTENT_CHARS; fails_when=OK sends only the colour (the look becomes Custom), an
  // unchanged OK assigns the shown look to the body (hiding what its file gave its faces), or the body names are joined
  // whole and the mutation is refused at /intent; why_new=the 2026-12-20 Codex review, findings 11 and 12;
  // seam=newAppearanceDialog's named and opened, appearanceCall, unchanged, appearanceIntent; no_claim=none.
  it("keeps a named look's name, lands nothing unchanged, and keeps intents short", async () => {
    await two();
    await mutated({ op: "execute", id: "appearance.assign", params: { bodies: ["Base"], color: "#123456", name: "Customer blue" } } as never, "a named blue");
    useStore.getState().select({ kind: "body", body: "Base" });
    await start("appearance.assign");
    expect(unchanged(dialog())).toBe(true);
    pickBody("Lid");
    expect(unchanged(dialog())).toBe(false);
    expect(appearanceCall(dialog())).toEqual({ op: "execute", id: "appearance.assign", params: { bodies: ["Base", "Lid"], appearance: "Customer blue", color: "#123456", opacity: 1 } });
    expect(appearanceIntent(dialog())).toBe("appearance Customer blue on Base, Lid");
    // Retinted, it is Custom again.
    useStore.getState().patchDialog({ color: "#654321", look: null });
    expect(appearanceCall(dialog())).toMatchObject({ params: { color: "#654321", opacity: 1 } });
    expect((appearanceCall(dialog()) as { params: Record<string, unknown> }).params["appearance"]).toBeUndefined();
    const many = { ...dialog(), bodies: Array.from({ length: 6 }, (_, i) => `${"b".repeat(185)}${i}`) };
    expect(appearanceIntent(many)).toBe("appearance #654321 on 6 bodies");
    expect(removeOverrideIntent(many)).toBe("remove the appearance override on 6 bodies");
  });
});

describe("drawing looks", () => {
  /** Three faces of one triangle each. */
  const mesh: DisplayTessellation = {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1, 2, 0, 0, 3, 0, 0, 2, 1, 0]),
    normals: new Float32Array(27),
    indices: new Uint32Array([0, 1, 2, 3, 4, 5, 6, 7, 8]),
    faces: [
      { start: 0, count: 3, center: [0, 0, 0] },
      { start: 3, count: 3, center: [0, 0, 1] },
      { start: 6, count: 3, center: [2, 0, 0] },
    ],
  } as unknown as DisplayTessellation;

  // Value: protects=upstream's draw order: a face's own look, else its body's, else the theme colour; faces of one look
  // drawn as one group; a see-through look at least MIN_ALPHA; nothing changed for a body with no looks;
  // fails_when=a face look leaks to the body, or a body with no looks is drawn in groups; why_new=AP1; seam=lookGroups,
  // pointOnFace; no_claim=the shader.
  it("groups faces by the look each shows", () => {
    expect(lookGroups(mesh, undefined, "#888888")).toBeNull();
    expect(lookGroups(mesh, { body: null, faces: [] }, "#888888")).toBeNull();
    const g = lookGroups(mesh, { body: null, faces: [[1, { name: "Glass - Clear", color: "#bedce4", opacity: 0.01 }]] }, "#888888")!;
    expect(g.map((x) => [x.color, x.opacity, [...x.indices]])).toEqual([
      ["#888888", 1, [0, 1, 2, 6, 7, 8]],
      ["#bedce4", MIN_ALPHA, [3, 4, 5]],
    ]);
    const b = lookGroups(mesh, { body: { name: "ABS - Red", color: "#c42828", opacity: 1 }, faces: [[2, { name: "Custom", color: "#123456", opacity: 1 }]] }, "#888888")!;
    expect(b.map((x) => [x.color, [...x.indices]])).toEqual([
      ["#c42828", [0, 1, 2, 3, 4, 5]],
      ["#123456", [6, 7, 8]],
    ]);
    const p = pointOnFace(mesh, 2)!;
    expect(p.map((v) => +v.toFixed(6))).toEqual([2.333333, 0.333333, 0]);
  });
});
