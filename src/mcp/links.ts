// The host's half of linked STEP files (step A3a, "Linked files (A3)" of
// docs/plans/2026-11-18-extensions-mesh-assemblies.md, decisions 56 and 57): the core reads no files, so a host that does
// (the MCP server, or the app in a browser) looks for each link's file, says what it found in component.links, and runs
// component.update_links and component.relink (file-io commands): it reads the files, puts each changed one in the
// design's assets and calls component.apply_link_update with them, which matches and rebinds in one undo unit. Where a
// link's file is looked for (`relative` against the project file's folder, then `file`) is the plan's rule, in
// findLinkFile. Upstream solidcraft crates/engine/src/cmd/component_link.rs at b01cd9515700 answers the same fields.

import { badParams, internal, type ErrorBase } from "../ops/errors.js";
import type { LinkReport } from "../ops/linkUpdate.js";
import { sha256Bytes } from "../util/sha256.js";
import type { CommandHandler, HandlerResult } from "./tools.js";
import type { ToolContext } from "./context.js";

/** A linked import as component.links answers it in the core. */
export interface LinkEntry {
  readonly component: string;
  readonly name: string;
  readonly step: string;
  readonly path: string;
  readonly file: string;
  readonly relative?: string;
  readonly handle?: string;
  readonly importer: { readonly format: "step" };
  /** When the copy was last read in (ISO 8601), from the import's insert or latest amend. */
  readonly read_at?: string;
  /** Saved by a version that read this file's inch as 1 mm: an update gives its parts their real size. */
  readonly older_units?: boolean;
}

/** Why a link's file cannot be read again (component.links `state`). */
export type LinkState = "missing" | "unreadable" | "not_allowed" | "ambiguous";

/** What looking at one place gave: the file's bytes and where it is, or why not. */
export type Looked = { readonly bytes: Uint8Array; readonly file: string } | { readonly state: Exclude<LinkState, "ambiguous">; readonly reason: string };

/** How a host reads files for links: one place by path (absolute, or relative to the project file's folder). */
export interface LinkFiles {
  /** The file at `file` (an absolute path as a link records it). */
  look(file: string): Looked;
  /** The file at `relative` against the project file's folder, or null when the design has no project file. */
  lookRelative(relative: string): Looked | null;
}

/** What a link's file is now: found (its bytes and where), or a state with a reason (and, when ambiguous, both paths). */
export type Found = { readonly bytes: Uint8Array; readonly file: string } | { readonly state: LinkState; readonly reason: string; readonly paths?: readonly string[] };

/** A link not updated: it keeps its bodies. `step` is its import's (two imports may share a component). */
export interface LinkFailed {
  readonly component: string;
  readonly name: string;
  readonly step: string;
  readonly error: string;
}

/** What an update needs of the place it runs in: an MCP/agent session (`sessionLinkHost`) or the app's store.
 *  `add` puts a file's bytes in the design's assets (its name, or why not); `drop` lets one go again (an asset the log
 *  names is kept); `apply` makes the one component.apply_link_update (`keepUnits`: its keep_units). */
export interface LinkHost {
  add(bytes: Uint8Array): Promise<string | { readonly error: string }>;
  drop(asset: string): Promise<void>;
  apply(updates: readonly { readonly step: string; readonly path: string; readonly link?: unknown }[], intent: string, keepUnits: boolean): Promise<{ readonly ok: true; readonly report: readonly LinkReport[]; readonly failed: readonly LinkFailed[]; readonly warnings: readonly string[]; readonly revision?: number } | { readonly ok: false; readonly error: ErrorBase }>;
}

/** What bringing links in did: as component.update_links answers it, and the refusal of the one apply when it was. */
export interface BroughtIn {
  readonly updated: readonly { readonly component: string; readonly name: string }[];
  readonly unchanged: readonly { readonly component: string; readonly name: string }[];
  readonly failed: readonly LinkFailed[];
  readonly warnings: readonly string[];
  readonly report: readonly LinkReport[];
  readonly revision?: number;
  readonly refused?: ErrorBase;
}

/** One link's file as read by a host: its bytes and hash (only the hash when known unchanged), or why it was not read. */
export type LinkRead = { readonly bytes: Uint8Array; readonly hash: string } | { readonly hash: string } | { readonly error: string };

/** Why a changed file does not go in as a copy (e.g. a non-STEP file). */
export const NOT_STEP = "the file is no STEP file (ISO 10303-21 text) any more";

/** The SHA-256 a STEP copy's asset name holds (`assets/<sha256>.step`), or null. */
export const stepAssetHash = (asset: string): string | null => /^assets\/([0-9a-f]{64})\.step$/u.exec(asset)?.[1] ?? null;

/**
 * Where a link's file is (the plan's "Where a link lives"): both places are looked at. Where only one holds a file, it is
 * the link's file, unless only `relative` holds one, `file` is gone and its bytes differ from the copy's (it may be an
 * unrelated file beside a project saved elsewhere): ambiguous. Where both hold files whose bytes differ: ambiguous.
 * Where neither does: `file`'s state.
 */
export function findLinkFile(link: Pick<LinkEntry, "file" | "relative" | "path">, files: LinkFiles): Found {
  const copy = stepAssetHash(link.path);
  const abs = files.look(link.file);
  const rel = link.relative !== undefined ? files.lookRelative(link.relative) : null;
  const absOk = "bytes" in abs ? abs : null;
  const relOk = rel && "bytes" in rel ? rel : null;
  if (absOk && relOk) {
    if (absOk.file === relOk.file || sha256Bytes(absOk.bytes) === sha256Bytes(relOk.bytes)) return absOk;
    return { state: "ambiguous", reason: `two files differ: ${absOk.file} and ${relOk.file}; Relink picks the one meant`, paths: [absOk.file, relOk.file] };
  }
  if (absOk) return absOk;
  if (relOk) {
    if ("state" in abs && sha256Bytes(relOk.bytes) !== copy) {
      const why = abs.state === "missing" ? `${link.file} is gone` : `${link.file} could not be read (${abs.reason})`;
      return { state: "ambiguous", reason: `${why}, and ${relOk.file} beside the project is another file than the copy: Relink picks the one meant`, paths: [link.file, relOk.file] };
    }
    return relOk;
  }
  return "state" in abs ? abs : { state: "missing", reason: "no such file" };
}

/** component.links with what the host finds of each file: found, changed, state and reason (upstream's fields). */
export function withLinkStates(links: readonly LinkEntry[], files: LinkFiles): Record<string, unknown>[] {
  return links.map((l) => {
    const f = findLinkFile(l, files);
    if ("bytes" in f) return { ...l, found: true, changed: sha256Bytes(f.bytes) !== stepAssetHash(l.path) };
    return { ...l, found: f.state === "ambiguous" ? true : false, changed: f.state === "ambiguous" ? true : null, state: f.state, reason: f.reason, ...(f.paths ? { paths: [...f.paths] } : {}) };
  });
}

/** The link entries a component or a list of them names (by id or name); every link when none is named. */
export function chooseLinks(links: readonly LinkEntry[], params: Record<string, unknown>, id: string): LinkEntry[] | ErrorBase {
  const keys = typeof params["component"] === "string" ? [params["component"]] : Array.isArray(params["components"]) ? (params["components"] as string[]) : null;
  if (keys === null) return [...links];
  const out: LinkEntry[] = [];
  for (const [i, k] of keys.entries()) {
    const pointer = typeof params["component"] === "string" ? "/component" : `/components/${i}`;
    let l = links.find((x) => x.component === k);
    if (!l) {
      const named = links.filter((x) => x.name === k);
      if (named.length > 1) return badParams(id, pointer, `one linked component (${named.map((x) => `${x.name} (${x.component})`).join(", ")} share that name — give the component id)`, k);
      l = named[0];
    }
    if (!l) return badParams(id, pointer, `a linked component by id or name (${links.map((x) => x.name).join(", ") || "the design has none"})`, k);
    if (!out.includes(l)) out.push(l);
  }
  return out;
}

const refusal = (error: ErrorBase): HandlerResult => ({ structured: null, error });

/** The design's links (component.links in the core). */
export async function readCoreLinks(ctx: ToolContext): Promise<LinkEntry[] | ErrorBase> {
  const r = await ctx.read("component.links", {});
  if (!r.ok) return r.error;
  return (r.value.value as { links?: LinkEntry[] }).links ?? [];
}

/** A copy's bytes in the design's assets: its name, or a typed error (`BadParams` at `pointer` for non-STEP, `Internal`
 *  with `sideEffects: "unknown"` for an unexpected runtime reply). */
async function addStepAsset(ctx: ToolContext, bytes: Uint8Array, id: string, pointer: string, got: unknown): Promise<string | ErrorBase> {
  const r = await ctx.request({ kind: "asset.add", bytes });
  if (r.kind !== "asset.added") return r.kind === "failed" ? r.error : internal(`asset.add answered ${r.kind}`);
  if (!r.ok) return { ...r.error, context: { ...r.error.context, id, pointer } };
  if (r.asset.format !== "step") {
    await ctx.request({ kind: "asset.drop", name: r.asset.asset });
    return badParams(id, pointer, "a STEP file (ISO 10303-21 text)", got);
  }
  return r.asset.asset;
}

/** An MCP/agent session (`ToolContext`) as a `LinkHost`: adds/drops assets and executes one `component.apply_link_update`. */
export function sessionLinkHost(ctx: ToolContext): LinkHost {
  return {
    async add(bytes) {
      const r = await ctx.request({ kind: "asset.add", bytes });
      if (r.kind !== "asset.added") return { error: r.kind === "failed" ? r.error.what : internal(`asset.add answered ${r.kind}`).what };
      if (!r.ok) return { error: r.error.what };
      if (r.asset.format !== "step") {
        await ctx.request({ kind: "asset.drop", name: r.asset.asset });
        return { error: NOT_STEP };
      }
      return r.asset.asset;
    },
    async drop(asset) {
      await ctx.request({ kind: "asset.drop", name: asset });
    },
    async apply(updates, intent, keepUnits) {
      const r = await ctx.execute("component.apply_link_update", { updates, ...(keepUnits ? { keep_units: true } : {}) }, ctx.meta(intent));
      if (!r.ok) return r;
      const lu = r.value.link_update;
      return { ok: true, report: lu?.report ?? [], failed: lu?.failed ?? [], warnings: [...(r.value.warnings ?? []), ...(lu?.warnings ?? [])], revision: r.value.revision };
    },
  };
}

/** The update workflow, shared by the MCP server, the app's dialog and the app's Agent access: each changed link's bytes
 *  are added as an asset and brought in by one `component.apply_link_update`, so one undo restores every import. A file
 *  that could not be read keeps its bodies and is named in `failed`; any copy the update did not take is dropped by step.
 *  An import saved by a version that read its file's inch as 1 mm gets its real size, its file changed or not, unless
 *  `keepUnits` (component.update_links keep_units, upstream #40672). */
export async function bringInLinks(items: readonly { readonly link: LinkEntry; readonly read: LinkRead }[], host: LinkHost, keepUnits: boolean): Promise<BroughtIn> {
  const failed: LinkFailed[] = [];
  const unchanged: { component: string; name: string }[] = [];
  const updates: { step: string; path: string }[] = [];
  const of = new Map<string, LinkEntry>();
  for (const { link: l, read: r } of items) {
    if ("error" in r) {
      failed.push({ component: l.component, name: l.name, step: l.step, error: `keeps its bodies: ${r.error}` });
      continue;
    }
    // The asset's name is the bytes' hash: the same bytes are unchanged without a read by the kernel.
    if (r.hash === stepAssetHash(l.path) || !("bytes" in r)) {
      if (l.older_units && !keepUnits) {
        updates.push({ step: l.step, path: l.path });
        of.set(l.step, l);
        continue;
      }
      unchanged.push({ component: l.component, name: l.name });
      continue;
    }
    const asset = await host.add(r.bytes);
    if (typeof asset !== "string") {
      failed.push({ component: l.component, name: l.name, step: l.step, error: `keeps its bodies: ${asset.error}` });
      continue;
    }
    updates.push({ step: l.step, path: asset });
    of.set(l.step, l);
  }
  if (!updates.length) return { updated: [], unchanged, failed, warnings: [], report: [] };
  const r = await host.apply(updates, `Update Links: ${updates.length === 1 ? of.get(updates[0]!.step)!.name : `${updates.length} linked files`}`, keepUnits);
  // The copies added for the update: an import that keeps its file has its own.
  const added = updates.filter((u) => u.path !== of.get(u.step)!.path);
  if (!r.ok) {
    for (const u of added) await host.drop(u.path);
    return { updated: [], unchanged, failed, warnings: [], report: [], refused: r.error };
  }
  // Two imports may share a component: what the update did not take is told by its step.
  const notTaken = new Set(r.failed.map((f) => f.step));
  for (const u of added) if (notTaken.has(u.step)) await host.drop(u.path);
  const updated = updates.filter((u) => !notTaken.has(u.step)).map((u) => of.get(u.step)!).map((l) => ({ component: l.component, name: l.name }));
  return { updated, unchanged, failed: [...failed, ...r.failed], warnings: r.warnings, report: r.report, ...(r.revision !== undefined ? { revision: r.revision } : {}) };
}

/** Turns a `BroughtIn` result into an MCP `HandlerResult`. */
export function broughtInResult(b: BroughtIn): HandlerResult {
  if (b.refused) return refusal(b.refused);
  return { structured: { updated: b.updated, unchanged: b.unchanged, failed: b.failed, warnings: b.warnings, report: b.report }, ...(b.revision !== undefined ? { revision: b.revision } : {}) };
}

/** component.update_links and component.relink, run by a host that reads files (the MCP server): each changed file is
 *  added as an asset and the core's component.apply_link_update brings them all in as one undo step. */
export function linkHandlers(files: LinkFiles, readStep: (path: string) => Promise<{ readonly bytes: Uint8Array; readonly file?: string; readonly relative?: string } | { readonly error: ErrorBase }>): Record<string, CommandHandler> {
  const update: CommandHandler = async (params, ctx) => {
    const id = "component.update_links";
    const links = await readCoreLinks(ctx);
    if (!Array.isArray(links)) return refusal(links);
    const chosen = chooseLinks(links, params, id);
    if (!Array.isArray(chosen)) return refusal(chosen);
    const items = chosen.map((l) => {
      const f = findLinkFile(l, files);
      const read: LinkRead = "bytes" in f ? { bytes: f.bytes, hash: sha256Bytes(f.bytes) } : { error: f.state === "ambiguous" ? f.reason : `${l.file}: ${f.reason}` };
      return { link: l, read };
    });
    return broughtInResult(await bringInLinks(items, sessionLinkHost(ctx), params["keep_units"] === true));
  };
  const relink: CommandHandler = async (params, ctx) => {
    const id = "component.relink";
    const links = await readCoreLinks(ctx);
    if (!Array.isArray(links)) return refusal(links);
    const chosen = chooseLinks(links, { component: params["component"] }, id);
    if (!Array.isArray(chosen)) return refusal(chosen);
    const l = chosen[0]!;
    const read = await readStep(String(params["path"]));
    if ("error" in read) return refusal(read.error);
    const link = { file: read.file ?? String(params["path"]), ...(read.relative ? { relative: read.relative } : {}) };
    const same = sha256Bytes(read.bytes) === stepAssetHash(l.path);
    const asset = same ? l.path : await addStepAsset(ctx, read.bytes, id, "/path", params["path"]);
    if (typeof asset !== "string") return refusal(asset);
    // Only Update Links gives an older import its real size: a file's new place is no reason to resize its parts.
    const r = await ctx.execute("component.apply_link_update", { updates: [{ step: l.step, path: asset, link }], ...(l.older_units ? { keep_units: true } : {}) }, ctx.meta(`Relink ${l.name} to ${link.file}`));
    if (!r.ok) {
      if (!same) await ctx.request({ kind: "asset.drop", name: asset });
      return refusal(r.error);
    }
    const lu = r.value.link_update;
    const report = lu?.report[0];
    return { structured: { path: link.file, previous_path: l.file, warnings: [...(r.value.warnings ?? []), ...(lu?.warnings ?? []), ...(lu?.failed ?? []).map((f) => `${f.name} ${f.error}`)], ...(report && !same ? { report } : {}) }, revision: r.value.revision };
  };
  return { "component.update_links": update, "component.relink": relink };
}
