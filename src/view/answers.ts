// The parts of a view endpoint's answers that do not depend on how the picture was drawn (docs/plans/2026-12-18-agent-
// views.md, V3 and V4): the label table of a picture, picks through a picture's pixels or along rays, and the entities
// a highlight lights. The tab (ui/agent/view.ts) and the headless endpoint (headless.ts) answer through them alike.

import { ViewRefused, type LabelKind, type PickHit, type PickRequest, type PictureEntity, type PictureLabel, type RenderAnswer, type SelectionItem } from "../mcp/view.js";
import { labelledSketches, labelTable, MIN_PIXELS, pixelCandidates, sketchCandidates, type EntityPixels } from "./labels.js";
import { pickRay, pickThrough, shownBodies } from "./pick.js";
import type { Screen } from "./project.js";
import { heldRefs, resolveRef } from "./refs.js";
import type { Bounds, ViewScene } from "./scene.js";
import { sectionedScene } from "./section.js";
import type { Vec3 } from "../kernel/types.js";
import { selectionItem } from "./selection.js";

export interface LabelAnswer {
  readonly labelled: PictureLabel[];
  readonly unlabelled: PictureEntity[];
  readonly more: number;
  readonly hidden: RenderAnswer["hidden"][number][];
}

/** A picture's labels of `kind`: from its id pass (`pixels`; bodies, faces, edges) or its projection (`screen`;
 *  sketch), each written with `write` (false: no room), and the bodies not seen (bodies: covered, or hidden by the
 *  user; other kinds: hidden by the user). */
export function labelAnswer(kind: LabelKind | "none", s: ViewScene, pixels: readonly EntityPixels[] | null, screen: Screen, write: (tag: string, at: readonly [number, number]) => boolean): LabelAnswer {
  if (kind === "none") return { labelled: [], unlabelled: [], more: 0, hidden: [] };
  const candidates = kind === "sketch" ? sketchCandidates(labelledSketches(s), screen) : pixelCandidates(kind, pixels ?? [], s);
  const table = labelTable(candidates, write);
  const seen = new Map((kind === "bodies" ? (pixels ?? []) : []).map((p) => [p.body, p.count]));
  const hidden: LabelAnswer["hidden"] = [];
  for (const b of s.snapshot?.state.bodies ?? []) {
    // What the picture was asked to leave out is no news to who asked (upstream omits it too).
    if (s.picture?.leftOut.has(b.name)) continue;
    if (s.hiddenBodies.has(b.name)) hidden.push({ body: b.name, why: "hidden by the user" });
    else if (kind === "bodies" && (seen.get(b.name) ?? 0) < MIN_PIXELS) hidden.push({ body: b.name, why: cutWhole(s, b.name) ? "cut away by the section" : "covered" });
  }
  return { ...table, hidden };
}

/** Whether the section on show leaves nothing of a body, wherever it stands. */
function cutWhole(s: ViewScene, body: string): boolean {
  const cut = sectionedScene(s), at = cut.snapshot!.bodies.filter((b) => b.name === body);
  return !!cut.section && at.length > 0 && at.every((b) => cut.meshes.get(b.meshId)?.indices.length === 0);
}

/** What each pixel of a picture meets, under the design's section on show. */
export function pickPixels(pixels: readonly (readonly [number, number])[], screen: Screen, whole: ViewScene, bounds: Bounds | null): (PickHit | null)[] {
  const s = sectionedScene(whole);
  return pixels.map(([x, y]) => pickRay(screen.rayAt(x, y), s, bounds, { screen, x, y }));
}

/** What each world ray meets, under the design's section on show. */
export function pickRays(rays: readonly { readonly origin: Vec3; readonly dir: Vec3 }[], whole: ViewScene, bounds: Bounds | null): (PickHit | null)[] {
  const s = sectionedScene(whole);
  return rays.map((r) => pickRay(r, s, bounds));
}

/** Everything each pixel or ray passes, hidden bodies too, as selection.get lists an item (view.pick's `through`), but
 *  nothing the section of the picture picked in, or of the view, cuts away. `whole`: the design; `drawn`: what that picture
 *  or view shows of it. */
export function underPicks(r: PickRequest, screen: Screen | null, whole: ViewScene, drawn: ViewScene, bounds: Bounds | null): { readonly under?: readonly (readonly SelectionItem[])[] } {
  if (!r.through) return {};
  const s = sectionedScene(drawn.cut === undefined ? whole : { ...whole, cut: drawn.cut }), shown = shownBodies(drawn);
  const found = "rays" in r ? r.rays.map((ray) => pickThrough(ray, s, bounds, null, shown)) : r.pixels.map(([x, y]) => pickThrough(screen!.rayAt(x, y), s, bounds, { screen: screen!, x, y }, shown));
  return { under: found.map((items) => items.map((x) => selectionItem(x, s))) };
}

/** The refusal of a pixels pick before the session took a picture (`userView`: the user's view can be picked in). */
export function noPicture(userView = true): ViewRefused {
  return new ViewRefused("Disabled", "there is no picture of yours to pick in yet", `take a screenshot first (source \"model\")${userView ? ", or pick in the user's view with frame \"viewport\"" : ""}`);
}

/** The refs a highlight keeps (those that name something, each as heldRefs holds it), how many entities they name, and those that name nothing;
 *  refused when none names anything. */
export function lightRefs(refs: readonly unknown[], s: ViewScene): { kept: unknown[]; lit: number; missing: unknown[] } {
  const kept: unknown[] = [], missing: unknown[] = [];
  let lit = 0;
  for (const ref of refs) {
    const found = resolveRef(ref, s);
    if (found.length) (kept.push(...heldRefs(ref, found, s)), (lit += found.length));
    else missing.push(ref);
  }
  if (!lit) throw new ViewRefused("UnresolvedReference", `none of the refs names anything in the design: ${JSON.stringify(refs).slice(0, 200)}`, "name bodies by name and faces, edges or corners by {step, role} from get_state, selection.get, view.pick or a picture's label table");
  return { kept, lit, missing };
}
