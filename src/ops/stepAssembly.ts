// A STEP file's product structure, read from its text (the extensions plan's "STEP assemblies (after A1)"): which
// products it holds, which solids each product's shape holds, and where each NEXT_ASSEMBLY_USAGE_OCCURRENCE places a
// product in its parent. The kernel reads no assembly structure (STEPCAFControl_Reader), so OCCT gives the bodies (placed,
// or each in its part's frame) and this gives the tree; file.insert_step's builder checks that the two agree before it
// brings the file in as nested components (stepAssemblyPlan) and brings it in flat otherwise.
//
// What it follows (ISO 10303-21 text, AP203/AP214/AP242 as OCCT and most CAD systems write it):
// PRODUCT ← PRODUCT_DEFINITION_FORMATION ← PRODUCT_DEFINITION; a PRODUCT_DEFINITION_SHAPE of a product definition and
// its SHAPE_DEFINITION_REPRESENTATION give the product's shape representation, a SHAPE_REPRESENTATION_RELATIONSHIP
// links it to the representation that holds the solids (MANIFOLD_SOLID_BREP, BREP_WITH_VOIDS,
// SHELL_BASED_SURFACE_MODEL); a NEXT_ASSEMBLY_USAGE_OCCURRENCE places a product definition in another, and the
// CONTEXT_DEPENDENT_SHAPE_REPRESENTATION of its PRODUCT_DEFINITION_SHAPE names the (REPRESENTATION_RELATIONSHIP
// REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION) whose ITEM_DEFINED_TRANSFORMATION maps an AXIS2_PLACEMENT_3D of the
// child's representation onto one of the parent's. What it does not follow (MAPPED_ITEM placements, a
// FUNCTIONALLY_DEFINED_TRANSFORMATION, representations in several length units) is a reason the import comes in flat.

import { IDENTITY_MAT, invertRigid, MAX_PLACEMENT_DEPTH, mulMat, type Mat34 } from "../geom/placement.js";
import type { Vec3 } from "../geom/types.js";
import { cross, dot, scale, sub } from "../geom/vec3.js";

/** A rigid placement, row-major 3×4, in mm. */
export type Placement = Mat34;

/** One placement of a product in another (a NEXT_ASSEMBLY_USAGE_OCCURRENCE). */
export interface StepUse {
  /** The NEXT_ASSEMBLY_USAGE_OCCURRENCE's entity number. */
  readonly id: number;
  /** The placed product definition's entity number. */
  readonly child: number;
  /** Where it stands in its parent's frame, in mm. */
  readonly placement: Placement;
  /** The usage's name in the file (its name, else its id; `""` when it has neither): what a linked file's revision is
   *  matched by (component.apply_link_update). */
  readonly name?: string;
}

/** A product definition: its product's name, the solids its shape holds (entity numbers) and the products placed in it. */
export interface StepPart {
  readonly name: string;
  /** Its product's part number (PRODUCT.id; `""` when it has none). */
  readonly number?: string;
  readonly solids: readonly number[];
  readonly uses: readonly StepUse[];
}

/** A file's product tree, by product definition entity number. */
export interface StepAssembly {
  readonly parts: ReadonlyMap<number, StepPart>;
  /** The product definitions placed in none, in entity-number order. */
  readonly roots: readonly number[];
}

/** The products and their placements a STEP file's text holds; null when it places no product in another (no
 *  NEXT_ASSEMBLY_USAGE_OCCURRENCE), `{error}` when it does in a way this reader does not follow. `lengths`: the size in mm
 *  of each converted length unit by its factor (stepUnits.ts); without it such a unit goes by its name, as it did before
 *  upstream's #40672. */
export function readStepAssembly(bytes: Uint8Array, lengths?: ReadonlyMap<number, number>): StepAssembly | { readonly error: string } | null {
  const text = new TextDecoder().decode(bytes);
  if (!/NEXT_ASSEMBLY_USAGE_OCCURRENCE/i.test(text)) return null;
  // Pass 1: the structure and the solids' and units' entity numbers.
  const entities = new Map<number, Instance>();
  const solidIds = new Set<number>();
  const mapped = new Set<number>();
  const lengthUnits = new Map<number, number>();
  const assigned = new Set<number>();
  // Of the complex instances only a placement's relationship, a length unit and a representation context's units are
  // read: a B-spline's are many and long.
  const wanted = (head: string, body: () => string) =>
    STRUCTURE.has(head) || SOLIDS.has(head) || head === "MAPPED_ITEM" || head.endsWith("SHAPE_REPRESENTATION") || (head === "(" && /REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION|LENGTH_UNIT|GLOBAL_UNIT_ASSIGNED_CONTEXT/i.test(body()));
  scan(text, (_id, head, body) => wanted(head, body), (id, inst) => {
    const first = inst[0]![0];
    if (SOLIDS.has(first)) solidIds.add(id);
    else if (first === "MAPPED_ITEM") mapped.add(id);
    else {
      entities.set(id, inst);
      const unit = lengths?.get(id) ?? lengthUnitOf(inst);
      if (unit !== null) lengthUnits.set(id, unit);
      for (const u of refs(inst.find(([t]) => t === "GLOBAL_UNIT_ASSIGNED_CONTEXT")?.[1][0])) assigned.add(u);
    }
  });
  // The units the representations are in: an inch is defined by a millimetre, which no representation uses.
  const used = [...lengthUnits].filter(([id]) => assigned.has(id));
  const units = [...new Set((used.length ? used : [...lengthUnits]).map(([, u]) => Math.round(u * 1e9) / 1e9))];
  if (units.length > 1) return { error: `it uses ${units.length} length units` };
  const mm = units[0] ?? 1;
  const typed = (id: number, type: string) => entities.get(id)?.find((x) => x[0] === type)?.[1];
  const kind = (id: number) => entities.get(id)?.[0]?.[0];

  const products = new Map<number, string>();
  const productIds = new Map<number, string>();
  const formations = new Map<number, number>();
  const definitions = new Map<number, number>();
  const nauo = new Map<number, { parent: number; child: number; name: string }>();
  const pds = new Map<number, number>();
  const reps = new Map<number, number[]>();
  const repItems = new Map<number, number[]>();
  const links: [number, number][] = [];
  const placedBy = new Map<number, { rel: number }>();
  const transforms = new Map<number, { rep1: number; rep2: number; idt: number }>();
  const idts = new Map<number, [number, number]>();
  for (const [id, inst] of entities) {
    const [type, args] = inst[0]!;
    if (inst.length > 1) {
      const rr = typed(id, "REPRESENTATION_RELATIONSHIP");
      const rrwt = typed(id, "REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION");
      if (rr && rrwt) {
        const [rep1, rep2, idt] = [ref(rr[2]), ref(rr[3]), ref(rrwt[0])];
        if (rep1 !== null && rep2 !== null && idt !== null) transforms.set(id, { rep1, rep2, idt });
      }
      continue;
    }
    if (type === "PRODUCT") products.set(id, str(args[1]) || str(args[0])), productIds.set(id, str(args[0]));
    else if (type.startsWith("PRODUCT_DEFINITION_FORMATION")) setRef(formations, id, args[2]);
    else if (type === "PRODUCT_DEFINITION" || type === "PRODUCT_DEFINITION_WITH_ASSOCIATED_DOCUMENTS") setRef(definitions, id, args[2]);
    else if (type === "NEXT_ASSEMBLY_USAGE_OCCURRENCE") {
      const [parent, child] = [ref(args[3]), ref(args[4])];
      if (parent !== null && child !== null) nauo.set(id, { parent, child, name: str(args[1]) || str(args[0]) });
    } else if (type === "PRODUCT_DEFINITION_SHAPE") setRef(pds, id, args[2]);
    else if (type === "SHAPE_DEFINITION_REPRESENTATION") {
      const [of, rep] = [ref(args[0]), ref(args[1])];
      if (of !== null && rep !== null) reps.set(of, [...(reps.get(of) ?? []), rep]);
    } else if (type === "SHAPE_REPRESENTATION_RELATIONSHIP") {
      const [a, b] = [ref(args[2]), ref(args[3])];
      if (a !== null && b !== null) links.push([a, b]);
    } else if (type === "CONTEXT_DEPENDENT_SHAPE_REPRESENTATION") {
      const [rel, shape] = [ref(args[0]), ref(args[1])];
      if (rel !== null && shape !== null) placedBy.set(shape, { rel });
    } else if (type === "ITEM_DEFINED_TRANSFORMATION") {
      const [a, b] = [ref(args[2]), ref(args[3])];
      if (a !== null && b !== null) idts.set(id, [a, b]);
    } else if (type.endsWith("SHAPE_REPRESENTATION")) repItems.set(id, refs(args[1]));
  }
  if (!nauo.size) return null;

  // Each product definition's representations: those its shape names, and those linked to them without a transform.
  const linked = new Map<number, number[]>();
  for (const [a, b] of links) {
    linked.set(a, [...(linked.get(a) ?? []), b]);
    linked.set(b, [...(linked.get(b) ?? []), a]);
  }
  const shapeOf = new Map<number, number>();
  for (const [shape, of] of pds) shapeOf.set(of, shape);
  const repsOf = (pd: number): Set<number> => {
    const out = new Set<number>();
    const todo = [...(reps.get(shapeOf.get(pd) ?? -1) ?? [])];
    while (todo.length) {
      const r = todo.pop()!;
      if (out.has(r)) continue;
      out.add(r);
      todo.push(...(linked.get(r) ?? []));
    }
    return out;
  };

  // The transformations' axis placements, then their points and directions (passes 2 and 3).
  const axisIds = new Set<number>();
  for (const [a, b] of idts.values()) axisIds.add(a).add(b);
  const axes = new Map<number, [number | null, number | null, number | null]>();
  scan(text, (id, head) => head === "AXIS2_PLACEMENT_3D" && axisIds.has(id), (id, inst) => {
    const args = inst[0]![1];
    axes.set(id, [ref(args[1]), ref(args[2]), ref(args[3])]);
  });
  const vecIds = new Set<number>();
  for (const a of axes.values()) for (const v of a) if (v !== null) vecIds.add(v);
  const vectors = new Map<number, number[]>();
  scan(text, (id, head) => (head === "CARTESIAN_POINT" || head === "DIRECTION") && vecIds.has(id), (id, inst) => {
    const list = inst[0]![1][1];
    if (Array.isArray(list)) vectors.set(id, list.map((x) => (typeof x === "number" ? x : NaN)));
  });
  const frame = (axis: number): Placement | null => {
    const a = axes.get(axis);
    if (!a || a[0] === null) return null;
    const p = vectors.get(a[0]);
    const z = unitVec(a[1] === null ? [0, 0, 1] : vectors.get(a[1]));
    const x0Raw = a[2] === null ? [1, 0, 0] : vectors.get(a[2]);
    if (!p || p.length < 3 || !p.every(Number.isFinite) || !z || !x0Raw || x0Raw.length < 3 || !x0Raw.slice(0, 3).every(Number.isFinite)) return null;
    const x0: Vec3 = [x0Raw[0]!, x0Raw[1]!, x0Raw[2]!];
    // The reference direction made square to the axis (ISO 10303-42 first_proj_axis); a parallel one falls back to X or Y.
    let x = unitVec(sub(x0, scale(z, dot(x0, z))));
    if (!x) x = unitVec(Math.abs(z[0]) < 0.9 ? sub([1, 0, 0], scale(z, z[0])) : sub([0, 1, 0], scale(z, z[1])));
    if (!x) return null;
    const y = cross(z, x);
    return [x[0], y[0], z[0], p[0]! * mm, x[1], y[1], z[1], p[1]! * mm, x[2], y[2], z[2], p[2]! * mm];
  };

  // Every placement: the child's frame mapped onto the parent's.
  const parts = new Map<number, { name: string; number: string; solids: number[]; uses: StepUse[] }>();
  const part = (pd: number) => {
    let p = parts.get(pd);
    if (!p) {
      const product = formations.get(definitions.get(pd) ?? -1);
      const solids: number[] = [];
      for (const r of repsOf(pd)) {
        for (const item of repItems.get(r) ?? []) {
          if (mapped.has(item)) return { error: `product definition #${pd} places its shape by a MAPPED_ITEM` } as const;
          if (solidIds.has(item) && !solids.includes(item)) solids.push(item);
        }
      }
      p = { name: product === undefined ? "" : (products.get(product) ?? ""), number: product === undefined ? "" : (productIds.get(product) ?? ""), solids: solids.sort((a, b) => a - b), uses: [] };
      parts.set(pd, p);
    }
    return p;
  };
  for (const [id, use] of [...nauo].sort((a, b) => a[0] - b[0])) {
    if (kind(use.parent) === undefined || kind(use.child) === undefined) return { error: `NEXT_ASSEMBLY_USAGE_OCCURRENCE #${id} names a product definition the file lacks` };
    const parent = part(use.parent);
    if ("error" in parent) return parent;
    const child = part(use.child);
    if ("error" in child) return child;
    const shape = [...pds].find(([, of]) => of === id)?.[0];
    const rel = shape === undefined ? undefined : placedBy.get(shape)?.rel;
    const t = rel === undefined ? undefined : transforms.get(rel);
    if (!t) return { error: `NEXT_ASSEMBLY_USAGE_OCCURRENCE #${id} has no transformation this reader follows` };
    const pair = idts.get(t.idt);
    if (!pair) return { error: `NEXT_ASSEMBLY_USAGE_OCCURRENCE #${id} is placed by a transformation other than an ITEM_DEFINED_TRANSFORMATION` };
    const mine = repsOf(use.child);
    // The item of the child's representation is the one mapped onto the other (OCCT and most writers put the child's
    // representation first; some put it second).
    const [from, to] = mine.has(t.rep1) ? pair : mine.has(t.rep2) ? [pair[1], pair[0]] : [null, null];
    if (from === null || to === null) return { error: `the transformation of NEXT_ASSEMBLY_USAGE_OCCURRENCE #${id} relates no representation of the part it places` };
    const a = frame(from);
    const b = frame(to);
    if (!a || !b) return { error: `an axis placement of NEXT_ASSEMBLY_USAGE_OCCURRENCE #${id} cannot be read` };
    parent.uses.push({ id, child: use.child, placement: mulMat(b, invertRigid(a)), name: use.name });
  }
  const placed = new Set([...nauo.values()].map((u) => u.child));
  const roots = [...parts.keys()].filter((pd) => !placed.has(pd)).sort((a, b) => a - b);
  if (!roots.length) return { error: "every product is placed in another (the tree has no top)" };
  return { parts, roots };
}

/** One instance, as types with their arguments (a complex instance holds several). */
export type Instance = [string, Value[]][];
export type Value = number | string | { readonly ref: number } | null | Value[];

const STRUCTURE = new Set([
  "PRODUCT",
  "PRODUCT_DEFINITION_FORMATION",
  "PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE",
  "PRODUCT_DEFINITION",
  "PRODUCT_DEFINITION_WITH_ASSOCIATED_DOCUMENTS",
  "NEXT_ASSEMBLY_USAGE_OCCURRENCE",
  "PRODUCT_DEFINITION_SHAPE",
  "SHAPE_DEFINITION_REPRESENTATION",
  "SHAPE_REPRESENTATION_RELATIONSHIP",
  "CONTEXT_DEPENDENT_SHAPE_REPRESENTATION",
  "ITEM_DEFINED_TRANSFORMATION",
]);
export const SOLIDS = new Set(["MANIFOLD_SOLID_BREP", "BREP_WITH_VOIDS", "SHELL_BASED_SURFACE_MODEL"]);

/** Comments and space. A comment ends at its first end mark and nowhere else, or many in a row would be tried in every way. */
const COMMENTS = String.raw`\s*(?:/\*(?:[^*]|\*(?!/))*\*/\s*)*`;
const TYPE = String.raw`(\(|[A-Za-z_][A-Za-z0-9_]*)`;
const HEAD = new RegExp(String.raw`^${COMMENTS}#(\d+)\s*=\s*${TYPE}`);
const HEAD_WITH_COMMENTS = new RegExp(String.raw`^${COMMENTS}#(\d+)${COMMENTS}=${COMMENTS}${TYPE}`);

/** Calls `visit` for each instance of the DATA section whose head `want` takes (a simple instance's type, or "(" for a
 *  complex one), parsed, with the stretch of the text it takes, up to its `;`. Strings and comments are skipped as the
 *  standard has them; linear in the text. `inner`: an instance with a comment between its number and its type counts
 *  too, which an assembly is read without. */
export function scan(text: string, want: (id: number, head: string, body: () => string) => boolean, visit: (id: number, inst: Instance, start: number, end: number) => void, inner = false): void {
  const n = text.length;
  let i = text.search(/\bDATA\s*;/);
  if (i < 0) return;
  i = text.indexOf(";", i) + 1;
  let start = i;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === 0x27) {
      i++;
      while (i < n && !(text.charCodeAt(i) === 0x27 && text.charCodeAt(i + 1) !== 0x27)) i += text.charCodeAt(i) === 0x27 ? 2 : 1;
      i++;
      continue;
    }
    if (c === 0x2f && text.charCodeAt(i + 1) === 0x2a) {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (c === 0x3b) {
      const head = (inner ? HEAD_WITH_COMMENTS : HEAD).exec(text.slice(start, Math.min(i, start + (inner ? 100_000 : 400))));
      if (head) {
        const id = Number(head[1]);
        const type = head[2]!.toUpperCase();
        if (want(id, type, () => text.slice(start, i))) {
          const inst = parseInstance(text.slice(start + head[0].length - head[2]!.length, i));
          if (inst) visit(id, inst, start, i);
        }
      } else if (/^\s*ENDSEC\b/.test(text.slice(start, start + 40))) return;
      start = i + 1;
    }
    i++;
  }
}

/** `TYPE(args)` or `(TYPE(args) TYPE(args) …)`, parsed; null when it is not. */
function parseInstance(body: string): Instance | null {
  const p = new Parser(body);
  p.space();
  if (p.peek() === "(") {
    p.next();
    const out: Instance = [];
    for (;;) {
      p.space();
      if (p.peek() === ")") return out;
      const one = p.typed();
      if (!one) return null;
      out.push(one);
    }
  }
  const one = p.typed();
  return one ? [one] : null;
}

class Parser {
  private i = 0;
  constructor(private readonly s: string) {}
  peek(): string {
    return this.s[this.i] ?? "";
  }
  next(): string {
    return this.s[this.i++] ?? "";
  }
  space(): void {
    for (;;) {
      while (/\s/.test(this.peek())) this.i++;
      if (this.s.startsWith("/*", this.i)) {
        const end = this.s.indexOf("*/", this.i + 2);
        this.i = end < 0 ? this.s.length : end + 2;
      } else return;
    }
  }
  typed(): [string, Value[]] | null {
    this.space();
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(this.s.slice(this.i, this.i + 200));
    if (!m) return null;
    this.i += m[0].length;
    this.space();
    if (this.next() !== "(") return null;
    const args = this.list();
    return args ? [m[0].toUpperCase(), args] : null;
  }
  /** The values up to the `)` that closes the list (its `(` already read). */
  list(): Value[] | null {
    const out: Value[] = [];
    for (;;) {
      this.space();
      if (this.peek() === ")") {
        this.i++;
        return out;
      }
      const v = this.value();
      if (v === undefined) return null;
      out.push(v);
      this.space();
      if (this.peek() === ",") this.i++;
      else if (this.peek() !== ")") return null;
    }
  }
  value(): Value | undefined {
    this.space();
    const c = this.peek();
    if (c === "'") {
      let j = this.i + 1;
      let out = "";
      for (; j < this.s.length; j++) {
        if (this.s[j] === "'") {
          if (this.s[j + 1] === "'") {
            out += "'";
            j++;
          } else break;
        } else out += this.s[j];
      }
      this.i = j + 1;
      return out;
    }
    if (c === "#") {
      const m = /^#(\d+)/.exec(this.s.slice(this.i, this.i + 24));
      if (!m) return undefined;
      this.i += m[0].length;
      return { ref: Number(m[1]) };
    }
    if (c === "(") {
      this.i++;
      return this.list() ?? undefined;
    }
    if (c === "$" || c === "*") {
      this.i++;
      return null;
    }
    if (c === ".") {
      const end = this.s.indexOf(".", this.i + 1);
      if (end < 0) return undefined;
      const e = this.s.slice(this.i, end + 1);
      this.i = end + 1;
      return e;
    }
    const num = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(this.s.slice(this.i, this.i + 64));
    if (num) {
      this.i += num[0].length;
      return Number(num[0]);
    }
    // A typed value (LENGTH_MEASURE(1.E-7)): its type and its values.
    const t = this.typed();
    return t ? [t[0], ...t[1]] : undefined;
  }
}

export const ref = (v: Value | undefined): number | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? v.ref : null);
export const refs = (v: Value | undefined): number[] => (Array.isArray(v) ? v.map(ref).filter((x): x is number => x !== null) : []);
export const str = (v: Value | undefined): string => (typeof v === "string" ? v : "");
function setRef(map: Map<number, number>, id: number, v: Value | undefined): void {
  const r = ref(v);
  if (r !== null) map.set(id, r);
}

/** A length unit's size in mm, when the instance is one: an SI unit (with its prefix) or a unit converted from one by a
 *  known name (inch, foot). */
export function lengthUnitOf(inst: Instance): number | null {
  if (!inst.some(([t]) => t === "LENGTH_UNIT")) return null;
  const si = inst.find(([t]) => t === "SI_UNIT")?.[1];
  if (si && si[1] === ".METRE.") return SI_PREFIX[String(si[0])] ?? null;
  const conv = inst.find(([t]) => t === "CONVERSION_BASED_UNIT")?.[1];
  if (conv) return NAMED_UNITS[str(conv[0]).trim().toUpperCase()] ?? null;
  return null;
}
const SI_PREFIX: Record<string, number> = { null: 1000, ".MILLI.": 1, ".CENTI.": 10, ".DECI.": 100, ".MICRO.": 1e-3, ".NANO.": 1e-6, ".KILO.": 1e6 };
const NAMED_UNITS: Record<string, number> = { INCH: 25.4, IN: 25.4, FOOT: 304.8, FT: 304.8, MILLIMETRE: 1, MILLIMETER: 1, MM: 1, METRE: 1000, METER: 1000, M: 1000, CENTIMETRE: 10, CENTIMETER: 10, CM: 10 };

function unitVec(v: readonly number[] | undefined): Vec3 | null {
  if (!v || v.length < 3 || !v.slice(0, 3).every(Number.isFinite)) return null;
  const l = Math.hypot(v[0]!, v[1]!, v[2]!);
  return l > 1e-12 ? [v[0]! / l, v[1]! / l, v[2]! / l] : null;
}

/** A part as an import brings it in: its name, the bodies of the kernel's read it holds (0-based, the first placement
 *  of each of its solids), and the parts placed in it. */
export interface PlanPart {
  readonly name: string;
  /** Its product's part number (PRODUCT.id), `""` when it has none. */
  readonly number?: string;
  readonly bodies: readonly number[];
  readonly uses: readonly StepUse[];
}

/** How an import brings a file in as components: the parts by product definition, and the one at the top. */
export interface StepPlan {
  readonly parts: ReadonlyMap<number, PlanPart>;
  readonly top: number;
}

/** The deepest tree an import follows (the import's own component already takes 1 level of MAX_PLACEMENT_DEPTH). */
const MAX_PLAN_DEPTH = MAX_PLACEMENT_DEPTH - 1;
/** The virtual part above several top products. */
export const PLAN_TOP = -1;

/** The components an import makes of `assembly`, checked against the kernel's read of the same file (`entities` and
 *  `locations`: each body's STEP entity and where the file places it, as readStep gave them): each part's solids must
 *  come once per place the tree puts the part, at those places. Why not, when they do not agree (the import then comes
 *  in flat). A part placed once, where its parent stands, with its parent's name and nothing placed in it, is its
 *  parent's own bodies (how an XCAF writer, NuoCAD's included, writes an assembly's own bodies). */
export function stepAssemblyPlan(assembly: StepAssembly, entities: readonly (number | null)[], locations: readonly (Placement | null)[]): StepPlan | { readonly error: string } {
  const parts = new Map<number, { name: string; number: string; solids: number[]; uses: StepUse[] }>();
  for (const [pd, p] of assembly.parts) parts.set(pd, { name: p.name, number: p.number ?? "", solids: [...p.solids], uses: [...p.uses] });
  const usedCount = new Map<number, number>();
  for (const p of parts.values()) for (const u of p.uses) usedCount.set(u.child, (usedCount.get(u.child) ?? 0) + 1);
  for (const p of parts.values()) {
    p.uses = p.uses.filter((u) => {
      const child = parts.get(u.child)!;
      const own = !child.uses.length && usedCount.get(u.child) === 1 && isIdentity(u.placement) && child.name === p.name;
      if (own) p.solids.push(...child.solids);
      return !own;
    });
  }
  const top = assembly.roots.length === 1 ? assembly.roots[0]! : PLAN_TOP;
  if (top === PLAN_TOP) parts.set(PLAN_TOP, { name: "", number: "", solids: [], uses: assembly.roots.map((pd, k) => ({ id: -1 - k, child: pd, placement: IDENTITY_MAT })) });
  // Where the tree puts each part, from the top down.
  const places = new Map<number, Placement[]>();
  const walk = (pd: number, at: Placement, depth: number): string | null => {
    if (depth > MAX_PLAN_DEPTH) return `its tree is more than ${MAX_PLAN_DEPTH} levels deep, or holds itself`;
    places.set(pd, [...(places.get(pd) ?? []), at]);
    for (const u of parts.get(pd)!.uses) {
      const why = walk(u.child, mulMat(at, u.placement), depth + 1);
      if (why) return why;
    }
    return null;
  };
  const why = walk(top, IDENTITY_MAT, 0);
  if (why) return { error: why };
  const plan = new Map<number, PlanPart>();
  for (const [pd, p] of parts) {
    const at = places.get(pd);
    if (!at) continue;
    const bodies: number[] = [];
    for (const e of p.solids) {
      const mine = entities.flatMap((x, k) => (x === e ? [k] : []));
      if (!mine.length) continue;
      if (mine.length !== at.length) return { error: `solid #${e} comes ${mine.length} times, where the tree places its part ${at.length} times` };
      // Each place the tree gives the part holds one of the kernel's copies of the solid.
      const left = [...mine];
      for (const m of at) {
        const k = left.findIndex((x) => near(locations[x] ?? IDENTITY_MAT, m));
        if (k < 0) return { error: `solid #${e} stands where the tree places no copy of its part` };
        left.splice(k, 1);
      }
      bodies.push(mine[0]!);
    }
    plan.set(pd, { name: p.name, number: p.number, bodies, uses: p.uses });
  }
  const placed = new Set([...plan.values()].flatMap((p) => p.bodies));
  const stray = entities.findIndex((e, k) => !placed.has(k) && !entities.slice(0, k).includes(e) && (e === null || ![...parts.values()].some((p) => p.solids.includes(e))));
  if (stray >= 0) return { error: `body ${stray + 1} belongs to no part of the tree` };
  return { parts: plan, top };
}

/** Whether a placement leaves things where they are (within rounding). */
export function isIdentity(m: Placement): boolean {
  return near(m, IDENTITY_MAT);
}

/** Two placements alike within rounding: 1e-6 on the rotation, 1e-5 mm on the translation (relative past 100 mm). */
function near(a: Placement, b: Placement): boolean {
  for (let k = 0; k < 12; k++) {
    const tol = k % 4 === 3 ? 1e-5 * Math.max(1, Math.abs(b[k]!) / 100) : 1e-6;
    if (!(Math.abs(a[k]! - b[k]!) <= tol)) return false;
  }
  return true;
}
