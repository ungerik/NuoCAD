// Adapted from solidcraft crates/doc/src/bom.rs, crates/doc/src/bom/quantity.rs, crates/doc/src/csv.rs and
// crates/engine/src/cmd/bom.rs (`request`, `rows_json`, `row_json`, `csv`) at b01cd9515700fedc2f2bc2051b472dc93859d65e
// (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// The bill of materials of an assembly (the design, or one component): the rows a bill of materials view lists (step L5
// of docs/plans/2026-11-18-extensions-mesh-assemblies.md). One rule (`classify`) decides for each placement whether it is
// counted in a row and how what it holds is walked, from the bill of materials type it counts as, the view and the
// component's shape; rows gather placements by part number (or by definition), sorted by part number.
//
// Where NuoCAD differs from upstream (each also in the CHANGELOG and the port ledger's notes):
// - A placement is an occurrence (step A1): a part placed four times counts four, as upstream's. A design given without
//   its occurrences (a unit test's) has each component once in its parent. Patterns copying a part's bodies
//   (`copied_parts`) and linked designs (A3) wait.
// - A row's mass is null for whatever reason it isn't known (some body encloses no volume, there is nothing to weigh, or
//   the row's definitions differ), as upstream's reply gives it; the reason is not kept.
// - No configurations switch a part off, so `show_suppressed_parts` changes nothing; item numbers are positional (the
//   numbering commands, assembly.bom.renumber and assembly.bom.item.set, are not ported) and `numbered` is false.
// - The core writes no files: `path` is refused, and `format` (csv or json) returns the file's text as `text`.

import { ROOT_COMPONENT } from "../log/document.js";
import type { ComponentState } from "./components.js";
import { BOM_QUANTITY, BOM_TYPE, BOM_TYPES, DESCRIPTION, FINISH, MATERIAL, PART_NUMBER, REVISION, type BomType, type Metadata } from "./metadata.js";
import { amount, partText, type Amount } from "./partprops.js";

/** The views (upstream View): parts only, the first level, all levels. */
export const VIEWS = ["flat", "top", "all"] as const;
export type View = (typeof VIEWS)[number];
/** What one row gathers (upstream Group). */
export const GROUPS = ["part_number", "definition"] as const;
export type Group = (typeof GROUPS)[number];

/** The most placements and levels one list walks (upstream MAX_PLACEMENTS, MAX_PLACEMENT_DEPTH). */
export const MAX_PLACEMENTS = 100_000;
export const MAX_PLACEMENT_DEPTH = 64;

/** What a bill of materials lists (upstream Request). */
export interface BomRequest {
  /** The assembly listed: a component id, or "root" for the design. */
  readonly source: string;
  readonly view: View;
  readonly group: Group;
  /** A normal part with a part number is one row, what it holds listed under it (group_children). */
  readonly fold: boolean;
  /** In all levels, a purchased part's contents are listed under it too. */
  readonly purchasedContents: boolean;
  /** Weigh each row's part and the assembly. */
  readonly mass?: boolean;
}

/** A row's quantity (upstream Quantity): no part has a bom_quantity, pieces, a length in mm, or unknown. */
export type Quantity = { readonly kind: "count" } | { readonly kind: "pieces"; readonly value: number } | { readonly kind: "length"; readonly value: number } | { readonly kind: "unknown"; readonly why: "mixed" | "invalid" };

/** What one of a row's parts stands for (upstream Holds). */
type Holds = "all" | "own" | "all_but_purchased";

/** One row of a view (upstream Row, without its keys). */
export interface BomRow {
  item: number;
  readonly bomType: BomType;
  readonly components: readonly string[];
  readonly names: string[];
  partNumber: string;
  description: string;
  revision: string;
  finish: string;
  readonly properties: Record<string, string>;
  materials: string[];
  statics: string[];
  readonly count: number;
  readonly each: number;
  readonly quantity: Quantity;
  readonly holds: Holds;
  /** What one of the row's parts weighs, grams: null when it isn't known, missing when the request didn't ask. */
  mass?: number | null;
  children: BomRow[];
}

export interface Bom {
  readonly source: string;
  readonly rows: BomRow[];
  readonly totalOccurrences: number;
  /** What the assembly weighs, grams, but for reference parts: weighed on its own, never added up from the rows. */
  readonly totalMass?: number | null;
}

/** A body as a bill of materials reads it. */
export interface BomBody {
  readonly component: string;
  /** Its physical material's name. */
  readonly material?: string;
  /** What it weighs, grams (0 for one left out of the mass); null when that isn't known. Asked once, with `mass` only. */
  readonly grams?: () => number | null;
}

/** What something weighs and how many bodies that is; null when one of them can't be weighed (upstream Weighed). */
type Weighed = { readonly grams: number; readonly bodies: number } | null;

/** The design as a bill of materials reads it. */
export interface BomDesign {
  readonly components: ReadonlyMap<string, Readonly<ComponentState>>;
  readonly bodies: ReadonlyMap<string, BomBody>;
  readonly metadata: Metadata;
  readonly rootName: string;
  /** Each placement (step A1): the component placed and the component it is placed in. Without it, each component sits
   *  once in its parent. */
  readonly occurrences?: ReadonlyMap<string, { readonly component: string; readonly parent: string; readonly bomType?: BomType }>;
}

/** A component's bill of materials type: normal when missing or a word this build doesn't know (upstream bom_type). */
export function bomTypeOf(m: Metadata | undefined): BomType {
  const t = partText(m, BOM_TYPE);
  return t !== null && (BOM_TYPES as readonly string[]).includes(t) ? (t as BomType) : "normal";
}

interface Member {
  readonly component: string;
  readonly bomType: BomType;
}

/** The design's structure, looked up once (upstream Tree). */
class Tree {
  readonly children = new Map<string, Member[]>();
  /** Each component's own bodies, in the design's order. */
  readonly bodies = new Map<string, BomBody[]>();
  private readonly weighed = new Map<string, Weighed>();
  readonly amounts = new Map<string, Amount | null>();
  constructor(readonly design: BomDesign) {
    const placements: readonly { readonly component: string; readonly parent: string; readonly bomType?: BomType }[] = design.occurrences ? [...design.occurrences.values()] : [...design.components.values()].map((c) => ({ component: c.id, parent: c.parent }));
    for (const o of placements) {
      const c = design.components.get(o.component);
      if (!c) continue;
      const list = this.children.get(o.parent) ?? [];
      list.push({ component: c.id, bomType: o.bomType ?? bomTypeOf(c.metadata) });
      this.children.set(o.parent, list);
    }
    for (const c of design.components.values()) {
      const q = partText(c.metadata, BOM_QUANTITY);
      if (q !== null) {
        const a = amount(q);
        this.amounts.set(c.id, "error" in a ? null : a);
      }
    }
    for (const b of design.bodies.values()) {
      const own = this.bodies.get(b.component);
      if (own) own.push(b);
      else this.bodies.set(b.component, [b]);
    }
  }
  contents(id: string): readonly Member[] {
    return this.children.get(id) ?? [];
  }
  metadata(id: string): Metadata {
    return id === ROOT_COMPONENT ? this.design.metadata : (this.design.components.get(id)?.metadata ?? {});
  }
  /** What a row of `member` gathers by (upstream `part`). */
  part(member: Member, group: Group): string {
    const pn = partText(this.metadata(member.component), PART_NUMBER);
    return pn !== null && group === "part_number" ? `n:${pn}` : `d:${member.component}`;
  }
  staticMaterial(id: string): string | null {
    return partText(this.metadata(id), MATERIAL);
  }
  /** The components placed in `id` that are part of what it stands for as `holds` says (upstream `adding`). */
  adding(id: string, holds: Holds): Member[] {
    return this.contents(id).filter((m) => adds(holds, m.bomType));
  }
  /** The materials of what one of `id` stands for, each once (upstream made_of): its static material when it has bodies
   *  of its own, else those bodies'; then of what is placed in it. */
  madeOf(id: string, holds: Holds, depth: number, memo: Map<string, string[]>): string[] {
    const key = `${id}\u0000${holds}`;
    const known = memo.get(key);
    if (known) return known;
    if (depth > MAX_PLACEMENT_DEPTH) throw new Error(tooBig());
    const names: string[] = [];
    const own = this.staticMaterial(id);
    const bodies = this.bodies.get(id) ?? [];
    if (own !== null) {
      if (bodies.length) pushOnce(names, own);
    } else for (const b of bodies) if (b.material !== undefined) pushOnce(names, b.material);
    if (holds !== "own") {
      for (const child of this.adding(id, holds)) {
        const m = this.staticMaterial(child.component);
        if (m !== null && child.bomType !== "phantom") pushOnce(names, m);
        else for (const n of this.madeOf(child.component, holds, depth + 1, memo)) pushOnce(names, n);
      }
    }
    memo.set(key, names);
    return names;
  }
  /** What one of `id` weighs as `holds` says (upstream weigh): its own bodies, and of what is placed in it everything
   *  that adds to it. Each definition is weighed once for each kind of row. */
  weigh(id: string, holds: Holds, depth = 0): Weighed {
    const key = `${id}\u0000${holds}`;
    const known = this.weighed.get(key);
    if (known !== undefined) return known;
    if (depth > MAX_PLACEMENT_DEPTH) throw new Error(tooBig());
    const parts: Weighed[] = holds === "own"
      ? (this.bodies.get(id) ?? []).map((b) => {
          const grams = b.grams?.() ?? null;
          return grams === null ? null : { grams, bodies: 1 };
        })
      : [this.weigh(id, "own", depth), ...this.adding(id, holds).map((c) => this.weigh(c.component, holds, depth + 1))];
    const total = parts.reduce<Weighed>((t, p) => t && p && { grams: t.grams + p.grams, bodies: t.bodies + p.bodies }, { grams: 0, bodies: 0 });
    const weighed = total && Number.isFinite(total.grams) ? total : null;
    this.weighed.set(key, weighed);
    return weighed;
  }
}

/** Two measures of one part, modelled apart, are the same within this share (upstream MEASURE_ACCURACY). */
const MEASURE_ACCURACY = 1e-4;

/** What one of a row's parts weighs, from what each of its definitions weighs: known when each one is, has something to
 *  weigh, and they agree (upstream agree). */
function agree(weighed: readonly Weighed[]): number | null {
  const first = weighed[0];
  if (!first) return null;
  const same = (w: Weighed): boolean => w !== null && w.bodies > 0 && Math.abs(w.grams - first.grams) <= MEASURE_ACCURACY * Math.max(Math.abs(w.grams), Math.abs(first.grams));
  return weighed.every(same) ? first.grams : null;
}

function pushOnce(names: string[], name: string): void {
  if (!names.includes(name)) names.push(name);
}

function tooBig(): string {
  return `the assembly places more than ${MAX_PLACEMENTS} components or nests more than ${MAX_PLACEMENT_DEPTH} levels deep`;
}

type Walk = "listed" | "purchased_only";
interface Shape {
  readonly contents: boolean;
  readonly bodies: boolean;
  readonly folded: boolean;
  readonly openPurchased: boolean;
}
interface Step {
  readonly row: boolean;
  readonly inside: Walk | null;
  readonly kit: boolean;
  readonly holds: Holds;
}

/** Whether a placement is counted in a row, how what it holds is walked and what its row stands for (upstream classify). */
function classify(view: View, walk: Walk, bomType: BomType, shape: Shape): Step {
  const nothing: Step = { row: false, inside: null, kit: false, holds: "all" };
  const row = (holds: Holds): Step => ({ ...nothing, row: true, holds });
  const contents = (w: Walk): Walk | null => (shape.contents ? w : null);
  if (bomType === "reference") return nothing;
  if (bomType === "phantom") return walk === "listed" ? { row: shape.bodies, inside: "listed", kit: false, holds: "own" } : { ...nothing, inside: walk };
  if (bomType === "purchased") {
    if (walk === "listed" && view === "all" && shape.openPurchased) return { ...row("all"), inside: contents("listed"), kit: true };
    return row("all");
  }
  if (walk === "purchased_only") return { ...nothing, inside: contents("purchased_only") };
  if (bomType === "inseparable") {
    if (shape.folded) return { ...row("all"), inside: contents("purchased_only"), kit: true };
    return view === "flat" ? { ...row("all_but_purchased"), inside: contents("purchased_only") } : row("all");
  }
  if (shape.folded) return { ...row("all"), inside: contents("listed"), kit: true };
  if (view === "flat") return { row: !shape.contents || shape.bodies, inside: contents("listed"), kit: false, holds: "own" };
  if (view === "top") return row("all");
  return { ...row("all"), inside: contents("listed"), kit: true };
}

/** A placement of `bomType` inside a part is part of what the part stands for as `holds` says (upstream adds). */
function adds(holds: Holds, bomType: BomType): boolean {
  if (holds === "own") return false;
  if (holds === "all") return bomType !== "reference";
  return bomType !== "reference" && !classify("flat", "purchased_only", bomType, { contents: false, bodies: false, folded: false, openPurchased: false }).row;
}

interface Entry {
  readonly member: Member;
  readonly holds: Holds;
  readonly kit: number | null;
}

/** Every placement below the assembly that is a row, once (upstream walk). */
function walk(tree: Tree, request: BomRequest): Entry[] {
  interface Frame { readonly component: string; readonly depth: number; readonly walk: Walk; readonly kit: number | null }
  const entries: Entry[] = [];
  let visited = 0;
  const stack: Frame[] = [{ component: request.source, depth: 0, walk: "listed", kit: null }];
  while (stack.length) {
    const frame = stack.pop()!;
    for (const placed of tree.contents(frame.component)) {
      visited++;
      if (frame.depth >= MAX_PLACEMENT_DEPTH || visited > MAX_PLACEMENTS) throw new Error(tooBig());
      const component = placed.component;
      const [view, folds] = frame.kit !== null ? [request.view === "all" ? ("all" as const) : ("flat" as const), false] : [request.view, request.fold];
      const numbered = partText(tree.metadata(component), PART_NUMBER) !== null;
      const shape: Shape = { contents: tree.children.has(component), bodies: tree.bodies.has(component), folded: folds && numbered, openPurchased: request.purchasedContents };
      const step = classify(view, frame.walk, placed.bomType, shape);
      const here = entries.length;
      if (step.row) entries.push({ member: placed, holds: step.holds, kit: frame.kit });
      if (step.inside !== null) stack.push({ component, depth: frame.depth + 1, walk: step.inside, kit: step.kit ? here : frame.kit });
    }
  }
  return entries;
}

/** Quantities added up (upstream add_up): `undefined` is a placement without a quantity (one piece), null one whose
 *  quantity no longer evaluates. */
function addUp(amounts: readonly (Amount | null | undefined)[]): Quantity {
  let pieces: number | null = null;
  let length: number | null = null;
  let typed = false;
  for (const a of amounts) {
    if (a === null) return { kind: "unknown", why: "invalid" };
    typed ||= a !== undefined;
    if (a === undefined) pieces = (pieces ?? 0) + 1;
    else if ("pieces" in a) pieces = (pieces ?? 0) + a.pieces;
    else length = (length ?? 0) + a.length;
  }
  if (!typed) return { kind: "count" };
  if (pieces !== null && length !== null) return { kind: "unknown", why: "mixed" };
  if (length !== null) return { kind: "length", value: length };
  return { kind: "pieces", value: pieces ?? 0 };
}

/** Rows by part number, rows without one after them by name, one part's rows by type (upstream list_order). */
function listOrder(a: BomRow, b: BomRow): number {
  const cmp = (x: string | readonly string[], y: string | readonly string[]): number => {
    if (Array.isArray(x) && Array.isArray(y)) {
      for (let i = 0; i < Math.min(x.length, y.length); i++) {
        const c = cmp(x[i]!, y[i]!);
        if (c) return c;
      }
      return x.length - y.length;
    }
    return x < y ? -1 : x > y ? 1 : 0;
  };
  return (Number(a.partNumber === "") - Number(b.partNumber === "")) || cmp(a.partNumber, b.partNumber) || cmp(a.names, b.names) || cmp(a.components, b.components) || BOM_TYPES.indexOf(a.bomType) - BOM_TYPES.indexOf(b.bomType);
}

/** The list (upstream list): the rows of the view `request` asks for. Throws when the assembly is too big. */
export function bomList(design: BomDesign, request: BomRequest): Bom {
  const tree = new Tree(design);
  const entries = walk(tree, request);
  const kids: number[][] = entries.map(() => []);
  entries.forEach((e, i) => {
    if (e.kit !== null) kids[e.kit]!.push(i);
  });
  // Each entry's kit (upstream kits): what it holds as its row's children read it, to any depth; an entry's children come
  // after it, so one pass from the last entry back knows theirs first.
  const kitIds = new Map<string, number>();
  const placedIds = new Map<string, number>();
  const placed = entries.map(() => 0);
  const kits = entries.map(() => 0);
  for (let i = entries.length - 1; i >= 0; i--) {
    const held = kids[i]!.map((k) => placed[k]!).sort((a, b) => a - b);
    const hk = held.join(",");
    if (!kitIds.has(hk)) kitIds.set(hk, kitIds.size);
    const kit = kitIds.get(hk)!;
    const e = entries[i]!;
    const pk = `${tree.part(e.member, "part_number")}\u0000${e.member.bomType}\u0000${kit}`;
    if (!placedIds.has(pk)) placedIds.set(pk, placedIds.size);
    kits[i] = kit;
    placed[i] = placedIds.get(pk)!;
  }
  const level = (at: readonly number[], group: Group, under: Group, per: number): BomRow[] => {
    const grouped = new Map<string, number[]>();
    for (const i of at) {
      const e = entries[i]!;
      const key = `${tree.part(e.member, group)}\u0000${e.member.bomType}\u0000${kits[i]}`;
      const list = grouped.get(key) ?? [];
      list.push(i);
      grouped.set(key, list);
    }
    const rows = [...grouped.values()].map((members) => row(members, under, per));
    rows.sort(listOrder);
    rows.forEach((r, k) => (r.item = k + 1));
    return rows;
  };
  const row = (members: readonly number[], under: Group, per: number): BomRow => {
    const listed = members.map((i) => entries[i]!);
    const first = listed[0]!;
    const components = [...new Set(listed.map((e) => e.member.component))].sort();
    const count = listed.length;
    const inside = members.flatMap((i) => kids[i]!);
    const r: BomRow = {
      item: 0,
      bomType: first.member.bomType,
      components,
      names: [],
      partNumber: "",
      description: "",
      revision: "",
      finish: "",
      properties: {},
      materials: [],
      statics: [],
      count,
      each: Math.floor(count / Math.max(per, 1)),
      quantity: addUp(listed.map((e) => tree.amounts.get(e.member.component))),
      holds: first.holds,
      children: level(inside, under, under, count),
    };
    components.forEach((id, i) => {
      const c = design.components.get(id);
      if (!c) return;
      if (i === 0) r.partNumber = partText(c.metadata, PART_NUMBER) ?? "";
      if (!r.names.includes(c.name)) r.names.push(c.name);
      if (!r.description) r.description = partText(c.metadata, DESCRIPTION) ?? "";
      if (!r.revision) r.revision = partText(c.metadata, REVISION) ?? "";
      for (const [k, v] of Object.entries(c.properties)) if (!Object.hasOwn(r.properties, k)) r.properties[k] = v;
    });
    r.finish = components.map((id) => partText(design.components.get(id)?.metadata, FINISH)).find((f) => f !== null) ?? (r.properties[FINISH] || "");
    return r;
  };
  const top = entries.flatMap((e, i) => (e.kit === null ? [i] : []));
  const under: Group = request.view === "all" ? request.group : "part_number";
  const rows = level(top, request.group, under, 1);
  // A design that places nothing but has bodies of its own is one part (upstream design_row).
  if (request.source === ROOT_COMPONENT && !tree.children.has(ROOT_COMPONENT) && tree.bodies.has(ROOT_COMPONENT)) {
    const m = design.metadata;
    rows.push({
      item: 1,
      bomType: "normal",
      components: [ROOT_COMPONENT],
      names: [design.rootName],
      partNumber: partText(m, PART_NUMBER) ?? "",
      description: partText(m, DESCRIPTION) ?? "",
      revision: partText(m, REVISION) ?? "",
      finish: partText(m, FINISH) ?? "",
      properties: {},
      materials: [],
      statics: [],
      count: 1,
      each: 1,
      quantity: { kind: "count" },
      holds: "all",
      children: [],
    });
  }
  // Materials (upstream name_materials): a static material typed in for a component, else what everything it stands for
  // shares.
  const memo = new Map<string, string[]>();
  const nameMaterials = (list: BomRow[]) => {
    for (const r of list) {
      nameMaterials(r.children);
      const typed = r.components.map((id) => tree.staticMaterial(id)).find((m) => m !== null);
      if (typed != null) {
        r.materials = [typed];
        r.statics.push(MATERIAL);
        continue;
      }
      const names: string[] = [];
      let assembly = false;
      for (const c of r.components) {
        assembly ||= r.holds !== "own" && tree.adding(c, r.holds).length > 0;
        for (const n of tree.madeOf(c, r.holds, 0, memo)) pushOnce(names, n);
      }
      r.materials = assembly && names.length > 1 ? [] : names;
    }
  };
  nameMaterials(rows);
  const deep = rowsDeep(rows);
  if (request.mass) for (const [, r] of deep) r.mass = agree(r.components.map((c) => tree.weigh(c, r.holds)));
  return {
    source: request.source,
    rows,
    totalOccurrences: deep.reduce((n, [, r]) => n + r.count, 0),
    ...(request.mass ? { totalMass: agree([tree.weigh(request.source, "all")]) } : {}),
  };
}

/** Every row, each followed by the rows listed under it (1, 1.1, 1.2, 2…), with its item numbers from the top. */
export function rowsDeep(rows: readonly BomRow[]): [number[], BomRow][] {
  const out: [number[], BomRow][] = [];
  const stack: [number[], BomRow][] = [...rows].reverse().map((r) => [[r.item], r]);
  while (stack.length) {
    const [item, r] = stack.pop()!;
    for (const c of [...r.children].reverse()) stack.push([[...item, c.item], c]);
    out.push([item, r]);
  }
  return out;
}

/** A row as assembly.bom gives it (upstream row_json): at the top with its components and properties, under another with
 *  its item as "2.1" and `each`; its children nested unless the view lists all levels one after another. */
export function rowJson(r: BomRow, item: readonly number[], nested: boolean): Record<string, unknown> {
  const v: Record<string, unknown> = {
    item: item.length <= 1 ? r.item : item.join("."),
    part_number: r.partNumber,
    description: r.description,
    revision: r.revision,
    bom_type: r.bomType,
    count: r.count,
    ...(item.length > 1 ? { each: r.each } : {}),
    definition: r.names.join("; "),
    material: r.materials.join("; "),
    finish: r.finish,
    ...(item.length <= 1 ? { components: [...r.components], properties: { ...r.properties } } : {}),
  };
  if (r.mass !== undefined) v["mass_g"] = r.mass;
  if (r.quantity.kind === "pieces" || r.quantity.kind === "length") Object.assign(v, { quantity: r.quantity.value, quantity_unit: r.quantity.kind === "pieces" ? "pieces" : "mm" });
  else if (r.quantity.kind === "unknown") Object.assign(v, { quantity: null, quantity_unknown: r.quantity.why });
  if (r.statics.length) v["static"] = [...r.statics];
  if (nested && r.children.length) v["children"] = r.children.map((c) => rowJson(c, [...item, c.item], true));
  return v;
}

/** The rows as assembly.bom gives them (upstream rows_json): in all levels one after another, each followed by the rows
 *  under it; otherwise a row's children listed in it. */
export function rowsJson(list: Bom, view: View): Record<string, unknown>[] {
  if (view === "all") return rowsDeep(list.rows).map(([item, r]) => rowJson(r, item, false));
  return list.rows.map((r) => rowJson(r, [r.item], true));
}

const FORMULA_STARTS = ["=", "+", "-", "@", "\t", "\r", "\n", "＝", "＋", "－", "＠"];

/** A CSV field, quoted, a field a spreadsheet would run as a formula written as text (upstream csv::quoted). */
export function csvQuoted(text: string): string {
  const formula = FORMULA_STARTS.some((c) => text.replace(/^[' ]+/, "").startsWith(c));
  const number = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(text) && Number.isFinite(Number(text));
  const guarded = formula && !number ? `'${text}` : text;
  return `"${guarded.replace(/"/g, '""')}"`;
}

/** The bill of materials as CSV (upstream csv): fixed columns, every field quoted, each row followed by the rows listed
 *  under it. With mass, `mass_g` ends each row, empty where it isn't known. */
export function bomCsv(list: Bom): string {
  const header = ["item", "part_number", "description", "revision", "count", "definition", "material", "quantity", "finish", ...(list.totalMass !== undefined ? ["mass_g"] : [])];
  let out = `${header.map(csvQuoted).join(",")}\n`;
  for (const [item, r] of rowsDeep(list.rows)) {
    const quantity = r.quantity.kind === "pieces" ? String(r.quantity.value) : r.quantity.kind === "length" ? `${r.quantity.value} mm` : "";
    out += `${[item.join("."), r.partNumber, r.description, r.revision, String(r.count), r.names.join("; "), r.materials.join("; "), quantity, r.finish, ...(list.totalMass !== undefined ? [r.mass == null ? "" : String(r.mass)] : [])].map(csvQuoted).join(",")}\n`;
  }
  return out;
}

export type { BomType };
