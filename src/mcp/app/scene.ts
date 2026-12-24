// The design as the live 3D view draws it (docs/plans/2026-12-18-agent-views.md, step V11): what the app-only tool
// `design_scene` answers and the MCP App viewer (src/mcp/app/viewer/) reads. Plain JSON: the meshes' arrays travel as
// base64 of their little-endian bytes, so a body of 20 000 triangles is some 400 kB rather than megabytes of numbers.
// Shared by the server side (src/view/scenePayload.ts builds it) and the viewer (which decodes it); no DOM, no SDK.

import type { Vec3 } from "../../kernel/types.js";
import { POSITIONAL_ROLE } from "../../ops/roles.js";
import { followFrom, followRef, makersAt, roleGiven, type Built, type EntityKind } from "../../view/names.js";

/** A stable reference as the commands take it: `{step, role}` (or `{step, index}`), null where the step names none. */
export type SceneRef = { readonly step: string; readonly role?: string; readonly index?: number } | null;

/** What a face, an edge or a corner is named: its ref and the app's label ("Plate · face 3"). */
export interface SceneName {
  readonly ref: SceneRef;
  readonly label: string;
  /** The step gave another the same role, on another body it changed too (a hole's wall and the pin that cut it, moved
   *  together), and a command takes the ref for that one. */
  readonly shared?: true;
}

/** The ref of `e` as a command takes it: by its role, or by its number where it has none. The scene's refs hold both, so
 *  that a ref of either form finds its entity (resolveInScene); a command refuses the two together (sketchplane.ts
 *  parseFaceRef). Null for what no command can name: it has no ref, or a role by its place in a list, as a pipe's seam
 *  (cadops.ts numberedRole), or one that a command takes for another's (its number is no way out: a command that is given
 *  one goes by the role it stands for). */
export const commandRef = ({ ref: r, shared }: Pick<SceneName, "ref" | "shared">): SceneRef => (r?.role === undefined ? r : shared || POSITIONAL_ROLE.test(r.role) ? null : { step: r.step, role: r.role });

/** Where a body or a sketch stands. */
export interface ScenePlace {
  readonly component?: string;
  /** Which place of its component that is: the occurrence ids from the design down, as a command takes them (`path`). */
  readonly path?: readonly string[];
  /** What the place is called ("Bracket:2"), where the component stands in several; its labels say it too. */
  readonly place?: string;
}

/** One body: its mesh by id, its look, and what each face, edge and corner is, as a pick names it. */
export interface SceneBody extends ScenePlace {
  readonly name: string;
  readonly step: string;
  /** The step that made it: which body it is, whatever it is called (BodyView.maker). */
  readonly maker: string;
  readonly meshId: string;
  /** Its colour (`#rrggbb`) and opacity: its look, else the viewport's body colour. */
  readonly color: string;
  readonly opacity: number;
  /** Faces with a look of their own: [face index, colour, opacity]. */
  readonly faceLooks?: readonly (readonly [number, string, number])[];
  /** Hidden by the user in the open app: drawn only when the viewer shows it again. */
  readonly hidden: boolean;
  /** A further place of its component (step A1), from 1; absent for the first. */
  readonly placement?: number;
  /** A mesh body: its faces name nothing a command takes. */
  readonly mesh?: true;
  /** Per face, edge and corner of the display mesh. */
  readonly faces: readonly SceneName[];
  readonly edges: readonly SceneName[];
  readonly vertices: readonly (SceneName & { readonly point: Vec3 })[];
}

/** A display mesh (kernel DisplayTessellation), its arrays as base64. */
export interface SceneMesh {
  /** Float32 xyz per vertex. */
  readonly positions: string;
  /** Float32 xyz per vertex. */
  readonly normals: string;
  /** Uint32, three per triangle. */
  readonly indices: string;
  /** Per face: [start, count] in `indices`. */
  readonly faces: readonly (readonly [number, number])[];
  /** Float32 segment pairs (xyz, xyz) of the edges' polylines. */
  readonly lines: string;
  /** Per edge: [start, count] of points in `lines`. */
  readonly edges: readonly (readonly [number, number])[];
}

/** A sketch as the viewport draws it: its curves as polylines in the world (mm), and its 3D curves. Of a component in
 *  several places it is drawn at one: the active place, else the first. */
export interface SceneSketch extends ScenePlace {
  readonly step: string;
  /** The sketch being edited (drawn in the open sketch's colour). */
  readonly open: boolean;
  /** `by`: the step that drew it, as an undo frees its id for another curve. */
  readonly curves: readonly { readonly id: string; readonly by?: string; readonly construction: boolean; readonly points: readonly Vec3[] }[];
}

/** A construction plane as the viewport draws it: the corners of its rectangle (planes.ts planeQuad). */
export interface ScenePlane {
  readonly id: string;
  readonly name: string;
  readonly quad: readonly [Vec3, Vec3, Vec3, Vec3];
  readonly hidden: boolean;
}

export interface ScenePayload {
  readonly units: "mm";
  /** Which design it is (Snapshot.design): another after Open or New Design, though its steps may have the same ids. */
  readonly design?: string;
  /** The box of what is drawn, the sketches' curves too; null while there is nothing, as in a design whose one sketch is
   *  empty. */
  readonly bounds: { readonly min: Vec3; readonly max: Vec3 } | null;
  readonly bodies: readonly SceneBody[];
  /** The component each occurrence in the bodies' and sketches' paths is placed in: whether one went into another, or its place went. */
  readonly placedIn?: Readonly<Record<string, string>>;
  readonly meshes: Readonly<Record<string, SceneMesh>>;
  readonly sketches: readonly SceneSketch[];
  /** The sketches a feature used up, which the viewport does not show: drawn only as the agent's mark on one. */
  readonly usedSketches: readonly SceneSketch[];
  readonly planes: readonly ScenePlane[];
  /** What is left out, since it does not fit in one answer (scenePayload.ts MAX_SCENE_CHARS): bodies by their names, and
   *  sketches as `sketch <step id>`. */
  readonly omitted?: readonly string[];
  /** What each step built and from what (Snapshot.built), so an older ref finds its face, edge or corner as it is now. */
  readonly built: Built;
}

/** What the agent lit (view.highlight; a body and a plane held by their steps, refs.ts heldRefs), each ref resolved as the
 *  app's marks draw it (AgentMarks.tsx): a body's or a face's faces tinted, an edge rimmed, a corner a dot, a sketch's
 *  curves, a plane's outline; and the agent's note. */
export interface SceneMarks {
  readonly refs: readonly unknown[];
  readonly note: string | null;
  readonly found: readonly SceneFound[];
}

export type SceneFound =
  | { readonly kind: "body"; readonly body: string }
  | { readonly kind: "face" | "edge" | "vertex"; readonly body: string; readonly index: number }
  | { readonly kind: "sketch"; readonly step: string }
  | { readonly kind: "cplane"; readonly step: string };

/** The answer of `design_scene`. */
export interface SceneAnswer {
  /** Changes whenever what is drawn changes (the revision, the meshes, what the user hid): a viewer that sends it back
   *  as `since` is answered without the scene while it holds. */
  readonly key: string;
  readonly revision: number;
  /** The scene, or null when `since` was the key. */
  readonly scene: ScenePayload | null;
  /** What the agent lit now, null when nothing is: sent every time (it is small), so a highlight shows at once. */
  readonly marks: SceneMarks | null;
  /** Where the design lives: the open NuoCAD tab or window, or a runtime no one else sees. */
  readonly where: "tab" | "headless";
  /** Whether the design has changes no file holds: they are gone when the session (or the tab) ends. Absent where the
   *  server cannot say. */
  readonly unsaved?: boolean;
  /** The tab plays a replay: the scene is a step on the way, its revision an earlier one, and the design is as it was. */
  readonly replaying?: true;
}

/** An entity the user picked in the view: as the app's selection names it, with the ref a command takes. `path`: the place
 *  it was picked at (ScenePlace.path), where its component stands in several: the ref is the same in each. */
export type Picked =
  | { readonly kind: "body"; readonly body: string; readonly label: string; readonly path?: readonly string[] }
  | ({ readonly kind: "face" | "edge" | "vertex"; readonly body: string; readonly index: number; readonly path?: readonly string[] } & SceneName)
  | { readonly kind: "sketch_curve"; readonly sketch: string; readonly id: string; readonly label: string; readonly path?: readonly string[] };

/** What `p` is, to tell two picks apart. */
export const pickedKey = (p: Picked): string => JSON.stringify(p.kind === "body" ? [p.kind, p.body, p.path] : p.kind === "sketch_curve" ? [p.kind, p.sketch, p.id, p.path] : [p.kind, p.body, p.index, p.path]);

const samePath = (a: readonly string[] = [], b: readonly string[] = []): boolean => a.length === b.length && a.every((id, i) => id === b[i]);

/** Whether `p` was picked on `b`: on that body, in that place. */
export const pickedOn = (p: { readonly body: string; readonly path?: readonly string[] }, b: SceneBody): boolean => b.name === p.body && (p.path === undefined || samePath(b.path, p.path));

/** What a pick says of where `x` stands: nothing where its component stands in one place. */
const standing = (x: ScenePlace): { readonly path?: readonly string[] } => (x.place !== undefined ? { path: x.path! } : {});
/** `label` with what the place of `x` is called, where there are several. */
export const placeLabel = (label: string, x: ScenePlace): string => label + (x.place !== undefined ? ` (${x.place})` : "");

/** The pick of the body `b` where it stands. */
export const pickBody = (b: SceneBody): Picked => ({ kind: "body", body: b.name, label: placeLabel(b.name, b), ...standing(b) });

/** The pick of the curve `id` of the sketch `k` where it is drawn. */
export const pickCurve = (k: SceneSketch, id: string): Picked => ({ kind: "sketch_curve", sketch: k.step, id, label: placeLabel(`sketch ${k.step} · ${id}`, k), ...standing(k) });

const partsOf = (b: SceneBody, kind: EntityKind): SceneBody["faces"] => (kind === "face" ? b.faces : kind === "edge" ? b.edges : b.vertices);

/** The pick of a face, an edge or a corner of the body `b` where it stands. */
export function pickPart(b: SceneBody, kind: EntityKind, index: number): Picked {
  const e = partsOf(b, kind)[index];
  return { kind, body: b.name, index, label: e?.label ?? `${pickBody(b).label} · ${kind} ${index + 1}`, ref: e?.ref ?? null, ...(e?.shared ? { shared: true as const } : {}), ...standing(b) };
}

/** A pick as the view holds it: what was clicked and the design it was clicked in. It is always followed from there, as a
 *  highlight is from the reference the agent gave. Followed from change to change, it would take in what a join made one
 *  with it, and keep that once the join is undone. `now`: what it is in the design as it stands. */
export interface HeldPick {
  readonly pick: Picked;
  readonly from: ScenePayload;
  readonly now: readonly Picked[];
}

/** What `held` picks in the design as it stands, each entity once: two picks may have become one. */
export const picksOf = (held: readonly HeldPick[]): Picked[] => [...new Map(held.flatMap((h) => h.now).map((p) => [pickedKey(p), p])).values()];

/** `p`, clicked in the design `scene`. */
export const holdPick = (p: Picked, scene: ScenePayload): HeldPick => ({ pick: p, from: scene, now: [p] });

/** The picks in the design `after` a change: one that names nothing there goes, and all of them in another design, whose
 *  steps may have the same ids. */
export function followPicks(held: readonly HeldPick[], after: ScenePayload): HeldPick[] {
  return held.flatMap((h) => {
    const now = h.from.design === after.design ? repick(h.pick, h.from, after) : [];
    return now.length ? [{ ...h, now }] : [];
  });
}

/** Adds `p`, clicked in `scene`, to the picks, or takes it out when it is one. Of a pick that a cut left in pieces, the
 *  other pieces stay, each held by itself from then on. */
export function togglePick(held: readonly HeldPick[], p: Picked, scene: ScenePayload): HeldPick[] {
  const key = pickedKey(p), is = (x: Picked) => pickedKey(x) === key;
  if (!held.some((h) => h.now.some(is))) return [...held, holdPick(p, scene)];
  return held.flatMap((h) => (h.now.some(is) ? h.now.filter((x) => !is(x)).map((x) => holdPick(x, scene)) : [h]));
}

/** Of `places`, where a body stands or a sketch is drawn in `after`, the one that is the place `was` in `before`: the same
 *  path; else, when an occurrence on the path went into another component or the body did, the only one that may be it.
 *  None when that place is gone: the other copies of an assembly have the same occurrences in them, and so paths that end
 *  alike. */
function placeOf<T extends ScenePlace>(was: ScenePlace, places: readonly T[], before: ScenePayload, after: ScenePayload): T | undefined {
  const same = places.find((b) => samePath(b.path, was.path));
  if (same) return same;
  const path = was.path ?? [];
  // An occurrence that goes into another component takes along what is in it: from the last such on, the path is as it was.
  let from = path.length - 1;
  while (from >= 0 && [undefined, before.placedIn?.[path[from]!]].includes(after.placedIn?.[path[from]!])) from--;
  const kept = from < 0 ? null : path.slice(from);
  const moved = places.filter((b) => b.component !== was.component || (kept !== null && samePath(b.path?.slice(-kept.length), kept)));
  return moved.length === 1 ? moved[0] : undefined;
}

/** Where the body `b` of `before` stands in `after`, by the step that made it: in the same place, when its component
 *  stands in several. */
export const bodyIn = (b: SceneBody, before: ScenePayload, after: ScenePayload): SceneBody | undefined => placeOf(b, after.bodies.filter((x) => x.maker === b.maker), before, after);

/** The pick `p`, made on the design `before`, in the same design `after` a change, with its index, label and ref as they
 *  are there: none when nothing there is it, and every piece of a face that a change cut apart, as a highlight has it,
 *  since nothing says which of them the user meant. None either when an earlier step was edited and nothing says any more
 *  which piece of a face it was (names.ts followName). A change numbers a body's faces anew, so the old index may name
 *  another face now: the entity is followed by its name, on whichever body took it in and back through an undo
 *  (names.ts). A body is known by the step that made it, whatever it is called, in the place it was picked at, and a
 *  sketch's curve by the step that drew it, as an undo frees its id for another: it goes when its sketch is drawn at
 *  another place of its component. */
export function repick(p: Picked, before: ScenePayload, after: ScenePayload): Picked[] {
  if (p.kind === "sketch_curve") {
    const sketch = (s: ScenePayload) => s.sketches.find((k) => k.step === p.sketch), curve = (k: SceneSketch | undefined) => k?.curves.find((c) => c.id === p.id);
    const from = sketch(before), to = sketch(after), was = curve(from), now = curve(to);
    return was && now && was.by === now.by && placeOf(from!, [to!], before, after) ? [pickCurve(to!, p.id)] : [];
  }
  // The mesh's id and its points: each runtime counts its ids from 1, so the id alone may be another design's mesh.
  const sameMesh = (a: SceneBody, b: SceneBody) => a.meshId === b.meshId && before.meshes[a.meshId]?.positions === after.meshes[b.meshId]?.positions;
  const was = before.bodies.find((b) => pickedOn(p, b));
  if (!was) return [];
  const now = bodyIn(was, before, after);
  if (p.kind === "body") return now ? [pickBody(now)] : [];
  const { kind, ref } = p;
  if (now && sameMesh(was, now)) return partsOf(now, kind)[p.index] ? [pickPart(now, kind, p.index)] : [];
  // An index is a place in the old numbers: only a role names the entity on another mesh.
  const is = ref?.role !== undefined ? followFrom(was, ref, kind, before.built, after.bodies, after.built) : null;
  if (!is) return [];
  return [...new Set(after.bodies.map((b) => b.maker))].flatMap((maker) => {
    const b = placeOf(was, after.bodies.filter((x) => x.maker === maker), before, after);
    return b ? partsOf(b, kind).flatMap((e, index) => (e.ref !== null && is(b, e.ref, kind) ? [pickPart(b, kind, index)] : [])) : [];
  });
}

/** What `ref` (as view.fit takes it) names in the scene: refs.ts resolveRef on the scene's own data, so it finds what the
 *  view draws alone (no sketch a feature used up). `steps`: the design's, whose topology says which roles each gave; the
 *  scene does not hold them, so the view leaves out what the reply of show_design calls missing. */
export function resolveInScene(ref: unknown, s: ScenePayload, steps: Parameters<typeof roleGiven>[2] = [], only?: EntityKind): SceneFound[] {
  const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  /** The construction planes `name` is the step id of, else those called it (each component names its own). */
  const planesNamed = (name: string): SceneFound[] => {
    const own = s.planes.filter((p) => p.id === name);
    return (own.length ? own : s.planes.filter((p) => p.name === name)).map((p) => ({ kind: "cplane", step: p.id }));
  };
  if (typeof ref === "string") {
    if (s.bodies.some((b) => b.name === ref)) return [{ kind: "body", body: ref }];
    return s.sketches.some((k) => k.step === ref) ? [{ kind: "sketch", step: ref }] : planesNamed(ref);
  }
  if (!obj(ref)) return [];
  if (typeof ref["body"] === "string" && Object.keys(ref).length === 1) return resolveInScene(ref["body"], s).filter((f) => f.kind === "body");
  if (typeof ref["sketch"] === "string") return s.sketches.some((k) => k.step === ref["sketch"]) ? [{ kind: "sketch", step: ref["sketch"] }] : [];
  if (typeof ref["plane"] === "string" && Object.keys(ref).length === 1) return planesNamed(ref["plane"]);
  for (const kind of ["face", "edge", "vertex"] as const) if (obj(ref[kind])) return resolveInScene(ref[kind], s, steps, kind).filter((f) => f.kind === kind);
  if (typeof ref["step"] !== "string") return [];
  // The ref of a construction plane (src/log/document.ts PLANE_ROLE), as the app's selection gives it.
  if (ref["role"] === "plane") return s.planes.filter((p) => p.id === ref["step"]).map((p) => ({ kind: "cplane" as const, step: p.id }));
  const scan = (bodies: readonly SceneBody[], is: (r: NonNullable<SceneRef>, b: SceneBody, kind: EntityKind) => boolean): SceneFound[] =>
    bodies.filter((b) => b.placement === undefined).flatMap((b) => ([["face", b.faces], ["edge", b.edges], ["vertex", b.vertices]] as const).flatMap(([kind, list]) => list.flatMap((e, index) => ((only === undefined || kind === only) && e.ref !== null && is(e.ref, b, kind) ? [{ kind, body: b.name, index }] : []))));
  const same = (r: NonNullable<SceneRef>) => r.step === ref["step"] && (ref["role"] !== undefined ? r.role === ref["role"] : ref["index"] !== undefined && r.index === ref["index"]);
  const exact = scan(s.bodies, same);
  // Of a step that changed several bodies, the reference may be of any: each is looked for.
  if ((exact.length && makersAt(ref["step"], s.built).length <= 1) || typeof ref["role"] !== "string") return exact;
  if (!roleGiven(ref["step"], ref["role"], steps)) return [];
  const is = followRef({ step: ref["step"], role: ref["role"] }, s.bodies, s.built);
  return is ? scan(s.bodies, (r, b, kind) => same(r) || is(b, r, kind)) : exact;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** A typed array's bytes as base64 (no Buffer: the tab and Node both run it). */
export function arrayToBase64(a: Float32Array | Uint32Array): string {
  const b = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const parts: string[] = [];
  let out = "";
  let i = 0;
  for (; i + 2 < b.length; i += 3) {
    const n = (b[i]! << 16) | (b[i + 1]! << 8) | b[i + 2]!;
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!;
    if (out.length >= 65536) (parts.push(out), (out = ""));
  }
  if (i < b.length) {
    const n = (b[i]! << 16) | ((b[i + 1] ?? 0) << 8);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + (i + 1 < b.length ? B64[(n >> 6) & 63]! : "=") + "=";
  }
  parts.push(out);
  return parts.join("");
}

const LOOKUP = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i;
  return t;
})();

/** The bytes base64 holds (arrayToBase64's inverse). */
export function base64ToBytes(s: string): Uint8Array {
  const clean = s.replace(/[^A-Za-z0-9+/]/g, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i + 1 < clean.length; i += 4) {
    const a = LOOKUP[clean.charCodeAt(i)]!, b = LOOKUP[clean.charCodeAt(i + 1)]!;
    const c = i + 2 < clean.length ? LOOKUP[clean.charCodeAt(i + 2)]! : 0, d = i + 3 < clean.length ? LOOKUP[clean.charCodeAt(i + 3)]! : 0;
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    out[o++] = (n >> 16) & 255;
    if (i + 2 < clean.length) out[o++] = (n >> 8) & 255;
    if (i + 3 < clean.length) out[o++] = n & 255;
  }
  return out.subarray(0, o);
}

export const float32Of = (s: string): Float32Array => {
  const b = base64ToBytes(s);
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
};
export const uint32Of = (s: string): Uint32Array => {
  const b = base64ToBytes(s);
  return new Uint32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
};
