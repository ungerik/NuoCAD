// component.extract where the host writes files (nuocad-mcp): which file each component goes to, worked out before the
// command runs, so that each link names its own; and the files written once the design has changed, all of them or none.

import { badParams, type ErrorBase } from "../ops/errors.js";
import type { ExtractParams } from "../ops/commands/linked.js";
import { nameKey, partFile } from "../ops/partFiles.js";
import { canonical } from "../util/json.js";
import { errorText } from "../util/error.js";
import type { ToolContext, ToolMeta } from "./context.js";
import { answer, refusal, type ToolResult } from "./tool.js";

/** The command whose paths are design files it writes (options.designTarget). */
export const EXTRACT = "component.extract";

/** Where component.extract writes a design: the file's place, as its link records it, and what writes it there and gives
 *  back the way to take that back; or why not there (`taken`: it is one of `avoid` or `keep`; `there`: something is there already).
 *  `beside`: the path is from the design's own folder; `avoid`: files it must not be; `keep`: nor these, once they are there. */
export type DesignTarget = (path: string, how?: { readonly beside?: boolean; readonly overwrite?: boolean; readonly avoid?: readonly string[]; readonly keep?: readonly string[] }) => DesignPlace | { readonly error: ErrorBase; readonly taken?: true; readonly there?: true };
export interface DesignPlace {
  readonly file: string;
  readonly relative?: string;
  write(bytes: Uint8Array): () => void;
}

/** The design itself among its components, as src/log/document.ts has it (repeated here: src/lib/mcp.ts loads no op layer). */
const ROOT = "root";

interface Plan {
  readonly params: Record<string, unknown>;
  /** By component. */
  readonly places: ReadonlyMap<string, DesignPlace>;
}

/** The params with each component's file in them, and the files. `own`: the design's own file. */
async function planned(ctx: ToolContext, p: ExtractParams, target: DesignTarget, own: string | null): Promise<Plan | { error: ErrorBase }> {
  const list = await ctx.read("component.list", { compact: true }), held = await ctx.read("component.links", {});
  if (!list.ok) return list;
  if (!held.ok) return held;
  const tree = (list.value.value as { components: { id: string; name: string; parent: string | null }[] }).components;
  const links = (held.value.value as { links: { component: string; file?: unknown; relative?: unknown }[] }).links;
  // A link's file is looked for in both places it names (links.ts findLinkFile): a folder moved as a whole has it beside the design.
  const home = own === null ? null : own.slice(0, Math.max(own.lastIndexOf("/"), own.lastIndexOf("\\")) + 1);
  const avoid = [...links.flatMap((l) => [...(typeof l.file === "string" ? [l.file] : []), ...(home !== null && typeof l.relative === "string" ? [`${home}${l.relative}`] : [])]), ...(own === null ? [] : [own])];
  const { overwrite, folder, components, component, path, ...rest } = p;
  const all = components === "all", single = components === undefined;
  const given = single
    ? [{ component: component!, path }]
    : all
      ? tree.filter((c) => c.parent === ROOT && !links.some((l) => l.component === c.id)).map((c) => ({ component: c.id, path: undefined }))
      : components.map((x) => (typeof x === "string" ? { component: x, path: undefined } : x));
  const places = new Map<string, DesignPlace>(), rows: Record<string, unknown>[] = [], there: string[] = [], names = new Set<string>();
  for (const [i, x] of given.entries()) {
    const same = tree.filter((c) => c.name === x.component), c = tree.find((t) => t.id === x.component) ?? (same.length === 1 ? same[0] : undefined);
    // The command refuses a component the design does not have, and one given twice, in its own words.
    if (!c || places.has(c.id)) return { params: { ...p }, places: new Map() };
    const pointer = single ? "/params/path" : `/params/components/${i}/path`, how = overwrite ? { overwrite } : {};
    let name = x.path ?? "", at: ReturnType<DesignTarget> | undefined;
    if (x.path !== undefined) at = target(name, { ...how, avoid: [...places.values()].map((q) => q.file), keep: avoid });
    else
      partFile(c.name, (f) => {
        if (names.has(nameKey(f))) return false;
        name = folder === undefined ? f : `${folder.replace(/[/\\]+$/, "")}/${f}`;
        at = target(name, { ...how, beside: folder === undefined, avoid });
        return !("taken" in at);
      });
    names.add(nameKey(name.slice(name.lastIndexOf("/") + 1)));
    if ("file" in at!) {
      places.set(c.id, at);
      rows.push({ component: c.id, path: name, link: { file: at.file, ...(at.relative ? { relative: at.relative } : {}) } });
    } else if (at!.there && given.length > 1) there.push(name);
    else return { error: { ...at!.error, context: { ...at!.error.context, pointer } } };
  }
  if (there.length) return { error: badParams(EXTRACT, "/params/components", "files that are not there yet (overwrite: true replaces them; nothing was written)", there) };
  if (!rows.length) return { params: { ...p }, places };
  return { params: single ? { ...rest, ...rows[0] } : { ...rest, components: rows, ...(all ? { skip_refused: true } : {}) }, places };
}

interface Made {
  readonly component: string;
  readonly file: string;
  readonly path: string;
  readonly feature: string;
}
interface Link {
  readonly component: string;
  readonly step?: string;
  readonly file?: unknown;
  readonly path?: unknown;
}

const linksOf = async (ctx: ToolContext): Promise<Link[] | { error: ErrorBase }> => {
  const r = await ctx.read("component.links", {});
  return r.ok ? (r.value.value as { links: Link[] }).links : { error: r.error };
};
const outdated = (id: string) => refusal(badParams(EXTRACT, "/operationId", "a fresh operationId: the extract this one made was undone or changed since, or asked for something else", id));

/** An extract whose files were written: what was sent, what was run, and the files it made by component. */
interface Done {
  readonly given: string;
  readonly params: Record<string, unknown>;
  readonly files: readonly { readonly step: string; readonly component: string; readonly file: string }[];
}

/** component.extract for one server: each component linked to the file it then writes, all or none. */
export function extractor(): (ctx: ToolContext, given: Record<string, unknown>, meta: ToolMeta, target: DesignTarget, own: string | null) => Promise<ToolResult> {
  /** By operationId, one in each design that used the id. */
  const done = new Map<string, Done[]>();
  // One extract after the other: two calls with the same operationId would both take the change for their own, and one that
  // failed to write would undo it for the other.
  let last: Promise<unknown> = Promise.resolve();
  const now = async (ctx: ToolContext, given: Record<string, unknown>, meta: ToolMeta, target: DesignTarget, own: string | null): Promise<ToolResult> => {
    const checked = await ctx.check(EXTRACT, given);
    if (!checked.ok) return refusal(checked.error);
    const before = await ctx.state();
    if (!before.ok) return refusal(before.error);
    const sent = canonical(checked.value);
    // Sent again in the design that is open: its files are its links' from then on, so one that is there stays, and a missing
    // one is written as the design has it now.
    const mine = done.get(meta.operationId);
    if (mine) {
      const links = await linksOf(ctx);
      if ("error" in links) return refusal(links.error);
      const was = mine.find((d) => d.files.some((f) => links.some((l) => l.step === f.step)));
      if (was) {
        if (was.given !== sent) return outdated(meta.operationId);
        const lost: { place: DesignPlace; name: string; asset: string }[] = [];
        for (const f of was.files) {
          const link = links.find((l) => l.component === f.component && l.file === f.file);
          if (!link) return outdated(meta.operationId);
          const at = target(f.file);
          if ("file" in at) lost.push({ place: at, name: f.file, asset: String(link.path) });
          else if (!at.there) return refusal(at.error);
        }
        const r = await ctx.mutate({ op: "execute", id: EXTRACT, params: was.params }, meta);
        if (!r.ok) return refusal(r.error);
        const no = await write(ctx, lost);
        return no ? refusal(unwritten(no)) : answer({ ...r.value, operationId: meta.operationId });
      }
    }
    const plan = await planned(ctx, checked.value as ExtractParams, target, own);
    if ("error" in plan) {
      // A late call hears that first, with what has changed: the plan was made for a design it does not know. What asks for it
      // names no component there is, so that it changes nothing whatever design is open by then.
      const stale = meta.expectedRevision !== before.value.revision ? await ctx.mutate({ op: "execute", id: EXTRACT, params: { component: `no component ${meta.operationId}`.slice(0, 200) } }, meta) : null;
      return refusal(stale && !stale.ok && stale.error.code === "Conflict" ? stale.error : plan.error);
    }
    const r = await ctx.mutate({ op: "execute", id: EXTRACT, params: plan.params }, meta);
    if (!r.ok) return refusal(r.error);
    const value = r.value as unknown as Made & { readonly parts?: readonly Made[] }, made = value.parts ?? [value];
    // The answer of an earlier call with this operationId whose files this server did not write: the design did not change now,
    // so nothing is undone for it, and only components that are still linked to their files get them.
    const again = r.value.revision <= before.value.revision;
    const links = again ? await linksOf(ctx) : [];
    if ("error" in links) return refusal(links.error);
    const files: { place: DesignPlace; name: string; asset: string }[] = [];
    for (const m of made) {
      const place = plan.places.get(m.component), link = links.find((l) => l.component === m.component && (!place || l.file === place.file));
      if (again && !link) return outdated(meta.operationId);
      if (place) files.push({ place, name: m.path, asset: again ? String(link!.path) : m.file });
    }
    const no = await write(ctx, files);
    if (no && again) return refusal(unwritten(no));
    if (no) {
      const undone = await ctx.mutate({ op: "undo" }, ctx.meta(`${EXTRACT}: the file could not be written`, r.value.revision));
      return refusal({ ...unwritten(no), recovery: undone.ok ? "give another path; the design is as it was before" : "undo the extract (the component is linked to a file that is not there), then give another path", sideEffects: undone.ok && !no.left.length ? "none" : "unknown" });
    }
    const wrote = made.flatMap((m) => (plan.places.has(m.component) ? [{ step: m.feature, component: m.component, file: plan.places.get(m.component)!.file }] : []));
    if (wrote.length) done.set(meta.operationId, [...(mine ?? []), { given: sent, params: plan.params, files: wrote }]);
    return answer({ ...r.value, operationId: meta.operationId });
  };
  return (...call) => {
    const r = last.then(() => now(...call));
    last = r.catch(() => undefined);
    return r;
  };
}

interface Unwritten {
  readonly at: string;
  readonly why: string;
  /** Files written before it that could not be taken back. */
  readonly left: readonly string[];
}

/** The files written, all or none; what stopped it. */
async function write(ctx: ToolContext, files: readonly { readonly place: DesignPlace; readonly name: string; readonly asset: string }[]): Promise<Unwritten | null> {
  const back: (() => void)[] = [];
  let at = "";
  try {
    for (const f of files) {
      at = f.name;
      const copy = await ctx.request({ kind: "asset", name: f.asset });
      if (copy.kind !== "asset" || !copy.ok) throw new Error("the new design could not be read back");
      back.push(f.place.write(copy.bytes));
    }
    return null;
  } catch (e) {
    const left: string[] = [];
    for (const undo of back.reverse()) {
      try {
        undo();
      } catch (no) {
        left.push(errorText(no));
      }
    }
    return { at, why: errorText(e), left };
  }
}

const unwritten = ({ at, why, left }: Unwritten): ErrorBase => ({
  code: "Internal",
  what: `${EXTRACT}: ${at} could not be written: ${why}${left.length ? `; files written before it could not be taken back: ${left.join("; ")}` : ""}`,
  recovery: "make the place writable and send the call again, or undo the extract: the component is linked to a file that is not there",
  sideEffects: left.length ? "unknown" : "none",
  context: { id: EXTRACT, pointer: "/params/path" },
});
