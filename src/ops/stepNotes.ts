// What the import of a STEP file guessed or left out, read from its text, as OCCT's reader says none of it (upstream
// crates/kernel-solidcore/src/step_in/mod.rs and free_curves.rs, MIT OR Apache-2.0, taken under MIT, and solidcore-step's
// units.rs length_unit_note and angle_unit_note, Apache-2.0 only, rewritten here in TypeScript, at 0b976da3bc24; #34933,
// #37899, #37884, #35951; see NOTICE and ATTRIBUTION.md). Where OCCT reads a file otherwise
// than upstream does, the words say what OCCT does: a length unit that names another quantity is read as a metre, a
// missing angle unit as degrees, and the bodies of a product no top-level product reaches are not brought in.

import { placeholderName, readStepString } from "./step.js";
import { ref, refs, scan, SOLIDS, str, type Instance, type Value } from "./stepAssembly.js";

/** The warnings of a file, how many free curves they name, and why nothing came in where the reader made no body of it
 *  (null when the text gives no reason). */
export interface StepNotes {
  readonly notes: readonly string[];
  readonly curves: number;
  readonly nothing: string | null;
}

/** How many contexts, and how many curve names, a file's warnings give, and how many characters of each name. */
const NAMED = 3;
const NAME_CHARS = 60;
/** How far a conversion based unit is followed (upstream factor). */
const UNIT_DEPTH = 4;

const SI_PREFIXES: Readonly<Record<string, number>> = { EXA: 1e18, PETA: 1e15, TERA: 1e12, GIGA: 1e9, MEGA: 1e6, KILO: 1e3, HECTO: 1e2, DECA: 1e1, DECI: 1e-1, CENTI: 1e-2, MILLI: 1e-3, MICRO: 1e-6, NANO: 1e-9, PICO: 1e-12, FEMTO: 1e-15, ATTO: 1e-18 };

type Entities = ReadonlyMap<number, Instance>;

const record = (inst: Instance | undefined, type: string): readonly Value[] | undefined => inst?.find(([t]) => t === type)?.[1];
const has = (inst: Instance | undefined, type: string) => record(inst, type) !== undefined;
/** The name in an enumeration `.NAME.`, or null (a string in the file could read the same, which no unit holds). */
const enumOf = (v: Value | undefined): string | null => (typeof v === "string" && /^\.\w+\.$/u.test(v) ? v.slice(1, -1).toUpperCase() : null);

function push(map: Map<number, number[]>, key: number, value: number): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** The attributes (name, items, context) of a representation: its own, or a complex one's `REPRESENTATION` record. */
function representation(inst: Instance): readonly Value[] | null {
  if (inst.length === 1) return inst[0]![0].endsWith("REPRESENTATION") ? inst[0]![1] : null;
  return record(inst, "REPRESENTATION") ?? inst.find(([t, args]) => t.endsWith("REPRESENTATION") && args.length >= 3)?.[1] ?? null;
}

/** The notes of a STEP file's text. A file whose text breaks the reader has none: they are a courtesy. */
export function stepNotes(bytes: Uint8Array): StepNotes {
  try {
    const text = new TextDecoder().decode(bytes);
    const curves = freeCurves(text);
    const cut = unreachedProducts(text);
    const left = curves ? `${curves.counted} not imported: curves that belong to no face or edge can't be imported yet` : null;
    return {
      curves: curves?.count ?? 0,
      notes: [...unitNotes(text), ...(left ? [left] : []), ...(cut ? [cut] : [])],
      nothing: curves?.only ? `the file holds only free curves, which can't be imported yet: ${curves.counted}` : cut,
    };
  } catch {
    return { notes: [], curves: 0, nothing: null };
  }
}

/** What the file leaves unsaid or unreadable about the units its bodies are in, and what they are read as. */
function unitNotes(text: string): string[] {
  const units = new Map<number, Instance>();
  const contexts = new Map<number, number[]>(); // a context → the items of its representations that hold bodies
  const reps: (readonly Value[])[] = [];
  const bodies = new Set<number>();
  const wanted = (head: string, body: () => string) =>
    SOLIDS.has(head) || head.endsWith("REPRESENTATION") || head.endsWith("MEASURE_WITH_UNIT") || (head === "(" && /GLOBAL_UNIT_ASSIGNED_CONTEXT|LENGTH_UNIT|PLANE_ANGLE_UNIT|MEASURE_WITH_UNIT|REPRESENTATION\s*\(/iu.test(body()));
  scan(text, (_id, head, body) => wanted(head, body), (id, inst) => {
    if (SOLIDS.has(inst[0]![0])) return void bodies.add(id);
    const rep = representation(inst);
    if (rep) reps.push(rep);
    else units.set(id, inst);
  });
  for (const rep of reps) {
    const items = refs(rep[1]);
    if (!items.some((x) => bodies.has(x))) continue;
    const context = ref(rep[2]) ?? 0;
    for (const x of items) push(contexts, context, x);
  }
  const out: string[] = [];
  const unread = new Map<number, string>();
  for (const context of contexts.keys()) {
    const why = lengthNote(units, context);
    if (why) out.push(context ? `representation context #${context}: ${why}` : `a representation names no context, so its lengths are read as 1 mm per unit`);
    const angle = angleNote(units, context);
    if (angle) unread.set(context, angle);
  }
  if (unread.size) {
    // Only worth saying where an angle is read, which takes the whole file: it is walked for such a file alone.
    const all = new Map<number, Instance>();
    scan(text, () => true, (id, inst) => all.set(id, inst));
    for (const [context, why] of unread) if (readsAngle(all, contexts.get(context)!)) out.push(`representation context #${context}: ${why}`);
  }
  return out.length > NAMED ? [...out.slice(0, NAMED), `${out.length - NAMED} more notes on the file's units`] : out;
}

/** The last unit of a kind the context lists (the one geometry takes), or null. */
function unitOf(units: Entities, context: number, kind: "LENGTH_UNIT" | "PLANE_ANGLE_UNIT"): number | null {
  return refs(record(units.get(context), "GLOBAL_UNIT_ASSIGNED_CONTEXT")?.[0]).filter((u) => has(units.get(u), kind)).at(-1) ?? null;
}

/** Whether unit `id` states its size: an SI unit of `base` with no prefix or one STEP defines, or a conversion from such a
 *  unit by a number above zero. */
function stated(units: Entities, id: number | null, base: "METRE" | "RADIAN", depth = 0): boolean {
  const e = id === null || depth > UNIT_DEPTH ? undefined : units.get(id);
  if (!e) return false;
  const si = record(e, "SI_UNIT");
  if (si) return enumOf(si[1]) === base && (si[0] === null || Object.hasOwn(SI_PREFIXES, enumOf(si[0]) ?? ""));
  const measure = units.get(ref(record(e, "CONVERSION_BASED_UNIT")?.[1]) ?? -1)?.[0]?.[1];
  const value = Array.isArray(measure?.[0]) ? measure[0][1] : measure?.[0];
  return typeof value === "number" && value > 0 && stated(units, ref(measure?.[1]), base, depth + 1);
}

function lengthNote(units: Entities, context: number): string | null {
  if (!units.has(context)) return "it is missing, so lengths are read as 1 mm per unit";
  const unit = unitOf(units, context, "LENGTH_UNIT");
  if (unit === null) return "it names no length unit, so lengths are read as 1 mm per unit";
  if (stated(units, unit, "METRE")) return null;
  const si = record(units.get(unit), "SI_UNIT");
  // OCCT takes an SI length unit for a metre whatever it names, and a prefix it does not know for none.
  if (!si) return `length unit #${unit} has no size this reader can read, so lengths are read as 1 mm per unit`;
  const prefix = enumOf(si[0]);
  if (si[0] !== null && !Object.hasOwn(SI_PREFIXES, prefix ?? "")) return `length unit #${unit} has an SI prefix STEP does not define${prefix === null ? "" : ` (.${prefix}.)`}, so it is read as no prefix (1000 mm per unit)`;
  return `length unit #${unit} names .${enumOf(si[1]) ?? "?"}. in place of the metre, so lengths are read as ${Number((1000 * (prefix === null ? 1 : SI_PREFIXES[prefix]!)).toPrecision(12))} mm per unit`;
}

function angleNote(units: Entities, context: number): string | null {
  if (!units.has(context)) return null; // lengthNote says it
  const unit = unitOf(units, context, "PLANE_ANGLE_UNIT");
  if (unit === null) return "it names no plane angle unit, so angles are read as degrees";
  return stated(units, unit, "RADIAN") ? null : `plane angle unit #${unit} has no size this reader can read, so the file's angles may be misread`;
}

/** Curves made from the curve their second attribute names (upstream wraps_a_curve). */
const WRAPS = new Set(["SURFACE_CURVE", "SEAM_CURVE", "INTERSECTION_CURVE", "BOUNDED_SURFACE_CURVE", "TRIMMED_CURVE", "CURVE_REPLICA"]);

function allRefs(v: Value, out: number[]): void {
  const r = ref(v);
  if (r !== null) out.push(r);
  else if (Array.isArray(v)) for (const x of v) allRefs(x, out);
}

/** Whether reading `items` reads a number as an angle: a cone's semi angle, or the parameters that trim a circle or an
 *  ellipse where the curve is not an edge's (a swept profile). An edge is followed to its 3D curve only, a PCURVE and a
 *  mapped item not at all (upstream reads_angle). */
function readsAngle(all: Entities, items: readonly number[]): boolean {
  const queue = [...items];
  const seen = new Set<number>();
  const byParameter = (v: Value | undefined) => Array.isArray(v) && v.some((x) => ref(x) === null);
  while (queue.length) {
    const id = queue.pop()!;
    const e = seen.has(id) ? undefined : all.get(id);
    seen.add(id);
    if (!e) continue;
    const [type, args] = e[0]!;
    if (type === "MAPPED_ITEM" || type === "PCURVE") continue;
    if (type === "EDGE_CURVE") {
      let curve = ref(args[3]);
      for (let k = 0; k < 32 && curve !== null; k++) {
        const c = all.get(curve);
        if (c?.length !== 1 || !WRAPS.has(c[0]![0])) break;
        curve = ref(c[0]![1][1]);
      }
      if (curve !== null) queue.push(curve);
      continue;
    }
    if (type === "CONICAL_SURFACE") return true;
    if (type === "TRIMMED_CURVE" && ["CIRCLE", "ELLIPSE"].includes(all.get(ref(args[1]) ?? -1)?.[0]?.[0] ?? "") && byParameter(args[2]) && byParameter(args[3])) return true;
    for (const [, values] of e) for (const v of values) allRefs(v, queue);
  }
  return false;
}

/** The curve entities a geometric set may list (a complex instance says `CURVE` itself). */
const CURVES = new Set(["LINE", "CIRCLE", "ELLIPSE", "PARABOLA", "HYPERBOLA", "CLOTHOID", "POLYLINE", "B_SPLINE_CURVE", "B_SPLINE_CURVE_WITH_KNOTS", "BEZIER_CURVE", "UNIFORM_CURVE", "QUASI_UNIFORM_CURVE", "TRIMMED_CURVE", "COMPOSITE_CURVE", "OFFSET_CURVE_3D", "CURVE_REPLICA", "SURFACE_CURVE", "SEAM_CURVE", "INTERSECTION_CURVE", "BOUNDED_CURVE", "BOUNDED_SURFACE_CURVE"]);

/** The curves of the file's geometric sets that no edge uses, counted with the first names the file gives them, and
 *  whether the representations hold no geometry but these curves and points; null when there are none. A set that no
 *  representation lists (an annotation's drawing) is not looked at. */
function freeCurves(text: string): { readonly count: number; readonly counted: string; readonly only: boolean } | null {
  if (!/\bGEOMETRIC_(?:CURVE_)?SET\s*\(/iu.test(text)) return null;
  const all = new Map<number, Instance>();
  scan(text, () => true, (id, inst) => all.set(id, inst));
  const isPoint = (e: Instance) => has(e, "POINT") || e[0]![0].endsWith("POINT");
  // An item that places or describes something and draws nothing itself.
  const drawsNothing = (e: Instance) => /^(?:AXIS|CARTESIAN_TRANSFORMATION_OPERATOR)|^MAPPED_ITEM$|(?:STYLED|REPRESENTATION)_ITEM$/u.test(e[0]![0]) || has(e, "MEASURE_REPRESENTATION_ITEM");
  const listed = new Set<number>();
  for (const inst of all.values()) for (const x of refs(representation(inst)?.[1])) listed.add(x);
  const curves = new Map<number, number>(); // curve → the first set listing it
  let only = true;
  for (const set of [...listed].sort((a, b) => a - b)) {
    const e = all.get(set);
    if (!e) continue;
    if (!has(e, "GEOMETRIC_SET") && !has(e, "GEOMETRIC_CURVE_SET")) {
      only &&= isPoint(e) || drawsNothing(e);
      continue;
    }
    for (const id of refs(e.length > 1 ? record(e, "GEOMETRIC_SET")?.[0] : e[0]![1][1])) {
      const item = all.get(id);
      if (!item) continue;
      if (has(item, "CURVE") || CURVES.has(item[0]![0])) {
        if (!curves.has(id)) curves.set(id, set);
      } else if (!isPoint(item)) only = false;
    }
  }
  if (!curves.size) return null;
  const used = new Set<number>();
  for (const e of all.values()) {
    if (e[0]![0] !== "EDGE_CURVE") continue;
    for (let id = ref(e[0]![1][3]); id !== null && !used.has(id); ) {
      used.add(id);
      const c = all.get(id);
      id = c && WRAPS.has(c[0]![0]) ? ref(c[0]![1][1]) : null;
    }
  }
  for (const id of used) curves.delete(id);
  if (!curves.size) return null;
  const given = (id: number): string | null => {
    const e = all.get(id)!;
    const name = str((e.length > 1 ? record(e, "REPRESENTATION_ITEM") : e[0]![1])?.[0]);
    return usableName(readStepString(name));
  };
  const names: string[] = [];
  for (const [curve, set] of [...curves].sort((a, b) => a[0] - b[0])) {
    if (names.length === NAMED) break;
    const name = given(curve) ?? given(set);
    if (name && !names.includes(name)) names.push(name);
  }
  const more = curves.size > names.length && names.length === NAMED ? ", …" : "";
  return { count: curves.size, counted: `${curves.size} free curve(s)${names.length ? ` (${names.map((n) => `"${n}"`).join(", ")}${more})` : ""}`, only };
}

/** The product definitions no top-level product reaches through the assembly (its parent is missing, or it and its parent
 *  are components of one another), and whether some of them are in a loop; null when every one is reached. */
function unreachedProducts(text: string): string | null {
  if (!/NEXT_ASSEMBLY_USAGE_OCCURRENCE/iu.test(text)) return null;
  const all = new Map<number, Instance>();
  scan(text, (_id, head) => head === "PRODUCT" || head.startsWith("PRODUCT_DEFINITION") || head === "NEXT_ASSEMBLY_USAGE_OCCURRENCE", (id, inst) => all.set(id, inst));
  const definitions: number[] = [];
  const children = new Map<number, number[]>();
  const placed = new Set<number>();
  for (const [id, inst] of all) {
    const [type, args] = inst[0]!;
    if (type === "PRODUCT_DEFINITION" || type === "PRODUCT_DEFINITION_WITH_ASSOCIATED_DOCUMENTS") definitions.push(id);
    if (type !== "NEXT_ASSEMBLY_USAGE_OCCURRENCE") continue;
    const [parent, child] = [ref(args[3]), ref(args[4])];
    if (parent === null || child === null) continue;
    push(children, parent, child);
    placed.add(child);
  }
  const reached = new Set(definitions.filter((pd) => !placed.has(pd)));
  for (const pd of reached) for (const child of children.get(pd) ?? []) reached.add(child); // a Set grows while it is walked
  const left = definitions.filter((pd) => !reached.has(pd)).sort((a, b) => a - b);
  if (!left.length) return null;
  // Peel the definitions with no component left among them: whatever cannot be peeled lies in or under a loop.
  const inside = new Set(left);
  const open = new Map<number, number>();
  const parents = new Map<number, number[]>();
  for (const pd of left) {
    const own = (children.get(pd) ?? []).filter((c) => inside.has(c));
    open.set(pd, own.length);
    for (const c of own) push(parents, c, pd);
  }
  const ready = left.filter((pd) => open.get(pd) === 0);
  for (const pd of ready) {
    for (const parent of parents.get(pd) ?? []) {
      open.set(parent, open.get(parent)! - 1);
      if (open.get(parent) === 0) ready.push(parent);
    }
  }
  const nameOf = (pd: number): string => {
    const product = all.get(ref(all.get(ref(all.get(pd)?.[0]?.[1][2]) ?? -1)?.[0]?.[1][2]) ?? -1)?.[0]?.[1];
    return clipName(readStepString(str(product?.[1]) || str(product?.[0])));
  };
  return `${left.length} product definition(s) are not reachable from any top-level product${ready.length < left.length ? ", and some of them are components of one another" : ""} (first #${left[0]}, "${nameOf(left[0]!)}"): their assembly structure and the bodies they hold are left out`;
}

const clipName = (name: string): string => [...name.replace(/\p{Cc}/gu, "").trim()].slice(0, NAME_CHARS).join("");
const usableName = (name: string): string | null => (placeholderName(name) ? null : clipName(name) || null);
