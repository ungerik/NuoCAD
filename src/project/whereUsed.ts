// What inspect.where_used reads of designs: the links the history of one holds, where each stands, and how the copy it builds
// from stands to the design as its file is now. Read from the history alone: nothing is built. Finding the files is the
// host's (src/mcp/whereUsed.ts). The order of the designs found is upstream's (crates/engine/src/cmd/where_used.rs at
// ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).

import { DocumentLog, foldPath, ROOT_COMPONENT, type Folded } from "../log/document.js";
import { parseLog } from "../log/file.js";
import { IDENTITY_MAT } from "../geom/placement.js";
import { INSERT_DESIGN } from "../ops/linkedDesign.js";
import { componentInstances, keptByOutsidePlacements, nextOccurrenceNumber, placementLabel, type OccurrenceState } from "../ops/occurrences.js";
import { isRecord } from "../util/json.js";

/** Placements one use lists. */
const MAX_PLACES = 50;

/** One link of a design as its history has it now. */
export interface DesignUse {
  readonly step: string;
  /** Where the linked file was read: absolute, and against the design's own folder. */
  readonly file: string;
  readonly relative?: string;
  /** The copy it builds from (assets/<sha256>.nuocad). */
  readonly asset: string;
  readonly component: string;
  readonly name: string;
  readonly placements: readonly { readonly path: readonly string[]; readonly label: string }[];
  /** How many there are. */
  readonly placed: number;
  readonly parameters?: Readonly<Record<string, number | string>>;
  readonly suppressed?: true;
}

/** A copy a link of the design built from, by the revisions it did so at; `until` null: still. */
export interface UsedCopy {
  readonly step: string;
  readonly file: string;
  readonly relative?: string;
  readonly asset: string;
  readonly from: number;
  readonly until: number | null;
}

/** Any command's entries are read: a design made with an extension this process lacks still says what it links. */
const ANY: ReadonlySet<string> = new (class extends Set<string> {
  override has(): boolean {
    return true;
  }
})();

const linkOf = (p: Readonly<Record<string, unknown>>): { file: string; relative?: string } | null => {
  const l = p["link"];
  return isRecord(l) && typeof l["file"] === "string" ? { file: l["file"], ...(typeof l["relative"] === "string" ? { relative: l["relative"] } : {}) } : null;
};

/** The component tree the history leaves, as the replay's component steps make it, apart from the placements' values. */
function treeOf(folded: Folded): { readonly names: ReadonlyMap<string, string>; readonly occurrences: ReadonlyMap<string, OccurrenceState> } {
  const components = new Map<string, { name: string; parent: string }>(), occurrences = new Map<string, OccurrenceState>();
  const gone = (id: string) => folded.retracted.has(id) && !folded.suppressed?.has(id);
  const place = (id: string, component: string, parent: string) => occurrences.set(id, { id, component, parent, transform: IDENTITY_MAT, grounded: false, number: nextOccurrenceNumber(occurrences, component) });
  // A component can have been given a parent made after it (occurrence.reparent): it waits for that, as the replay has it.
  const waiting = new Map<string, Folded["steps"][number][]>(), steps = [...folded.steps].reverse();
  for (let s = steps.pop(); s; s = steps.pop()) {
    if (gone(s.stepId)) continue;
    const p = s.params, parent = typeof p["parent"] === "string" ? p["parent"] : (s.component ?? ROOT_COMPONENT), there = (c: string) => c === ROOT_COMPONENT || components.has(c);
    const missing = s.command === "component.create" ? [parent].find((c) => !there(c)) : s.command === "occurrence.copy" ? [p["component"], parent].find((c): c is string => typeof c === "string" && !there(c)) : undefined;
    if (missing !== undefined) {
      waiting.set(missing, [...(waiting.get(missing) ?? []), s]);
      continue;
    }
    if (s.command === "component.create" && there(parent)) {
      components.set(s.stepId, { name: typeof p["name"] === "string" && p["name"].trim() ? p["name"].trim() : s.stepId, parent });
      place(s.stepId, s.stepId, parent);
      steps.push(...(waiting.get(s.stepId) ?? []).reverse());
      waiting.delete(s.stepId);
    } else if (s.command === "component.rename" && typeof p["component"] === "string" && typeof p["name"] === "string") {
      const c = components.get(p["component"]);
      if (c) c.name = p["name"].trim();
    } else if (s.command === "occurrence.copy" && typeof p["component"] === "string" && components.has(p["component"]) && there(parent)) place(s.stepId, p["component"], parent);
    else if (s.command === "component.delete" && typeof p["component"] === "string" && components.has(p["component"])) {
      const target = p["component"], tree = new Set([target]);
      for (let size = 0; size !== tree.size; ) {
        size = tree.size;
        for (const [id, c] of components) if (tree.has(c.parent)) tree.add(id);
      }
      for (const k of keptByOutsidePlacements(components, occurrences, target, tree)) tree.delete(k);
      const up = components.get(target)!.parent;
      for (const [id, c] of components) if (!tree.has(id) && tree.has(c.parent)) c.parent = up;
      for (const id of tree) components.delete(id);
      for (const [id, o] of occurrences) if (tree.has(o.component) || tree.has(o.parent)) occurrences.delete(id);
    }
  }
  return { names: new Map([...components].map(([id, c]) => [id, c.name])), occurrences };
}

/** The links the history `log` (a design's log.jsonl) holds, and with `earlier` the copies they ever read. Throws an Error
 *  that says why for a history that does not open. */
export function designUses(log: string, earlier = false): { readonly uses: DesignUse[]; readonly earlier: UsedCopy[] } {
  // Most designs link nothing, and need no more than a look.
  if (!log.includes(INSERT_DESIGN)) {
    const header: unknown = JSON.parse(log.slice(0, log.indexOf("\n") + 1 || undefined));
    if (!isRecord(header) || header["kind"] !== "header") throw new Error("its history has no header");
    return { uses: [], earlier: [] };
  }
  const parsed = parseLog(log, ANY);
  if (!parsed.ok) throw new Error(parsed.error.what);
  const doc = new DocumentLog();
  for (const e of parsed.log.entries) doc.append(e.entry);
  const path = doc.path(), folded = foldPath(path);

  const { names, occurrences } = treeOf(folded), instances = componentInstances(occurrences);
  const uses: DesignUse[] = [];
  for (const s of folded.steps) {
    if (s.command !== INSERT_DESIGN || (folded.retracted.has(s.stepId) && !folded.suppressed?.has(s.stepId))) continue;
    const component = s.decided?.["component"], link = linkOf(s.params), asset = s.params["path"], values = s.params["parameters"];
    // A design kept in this one alone has no file, and one whose component was deleted is used no more.
    if (typeof component !== "string" || !names.has(component) || !link || typeof asset !== "string") continue;
    const places = instances.get(component) ?? [];
    uses.push({
      step: s.stepId,
      ...link,
      asset,
      component,
      name: names.get(component)!,
      placements: places.slice(0, MAX_PLACES).map((i) => ({ path: i.path, label: placementLabel(occurrences, (c) => names.get(c) ?? c, i.path) })),
      placed: places.length,
      ...(isRecord(values) && Object.keys(values).length ? { parameters: values as Record<string, number | string> } : {}),
      ...(folded.suppressed?.has(s.stepId) ? { suppressed: true as const } : {}),
    });
  }

  const copies: UsedCopy[] = [];
  if (earlier) {
    const open = new Map<string, { params: Record<string, unknown>; from: number }>();
    const end = (step: string, until: number | null) => {
      const was = open.get(step), link = was ? linkOf(was.params) : null;
      if (was && link && typeof was.params["path"] === "string") copies.push({ step, ...link, asset: was.params["path"], from: was.from, until });
    };
    for (const { entry: e, revision } of path) {
      if (e.kind === "op" && e.command === INSERT_DESIGN) open.set(e.stepId, { params: e.params, from: revision });
      else if (e.kind === "amend" && open.has(e.stepId)) {
        const was = open.get(e.stepId)!, params = { ...was.params, ...e.params };
        if (params["path"] === was.params["path"] && linkOf(params)?.file === linkOf(was.params)?.file) open.set(e.stepId, { ...was, params });
        else end(e.stepId, revision), open.set(e.stepId, { params, from: revision });
      } else if (e.kind === "retract" && open.has(e.stepId)) end(e.stepId, revision), open.delete(e.stepId);
    }
    const now = new Set(uses.map((u) => u.step)), over = new Map([...open.keys()].filter((s) => !now.has(s)).map((s) => [s, path.at(-1)!.revision]));
    // One that is used no more without having been taken out went with its component: where the last entry that can do that
    // left it, looked for from the end.
    const places = new Set(path.flatMap(({ entry: e }) => (e.kind === "op" && (e.command === INSERT_DESIGN || e.command.startsWith("component.") || e.command.startsWith("occurrence.")) ? [e.stepId] : [])));
    const left = new Set(over.keys());
    for (let k = path.length - 1; k >= 0 && left.size; k--) {
      const { entry: e, revision } = path[k]!;
      if (e.kind === "op" ? e.command !== "component.delete" : e.kind === "amend" || e.kind === "retract" ? !places.has(e.stepId) : false) continue;
      const was = foldPath(path.slice(0, k)), held = treeOf(was).names;
      for (const s of was.steps) if (left.has(s.stepId) && typeof s.decided?.["component"] === "string" && held.has(s.decided["component"])) over.set(s.stepId, revision), left.delete(s.stepId);
    }
    for (const step of [...open.keys()]) end(step, over.get(step) ?? null);
    copies.sort((a, b) => a.from - b.from);
  }
  return { uses, earlier: copies };
}

/** A design's history without its header line, as designContent hashes it. */
export const historyOf = (log: string): string => {
  const line = log.indexOf("\n");
  return line < 0 ? "" : log.slice(line + 1).trimEnd();
};
/** The revision a history ends at. */
export const revisionOf = (history: string): number => (history === "" ? 0 : history.split("\n").length);

export type CopyState = "current" | "earlier" | "later" | "diverged";

/** How the history `copy` stands to `now`, the same design's as its file has it, and the last revision both have. */
export function copyState(copy: string, now: string): { readonly state: CopyState; readonly revision: number } {
  if (copy === now) return { state: "current", revision: revisionOf(now) };
  if (copy === "" || now.startsWith(`${copy}\n`)) return { state: "earlier", revision: revisionOf(copy) };
  if (now === "" || copy.startsWith(`${now}\n`)) return { state: "later", revision: revisionOf(copy) };
  const a = copy.split("\n"), b = now.split("\n");
  let k = 0;
  while (k < a.length && k < b.length && a[k] === b[k]) k++;
  return { state: "diverged", revision: k };
}

/** Which designs use one: `linked` gives those a design links. Nearest first, each once, within `maxDepth` levels; `next`:
 *  the one of its links that leads to the design asked for the shortest way. `cut`: there are more beyond. */
export function usersOf(target: string, linked: ReadonlyMap<string, ReadonlySet<string>>, maxDepth: number): { readonly users: { readonly file: string; readonly depth: number; readonly next: string }[]; readonly cut: boolean } {
  const by = new Map<string, string[]>();
  for (const file of [...linked.keys()].sort()) for (const to of linked.get(file)!) (by.get(to) ?? by.set(to, []).get(to)!).push(file);
  const users: { file: string; depth: number; next: string }[] = [], seen = new Set([target]);
  let frontier = [target], cut = false;
  for (let depth = 1; frontier.length; depth++) {
    const level = new Map<string, string>();
    for (const child of frontier) for (const file of by.get(child) ?? []) if (!seen.has(file) && !level.has(file)) level.set(file, child);
    if (depth > maxDepth) {
      cut = level.size > 0;
      break;
    }
    frontier = [...level.keys()].sort();
    for (const file of frontier) seen.add(file), users.push({ file, depth, next: level.get(file)! });
  }
  return { users, cut };
}

/** The same designs, each after those of them it links; the ones in a cycle, and above one, last. */
export function bottomUp(users: readonly { readonly file: string; readonly depth: number }[], linked: ReadonlyMap<string, ReadonlySet<string>>): { readonly order: string[]; readonly inCycle: number } {
  const all = new Set(users.map((u) => u.file)), depth = new Map(users.map((u) => [u.file, u.depth]));
  const waits = new Map(users.map((u) => [u.file, new Set([...(linked.get(u.file) ?? [])].filter((f) => all.has(f)))]));
  const order: string[] = [], left = new Set(all), sorted = (files: Iterable<string>) => [...files].sort((a, b) => depth.get(b)! - depth.get(a)! || (a < b ? -1 : 1));
  for (;;) {
    const ready = sorted([...left].filter((f) => ![...waits.get(f)!].some((w) => left.has(w))));
    if (!ready.length) break;
    for (const f of ready) order.push(f), left.delete(f);
  }
  const stuck = sorted(left).reverse();
  return { order: [...order, ...stuck], inCycle: stuck.length };
}

/** The files from `from` to `to` along the links, both included, the shortest way; null: there is none. */
export function wayBetween(from: string, to: string, linked: ReadonlyMap<string, ReadonlySet<string>>): string[] | null {
  const before = new Map<string, string | null>([[from, null]]);
  const queue = [from];
  for (let k = 0; k < queue.length; k++) {
    for (const next of linked.get(queue[k]!) ?? []) {
      if (next === to) {
        const out = [to];
        for (let at: string | null = queue[k]!; at !== null; at = before.get(at) ?? null) out.unshift(at);
        return out;
      }
      if (!before.has(next)) before.set(next, queue[k]!), queue.push(next);
    }
  }
  return null;
}
