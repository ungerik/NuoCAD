// The host's half of linked STEP files (step A3a, "Linked files (A3)" of
// docs/plans/2026-11-18-extensions-mesh-assemblies.md, decisions 56 and 57): the core reads no files, so a host that does
// (the MCP server) looks for each link's file, says what it found in component.links, and runs component.update_links and
// component.relink (file-io commands): it reads the files, puts each changed one in the design's assets and calls
// component.apply_link_update with them, which matches and rebinds in one undo unit. Where a link's file is looked for
// (`relative` against the project file's folder, then `file`) is the plan's rule, in findLinkFile. Upstream solidcraft
// crates/engine/src/cmd/component_link.rs at b01cd9515700 answers the same fields.

import { badParams, type ErrorBase } from "../ops/errors.js";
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

const hashOf = (asset: string): string | null => /^assets\/([0-9a-f]{64})\.step$/u.exec(asset)?.[1] ?? null;

/**
 * Where a link's file is (the plan's "Where a link lives"): both places are looked at. Where only one holds a file, it is
 * the link's file, unless only `relative` holds one, `file` is gone and its bytes differ from the copy's (it may be an
 * unrelated file beside a project saved elsewhere): ambiguous. Where both hold files whose bytes differ: ambiguous.
 * Where neither does: `file`'s state.
 */
export function findLinkFile(link: Pick<LinkEntry, "file" | "relative" | "path">, files: LinkFiles): Found {
  const copy = hashOf(link.path);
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
    if ("state" in abs && abs.state === "missing" && sha256Bytes(relOk.bytes) !== copy) return { state: "ambiguous", reason: `${link.file} is gone, and ${relOk.file} beside the project is another file than the copy: Relink picks the one meant`, paths: [link.file, relOk.file] };
    return relOk;
  }
  return "state" in abs ? abs : { state: "missing", reason: "no such file" };
}

/** component.links with what the host finds of each file: found, changed, state and reason (upstream's fields). */
export function withLinkStates(links: readonly LinkEntry[], files: LinkFiles): Record<string, unknown>[] {
  return links.map((l) => {
    const f = findLinkFile(l, files);
    if ("bytes" in f) return { ...l, found: true, changed: sha256Bytes(f.bytes) !== hashOf(l.path) };
    return { ...l, found: f.state === "ambiguous" ? true : false, changed: f.state === "ambiguous" ? true : null, state: f.state, reason: f.reason, ...(f.paths ? { paths: [...f.paths] } : {}) };
  });
}

/** The link entries a component or a list of them names (by id or name); every link when none is named. */
function picked(links: readonly LinkEntry[], params: Record<string, unknown>, id: string): LinkEntry[] | ErrorBase {
  const keys = typeof params["component"] === "string" ? [params["component"]] : Array.isArray(params["components"]) ? (params["components"] as string[]) : null;
  if (keys === null) return [...links];
  const out: LinkEntry[] = [];
  for (const [i, k] of keys.entries()) {
    const l = links.find((x) => x.component === k) ?? links.find((x) => x.name === k);
    if (!l) return badParams(id, typeof params["component"] === "string" ? "/component" : `/components/${i}`, `a linked component by id or name (${links.map((x) => x.name).join(", ") || "the design has none"})`, k);
    if (!out.includes(l)) out.push(l);
  }
  return out;
}

const refusal = (error: ErrorBase): HandlerResult => ({ structured: null, error });

/** The design's links (component.links in the core). */
async function linksOf(ctx: ToolContext): Promise<LinkEntry[] | ErrorBase> {
  const r = await ctx.read("component.links", {});
  if (!r.ok) return r.error;
  return (r.value.value as { links?: LinkEntry[] }).links ?? [];
}

/** A copy's bytes in the design's assets: its name, or why not. */
async function added(ctx: ToolContext, bytes: Uint8Array): Promise<string | ErrorBase> {
  const r = await ctx.request({ kind: "asset.add", bytes });
  if (r.kind !== "asset.added") return r.kind === "failed" ? r.error : { code: "Internal", what: `asset.add answered ${r.kind}`, recovery: "retry", sideEffects: "none", context: {} };
  if (!r.ok) return r.error;
  if (r.asset.format !== "step") {
    await ctx.request({ kind: "asset.drop", name: r.asset.asset });
    return { code: "BadParams", what: "the file is no STEP file (ISO 10303-21 text) any more", recovery: "Relink to the STEP file meant", sideEffects: "none", context: {} };
  }
  return r.asset.asset;
}

/** component.update_links and component.relink, run by a host that reads files (the MCP server): each changed file is
 *  added as an asset and the core's component.apply_link_update brings them all in as one undo step. */
export function linkHandlers(files: LinkFiles, readStep: (path: string) => Promise<{ readonly bytes: Uint8Array; readonly file?: string; readonly relative?: string } | { readonly error: ErrorBase }>): Record<string, CommandHandler> {
  const update: CommandHandler = async (params, ctx) => {
    const id = "component.update_links";
    const links = await linksOf(ctx);
    if (!Array.isArray(links)) return refusal(links);
    const chosen = picked(links, params, id);
    if (!Array.isArray(chosen)) return refusal(chosen);
    const unchanged: { component: string; name: string }[] = [];
    const failed: { component: string; name: string; step: string; error: string }[] = [];
    const updates: { step: string; path: string }[] = [];
    const assets: string[] = [];
    const of = new Map<string, LinkEntry>();
    for (const l of chosen) {
      const f = findLinkFile(l, files);
      if (!("bytes" in f)) {
        failed.push({ component: l.component, name: l.name, step: l.step, error: `keeps its bodies: ${f.state === "ambiguous" ? f.reason : `${l.file}: ${f.reason}`}` });
        continue;
      }
      // The asset's name is the bytes' hash: the same bytes are unchanged without a read by the kernel.
      if (sha256Bytes(f.bytes) === hashOf(l.path)) {
        unchanged.push({ component: l.component, name: l.name });
        continue;
      }
      const asset = await added(ctx, f.bytes);
      if (typeof asset !== "string") {
        failed.push({ component: l.component, name: l.name, step: l.step, error: `keeps its bodies: ${asset.what}` });
        continue;
      }
      assets.push(asset);
      updates.push({ step: l.step, path: asset });
      of.set(l.step, l);
    }
    const out = { updated: [] as { component: string; name: string }[], unchanged, failed, warnings: [] as string[], report: [] as unknown[] };
    if (!updates.length) return { structured: out };
    const r = await ctx.execute("component.apply_link_update", { updates }, ctx.meta(`Update Links: ${updates.length === 1 ? of.get(updates[0]!.step)!.name : `${updates.length} linked files`}`));
    if (!r.ok) {
      for (const a of assets) await ctx.request({ kind: "asset.drop", name: a });
      return refusal(r.error);
    }
    const lu = r.value.link_update;
    const gone = new Set((lu?.failed ?? []).map((f) => f.step));
    // The copy of a file the update did not take is let go (an asset the log names is kept).
    for (const u of updates) if (gone.has(u.step)) await ctx.request({ kind: "asset.drop", name: u.path });
    out.updated = updates.filter((u) => !gone.has(u.step)).map((u) => of.get(u.step)!).map((l) => ({ component: l.component, name: l.name }));
    out.failed.push(...(lu?.failed ?? []));
    out.report = [...(lu?.report ?? [])];
    out.warnings = [...(r.value.warnings ?? []), ...(lu?.warnings ?? [])];
    return { structured: out, revision: r.value.revision };
  };
  const relink: CommandHandler = async (params, ctx) => {
    const id = "component.relink";
    const links = await linksOf(ctx);
    if (!Array.isArray(links)) return refusal(links);
    const chosen = picked(links, { component: params["component"] }, id);
    if (!Array.isArray(chosen)) return refusal(chosen);
    const l = chosen[0]!;
    const read = await readStep(String(params["path"]));
    if ("error" in read) return refusal(read.error);
    const link = { file: read.file ?? String(params["path"]), ...(read.relative ? { relative: read.relative } : {}) };
    const same = sha256Bytes(read.bytes) === hashOf(l.path);
    const asset = same ? l.path : await added(ctx, read.bytes);
    if (typeof asset !== "string") return refusal(asset);
    const r = await ctx.execute("component.apply_link_update", { updates: [{ step: l.step, path: asset, link }] }, ctx.meta(`Relink ${l.name} to ${link.file}`));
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
