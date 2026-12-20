// @vitest-environment happy-dom
// File › Export STEP… in the app (src/ui/stepFile.ts exportStep): the file it made and could not save yet (the picker
// refused for want of a recent click) is kept for the next Export STEP of the same design only, never handed to a
// design opened since.

import { afterEach, describe, expect, it } from "vitest";
import { openFile, setFileIO } from "../src/ui/file";
import { exportStep } from "../src/ui/stepFile";
import { kernel } from "./support";
import { connected, mutated } from "./ui-support";

afterEach(() => setFileIO(null));

/** The log of a design of one body, Block, 40 × 30 × `height`. */
async function blockLog(height: number): Promise<Uint8Array> {
  const rt = await connected();
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "the block's sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the outline");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  await mutated({ op: "solid.extrude", params: { distance: height, name: "Block" } }, "Block");
  const log = rt.handle({ kind: "log" });
  if (log.kind !== "log") throw new Error(log.kind);
  return new TextEncoder().encode(log.log);
}

describe("File › Export STEP…", () => {
  // Value: protects=the STEP file made for one design is saved for that design only: a copy of the file changed
  // elsewhere, opened under the same name, has the same step ids, revision and bodies, and still gets a file of its own;
  // fails_when=the cache is keyed on the design's revision, step ids, bodies and name alone, and the second design
  // saves the first one's file; why_new=the 2026-12-20 outside review; seam=exportStep's kept file over openFile;
  // no_claim=what the picker shows.
  it("makes the file again for a design opened since the last one was kept", async () => {
    const low = await blockLog(10);
    const lowText = new TextDecoder().decode(low);
    expect(lowText).toContain('"distance":10');
    const high = new TextEncoder().encode(lowText.replace('"distance":10', '"distance":25'));
    let saved: Uint8Array | null = null;
    let refuse = true;
    setFileIO({
      pick: async () => null,
      save: async (name, bytes) => {
        if (refuse) throw Object.assign(new Error("no recent click"), { name: "NotAllowedError" });
        saved = bytes;
        return { name, handle: null };
      },
      confirm: () => true,
    });
    await connected();
    expect(await openFile({ name: "part.jsonl", bytes: low })).toBe(true);
    await exportStep();
    expect(saved).toBeNull();
    expect(await openFile({ name: "part.jsonl", bytes: high })).toBe(true);
    refuse = false;
    await exportStep();
    expect(saved).not.toBeNull();
    const [shape] = kernel.readStep(saved!, "z").shapes;
    expect(Math.round(kernel.measure(shape!.body).volume_mm3!)).toBe(40 * 30 * 25);
  });
});
