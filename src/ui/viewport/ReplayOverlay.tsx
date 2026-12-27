// What a replay draws over the viewport from the session track (docs/plans/2026-11-18-construction-replay.md step 4):
// a pointer that moves to each recorded click and traces each recorded drag before the step they made, and a card with
// the dialog the step was made with and its field values. The pointer lives in model coordinates and is projected every
// frame, so it stays on its pick while the view turns. A demo's track also carries a caption per step (its calls file's
// `say`, "Feature demos" in the plan): shown while that step plays. `overlayFrame` holds what is on screen for the video
// export.

import { useEffect, useState } from "react";
import { shownRevision, usePace } from "../replay";
import { useStore } from "../store";
import { useDemos } from "../dialogs/demosState";
import { captionFor, dialogFields, dialogTitle, picksFor, appliedFields, stateAt, type TrackEvent } from "../track";
import { camera, type V3 } from "./camera";
import { project } from "./view";

/** A pick's animation: the pointer glides to it (a drag then traces its path). */
export interface PointerMove {
  readonly to: readonly V3[];
  readonly drag: boolean;
}

/** How long the pointer takes to glide to a pick, and to trace a drag, before the speed factor (ms). */
export const GLIDE_MS = 350;
export const TRACE_MS = 500;

/** The pointer's moves for the entry shown at revision `rev`. */
export function pointerMoves(track: readonly TrackEvent[], rev: number): PointerMove[] {
  return picksFor(track, rev).map((e) => (e.kind === "click" ? { to: [e.at], drag: false } : { to: e.path, drag: true }));
}

/** Where the pointer is `t` ms into `moves` starting from `from`: its point, the drag trail drawn so far, and whether it
 *  is pressing (a click's last 30% of its glide, or a drag being traced). */
export function pointerAt(from: V3 | null, moves: readonly PointerMove[], t: number, speed = 1): { at: V3 | null; trail: V3[]; pressing: boolean; done: boolean } {
  let start = from;
  let left = t * Math.max(speed, 0.1);
  for (const m of moves) {
    const first = m.to[0]!;
    if (left < GLIDE_MS) {
      const k = start ? ease(left / GLIDE_MS) : 1;
      const at = start ? mix(start, first, k) : first;
      return { at, trail: [], pressing: !m.drag && left > 0.7 * GLIDE_MS, done: false };
    }
    left -= GLIDE_MS;
    if (m.drag) {
      if (left < TRACE_MS) {
        // A drag recorded as one point (no plane point at its release) rests on it.
        const n = Math.min(m.to.length - 1, Math.max(1, Math.round((left / TRACE_MS) * (m.to.length - 1))));
        return { at: m.to[n]!, trail: m.to.slice(0, n + 1), pressing: true, done: false };
      }
      left -= TRACE_MS;
    }
    start = m.to.at(-1)!;
  }
  return { at: start, trail: [], pressing: false, done: true };
}

/** How much faster than `pointerAt`'s own pace the moves must run to end within `budgetMs`: 1 when they fit, more for
 *  a step with many picks (an 8-point spline) whose glides would outlast the pause before the next step. */
export function fitSpeed(moves: readonly PointerMove[], budgetMs: number): number {
  const total = moves.reduce((n, m) => n + GLIDE_MS + (m.drag ? TRACE_MS : 0), 0);
  return budgetMs > 0 && total > budgetMs ? total / budgetMs : 1;
}

const ease = (k: number) => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);
const mix = (a: V3, b: V3, k: number): V3 => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];

/** What the overlay shows this frame, in viewport pixels (read by the video export). */
export const overlayFrame: { pointer: { x: number; y: number; pressing: boolean } | null; trail: { x: number; y: number }[]; card: { title: string; fields: [string, string][] } | null; caption: string | null } = { pointer: null, trail: [], card: null, caption: null };

/** The cards over the entry shown at revision `rev`: the dialog its step was made in (the Design Properties window when
 *  its OK closed it as the step landed, never a Cancel's close), and a demo's caption for it. */
export function overlayCards(track: readonly TrackEvent[], rev: number): Pick<typeof overlayFrame, "card" | "caption"> {
  if (!track.length || rev <= 0) return { card: null, caption: null };
  const was = stateAt(track, rev - 1);
  const closed = was.properties?.open ? track.find((e): e is Extract<TrackEvent, { kind: "properties" }> => e.kind === "properties" && e.rev === rev && e.applied !== undefined) : undefined;
  if (closed?.applied) return { card: { title: "Design Properties", fields: appliedFields(closed.applied) }, caption: captionFor(track, rev) };
  const made = was.dialog?.dialog;
  return { card: made ? { title: dialogTitle(made), fields: dialogFields(made) } : null, caption: captionFor(track, rev) };
}

export function ReplayOverlay() {
  const rp = useStore((s) => s.replay);
  // A demo's banner (DemoBanner) holds the top of the viewport: the caption goes under it.
  const demo = useDemos((d) => d.playing !== null);
  const viewing = useDemos((d) => d.playing?.watch.view === true);
  const pace = usePace();
  const [frame, setFrame] = useState(overlayFrame);
  const rev = rp ? shownRevision(rp) : 0;
  const track = rp?.track;

  useEffect(() => {
    if (!track?.length) {
      overlayFrame.pointer = null;
      overlayFrame.trail = [];
      setFrame({ ...overlayFrame });
      return;
    }
    const moves = pointerMoves(track, rev);
    const from = lastAt;
    const t0 = performance.now();
    let raf = 0;
    const tick = () => {
      // As fast as possible: no glide, the pointer sits on the last pick.
      // Even pace: every pick is reached within most of the pause after the step, however many it has.
      const p = pace.mode === "fast" ? pointerAt(from, moves, Infinity) : pointerAt(from, moves, performance.now() - t0, pace.mode === "recorded" ? pace.speed : fitSpeed(moves, 0.8 * pace.intervalMs));
      if (p.at) lastAt = p.at;
      overlayFrame.pointer = p.at ? { ...project(p.at), pressing: p.pressing } : null;
      overlayFrame.trail = p.trail.map(project);
      setFrame({ ...overlayFrame });
      if (!p.done) raf = requestAnimationFrame(tick);
    };
    tick();
    // The view may turn while the pointer rests: keep it on its point.
    const off = camera.subscribe(() => {
      if (lastAt) overlayFrame.pointer = { ...project(lastAt), pressing: false };
      setFrame({ ...overlayFrame });
    });
    return () => {
      cancelAnimationFrame(raf);
      off();
    };
  }, [track, rev, pace.mode, pace.speed, pace.intervalMs]);

  // A design opened to look at (a link's mode=view) rests at its last step: what that step did is no news to its viewer.
  const cards = viewing && rp && !rp.playing && rp.at >= rp.histories[rp.history].length ? { card: null, caption: null } : overlayCards(track ?? [], rev);
  overlayFrame.card = cards.card;
  overlayFrame.caption = cards.caption;
  if (!rp) return null;
  return (
    <>
      {overlayFrame.caption && (
        <div className={`replay-caption${demo ? " under-banner" : ""}`} onPointerDown={(e) => e.stopPropagation()}>
          {overlayFrame.caption}
        </div>
      )}
      {overlayFrame.card && (
        <div className="replay-card" onPointerDown={(e) => e.stopPropagation()}>
          <div className="title">{overlayFrame.card.title}</div>
          {overlayFrame.card.fields.map(([k, v]) => (
            <div key={k}>
              <span className="k">{k}</span>
              {v}
            </div>
          ))}
        </div>
      )}
      <svg className="replay-pointer" width="100%" height="100%">
        {frame.trail.length > 1 && <polyline points={frame.trail.map((p) => `${p.x},${p.y}`).join(" ")} />}
        {frame.pointer && (
          <g transform={`translate(${frame.pointer.x} ${frame.pointer.y})`}>
            {frame.pointer.pressing && <circle r="11" className="press" />}
            <path d="M0 0 L0 17 L4.5 13 L8 20.5 L11 19 L7.5 11.8 L13 11.8 Z" />
          </g>
        )}
      </svg>
    </>
  );
}

/** Where the pointer was last (model coordinates): the next entry's glide starts there. */
let lastAt: V3 | null = null;
