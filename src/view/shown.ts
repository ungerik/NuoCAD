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

/** `s` as one picture shows it: `isolate` first, then `hide`, then each `opacity`. A name or path that names nothing is
 *  refused; with `lenient` it is passed over (a pick in a picture of a design that changed since). */
export function pictureScene(s: ViewScene, shown: PictureShown | undefined, lenient = false): ViewScene {
  if (!shown || !s.snapshot) return s;
  // The planes that cut this picture alone, in place of the section on show.
  if (shown.section !== undefined) {
    s = { ...s, cut: pictureSection(s, shown.section, lenient) };
    if (!shown.isolate && !shown.hide && !shown.opacity) return s;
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
  const faded = new Map<BodyView, number>();
  const bodies: BodyView[] = [];
  for (const d of all) {
    if (isolated ? !isolated(d) : s.hiddenBodies.has(d.view.name)) continue;
    if (hide(d)) continue;
    const opacity = opacityOf(d);
    if (opacity === 0) continue;
    if (opacity < 1) faded.set(d.view, opacity);
    bodies.push(d.view);
  }
  const kept = new Set(bodies), drawn = new Set(bodies.map((b) => b.name));
  const gone = [...new Set(all.map((d) => d.view.name))].filter((n) => !drawn.has(n));
  // The user's hidden bodies stay that in a picture that says nothing of them.
  const hides = new Set(all.filter(hide).map((d) => d.view.name));
  const users = (n: string) => !isolated && s.hiddenBodies.has(n) && !hides.has(n);
  return { ...s, snapshot: { ...snap, bodies }, hiddenBodies: new Set(gone), picture: { leftOut: new Set(gone.filter((n) => !users(n))), without: new Set(snap.bodies.filter((b) => !kept.has(b))), isolated: !!isolated, faded } };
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
