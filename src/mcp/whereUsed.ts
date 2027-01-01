// The host's half of inspect.where_used: the designs below a folder the server reads, one after another, each opened only as
// far as its history (src/project/whereUsed.ts). A link leads to the file it names where that file is now, its symbolic
// links followed; where it is gone, to the design asked for when the copy it holds is one of that design.

import fs from "node:fs";
import path from "node:path";
import { badParams, type ErrorBase, type Result } from "../ops/errors.js";
import { MAX_LINK_DEPTH } from "../ops/linkedDesign.js";
import { LOG_FILE, MANIFEST_FILE, MAX_PART_BYTES, openZip, isZip } from "../project/container.js";
import { bottomUp, copyState, designUses, historyOf, revisionOf, usersOf, wayBetween, type CopyState, type DesignUse, type UsedCopy } from "../project/whereUsed.js";
import { errorText } from "../util/error.js";
import { sha256 } from "../util/sha256.js";
import { isBelow, readConfined } from "./files.js";

const ID = "inspect.where_used";
/** Rows one list of the answer holds. */
const MAX_ROWS = 1000;
/** How long the server reads before it looks at what else there is to do, in ms. */
const TURN_MS = 50;

export interface WhereUsedParams {
  readonly path?: string;
  readonly root?: string;
  readonly max_depth?: number;
  readonly earlier?: boolean;
}
export interface WhereUsedLimits {
  readonly designs: number;
  readonly folders: number;
  readonly levels: number;
  readonly linksPerDesign: number;
  readonly links: number;
}
const LIMITS: WhereUsedLimits = { designs: 10_000, folders: 20_000, levels: 32, linksPerDesign: 10_000, links: 100_000 };
/** Answers inspect.where_used for a host that reads files (nuocadTools' `whereUsed`), within `limitMs`. */
export type WhereUsed = (params: WhereUsedParams, limitMs?: number) => Promise<Result<unknown>>;

/** A design opened as far as its history: a zip's log, a bare log, or a project folder's. */
interface Opened {
  readonly log: string;
  asset(name: string): Uint8Array | null;
}
const text = (bytes: Uint8Array): string => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
function openBytes(bytes: Uint8Array): Opened {
  if (!isZip(bytes)) return { log: text(bytes), asset: () => null };
  const zip = openZip(bytes);
  if ("code" in zip) throw new Error(zip.what);
  const part = (name: string) => {
    const b = zip.read(name);
    if (b && "code" in b) throw new Error(b.what);
    return b;
  };
  const log = part(LOG_FILE);
  if (!log) throw new Error(`it has no ${LOG_FILE}: it is no design`);
  return { log: text(log), asset: part };
}

type Copy = { readonly state: CopyState | "unreadable"; readonly revision?: number; readonly content?: string };
/** One link of a design and the design files below the folder it may mean. */
interface Resolved {
  readonly to: readonly string[];
  readonly by: "path" | "history";
  /** Why it leads to none of them. */
  readonly why?: string;
}
interface Design {
  readonly uses: readonly (DesignUse & Resolved)[];
  readonly earlier: readonly (UsedCopy & Resolved & { readonly copy?: Copy })[];
}

export function nodeWhereUsed(options: { readonly root: string; readonly own?: () => string | null; readonly limits?: Partial<WhereUsedLimits> }): WhereUsed {
  const served = fs.realpathSync.native(options.root), limits = { ...LIMITS, ...options.limits };
  return async (p, limitMs) => {
    const no = (pointer: string, expected: string, got: unknown): Result<never> => ({ ok: false, error: badParams(ID, pointer, expected, got) });
    const within = (real: string) => real === served || isBelow(path.relative(served, real));
    const until = limitMs === undefined ? Infinity : performance.now() + limitMs;
    let turn = performance.now();
    /** Lets other calls in now and then, and ends at the time limit. */
    const breathe = async (): Promise<void> => {
      if (performance.now() > until) throw new Late();
      if (performance.now() - turn < TURN_MS) return;
      await new Promise((done) => setImmediate(done));
      turn = performance.now();
    };
    /** The real place of a path written in a call, or why it has none here. */
    const place = (given: string, pointer: string, what: string): Result<string> => {
      let real: string;
      try {
        real = fs.realpathSync.native(path.resolve(served, given));
      } catch {
        return no(pointer, `${what} that is there`, given);
      }
      return within(real) ? { ok: true, value: real } : no(pointer, `${what} in ${served}, the directory this server reads`, given);
    };
    const open = (file: string): Opened => {
      const read = (at: string): Uint8Array => {
        const r = readConfined(served, at, MAX_PART_BYTES);
        if ("bytes" in r) return r.bytes;
        throw new Error(r.refused === "too large" ? `it has more than the ${MAX_PART_BYTES} bytes a design may have` : r.refused);
      };
      if (!fs.statSync(file).isDirectory()) return openBytes(read(file));
      return { log: text(read(path.join(file, LOG_FILE))), asset: (name) => (fs.existsSync(path.join(file, name)) ? read(path.join(file, name)) : null) };
    };

    const given = p.path ?? options.own?.() ?? null;
    if (given === null) return no("/path", "the design file to look for: the open design has no file of its own yet", undefined);
    const target = place(given, "/path", "a design file");
    if (!target.ok) return target;
    const top = p.root === undefined ? { ok: true as const, value: served } : place(p.root, "/root", "a folder");
    if (!top.ok) return top;
    if (!fs.statSync(top.value).isDirectory()) return no("/root", "a folder", p.root);
    const asked = target.value, root = top.value;
    let history: string;
    try {
      const o = open(asked);
      designUses(o.log);
      history = historyOf(o.log);
    } catch (e) {
      return no("/path", `a design file that opens (${errorText(e)})`, given);
    }

    /** How a copy stands to a design, by what each is called: copies are named by what they hold. */
    const states = new Map<string, Copy>(), histories = new Map<string, string | null>([[asked, history]]);
    const stateOf = (asset: string, bytes: () => Uint8Array | null, of: string): Copy => {
      const key = `${asset}\n${of}`, was = states.get(key);
      if (was) return was;
      let copy: Copy;
      try {
        if (!histories.has(of)) {
          histories.set(of, null);
          histories.set(of, historyOf(open(of).log));
        }
        const now = histories.get(of) ?? null, b = bytes();
        if (b === null || now === null) throw new Error("gone");
        const h = historyOf(openBytes(b).log);
        copy = { ...copyState(h, now), content: sha256(h) };
      } catch {
        copy = { state: "unreadable" };
      }
      states.set(key, copy);
      return copy;
    };
    const isCopy = (c: Copy) => c.state === "current" || ((c.state === "earlier" || c.state === "later") && (c.revision ?? 0) > 0);
    /** Where a link written in a design in `folder` leads. */
    const reals = new Map<string, string | null>();
    const realOf = (file: string): string | null => {
      if (!reals.has(file)) {
        let real: string | null = null;
        try {
          real = fs.realpathSync.native(file);
        } catch {
          // Gone.
        }
        reals.set(file, real);
      }
      return reals.get(file)!;
    };
    const resolve = (link: { readonly file: string; readonly relative?: string; readonly asset: string }, folder: string | null, bytes: () => Uint8Array | null): Resolved => {
      const places = [...(path.isAbsolute(link.file) ? [link.file] : []), ...(link.relative !== undefined && folder !== null ? [path.resolve(folder, link.relative)] : [])];
      // What lies outside the folder the server reads is not looked at.
      const inside = places.filter((f) => within(path.normalize(f))), there = new Set(inside.map(realOf).filter((f): f is string => f !== null && within(f)));
      if (there.size) return { to: [...there], by: "path" };
      if (isCopy(stateOf(link.asset, bytes, asked))) return { to: [asked], by: "history" };
      return { to: [], by: "path", why: inside.length < places.length ? "it lies outside the folder this server reads" : "the file is gone" };
    };

    // Every design below the folder, and what it links.
    const designs = new Map<string, Design>(), truncated = new Set<string>(), warnings: string[] = [];
    const unreadable: { path: string; why: string }[] = [], notEntered: string[] = [];
    let unreadableCount = 0, folders = 0, walked = 0, hidden = 0, links = 0, skipped = 0;
    const failed = (file: string, why: string) => {
      if (++unreadableCount <= MAX_ROWS) unreadable.push({ path: file, why });
    };
    const take = (file: string): void => {
      if (designs.size + unreadableCount >= limits.designs) return void truncated.add(`${limits.designs} designs`);
      try {
        const o = open(file), found = designUses(o.log, p.earlier === true), folder = path.dirname(file);
        const uses = found.uses.slice(0, limits.linksPerDesign), left = Math.max(0, limits.links - links);
        if (found.uses.length > uses.length) truncated.add(`${limits.linksPerDesign} links of one design (${file})`);
        if (uses.length > left) truncated.add(`${limits.links} links`), uses.length = left;
        links += uses.length;
        const at = (l: DesignUse | UsedCopy) => resolve(l, folder, () => o.asset(l.asset));
        designs.set(file, {
          uses: uses.map((u) => ({ ...u, ...at(u) })),
          earlier: found.earlier.slice(0, limits.linksPerDesign).map((l) => {
            const r = at(l);
            return { ...l, ...r, ...(r.to.includes(asked) ? { copy: stateOf(l.asset, () => o.asset(l.asset), asked) } : {}) };
          }),
        });
      } catch (e) {
        failed(file, errorText(e));
      }
    };
    try {
      const stack: { at: string; level: number; project: boolean }[] = [{ at: root, level: 0, project: false }];
      while (stack.length) {
        const { at, level } = stack.pop()!;
        if (folders >= limits.folders) {
          truncated.add(`${limits.folders} folders`);
          break;
        }
        folders++;
        let rows: fs.Dirent[];
        try {
          rows = fs.readdirSync(at, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
        } catch (e) {
          failed(at, errorText(e));
          continue;
        }
        // A design saved as a folder: its copies of linked designs (assets/) are no designs of their own.
        const names = new Set(rows.filter((r) => r.isFile()).map((r) => r.name)), project = names.has(LOG_FILE) && names.has(MANIFEST_FILE);
        if (project) take(at);
        const inner: { at: string; level: number; project: boolean }[] = [];
        for (const row of rows) {
          await breathe();
          const file = path.join(at, row.name);
          if (row.isSymbolicLink()) {
            if (++skipped <= MAX_ROWS) notEntered.push(file);
          } else if (row.isDirectory()) {
            if (project && (row.name === "assets" || row.name === "sessions")) continue;
            if (row.name.startsWith(".")) hidden++;
            else if (level >= limits.levels) truncated.add(`${limits.levels} levels of folders`);
            else inner.push({ at: file, level: level + 1, project });
          } else if (row.isFile() && (/\.nuocad$/iu.test(row.name) || (!project && /\.jsonl$/iu.test(row.name) && isLog(file)))) take(file);
        }
        stack.push(...inner.reverse());
      }

      // Who uses it, and through what.
      const linked = new Map([...designs].map(([file, d]) => [file, new Set(d.uses.flatMap((u) => [...u.to]))]));
      const { users, cut } = usersOf(asked, linked, p.max_depth ?? 32), all = new Set([asked, ...users.map((u) => u.file)]);
      if (cut) truncated.add(`${p.max_depth ?? 32} levels of designs (max_depth)`);
      const twice = new Set<string>();
      const parents: Record<string, unknown>[] = [];
      for (const u of users) {
        await breathe();
        const d = designs.get(u.file)!;
        let opened: Opened | null = null;
        const asset = (name: string): Uint8Array | null => (opened ??= open(u.file)).asset(name);
        const uses = d.uses.filter((l) => l.to.some((f) => all.has(f)));
        for (const l of uses) if (l.to.length > 1) twice.add(`${u.file}: ${l.name} names two files that are there (${l.to.join(" and ")}): it counts as a use of both until component.relink says which is meant`);
        const earlier = d.earlier.filter((l) => l.to.includes(asked)), cycle = wayBetween(asked, u.file, linked);
        parents.push({
          path: u.file,
          depth: u.depth,
          ...(cycle ? { cycle: [...wayBetween(u.file, asked, linked)!, ...cycle.slice(1)] } : {}),
          uses: uses.flatMap((l) => l.to.filter((f) => all.has(f)).map((file) => ({
            file,
            step: l.step,
            component: l.component,
            name: l.name,
            found_by: l.by,
            placements: l.placements,
            ...(l.placed > l.placements.length ? { placements_omitted: l.placed - l.placements.length } : {}),
            ...(l.parameters ? { parameters: l.parameters } : {}),
            ...(l.suppressed ? { suppressed: true } : {}),
            copy: stateOf(l.asset, () => asset(l.asset), file),
          }))),
          holds: await holds(d.uses, asset),
          ...(p.earlier ? { earlier: earlier.map(rowOf) } : {}),
        });
      }
      warnings.push(...twice);
      if (wayBetween(asked, asked, linked)) warnings.push(`${asked} links itself, by ${wayBetween(asked, asked, linked)!.join(" → ")}`);
      const { order, inCycle } = bottomUp(users, linked);
      if (inCycle) warnings.push(`the last ${inCycle} of \`order\` ${inCycle === 1 ? "lies" : "lie"} in a cycle or above one: no order brings a change through it`);
      const unresolved = [...designs].flatMap(([file, d]) => d.uses.flatMap((l) => {
        const why = l.why ?? (l.to.every((f) => f !== asked && !designs.has(f)) ? "what it links was not read: a use further down is not found" : null);
        return why === null ? [] : [{ path: file, file: l.file, component: l.component, why }];
      }));
      const formerly = p.earlier ? [...designs].filter(([file, d]) => file !== asked && d.earlier.some((l) => l.to.includes(asked)) && !d.uses.some((l) => l.to.includes(asked))).map(([file, d]) => ({ path: file, earlier: d.earlier.filter((l) => l.to.includes(asked)).map(rowOf) })) : null;
      return {
        ok: true,
        value: {
          path: asked,
          content: sha256(history),
          revision: revisionOf(history),
          root,
          parents,
          order,
          ...(formerly ? { formerly } : {}),
          coverage: {
            designs: designs.size,
            folders,
            unreadable,
            unreadable_count: unreadableCount,
            not_entered: notEntered,
            not_entered_count: skipped,
            hidden_folders: hidden,
            truncated: [...truncated],
            unresolved_links: unresolved.slice(0, MAX_ROWS),
            unresolved_count: unresolved.length,
          },
          warnings,
        },
      };
    } catch (e) {
      if (!(e instanceof Late)) throw e;
      const error: ErrorBase = { code: "Stopped", what: `${ID}: ${Math.round(limitMs! / 100) / 10} s were not enough: ${designs.size} designs in ${folders} folders were read`, recovery: "give a larger `limit_s`, or a smaller folder in `root`", sideEffects: "none", context: { designs: designs.size, folders } };
      return { ok: false, error };
    }

    /** The copies of the design asked for in what a design holds: in a link's copy, and in the copies that one holds. */
    async function holds(uses: readonly (DesignUse & Resolved)[], asset: (name: string) => Uint8Array | null): Promise<Record<string, unknown>[]> {
      const rows = new Map<string, { through: string[]; copies: number; copy: Copy }>();
      const walk = async (l: DesignUse & Resolved, get: (name: string) => Uint8Array | null, through: readonly string[], times: number): Promise<void> => {
        await breathe();
        if (++walked > limits.links) return void truncated.add(`${limits.links} copies of designs in designs`);
        const way = [...through, l.to[0] ?? l.file], count = times * l.placed;
        if (l.to.includes(asked)) {
          const copy = stateOf(l.asset, () => get(l.asset), asked), key = JSON.stringify([way, copy]), row = rows.get(key);
          if (row) row.copies += count;
          else if (rows.size < MAX_ROWS) rows.set(key, { through: [...through, asked], copies: count, copy });
          return;
        }
        if (way.length >= MAX_LINK_DEPTH) return;
        let inner: Opened, found: DesignUse[];
        try {
          const bytes = get(l.asset);
          if (!bytes) return;
          inner = openBytes(bytes);
          found = designUses(inner.log).uses;
        } catch {
          return;
        }
        for (const u of found) await walk({ ...u, ...resolve(u, l.to[0] !== undefined ? path.dirname(l.to[0]) : null, () => inner.asset(u.asset)) }, (n) => inner.asset(n), way, count);
      };
      for (const l of uses) await walk(l, asset, [], 1);
      return [...rows.values()];
    }
  };
}

/** The time limit ran out. */
class Late extends Error {}

const rowOf = (l: UsedCopy & { readonly copy?: Copy }) => ({ step: l.step, file: l.file, from_revision: l.from, to_revision: l.until, copy: l.copy ?? { state: "unreadable" } });

/** Whether a .jsonl file begins as a design's log does: other programs' files have that name too. */
function isLog(file: string): boolean {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    const head = Buffer.alloc(200), n = fs.readSync(fd, head, 0, head.length, 0);
    return /^\s*\{\s*"kind"\s*:\s*"header"\s*,\s*"schema"/u.test(head.subarray(0, n).toString("utf8"));
  } catch {
    return false;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}
