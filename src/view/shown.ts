// What one picture shows differently from the design (`isolate`, `hide` and `opacity` of `screenshot`; upstream
// crates/engine/src/view.rs `picture_shown` and crates/engine/src/cmd/browser.rs `isolate_bodies`, `visibility` and
// `opacity` at 0b976da3bc2406ccde5b057f049805e1a13a8ab6, behaviour re-implemented from reading, see ATTRIBUTION.md): a
// scene derived from the design's, which the tab and the software renderer draw, label and pick alike. The design, what
// the user sees and the user's hidden bodies stay as they are.
//
// Where NuoCAD differs: a body's own name means it at every place its component stands in, as the user's Hide and a
// picture's labels do (upstream: its first place alone); one place is named by its world name, "Block (Bracket:2)", or
// by its occurrence path. `hide` takes bodies and paths only, not sketches, planes or the origin.

import type { Vec3 } from "../kernel/types.js";
import { ViewRefused, type BodyTargets, type PictureShown } from "../mcp/view.js";
import { furtherNames } from "../ops/worldBodies.js";
import { clip } from "../ops/errors.js";
import type { BodyView } from "../runtime/protocol.js";
import { pictureSection } from "./pictureSection.js";
import { meshBox } from "./planes.js";
import type { Bounds, ViewScene } from "./scene.js";
import { sketchNames } from "./sketchNames.js";

/** A body where it is drawn: one of its component's places. */
interface Drawn {
  readonly view: BodyView;
  /** Its name there: the body's own at the first place. */
  readonly world: string;
  /** The occurrence paths it stands in, from the design down to its own (pathKey). */
  readonly in: readonly string[];
}

const pathKey = (path: readonly string[]) => JSON.stringify(path);

function drawnBodies(snap: NonNullable<ViewScene["snapshot"]>): Drawn[] {
  const instances = snap.state.instances ?? {};
  const label = new Map((snap.state.occurrences ?? []).map((o) => [o.id, o.name]));
  const component = new Map(snap.bodies.map((b) => [b.name, b.component]));
  const placesOf = (name: string) => instances[component.get(name) ?? ""] ?? [];
  const names = furtherNames([...component.keys()].map((n) => [n, placesOf(n).map((i) => i.path.map((id) => label.get(id) ?? id).join("/"))]));
  return snap.bodies.map((view) => {
    const k = view.placement ?? 0;
    const path = placesOf(view.name)[k]?.path ?? [];
    return { view, world: k === 0 ? view.name : (names.get(view.name)?.[k - 1] ?? view.name), in: path.map((_, i) => pathKey(path.slice(0, i + 1))) };
  });
}

/** Whether a drawn body is one of `t`: by its name, or standing at a path or in something placed there. */
function among(t: BodyTargets): (d: Drawn) => boolean {
  const names = new Set(t.names), paths = new Set(t.paths.map(pathKey));
  return (d) => names.has(d.view.name) || names.has(d.world) || d.in.some((p) => paths.has(p));
}

/** How much of a body that stands beside what a picture isolates is left where the others are drawn see-through. */
const BESIDE = 0.18;

/** What `paint` makes of each body drawn: a look in place of the design's, null where it says nothing of it. */
function paintOf(shown: PictureShown, all: readonly Drawn[], names: ReadonlySet<string>, lenient: boolean): (d: Drawn) => BodyView["looks"] | null {
  const whole = new Map<string, string>(), faces = new Map<string, Map<number, string>>();
  for (const [i, e] of (shown.paint ?? []).entries()) {
    const wrong = [...(e.bodies ?? []), ...(e.faces ?? []).map((f) => f.body)].find((n) => !names.has(n));
    if (wrong !== undefined && !lenient) throw new ViewRefused("UnresolvedReference", `\`paint\`: entry ${i} names no body of the design: \`${clip(wrong)}\``, `name a body of the design: ${[...new Set(all.map((d) => d.world))].slice(0, 20).join(", ") || "it has none"}`);
    for (const b of e.bodies ?? []) whole.set(b, e.color), faces.delete(b);
    for (const f of e.faces ?? []) (faces.get(f.body) ?? faces.set(f.body, new Map()).get(f.body)!).set(f.index, e.color);
  }
  const look = (color: string) => ({ color, opacity: 1 }) as NonNullable<NonNullable<BodyView["looks"]>["body"]>;
  return (d) => {
    const body = whole.get(d.world) ?? whole.get(d.view.name), own = faces.get(d.world);
    if (body === undefined && !own) return null;
    // A painted face stands out from the design's own colours, which stay on the others.
    return { body: body !== undefined ? look(body) : (d.view.looks?.body ?? null), faces: [...(body === undefined ? (d.view.looks?.faces ?? []).filter(([k]) => !own!.has(k)) : []), ...[...(own ?? [])].map(([k, c]) => [k, look(c)] as const)], given: true };
  };
}

type Rows = readonly { readonly id: string; readonly name: string }[];
/** The ids a picture's `reference` names among `rows`; one that names nothing is refused. */
function picked(key: string, asked: boolean | readonly string[], rows: Rows, lenient: boolean): ReadonlySet<string> {
  if (typeof asked === "boolean") return new Set(asked ? rows.map((r) => r.id) : []);
  const out = new Set<string>();
  for (const a of asked) {
    const hit = rows.filter((r) => r.id === a || r.name === a);
    if (!hit.length && !lenient) throw new ViewRefused("UnresolvedReference", `\`reference.${key}\`: nothing is called \`${clip(a)}\``, rows.length ? `name one by step id or name: ${rows.slice(0, 20).map((r) => `${r.name} (${r.id})`).join(", ")}` : `the design has no ${key}`);
    for (const r of hit) out.add(r.id);
  }
  return out;
}

function drawnReference(s: ViewScene, shown: PictureShown, lenient: boolean): { readonly sketches?: ReadonlySet<string> } {
  const asked = shown.reference?.sketches ?? (shown.all ? true : undefined);
  if (asked === undefined) return {};
  const label = s.snapshot ? sketchNames(s.snapshot) : new Map<string, string>();
  const rows = (s.snapshot?.sketches ?? []).map((k) => ({ id: k.stepId, name: label.get(k.stepId) ?? k.stepId }));
  return { sketches: picked("sketches", asked, rows, lenient) };
}

/** The construction geometry a picture leaves out, in place of what the user hid. */
function hiddenReference(s: ViewScene, shown: PictureShown, lenient: boolean): { readonly hiddenPlanes?: ReadonlySet<string> } {
  if (!shown.reference && !shown.all) return {};
  const hidden = new Set<string>();
  for (const k of ["planes", "axes", "points"] as const) {
    const rows: Rows = s.snapshot?.[k] ?? [], asked = shown.reference?.[k] ?? (shown.all ? true : undefined);
    const on = asked === undefined ? new Set(rows.filter((r) => !s.hiddenPlanes?.has(r.id)).map((r) => r.id)) : picked(k, asked, rows, lenient);
    for (const r of rows) if (!on.has(r.id)) hidden.add(r.id);
  }
  return { hiddenPlanes: hidden };
}

/** `s` as one picture shows it: `isolate` first, then `hide`, then each `opacity`. A name or path that names nothing is
 *  refused; with `lenient` it is passed over (a pick in a picture of a design that changed since). */
export function pictureScene(s: ViewScene, shown: PictureShown | undefined, lenient = false): ViewScene {
  if (!shown || !s.snapshot) return s;
  // The planes that cut this picture alone, in place of the section on show.
  if (shown.section !== undefined) {
    s = { ...s, cut: pictureSection(s, shown.section, lenient) };
    if (Object.keys(shown).every((k) => k === "section")) return s;
  }
  const snap = s.snapshot!;
  const all = drawnBodies(snap);
  const names = new Set(all.flatMap((d) => [d.view.name, d.world]));
  const places = new Set(Object.values(snap.state.instances ?? {}).flatMap((list) => list.map((i) => pathKey(i.path))));
  const check = (key: string, t: BodyTargets): void => {
    if (lenient) return;
    const name = t.names.find((n) => !names.has(n));
    if (name !== undefined) {
      const known = [...new Set(all.map((d) => d.world))];
      throw new ViewRefused("UnresolvedReference", `\`${key}\`: no body \`${clip(name)}\``, `name a body of the design: ${known.length ? `${known.slice(0, 20).join(", ")}${known.length > 20 ? `, and ${known.length - 20} more` : ""}` : "it has none"}`);
    }
    const path = t.paths.find((p) => !places.has(pathKey(p)));
    if (path) throw new ViewRefused("UnresolvedReference", `\`${key}\`: no occurrence at path ${clip(JSON.stringify(path))}`, "a path lists occurrence ids from the design down, as get_state's `instances` gives them");
  };
  if (shown.isolate) check("isolate", shown.isolate);
  if (shown.hide) check("hide", shown.hide);
  for (const o of shown.opacity ?? []) check("opacity", { names: o.bodies, paths: o.paths });

  // Isolating shows what it names, what the user hid too, and nothing else. When all a picture isolated is gone or
  // renamed since, the design is picked in as it is.
  const only = shown.isolate && among(shown.isolate), hide = shown.hide ? among(shown.hide) : () => false;
  const there = (t: BodyTargets) => t.names.some((n) => names.has(n)) || t.paths.some((p) => places.has(pathKey(p)));
  const isolated = only && (!lenient || there(shown.isolate!)) ? only : undefined;
  // The percentage each name and each path was given last.
  const byName = new Map<string, { readonly at: number; readonly percent: number }>(), byPath = new Map<string, number>();
  (shown.opacity ?? []).forEach((o, at) => {
    for (const n of o.bodies) byName.set(n, { at, percent: o.percent });
    for (const p of o.paths) byPath.set(pathKey(p), o.percent);
  });
  /** What is left of `d`'s opacity: its own percentage, the last given, times those of the places it stands in. */
  const opacityOf = (d: Drawn): number => {
    const own = [byName.get(d.view.name), byName.get(d.world)].reduce((a, b) => (b && (!a || b.at > a.at) ? b : a), undefined);
    return d.in.reduce((a, p) => a * ((byPath.get(p) ?? 100) / 100), (own?.percent ?? 100) / 100);
  };
  const faded = new Map<BodyView, number>(), wire = new Set<BodyView>(), painted = new Map<BodyView, BodyView>();
  const looks = paintOf(shown, all, names, lenient);
  const bodies: BodyView[] = [];
  for (const d of all) {
    const beside = isolated !== undefined && !isolated(d);
    if (beside && (!shown.rest || shown.rest === "hidden" || (s.hiddenBodies.has(d.view.name) && !shown.all))) continue;
    if (!isolated && !shown.all && s.hiddenBodies.has(d.view.name)) continue;
    if (hide(d)) continue;
    const opacity = opacityOf(d) * (beside && shown.rest === "transparent" ? BESIDE : 1);
    if (opacity === 0) continue;
    const look = looks(d), view = look ? { ...d.view, looks: look } : d.view;
    painted.set(d.view, view);
    if (opacity < 1) faded.set(view, opacity);
    if (beside && shown.rest === "wireframe") wire.add(view);
    bodies.push(view);
  }
  const kept = new Set(painted.keys()), drawn = new Set(bodies.map((b) => b.name));
  const gone = [...new Set(all.map((d) => d.view.name))].filter((n) => !drawn.has(n));
  // The user's hidden bodies stay that in a picture that says nothing of them.
  const hides = new Set(all.filter(hide).map((d) => d.view.name));
  const users = (n: string) => !isolated && s.hiddenBodies.has(n) && !hides.has(n);
  return { ...s, snapshot: { ...snap, bodies }, hiddenBodies: new Set(gone), picture: { leftOut: new Set(gone.filter((n) => !users(n))), without: new Set(snap.bodies.filter((b) => !kept.has(b))), isolated: !!isolated, faded, ...(wire.size ? { wire } : {}), ...(shown.style ? { style: shown.style } : {}), ...drawnReference(s, shown, lenient), ...(shown.paint ? { marks: shown.paint.flatMap((e) => (e.lines?.length || e.points?.length ? [{ color: e.color, lines: e.lines ?? [], points: e.points ?? [] }] : [])) } : {}) }, ...hiddenReference(s, shown, lenient) };
}

/** What a view that is fitted for a picture frames: the bodies it shows, each where it stands, when it isolates or hides
 *  some, else all that is drawn (`all`). `s` is the picture's scene and `meshes` the design's, which no section has cut.
 *  A picture left without a body frames what the design would. (Upstream view.rs `picture_fit`, #39831 at
 *  ca999a7d371d.) */
export function pictureBounds(s: ViewScene, shown: PictureShown | undefined, meshes: ViewScene["meshes"], all: Bounds | null): Bounds | null {
  if (!shown?.isolate && !shown?.hide) return all;
  const boxes = (s.snapshot?.bodies ?? []).flatMap((b) => {
    const mesh = meshes.get(b.meshId), box = mesh && meshBox(mesh);
    return box ? [box] : [];
  });
  if (!boxes.length) return all;
  const side = (pick: (...n: number[]) => number, k: "min" | "max"): Vec3 => [0, 1, 2].map((i) => boxes.map((b) => b[k][i]!).reduce((a, b) => pick(a, b))) as unknown as Vec3;
  return { min: side(Math.min, "min"), max: side(Math.max, "max") };
}
