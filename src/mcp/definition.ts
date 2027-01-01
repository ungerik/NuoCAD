// The host's half of component.edit_in_place (src/ops/agent/definition.ts runs the edit): which files the linked designs
// were read from and whether they can be written, and, once the open design has taken the change, the file itself. Only the
// history and the files it names are replaced there; what else the project holds stays. A file that was changed meanwhile is
// left as it is, and the change taken back here.

import { badParams, type ErrorBase, type Result } from "../ops/errors.js";
import type { HostFile } from "../ops/agent/definition.js";
import type { OpResult } from "../ops/cadops.js";
import { errorText } from "../util/error.js";
import type { ToolContext, ToolMeta } from "./context.js";
import { findLinkFile, readCoreLinks, type LinkEntry, type LinkFiles } from "./links.js";
import type { DesignTarget } from "./tools.js";

/** As src/ops/commands/otherDesigns.ts has it, which the tools may not import: they run without the engine. */
export const EDIT_IN_PLACE = "component.edit_in_place";

/** How a host writes a design file that is there (nodeDesignWriter in files.ts). */
export interface DesignWriter {
  /** Why `file`, a path a link's file was found at, can't be written, or null. */
  refuses(file: string): string | null;
  /** Gives the design in `file` the history of `edit`, whole or not at all, and leaves what else its project holds. False,
   *  with nothing written, when the file says something else than `edit` was made from; true as well when it says already
   *  what the edit gives. Throws where the file system does. */
  replace(file: string, edit: DefinitionEdit): boolean;
}

/** An edit of a design's history: what the history says before and after it (a content hash as component.links gives it), and
 *  the design after it, as a design file. */
export interface DefinitionEdit {
  readonly before: string;
  readonly after: string;
  readonly design: Uint8Array;
}

export interface DefinitionFiles {
  readonly links?: LinkFiles;
  readonly writer?: DesignWriter;
  readonly target?: DesignTarget;
}

const goesTo = (params: Record<string, unknown>): "file" | "new_file" | "here" => (params["destination"] === "here" || params["destination"] === "new_file" ? params["destination"] : "file");

/** Whether a call writes a file, so that it can't be a part of a batch, which one undo takes back whole. */
export const writesDefinition = (id: unknown, params: unknown): boolean => id === EDIT_IN_PLACE && !(params !== null && typeof params === "object" && goesTo(params as Record<string, unknown>) === "here");

/** The params with what this host finds of the files the call may write (`host`), over anything the caller gave there. */
export async function withDefinitionFiles(ctx: ToolContext, params: Record<string, unknown>, files: DefinitionFiles): Promise<Result<Record<string, unknown>>> {
  const { host: _given, ...rest } = params, destination = goesTo(params);
  void _given;
  if (destination === "new_file") {
    if (typeof rest["path"] !== "string" || !files.target) return { ok: true, value: rest };
    const at = files.target(rest["path"]);
    // A file that is there may be the one an earlier send of this very call wrote: the core knows that call again, and
    // refuses any other.
    const no = "error" in at ? at.error : at.taken;
    const host: HostFile = no || "error" in at ? { file: rest["path"], content: null, problem: `\`path\` must be ${String(no!.context?.["expected"] ?? no!.what)}` } : { file: at.file, content: null, ...(at.relative ? { relative: at.relative } : {}) };
    return { ok: true, value: { ...rest, host: [host] } };
  }
  if (destination === "here" || !files.links || !files.writer) return { ok: true, value: rest };
  const links = await readCoreLinks(ctx);
  if (!Array.isArray(links)) return { ok: false, error: links };
  const host = links.filter((l) => l.importer.format === "nuocad").map((l) => found(l, files.links!, files.writer!));
  return { ok: true, value: { ...rest, host } };
}

function found(link: LinkEntry, links: LinkFiles, writer: DesignWriter): HostFile {
  const at = { step: link.step, file: link.file };
  const f = findLinkFile(link, links);
  if ("state" in f) return { ...at, content: null, problem: f.reason };
  const why = writer.refuses(f.file);
  return { step: link.step, file: f.file, content: links.content?.(f.bytes) ?? null, ...(why !== null ? { problem: why } : {}) };
}

/** Thrown where the file says something else than what the edit was made from. */
class Changed extends Error {}

/** Sends the edit, `params` as withDefinitionFiles gave them, and writes its file: both or neither. */
export async function editDefinition(ctx: ToolContext, params: Record<string, unknown>, meta: ToolMeta, files: DefinitionFiles): Promise<Result<OpResult>> {
  const before = await ctx.state();
  if (!before.ok) return before;
  const r = await ctx.mutate({ op: "execute", id: EDIT_IN_PLACE, params }, meta);
  if (!r.ok) return r;
  // The answer of an earlier call with this operationId: the design did not change now, so nothing is taken back for it.
  const again = r.value.revision <= before.value.revision;
  const said = r.value as unknown as { definition: { content_before: string; content: string; copy: string }; destination: { kind: string; file?: string } };
  const { definition: d, destination: to } = said;
  if (to.kind === "here") return r;
  if (again) {
    const links = await readCoreLinks(ctx);
    if (!Array.isArray(links)) return { ok: false, error: links };
    // Taken back since (also by the first send, which could not write the file), or edited on: the file is not this call's any more.
    if (!links.some((l) => l.path === d.copy)) return { ok: false, error: badParams(EDIT_IN_PLACE, "/operationId", "a fresh operationId: the edit this one made was undone or changed since, and its file is left as it is", meta.operationId) };
  }
  try {
    const copy = await ctx.request({ kind: "asset", name: d.copy });
    if (copy.kind !== "asset" || !copy.ok) throw new Error("the changed design could not be read back");
    if (to.kind === "new_file") {
      const at = files.target!(String(params["path"]));
      // The same call sent again after a lost answer: its file is there, and is the link's from then on, whatever it says by now.
      if (!("error" in at) && !at.taken) at.write(copy.bytes);
      else if (!again && files.links?.content?.(readBack(files.links, to.file!)) !== d.content) throw new Error("error" in at ? at.error.what : at.taken!.what);
    } else if (!files.writer!.replace(to.file!, { before: d.content_before, after: d.content, design: copy.bytes })) throw new Changed("it was changed while the edit was made");
    return r;
  } catch (e) {
    if (again) {
      const what = `${EDIT_IN_PLACE}: this design has the change since this call was first sent, and ${to.file} ${e instanceof Changed ? "says something else now" : `was not written: ${errorText(e)}`}`;
      return { ok: false, error: { code: e instanceof Changed ? "Conflict" : "Internal", what, recovery: "look at both (component.links), then bring the file's changes in (component.update_links) or undo the edit here (edit.undo) and send it again with a fresh operationId", sideEffects: "none", context: { id: EDIT_IN_PLACE, pointer: to.kind === "new_file" ? "/params/path" : "/params/destination", file: to.file } } };
    }
    const back = await ctx.mutate({ op: "undo" }, ctx.meta(`${EDIT_IN_PLACE}: the file could not be written`, r.value.revision));
    const error: ErrorBase = {
      ...(to.kind === "new_file" ? badParams(EDIT_IN_PLACE, "/params/path", "a file this server can write", params["path"]) : {}),
      code: e instanceof Changed ? "Conflict" : "Internal",
      what: `${EDIT_IN_PLACE}: ${to.file} was not written: ${errorText(e)}`,
      recovery: back.ok ? (e instanceof Changed ? "the change was taken back here (edit.redo would bring it back in this design alone): bring the file's changes in (component.update_links), look at them, and send the edit again with a fresh operationId" : 'the change was taken back here (edit.redo would bring it back in this design alone): send the edit again with a fresh operationId, or with destination "here" or "new_file"') : "this design has the change and its file does not: undo it here (edit.undo), then send the edit again",
      sideEffects: back.ok ? "none" : "unknown",
      context: { id: EDIT_IN_PLACE, pointer: to.kind === "new_file" ? "/params/path" : "/params/destination", file: to.file, ...(back.ok ? { revision: back.value.revision } : {}) },
    };
    return { ok: false, error };
  }
}

const readBack = (links: LinkFiles, file: string): Uint8Array => {
  const r = links.look(file);
  return "bytes" in r ? r.bytes : new Uint8Array();
};
