// @vitest-environment happy-dom
// The Measure dialog (src/ui/dialogs/Dialogs.tsx MeasureDialog, upstream dialogs.rs:2107-2192) rendered under happy-dom
// with the app's store, its snapshot taken from an in-process CadRuntime: what it shows for a surface body, which has
// no volume and no centre of mass (upstream measure_sheet), and for the solid thickened from it.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { OpCall } from "../src/runtime/protocol";
import { CadRuntime } from "../src/runtime/runtime";
import { DialogDock } from "../src/ui/dialogs/Dialogs";
import { useStore } from "../src/ui/store";
import { kernel, solver } from "./support";

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
  document.body.innerHTML = "";
  useStore.setState({ dialog: null, snapshot: null });
});

/** The Measure dialog's rows for `body`, rendered from `rt`'s snapshot: label to value. */
function measureRows(rt: CadRuntime, body: string): Map<string, string> {
  useStore.setState({ snapshot: rt.snapshot(), dialog: { kind: "measure", items: [{ kind: "body", body }] } });
  host = document.createElement("div");
  host.className = "app";
  document.body.append(host);
  const r = createRoot(host);
  root = r;
  act(() => r.render(createElement(DialogDock)));
  const block = host.querySelector(".measures > div")!;
  expect(block.querySelector("b")!.textContent).toBe(body);
  const rows = [...block.querySelectorAll(":scope > div")].map((d) => {
    const k = d.querySelector(".k")!.textContent!;
    return [k, d.textContent!.slice(k.length)] as const;
  });
  act(() => r.unmount());
  root = null;
  host.remove();
  host = null;
  return new Map(rows);
}

describe("the Measure dialog", () => {
  // Value: protects=Measure on a surface body says it has no volume ("none (a surface body)") and leaves out the centre
  // of mass row, and on the solid thickened from it shows both; fails_when=the dialog formats a null volume or maps a
  // null centre of mass, so opening Measure on a sheet throws and takes the dock down (the S1 measure change);
  // why_new=no test rendered MeasureDialog; seam=the runtime protocol and the app store; no_claim=picking the body in
  // the viewport (the dialog's items are set in the store).
  it("shows a surface body's missing volume and no centre of mass, and the thickened solid's", () => {
    const rt = new CadRuntime(kernel, solver);
    const mutate = (call: OpCall, intent: string) => {
      const r = rt.handle({ kind: "mutate", mutation: { call, intent, expectedRevision: rt.ops.getState().revision } });
      if (r.kind !== "mutated" || !r.ok) throw new Error(`unexpected ${JSON.stringify(r).slice(0, 200)}`);
    };
    mutate({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    mutate({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [10, 0]] } }, "a line");
    mutate({ op: "sketch.finish", params: {} }, "done");
    mutate({ op: "execute", id: "surface.extrude", params: { curves: ["l1"], distance: 5, name: "Sheet" } }, "a wall");
    mutate({ op: "execute", id: "surface.thicken", params: { bodies: ["Sheet"], thickness: 2, name: "Slab" } }, "a slab");
    // The 10 × 5 wall: 50 mm², flat in y.
    const sheet = measureRows(rt, "Sheet");
    expect([...sheet.keys()]).toEqual(["Volume", "Area", "Size", "Faces / edges"]);
    expect(sheet.get("Volume")).toBe("none (a surface body)");
    expect(sheet.get("Area")).toBe("50.00 mm²");
    expect(sheet.get("Size")).toBe("10.00 × 0.00 × 5.00 mm");
    expect(sheet.get("Faces / edges")).toBe("1 / 4");
    // Thickened by 2 against y: 10 × 2 × 5, its centre of mass at (5, -1, 2.5).
    const slab = measureRows(rt, "Slab");
    expect([...slab.keys()]).toEqual(["Volume", "Area", "Centre of mass", "Size", "Faces / edges"]);
    expect(slab.get("Volume")).toBe("100.00 mm³");
    expect(slab.get("Centre of mass")).toBe("5.00, -1.00, 2.50");
    expect(slab.get("Size")).toBe("10.00 × 2.00 × 5.00 mm");
  });
});
