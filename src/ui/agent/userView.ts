// Whether the user can see what a change made (docs/plans/2026-12-18-agent-views.md step V3, "Showing the user the
// work"): the bodies a mutation created or rebuilt, counted as in the user's frame, outside it, or behind other bodies,
// so the agent knows when to move the user's view (view.fit with target "user"). A body is outside when a corner of its
// box leaves the frame the user's camera is heading to; else visible when a ray through one of its triangles meets it
// first, and hidden when every such ray meets another body first (or the user hid it).

import type { ChangeWatch, UserView } from "../../mcp/view.js";
import { camera } from "../viewport/camera.js";
import { view } from "../viewport/view.js";
import { useStore, type AppState } from "../store.js";
import { cutDesign } from "../section/shown.js";
import { pickRay } from "../../view/pick.js";
import { screenFor, type Screen } from "../../view/project.js";
import type { Bounds, ViewScene } from "../../view/scene.js";

type Store = ViewScene;

/** Triangles a body is tried through, at most. */
const SAMPLES = 64;
/** How long a reply waits for the tab to show the revision the change made. */
export const WAIT_MS = 3000;

/** Where each body lies for the user looking through `screen` (width × height). */
export function userViewOf(bodies: readonly string[], s: Store, screen: Screen, bounds: Bounds | null): UserView {
  const out = { visible: 0, outside: 0, hidden: 0 };
  for (const name of bodies) out[whereIs(name, s, screen, bounds)]++;
  return out;
}

function whereIs(name: string, s: Store, screen: Screen, bounds: Bounds | null): keyof UserView {
  const { width, height } = screen;
  if (s.hiddenBodies.has(name)) return "hidden";
  const b = s.snapshot?.bodies.find((x) => x.name === name);
  const mesh = b ? s.meshes.get(b.meshId) : undefined;
  if (!mesh || mesh.indices.length === 0) return "hidden";
  const P = mesh.positions;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  // The corners its triangles use: a cut mesh keeps those cut away.
  for (const i of mesh.indices) for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k]!, P[3 * i + k]!)), (hi[k] = Math.max(hi[k]!, P[3 * i + k]!));
  for (let c = 0; c < 8; c++) {
    const q = screen.toPixel([c & 1 ? hi[0]! : lo[0]!, c & 2 ? hi[1]! : lo[1]!, c & 4 ? hi[2]! : lo[2]!]);
    if (!q || q.x < 0 || q.y < 0 || q.x > width || q.y > height) return "outside";
  }
  const triangles = mesh.indices.length / 3;
  const step = Math.max(1, Math.floor(triangles / SAMPLES));
  for (let t = 0; t < triangles; t += step) {
    const v = [mesh.indices[3 * t]!, mesh.indices[3 * t + 1]!, mesh.indices[3 * t + 2]!];
    const mid: [number, number, number] = [0, 1, 2].map((k) => (P[3 * v[0]! + k]! + P[3 * v[1]! + k]! + P[3 * v[2]! + k]!) / 3) as [number, number, number];
    const q = screen.toPixel(mid);
    if (!q) continue;
    if (pickRay(screen.rayAt(q.x, q.y), s, bounds, { screen, x: q.x, y: q.y })?.body === name) return "visible";
  }
  return "hidden";
}

/** The bodies the store shows with a mesh other than the one they had in `before` (name → mesh id), or new. */
export function changedBodies(before: ReadonlyMap<string, string>, s: Store): string[] {
  return (s.snapshot?.bodies ?? []).filter((b) => before.get(b.name) !== b.meshId).map((b) => b.name);
}

/** The tab's store at `revision` or later, or null when it does not get there within `ms`. */
export function storeAt(revision: number, ms: number): Promise<AppState | null> {
  const now = useStore.getState();
  if ((now.snapshot?.state.revision ?? -1) >= revision) return Promise.resolve(now);
  return new Promise((resolve) => {
    const off = useStore.subscribe((s) => {
      if ((s.snapshot?.state.revision ?? -1) < revision) return;
      off();
      clearTimeout(timer);
      resolve(s);
    });
    const timer = setTimeout(() => (off(), resolve(null)), ms);
  });
}

/** Watches a change from now: its userView, once the tab shows the revision it made. */
export function watchChange(): ChangeWatch {
  const before = new Map((useStore.getState().snapshot?.bodies ?? []).map((b) => [b.name, b.meshId]));
  return {
    async userView(revision: number): Promise<UserView | null> {
      const s = await storeAt(revision, WAIT_MS);
      if (!s) return null;
      const bodies = changedBodies(before, s);
      if (!bodies.length) return { visible: 0, outside: 0, hidden: 0 };
      const w = Math.max(1, view.width), h = Math.max(1, view.height);
      return userViewOf(bodies, { ...s, ...cutDesign(s) }, screenFor(camera.goal(), w, h), view.bounds);
    },
  };
}
