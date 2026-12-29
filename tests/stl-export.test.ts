// file.save_mesh (step M4 of docs/plans/2026-11-18-extensions-mesh-assemblies.md; upstream crates/engine/src/cmd/file.rs
// save_mesh and crates/io/src/lib.rs stl_binary, stl_ascii and MeshQuality at 0d753a903ace19a2d8c0ddee6f98d845df70b223),
// called through PilotCadOps as an agent calls it: the bodies as an STL file from the print tessellation, returned as
// data for the app to save. The files are read back here by a reader of the STL layout itself (84-byte header and count,
// 50 bytes a facet; `solid … endsolid` text), and of a 3MF package (upstream crates/io/src/threemf.rs write_3mf), so a
// writer bug cannot hide behind a reader that shares its code.

import { unzipSync } from "fflate";
import { drawRectangle, type Sketch } from "replicad";
import { describe, expect, it } from "vitest";
import { KernelFailure, type Body, type GeometryKernel } from "../src/kernel/types.js";
import { PilotCadOps } from "../src/ops/cadops.js";
import { chordFor, type SavedMesh } from "../src/ops/commands/file.save_mesh.js";
import { binaryStlBytes, f32Text, fromBase64, stlAscii, stlBinary, stlHeader, toBase64 } from "../src/ops/stl.js";
import { f32Plain, modelXml, write3mf, xmlText } from "../src/ops/threemf.js";
import { cleanNote, cleanText } from "../src/ops/unicode.js";
import { svgElements } from "../src/sketch/svg.js";
import { box, kernel, kernelReads, meta, must, onReplicad, refused, solver } from "./support.js";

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

/** A 3MF package's unit, metadata and objects, each as facets; throws unless the package holds the three parts a 3MF
 *  needs and every build item names an object. */
function read3mf(bytes: Uint8Array): { unit: string; metadata: Record<string, string>; objects: { id: string; name: string; partnumber?: string; vertices: number; facets: Facet[] }[]; items: string[] } {
  const parts = unzipSync(bytes);
  expect(Object.keys(parts)).toEqual(["[Content_Types].xml", "_rels/.rels", "3D/3dmodel.model"]);
  const text = (name: string) => new TextDecoder().decode(parts[name]!);
  expect(text("[Content_Types].xml")).toContain('ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"');
  expect(text("_rels/.rels")).toContain('Target="/3D/3dmodel.model"');
  const xml = text("3D/3dmodel.model");
  const unit = /<model unit="([a-z]+)"/.exec(xml)![1]!;
  const metadata = Object.fromEntries([...xml.matchAll(/<metadata name="([^"]+)">([^<]*)<\/metadata>/g)].map((m) => [m[1]!, m[2]!]));
  const objects = [...xml.matchAll(/<object id="(\d+)" type="model" name="([^"]*)"(?: partnumber="([^"]*)")?>([\s\S]*?)<\/object>/g)].map(([, id, name, partnumber, body]) => {
    const v = [...body!.matchAll(/<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"\/>/g)].map((m) => [Number(m[1]), Number(m[2]), Number(m[3])]);
    const facets = [...body!.matchAll(/<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"\/>/g)].map((m) => ({ normal: [], corners: [v[Number(m[1])]!, v[Number(m[2])]!, v[Number(m[3])]!] }));
    return { id: id!, name: name!, ...(partnumber !== undefined ? { partnumber } : {}), vertices: v.length, facets };
  });
  const items = [...xml.matchAll(/<item objectid="(\d+)"\/>/g)].map((m) => m[1]!);
  for (const id of items) expect(objects.map((o) => o.id)).toContain(id);
  return { unit, metadata, objects, items };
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
    // Value: protects=an STL result carries an empty warnings list (the field is in the schema for every format);
    // fails_when=an STL branch drops warnings, and the dialog's status gains "; undefined"; why_new=only 3MF results
    // asserted warnings; seam=none; no_claim=3MF warnings (the 3MF writer test).
    expect(r.warnings).toEqual([]);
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
    expect(r).toMatchObject({ format: "StlAscii", encoding: "text", name: "mypin", warnings: [] });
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
    bad({ format: "3mf-tagged" }, "/format");
    bad({ format: "obj" }, "/format");
    bad({ format: "3mf", ascii: true }, "/ascii");
    bad({ objects: "component" }, "/objects");
    bad({ units: "yd" }, "/units");
    bad({ ascii: "yes" }, "/ascii");
    bad({ slicer: "prusa" }, "/slicer");
    bad({ lay_on_print_faces: true }, "/lay_on_print_faces");
    expect(refused(ops.file.saveMesh({ chord: 2000 } as never), "BadParams").what).toContain("0.001 to 1000");
    // Null is the key left out, as upstream reads it.
    expect(must(ops.file.saveMesh({ path: null, format: null, quality: null, chord: null, units: null, ascii: null, bodies: null, name: null })).triangles).toBe(12);
    expect(must(ops.file.saveMesh({ format: "STL" } as never)).format).toBe("StlBinary");
    expect(must(ops.file.saveMesh({ format: " 3mf ", ascii: false } as never)).format).toBe("ThreeMf");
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

  // Value: protects=a body whose mesh is not closed is refused with upstream's reason, and a surface body (open edges)
  // with the print tessellation's reason naming it, never written as a solid; fails_when=the kernel's refusal escapes as
  // a throw, the export writes the open mesh, or the mesh refusal loses upstream's wording; why_new=
  // docs/plans/2026-12-07-surfaces.md:25,68 (STL refuses a surface); seam=a kernel whose print tessellation is handed an
  // open replicad face (a surface body, refused before meshing since S1), and one whose print mesh fails the closed
  // check (no real closed body meshes open); no_claim=the mesh check's counts on a real body.
  it("refuses a body whose mesh is not closed, with upstream's reason", onReplicad(() => {
    const face = { __brand: "Body", shape: (drawRectangle(10, 10).sketchOnPlane("XY") as Sketch).face() } as unknown as Body;
    const withPrint = (tessellate: GeometryKernel["tessellate"]): GeometryKernel => ({
      ...kernelReads(kernel),
      extrude: (...a) => kernel.extrude(...a),
      fillet: (...a) => kernel.fillet(...a),
      measure: (b) => kernel.measure(b),
      topology: (b) => kernel.topology(b),
      tessellate,
    });
    const surface = new PilotCadOps(withPrint(((b: Body, p: "display" | "print", t?: number) => kernel.tessellate(p === "print" ? face : b, p, t)) as GeometryKernel["tessellate"]), solver);
    box(surface);
    expect(refused(surface.file.saveMesh(), "KernelFailed").what).toMatch(/^file\.save_mesh: Box: the body is a surface body \(4 open edges\).*Thicken/);
    const open = new PilotCadOps(withPrint(((b: Body, p: "display" | "print", t?: number) => {
      if (p === "print") throw new KernelFailure("tessellate", "the print mesh is not closed: 4 open edges, 0 edges run twice the same way", "print");
      return kernel.tessellate(b, p, t);
    }) as GeometryKernel["tessellate"]), solver);
    box(open);
    const r = refused(open.file.saveMesh(), "KernelFailed");
    expect(r.what).toBe("file.save_mesh: Box: the mesh written is not a clean closed surface (4 open edges, 0 edges run twice the same way); STL export takes closed solids only, as a slicer would report or repair it");
    expect(refused(open.file.saveMesh({ format: "3mf" }), "KernelFailed").what).toContain("; 3MF export takes closed solids only");
  }));

  // Value: protects=the same of a sheet that a command made, whichever adapter runs; fails_when=its open mesh is written, or
  // the refusal does not name the body; why_new=the test above hands today's adapter a face made by hand, and goes with it.
  it("refuses a design whose body is a sheet", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XZ" }, meta(ops, "a sketch")));
    const { curves } = must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a line"))).created!;
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.surface.extrude({ curves, distance: 5, name: "Sheet" }, meta(ops, "a sheet")));
    expect(refused(ops.file.saveMesh(), "KernelFailed").what).toMatch(/^file\.save_mesh: Sheet: the body is a surface body \(4 open edges\).*Thicken/);
  });

  // Value: protects=an export never hands back a file with no triangles (an 84-byte STL, an empty solid, a 3MF of empty
  // objects): when every facet collapses at 32-bit precision it is refused, in each of the three writers, with a way out;
  // and any other kernel refusal to mesh a body names the body, while an error that is no kernel refusal is not turned
  // into one; fails_when=a `!triangles` guard is dropped, or the catch swallows every throw as KernelFailed;
  // why_new=the existing kernel stand-in reaches only the not-closed refusal; seam=a kernel whose print tessellation is
  // degenerate or throws (no real body meshes to zero facets); no_claim=which real bodies collapse at f32 (none found).
  it("refuses an export that writes no triangles, and names the body the kernel cannot mesh", () => {
    let print: (b: Body, t?: number) => ReturnType<GeometryKernel["tessellate"]> = () => ({ purpose: "print", positions: new Float32Array([5, 5, 5, 5, 5, 5, 5, 5, 5]), indices: new Uint32Array([0, 1, 2]), faces: [] }) as never;
    const stand: GeometryKernel = {
      ...kernelReads(kernel),
      extrude: (...a) => kernel.extrude(...a),
      fillet: (...a) => kernel.fillet(...a),
      measure: (b) => kernel.measure(b),
      topology: (b) => kernel.topology(b),
      tessellate: ((b: Body, p: "display" | "print", t?: number) => (p === "print" ? print(b, t) : kernel.tessellate(b, p, t))) as GeometryKernel["tessellate"],
    };
    const ops = new PilotCadOps(stand, solver);
    box(ops);
    for (const params of [{}, { ascii: true }]) {
      const r = refused(ops.file.saveMesh(params), "KernelFailed");
      expect(r.what).toBe("file.save_mesh: STL export produced no triangles at 32-bit float precision");
      expect(r.fix).toBe("export larger bodies, or in a smaller unit");
    }
    expect(refused(ops.file.saveMesh({ format: "3mf" }), "KernelFailed").what).toBe("file.save_mesh: 3MF export produced no triangles at 32-bit float precision");
    print = () => {
      throw new KernelFailure("tessellate", "the shape has no faces", "Box");
    };
    const failed = refused(ops.file.saveMesh(), "KernelFailed");
    expect(failed.what).toBe("file.save_mesh: Box: the shape has no faces");
    expect(failed.fix).toBe("leave Box out of `bodies`, or change it so it meshes");
    expect(failed.context).toMatchObject({ cause: "tessellate: the shape has no faces" });
    print = () => {
      throw new TypeError("not a kernel refusal");
    };
    expect(() => ops.file.saveMesh()).toThrow("not a kernel refusal");
  });

  // Value: protects=a 3MF as upstream writes one: the three package parts, one object per body named after it with ids
  // from 2, one build item each, shared vertices (a box: 8 and 12 triangles), outward winding, the same bytes for the
  // same design; NuoCAD's unit in `<model unit>` with the coordinates scaled, and no Title without design properties
  // (the name is the file's, not the design's title); fails_when=a part is
  // missing, vertices are not shared, the winding flips, the unit or its scale is wrong, or the zip carries a clock time;
  // why_new=3MF export (owner, 2026-12-16); seam=Replayer.printMesh; no_claim=a slicer opening it.
  it("writes the bodies as a 3MF, one object each, in the unit asked for", () => {
    const ops = new PilotCadOps(kernel, solver, { now: () => Date.UTC(2026, 11, 20, 9, 48, 18) });
    box(ops); // 40 × 30 × 20, "Box"
    pin(ops);
    const r = must(ops.file.saveMesh({ format: "3mf" }));
    expect(r).toMatchObject({ format: "ThreeMf", units: "mm", name: "design", encoding: "base64" });
    const bytes = binaryOf(r);
    expect(r.bytes).toBe(bytes.length);
    const file = read3mf(bytes);
    expect(file.unit).toBe("millimeter");
    expect(file.metadata).toEqual({ Application: "NuoCAD", CreationDate: "2026-12-20", ModificationDate: "2026-12-20" });
    // No part number in the design: no `partnumber` on the objects.
    expect(file.objects.map((o) => [o.id, o.name, o.partnumber])).toEqual([["2", "Box", undefined], ["3", "Pin", undefined]]);
    expect(file.items).toEqual(["2", "3"]);
    const [boxObject, pinObject] = file.objects;
    expect([boxObject!.vertices, boxObject!.facets.length]).toEqual([8, 12]);
    expect(enclosed(boxObject!.facets)).toBeCloseTo(40 * 30 * 20, 6);
    // The pin's mesh is a polygonal prism inside the cylinder, so a little short of π r² h.
    expect(enclosed(pinObject!.facets)).toBeGreaterThan(Math.PI * 144 * 40 * 0.999);
    expect(enclosed(pinObject!.facets)).toBeLessThan(Math.PI * 144 * 40);
    expect(r.triangles).toBe(12 + pinObject!.facets.length);
    expect(r.bodies.map((b) => b.name)).toEqual(["Box", "Pin"]);
    // The same design gives the same bytes (no clock time in the zip).
    expect(must(ops.file.saveMesh({ format: "3mf" })).data).toBe(r.data);
    // Inches: the unit named, every coordinate divided by 25.4.
    const inches = read3mf(binaryOf(must(ops.file.saveMesh({ format: "3MF", units: "in", bodies: ["Box"], name: "Bracket <A>" } as never))));
    expect(inches.unit).toBe("inch");
    expect(inches.metadata).toEqual({ Application: "NuoCAD", CreationDate: "2026-12-20", ModificationDate: "2026-12-20" });
    expect(enclosed(inches.objects[0]!.facets)).toBeCloseTo((40 * 30 * 20) / 25.4 ** 3, 6);
    expect(Math.max(...inches.objects[0]!.facets.flatMap((f) => f.corners.map((c) => c[0]!)))).toBe(Number(f32Plain(Math.fround(40 / 25.4))));
  });
});

describe("file.save_mesh: the design properties in a 3MF", () => {
  // Value: protects=upstream's mapping (crates/io/src/lib.rs threemf_metadata): the project as Title, the author as
  // Designer, the description and the licence as Description and LicenseTerms, escaped, in that order after Application
  // (NuoCAD's dates after them); the part number as each object's `partnumber` (NuoCAD's, owner 2026-12-20); an empty
  // property, the organization, the other text properties and another tool's data never written, and an STL
  // carrying none of them; the name names only the file; fails_when=a property lands under the wrong 3MF name, `name`
  // still becomes the Title, a tool's key leaks into the file, or a property removed later is still written;
  // why_new=design properties (owner, 2026-12-17); seam=document.metadata.set; no_claim=what a slicer shows.
  it("writes Title, Designer, Description and LicenseTerms from the design properties, and nothing else of them", () => {
    const ops = new PilotCadOps(kernel, solver, { now: () => Date.UTC(2026, 11, 20, 9, 48, 18) });
    box(ops);
    must(ops.document.metadataSet({ values: { project: "Bracket <A>", author: "Jane & Co", description: "two\nlines", license: "CC-BY-4.0", organization: "ACME", part_number: "PN-1", "com.acme.shop": { id: 7 } } }, meta(ops, "the design's properties")));
    const xmlOf = (r: SavedMesh) => new TextDecoder().decode(unzipSync(binaryOf(r))["3D/3dmodel.model"]!);
    const xml = xmlOf(must(ops.file.saveMesh({ format: "3mf", name: "file-name" })));
    const rows = [...xml.matchAll(/<metadata name="([^"]+)">([^<]*)<\/metadata>/g)].map((m) => [m[1], m[2]]);
    expect(rows).toEqual([["Application", "NuoCAD"], ["Title", "Bracket &lt;A&gt;"], ["Designer", "Jane &amp; Co"], ["Description", "two\nlines"], ["LicenseTerms", "CC-BY-4.0"], ["CreationDate", "2026-12-20"], ["ModificationDate", "2026-12-20"]]);
    expect(xml).toContain('<object id="2" type="model" name="Box" partnumber="PN-1">');
    expect(xml).not.toContain("file-name");
    expect(xml).not.toContain("ACME");
    expect(xml).not.toContain("acme.shop");
    // A property removed is no longer written; an empty one never is.
    must(ops.document.metadataSet({ values: { author: "", license: null } }, meta(ops, "no author, no licence")));
    const fewer = [...xmlOf(must(ops.file.saveMesh({ format: "3mf" }))).matchAll(/<metadata name="([^"]+)">/g)].map((m) => m[1]);
    expect(fewer).toEqual(["Application", "Title", "Description", "CreationDate", "ModificationDate"]);
    // STL holds none of them: the header text is the name and the unit.
    expect(readBinary(binaryOf(must(ops.file.saveMesh()))).header).not.toContain("Bracket");
  });
});

describe("file.save_mesh: dates and part numbers in a 3MF", () => {
  // Value: protects=NuoCAD's 3MF CreationDate and ModificationDate (owner, 2026-12-20): the UTC dates of the log's first
  // entry and of the entry the head is on, so the same revision gives the same bytes whatever the clock says now, an undo
  // moves the ModificationDate back and a redo forward again; fails_when=a date comes from the clock at export, is local
  // time, or ignores the head; why_new=design properties in exports (owner, 2026-12-20); seam=ReadContext.dates;
  // no_claim=what a slicer shows.
  it("dates the file by the log, in UTC, following undo and redo", () => {
    let clock = Date.UTC(2026, 0, 31, 23, 30); // 2026-02-01 00:30 in Berlin: still the 31st in UTC
    const ops = new PilotCadOps(kernel, solver, { now: () => clock });
    box(ops);
    clock = Date.UTC(2026, 11, 19, 12);
    must(ops.document.metadataSet({ values: { project: "Dated" } }, meta(ops, "one step later")));
    const dates = () => {
      const m = read3mf(binaryOf(must(ops.file.saveMesh({ format: "3mf" })))).metadata;
      return [m.CreationDate, m.ModificationDate];
    };
    clock = Date.UTC(2027, 5, 1); // the export's own time is never written
    expect(dates()).toEqual(["2026-01-31", "2026-12-19"]);
    const before = must(ops.file.saveMesh({ format: "3mf" })).data;
    must(ops.undo(meta(ops, "back to the box alone")));
    expect(dates()).toEqual(["2026-01-31", "2026-01-31"]);
    must(ops.redo(meta(ops, "the project again")));
    expect(dates()).toEqual(["2026-01-31", "2026-12-19"]);
    expect(must(ops.file.saveMesh({ format: "3mf" })).data).toBe(before);
  });

  // Value: protects=each 3MF object's `partnumber` (owner, 2026-12-20): its body's component's part number
  // (component.metadata.set), else the design's, else none; escaped as an attribute; fails_when=every object gets the
  // design's number, a component's number leaks onto a root body, or a component without one writes nothing while the
  // design has one; why_new=components (C1) and part properties (L5) give each body a part number; seam=file.save_mesh
  // over ReplayState.components; no_claim=an ERP reading it.
  it("writes each object's part number: its component's, else the design's", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops); // "Box" in the design
    const bracket = must(ops.component.create({ name: "Bracket" }, meta(ops, "a bracket"))).component!;
    pin(ops); // "Pin" in Bracket
    must(ops.component.create({ name: "Spacer", parent: "root" }, meta(ops, "a spacer")));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "the spacer's sketch")));
    must(ops.sketch.circleCenter({ center: [80, 0], radius: 5 }, meta(ops, "its section")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 4, name: "Washer" }, meta(ops, "the washer"))); // in Spacer, no part number
    const numbers = () => read3mf(binaryOf(must(ops.file.saveMesh({ format: "3mf" })))).objects.map((o) => [o.name, o.partnumber]);
    expect(numbers()).toEqual([["Box", undefined], ["Pin", undefined], ["Washer", undefined]]);
    must(ops.component.metadataSet({ component: bracket, part_number: "BR-20 <rev \"A\">" }, meta(ops, "the bracket's number")));
    expect(numbers()).toEqual([["Box", undefined], ["Pin", "BR-20 &lt;rev &quot;A&quot;&gt;"], ["Washer", undefined]]);
    must(ops.document.metadataSet({ values: { part_number: "ASM-1" } }, meta(ops, "the design's number")));
    expect(numbers()).toEqual([["Box", "ASM-1"], ["Pin", "BR-20 &lt;rev &quot;A&quot;&gt;"], ["Washer", "ASM-1"]]);
  });
});

describe("STL writers", () => {
  // Value: protects=upstream's f32 rule: a facet whose corners meet at 32-bit precision is left out and the stored count
  // is the number written; a coordinate prints as the shortest decimal that reads back as its f32, in `{:e}` form;
  // fails_when=the count includes dropped facets or ASCII prints 64-bit noise; why_new=the writers; seam=none;
  // no_claim=none beyond protects.
  // Value (base64 rows): protects=file.save_mesh's `data` for a file past 3 MB (about 60,000 binary facets), which
  // toBase64 encodes in flushed pieces, is the standard base64 of the bytes; fails_when=a flush drops, repeats or splits
  // bytes off a 3-byte boundary; why_new=the 70,000-byte row never reaches the 0x300000 flush; seam=none;
  // no_claim=none beyond protects (Node's Buffer is the oracle).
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
    // Past the 0x300000-character flush, twice, ending off a 3-byte boundary.
    const big = new Uint8Array(2 * 0x300000 + 70_001).map((_, i) => (i * 31 + (i >> 9)) & 0xff);
    const text = toBase64(big);
    expect(text).toBe(Buffer.from(big).toString("base64"));
    expect(Buffer.from(fromBase64(text)).equals(Buffer.from(big))).toBe(true);
  });
});

describe("3MF writer", () => {
  // Value: protects=upstream's model part: vertices merged at 32-bit precision (-0 with 0), a triangle two of whose corners
  // merge left out, numbers as Rust's `{}` prints an f32 (shortest, no exponent), names escaped as upstream's esc, and no
  // package for no bodies; fails_when=vertices repeat, a collapsed triangle is written, a number prints in exponent form or
  // with 64-bit noise, or a name breaks the XML; why_new=3MF export; seam=none; no_claim=none beyond protects.
  it("shares vertices at f32, drops collapsed triangles, and prints numbers as upstream", () => {
    const mesh = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, -0, 0, 0, 1 + 1e-9, 0, 0], indices: [0, 1, 2, 3, 1, 2, 0, 4, 1] };
    const { xml, triangles } = modelXml([{ name: "a&b", mesh }]);
    expect(triangles).toEqual([2]);
    expect([...xml.matchAll(/<vertex /g)]).toHaveLength(3);
    expect(xml).toContain('name="a&amp;b"');
    expect([f32Plain(40), f32Plain(-0.5), f32Plain(Math.fround(0.1)), f32Plain(0), f32Plain(-0), f32Plain(Math.fround(1e-7)), f32Plain(Math.fround(1 / 3)), f32Plain(1e20)]).toEqual([
      "40", "-0.5", "0.1", "0", "0", "0.0000001", "0.33333334", "100000000000000000000",
    ]);
    expect(xmlText("<'\"\u0001\t>")).toBe("&lt;&apos;&quot;\ufffd\t&gt;");
    // XML 1.0 has no U+FFFE, U+FFFF or lone surrogate either: a body named with one still makes a 3MF that parses.
    expect(xmlText("a\ufffeb\uffff\ud800c\u{1f600}")).toBe("a\ufffdb\ufffd\ufffdc\u{1f600}");
    expect(() => write3mf([])).toThrow("no bodies");
  });

  // Value: protects=a 3MF metadata text or a body name reads back from the 3MF as written: line ends and tabs kept by character
  // references where a parser would change them, characters XML cannot hold written as U+FFFD, invisible ones (zero-width
  // spaces, bidi controls, tag characters) left out, and a warning for each text changed; emoji joiners kept;
  // fails_when=a CR or an attribute's tab or line feed is written raw, a forbidden or invisible character reaches the
  // file, or a change goes unreported; why_new=owner, 2026-12-18 (3MF text fidelity, invisible characters); seam=none;
  // no_claim=a slicer showing the text.
  it("writes text that reads back as written, and says what it could not keep", () => {
    // Line ends: a parser reads a raw CR or CRLF in text as LF, and tab, LF and CR in an attribute as spaces.
    expect(xmlText("a\r\nb\rc\nd\te")).toBe("a&#13;\nb&#13;c\nd\te");
    expect(xmlText("a\tb\nc\rd\r\ne", true)).toBe("a&#9;b&#10;c&#13;d&#13;&#10;e");
    expect(svgElements('<o name="a\tb\nc\r\nd"/>').elements[0]!.attrs["name"]).toBe("a b c d"); // why: raw, they are lost
    // What XML cannot hold (C0 controls, lone surrogates high and low, U+FFFE, U+FFFF) or advises against (DEL, C1, the
    // noncharacters): U+FFFD each.
    expect(cleanText("a\u0000b\u001fc\ud800d\udc00e\ufffef\uffffg\u007fh\u0085i\ufdd0j\u{1fffe}k")).toEqual({
      text: "a\ufffdb\ufffdc\ufffdd\ufffde\ufffdf\ufffdg\ufffdh\ufffdi\ufffdj\ufffdk",
      replaced: [0, 0x1f, 0xd800, 0xdc00, 0xfffe, 0xffff, 0x7f, 0x85, 0xfdd0, 0x1fffe],
      dropped: [],
    });
    // Invisible: left out, so the text reads as the person saw it.
    expect(cleanText("Bo\u200bdy\u2060\ufeff\u180e\u00ad\u200e\u200f\u202e\u2066\u061c\u3164\u{e0041}\u{e007f} 1")).toEqual({
      text: "Body 1",
      replaced: [],
      dropped: [0x200b, 0x2060, 0xfeff, 0x180e, 0xad, 0x200e, 0x200f, 0x202e, 0x2066, 0x061c, 0x3164, 0xe0041, 0xe007f],
    });
    // Kept: tab, LF, CR, the joiners and variation selectors emoji and scripts need, a no-break space.
    const kept = "\t\n\r\u{1f468}\u200d\u{1f469}\u200d\u{1f467} \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645 \u2764\ufe0f\u00a0\ufffd";
    expect(cleanText(kept)).toEqual({ text: kept, replaced: [], dropped: [] });
    // A subdivision flag is a black flag and tag characters: they go, as every tag character does (owner, 2026-12-18).
    expect(cleanText("\u{1f3f4}\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}").text).toBe("\u{1f3f4}");
    expect(cleanNote("Title", cleanText("\u0001x\u200b"))).toBe("Title: U+0001 written as U+FFFD (a control character, surrogate or noncharacter); U+200B left out (invisible)");
    expect(cleanNote("Title", cleanText("\u0001\u0002\u0003\u0004\u0005\u0006\u0007\u0008\u000b\u000c"))).toBe(
      "Title: U+0001, U+0002, U+0003, U+0004, U+0005, U+0006, U+0007, U+0008 and 2 more written as U+FFFD (control characters, surrogates or noncharacters)",
    );
    expect(cleanNote("Title", cleanText("plain"))).toBeNull();
    // Through the writer: the file holds the references, the warnings name each text changed, and the repo's XML reader
    // (src/sketch/svg.ts, quick-xml's attribute normalisation) reads the name back as written.
    const mesh = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] };
    const metadata = [["Title", "Line 1\r\nLine 2\u202e"], ["Designer", "Jane"]] as const;
    const { xml, warnings } = modelXml([{ name: "Arm\tleft\nrev\r2\u0001\u200b", mesh }, { name: "Pin", mesh }], "mm", metadata);
    expect(xml).toContain('<metadata name="Title">Line 1&#13;\nLine 2</metadata>\n <metadata name="Designer">Jane</metadata>');
    expect(xml).toContain('<object id="2" type="model" name="Arm&#9;left&#10;rev&#13;2\ufffd">');
    expect(warnings).toEqual([
      "Title: U+202E left out (invisible)",
      'the name of object 2 ("Arm\\tleft\\nrev\\r2\ufffd"): U+0001 written as U+FFFD (a control character, surrogate or noncharacter); U+200B left out (invisible)',
    ]);
    // The name in a warning is cut at 60 characters, never inside one.
    expect(modelXml([{ name: "a".repeat(59) + "\u{1f600}\u200b", mesh }]).warnings).toEqual([`the name of object 2 ("${"a".repeat(59)}\u{1f600}"): U+200B left out (invisible)`]);
    const names = svgElements(xml).elements.filter((e) => e.name === "object").map((e) => e.attrs["name"]);
    expect(names).toEqual(["Arm\tleft\nrev\r2\ufffd", "Pin"]);
    expect(write3mf([{ name: "Pin", mesh }], "mm", [["Description", "\u200bPin"]]).warnings).toEqual(["Description: U+200B left out (invisible)"]);
  });
});
