// What the links of a design's sketches read, and whether they still do (upstream crates/engine/src/cmd/sketch_links.rs
// references): the rows of sketch.references, which sketch.update_references reports on and sketch.repair_link finds the
// step of a link by.

import { badParams, fail, ok, type Result } from "./errors.js";
import { linkParts, linksOf, sketchAxisOf } from "../sketch/link.js";
import type { SketchLink } from "../sketch/model.js";
import type { SketchText } from "../sketch/text.js";
import { describeRef, parseLinkRef, refEntity } from "./projectedGeometry.js";
import { spaceSource } from "./spaceRefs.js";
import type { FoldedStep } from "../log/document.js";
import { sketchesOnPath, sketchOf, type ReadContext } from "./registry.js";
import { sketchDecision } from "./sketchops.js";

export interface LinkRow {
  sketch: string;
  sketch_name: string;
  link: string;
  kind: SketchLink["kind"];
  source: string;
  /** The step that made the link. */
  step: string;
  /** Which of that step's references it is; -1 for a line on a sketch axis. */
  ref: number;
  status: "current" | "frozen" | "lost";
  /** The steps that froze it: with all of them retracted, or its own amended to `frozen: false`, it follows again. */
  frozen_by?: string[];
  curves: string[];
  points: string[];
  /** Its 3D curves. */
  wires: string[];
  construction: boolean;
  /** Of a pierced curve: which of its crossings with the sketch's plane holds the point, and how many there were. */
  crossing?: { number: number; of: number };
  reason?: string;
}

/** What a link reads, in words. */
function said(l: SketchLink): string {
  if (l.kind === "text") return `its own text ${JSON.stringify((l.source as SketchText).text)}`;
  const axis = sketchAxisOf(l);
  if (axis) return `the sketch's ${axis} axis`;
  const one = (v: unknown) => {
    const ref = parseLinkRef(v);
    return typeof ref === "string" ? JSON.stringify(v) : describeRef(ref);
  };
  const space = spaceSource(l.source);
  return space ? space.of(space.refs.map(one)) : one(l.source);
}

/** The steps a link's source names. */
function stepsOf(source: unknown): string[] {
  return (spaceSource(source)?.refs ?? [source]).flatMap((v) => {
    const ref = parseLinkRef(v), entity = typeof ref === "string" ? null : refEntity(ref);
    return entity ? [entity.step] : [];
  });
}

/** The sketches a link command is asked about: the one named, the one being edited, or every one that has links. */
export function linkedSketches(id: string, key: string | undefined, doc: Pick<ReadContext, "state" | "folded" | "activeComponent">): Result<string[]> {
  if (key !== undefined) {
    const one = sketchOf(doc, key);
    return one ? ok([one]) : fail(badParams(id, "/sketch", "a sketch on the path: its step id or its name", key));
  }
  return ok(doc.state.openSketch ? [doc.state.openSketch] : sketchesOnPath(doc).map((s) => s.id));
}

/** The links of those sketches, in the order they were made; a lost one is of a step that does not build. */
export function linkRows(id: string, key: string | undefined, doc: Pick<ReadContext, "state" | "folded" | "activeComponent">): Result<LinkRow[]> {
  const sketches = linkedSketches(id, key, doc);
  if (!sketches.ok) return sketches;
  const names = new Map(sketchesOnPath(doc).map((s) => [s.id, s.name ?? s.id]));
  const built = new Map(doc.state.steps.map((s) => [s.stepId, s]));
  const rows: LinkRow[] = [];
  /** The steps that hold a link as it was: its own, made frozen, and each Freeze Link that named it. */
  const holders = (sketch: string, step: FoldedStep, link: string) => [
    ...(step.params["frozen"] === true ? [step.stepId] : []),
    ...doc.folded.steps.filter((s) => s.command === "sketch.freeze_link" && s.params["sketch"] === sketch && ((built.get(s.stepId)?.sketch?.reply?.["frozen"] as string[] | undefined) ?? []).includes(link)).map((s) => s.stepId),
  ];
  for (const sketch of sketches.value) {
    const m = doc.state.sketches.get(sketch)!.model, now = new Map(linksOf(m).map((l) => [l.id, l]));
    for (const step of doc.folded.steps) {
      if (step.params["sketch"] !== sketch || doc.folded.retracted.has(step.stepId)) continue;
      const result = built.get(step.stepId), lost = result?.status === "conflict" || result?.status === "skipped" || result?.status === "failed";
      for (const was of sketchDecision(step)?.links ?? []) {
        const l = now.get(was.id);
        if (!l && !lost) continue;
        const parts = linkParts(m, was.id), curves = m.curves.filter((c) => c.link === was.id);
        const gone = l?.frozen ? stepsOf(was.source).find((s) => built.get(s)?.status !== "ok") : undefined;
        rows.push({
          sketch,
          sketch_name: names.get(sketch) ?? sketch,
          link: was.id,
          kind: was.kind,
          source: said(l ?? was),
          step: step.stepId,
          ref: was.ref,
          status: !l ? "lost" : l.frozen ? "frozen" : "current",
          ...(l?.frozen ? { frozen_by: holders(sketch, step, was.id) } : {}),
          curves: [...parts.curves],
          points: [...parts.points],
          wires: [...(parts.wires ?? [])],
          ...(was.crossing ? { crossing: { number: was.crossing.index + 1, of: was.crossing.all.length } } : {}),
          construction: curves.length > 0 && curves.every((c) => c.construction),
          ...(!l ? { reason: result?.error ?? `the step that made it is ${result?.status ?? "gone"}` } : gone !== undefined ? { reason: `its source is gone: step ${gone} does not build` } : {}),
        });
      }
    }
  }
  return ok(rows);
}
