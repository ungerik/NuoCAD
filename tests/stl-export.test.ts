// file.save_mesh (step M4 of docs/plans/2026-11-18-extensions-mesh-assemblies.md; upstream crates/engine/src/cmd/file.rs
// save_mesh and crates/io/src/lib.rs stl_binary, stl_ascii and MeshQuality at 0d753a903ace19a2d8c0ddee6f98d845df70b223),
// called through PilotCadOps as an agent calls it: the bodies as an STL file from the print tessellation, returned as
// data for the app to save. The files are read back here by a reader of the STL layout itself (84-byte header and count,
// 50 bytes a facet; `solid … endsolid` text), so a writer bug cannot hide behind a reader that shares its code.

import { drawRectangle, type Sketch } from "replicad";
import { describe, expect, it } from "vitest";
import type { Body, GeometryKernel } from "../src/kernel/types.js";
import { PilotCadOps } from "../src/ops/cadops.js";
import { chordFor, type SavedMesh } from "../src/ops/commands/file.save_mesh.js";
import { binaryStlBytes, f32Text, fromBase64, stlAscii, stlBinary, stlHeader, toBase64 } from "../src/ops/stl.js";
import { box, kernel, kernelReads, meta, must, refused, solver } from "./support.js";

type Facet = { normal: number[]; corners: number[][] };

/** A binary STL's header text, its stored count and its facets. */
function readBinary(bytes: Uint8Array): { header: string; count: number; facets: Facet[] } {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const header = String.fromCharCode(...bytes.subarray(0, 80));
  const count = v.getUint32(80, true);
  const facets: Facet[] = [];
  for (let at = 84; at + 50 <= bytes.length; at += 50) {
    const f = (k: number) => v.getFloat32(at + 4 * k, true);
    facets.push({ normal: [f(0), f(1), f(2)], corners: [[f(3), f(4), f(5)], [f(6), f(7), f(8)], [f(9), f(10), f(11)]] });
  }
  return { header, count, facets };
}

/** An ASCII STL's solid name and facets; throws when the text is not one well-formed solid. */
function readAscii(text: string): { name: string; facets: Facet[] } {
  const lines = text.trimEnd().split("\n").map((l) => l.trim());
  const name = /^solid (\S+)$/.exec(lines[0]!)![1]!;
  expect(lines.at(-1)).toBe(`endsolid ${name}`);
  const nums = (l: string, head: string) => {
    expect(l.startsWith(head)).toBe(true);
    // Read into float32, as an STL reader stores them: each number printed reads back as that float32.
    return l.slice(head.length).trim().split(" ").map((x) => Math.fround(Number(x)));
  };
  const facets: Facet[] = [];
  for (let i = 1; i < lines.length - 1; i += 7) {
    const normal = nums(lines[i]!, "facet normal");
    expect(lines[i + 1]).toBe("outer loop");
    const corners = [nums(lines[i + 2]!, "vertex"), nums(lines[i + 3]!, "vertex"), nums(lines[i + 4]!, "vertex")];
    expect(lines[i + 5]).toBe("endloop");
    expect(lines[i + 6]).toBe("endfacet");
    facets.push({ normal, corners });
  }
  return { name, facets };
}

/** The volume the facets enclose (divergence theorem): positive when they face out. */
function enclosed(facets: readonly Facet[]): number {
  let v = 0;
  for (const { corners: [a, b, c] } of facets) v += a![0]! * (b![1]! * c![2]! - b![2]! * c![1]!) - a![1]! * (b![0]! * c![2]! - b![2]! * c![0]!) + a![2]! * (b![0]! * c![1]! - b![1]! * c![0]!);
  return v / 6;
}

const binaryOf = (r: SavedMesh) => {
  expect(r.encoding).toBe("base64");
  return fromBase64(r.data);
};

/** A cylinder of radius 12 and height 40 on XY, centred at (20, 20), named Pin. */
function pin(ops: PilotCadOps) {
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "the pin's sketch")));
  must(ops.sketch.circleCenter({ center: [20, 20], radius: 12 }, meta(ops, "its section")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.solid.extrude({ distance: 40, name: "Pin" }, meta(ops, "the pin")));
}

describe("file.save_mesh", () => {
  // Value: protects=a binary STL as upstream writes one: an 80-byte header, the facet count, 50 bytes a facet, every
  // corner on the body and every facet facing out; the read appends nothing; fails_when=the count or size is off, the
  // header starts with "solid" (readers would take it for ASCII), the winding is flipped, or the export lands a log
  // entry; why_new=M4, no export of bodies existed; seam=Replayer.printMesh (the kernel's print tessellation);
  // no_claim=how a slicer reads it.
  it("writes a box as a 12-facet binary STL with its unit in the header, and lands nothing", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops); // 40 × 30 × 20, "Box"
    const before = ops.getState().revision;
    const r = must(ops.file.saveMesh());
    expect(ops.getState().revision).toBe(before);
    expect(r).toMatchObject({ format: "StlBinary", units: "mm", name: "Box", triangles: 12, bytes: binaryStlBytes(12) });
    expect(r.bodies).toEqual([{ name: "Box", triangles: 12, chord: Math.hypot(40, 30, 20) * 2e-4 }]);
    const bytes = binaryOf(r);
    expect(bytes.length).toBe(84 + 50 * 12);
    const { header, count, facets } = readBinary(bytes);
    expect(header.trimEnd()).toBe("NuoCAD STL Box units=mm");
    expect(header.startsWith("solid")).toBe(false);
    expect(count).toBe(12);
    for (const f of facets) {
      for (const c of f.corners) {
        expect([0, 40]).toContain(c[0]);
        expect([0, 30]).toContain(c[1]);
        expect([0, 20]).toContain(c[2]);
      }
      expect(Math.hypot(...f.normal)).toBeCloseTo(1, 6);
    }
    expect(enclosed(facets)).toBeCloseTo(40 * 30 * 20, 3);
  });

  // Value: protects=an ASCII STL holds the very facets the binary one does (one solid, named, the same numbers to the
  // bit) and reads back; fails_when=the ASCII writer rounds differently, drops facets or writes malformed blocks;
  // why_new=the dialog's ASCII choice; seam=none; no_claim=readers that need a space-free name (the name is one word).
  it("writes ASCII that reads back to the binary file's facets", () => {
    const ops = new PilotCadOps(kernel, solver);
    pin(ops);
    const bin = readBinary(binaryOf(must(ops.file.saveMesh({ name: "my pin" }))));
    const r = must(ops.file.saveMesh({ ascii: true, name: "my pin" }));
    expect(r).toMatchObject({ format: "StlAscii", encoding: "text", name: "mypin" });
    expect(r.bytes).toBe(r.data.length);
    const text = readAscii(r.data);
    expect(text.name).toBe("mypin");
    expect(text.facets.length).toBe(r.triangles);
    expect(text.facets).toEqual(bin.facets);
    expect(bin.header.trimEnd()).toBe("NuoCAD STL mypin units=mm");
  });

  // Value: protects=the chord tolerance sets the triangle count as upstream's does: a finer chord or quality gives more
  // facets, every facet stays within the chord of the exact cylinder, and the enclosed volume within area × chord of
  // the exact one; fails_when=chord or quality is ignored, the share of the body's size is wrong, or the mesh strays
  // past the tolerance; why_new=the dialog's tolerance field; seam=the kernel's print tessellation (OCCT's linear
  // deflection, with its fixed 0.3 rad angular deflection); no_claim=OCCT's exact counts (bounds only).
  it("meshes finer for a finer chord or quality, within the chord of the exact surface", () => {
    const ops = new PilotCadOps(kernel, solver);
    pin(ops);
    const exact = Math.PI * 144 * 40;
    const area = 2 * Math.PI * 144 + 2 * Math.PI * 12 * 40;
    const counts: number[] = [];
    for (const chord of [0.1, 0.01, 0.001]) {
      const r = must(ops.file.saveMesh({ chord }));
      expect(r.bodies[0]!.chord).toBe(chord);
      const { facets } = readBinary(binaryOf(r));
      counts.push(facets.length);
      expect(Math.abs(enclosed(facets) - exact)).toBeLessThan(area * chord);
      // Every corner on the cylinder (radius 12 about x = y = 20) or inside it on a cap; every side facet's centre
      // within the chord of the wall (f32 corners: a few µm of slack).
      for (const f of facets) {
        for (const c of f.corners) expect(Math.hypot(c[0]! - 20, c[1]! - 20)).toBeLessThanOrEqual(12 + 1e-4);
        const vertical = Math.abs(f.normal[2]!) < 1e-3;
        if (vertical) {
          const mid = [0, 1].map((k) => (f.corners[0]![k]! + f.corners[1]![k]! + f.corners[2]![k]!) / 3);
          expect(12 - Math.hypot(mid[0]! - 20, mid[1]! - 20)).toBeLessThanOrEqual(chord + 1e-4);
        }
      }
    }
    expect(counts[0]!).toBeLessThan(counts[1]!);
    expect(counts[1]!).toBeLessThan(counts[2]!);
    // Qualities: shares of the body's box diagonal (2e-4, 5e-5, 1e-5), never under 0.001 mm.
    const diag = Math.hypot(24, 24, 40);
    const q = (quality: "standard" | "fine" | "finest") => must(ops.file.saveMesh({ quality }));
    const [standard, fine, finest] = [q("standard"), q("fine"), q("finest")];
    expect(standard.bodies[0]!.chord).toBeCloseTo(diag * 2e-4, 12);
    expect(fine.bodies[0]!.chord).toBeCloseTo(diag * 5e-5, 12);
    expect(finest.bodies[0]!.chord).toBe(chordFor("finest", diag));
    expect(finest.bodies[0]!.chord).toBe(0.001); // 56.6 mm × 1e-5 is under the floor
    expect(standard.triangles).toBeLessThan(fine.triangles);
    expect(fine.triangles).toBeLessThanOrEqual(finest.triangles);
    expect(must(ops.file.saveMesh({ quality: " FINE " } as never)).triangles).toBe(fine.triangles); // ASCII case ignored, as upstream
  });

  // Value: protects=the export's unit is explicit (docs/design.md: units are explicit on export; STL has no unit field):
  // the coordinates are scaled to it and the header names it; fails_when=units is ignored or scales the wrong way;
  // why_new=NuoCAD's `units`, which upstream lacks; seam=none; no_claim=none beyond protects.
  it("scales the coordinates to the unit asked for and names it", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { p1: [25.4, 50.8], distance: 12.7 });
    const inch = readBinary(binaryOf(must(ops.file.saveMesh({ units: "in" }))));
    expect(inch.header.trimEnd()).toBe("NuoCAD STL Box units=in");
    const coords = new Set(inch.facets.flatMap((f) => f.corners.flat()));
    expect([...coords].sort()).toEqual([0, 0.5, 1, 2].map(Math.fround));
    const metres = readAscii(must(ops.file.saveMesh({ units: "M", ascii: true } as never)).data);
    expect(Math.max(...metres.facets.flatMap((f) => f.corners.flat()))).toBe(Math.fround(0.0508));
  });

  // Value: protects=`bodies` picks bodies by name, in the design's order, all into one solid; fails_when=a body is
  // dropped or doubled, or an unknown name is ignored; why_new=the dialog's Selected and Visible bodies; seam=none;
  // no_claim=components (not ported).
  it("saves the bodies named, and refuses a name that is no body", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops);
    pin(ops);
    const both = must(ops.file.saveMesh({ bodies: ["Pin", "Box", "Pin"] }));
    expect(both.bodies.map((b) => b.name)).toEqual(["Box", "Pin"]);
    expect(both.triangles).toBe(both.bodies[0]!.triangles + both.bodies[1]!.triangles);
    expect(both.name).toBe("design");
    expect(must(ops.file.saveMesh({ bodies: ["Pin"] })).name).toBe("Pin");
    const r = refused(ops.file.saveMesh({ bodies: ["Box", "Lid"] }), "UnresolvedReference");
    expect(r.what).toContain("Lid");
    expect(r.context).toMatchObject({ pointer: "/bodies/1", candidates: ["Box", "Pin"] });
  });

  // Value: protects=upstream's parameter refusals, worded for an agent: a path (the core writes no files), quality and
  // chord together, a chord out of 0.001..1000, a format not ported, an unported upstream key, a design with no body;
  // fails_when=a bad value is clamped or ignored instead of refused; why_new=M4; seam=the registry's schema check;
  // no_claim=upstream's exact wording (NuoCAD's BadParams form).
  it("refuses out-of-range and unported parameters with a reason", () => {
    const ops = new PilotCadOps(kernel, solver);
    expect(refused(ops.file.saveMesh(), "Disabled").what).toContain("no body");
    box(ops);
    const bad = (params: Record<string, unknown>, pointer: string) => expect(refused(ops.file.saveMesh(params as never), "BadParams").context).toMatchObject({ pointer });
    bad({ path: "part.stl" }, "/path");
    bad({ quality: "fine", chord: 0.1 }, "/chord");
    bad({ chord: 0 }, "/chord");
    bad({ chord: 0.0009 }, "/chord");
    bad({ chord: 1001 }, "/chord");
    bad({ chord: Number.NaN }, "/chord");
    bad({ quality: "draft" }, "/quality");
    bad({ format: "3mf" }, "/format");
    bad({ units: "yd" }, "/units");
    bad({ ascii: "yes" }, "/ascii");
    bad({ slicer: "prusa" }, "/slicer");
    bad({ lay_on_print_faces: true }, "/lay_on_print_faces");
    expect(refused(ops.file.saveMesh({ chord: 2000 } as never), "BadParams").what).toContain("0.001 to 1000");
    // Null is the key left out, as upstream reads it.
    expect(must(ops.file.saveMesh({ path: null, format: null, quality: null, chord: null, units: null, ascii: null, bodies: null, name: null })).triangles).toBe(12);
    expect(must(ops.file.saveMesh({ format: "STL" } as never)).format).toBe("StlBinary");
  });

  // Value: protects=export is gated (owner decision 2026-11-19, docs/design.md:1504): refused while a step fails or is
  // skipped behind one, naming them, and allowed again once repaired; fails_when=the gate is dropped or misses a
  // skipped dependent; why_new=M4 joins the gated exports; seam=dxfops.ts exportGateError; no_claim=assertions.
  it("is refused while a step does not build, naming the steps", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops);
    const vertical = ["side:l1|side:l2", "side:l2|side:l3", "side:l3|side:l4", "side:l1|side:l4"];
    const corners = must(ops.solid.fillet({ edges: vertical.map((role) => ({ step: extrude.feature, role })), radius: 5 }, meta(ops, "round the corners")));
    const all = must(ops.solid.fillet({ edges: { all: corners.feature }, radius: 1 }, meta(ops, "then soften every edge")));
    must(ops.file.saveMesh());
    must(ops.amend(corners.feature, { radius: 50 }, meta(ops, "a radius that cannot fit")));
    const r = refused(ops.file.saveMesh({ ascii: true }), "Disabled");
    expect(r.what).toContain("file.save_mesh is not available");
    expect(r.what).toContain(`${corners.feature} ("round the corners") failed`);
    expect(r.what).toContain(`${all.feature} ("then soften every edge") skipped`);
    must(ops.amend(corners.feature, { radius: 5 }, meta(ops, "back to a radius that fits")));
    expect(must(ops.file.saveMesh()).triangles).toBeGreaterThan(12);
  });

  // Value: protects=a body whose mesh is not closed (an open surface) is refused with upstream's reason, never written
  // as a solid; fails_when=the kernel's refusal escapes as a throw or the export writes the open mesh; why_new=
  // docs/plans/2026-12-07-surfaces.md:25,68 (STL refuses a surface); seam=a kernel whose print tessellation is handed an
  // open replicad face (no command builds a surface yet); no_claim=surface bodies themselves (S1).
  it("refuses a body whose mesh is not closed, with upstream's reason", () => {
    const face = { __brand: "Body", shape: (drawRectangle(10, 10).sketchOnPlane("XY") as Sketch).face() } as unknown as Body;
    const openPrint: GeometryKernel = {
      ...kernelReads(kernel),
      extrude: (...a) => kernel.extrude(...a),
      fillet: (...a) => kernel.fillet(...a),
      measure: (b) => kernel.measure(b),
      topology: (b) => kernel.topology(b),
      tessellate: ((b: Body, p: "display" | "print", t?: number) => kernel.tessellate(p === "print" ? face : b, p, t)) as GeometryKernel["tessellate"],
    };
    const ops = new PilotCadOps(openPrint, solver);
    box(ops);
    const r = refused(ops.file.saveMesh(), "KernelFailed");
    expect(r.what).toBe("file.save_mesh: Box: the mesh written is not a clean closed surface (4 open edges, 0 edges run twice the same way); STL export takes closed solids only, as a slicer would report or repair it");
  });
});

describe("STL writers", () => {
  // Value: protects=upstream's f32 rule: a facet whose corners meet at 32-bit precision is left out and the stored count
  // is the number written; a coordinate prints as the shortest decimal that reads back as its f32, in `{:e}` form;
  // fails_when=the count includes dropped facets or ASCII prints 64-bit noise; why_new=the writers; seam=none;
  // no_claim=none beyond protects.
  it("drops facets that collapse at f32, counts what it writes, and prints f32 shortest", () => {
    const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0, 1e-9, 0, 0];
    const mesh = { positions, indices: [0, 1, 2, 0, 3, 2] }; // the second collapses: 1e-9 and 0 differ, yet not …
    const tiny = { positions: [1, 1, 1, 1 + 1e-9, 1, 1, 1, 2, 1], indices: [0, 1, 2] }; // 1 + 1e-9 is 1 in f32
    const { bytes, triangles } = stlBinary([mesh, tiny], "t");
    expect(triangles).toBe(2);
    expect(readBinary(bytes).count).toBe(2);
    expect(bytes.length).toBe(binaryStlBytes(2));
    expect(stlAscii([tiny], "t").triangles).toBe(0);
    expect([f32Text(40), f32Text(-0.5), f32Text(0.1), f32Text(0), f32Text(Math.fround(1 / 3))]).toEqual(["4e1", "-5e-1", "1e-1", "0e0", "3.3333334e-1"]);
    expect(stlHeader("x".repeat(100), "mm").length).toBe(80);
    const all = new Uint8Array(70_000).map((_, i) => i * 7);
    expect(fromBase64(toBase64(all))).toEqual(all);
  });
});
