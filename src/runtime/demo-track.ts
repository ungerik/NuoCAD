// A demo's session track, made from its script (docs/plans/2026-11-18-construction-replay.md, "Feature demos", D2): no
// one drew a demo, so what a replay shows beside the steps (the pointer at each click, the active tool, the dialog card
// and the caption) is generated when the demo is recorded, from the calls as the runtime received them and the sketch
// each one draws on. It records no camera, so the replay turns to each new feature as it does for any track without one.
//
// Per call, at the revision before it lands (the revision a person's events carry while they work towards that step):
// its caption (`say`); the tool, when it changes (a sketch command's own id, none outside a sketch); the dialog the step
// is made in (Create Sketch, Extrude, Fillet, Combine), closed again once the step landed; and a click at every point the
// call places, in model coordinates on the sketch's plane.

import type { Frame } from "../kernel/types.js";
import type { SketchView } from "../ops/cadops.js";
import { logIdOf, serializeTrack, TRACK_SCHEMA, type TrackHeader } from "../project/track-file.js";
import type { Dialog } from "../ui/store.js";
import type { TrackEvent } from "../ui/track.js";
import type { OpCall } from "./protocol.js";

/** A demo's step as recording sent it: the call with its `$n` references filled in, its caption, the log revision before
 *  it, and the sketch it draws on (the one it names, else the open one; null outside a sketch). */
export interface DemoStep {
  readonly call: OpCall;
  readonly say: string;
  readonly rev: number;
  readonly sketch: SketchView | null;
}

/** The id of a demo's generated track in its project (`sessions/demo.jsonl`). */
export const DEMO_TRACK_ID = "demo";

/** When a generated track says it started: the recording clock's start (record.ts recordingOptions). */
const STARTED = "2026-01-01T00:00:00.000Z";

/** Time between revisions in a generated track (ms): one second a step, as the recording clock reads. */
const STEP_MS = 1000;

/** The track a replay of the demo follows: its header names `log`, the log the steps wrote. */
export function demoTrack(steps: readonly DemoStep[], log: string): string {
  const id = logIdOf(log);
  const events: TrackEvent[] = [];
  let tool: string | null = null;
  let dialogOpen = false;
  for (const s of steps) {
    const at = { rev: s.rev, t: s.rev * STEP_MS };
    // The dialog of the step before closes once it landed: at this revision, before this step's own events.
    if (dialogOpen) events.push({ ...at, kind: "dialog", dialog: null });
    dialogOpen = false;
    events.push({ ...at, kind: "caption", text: s.say });
    const next = s.call.op === "sketch.edit" ? s.call.command : null;
    if (next !== tool) events.push({ ...at, kind: "tool", tool: (tool = next) });
    const dialog = dialogOf(s.call);
    if (dialog) {
      events.push({ ...at, kind: "dialog", dialog });
      dialogOpen = true;
    }
    if (s.call.op === "sketch.edit" && s.sketch) for (const p of clicksOf(s.call.command, s.call.params as Record<string, unknown>, s.sketch)) events.push({ ...at, kind: "click", at: onFrame(s.sketch.frame, p) });
  }
  const to = id.revision;
  if (dialogOpen) events.push({ rev: to, t: to * STEP_MS, kind: "dialog", dialog: null });
  if (tool !== null) events.push({ rev: to, t: to * STEP_MS, kind: "tool", tool: null });
  const header: TrackHeader = { kind: "track", schema: TRACK_SCHEMA, id: DEMO_TRACK_ID, started: STARTED, log: { first: id.first ?? "", from: 0, to } };
  return serializeTrack(header, events);
}

/** The dialog a call is made in, with the values it sends, or null (a sketch command is a tool, not a dialog). */
export function dialogOf(call: OpCall): Dialog | null {
  switch (call.op) {
    case "sketch.create":
      return { kind: "createSketch" };
    case "solid.extrude": {
      const p = call.params;
      const picked = Array.isArray(p.profiles) ? p.profiles : null;
      return {
        kind: "extrude",
        sketch: p.sketch ?? null,
        distance: `${p.distance} mm`,
        direction: p.extent === "symmetric" ? "symmetric" : "one",
        reverse: p.direction === "negative",
        // An index names a profile only against the sketch it was taken from: the card counts it, as it counts a pick.
        profiles: picked ? picked.map((x) => (typeof x === "number" ? { curves: [] } : x)) : [],
        ...(picked ? {} : { all: true as const }),
        ...(p.operation ? { operation: p.operation } : {}),
        ...(p.targets ? { targets: p.targets } : {}),
      };
    }
    case "solid.fillet": {
      const p = call.params;
      if (!Array.isArray(p.edges)) return { kind: "fillet", edges: [], radius: `${p.radius} mm`, all: p.edges.all };
      return { kind: "fillet", edges: p.edges.map((ref, i) => ({ body: "", index: i, ref, label: `Edge ${i + 1}` })), radius: `${p.radius} mm` };
    }
    case "solid.combine": {
      const p = call.params;
      return { kind: "combine", target: p.target, tools: p.tools, operation: p.operation ?? "join", keepTools: p.keep_tools ?? false, active: "tools" };
    }
    default:
      return null;
  }
}

/** The points a sketch command's parameters place, in sketch coordinates and in the order a person clicks them: every
 *  [x, y] and every point id of the sketch, through lists (a line's `points`) and nested parameters, in key order; then
 *  a click for a size typed beside them (a radius, a slot's width). */
export function clicksOf(command: string, params: Record<string, unknown>, sketch: SketchView): [number, number][] {
  const points = new Map(sketch.points.map((p) => [p.id, p.pos] as const));
  const out: [number, number][] = [];
  const pointOf = (v: unknown): [number, number] | null => {
    if (isXY(v)) return [v[0], v[1]];
    if (typeof v === "string") {
      const p = points.get(v);
      if (p) return [p[0], p[1]];
    }
    return null;
  };
  const walk = (o: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(o)) {
      if (k === "sketch") continue;
      const p = pointOf(v);
      if (p) {
        out.push(p);
        continue;
      }
      if (Array.isArray(v)) {
        for (const x of v) {
          const q = pointOf(x);
          if (q) out.push(q);
        }
      } else if (v !== null && typeof v === "object") walk(v as Record<string, unknown>);
    }
    // The click that sets a size typed beside the points: a radius on the circle (a polygon's at its first corner, 90°
    // unless `angle` says), a slot's width beside the middle of its two points.
    const c = pointOf(o["center"]);
    const r = typeof o["radius"] === "number" ? o["radius"] : typeof o["diameter"] === "number" ? o["diameter"] / 2 : null;
    if (c && r !== null) {
      const a = "sides" in o || "angle" in o || /polygon/.test(command) ? ((typeof o["angle"] === "number" ? o["angle"] : 90) * Math.PI) / 180 : 0;
      out.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
    }
    const p0 = pointOf(o["p0"]), p1 = pointOf(o["p1"]);
    if (p0 && p1 && typeof o["width"] === "number") {
      const d = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1;
      const h = o["width"] / 2;
      out.push([(p0[0] + p1[0]) / 2 - ((p1[1] - p0[1]) / d) * h, (p0[1] + p1[1]) / 2 + ((p1[0] - p0[0]) / d) * h]);
    }
  };
  walk(params);
  return out;
}

const isXY = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number" && Number.isFinite(x));

/** A sketch point in model coordinates. */
function onFrame(f: Frame, [x, y]: [number, number]): [number, number, number] {
  return [0, 1, 2].map((i) => f.origin[i]! + x * f.xDir[i]! + y * f.yDir[i]!) as [number, number, number];
}
