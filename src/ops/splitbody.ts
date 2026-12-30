// solid.split_body's params, and which piece of a split body is which (upstream FeatureKind::Split,
// crates/engine/src/schema/split.rs, crates/doc/src/eval.rs and eval_plane_trim.rs, at 0b976da3).
//
// The body split stays itself: it keeps its name and its maker, and is its first piece. Every other piece is a body of a
// step of its own, solid.split_piece (NuoCAD's own; upstream finds a piece by its name alone), so what names a piece names
// a step, as everything that names a body does, and a rename or an edit before the split leaves it on the piece it meant.
// The split records its pieces when it lands (`decided.pieces`, SplitPiece): replay cuts the body afresh and finds each
// again by its side of the cuts, its faces and its place.
//
// Upstream picks faces by points on them and planes by name; NuoCAD names both by step, as everywhere.

import type { SplitLump, Vec3 } from "../kernel/types.js";
import { MAX_ID_CHARS, PLANE_ROLE, type EntityRef } from "../log/document.js";
import { parseMirrorPlane, suffixedName } from "./bodyMotion.js";
import { planeRefOf } from "./constructplane.js";
import { parseFaceRef } from "./sketchplane.js";
import { MAX_SURFACE_REFS, parseFaceRefs, sameRef, trimTool } from "./surfacetools.js";

/** Upstream MAX_PLANE_TRIM_PLANES and MAX_PIECES. */
export const MAX_TRIM_PLANES = 16;
export const MAX_SPLIT_PIECES = 256;

/** A plane to split by: XY, XZ, YZ, `{origin, normal}`, `{origin, x_dir, y_dir}`, a construction plane by step id or name,
 *  or `{face: {step, role}}`, a flat face. */
export type SplitPlane = string | { origin?: Vec3; normal: Vec3 } | { origin?: Vec3; x_dir: Vec3; y_dir: Vec3 } | { face: EntityRef };

export interface SolidSplitBodyParams {
  /** The body to split, by its name. */
  body: string;
  /** Split by one plane. */
  plane?: SplitPlane;
  /** Split by several planes at once. */
  trim_planes?: SplitPlane[];
  /** With trim_planes: keep this one piece alone, `sides[i]` true on the side trim_planes[i] faces; `at`, a point in it,
   *  where those sides hold several. */
  trim_piece?: { sides: boolean[]; at?: Vec3 };
  /** Split by a face, its surface extended (`{step, role}`), or by a whole body, `{body}`. */
  tool?: EntityRef | { body: string };
  /** The plane of `tool`, a flat face: the piece it faces comes first. */
  tool_plane?: boolean;
  /** How a tool cuts: `extended` (a face's surface, the default), `faces` (the face and tool_faces as they are) or `body`
   *  (a whole body, as `{body}` says too). */
  tool_sheet?: "extended" | "faces" | "body";
  /** More faces of the tool face's body that cut with it, as they are. */
  tool_faces?: EntityRef[];
  /** More whole bodies that cut, after `tool`. */
  tool_bodies?: string[];
  /** Split by curves of this sketch, swept along its normal: one `line`, or `curves` that join end to end. */
  sketch?: string;
  line?: string;
  curves?: string[];
  /** Carry the chain on past its open ends (default true). */
  extend?: boolean;
  /** A point in the piece that keeps the body's name. */
  keep_name_at?: Vec3;
  /** What the new bodies are called, in the order of the pieces. */
  body_name?: string;
  body_names?: string[];
}

export const SPLIT_BODY_KEYS = ["body", "plane", "trim_planes", "trim_piece", "tool", "tool_plane", "tool_sheet", "tool_faces", "tool_bodies", "sketch", "line", "curves", "extend", "keep_name_at", "body_name", "body_names"] as const;
export const SPLIT_PIECE_KEYS = ["split", "name"] as const;

/** Keys solid.split_body does not take, and what to do instead. */
export const SPLIT_REFUSED_KEYS: Readonly<Record<string, string>> = {
  name: "absent: body_name or body_names names the new bodies (upstream's name names the feature, which NuoCAD's steps do not carry)",
  tool_body_features: "absent: name the tool bodies in tool and tool_bodies (a body is known by the step that made it, so a rename leaves it)",
  whole_curves: "absent: a curve is always taken whole",
  saved_plane: "absent: plane takes a construction plane by its step id or name",
};

const isPoint = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x));
const isName = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= MAX_ID_CHARS;

const PLANE_WORDS = "XY, XZ, YZ, {origin, normal}, {origin, x_dir, y_dir}, a construction plane (its step id or name) or {face: {step, role}} (a flat face)";

/** What a split's plane says: a plane as it is, a flat face, or a construction plane. */
export const parseSplitPlane = parseMirrorPlane;

/** What a split's params cut with. */
export type SplitBy =
  | { readonly kind: "planes"; readonly planes: readonly unknown[]; readonly several: boolean }
  | { readonly kind: "facePlane"; readonly face: EntityRef }
  | { readonly kind: "surface"; readonly face: EntityRef }
  | { readonly kind: "faces"; readonly faces: readonly EntityRef[] }
  | { readonly kind: "bodies"; readonly bodies: readonly string[] }
  | { readonly kind: "curves"; readonly sketch: string; readonly curves: readonly string[]; readonly extend: boolean };

/** Read off params splitBodyError passed. */
export function splitBy(p: Readonly<Record<string, unknown>>): SplitBy {
  if (p["trim_planes"] !== undefined) return { kind: "planes", planes: p["trim_planes"] as unknown[], several: true };
  if (p["sketch"] !== undefined) return { kind: "curves", sketch: String(p["sketch"]), curves: p["line"] !== undefined ? [String(p["line"])] : (p["curves"] as string[]), extend: p["extend"] !== false };
  const tool = p["tool"] === undefined ? null : trimTool(p["tool"]);
  if (!tool) return { kind: "planes", planes: [p["plane"]], several: false };
  if ("body" in tool) return { kind: "bodies", bodies: [tool.body, ...((p["tool_bodies"] as string[] | undefined) ?? [])] };
  if (p["tool_plane"] === true) return { kind: "facePlane", face: tool.face };
  if (p["tool_sheet"] !== "faces") return { kind: "surface", face: tool.face };
  return { kind: "faces", faces: [tool.face, ...(parseFaceRefs(p["tool_faces"] ?? []) ?? []).filter((r) => !sameRef(r, tool.face))] };
}

type Bad = { readonly pointer: string; readonly expected: string; readonly value: unknown };

/** Which param of a split is wrong, by the checks that need no document, and what it should be. */
export function splitBodyError(p: Readonly<Record<string, unknown>>): Bad | null {
  const bad = (pointer: string, expected: string, value: unknown = p[pointer.split("/")[1]!]): Bad => ({ pointer, expected, value });
  if (!isName(p["body"])) return bad("/body", "the body to split, by its name");
  // One tool.
  const given = ["trim_planes", "tool", "sketch", "plane"].filter((k) => p[k] !== undefined);
  if (given.length > 1) {
    if (p["trim_planes"] !== undefined) return bad(`/${given.find((k) => k !== "trim_planes")!}`, "absent: `trim_planes` takes the place of the other splitting tools");
    return bad(`/${given[1]!}`, `absent beside ${given[0]!}: a split has one tool (plane, trim_planes, tool or sketch)`);
  }
  const needs = (k: string, on: string) => (p[k] !== undefined && p[on] === undefined ? bad(`/${k}`, `absent without ${on}`) : null);
  const lone = p["line"] !== undefined || p["curves"] !== undefined ? needs(p["line"] !== undefined ? "line" : "curves", "sketch") : null;
  if (lone) return { ...lone, expected: "absent without sketch: a sketch curve tool needs its sketch" };
  const tooled = needs("tool_plane", "tool") ?? needs("tool_sheet", "tool") ?? needs("tool_faces", "tool") ?? needs("tool_bodies", "tool") ?? needs("extend", "sketch");
  if (tooled) return tooled;
  if (p["trim_piece"] !== undefined && p["trim_planes"] === undefined) return bad("/trim_piece", "absent: `trim_piece` needs `trim_planes`");
  if (!given.length) return bad("/plane", `what to split by: plane (${PLANE_WORDS}), trim_planes, tool or sketch`);
  if (p["plane"] !== undefined && !parseSplitPlane(p["plane"])) return bad("/plane", PLANE_WORDS);
  if (p["trim_planes"] !== undefined) {
    const planes = p["trim_planes"];
    if (!Array.isArray(planes) || !planes.length || planes.length > MAX_TRIM_PLANES) return bad("/trim_planes", `a list of 1 to ${MAX_TRIM_PLANES} planes`);
    const i = planes.findIndex((v) => !parseSplitPlane(v));
    if (i >= 0) return bad(`/trim_planes/${i}`, PLANE_WORDS, planes[i]);
    if (p["trim_piece"] !== undefined) {
      const piece = p["trim_piece"] as Record<string, unknown> | null;
      if (piece === null || typeof piece !== "object" || Array.isArray(piece) || Object.keys(piece).some((k) => k !== "sides" && k !== "at")) return bad("/trim_piece", "{sides: [true or false per plane], at?: [x, y, z]}");
      const sides = piece["sides"];
      if (!Array.isArray(sides) || sides.length !== planes.length || !sides.every((s) => typeof s === "boolean")) return bad("/trim_piece/sides", `true or false for each of the ${planes.length} trim_planes: \`trim_piece.sides\` needs one side per trim plane`, sides);
      if (piece["at"] !== undefined && !isPoint(piece["at"])) return bad("/trim_piece/at", "a point [x, y, z] in the piece, in mm", piece["at"]);
      for (const k of ["keep_name_at", "body_name", "body_names"]) if (p[k] !== undefined) return bad(`/${k}`, k === "keep_name_at" ? "absent with trim_piece: choose either keep_name_at for a split or trim_piece to retain just one piece" : "absent with trim_piece: the one piece kept is the body itself, which keeps its name");
    }
  }
  if (p["tool"] !== undefined) {
    const tool = trimTool(p["tool"]);
    if (!tool) return bad("/tool", "a face {step, role} of a body, or a whole body {body: its name}");
    if (p["tool_plane"] !== undefined && typeof p["tool_plane"] !== "boolean") return bad("/tool_plane", "true (the plane of the tool face) or false");
    const sheet = p["tool_sheet"];
    if (sheet !== undefined && sheet !== "extended" && sheet !== "faces" && sheet !== "body") return bad("/tool_sheet", "extended (the tool face's surface, the default), faces (the picked faces as they are) or body (a whole body)");
    if ("body" in tool) {
      if (!isName(tool.body)) return bad("/tool/body", "a body's name", tool.body);
      if (sheet !== undefined && sheet !== "body") return bad("/tool_sheet", "body or absent: tool names a whole body, not a face of one");
      if (p["tool_plane"] === true) return bad("/tool_plane", "absent: a whole body has no one plane; name a flat face {step, role} as tool");
      if (p["tool_faces"] !== undefined) return bad("/tool_faces", 'absent: `tool_faces` needs `tool_sheet` "faces" and a face as tool');
      const more = p["tool_bodies"];
      if (more !== undefined && !(Array.isArray(more) && more.length < MAX_SURFACE_REFS && more.every(isName))) return bad("/tool_bodies", "a list of body names");
      const all = [tool.body, ...((more as string[] | undefined) ?? [])];
      const twice = all.findIndex((n, i) => all.indexOf(n) !== i);
      if (twice > 0) return bad(`/tool_bodies/${twice - 1}`, `each body once: \`${all[twice]!}\` is a splitting tool twice`, all[twice]);
      const own = all.indexOf(p["body"]);
      if (own >= 0) return bad(own ? `/tool_bodies/${own - 1}` : "/tool/body", `another body: \`${p["body"]}\` cannot split itself`, p["body"]);
    } else {
      if (sheet === "body") return bad("/tool", 'a whole body {body: its name} with tool_sheet "body"');
      if (p["tool_bodies"] !== undefined) return bad("/tool_bodies", "absent: `tool_bodies` needs a whole body {body} as tool");
      if (p["tool_plane"] === true && sheet !== undefined) return bad("/tool_sheet", "absent: `tool_plane` splits with one face's plane, so it takes no `tool_sheet`");
      if (p["tool_faces"] !== undefined) {
        if (sheet !== "faces") return bad("/tool_faces", 'absent: `tool_faces` needs `tool_sheet` "faces"');
        const refs = Array.isArray(p["tool_faces"]) && !p["tool_faces"].length ? [] : parseFaceRefs(p["tool_faces"]);
        if (!refs || refs.length > MAX_SURFACE_REFS) return bad("/tool_faces", `a list of up to ${MAX_SURFACE_REFS} faces {step, role} of the tool face's body`);
      }
    }
  }
  if (p["sketch"] !== undefined) {
    if (!isName(p["sketch"])) return bad("/sketch", "a sketch's sketch.create step id or its name");
    if (p["extend"] !== undefined && typeof p["extend"] !== "boolean") return bad("/extend", "true (carry the chain on past its open ends, the default) or false");
    if (p["line"] !== undefined && p["curves"] !== undefined) return bad("/curves", "absent beside line: name one line, or the curves of a chain");
    if (p["line"] === undefined && p["curves"] === undefined) return bad("/curves", "the sketch tool needs a curve: give `line` one, or `curves` a chain of them");
    if (p["line"] !== undefined && !isName(p["line"])) return bad("/line", "a curve id of the sketch");
    if (p["curves"] !== undefined) {
      const curves = p["curves"];
      if (!Array.isArray(curves) || !curves.length || curves.length > MAX_SURFACE_REFS || !curves.every(isName)) return bad("/curves", "a list of curve ids of the sketch that join end to end");
      const twice = curves.findIndex((c, i) => curves.indexOf(c) !== i);
      if (twice >= 0) return bad(`/curves/${twice}`, "each curve once: a curve is named twice in the sketch tool", curves[twice]);
    }
  }
  if (p["keep_name_at"] !== undefined && !isPoint(p["keep_name_at"])) return bad("/keep_name_at", "a point [x, y, z] in the piece that keeps the name, in mm");
  if (p["body_name"] !== undefined && p["body_names"] !== undefined) return bad("/body_name", "absent beside body_names: one name, or a list");
  if (p["body_name"] !== undefined && !isName(p["body_name"])) return bad("/body_name", "a non-empty name for the new body");
  if (p["body_names"] !== undefined && !(Array.isArray(p["body_names"]) && p["body_names"].length < MAX_SPLIT_PIECES && p["body_names"].every(isName))) return bad("/body_names", "a list of names for the new bodies, in the order of the pieces");
  return null;
}

/** A face or construction plane a split names, and the pointer to it. */
export interface SplitRef {
  readonly path: string;
  readonly kind: "face" | "plane";
  readonly ref: EntityRef;
}

/** Every face and construction plane a split's params name. */
export function splitRefList(p: Readonly<Record<string, unknown>>): SplitRef[] {
  const out: SplitRef[] = [];
  const plane = (path: string, v: unknown) => {
    const read = parseSplitPlane(v);
    if (read && "plane" in read) out.push({ path, kind: "plane", ref: read.plane });
    if (read && "face" in read) out.push({ path: `${path}/face`, kind: "face", ref: read.face });
  };
  if (p["plane"] !== undefined) plane("/plane", p["plane"]);
  if (Array.isArray(p["trim_planes"])) p["trim_planes"].forEach((v, i) => plane(`/trim_planes/${i}`, v));
  const tool = parseFaceRef(p["tool"]);
  if (tool) out.push({ path: "/tool", kind: "face", ref: tool });
  (parseFaceRefs(p["tool_faces"]) ?? []).forEach((ref, i) => out.push({ path: `/tool_faces/${i}`, kind: "face", ref }));
  return out;
}

/** `p` with what stands at `path` (SplitRef.path) replaced by `ref`: a construction plane by its step id, a face as a
 *  reference (`{face}` where a plane stood). */
export function withSplitRef(p: Readonly<Record<string, unknown>>, path: string, ref: EntityRef): Record<string, unknown> {
  const [key, at] = path.split("/").slice(1) as [string, string?];
  const value = ref.role === PLANE_ROLE ? ref.step : key === "tool" || key === "tool_faces" ? ref : { face: ref };
  if (!Array.isArray(p[key])) return { ...p, [key]: value };
  return { ...p, [key]: (p[key] as unknown[]).map((v, i) => (i === Number(at) ? value : v)) };
}

// ---- Which piece is which ----

/** A piece as the split recorded it: on which side of each cut it lay (SplitLump.key), its place, its faces' roles, and the
 *  solid.split_piece step whose body it is (`piece`; none: the body split, which keeps its name). `lumps`: in how many
 *  parts it was, when several. */
export interface SplitPiece {
  readonly key: string;
  readonly at: Vec3;
  readonly faces: readonly string[];
  readonly lumps?: number;
  readonly piece?: string;
}

/** Of a piece with more faces than this, only the first are recorded: they tell it from the others all the same. */
const MAX_PIECE_FACES = 200;

const byPlace = (a: SplitLump, b: SplitLump) => b.size - a.size || a.center[0] - b.center[0] || a.center[1] - b.center[1] || a.center[2] - b.center[2];

/** The lumps of a new split as bodies, in upstream's order. A side in more lumps than the body had is a body each, any
 *  other side is one body; the first of each side come first, then the further ones. With `cells` (trim_planes) every
 *  lump is a body, one side after the other. */
export function splitGroups(lumps: readonly SplitLump[], had: number, cells: boolean): number[][] {
  const sides = new Map<string, number[]>();
  lumps.forEach((l, i) => sides.set(l.key, [...(sides.get(l.key) ?? []), i]));
  const first: number[][] = [], further: number[][] = [];
  // `+` sorts before `-`.
  for (const key of [...sides.keys()].sort()) {
    const own = sides.get(key)!.sort((a, b) => byPlace(lumps[a]!, lumps[b]!));
    if (cells) first.push(...own.map((i) => [i]));
    else if (own.length <= had) first.push(own);
    else first.push([own[0]!]), further.push(...own.slice(1).map((i) => [i]));
  }
  return [...first, ...further];
}

/** `groups` with the largest first, the others in the order they had, for the piece that keeps the name of a solid (upstream
 *  #40156 at ca999a7d371d). Of pieces as large as each other, to a millionth, the first in that order stays it. */
export function largestFirst(lumps: readonly SplitLump[], groups: readonly number[][]): number[][] {
  const sizes = groups.map((g) => g.reduce((sum, i) => sum + lumps[i]!.size, 0)), most = Math.max(...sizes);
  const at = sizes.findIndex((s) => s >= most * (1 - 1e-6));
  return at > 0 ? [groups[at]!, ...groups.slice(0, at), ...groups.slice(at + 1)] : [...groups];
}

/** What a split records of the piece made of the lumps `group`. */
export function splitPiece(lumps: readonly SplitLump[], group: readonly number[]): SplitPiece {
  const own = group.map((i) => lumps[i]!), main = [...own].sort(byPlace)[0]!;
  const round = (x: number) => Math.round(x * 1e6) / 1e6 || 0;
  return { key: main.key, at: [round(main.center[0]), round(main.center[1]), round(main.center[2])], faces: [...new Set(own.flatMap((l) => l.faceRoles))].slice(0, MAX_PIECE_FACES), ...(group.length > 1 ? { lumps: group.length } : {}) };
}

/** The pieces a split recorded (`decided.pieces`); null when it recorded none that read. */
export function recordedPieces(decided: Readonly<Record<string, unknown>> | undefined): SplitPiece[] | null {
  const v = decided?.["pieces"];
  if (!Array.isArray(v) || !v.length) return null;
  const ok = v.every((x: unknown) => {
    if (x === null || typeof x !== "object") return false;
    const o = x as Record<string, unknown>;
    return typeof o["key"] === "string" && isPoint(o["at"]) && Array.isArray(o["faces"]) && o["faces"].every((f) => typeof f === "string") && (o["piece"] === undefined || typeof o["piece"] === "string");
  });
  return ok ? (v as SplitPiece[]) : null;
}

/** Whether a plane that faced `was` when the split recorded its pieces (`decided.facing`, a unit normal per cut) faces the
 *  opposite way now, a construction plane reversed since: its sides keep the names they had. */
export function turnedRound(was: unknown, now: Vec3): boolean {
  return isPoint(was) && was[0] * now[0] + was[1] * now[1] + was[2] * now[2] < -1 + 1e-9;
}

const apart = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The share of the faces two pieces have of which both have. */
function sharedFaces(a: readonly string[], b: readonly string[]): number {
  const have = new Set(b), all = new Set([...a, ...b]);
  return all.size ? [...new Set(a)].filter((r) => have.has(r)).length / all.size : 0;
}

/** Pairs each of `a` with one of `b`, the pair that is most alike first (`likeness`: larger is more alike, compared number
 *  by number; null: never a pair). Each is in one pair at most. */
function pairs(a: number, b: number, likeness: (i: number, j: number) => readonly number[] | null): Map<number, number> {
  const all: { i: number; j: number; like: readonly number[] }[] = [];
  for (let i = 0; i < a; i++) for (let j = 0; j < b; j++) {
    const like = likeness(i, j);
    if (like) all.push({ i, j, like });
  }
  all.sort((x, y) => {
    for (const [k, v] of x.like.entries()) if (Math.abs(v - y.like[k]!) > 1e-9) return y.like[k]! - v;
    return x.i - y.i || x.j - y.j;
  });
  const out = new Map<number, number>(), taken = new Set<number>();
  for (const { i, j } of all) if (!out.has(i) && !taken.has(j)) out.set(i, j), taken.add(j);
  return out;
}

/** The lumps of a split as the pieces it recorded: on the same side of the cuts, the piece whose faces the lump has, then
 *  the nearest one. The one piece of a side has every lump of it. `more`: lumps no recorded piece stands for, which go with
 *  the nearest one. A piece that is no longer there has no lumps. */
export function recordedGroups(lumps: readonly SplitLump[], pieces: readonly SplitPiece[]): { groups: number[][]; more: boolean } {
  const groups: number[][] = pieces.map(() => []);
  let more = false;
  const hit = pairs(lumps.length, pieces.length, (i, j) => (lumps[i]!.key === pieces[j]!.key ? [sharedFaces(lumps[i]!.faceRoles, pieces[j]!.faces), -apart(lumps[i]!.center, pieces[j]!.at)] : null));
  for (const [i, j] of hit) groups[j]!.push(i);
  const stand = pieces.map((_, j) => j).filter((j) => groups[j]!.length);
  lumps.forEach((l, i) => {
    if (hit.has(i) || !stand.length) return;
    const near = (of: readonly number[]) => [...of].sort((x, y) => apart(l.center, pieces[x]!.at) - apart(l.center, pieces[y]!.at))[0];
    const j = near(stand.filter((x) => pieces[x]!.key === l.key)) ?? near(stand)!;
    groups[j]!.push(i);
    more ||= groups[j]!.length > (pieces[j]!.lumps ?? 1);
  });
  return { groups, more };
}

/** The pieces a changed split makes (`now`, the one that keeps the name first), each with the step of the recorded piece it
 *  is (`was`), told by its faces first (the cut may lie elsewhere now, or face the other way): none for the one that keeps the name, null for a piece that is new. With `moved` (keep_name_at was changed)
 *  the name goes to the first of `now`, and the piece that had it takes the step of the one that has it now; else it stays
 *  on the piece that has it. */
export function keptPieces(now: readonly SplitPiece[], was: readonly SplitPiece[], moved: boolean): { readonly made: SplitPiece; readonly piece: string | null | undefined }[] {
  const side = (a: string, b: string) => (a === b ? 2 : a.startsWith(b) || b.startsWith(a) ? 1 : 0);
  const hit = pairs(now.length, was.length, (i, j) => [sharedFaces(now[i]!.faces, was[j]!.faces), side(now[i]!.key, was[j]!.key), -apart(now[i]!.at, was[j]!.at)]);
  const held = [...hit].find(([, j]) => was[j]!.piece === undefined)?.[0];
  const main = moved || held === undefined ? 0 : held;
  const stepOf = (i: number) => (hit.has(i) ? was[hit.get(i)!]!.piece : undefined);
  const out = now.map((made, i) => ({ made, piece: i === main ? undefined : i === held ? (stepOf(main) ?? null) : (stepOf(i) ?? null) }));
  return [out[main]!, ...out.filter((_, i) => i !== main)];
}

/** What the new pieces of `body` are called: each the name given for it when no body has it, else `body (n)`, with
 *  upstream's `'` after it while another body has that name. */
export function splitNames(body: string, count: number, given: readonly string[], taken: (name: string) => boolean): string[] {
  const names: string[] = [];
  const held = (n: string) => taken(n) || names.includes(n);
  for (let k = 0; k < count; k++) {
    const asked = given[k]?.trim();
    let name = asked && !held(asked) ? asked : suffixedName(body, ` (${k + 1})`);
    while (held(name)) name = suffixedName(name, "'");
    names.push(name);
  }
  return names;
}
