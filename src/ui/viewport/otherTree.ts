// How Select Other's list shows its rows (ui-egui select_other.rs, "Filtering, tree grouping, and drawing", at solidcraft
// 0b976da3): plain while everything under the pointer belongs to one component; grouped like the browser, by component and
// body or sketch, once the things there belong to several, with a chip for each kind of thing when there are two or more.
// Origin and construction planes and canvases belong to no component, and never make a list grouped.

export const CATEGORIES = ["sketch", "faces", "edges", "vertices", "bodies", "construction"] as const;
export type Category = (typeof CATEGORIES)[number];

const CHIP: Readonly<Record<Category, string>> = { sketch: "Sketch", faces: "Faces", edges: "Edges", vertices: "Vertices", bodies: "Bodies", construction: "Construction" };

/** The chip a row goes with, by the kind of what it names. */
export function categoryOf(kind: string): Category {
  switch (kind) {
    case "face": case "feature": return "faces";
    case "edge": return "edges";
    case "vertex": return "vertices";
    case "body": case "component": case "occurrence": case "joint": return "bodies";
    case "plane": case "cplane": case "caxis": case "cpoint": case "canvas": return "construction";
    default: return "sketch";
  }
}

/** One container above a row, outermost first: its component and the ones around it, then its body or sketch. */
export interface Group {
  /** What a fold is remembered by. */
  readonly key: string;
  readonly name: string;
  readonly kind: "component" | "body" | "sketch";
  /** The place of its component a click on the group selects; a component named for its sketches or features has none. */
  readonly place?: readonly string[];
}

export interface TreeRow {
  /** Its name in a plain list, "Face 3 · Body1", and under its body or sketch, "Face 3". */
  readonly label: string;
  readonly short: string;
  readonly icon: string;
  readonly category: Category;
  readonly groups: readonly Group[];
  /** The row names its last group itself: a body's row stands for the body's group. */
  readonly own?: boolean;
}

/** A line of the list: a row (by its index) or a group's heading; `fold` when something is listed under it. */
export interface Line {
  readonly label: string;
  /** The full name, where the line shows the short one. */
  readonly tip: string;
  readonly icon: string;
  readonly depth: number;
  readonly row?: number;
  readonly group?: Group;
  readonly fold?: { readonly key: string; readonly open: boolean; readonly count: number };
}

export interface Chip {
  readonly category: Category | null;
  readonly text: string;
}

/** The component a row belongs to, the root's for one of none; null for what no component holds. */
const ownerOf = (r: TreeRow): string | null => (r.groups.length ? (r.groups.filter((g) => g.kind === "component").at(-1)?.key ?? "root") : null);

/** Whether the rows belong to more than one component. */
export const spansComponents = (rows: readonly TreeRow[]): boolean => new Set(rows.flatMap((r) => ownerOf(r) ?? [])).size > 1;

/** The chips over the list: all, then each kind there with its count. None for one component's things or for one kind. */
export function chipsOf(rows: readonly TreeRow[]): Chip[] {
  if (!spansComponents(rows)) return [];
  const there = CATEGORIES.flatMap((category) => {
    const n = rows.filter((r) => r.category === category).length;
    return n ? [{ category, text: `${CHIP[category]} ${n}` }] : [];
  });
  return there.length < 2 ? [] : [{ category: null, text: `All ${rows.length}` }, ...there];
}

/** Whether the rows a chip left are worth grouping: a component is named above one, or of two bodies or sketches one has
 *  several. */
function groupable(rows: readonly TreeRow[], left: readonly number[]): boolean {
  if (!spansComponents(rows)) return false;
  const top = new Map<string, number>();
  for (const { groups } of left.map((i) => rows[i]!)) {
    if (groups.some((g) => g.kind === "component")) return true;
    if (groups[0]) top.set(groups[0].key, (top.get(groups[0].key) ?? 0) + 1);
  }
  return top.size >= 2 && [...top.values()].some((n) => n >= 2);
}

interface Node {
  readonly group: Group;
  self: number | null;
  readonly rows: number[];
  readonly nodes: Node[];
}

const sizeOf = (n: Node): number => (n.self === null ? 0 : 1) + n.rows.length + n.nodes.reduce((sum, c) => sum + sizeOf(c), 0);

/** The lines of the list, with the chip `filter` on and the groups `folded` closed. */
export function linesOf(rows: readonly TreeRow[], filter: Category | null, folded: ReadonlySet<string>): Line[] {
  // Without chips there is nothing to clear a filter with, so none applies.
  const by = chipsOf(rows).length ? filter : null;
  const left = rows.flatMap((r, i) => (by === null || r.category === by ? [i] : []));
  const flat = (row: number): Line => ({ label: rows[row]!.label, tip: rows[row]!.label, icon: rows[row]!.icon, depth: 0, row });
  if (!groupable(rows, left)) return left.map(flat);
  const top: (Node | number)[] = [];
  for (const i of left) {
    const { groups, own } = rows[i]!;
    let node: Node | null = null, among: (Node | number)[] = top;
    for (const group of groups) {
      let next = among.find((n): n is Node => typeof n === "object" && n.group.key === group.key);
      if (!next) among.push((next = { group, self: null, rows: [], nodes: [] }));
      node = next;
      among = next.nodes;
    }
    if (!node) top.push(i);
    else if (own && node.self === null) node.self = i;
    else node.rows.push(i);
  }
  const out: Line[] = [];
  const emit = (n: Node, depth: number): void => {
    const open = !folded.has(n.group.key), size = sizeOf(n), own = n.self === null ? null : rows[n.self]!;
    const count = own ? size - 1 : size;
    out.push({ label: n.group.name, tip: own?.label ?? n.group.name, icon: own?.icon ?? n.group.kind, depth, ...(n.self === null ? { group: n.group } : { row: n.self }), ...(count ? { fold: { key: n.group.key, open, count } } : {}) });
    if (!open) return;
    for (const i of n.rows) out.push({ label: rows[i]!.short, tip: rows[i]!.label, icon: rows[i]!.icon, depth: depth + 1, row: i });
    for (const c of n.nodes) emit(c, depth + 1);
  };
  for (const n of top) typeof n === "number" ? out.push(flat(n)) : emit(n, 0);
  return out;
}
