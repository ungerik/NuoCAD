// The sizes a STEP file states for its length and angle units, read from its text, and the text OCCT reads them right
// from (upstream #40672, solidcraft crates/geom/src/step_text.rs complex_measures and solidcore's step/units.rs
// measure_params at ca999a7d371d; see NOTICE and ATTRIBUTION.md).
//
// A unit converted from another (`CONVERSION_BASED_UNIT('INCH',#6)`) names its conversion factor, 25.4 of a millimetre.
// The factor may be a complex instance, `#6=(LENGTH_MEASURE_WITH_UNIT()MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#5));`:
// ISO 10303-21 lists the records of one in alphabetical order, so an empty record comes before the one that holds the
// value. OCCT 8.0.1 knows no such pair: it reads a length unit written so as 1 mm (with a value in the first record,
// without a word) and an angle unit as a degree. It does the same to a unit converted from a unit that is converted
// itself, a foot from an inch, and to a factor whose type is written in small letters. Upstream reads all three, so here
// each such factor is written anew, before OCCT gets the text, as a plain instance in the SI unit it comes down to.
//
// A design made before this keeps the sizes it had: its imports carry no `complex_unit_factors`, and their file goes to
// OCCT as it is (Replayer.stepFile).

import { lengthUnitOf, ref, refs, scan, type Instance, type Value } from "./stepAssembly.js";

/** What a file says of its units that builds before upstream's #40672 did not read. */
export interface StepUnits {
  /** The file, each factor OCCT cannot read written as one it can. */
  readonly bytes: Uint8Array;
  /** Each converted length unit's size in mm by its factor, by entity number: what the placements are in. */
  readonly lengths: ReadonlyMap<number, number>;
  /** Whether the shapes read otherwise than before; false where only the placements do (an assembly in a unit whose name
   *  says no size, or another one than its factor). */
  readonly shapes: boolean;
  /** Whether solidcraft before #40672 missed a factor too: it read the first record of a complex one, here empty. */
  readonly emptyFirst: boolean;
}

type Kind = "LENGTH_UNIT" | "PLANE_ANGLE_UNIT";
const SI: Readonly<Record<Kind, string>> = { LENGTH_UNIT: ".METRE.", PLANE_ANGLE_UNIT: ".RADIAN." };
const MEASURE: Readonly<Record<Kind, string>> = { LENGTH_UNIT: "LENGTH_MEASURE", PLANE_ANGLE_UNIT: "PLANE_ANGLE_MEASURE" };
/** Most conversions followed from one unit (upstream MAX_CONVERSION_DEPTH): a deeper chain, or a cycle, has no size. */
const MAX_CONVERSIONS = 4;

/** The short names ISO 10303 gives the entities a unit is made of. */
const SHORT: Readonly<Record<string, string>> = { CNBSUN: "CONVERSION_BASED_UNIT", LNGUNT: "LENGTH_UNIT", PLANUN: "PLANE_ANGLE_UNIT", SUNT: "SI_UNIT", GUAC: "GLOBAL_UNIT_ASSIGNED_CONTEXT", MSWTUN: "MEASURE_WITH_UNIT", LMWU: "LENGTH_MEASURE_WITH_UNIT", PLMWU: "POSITIVE_LENGTH_MEASURE_WITH_UNIT", PAMWU: "PLANE_ANGLE_MEASURE_WITH_UNIT", PPAMWU: "POSITIVE_PLANE_ANGLE_MEASURE_WITH_UNIT" };
const UNIT_RECORD = new RegExp(`_UNIT\\b|GLOBAL_UNIT_ASSIGNED_CONTEXT|\\b(?:${Object.keys(SHORT).join("|")})\\b`, "iu");
const CONVERTED = /CONVERSION_BASED_UNIT|CNBSUN/iu;
const ASSEMBLY = /NEXT_ASSEMBLY_USAGE_OCCURRENCE/iu;

const record = (inst: Instance | undefined, type: string): readonly Value[] | undefined => inst?.find(([t]) => t === type)?.[1];

/** The value and unit of the conversion factor `inst`: those of its `…MEASURE_WITH_UNIT` record that holds both,
 *  whichever record of a complex one it is (upstream measure_params). */
function measureOf(inst: Instance | undefined): { readonly value: number; readonly unit: number } | null {
  const args = inst?.find(([t, a]) => t.endsWith("MEASURE_WITH_UNIT") && a.length >= 2)?.[1];
  const value = Array.isArray(args?.[0]) ? args[0][1] : args?.[0];
  const unit = ref(args?.[1]);
  return typeof value === "number" && Number.isFinite(value) && value > 0 && unit !== null ? { value, unit } : null;
}

/** `x` as a STEP real: the shortest text that reads back as the same number, with the point STEP asks for. */
function real(x: number): string {
  const [mantissa, exponent] = String(x).split("e");
  return `${mantissa}${mantissa!.includes(".") ? "" : "."}${exponent === undefined ? "" : `E${exponent}`}`;
}

/** What the units of a STEP file say that a read of its text as it is misses; null for the most files, which read the
 *  same either way. A file whose text breaks the reader reads as it is. */
export function stepUnits(bytes: Uint8Array): StepUnits | null {
  // One character a byte, so a place in the text is one in the file, whatever its names are encoded in.
  const text = new TextDecoder("latin1").decode(bytes);
  if (!CONVERTED.test(text)) return null;
  const units = new Map<number, Instance>();
  const places = new Map<number, readonly [number, number]>();
  /** The instances with a type written in small letters. */
  const lower = new Set<number>();
  const assigned = new Set<number>();
  scan(
    text,
    (_id, head, body) => (head === "(" ? UNIT_RECORD.test(body()) : (SHORT[head] ?? head).endsWith("MEASURE_WITH_UNIT")),
    (id, raw, start, end) => {
      const inst: Instance = raw.map(([t, args]) => [SHORT[t] ?? t, args]);
      units.set(id, inst);
      places.set(id, [start, end]);
      if (/[a-z]/u.test(text.slice(start, end).replace(/'(?:[^']|'')*'|\/\*[\s\S]*?\*\//gu, ""))) lower.add(id);
      for (const u of refs(record(inst, "GLOBAL_UNIT_ASSIGNED_CONTEXT")?.[0])) assigned.add(u);
    },
    true,
  );
  /** How many of the SI unit `base` the converted unit `id` is, whether OCCT reads that from the file as it is, and
   *  whether the first record of a factor on the way there is empty. */
  const converted = (id: number, kind: Kind, depth = 0): { readonly factor: number; readonly base: number; readonly read: boolean; readonly empty: boolean } | null => {
    const at = ref(record(units.get(id), "CONVERSION_BASED_UNIT")?.[1]);
    const measure = at === null || depth >= MAX_CONVERSIONS ? null : measureOf(units.get(at));
    const from = measure && units.get(measure.unit);
    if (!from || !record(from, kind)) return null;
    const records = units.get(at!)!;
    const empty = records[0]![1].length < 2;
    if (record(from, "SI_UNIT")?.[1] === SI[kind]) return { factor: measure.value, base: measure.unit, read: records.length === 1 && !lower.has(at!), empty };
    const next = converted(measure.unit, kind, depth + 1);
    return next && { factor: measure.value * next.factor, base: next.base, read: false, empty: empty || next.empty };
  };
  const lengths = new Map<number, number>();
  const edits = new Map<number, string>();
  let named = true;
  let emptyFirst = false;
  for (const id of assigned) {
    const inst = units.get(id);
    for (const kind of ["LENGTH_UNIT", "PLANE_ANGLE_UNIT"] as const) {
      const c = record(inst, kind) ? converted(id, kind) : null;
      if (!c) continue;
      const factorAt = ref(record(inst, "CONVERSION_BASED_UNIT")![1])!;
      if (!c.read) edits.set(factorAt, `\n#${factorAt}=${MEASURE[kind]}_WITH_UNIT(${MEASURE[kind]}(${real(c.factor)}),#${c.base})`);
      emptyFirst ||= c.empty;
      if (kind !== "LENGTH_UNIT") continue;
      const base = lengthUnitOf(units.get(c.base)!);
      if (base === null) continue;
      lengths.set(id, c.factor * base);
      named &&= Math.abs((lengthUnitOf(inst!) ?? 0) / (c.factor * base) - 1) < 1e-9;
    }
  }
  if (!edits.size && (named || !ASSEMBLY.test(text))) return null;
  return { bytes: spliced(bytes, [...edits].map(([id, by]) => ({ at: places.get(id)!, by }))), lengths, shapes: edits.size > 0, emptyFirst };
}

/** `bytes` with each stretch `at` replaced by the ASCII text `by`. */
function spliced(bytes: Uint8Array, edits: readonly { readonly at: readonly [number, number]; readonly by: string }[]): Uint8Array {
  if (!edits.length) return bytes;
  const parts: Uint8Array[] = [];
  let from = 0;
  for (const { at, by } of [...edits].sort((a, b) => a.at[0] - b.at[0])) {
    parts.push(bytes.subarray(from, at[0]), new TextEncoder().encode(by));
    from = at[1];
  }
  parts.push(bytes.subarray(from));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let to = 0;
  for (const p of parts) (out.set(p, to), (to += p.length));
  return out;
}
