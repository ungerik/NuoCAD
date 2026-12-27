// The places components stand in, as a selection names them ({kind: "occurrence", path}): which bodies are drawn there and
// what it is called (upstream solidcraft crates/doc/src/assembly.rs placed_name, at 0b976da3).

import { ROOT_COMPONENT } from "../log/document.js";
import { samePath, type OccurrenceView } from "../ops/occurrences.js";
import type { BodyView, Snapshot } from "../runtime/protocol.js";

type Path = readonly string[];
type Placed = Pick<Snapshot, "state">;

/** The place body `b` is drawn at; empty for a body of the design itself. */
export function placeOfBody(b: Pick<BodyView, "component" | "placement">, snap: Placed): Path {
  return b.component === undefined || b.component === ROOT_COMPONENT ? [] : (snap.state.instances?.[b.component]?.[b.placement ?? 0]?.path ?? []);
}

/** The occurrence at the end of `path`. */
export function occurrenceAt(path: Path, snap: Placed): OccurrenceView | undefined {
  return snap.state.occurrences?.find((o) => o.id === path.at(-1));
}

/** Whether a component stands at `path`. */
export function placeExists(path: Path, snap: Placed): boolean {
  const o = occurrenceAt(path, snap);
  return o !== undefined && (snap.state.instances?.[o.component] ?? []).some((i) => samePath(i.path, path));
}

/** Whether body `b`, as drawn, is part of the component at `path`. */
export function drawnIn(b: Pick<BodyView, "component" | "placement">, path: Path, snap: Placed): boolean {
  const at = placeOfBody(b, snap);
  return path.length > 0 && path.length <= at.length && path.every((id, k) => id === at[k]);
}

/** The bodies of the component at `path` and of those in it, each once. */
export function bodiesIn(path: Path, snap: Pick<Snapshot, "state" | "bodies">): string[] {
  return [...new Set(snap.bodies.filter((b) => drawnIn(b, path, snap)).map((b) => b.name))];
}

/** "Hinge:2/Pin:1": the names of the occurrences on the way. */
export function placeLabel(path: Path, snap: Placed): string {
  return path.map((id) => snap.state.occurrences?.find((o) => o.id === id)?.name ?? id).join("/");
}
