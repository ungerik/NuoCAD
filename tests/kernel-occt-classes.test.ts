// The list of OCCT classes today's adapter uses (scripts/kernel/occt-classes.ts, docs/kernel-gate-km0-measuring.md): what
// counts as a use, how far a replicad function is followed, and that every call of the C++ file is one the bindings have.

import { describe, expect, it } from "vitest";
import { bindings, cpp, cppName, fromRepository, used, type Used } from "../scripts/kernel/occt-classes.js";

const DECLARED = bindings(`
declare class Standard_Transient { delete(): void; }
declare class gp_Pnt { constructor(); constructor(x: number, y: number, z: number); X(): number; delete(): void; }
declare class TopoDS_Shape { constructor(); IsNull(): boolean; }
declare class BRep_Maker { Shape(): TopoDS_Shape; IsDone(): boolean; }
declare class BRep_Box extends BRep_Maker { constructor(at: gp_Pnt, size: number); constructor(other: unknown); }
declare class BRep_Ball extends BRep_Maker { constructor(radius: number); }
declare class Geom_Line extends Standard_Transient { constructor(from: gp_Pnt); }
declare class BRep_Edge { constructor(on: Geom_Line, way: TopAbs_Way); }
declare const TopAbs_Way: { readonly FORWARD: 0 };
`);
const from = (adapter: string, replicad: Record<string, string> = {}) => used(DECLARED, new Map([["a.ts", adapter]]), new Map(Object.entries(replicad)));
const names = (us: readonly Used[]) => us.map((u) => u.name);

describe("the OCCT classes an adapter uses", () => {
  it("are the ones its code names, through any cast, and not those of comments and types", () => {
    const r = from(`
      // gp_Pnt in a comment
      interface Oc { BRep_Ball: new (r: number) => unknown }
      const box = new (occ() as unknown as Oc)!.BRep_Box(p, 3);
      const kind: "Geom_Line" = "Geom_Line";
    `);
    expect(names(r.named)).toEqual(["BRep_Box"]);
    expect(r.named[0]!.inAdapter).toEqual(["a.ts:4"]);
  });

  it("come with the constructors that take as many arguments, the inherited methods called, and the classes these answer", () => {
    const r = from(`const m = new o.BRep_Box(p, 3); if (m.IsDone()) m.Shape().IsNull();`);
    expect(r.named[0]!.calls.map((c) => `${c.on}.${c.member.name}/${c.member.params.length}`)).toEqual(["BRep_Box.constructor/2", "BRep_Maker.IsDone/0", "BRep_Maker.Shape/0"]);
    expect(names(r.answered)).toEqual(["TopoDS_Shape"]);
  });

  it("are followed through the replicad functions the adapter names, and no others", () => {
    const replicad = {
      "make.ts": `export function makeBall(r) { return helper(r); }\nfunction helper(r) { return new oc.BRep_Ball(r); }\nexport function unused() { return new oc.Geom_Line(p); }`,
      "shape.ts": `export class Shape { get done() { return new oc.gp_Pnt(); }\n other() { return new oc.BRep_Box(p, 1); } }`,
    };
    const r = from(`makeBall(2); new Shape().done;`, replicad);
    expect(names(r.named)).toEqual(["BRep_Ball", "gp_Pnt"]);
    expect(r.named.every((u) => u.inReplicad && !u.inAdapter.length)).toBe(true);
  });

  it("are called in C++ with what each parameter is, and what can't be written there is said", () => {
    const { text, skipped } = cpp(DECLARED, from(`new o.BRep_Box(p, 3); new o.BRep_Box(q); new o.BRep_Edge(l, o.TopAbs_Way.FORWARD);`));
    expect(text).toContain("new BRep_Box(Some<gp_Pnt>(), Number());");
    expect(text).toContain("new BRep_Edge(Shared<Geom_Line>(), Some<TopAbs_Way>());");
    expect(text).toContain("#include <Geom_Line.hxx>");
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toContain("BRep_Box.constructor(unknown)");
  });

  it("have the C++ names of templates and nested types", () => {
    expect(cppName("NCollection_Array1_gp_Pnt2d")).toBe("NCollection_Array1<gp_Pnt2d>");
    expect(cppName("NCollection_IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher")).toBe("NCollection_IndexedMap<TopoDS_Shape, TopTools_ShapeMapHasher>");
    expect(cppName("Bnd_Box_Limits")).toBe("Bnd_Box::Limits");
    expect(cppName("BRepAdaptor_Curve")).toBe("BRepAdaptor_Curve");
  });

  it("are found in this repository's adapter, in every family of its methods", () => {
    const { report } = fromRepository(), found = new Set(names(report.named));
    for (const c of ["BRepAlgoAPI_BuilderAlgo", "BRepFilletAPI_MakeFillet", "BRepOffsetAPI_MakePipeShell", "BRepOffsetAPI_MakeFilling", "STEPControl_Reader", "STEPCAFControl_Writer", "BRepExtrema_DistShapeShape", "HLRBRep_Algo"]) expect(found, c).toContain(c);
    expect(names(report.foreign)).toContain("ReplicadMeshExtractor");
  });
});
