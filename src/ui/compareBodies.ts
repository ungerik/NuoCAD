// The Compare Bodies dialog's logic (NuoCAD's own dialog: upstream has the command and its place in INSPECT, and no
// dialog for it): two bodies and a tolerance; Compute runs inspect.compare and lists the differences in volume, area and
// centre of mass, how far apart the surfaces are, and each place where only one body has material. The view shows those
// places through the bodies, red where only the first has material and green where only the second has, and a place
// picked in the list alone, with its box. Kept apart from the React dialog so the rows and calls are tested without a
// DOM.

import type { CompareResult } from "../ops/commands/inspect.compare";
import { parseMm } from "./interference";
import { useStore, type CompareBodiesState, type Overlay } from "./store";

type Region = CompareResult["regions"][number];

/** A fresh dialog: on the two bodies selected when it opened, or one selected as the first; in a design of only two
 *  bodies, on those. */
export function newCompareDialog(selected: readonly string[], all: readonly string[]): CompareBodiesState {
  const picked = selected.length > 2 ? [] : selected;
  const [a, b] = all.length === 2 ? [...picked, ...all.filter((x) => !picked.includes(x))] : picked;
  return { kind: "compareBodies", a: a ?? null, b: b ?? null, active: a !== undefined && b === undefined ? "b" : "a", tolerance: "0.01", region: null };
}

/** The dialog with `body` picked into its active input, or why it cannot be. A result's place no longer applies. */
export function withCompared(d: CompareBodiesState, body: string): Partial<CompareBodiesState> | string {
  if (body === (d.active === "a" ? d.b : d.a)) return "Compare Bodies: that body is the other one already; pick two different bodies";
  return d.active === "a" ? { a: body, active: "b", region: null } : { b: body, region: null };
}

/** What to say of picked bodies that stand in more than one place: only the first is compared. Null when none does. */
export function furtherPlaces(d: CompareBodiesState, bodies: readonly { readonly name: string; readonly placement?: number }[]): string | null {
  const several = [d.a, d.b].filter((x) => bodies.some((b) => b.name === x && b.placement !== undefined));
  return several.length ? `${several.join(" and ")} ${several.length > 1 ? "stand" : "stands"} in more than one place: the first is compared.` : null;
}

/** inspect.compare's params for the dialog's fields, or what is missing. */
export function compareParams(d: CompareBodiesState): Record<string, unknown> | string {
  if (!d.a || !d.b) return "pick the two bodies to compare";
  const tolerance = parseMm(d.tolerance);
  if (tolerance === null || tolerance < 0.001 || tolerance > 10) return "the tolerance must be a length from 0.001 to 10 mm";
  return { a: d.a, b: d.b, tolerance, evidence: true };
}

/** One row of the results: `region` is the place it lists, to be picked. */
export interface CompareRow {
  readonly label: string;
  readonly value: string;
  readonly help: string;
  readonly region?: number;
}

export interface CompareGroup {
  readonly label: string;
  readonly severity: "normal" | "error" | "success" | "warning";
  readonly rows: readonly CompareRow[];
}

/** A number with at most `digits` decimals, and more where it would otherwise read as 0. */
function num(v: number, digits = 3): string {
  const r = Number(v.toFixed(digits));
  return String(r === 0 && v !== 0 ? Number(v.toPrecision(2)) : r);
}
/** A distance between surfaces, with the digits it takes to tell on which side of `tolerance` it is. */
function far(v: number, tolerance: number): string {
  if (v < 1e-6) return num(v);
  for (let digits = 4; digits < 15; digits++) {
    const r = Number(v.toPrecision(digits));
    if (r > tolerance === v > tolerance) return v < 1 || digits > 4 ? String(r) : num(v);
  }
  return String(v);
}
const signed = (v: number, digits?: number) => `${v > 0 ? "+" : ""}${num(v, digits)}`;

function regionRow(r: Region, tolerance: number): CompareRow {
  const volume = r.volume_mm3 === null ? "not measured" : `${r.measured_by === "sampled" ? "≈ " : ""}${num(r.volume_mm3)} mm³`;
  const at = (r.center ?? r.at).map((x) => num(x)).join(", ");
  const why = r.measured_by === "sampled" ? "\nan approximate volume: see the notes below" : r.not_measured ? `\n${r.not_measured}` : "";
  return { label: `Place ${r.index}`, value: volume, help: `at ${at}\nsurfaces up to ${far(r.max_deviation_mm, tolerance)} mm apart${why}\nclick to show it alone in the view`, region: r.index };
}

/** The result as the dialog lists it: how `b` differs from `a`, how far apart the surfaces are, the places on each side,
 *  then what makes the comparison less certain. */
export function compareGroups(r: CompareResult): CompareGroup[] {
  const d = r.difference;
  const [a, b] = [r.a.name, r.b.name];
  const groups: CompareGroup[] = [
    {
      label: `${b} compared with ${a}`,
      severity: "normal",
      rows: [
        { label: "Volume", value: d.volume_mm3 === null ? "not a solid" : `${signed(d.volume_mm3)} mm³${d.volume_percent === null ? "" : ` (${signed(d.volume_percent, 2)} %)`}`, help: `${a}: ${r.a.volume_mm3 === null ? "encloses no volume" : `${num(r.a.volume_mm3)} mm³`}\n${b}: ${r.b.volume_mm3 === null ? "encloses no volume" : `${num(r.b.volume_mm3)} mm³`}` },
        { label: "Area", value: `${signed(d.area_mm2)} mm²`, help: `${a}: ${num(r.a.area_mm2)} mm²\n${b}: ${num(r.b.area_mm2)} mm²` },
        ...(d.center_of_mass && d.center_of_mass_distance_mm !== null ? [{ label: "Center of mass", value: `${num(d.center_of_mass_distance_mm)} mm away`, help: `moved by ${d.center_of_mass.map((x) => num(x)).join(", ")} mm` }] : []),
      ],
    },
    {
      label: "Between the surfaces",
      severity: "normal",
      rows: [
        { label: "Largest distance", value: `${far(r.deviation.max_mm, r.tolerance_mm)} mm`, help: `from ${a}: ${far(r.deviation.a_to_b.max_mm, r.tolerance_mm)} mm\nfrom ${b}: ${far(r.deviation.b_to_a.max_mm, r.tolerance_mm)} mm` },
        { label: "Mean distance", value: `${num(Math.max(r.deviation.a_to_b.mean_mm, r.deviation.b_to_a.mean_mm))} mm`, help: `from ${a}: ${num(r.deviation.a_to_b.mean_mm)} mm\nfrom ${b}: ${num(r.deviation.b_to_a.mean_mm)} mm` },
      ],
    },
  ];
  for (const [side, name, severity] of [["only_in_a", a, "error"], ["only_in_b", b, "success"]] as const) {
    const rows = r.regions.filter((x) => x.side === side).map((x) => regionRow(x, r.tolerance_mm));
    if (rows.length) groups.push({ label: `Only in ${name} · Volume`, severity, rows });
  }
  if (r.unlisted_regions) groups.push({ label: `${r.unlisted_regions} more place${r.unlisted_regions === 1 ? "" : "s"} not listed`, severity: "warning", rows: [] });
  if (r.warnings.length) groups.push({ label: "Notes", severity: "warning", rows: r.warnings.map((w) => ({ label: w, value: "", help: w })) });
  return groups;
}

/** The result in a line. */
export function compareHeadline(r: CompareResult): string {
  // Rounded, when it has more than six digits, so that what is said of it stays true.
  const n = r.regions.length + r.unlisted_regions, six = Number(r.tolerance_mm.toPrecision(6)), off = 10 ** (Math.floor(Math.log10(r.tolerance_mm)) - 5);
  const within = `${six !== r.tolerance_mm && six > r.tolerance_mm === n > 0 ? Number((six + (n ? -off : off)).toPrecision(6)) : six} mm`;
  if (!r.identical && !n) return `The surfaces agree within ${within}, but one body encloses no volume`;
  return r.identical ? `Identical within ${within}` : `${n} place${n === 1 ? "" : "s"} differ${n === 1 ? "s" : ""} by more than ${within}`;
}

/** The twelve edges of a box, as gaps the view draws as lines. */
function boxEdges({ min, max }: Region["bbox"], ok: boolean): Overlay["gaps"] {
  const corner = (k: number): [number, number, number] => [k & 1 ? max[0] : min[0], k & 2 ? max[1] : min[1], k & 4 ? max[2] : min[2]];
  return [0, 1, 2, 3, 4, 5, 6, 7].flatMap((k) => [1, 2, 4].filter((bit) => !(k & bit)).map((bit) => ({ from: corner(k), to: corner(k | bit), ok })));
}

/** What the view draws for a result: every place's material, or only the place `region` with its box round it. A place
 *  without triangles (its volume was sampled, or not measured) is drawn as its box. */
export function compareOverlay(r: CompareResult, revision: number, region: number | null): Overlay {
  const shown = r.regions.filter((x) => region === null || x.index === region);
  return {
    revision,
    meshes: shown.flatMap((x) => (x.evidence_mesh ? [{ ...x.evidence_mesh, tone: x.side === "only_in_a" ? ("error" as const) : ("success" as const) }] : [])),
    gaps: shown.flatMap((x) => (region !== null || !x.evidence_mesh ? boxEdges(x.bbox, x.side === "only_in_b") : [])),
  };
}

/** Runs the dialog's comparison; answers the result, or why there is none. */
export async function runCompare(d: CompareBodiesState): Promise<{ result: CompareResult; revision: number } | { error: string }> {
  const params = compareParams(d);
  if (typeof params === "string") return { error: params };
  const s = useStore.getState();
  const r = await s.read("inspect.compare", params);
  if (!r.ok) return { error: r.error.what.replace(/^inspect\.compare: /, "") };
  return { result: r.value as CompareResult, revision: r.revision ?? s.snapshot?.state.revision ?? 0 };
}
