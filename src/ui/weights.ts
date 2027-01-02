// What the design's bodies are made of and weigh, as the dialogs show it (Physical Material, Center of Mass, Measure): the
// answers of material.list and inspect.measure for the revision they were read at, and masses in words. A body nobody
// gave a material weighs as Default (1.29 g/cm³, upstream's DEFAULT_MATERIAL): every place that shows its mass says so.

import { useEffect, useState } from "react";
import type { Look } from "../ops/appearance";
import { BUILT_IN, DEFAULT_MATERIAL, gramsOf } from "../ops/materials";
import type { MaterialCard } from "../ops/materialCard";
import { rolledTo, useStore } from "./store";

/** A material a body can be given (material.list). */
export interface MaterialRow {
  readonly name: string;
  readonly density_g_cm3: number;
  readonly appearance?: Look | null;
  /** One the design defines: it can be edited and deleted. */
  readonly user?: true;
  readonly physical_card?: MaterialCard;
}

/** What a body is made of and weighs (inspect.measure). `volume` and `mass` are null for a surface body, `mass` 0 for a
 *  body left out of the mass (`out`, body.mass). `given`: `mass` is what body.mass gave it, whatever it is made of. */
export interface WeighedBody {
  readonly name: string;
  readonly volume: number | null;
  readonly material: string;
  readonly mass: number | null;
  readonly out: boolean;
  readonly given: boolean;
}

export interface Weights {
  readonly revision: number;
  readonly materials: readonly MaterialRow[];
  readonly bodies: ReadonlyMap<string, WeighedBody>;
}

/** The materials and what every body weighs now, or why they can't be read. */
export async function readWeights(): Promise<Weights | { readonly error: string }> {
  const s = useStore.getState();
  const [list, measured] = await Promise.all([s.read("material.list", {}), s.read("inspect.measure", {})]);
  if (!list.ok) return { error: list.error.what };
  if (!measured.ok) return { error: measured.error.what };
  const rows = (measured.value as { bodies: { name: string; measures: { volume_mm3: number | null }; material: string; mass_g: number | null; left_out?: true; mass_given?: true }[] }).bodies;
  return {
    // The older of the two, should a change land between the reads: what is told by it is then read again.
    revision: Math.min(list.revision ?? 0, measured.revision ?? 0),
    // material.list gives the look of the design's own materials alone, as upstream's: a built-in one's is its table's.
    materials: (list.value as { materials: MaterialRow[] }).materials.map((m) => (m.user ? m : { ...m, appearance: BUILT_IN.find((b) => b.name === m.name)?.look ?? null })),
    bodies: new Map(rows.map((b) => [b.name, { name: b.name, volume: b.measures.volume_mm3, material: b.material, mass: b.mass_g, out: b.left_out === true, given: b.mass_given === true }])),
  };
}

/** The weights of the design as it is now, read again after each change; null until the first answer. */
export function useWeights(): Weights | null {
  const revision = useStore((x) => x.snapshot?.state.revision ?? 0), back = useStore(rolledTo);
  const [now, setNow] = useState<Weights | null>(null);
  useEffect(() => {
    let left = false;
    void readWeights().then((w) => {
      if (left) return;
      if ("error" in w) useStore.getState().setDialogError(w.error);
      else setNow(w);
    });
    return () => void (left = true);
  }, [revision, back]);
  return now;
}

/** What `b` weighs in grams made of `material`; null for a surface body, 0 for one left out, and the mass it is given
 *  for one that has it. */
export function massAs(b: WeighedBody, material: MaterialRow): number | null {
  return b.volume === null ? null : b.out ? 0 : b.given ? b.mass : gramsOf(b.volume, material.density_g_cm3);
}

/** `grams` in words: "0.0421 g", "62.80 g", "1.234 kg". */
export function massText(grams: number): string {
  if (grams === 0) return "0 g";
  // From what two decimals would round to 1000.00 g.
  if (Math.abs(grams) >= 999.995) return `${(grams / 1000).toFixed(3)} kg`;
  return `${Math.abs(grams) >= 1 ? grams.toFixed(2) : Number(grams.toPrecision(3))} g`;
}

/** `names` in words: the first few, and how many more. */
export function listed(names: readonly string[], most = 5): string {
  return names.length > most ? `${names.slice(0, most).join(", ")} and ${names.length - most} more` : names.join(", ");
}

/** Which of `names` weigh as Default, in words; null when none does. */
export function guessedText(names: readonly string[]): string | null {
  if (!names.length) return null;
  return `No material given to ${listed(names)}: ${names.length === 1 ? "it weighs" : "they weigh"} as ${DEFAULT_MATERIAL} (1.29 g/cm³), which is a guess.`;
}
