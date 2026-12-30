// The kernel module's interface as it is written down: the types in src/kernel/generated/, made from the Rust crate
// kernel/api, against today's in src/kernel/types.ts, and one call of every method against both the types and the JSON
// Schemas. None of it needs the module; what the module makes of the same requests is checked in its own lane
// (tests/kernel-module/forms.check.ts).

import fs from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { beforeAll, describe, expect, it } from "vitest";
import { WHOLE, bodiesIn, withBuffers, written } from "../src/kernel/client/jsonBuffers.js";
import type * as wire from "../src/kernel/generated/api.js";
import { FAMILIES } from "../src/kernel/generated/api.js";
import { REQUESTS } from "../src/kernel/requests.js";
import type * as here from "../src/kernel/types.js";
import { everyCall, type Call } from "./kernel-gate/every.js";
import { METHODS } from "./kernel-gate/methods.js";
import { answerOf, numbered, requestOf, resultOf } from "./kernel-gate/wire.js";
import { answerTo, misfitOf } from "./kernel-module/conforms.js";
import { kernel } from "./support.js";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

/** A type of src/kernel/types.ts with each body as its id. */
type Wired<T> = T extends here.Body ? wire.BodyId : T extends string | number | boolean | null | undefined | ArrayBufferView ? T : { [K in keyof T]: Wired<T[K]> };
type Accepts<A, B> = [B] extends [A] ? true : false;

/** The types both files have under one name. */
interface Both {
  BlendSide: [here.BlendSide, wire.BlendSide]; BodyDistance: [here.BodyDistance, wire.BodyDistance];
  BooleanOperation: [here.BooleanOperation, wire.BooleanOperation];
  BooleanResult: [here.BooleanResult, wire.BooleanResult]; ChamferSize: [here.ChamferSize, wire.ChamferSize];
  CornerShape: [here.CornerShape, wire.CornerShape]; CornerSide: [here.CornerSide, wire.CornerSide];
  CornerTrim: [here.CornerTrim, wire.CornerTrim]; CylinderAxis: [here.CylinderAxis, wire.CylinderAxis];
  EdgeAt: [here.EdgeAt, wire.EdgeAt]; EdgeCurve: [here.EdgeCurve, wire.EdgeCurve];
  EdgeEnds: [here.EdgeEnds, wire.EdgeEnds]; EdgeFacts: [here.EdgeFacts, wire.EdgeFacts];
  EdgeInfo: [here.EdgeInfo, wire.EdgeInfo]; EdgeTopology: [here.EdgeTopology, wire.EdgeTopology];
  ExtendLimit: [here.ExtendLimit, wire.ExtendLimit]; ExtendMode: [here.ExtendMode, wire.ExtendMode];
  ExtendOptions: [here.ExtendOptions, wire.ExtendOptions]; Extent: [here.Extent, wire.Extent];
  FaceAmong: [here.FaceAmong, wire.FaceAmong]; FaceDescriptor: [here.FaceDescriptor, wire.FaceDescriptor];
  FaceGeometry: [here.FaceGeometry, wire.FaceGeometry]; FaceInfo: [here.FaceInfo, wire.FaceInfo];
  FaceSetRefusal: [here.FaceSetRefusal, wire.FaceSetRefusal]; FaceSetTool: [here.FaceSetTool, wire.FaceSetTool];
  FaceSurface: [here.FaceSurface, wire.FaceSurface]; FilletNames: [here.FilletNames, wire.FilletNames];
  LoftSection: [here.LoftSection, wire.LoftSection]; Measures: [here.Measures, wire.Measures];
  NameRule: [here.NameRule, wire.NameRule]; NamedBody: [here.NamedBody, wire.NamedBody];
  NetworkCurve: [here.NetworkCurve, wire.NetworkCurve]; Notice: [here.Notice, wire.Notice];
  PatchContinuity: [here.PatchContinuity, wire.PatchContinuity]; PatchEdge: [here.PatchEdge, wire.PatchEdge];
  PlanarAxis: [here.PlanarAxis, wire.PlanarAxis]; PlanarPath: [here.PlanarPath, wire.PlanarPath];
  PointToSkin: [here.PointToSkin, wire.PointToSkin]; PrimitiveSolid: [here.PrimitiveSolid, wire.PrimitiveSolid];
  Profile: [here.Profile, wire.Profile]; ProfileLoop: [here.ProfileLoop, wire.ProfileLoop];
  ProfileSegment: [here.ProfileSegment, wire.ProfileSegment]; RevolveSpan: [here.RevolveSpan, wire.RevolveSpan];
  RoledBody: [here.RoledBody, wire.RoledBody]; RuledMode: [here.RuledMode, wire.RuledMode];
  RuledOptions: [here.RuledOptions, wire.RuledOptions]; SectionRegion: [here.SectionRegion, wire.SectionRegion];
  ShellNames: [here.ShellNames, wire.ShellNames]; ShellOptions: [here.ShellOptions, wire.ShellOptions];
  SpacePath: [here.SpacePath, wire.SpacePath]; SpacePiece: [here.SpacePiece, wire.SpacePiece];
  SplitCut: [here.SplitCut, wire.SplitCut]; SplitEdges: [here.SplitEdges, wire.SplitEdges];
  SplitLump: [here.SplitLump, wire.SplitLump]; SplitLumps: [here.SplitLumps, wire.SplitLumps];
  SplitTool: [here.SplitTool, wire.SplitTool]; StepBody: [here.StepBody, wire.StepBody];
  StepFrame: [here.StepFrame, wire.StepFrame]; StepLook: [here.StepLook, wire.StepLook];
  StepProduct: [here.StepProduct, wire.StepProduct]; StepRead: [here.StepRead, wire.StepRead];
  StepShape: [here.StepShape, wire.StepShape]; StepUp: [here.StepUp, wire.StepUp];
  SweepOrientation: [here.SweepOrientation, wire.SweepOrientation];
  SweepSection: [here.SweepSection, wire.SweepSection]; Tessellation: [here.Tessellation, wire.Tessellation];
  Topology: [here.Topology, wire.Topology]; TrimKeep: [here.TrimKeep, wire.TrimKeep];
  TrimTool: [here.TrimTool, wire.TrimTool]; VertexInfo: [here.VertexInfo, wire.VertexInfo];
}
/** The names whose two types do not accept each other. */
type Apart = { [K in keyof Both]: Accepts<Wired<Both[K][0]>, Both[K][1]> extends true ? (Accepts<Both[K][1], Wired<Both[K][0]>> extends true ? never : K) : K }[keyof Both];
/** A body of a STEP file can be a mesh: its caller holds that as a body, and to the module it is points and triangles. */
type Meshes = "StepBody" | "StepProduct" | "StepRead" | "StepShape";
const ALIKE: [Exclude<Apart, Meshes>] extends [never] ? true : Exclude<Apart, Meshes> = true;

let steps: Call[] = [];
beforeAll(() => void (steps = everyCall(kernel, new Uint8Array(fs.readFileSync(path.join(root, "tests/fixtures/step/cylinder_twice.step"))))));
const ajv = new Ajv2020({ strict: false, validateFormats: false });
ajv.addSchema(JSON.parse(read("src/kernel/generated/api.schema.json")) as object, "api");
/** Why `value` does not fit a schema of the file; null where it does. */
const unfit = (value: unknown, at: string): string | null => {
  const fits = ajv.getSchema(`api#/$defs/${at}`);
  if (!fits) throw new Error(`no schema ${at}`);
  return fits(value) ? null : ajv.errorsText(fits.errors);
};
const json = (value: unknown): unknown => {
  const w = written(value as wire.Request);
  if ("broken" in w) throw new Error(`not finite: ${w.broken}`);
  return JSON.parse(w.text);
};

describe("the generated types", () => {
  it("and today's accept each other, name by name", () => {
    // The type check is the test of this; what is left is that no name is forgotten.
    expect(ALIKE).toBe(true);
    const names = (file: string) => new Set([...read(file).matchAll(/^export (?:type|interface) (\w+)/gm)].map((m) => m[1]!));
    const mine = names("src/kernel/types.ts"), its = names("src/kernel/generated/api.ts");
    const listed = [...read("tests/kernel-api.test.ts").matchAll(/(\w+): \[here\.\1, wire\.\1\];/g)].map((m) => m[1]!);
    expect(listed.sort()).toEqual([...mine].filter((n) => its.has(n)).sort());
  });

  it("have every method as an operation, in one family each", () => {
    const { session, ...families } = FAMILIES, ops = Object.values(families).flat();
    expect(new Set(ops).size).toBe(ops.length);
    expect([...ops].sort()).toEqual(METHODS.filter((m) => m !== "memoryBytes").sort());
    expect(Object.keys(REQUESTS).sort()).toEqual([...ops].sort());
    expect(session).toEqual(["writeBodies", "readBodies", "fail"]);
  });
});

describe("the generated schemas", () => {
  it("take the null that stands for a number of a picked point that is none", () => {
    const fillet = (at: unknown) => ({ op: "fillet", body: { session: 1, serial: 1 }, edges: [[at, 0, 1]], radius: 1 });
    expect(unfit(json(fillet(NaN)), "Request")).toBeNull();
    expect(unfit(fillet("x"), "Request")).not.toBeNull();
  });

  it("have an envelope for whatever an operation answers", () => {
    const history = { generated: "exact", modified: "exact", deleted: "exact", faces: [] };
    const done = { history, notices: [], spent: { ms: 1, stages: [], asked: null } };
    for (const value of [true, null, 1, { volume_mm3: 1 }, []]) expect(unfit({ ...done, value }, "done")).toBeNull();
    expect(unfit(done, "done")).toContain("value");
  });
});

describe("one call of every method", () => {
  it("is there", () => expect(new Set(steps.map((s) => s.method))).toEqual(new Set(METHODS.filter((m) => m !== "memoryBytes"))));

  it("is a request of the generated types and schemas", () => {
    const b = numbered();
    for (const s of steps) {
      const request = requestOf(b, s);
      expect(misfitOf(request, "Request"), s.method).toBeNull();
      expect(unfit(json(request), "Request"), s.method).toBeNull();
      // A field with something else in it is noticed, so the two lines above say something of each.
      for (const k of Object.keys(request)) {
        const broken = { ...request, [k]: { wrong: true } };
        expect(misfitOf(broken, "Request"), `${s.method}, ${k}`).not.toBeNull();
        expect(unfit(json(broken), "Request"), `${s.method}, ${k}`).not.toBeNull();
      }
    }
  });

  it("has an answer of the generated types and schemas, which says all the caller gets", () => {
    const b = numbered();
    for (const s of steps) {
      const answer = answerOf(b, s);
      expect(misfitOf(answer, answerTo(s.method)), s.method).toBeNull();
      expect(unfit(json(answer), `answered.Answers/properties/${s.method}`), s.method).toBeNull();
      const got = resultOf(b, s.method, answer);
      expect(json(answerOf(b, { ...s, result: got })), s.method).toEqual(json(answer));
      expect(typeof got, s.method).toBe(typeof s.result);
      const wrong = { wrong: true };
      expect(misfitOf(wrong, answerTo(s.method)), s.method).not.toBeNull();
      expect(unfit(wrong, `answered.Answers/properties/${s.method}`), s.method).not.toBeNull();
    }
  });
});

describe("what JSON cannot carry", () => {
  const measure = (serial: number): wire.Request => ({ op: "measure", body: { session: 1, serial } });
  const fillet = (more: object): wire.Request => ({ op: "fillet", body: { session: 1, serial: 1 }, edges: "all", radius: 1, ...more }) as wire.Request;
  const text = (r: wire.Request): string => {
    const w = written(r);
    if ("broken" in w) throw new Error(w.broken);
    return w.text;
  };

  it("numbers of bodies are whole ones that a double holds", () => {
    expect((JSON.parse(text(measure(Number.MAX_SAFE_INTEGER))) as { body: wire.BodyId }).body.serial).toBe(2 ** 53 - 1);
  });

  it("a number that is not finite is refused by its place, but in a point that picks an edge", () => {
    expect(written(fillet({ radius: NaN }))).toEqual({ broken: "radius" });
    expect(written(fillet({ radius: -Infinity }))).toEqual({ broken: "radius" });
    expect(written({ op: "wrap", profiles: [], frame: { origin: [0, 0, 0], xDir: [1, 0, NaN], yDir: [0, 1, 0], normal: [0, 0, 1] }, wall: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 1 }, from: 0, to: 1 })).toEqual({ broken: "frame.xDir.2" });
    expect(text(fillet({ edges: [[NaN, 0, 1]] }))).toContain('"edges":[[null,0,1]]');
    // Among the points of a mesh too, which lie beside the text.
    expect(written({ op: "meshToSolid", mesh: { positions: Float64Array.of(0, NaN, 0), indices: new Uint32Array(0) }, tolerance: 0 })).toEqual({ broken: "mesh.positions.1" });
  });

  it("a value left out is left out, and null is null", () => {
    expect(text(fillet({ names: undefined }))).not.toContain("names");
    expect(text(fillet({ namedOn: [null] }))).toContain('"namedOn":[null]');
    expect(unfit(json(fillet({ namedOn: [null] })), "Request")).toBeNull();
  });

  it("keeps the sign of zero, and a text that looks like one", () => {
    const step = (product: string, zero: number): wire.Request => ({ op: "writeStep", product, bodies: [], at: [zero, 1, -0.5] }) as never;
    expect(text(step("a", -0))).toContain('"at":[-0,1,-0.5]');
    expect(text(step("a", 0))).toContain('"at":[0,1,-0.5]');
    const both = JSON.parse(text(step("-0", -0))) as { product: string; at: number[] };
    expect(both).toMatchObject({ product: "-0", at: [-0, 1, -0.5] });
    expect((JSON.parse(text(step("-0~\ud800", -0))) as { product: string }).product).toBe("-0~\ufffd");
  });

  it("writes -0 as 0 where a whole number belongs, which Rust would not read", () => {
    const body = { session: 1, serial: 1 };
    const assembly: wire.Request = { op: "writeStepAssembly", root: -0, products: [{ name: "A", bodies: [{ name: "a", body, faces: [[-0, { color: "#ffffff", opacity: -0 }]] }], children: [{ product: -0, placement: [-0], name: "" }] }] };
    const said = text(assembly);
    expect(said).toContain('"root":0');
    expect(said).toContain('"faces":[[0,{"color":"#ffffff","opacity":-0}]]');
    expect(said).toContain('"product":0,"placement":[-0]');
    expect(text({ op: "facesShare", a: body, face: -0, b: body, other: -0 } as never)).toContain('"face":0');
  });

  it("knows every whole number of a request by its field, and no other number", () => {
    type Schema = { readonly [k: string]: unknown };
    const { $defs } = JSON.parse(read("src/kernel/generated/api.schema.json")) as { $defs: Record<string, Schema> };
    const whole = new Set<string>(), real = new Set<string>();
    const walk = (s: Schema, at: string, inside: readonly string[]): void => {
      const type = [s.type].flat();
      if (type.includes("integer")) whole.add(at);
      if (type.includes("number")) real.add(at);
      if (typeof s.$ref === "string") {
        const name = s.$ref.slice("#/$defs/".length);
        if (!inside.includes(name)) walk($defs[name]!, at, [...inside, name]);
      }
      for (const k of ["anyOf", "oneOf", "allOf"]) for (const x of (s[k] ?? []) as Schema[]) walk(x, at, inside);
      for (const [k, x] of Object.entries((s.properties ?? {}) as Record<string, Schema>)) walk(x, at ? `${at}.${k}` : k, inside);
      ((s.prefixItems ?? []) as Schema[]).forEach((x, i) => walk(x, `${at}.${i}`, inside));
      if (typeof s.items === "object") walk(s.items as Schema, `${at}.7`, inside);
    };
    walk($defs.Request!, "", ["Request"]);
    expect(whole.size).toBeGreaterThan(20);
    expect(real.size).toBeGreaterThan(100);
    expect([...whole].filter((at) => !WHOLE.test(at))).toEqual([]);
    expect([...real].filter((at) => WHOLE.test(at))).toEqual([]);
  });

  it("half a surrogate pair gets the replacement character, a whole one stays", () => {
    const step = (name: string): wire.Request => ({ op: "writeStep", product: name, bodies: [] });
    expect((JSON.parse(text(step("a\ud800b \u{1f600}"))) as { product: string }).product).toBe("a\ufffdb \u{1f600}");
    expect((JSON.parse(text(step("\\ud800"))) as { product: string }).product).toBe("\\ud800");
  });

  it("arrays of numbers lie beside the text wherever they stand, and only the part they show", () => {
    const all = Float64Array.of(9, 1, 2, 3, 9), mesh = { positions: all.subarray(1, 4), indices: Uint32Array.of(0, 0, 0) };
    const w = written({ op: "writeStep", product: "", bodies: [{ name: "", body: mesh }] });
    if ("broken" in w) throw new Error(w.broken);
    expect((JSON.parse(w.text) as { bodies: unknown[] }).bodies[0]).toEqual({ name: "", body: { positions: { buffer: 0 }, indices: { buffer: 1 } } });
    expect(w.buffers.map((b) => b.length)).toEqual([24, 12]);
    expect(withBuffers({ a: [{ buffer: 1 }], b: { buffer: 0 } }, [all, mesh.indices])).toEqual({ a: [mesh.indices], b: all });
  });

  it("what the module notices at a chamfer reaches the caller, and is left out where there is nothing", () => {
    const body = { __brand: "Body" } as here.Body, notice: wire.Notice = { code: "cornerFlat", detail: "a corner stays flat" };
    const bodies = { id: () => ({ session: 1, serial: 1 }), body: () => body, mesh: () => null, meshBody: () => body };
    const value = { body: { session: 1, serial: 2 }, topology: { faces: [], edges: [] } };
    expect(REQUESTS.chamfer.answer(bodies, value, [notice])).toEqual({ body, topology: value.topology, notices: [notice] });
    expect(REQUESTS.chamfer.answer(bodies, value, [])).toEqual({ body, topology: value.topology });
  });

  it("the bodies of a request are found in every place, each once", () => {
    const id = (serial: number) => ({ session: 1, serial });
    expect(bodiesIn({ op: "x", a: id(2), list: [{ body: id(1) }, { body: id(2) }], bytes: new Uint8Array(3) })).toEqual([id(2), id(1)]);
  });
});
