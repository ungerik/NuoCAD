// The UI port's logic, apart from React and the DOM: sketch snapping and length entry (ui-egui viewport.rs,
// sketch_dims.rs), the command model and S box scoring (shortcut_box.rs), the command-line parser (palette.rs), the
// orbit camera (render camera.rs), icon recolouring (icon_svg.rs), the dialogs' op calls (dialogs.rs), and the
// timeline's feature list. "App state and sketch tools" drives the store through an in-process CadRuntime: the
// mutation queue and live preview, the sketch tools, dialog, menu and key handling (with stand-in DOM objects), and
// viewport picking.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { CadRuntime } from "../src/runtime/runtime.js";
import type { Project } from "../src/project/container.js";
import { cancelSketch, createSketchOn, defaultProfileSketch, disabledReason, escapeSketch, finishSketch, lastCommand, pendingToolAfterSketch, start } from "../src/ui/actions.js";
import { OWN_COMMANDS } from "../src/ops/own-commands.js";
import { setPref } from "../src/ui/prefs.js";
import { BY_ID, COMMAND_HELP, COMMANDS, IMPLEMENTED, label as commandLabel, matchScore, panelCommands, promoted, searchCommands, SKETCH_PANELS, SOLID_PANELS } from "../src/ui/commands.js";
import { extrudeCall, chamferCall, filletCall } from "../src/ui/dialogs/calls.js";
import { editPatternDialog, newPatternDialog, patternCall, pickIntoPattern, quantityLimit, stepCount, type PatternDialogState } from "../src/ui/dialogs/pattern.js";
import { editPatternOf, patternDialogClick, patternGlyphs } from "../src/ui/sketch/patterns.js";
import { iconMarkupProblems } from "../src/ui/icons/allowlist.js";
import { ICON_TABLES, renderIcon, resolveIcon } from "../src/ui/icons/render.js";
import { Icon } from "../src/ui/icons/Icon.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { featureFolder, featureList } from "../src/ui/shell/features.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { exportSketchDxf } from "../src/ui/dxfExport.js";
import { scrollSideways } from "../src/ui/shell/scroll.js";
import { tooltip } from "../src/ui/shell/Toolbar.js";
import { parseCommandLine } from "../src/ui/shell/parseLine.js";
import { formatLength, parseLength, snapPoint, type SnapInput } from "../src/ui/sketch/snap.js";
import { axisAligned, boxesFor, DIM_EDITOR, dimensionBoxAt, dimensionsOf, effective, live, placed, snapAxis, validateBoxes, VALUE_BOX, valueBoxAt, type DimBox } from "../src/ui/sketch/dims.js";
import { arcThrough, pickSketch, profileAt, standalonePoints } from "../src/sketch/geom.js";
import { arcExtension, dimensionText, glyphDeletion, glyphEntities, glyphGroup, glyphLabel, glyphLook, layoutDimensions, layoutGlyphs } from "../src/ui/sketch/annotate.js";
import { snapCurves } from "../src/ui/sketch/snapCurves.js";
import { activeSketch, commitDimension, endTool, enterBoxes, hint, offeredMidpoint, place, preselectionCall, projector, resetToolPending, setBox, setDimensionText, startTool, toolClick, toolEscape, toolMove, toolPress, toSketch, trimDragCancel, trimDragTo, useTool } from "../src/ui/sketch/tools.js";
import { circle3Outline, polygonOutline, rectangle3Outline, roundedOutline, slotCentres, slotOutline, slotWidthAt, tangentArcOutline, tangentArcStartsAt } from "../src/ui/sketch/outlines.js";
import { midpointRings, pickedOn, previewPolylines } from "../src/ui/sketch/ToolOverlay.js";
import { closesSpline, ellipseOutline, splinePreview } from "../src/ui/sketch/splineTool.js";
import { MAX_PATH_POINTS } from "../src/sketch/modify.js";
import { dragCall, dragCancel, dragMove, dragPress, dragRelease, dragSnapAt, useDragSnap } from "../src/ui/sketch/drag.js";
import { findDragSnap, movingPoints, releaseConstraint } from "../src/ui/sketch/dragSnap.js";
import { applyDimensionEdit, dimensionAmend, dofLine, sketchSelAt, startDimensionEdit, useAnnotationPointer, useDimEdit } from "../src/ui/sketch/SketchOverlay.js";
import { dialogKeyAction, okState, sketchStatus } from "../src/ui/dialogs/Dialogs.js";
import { MENU_KEYS, nextLit, pressClosesMenu } from "../src/ui/shell/Menu.js";
import { designNow, mergeMeshes, picksEdge, previewKey, UNTITLED, unsaved, useStore, type Dialog } from "../src/ui/store.js";
import { pickAt, type PickInput } from "../src/ui/viewport/pick.js";
import { hoverLit } from "../src/ui/viewport/hover.js";
import { pixelSize, project, syncCamera, view } from "../src/ui/viewport/view.js";
import { RuntimeClient, type Transport } from "../src/runtime/client.js";
import type { Envelope, OpCall, Request } from "../src/runtime/protocol.js";
import type { OpResult } from "../src/ops/cadops.js";
import type { SketchView } from "../src/ops/cadops.js";
import { axes, back, camera, cross, dot, gridStep, HOME, interpolate, lookFrom, ontoSketch, pan, zoomAt, DEFAULT_CAMERA, halfHeight, sub, type V3 } from "../src/ui/viewport/camera.js";
import viteConfig, { lgplSources, sourceOffer } from "../vite.config.js";
import { splineAt } from "./curve-eval.js";
import { expectClose, kernel, meta, must, solver } from "./support.js";
import { DesignOps } from "../src/ops/cadops.js";
import { serializeLog } from "../src/log/file.js";

const ICONS = path.resolve(import.meta.dirname, "../src/ui/assets/icons");
const OWN_ICONS = path.resolve(import.meta.dirname, "../src/ui/assets/icons-nuocad");

describe("sketch snapping", () => {
  const base: SnapInput = { cursor: [10.3, 4.9], px: 0.1, points: [{ id: "p1", pos: [10, 5] }], lines: [{ id: "l1", a: [0, 20], b: [8, 20] }], minor: 1, snapOn: true, suppress: false, midpointsOnly: false };
  // Value: protects=the snap order of ui-egui (a point within 8 + 2 px, then midpoints within 7 px, then the grid at
  // minor/10; Ctrl/Alt suppresses everything but points; Shift takes midpoints only); fails_when=the order or a
  // tolerance changes; why_new=the rectangle tool's snapping is new with the UI; seam=none; no_claim=on-curve and
  // H/V inference (not ported yet).
  it("snaps to points, midpoints and the grid in upstream's order", () => {
    expect(snapPoint(base)).toEqual({ pos: [10, 5], label: "Pt", pointId: "p1" });
    expect(snapPoint({ ...base, cursor: [11, 5] }).label).toBe("Pt"); // 10 px away: 8 px plus the open sketch's 2 px bonus
    expect(snapPoint({ ...base, cursor: [11.1, 5] }).label).toBeNull(); // 11 px away: grid instead
    expect(snapPoint({ ...base, cursor: [11.1, 5] }).pos).toEqual([11.1, 5]);
    expect(snapPoint({ ...base, cursor: [4.3, 19.6] })).toEqual({ pos: [4, 20], label: "Mid" });
    expect(snapPoint({ ...base, cursor: [3.33, 1.27] }).pos).toEqual([3.3, 1.3]); // grid at minor/10
    expect(snapPoint({ ...base, cursor: [3.33, 1.27], suppress: true }).pos).toEqual([3.33, 1.27]);
    expect(snapPoint({ ...base, cursor: [3.33, 1.27], snapOn: false }).pos).toEqual([3.33, 1.27]);
    expect(snapPoint({ ...base, midpointsOnly: true }).label).toBeNull(); // Shift: no points, and no midpoint near
  });

  // Value: protects=what a value box accepts (a number, an optional mm, a decimal comma) and how the UI writes a
  // length back (≤ 3 decimals, trailing zeros trimmed); fails_when=an expression is silently read as a number;
  // why_new=value boxes are new; seam=none; no_claim=expressions (the ExpressionEvaluator is not ported).
  it("parses and formats lengths", () => {
    expect(parseLength("20")).toBe(20);
    expect(parseLength(" 20 mm ")).toBe(20);
    expect(parseLength("2,5")).toBe(2.5);
    expect(parseLength("-3")).toBe(-3);
    expect(parseLength("2*3")).toBeNull();
    expect(parseLength("1 in")).toBeNull();
    expect(formatLength(12.5)).toBe("12.5 mm");
    expect(formatLength(1 / 3)).toBe("0.333 mm");
  });
});

// Ported from ui-egui drag_snap.rs's tests: the same sketches and cursor positions, at 0.1 mm per pixel.
describe("sketch drag snapping", () => {
  /** An open sketch drawn through the ops, as the app shows it. */
  function drawn(draw: (ops: DesignOps) => void): SketchView {
    const ops = new DesignOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    draw(ops);
    return ops.sketches().at(-1)!;
  }
  /** drag_snap.rs sk(): l1 along the X axis from 0 to 10, l2 from (20, 5) to (30, 15). */
  const twoLines = () =>
    drawn((ops) => {
      must(ops.sketch.line({ points: [[0, 0], [10, 0]], connect: false }, meta(ops, "l1")));
      must(ops.sketch.line({ points: [[20, 5], [30, 15]] }, meta(ops, "l2")));
    });
  const drag = (sk: SketchView, entities: string[], to: readonly [number, number]) => {
    const { own, exclude } = movingPoints(sk, entities);
    return findDragSnap(sk, snapCurves(sk), [[own[0]!, [to[0], to[1]]]], exclude, 0.1);
  };

  // Value: protects=drag_snap.rs's order and distances (a point within 8 px, else a line's middle within 8 px, else a
  // curve within 6 px) and the constraint each lets go with (Coincident, MidPoint, Coincident on the curve);
  // fails_when=the order or a distance changes, a target the drag moves is offered, or release names the wrong
  // constraint; why_new=drag snapping is new; seam=none; no_claim=the gesture (below).
  it("snaps a dragged end to points, midpoints and curves", () => {
    const sk = twoLines();
    const pt = drag(sk, ["l2.start"], [10.3, 0.4])!;
    expect(pt.target).toEqual({ kind: "point", id: "l1.end" });
    expect(pt.at).toEqual([10, 0]);
    expect(releaseConstraint(pt)).toEqual({ command: "sketch.constraint.coincident", params: { a: "l2.start", b: "l1.end" } });
    const mid = drag(sk, ["l2.start"], [5.2, 0.3])!;
    expect(mid.target).toEqual({ kind: "mid", id: "l1" });
    expect(releaseConstraint(mid)).toEqual({ command: "sketch.constraint.midpoint", params: { point: "l2.start", line: "l1" } });
    const on = drag(sk, ["l2.start"], [7.5, 0.3])!;
    expect(on.target).toEqual({ kind: "on", id: "l1" });
    expect(Math.abs(on.at[1])).toBeLessThan(1e-12);
    // Its own line's other end is no target: it moves with the drag's line.
    expect(drag(sk, ["l2.start"], [30.2, 15.2])?.target.kind).not.toBe("point");
  });

  // Value: protects=a point already held on a line is not offered that line as an On snap while it slides along it, so
  // the release adds no second tie; fails_when=movingPoints stops excluding the curves a moving point is held on;
  // why_new=/ship pre-landing review (red team); seam=none; no_claim=the engine's own refusal (tests/drag.test.ts).
  it("offers no On snap onto the line a dragged point is already on", () => {
    const sk = drawn((ops) => {
      must(ops.sketch.line({ points: [[0, 5], [40, 5]], connect: false }, meta(ops, "l1")));
      must(ops.sketch.point({ point: [10, 5] }, meta(ops, "a point")));
      const p = ops.sketches().at(-1)!.points.at(-1)!.id;
      must(ops.sketch.constraintCoincident({ a: p, b: "l1" }, meta(ops, "on l1")));
    });
    const p = sk.points.at(-1)!.id;
    expect(drag(sk, [p], [15, 5.01])?.target.kind).not.toBe("on");
    const free = drawn((ops) => {
      must(ops.sketch.line({ points: [[0, 5], [40, 5]], connect: false }, meta(ops, "l1")));
      must(ops.sketch.point({ point: [10, 8] }, meta(ops, "a point")));
    });
    expect(drag(free, [free.points.at(-1)!.id], [15, 5.01])?.target).toEqual({ kind: "on", id: "l1" });
  });

  // Value: protects=a dragged line's free end is offered no snap onto the corner its other end is joined at (the end tied
  // there by a Coincident, its line's middle or edge), as upstream's shared point is no target; fails_when=movingPoints
  // excludes only the coincident partners of moving points, not of the ends their curves hold, so the release squashes the
  // line and the snap is refused as collapsing; why_new=/ship red-team note; seam=none; no_claim=none.
  it("offers no snap onto the corner a dragged line's other end is joined at", () => {
    const sk = drawn((ops) => {
      must(ops.sketch.line({ points: [[5, 5], [15, 5]], connect: false }, meta(ops, "l1")));
      // Held, l1's end is tied to l2's start rather than merged with it (upstream #20489).
      must(ops.sketch.constraintFix({ entity: "l1.end" }, meta(ops, "l1's end held")));
      must(ops.sketch.line({ points: [[15, 5], [15, 15]] }, meta(ops, "l2")));
    });
    expect(sk.constraints.some((k) => k.kind.kind === "coincident")).toBe(true);
    const snap = drag(sk, ["l1.start"], [14.7, 5.2]);
    expect(snap?.target.kind === "point" ? snap.target.id : null).not.toBe("l2.start");
    expect(snap && "id" in snap.target ? snap.target.id : null).not.toBe("l2");
  });

  // Value: protects=lining up moves the point level with another but names no constraint, draws one dashed guide per
  // axis, and nothing snaps beyond 6 px; fails_when=alignment adds a constraint or the guide does not end at the snapped
  // point; why_new=drag snapping is new; seam=none; no_claim=suppression (the gesture test).
  it("lines a dragged end up with other points, naming no constraint", () => {
    const sk = twoLines();
    const a = drag(sk, ["l2.end"], [40, 0.35])!;
    expect(a.target).toEqual({ kind: "align" });
    expect(a.at[1]).toBe(0);
    expect(a.guides).toHaveLength(1);
    expect(a.guides[0]![1]).toEqual(a.at);
    expect(releaseConstraint(a)).toBeNull();
    expect(drag(sk, ["l2.end"], [40, 3])).toBeNull();
    // Generated by /ship coverage audit: lined up on both axes at once, level with p1 and plumb with l1's end, the end
    // goes where the two guides cross, and each guide ends there.
    const two = drawn((ops) => {
      must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "l1")));
      must(ops.sketch.point({ point: [20, 5] }, meta(ops, "p1")));
      must(ops.sketch.line({ points: [[30, 20], [40, 30]] }, meta(ops, "l2")));
    });
    const both = drag(two, ["l2.end"], [10.3, 5.4])!;
    expect(both.target).toEqual({ kind: "align" });
    expectClose(both.at, [10, 5], 1e-12);
    expect(both.guides).toEqual([[[20, 5], both.at], [[10, 0], both.at]]);
  });

  // Value: protects=#10086: a centre rectangle's centre, held at the middle of its diagonal, lines up with the origin when
  // dragged rather than snapping to its own diagonal's middle, and moves with the rectangle when its sides are dragged;
  // fails_when=the diagonal stays a target for its own centre, or the centre is not among the moving points;
  // why_new=drag snapping is new; seam=none; no_claim=none.
  it("lines a centre rectangle's centre up with the origin, alone or with its sides", () => {
    const at = (c: [number, number]) =>
      drawn((ops) => must(ops.sketch.rectangleCenter({ center: c, corner: [c[0] + 15, c[1] + 10] }, meta(ops, "a centre rectangle"))));
    const sk = at([30, 0.5]);
    const centre = sk.constraints.find((k) => k.kind.kind === "midpoint")!.kind as { point: string };
    const alone = drag(sk, [centre.point], [30, 0.3])!;
    expect(alone.target).toEqual({ kind: "align" });
    expect(alone.at).toEqual([30, 0]);

    const sides = at([30, 5]);
    const sideLines = sides.curves.filter((c) => !c.construction).map((c) => c.id);
    const { own, exclude } = movingPoints(sides, sideLines);
    expect(own).toContain(centre.point);
    expect(exclude.has(centre.point)).toBe(true);
    const moving = own.map((id) => {
      const p = sides.points.find((q) => q.id === id)!.pos;
      return [id, [p[0], p[1] - 4.7]] as const;
    });
    const snap = findDragSnap(sides, snapCurves(sides), moving, exclude, 0.1)!;
    expect([snap.point, snap.target.kind]).toEqual([centre.point, "align"]);
    expectClose(snap.at, [30, 0], 1e-9);
  });

  // Generated by /ship coverage audit.
  // Value: protects=a corner drawn as two lines (their ends joined by a Coincident: an end held, or a log recorded
  // before upstream #20489 merged such ends) moves as one, so the neighbour's end and its line are no targets of the dragged end;
  // fails_when=movingPoints stops widening the moving set by coincidentGroups, so a corner dragged a little snaps back
  // onto its own partner end (a Coincident with itself on release); why_new=the tests above join no ends by a Coincident
  // the drag does not already move; seam=none; no_claim=points of other sketches.
  it("does not snap a dragged corner to the end joined to it", () => {
    const sk = drawn((ops) => {
      must(ops.sketch.line({ points: [[0, 5], [10, 5]] }, meta(ops, "l1")));
      // Held, l1's end is tied to l2's start rather than merged with it (upstream #20489), as in a log recorded before.
      must(ops.sketch.constraintFix({ entity: "l1.end" }, meta(ops, "l1's end held")));
      must(ops.sketch.line({ points: [[10, 5], [10, 15]] }, meta(ops, "l2, joined to l1's end")));
    });
    expect(sk.constraints.map((k) => k.kind)).toContainEqual({ kind: "coincident", a: "l1.end", b: "l2.start" });
    const { exclude } = movingPoints(sk, ["l1.end"]);
    expect(["l2.start", "l2.end"].every((p) => exclude.has(p))).toBe(true);
    // 0.36 mm (3.6 px) from where the joined ends were: nothing else within reach, so no snap at all.
    expect(drag(sk, ["l1.end"], [10.3, 5.2])).toBeNull();
  });

  // Generated by /ship coverage audit.
  // Value: protects=a circle grabbed alone changes its radius, so it has no point that snaps; with a selection it slides
  // whole, so its centre is no target for the other moving points (src/sketch/drag.ts plan); fails_when=movingPoints
  // gives a lone circle's centre as a moving point (the offset of a snap would bend the radius drag) or leaves a
  // selection's circle a target that moves with the drag; why_new=no test grabs a circle; seam=none; no_claim=arcs (the
  // same curvePoints branch).
  it("snaps nothing for a circle grabbed alone and offers no selection's circle as a target", () => {
    const sk = drawn((ops) => {
      must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "l1")));
      must(ops.sketch.circleCenter({ center: [30, 0], radius: 5 }, meta(ops, "c1")));
    });
    const circle = sk.curves.find((c) => c.type === "circle")!;
    const centre = (circle as { center: string }).center;
    expect(movingPoints(sk, [circle.id]).own).toEqual([]);
    const { own, exclude } = movingPoints(sk, ["l1", circle.id]);
    expect(own).toEqual(["l1.start", "l1.end"]);
    expect(exclude.has(centre)).toBe(true);
    // l1's end moved 0.3 mm from the circle's centre: with the circle selected it moves too, so no Pt snap there.
    const snap = findDragSnap(sk, snapCurves(sk), [["l1.end", [30.3, 0]]], exclude, 0.1);
    expect(snap?.target.kind ?? null).not.toBe("point");
  });
});

describe("vite.config.ts", () => {
  /** The kernel module's name in the texts below. */
  const MODULE = "0123456789abcdef";
  // Value: protects=vite.config.ts settings the app depends on: the root at src/ui and the CAD runtime as a module worker
  // (the kernel is an ES module); fails_when=one of them is dropped (the worker fails to load); why_new=the app build is
  // new; seam=none; no_claim=that the bundle runs (the app-build stage of scripts/test.sh builds it).
  it("keeps the worker settings the runtime needs", () => {
    const c = viteConfig as { root?: string; worker?: { format?: string }; build?: { outDir?: string } };
    expect(c.root).toBe("src/ui");
    expect(c.worker?.format).toBe("es");
    // dist/app, beside the package build's dist/lib and dist/types (docs/library.md), which the app build's
    // emptyOutDir would otherwise delete.
    expect(c.build?.outDir).toBe("../../dist/app");
  });

  // Value: protects=licences.txt names one download per archive of licenses/sources.txt at the release whose tag is
  // lgpl-sources-<12 hex of its sha256>, the names CI uploads; fails_when=a name is parsed from the wrong field, a blank
  // line yields a link, or the tag hash changes; why_new=test.sh checks the tag line only; seam=none; no_claim=the release exists.
  it("links one source archive per line of sources.txt at the release its hash names, and the kernel module's at its own", () => {
    const text = "ffmpeg 66aa https://example.invalid/p\n\n  occt dd11 https://example.invalid/o  \n";
    const tag = "lgpl-sources-" + createHash("sha256").update(text).digest("hex").slice(0, 12);
    const base = "https://github.com/ungerik/NuoCAD/releases";
    const lines = lgplSources(text, MODULE).split("\n");
    expect(lines.filter((l) => l.includes(base))).toEqual([
      `${base}/tag/${tag}`,
      `  ${base}/download/${tag}/ffmpeg.tar.gz`,
      `  ${base}/download/${tag}/occt.tar.gz`,
      `${base}/tag/kernel-${MODULE}`,
      `  ${base}/download/kernel-${MODULE}/nuocad-kernel-${MODULE}-source.tar.gz`,
    ]);
    // The real list: every archive it pins gets its link.
    const real = fs.readFileSync(new URL("../licenses/sources.txt", import.meta.url), "utf8");
    const names = [...lgplSources(real, MODULE).matchAll(/\/download\/lgpl-sources-[0-9a-f]{12}\/(\S+)\.tar\.gz$/gm)].map((m) => m[1]);
    expect(names).toEqual(["occt"]);
  });

  // Value: protects=nuocad.com's licences.txt adds the LGPL 2.1 section 6(c) written offer after the links, with its
  // terms (who may ask, what they get, the cost limit, three years, where to ask) and the source release to name, and a
  // plain build adds none; fails_when=the offer goes, loses a term, names another tag, or shows without being asked
  // for; why_new=the offer is new (Erik, 2026-12-20); seam=none; no_claim=that the plugin passes the flag (the
  // release fixture in scripts/tests/run.sh and test.sh's app build check that).
  it("adds the written offer of source after the links only when asked", () => {
    const text = "occt 66aa https://example.invalid/p\n";
    const tag = "lgpl-sources-" + createHash("sha256").update(text).digest("hex").slice(0, 12);
    expect(lgplSources(text, MODULE)).not.toContain("Written offer");
    const withOffer = lgplSources(text, MODULE, { offer: true });
    expect(withOffer.startsWith(lgplSources(text, MODULE))).toBe(true);
    expect(withOffer.slice(lgplSources(text, MODULE).length)).toBe(`\n${sourceOffer(tag, MODULE)}\n`);
    const offer = sourceOffer(tag, MODULE).replace(/\s+/g, " ");
    expect(offer).toMatch(/^Written offer of source \(LGPL 2\.1, section 6\(c\)\) /);
    for (const term of ["any person who received NuoCAD from nuocad.com", "complete corresponding machine-readable source code",
      "including any changes made to it for NuoCAD", "no more than the cost of performing this distribution",
      "at least three years", "contact@unger.software", "in NuoCAD's kernel module", `name the source releases kernel-${MODULE} and ${tag}.`]) expect(offer).toContain(term);
  });
});

describe("sketch tool logic", () => {
  // Value: protects=refine_snap's later stages: a point on a curve within 5.6 px names "on:<curve>:x,y", a line's
  // midpoint "mid:<line>", a point its id, and the cursor aligns with the tool's previous point (H/V, with a guide);
  // fails_when=the order, a tolerance or the id forms change; why_new=the line tool sends these; seam=none.
  it("snaps onto curves and aligns with the previous point", () => {
    const curves = [{ id: "c1", type: "circle" as const, center: [0, 0] as const, r: 10 }, { id: "l1", type: "line" as const, a: [20, -5] as const, b: [20, 5] as const }];
    const base: SnapInput = { cursor: [10.3, 0.2], px: 0.1, points: [], curves, minor: 1, snapOn: true, suppress: false, midpointsOnly: false };
    const on = snapPoint(base);
    expect(on.label).toBe("On");
    expect(on.ref).toMatch(/^on:c1:/);
    expect(snapPoint({ ...base, cursor: [20.2, 0.3] })).toMatchObject({ label: "Mid", ref: "mid:l1" });
    expect(snapPoint({ ...base, cursor: [5, 30.4], prev: [-7, 30] })).toEqual({ pos: [5, 30], label: "H", guide: [[-7, 30], [5, 30]] });
    expect(snapPoint({ ...base, cursor: [-6.6, 40], prev: [-7, 30] })).toMatchObject({ pos: [-7, 40], label: "V" });
    expect(snapPoint({ ...base, points: [{ id: "p4", pos: [10, 0] }] })).toMatchObject({ label: "Pt", ref: "p4" });
  });

  // Value: protects=sketch_dims.rs: the boxes per tool and stage, typed values deciding the next point, the 2.5° axis
  // snap of a line's free end, where the live boxes sit (sketch_dims.rs in_view: off what they measure, mirrored through
  // the pointer at an edge; the Dimension tool's beside its text at +(18, 10), clear of the pointer, flipped near each
  // edge: dim_view.rs edit_box), and what typed values become (roles, mm and degrees); fails_when=a box, a rule or a role
  // name drifts from upstream, the box size in src/ui/styles/viewport.css drifts from the one placement uses, or the
  // Dimension box sits under the pointer again (it takes the click meant for the second pick or the text's place);
  // why_new=value boxes generalised from the rectangle (the boxes' placement: 2026-10-25 design reviews and Codex);
  // seam=src/ui/styles/viewport.css read as text; no_claim=expressions (not ported), the input's own rendering.
  it("follows sketch_dims.rs for value boxes", () => {
    expect(boxesFor("sketch.line", 1).map((b) => b.label)).toEqual(["Length", "Angle"]);
    expect(boxesFor("sketch.arc.center_point", 2).map((b) => b.label)).toEqual(["Sweep"]);
    expect(boxesFor("sketch.point", 0)).toEqual([]);
    const locked = (label: DimBox["label"], kind: DimBox["kind"], text: string): DimBox => ({ label, kind, text, locked: true });
    const e = effective("sketch.line", [[0, 0]], [locked("Length", "length", "10"), locked("Angle", "angle", "90")], [3, 1]);
    expect(e[0]).toBeCloseTo(0, 9);
    expect(e[1]).toBeCloseTo(10, 9);
    expect(effective("sketch.rectangle.two_point", [[0, 0]], [locked("Width", "length", "30 mm")], [-5, 4])).toEqual([-30, 4]);
    const flat = placed("sketch.line", [[0, 0]], [], { pos: [10, 0.3] }).pos; // within 2.5°: horizontal
    expect(flat[1]).toBe(0);
    expect(flat[0]).toBeCloseTo(Math.hypot(10, 0.3), 12);
    expect(placed("sketch.line", [[0, 0]], [], { pos: [10, 0.3], ref: "p2" })).toEqual({ pos: [10, 0.3], ref: "p2" }); // a snapped point stays
    expect(snapAxis(Math.PI / 2 + 0.01)).toBe(Math.PI / 2);
    expect(axisAligned([0, 0], [0, 5])).toBe(false);
    const lv = live("sketch.circle.center", [[0, 0]], [3, 4], 0.1);
    expect(lv[0]!.value).toBe(10);
    expect(dimensionsOf([locked("Diameter", "length", "12 mm"), { label: "Angle", kind: "angle", text: "5 deg", locked: false }])).toEqual({ diameter: 12 });
    expect(validateBoxes([locked("Width", "length", "-2")])).toContain("positive");
    expect(validateBoxes([locked("Sweep", "angle", "360")])).toContain("Sweep");
    // A drawing tool's box (upstream's 76 × 24 px, the size src/ui/styles/viewport.css gives .valuebox) sits at
    // +(-34, -11) from what it measures, mirrored through the pointer where it would leave the drawing area (in_view,
    // #2201), else pushed inside.
    const area = { width: 800, height: 600 };
    const css = /\.valuebox \{([^}]*)\}/.exec(fs.readFileSync(new URL("../src/ui/styles/viewport.css", import.meta.url), "utf8"))![1]!;
    const px = (prop: string) => Number(new RegExp(`(?:^|[;\\s])${prop}:\\s*(\\d+)px`).exec(css)?.[1]);
    expect({ width: px("width"), height: px("height") }).toEqual(VALUE_BOX);
    expect(valueBoxAt({ x: 400, y: 300 }, area)).toEqual({ left: 366, top: 289 });
    // Mirrored to 688, where its 110 px reach still holds the pointer: beside it on the left (off_pointer, #12208).
    expect(valueBoxAt({ x: 790, y: 300 }, area, { x: 760, y: 300 })).toEqual({ left: 638, top: 287 });
    expect(valueBoxAt({ x: 790, y: 300 }, area)).toEqual({ left: 724, top: 289 }); // no pointer: pushed inside
    // The Dimension tool's sits 30 px from the pointer (dim_view.rs edit_anchor, #11057), on its other side near each
    // edge, so it never covers the pointer; pinned, over its text at -(45, 11).
    const covers = (p: { x: number; y: number }, b: { left: number; top: number }) => p.x >= b.left && p.x <= b.left + DIM_EDITOR.width && p.y >= b.top && p.y <= b.top + DIM_EDITOR.height;
    for (const [p, box] of [
      [{ x: 400, y: 300 }, { left: 430, top: 330 }],
      [{ x: 790, y: 595 }, { left: 670, top: 543 }],
      [{ x: 790, y: 300 }, { left: 670, top: 330 }],
      [{ x: 400, y: 595 }, { left: 430, top: 543 }],
      [{ x: 5, y: 3 }, { left: 35, top: 33 }],
    ] as const) {
      expect(dimensionBoxAt(p, true, area)).toEqual(box);
      expect(covers(p, dimensionBoxAt(p, true, area))).toBe(false);
    }
    expect(dimensionBoxAt({ x: 400, y: 300 }, false, area)).toEqual({ left: 355, top: 289 });
  });

  const sketch: SketchView = {
    stepId: "s",
    frame: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] },
    points: [{ id: "origin", pos: [0, 0], fixed: true }, { id: "p1", pos: [10, 0], fixed: false }, { id: "p2", pos: [10, 10], fixed: false }],
    curves: [{ id: "l1", type: "line", start: "p1", end: "p2", construction: false }, { id: "c1", type: "circle", center: "origin", r: 3, construction: false }],
    constraints: [
      { id: "k1", kind: { kind: "vertical", curve: "l1" }, driven: false },
      { id: "k2", kind: { kind: "length", curve: "l1", value: 10 }, driven: false },
      { id: "k3", kind: { kind: "diameter", curve: "c1", value: 6 }, driven: true },
    ],
    closed: false,
    finished: false,
    report: { status: "ok", dof: 2, redundant: [], conflicting: [], solver: "solidcraft" },
    profiles: [{ outer: [[-5, -5], [5, -5], [5, 5], [-5, 5]], holes: [[[-1, -1], [1, -1], [1, 1], [-1, 1]]], curves: ["a"], pick: { curves: ["a"] }, material: true, area: 96 }],
  };
  const project = (p: readonly [number, number]) => ({ x: p[0] * 10, y: -p[1] * 10 });

  // Value: protects=viewport.rs Sketch status: the open sketch's line counts its freedom as soon as it has geometry,
  // standalone points included, and says "no geometry yet" only while nothing but the origin is in it; fails_when=a
  // sketch of placed points reads "no geometry yet" while it has degrees of freedom; why_new=2026-10-25 design review;
  // seam=none; no_claim=the line's colour.
  it("counts standalone points in the sketch status line", () => {
    const report = { status: "ok" as const, dof: 0, redundant: [], conflicting: [], solver: "solidcraft" };
    const origin = { id: "origin", pos: [0, 0] as const, fixed: true };
    expect(dofLine("Sketch1", { curves: [], points: [origin], report })).toBe("Sketch1 — no geometry yet");
    expect(dofLine("Sketch1", { curves: [], points: [origin, { id: "p1", pos: [5, 5], fixed: false }], report: { ...report, dof: 2 } })).toBe("Sketch1 — 2 degrees of freedom");
    expect(dofLine("Sketch2", sketch)).toBe("Sketch2 — 2 degrees of freedom");
    expect(dofLine("Sketch2", { ...sketch, report: { ...sketch.report, status: "failed" } })).toBe("Sketch2 — constraints conflict");
    // A solve that failed for another reason than a conflict: the palette's line has it as its tooltip.
    const missed = { ...sketch, report: { ...sketch.report, status: "failed" as const, reason: "the solution misses k1 by 0.25 mm" } };
    expect(dofLine("Sketch2", missed)).toBe("Sketch2 — does not solve");
    expect(sketchStatus(missed as SketchView)).toEqual({ text: "Does not solve", done: false, error: true, reason: "the solution misses k1 by 0.25 mm" });
  });

  // Value: protects=viewport.rs pick for sketch entities (points before curves, 8 + 2 px and 6 + 2 px), the profile
  // under a sketch point (a hole is not its profile), and a three-point arc's sense; fails_when=the order or the
  // tolerances change, or the arc preview draws an arc the command refuses (its own circumcircle took a 1e9 mm circle);
  // why_new=the sketch tools pick entities (the refusal rows: /ship review, the shared circumcircle); seam=none.
  it("picks points before curves, profiles without their holes, and arcs through their middle point", () => {
    expect(pickSketch(sketch, project, 101, -5)).toEqual({ kind: "point", id: "p1" });
    expect(pickSketch(sketch, project, 106, -50)).toEqual({ kind: "curve", id: "l1" });
    expect(pickSketch(sketch, project, 120, -50)).toBeNull();
    expect(pickSketch(sketch, project, 30, 0, { points: false })).toEqual({ kind: "curve", id: "c1" });
    expect(profileAt(sketch, [3, 3])).toBe(0);
    expect(profileAt(sketch, [0.5, 0])).toBeNull();
    const arc = arcThrough([10, 0], [-10, 0], [0, -10])!;
    expect(Math.min(...arc.map((p) => p[1]))).toBeCloseTo(-10, 6); // through the lower half
    // No preview where sketch.arc.three_point refuses: collinear points, or a circle wider than the modelling range.
    expect(arcThrough([10, 0], [-10, 0], [0, 0])).toBeNull();
    expect(arcThrough([10, 0], [-10, 0], [0, -1e-7])).toBeNull();
  });

  // Value: protects=dim_view.rs text forms ("12.50 mm", "R…", "⌀…", "30.0°", driven in brackets), a dimension's text at
  // its stored position, and glyphs kept clear of each other and of dimension texts; fails_when=formats or the
  // placement rule drift; why_new=sketch annotations are new; seam=none.
  it("lays out dimensions and glyphs", () => {
    expect(dimensionText({ kind: "radius", curve: "c", value: 2.5 }, false)).toBe("R2.50 mm");
    expect(dimensionText({ kind: "diameter", curve: "c", value: 6 }, true)).toBe("(\u23006.00 mm)");
    expect(dimensionText({ kind: "angle", a: "l1", b: "l2", value: Math.PI / 6 }, false)).toBe("30.0°");
    const placedAt = { ...sketch, constraints: [{ ...sketch.constraints[1]!, textAt: [14, 5] as const }] };
    const d = layoutDimensions(placedAt, project, 0.1);
    expect(d[0]!.at).toEqual({ x: 140, y: -50 });
    expect(d[0]!.lines.length).toBe(3); // two extension lines and the dimension line
    const glyphs = layoutGlyphs({ ...sketch, constraints: [sketch.constraints[0]!, { id: "k4", kind: { kind: "vertical", curve: "l1" }, driven: false }] }, project);
    expect(glyphs).toHaveLength(2);
    expect(Math.hypot(glyphs[0]!.x - glyphs[1]!.x, glyphs[0]!.y - glyphs[1]!.y)).toBeGreaterThan(15);
  });

  // Value: protects=upstream #3393 (dims.rs, ported at e94900933daf): a radius or diameter whose arrow lies past an arc's
  // ends gets the arc continued from the nearer end round to the arrow and 4 px past it; on the arc, or on a circle,
  // nothing is added; fails_when=the arrow points at empty space, or the extension starts at the farther end;
  // why_new=solidcraft sync to e94900933daf; seam=none.
  it("continues an arc to a radius arrow past its ends", () => {
    const quarter: SketchView = {
      ...sketch,
      points: [{ id: "origin", pos: [0, 0], fixed: true }, { id: "a1.start", pos: [10, 0], fixed: false }, { id: "a1.end", pos: [0, 10], fixed: false }],
      curves: [{ id: "a1", type: "arc", center: "origin", start: "a1.start", end: "a1.end", reversed: false, construction: false }],
      constraints: [{ id: "k1", kind: { kind: "radius", curve: "a1", value: 10 }, driven: false, textAt: [-20 * Math.SQRT1_2, 20 * Math.SQRT1_2] }],
      profiles: [],
    };
    const id = (p: readonly [number, number]) => ({ x: p[0], y: p[1] });
    const past = layoutDimensions(quarter, id, 0.1)[0]!.arcs;
    expect(past).toHaveLength(1);
    expect(past[0]![0]!.x).toBeCloseTo(0, 9);
    expect(past[0]![0]!.y).toBeCloseTo(10, 9);
    const last = past[0]!.at(-1)!;
    expect(Math.atan2(last.y, last.x)).toBeCloseTo(0.75 * Math.PI + 0.4 / 10, 9);
    // Before the start, from the arrow to the start; on the arc, nothing; a diameter extends towards both arrows.
    const toStart = arcExtension([0, 0], 10, 0, Math.PI / 2, -Math.PI / 4, 0.4)!.at(-1)!;
    expect(toStart[0]).toBeCloseTo(10, 9);
    expect(toStart[1]).toBeCloseTo(0, 9);
    expect(arcExtension([0, 0], 10, 0, Math.PI / 2, Math.PI / 4, 0.4)).toBeNull();
    const dia = { ...quarter, constraints: [{ ...quarter.constraints[0]!, kind: { kind: "diameter" as const, curve: "a1", value: 20 } }] };
    expect(layoutDimensions(dia, id, 0.1)[0]!.arcs).toHaveLength(2);
  });

  // Value: protects=an ellipse's radius dimension points at the vertex across its major axis, on the label's side;
  // fails_when=it is drawn as a circle's, the tip at the minor radius along 45° (inside the ellipse, at nothing);
  // why_new=code review of #21; seam=none; no_claim=the label's text.
  it("points an ellipse's radius arrow at the vertex across its major axis", () => {
    const oval = (textAt: [number, number] | null): SketchView => ({
      ...sketch,
      points: [{ id: "e1.center", pos: [0, 0], fixed: false }, { id: "e1.major", pos: [0, 20], fixed: false }],
      curves: [{ id: "e1", type: "ellipse", center: "e1.center", major: "e1.major", r: 5, construction: false }],
      constraints: [{ id: "k1", kind: { kind: "radius", curve: "e1", value: 5 }, driven: false, ...(textAt ? { textAt } : {}) }],
      profiles: [],
    });
    const id = (p: readonly [number, number]) => ({ x: p[0], y: p[1] });
    // Major axis along +y: the vertex across is (-5, 0) by default, (5, 0) with the label on that side.
    for (const [textAt, tip] of [[null, [-5, 0]], [[12, 3], [5, 0]]] as const) {
      const d = layoutDimensions(oval(textAt as [number, number] | null), id, 0.1)[0]!;
      expect(d.arrows).toHaveLength(1);
      expect(d.arrows[0]![0]!.x).toBeCloseTo(tip[0], 9);
      expect(d.arrows[0]![0]!.y).toBeCloseTo(tip[1], 9);
      expect(d.arcs).toEqual([]);
    }
  });

  // Value: protects=upstream #3267 and #3198 (ported at e94900933daf): a finished sketch shows the points no curve uses
  // (not the origin, not a curve's ends), and Look At centres on the sketch's geometry, zooming out to fit but never in;
  // a sketch without geometry keeps its plane's origin; fails_when=a placed point vanishes after Finish, Look At zooms
  // into a small sketch, or a sketch drawn away from the origin stays out of view; why_new=solidcraft sync to
  // e94900933daf; seam=none.
  it("shows finished sketches' standalone points and looks at a sketch's geometry", () => {
    const placedPoint: SketchView = {
      ...sketch,
      points: [{ id: "origin", pos: [0, 0], fixed: true }, { id: "l1.start", pos: [0, 0], fixed: false }, { id: "l1.end", pos: [9, 0], fixed: false }, { id: "p1", pos: [5, 4], fixed: false }],
      curves: [{ id: "l1", type: "line", start: "l1.start", end: "l1.end", construction: false }],
      constraints: [],
    };
    expect(standalonePoints(placedPoint).map((p) => p.id)).toEqual(["p1"]);
    const to = { ...DEFAULT_CAMERA, target: [0, 0, 0] as V3, distance: 60 };
    const small = ontoSketch(to, [[100, 100, 0], [104, 103, 0], [100, 103, 0], [104, 100, 0]], 4 / 3);
    expect(small.target).toEqual([102, 101.5, 0]);
    expect(small.distance).toBe(60); // it fits already: the zoom stays
    expect(ontoSketch(to, [[-500, -500, 0], [500, 500, 0], [-500, 500, 0], [500, -500, 0]], 4 / 3).distance).toBeGreaterThan(60);
    expect(ontoSketch(to, [], 4 / 3)).toBe(to);
  });

  // Value: protects=tools.rs constraint_preselection: a complete selection applies at once in the command's shape (three
  // or more curves for Equal as one list, upstream #4985); anything incomplete or mixed starts the tool instead;
  // fails_when=a partial selection runs, or Equal over three curves falls back to the tool; seam=none.
  it("applies a complete constraint preselection at once", () => {
    const curve = (id: string) => ({ kind: "skcurve", id });
    expect(preselectionCall("sketch.constraint.equal", [curve("l1"), curve("l3"), curve("c1")])).toEqual({ op: "sketch.edit", command: "sketch.constraint.equal", params: { curves: ["l1", "l3", "c1"] } });
    expect(preselectionCall("sketch.constraint.equal", [curve("l1"), curve("l3")])).toBeNull(); // two go through the tool
    expect(preselectionCall("sketch.constraint.equal", [curve("l1"), curve("l3"), { kind: "skpoint", id: "p1" }])).toBeNull();
    expect(preselectionCall("sketch.constraint.horizontal_vertical", [{ kind: "skcurve", id: "l1" }])).toEqual({ op: "sketch.edit", command: "sketch.constraint.horizontal_vertical", params: { line: "l1" } });
    expect(preselectionCall("sketch.constraint.midpoint", [{ kind: "skcurve", id: "l1" }, { kind: "skpoint", id: "p3" }])).toEqual({ op: "sketch.edit", command: "sketch.constraint.midpoint", params: { point: "p3", line: "l1" } });
    expect(preselectionCall("sketch.constraint.coincident", [{ kind: "skpoint", id: "p1" }])).toBeNull();
    expect(preselectionCall("sketch.constraint.parallel", [{ kind: "skcurve", id: "l1" }, { kind: "skcurve", id: "l2" }])).toBeNull();
    expect(preselectionCall("sketch.constraint.fix", [{ kind: "body", id: "B" }])).toBeNull();
  });
});

describe("command model", () => {
  // Value: protects=the S box ranking (prefix 1000−len > word start 800 > substring 600 > letters in order) and the
  // promoted toolbar buttons per panel; fails_when=scores or panel defaults drift from upstream; why_new=toolbar and
  // S box are new; seam=none; no_claim=user customisation of panels (not ported).
  it("scores and promotes as upstream", () => {
    expect(matchScore("Fillet", "fil")).toBe(1000 - 6);
    expect(matchScore("Offset Plane", "pla")).toBe(800);
    expect(matchScore("Midplane", "pla")).toBe(600);
    expect(matchScore("Fillet", "flt")).toBeGreaterThan(0);
    expect(matchScore("Fillet", "xyz")).toBe(0);
    expect(searchCommands("fil", (id) => id === "solid.fillet", [])[0]!.id).toBe("solid.fillet");
    expect(searchCommands("", () => false, ["solid.extrude"])[0]!.id).toBe("solid.extrude");
    expect(promoted("SOLID", "CREATE").map((c) => c.id)).toEqual(["sketch.create", "solid.extrude", "solid.revolve", "solid.sweep"]);
    expect(promoted("SKETCH", "CREATE").map((c) => c.id)).toContain("sketch.rectangle.two_point");
    expect(promoted("SKETCH", "FINISH SKETCH").map((c) => c.id)).toEqual(["sketch.finish", "sketch.cancel"]);
    // The in-scope ids of the vendored registry at ca999a7d, canvas.* (canvas.decal since 2026-12-14), the three
    // assembly.intended_contact.* ids (2026-12-18) and appearance.* (2026-12-20) included, and NuoCAD's own
    // (src/ops/own-commands.ts).
    // At ca999a7d the joints that came into scope on 2027-01-01 and measurement.* (2027-01-02).
    expect(COMMANDS.length).toBe(606 + OWN_COMMANDS.length);
  });

  // Value: protects=implemented commands with a ribbon place sit on a drawn panel (OLD_PLACES keeps Project, Intersect,
  // Include 3D in SKETCH › CREATE); core commands keep their names; fails_when=OLD_PLACES is dropped or misspelt and the
  // three land in REFERENCE, which no toolbar panel shows; why_new=registry moved to 54dafd85; seam=none; no_claim=stage
  // 2's ribbon from upstream's SECTIONS.
  it("keeps every implemented command on a panel the toolbar draws", () => {
    const drawn = new Set([...SOLID_PANELS.map((p) => `SOLID/${p}`), ...SKETCH_PANELS.map((p) => `SKETCH/${p}`)]);
    const offToolbar = [...IMPLEMENTED].filter((id) => !drawn.has(`${BY_ID.get(id)!.tab}/${BY_ID.get(id)!.panel}`));
    // Placeless upstream too (no `.at(…)`): reached from menus, keys and the S box. Upstream's INSERT › FILES panel
    // (Save As Mesh) is NuoCAD's app bar File menu: no toolbar tab draws INSERT.
    const fileMenu = (id: string) => BY_ID.get(id)!.tab === "INSERT" && BY_ID.get(id)!.panel === "FILES";
    expect(offToolbar.filter((id) => !fileMenu(id)).map((id) => [id, BY_ID.get(id)!.tab]).filter(([, tab]) => tab !== "")).toEqual([]);
    expect(offToolbar.filter(fileMenu)).toEqual(["file.save_mesh"]);
    expect(panelCommands("SKETCH", "CREATE").map((c) => c.id)).toEqual(expect.arrayContaining(["sketch.project", "sketch.intersect", "sketch.include_3d"]));
    expect(BY_ID.get("sketch.inspect")).toMatchObject({ tab: "SKETCH", panel: "INSPECT" });
    expect(["sketch.cancel", "sketch.drag", "sketch.break_link"].map(commandLabel)).toEqual(["Cancel Sketch", "Drag Sketch Geometry", "Break Link"]);
  });

  // Value: protects=a panel's buttons are the ones upstream's SECTIONS promotes (54dafd85), so the commands a person
  // uses most are a click away; fails_when=the panel promotes by registry order, which at 54dafd85 puts unported
  // commands (Blend Curve, Merge Lines, Curvature Comb, Finger Joint) first and drops Cancel Sketch; why_new=registry
  // moved to 54dafd85 (2026-12-07 ship review); seam=none; no_claim=the panel names, which stage 2 takes from SECTIONS.
  it("promotes the buttons upstream's SECTIONS name, all of them implemented in the sketch panels", () => {
    const ids = (tab: string, panel: string) => promoted(tab, panel).map((c) => c.id);
    expect(ids("SKETCH", "MODIFY")).toEqual(["sketch.trim", "sketch.offset", "sketch.fillet"]);
    expect(ids("SKETCH", "INSPECT")).toEqual(["sketch.inspect"]);
    expect(ids("SKETCH", "FINISH SKETCH")).toEqual(["sketch.finish", "sketch.cancel"]);
    expect(ids("SOLID", "MODIFY")).toEqual(["solid.fillet", "solid.chamfer", "solid.shell", "solid.press_pull"]);
    const unported = SKETCH_PANELS.flatMap((p) => ids("SKETCH", p)).filter((id) => !IMPLEMENTED.has(id));
    // Every sketch panel promotes only working commands (SKETCH › INSERT: Insert DXF and Insert SVG).
    expect(unported).toEqual([]);
  });

  // Value: protects=upstream #3940, #2758 and #3356 (ported at e94900933daf): Solve Sketch is for agents only and never
  // offered in command search; a ribbon tooltip carries the written help under the name or the reason it is disabled,
  // and a strip wider than its place scrolls sideways with a plain vertical wheel; fails_when=sketch.solve shows in the S
  // box, the help goes missing, or a vertical wheel does nothing; why_new=solidcraft sync to e94900933daf; seam=none;
  // no_claim=the tooltip's styling (native titles; upstream dims the help).
  it("hides agent-only commands, adds written help to tooltips and scrolls strips with the wheel", () => {
    expect(BY_ID.has("sketch.solve")).toBe(true);
    expect(searchCommands("solve", () => true, []).map((c) => c.id)).not.toContain("sketch.solve");
    expect(searchCommands("", () => true, ["sketch.solve"]).map((c) => c.id)).not.toContain("sketch.solve");
    expect(tooltip(BY_ID.get("solid.extrude")!, null)).toBe(`Extrude  (E)\n\n${COMMAND_HELP["solid.extrude"]}`);
    expect(tooltip(BY_ID.get("solid.shell")!, "not ported yet")).toMatch(/not ported yet\n\nHollows out a solid/);
    expect(tooltip(BY_ID.get("sketch.line")!, null)).toBe("Line  (L)");
    const strip = { scrollLeft: 0 };
    scrollSideways({ deltaX: 0, deltaY: 40, currentTarget: strip });
    scrollSideways({ deltaX: 30, deltaY: 5, currentTarget: strip }); // a sideways swipe scrolls by itself
    expect(strip.scrollLeft).toBe(40);
  });

  // Value: protects=a command id, an id with JSON, a label with JSON (upstream's own placeholder example, which fails
  // upstream) and a label search all resolve; fails_when=the head split or the label fallback changes; why_new=the
  // command line is new; seam=none; no_claim=command history (upstream keeps none either).
  it("parses command lines", () => {
    expect(parseCommandLine("solid.extrude")).toEqual({ id: "solid.extrude", json: null });
    expect(parseCommandLine('Extrude {"distance": 20}')).toEqual({ id: "solid.extrude", json: '{"distance": 20}' });
    expect(parseCommandLine('solid.extrude{"distance":5}')).toEqual({ id: "solid.extrude", json: '{"distance":5}' });
    expect(parseCommandLine("2-point rect").id).toBe("sketch.rectangle.two_point");
    expect(parseCommandLine("no such thing").id).toBeNull();
  });
});

describe("orbit camera", () => {
  // Value: protects=the camera conventions of render/camera.rs (Z up, home from the front-right-top corner, a right-
  // handed screen basis, zoom about a fixed anchor, 1:1 pan, adaptive grid steps, short-way yaw interpolation);
  // fails_when=a sign or factor changes; why_new=the viewport is new; seam=none; no_claim=perspective
  // (tests/ui-view-settings.test.ts).
  it("keeps upstream's conventions", () => {
    const b = back(HOME);
    expect(b[0]).toBeCloseTo(1 / Math.sqrt(3), 4);
    expect(b[1]).toBeCloseTo(-1 / Math.sqrt(3), 4);
    expect(b[2]).toBeCloseTo(1 / Math.sqrt(3), 4);
    const { right, up } = axes(HOME);
    expect(dot(right, up)).toBeCloseTo(0, 12);
    expect(dot(cross(right, up), b)).toBeCloseTo(1, 12); // right × up = toward the viewer
    expect(up[2]).toBeGreaterThan(0);
    const back2 = lookFrom(b);
    expect(back2.yaw).toBeCloseTo(HOME.yaw, 9);
    expect(back2.pitch).toBeCloseTo(HOME.pitch, 9);

    // The anchor keeps its place on screen: its offset from the target, in half-heights, does not change.
    const anchor = [30, -10, 5] as const;
    const z = zoomAt(DEFAULT_CAMERA, 0.5, anchor);
    const screen = (c: typeof DEFAULT_CAMERA) => {
      const a = axes(c), d = sub(anchor, c.target);
      return [dot(d, a.right) / halfHeight(c), dot(d, a.up) / halfHeight(c)];
    };
    expect(screen(z)[0]).toBeCloseTo(screen(DEFAULT_CAMERA)[0]!, 9);
    expect(screen(z)[1]).toBeCloseTo(screen(DEFAULT_CAMERA)[1]!, 9);
    expect(z.distance).toBe(100);
    const p = pan(DEFAULT_CAMERA, 10, 0, 800);
    expect(Math.hypot(...sub(p.target, DEFAULT_CAMERA.target))).toBeCloseTo((2 * halfHeight(DEFAULT_CAMERA) * 10) / 800, 9);

    expect(gridStep(80)).toEqual({ minor: 5, major: 25 });
    expect(gridStep(13)).toEqual({ minor: 1, major: 5 });
    expect(gridStep(0.25).minor).toBeCloseTo(0.02, 12);
    const mid = interpolate({ ...DEFAULT_CAMERA, yaw: 3 }, { ...DEFAULT_CAMERA, yaw: -3 }, 0.5);
    expect(Math.abs(Math.cos(mid.yaw) - Math.cos(Math.PI))).toBeLessThan(1e-9); // across ±π, not through 0
  });
});

describe("icons", () => {
  const tables = ICON_TABLES;
  // Value: protects=icon roles become theme colours, accents replace the active roles, aliases resolve, and the gap
  // role erases through a mask; and every toolbar command's icon exists in the vendored set; fails_when=a role table
  // or the vendored icons drift from the commands; why_new=icons are vendored with the UI; seam=none; no_claim=pixel
  // equality with upstream's rasteriser.
  it("recolours roles and resolves every command icon", () => {
    expect(resolveIcon("sketch_rect_pattern", tables)).toEqual({ master: "pattern_rect", accent: "sketch" });
    expect(resolveIcon("rect", tables).accent).toBe("sketch");
    expect(resolveIcon("extrude", tables).accent).toBeUndefined();
    const raw = '<svg viewBox="0 0 64 64"><title>T</title><path d="M0 0" fill="#34465b"/><path d="M1 1" fill="#236ead"/><circle r="2" fill="#ffffff"/></svg>';
    const dark = renderIcon(raw, { dark: true, uid: "t" });
    expect(dark).toContain('fill="#1f2021"'); // the ink role, near-black on dark since 54dafd85
    expect(dark).toContain('fill="#2976b8"');
    expect(dark).not.toContain("<title>");
    expect(dark).toMatch(/<mask id="t-gap1"[^>]*>.*fill="#000000".*<\/mask><g mask="url\(#t-gap1\)">/);
    expect(renderIcon(raw, { dark: false, accent: "sketch", uid: "u" })).toContain('fill="#057f45"');
    const masters = (dir: string): Set<string> => new Set(fs.readdirSync(path.join(dir, "svg")).flatMap((d) => fs.readdirSync(path.join(dir, "svg", d)).map((f) => f.replace(/\.svg$/, ""))));
    const vendored = masters(ICONS);
    const own = masters(OWN_ICONS);
    // Every in-scope command draws a real icon: its master is vendored, or NuoCAD draws its own for a master upstream's
    // brand licence keeps out (src/ui/assets/icons-nuocad/README.md).
    const missing = COMMANDS.filter((c) => c.icon !== "placeholder" && !vendored.has(resolveIcon(c.icon, tables).master) && !own.has(resolveIcon(c.icon, tables).master));
    expect(missing.map((c) => `${c.id} (${resolveIcon(c.icon, tables).master})`)).toEqual([]);
    // Upstream names an icon for every in-scope command: a placeholder means the extractor missed how a command is built
    // (gen-ui-assets.ts reads `CommandSpec::new(` and the Construction Line family's `variant!(`; 2026-12-08 ship review).
    expect(COMMANDS.filter((c) => c.icon === "placeholder").map((c) => c.id)).toEqual([]);
  });

  // Value: protects=NuoCAD's own icons stand in only where upstream's brand licence keeps a master out or for NuoCAD's
  // own commands (src/ops/own-commands.ts), are drawing only, and each is used; fails_when=a vendoring run brings in a
  // master NuoCAD also draws (delete NuoCAD's), or a drawing goes unused or carries markup beyond drawing; why_new=NuoCAD
  // draws its own icons; seam=none; no_claim=how the drawings look (TODOS "Review NuoCAD's own icons").
  it("draws NuoCAD's own icons only for masters the brand licence keeps out, and for its own commands", () => {
    const notVendored = /not vendored, \d+ masters[^:]*:([^]*)$/.exec(fs.readFileSync(path.join(ICONS, "SOURCE.md"), "utf8"))![1]!;
    // NuoCAD's own commands draw their own icon too: upstream has no master for them.
    const listed = new Set([...[...notVendored.matchAll(/`([a-z]+\/[a-z0-9_]+)`/g)].map((m) => m[1]!), ...OWN_COMMANDS.map((c) => `model/${c.icon}`)]);
    const own = fs.readdirSync(path.join(OWN_ICONS, "svg")).flatMap((d) => fs.readdirSync(path.join(OWN_ICONS, "svg", d)).map((f) => `${d}/${f.replace(/\.svg$/, "")}`));
    expect(own.length).toBeGreaterThan(0);
    expect(own.filter((m) => !listed.has(m))).toEqual([]);
    const used = new Set(COMMANDS.map((c) => resolveIcon(c.icon, tables).master));
    expect(own.filter((m) => !used.has(m.split("/")[1]!))).toEqual([]);
    for (const m of own) expect(iconMarkupProblems(fs.readFileSync(path.join(OWN_ICONS, "svg", `${m}.svg`), "utf8")), m).toEqual([]);
    const readme = fs.readFileSync(path.join(OWN_ICONS, "README.md"), "utf8");
    for (const m of own) expect(readme, m).toContain(`svg/${m}.svg`);
  });

  // Value: protects=<Icon> loads NuoCAD's own masters next to the vendored ones (Icon.tsx's second glob), so the commands
  // they serve do not draw the placeholder; fails_when=the icons-nuocad glob is dropped or its path drifts; why_new=
  // NuoCAD draws its own icons; seam=none; no_claim=the order when both sets hold a master (the test above forbids it).
  it("draws NuoCAD's own master in <Icon>, a vendored one beside it, and the placeholder for an unknown id", () => {
    const uids = (html: string) => html.replace(/(id="|url\(#)[a-z0-9]+-gap/g, "$1U-gap");
    const drawnBy = (id: string, master: string) => {
      const dir = fs.existsSync(path.join(OWN_ICONS, "svg/model", `${master}.svg`)) ? OWN_ICONS : ICONS;
      const raw = fs.readFileSync(path.join(dir, "svg/model", `${master}.svg`), "utf8");
      const accent = resolveIcon(id, tables).accent;
      return uids(renderIcon(raw, { dark: true, uid: "x", ...(accent ? { accent } : {}) }));
    };
    const icon = (id: string) => uids(renderToStaticMarkup(createElement(Icon, { id, size: 32, dark: true })));
    for (const id of ["c_pierce", "sketch3d"]) {
      expect(icon(id), id).toContain(drawnBy(id, id));
      expect(icon(id), id).not.toContain(drawnBy("placeholder", "placeholder"));
    }
    expect(icon("extrude")).toContain(drawnBy("extrude", "extrude"));
    expect(icon("no_such_icon")).toContain(drawnBy("placeholder", "placeholder"));
  });
});

describe("dialog calls", () => {
  const extrude = { kind: "extrude" as const, sketch: "S1", profiles: [{ curves: ["l1", "l2", "l3", "l4"] }], distance: "10 mm", direction: "one" as const, reverse: false };
  const profiles = [{ curves: ["l1", "l2", "l3", "l4"] }];
  // Value: protects=the op each dialog state produces (upstream's apply_commands): symmetric and reversed extents, a
  // negative distance flips the side, the picked profiles go as {curves} picks, an edit amends and clears dropped keys
  // with null, an empty box or no profile is a reason not a call (other text goes as an expression); fails_when=a field maps to the wrong param;
  // why_new=dialogs are new; seam=none; no_claim=preview.
  it("builds extrude and fillet calls", () => {
    expect(extrudeCall(extrude)).toEqual({ op: "solid.extrude", params: { sketch: "S1", distance: 10, profiles } });
    expect(extrudeCall({ ...extrude, direction: "symmetric" })).toEqual({ op: "solid.extrude", params: { sketch: "S1", distance: 10, extent: "symmetric", profiles } });
    expect(extrudeCall({ ...extrude, reverse: true })).toEqual({ op: "solid.extrude", params: { sketch: "S1", distance: 10, direction: "negative", profiles } });
    expect(extrudeCall({ ...extrude, distance: "-4" })).toEqual({ op: "solid.extrude", params: { sketch: "S1", distance: 4, direction: "negative", profiles } });
    expect(extrudeCall({ ...extrude, distance: "0" })).toBe("extrude distance is zero");
    // Text that is not a plain length goes as an expression, as typed (decision 50); an empty box is a reason.
    expect(extrudeCall({ ...extrude, distance: " d1*2 " })).toEqual({ op: "solid.extrude", params: { sketch: "S1", distance: "d1*2", profiles } });
    expect(typeof extrudeCall({ ...extrude, distance: "  " })).toBe("string");
    expect(typeof extrudeCall({ ...extrude, sketch: null, profiles: [] })).toBe("string");
    expect(extrudeCall({ ...extrude, profiles: [] })).toContain("select a profile");
    expect(extrudeCall({ ...extrude, editing: "E1" })).toEqual({ op: "amend", stepId: "E1", params: { distance: 10, extent: null, direction: null, profiles } });
    const edge = { body: "Body1", index: 3, ref: { step: "E1", role: "side:l1|side:l2" }, label: "Body1 · edge 4" };
    expect(filletCall({ kind: "fillet", edges: [], radius: "2" })).toBe("select edges first");
    expect(filletCall({ kind: "fillet", edges: [edge], radius: "2 mm" })).toEqual({ op: "solid.fillet", params: { edges: [edge.ref], radius: 2 } });
    expect(filletCall({ kind: "fillet", edges: [edge], radius: "2", editing: "F1" })).toEqual({ op: "amend", stepId: "F1", params: { edges: [edge.ref], radius: 2 } });
    expect(typeof filletCall({ kind: "fillet", edges: [edge], radius: "0" })).toBe("string");
  });
});

describe("timeline features", () => {
  // Value: protects=the timeline folds a sketch's own steps into one Sketch item (upstream's timeline holds one
  // feature per sketch), numbers items per kind, skips retracted steps, and the extrude dialog's default profile is
  // the last finished sketch no extrude uses; fails_when=sketch ops appear as items or a consumed sketch is offered
  // again; why_new=timeline is new; seam=the runtime protocol; no_claim=rollback (not ported).
  it("lists features and the default profile sketch", () => {
    const rt = new CadRuntime(kernel, solver);
    const run = (call: Parameters<CadRuntime["handle"]>[0]) => rt.handle(call);
    const mutate = (c: object, intent: string) => run({ kind: "mutate", mutation: { call: c as never, intent, expectedRevision: rt.ops.getState().revision } });
    mutate({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    mutate({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "outline");
    mutate({ op: "sketch.finish", params: {} }, "done");
    let snap = rt.snapshot();
    expect(defaultProfileSketch(snap)).toBe(snap.sketches[0]!.stepId);
    mutate({ op: "solid.extrude", params: { distance: 5 } }, "thick");
    snap = rt.snapshot();
    expect(defaultProfileSketch(snap)).toBeNull();
    const f = featureList(snap);
    expect(f.map((x) => [x.name, x.icon])).toEqual([["Sketch1", "sketch"], ["Extrude1", "extrude"]]);
    expect(featureFolder(snap).map((x) => x.name)).toEqual(["Extrude1"]); // sketches have their own folder (#3584)
    mutate({ op: "retract", stepId: f[1]!.step }, "drop it");
    expect(featureList(rt.snapshot()).map((x) => x.name)).toEqual(["Sketch1"]);
    expect(featureFolder(rt.snapshot())).toEqual([]); // no Features folder then
    expect(BY_ID.get("solid.extrude")?.shortcut).toBe("E");
  });
  // Value: protects=a surface extrude and a thicken are timeline items of their own, under upstream's icons and type
  // names, and a failed surface extrude shows its error on its own item rather than its sketch's; fails_when=the
  // timeline drops the surface steps or folds a surface extrude's status into its sketch; why_new=the S1/S2 review left
  // it open (owner, 2026-12-10); seam=the runtime protocol; no_claim=the surface commands' dialogs (not ported).
  it("lists surface steps as features of their own", () => {
    const rt = new CadRuntime(kernel, solver);
    const mutate = (c: object, intent: string) => rt.handle({ kind: "mutate", mutation: { call: c as never, intent, expectedRevision: rt.ops.getState().revision } });
    mutate({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    mutate({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [10, 0]] } }, "a line");
    mutate({ op: "sketch.finish", params: {} }, "done");
    const sketch = rt.snapshot().sketches[0]!.stepId;
    mutate({ op: "execute", id: "surface.extrude", params: { curves: ["l1"], distance: 5, name: "Sheet" } }, "a wall");
    mutate({ op: "execute", id: "surface.thicken", params: { bodies: ["Sheet"], thickness: 1, name: "Slab" } }, "a slab");
    let f = featureList(rt.snapshot());
    expect(f.map((x) => [x.name, x.icon, x.status])).toEqual([["Sketch1", "sketch", "ok"], ["SurfaceExtrude1", "surface_extrude", "ok"], ["Thicken1", "surface_thicken", "ok"]]);
    expect(featureFolder(rt.snapshot()).map((x) => x.name)).toEqual(["SurfaceExtrude1", "Thicken1"]);
    // The line made construction geometry: the surface extrude fails, and its sketch still solves.
    mutate({ op: "execute", id: "sketch.edit", params: { sketch } }, "edit the sketch");
    mutate({ op: "sketch.edit", command: "sketch.construction", params: { curves: ["l1"], value: true } }, "the line is construction");
    mutate({ op: "sketch.finish", params: {} }, "done");
    f = featureList(rt.snapshot());
    expect(f.map((x) => [x.name, x.status])).toEqual([["Sketch1", "ok"], ["SurfaceExtrude1", "failed"], ["Thicken1", "skipped"]]);
    expect(f[0]!.error).toBeUndefined();
    expect(f[1]!.error).toMatch(/curve l1 .*construction geometry now/);
  });
});

/** The worker transport in-process: each request answered by a CadRuntime on a later tick, as a worker would. */
function inProcess(rt: CadRuntime): Transport {
  const t: Transport = {
    onmessage: null,
    postMessage(message) {
      const { id, body } = message as Envelope<Request>;
      setTimeout(() => t.onmessage?.({ data: { nuocad: 1, id, body: rt.handle(body) } }), 0);
    },
  };
  queueMicrotask(() => t.onmessage?.({ data: { nuocad: 1, kind: "ready" } }));
  return t;
}

/** A store connected to a fresh runtime, with no tool, dialog or selection left from an earlier test. */
async function connected(): Promise<CadRuntime> {
  const rt = new CadRuntime(kernel, solver);
  endTool();
  // Messages too: a test counting errors must not see an earlier test's, nor lose its own past the log's cap.
  useStore.setState({ dialog: null, selection: [], busy: false, messages: [], status: null, replay: null });
  await useStore.getState().connect(inProcess(rt));
  view.width = 800;
  view.height = 600;
  camera.set({ ...DEFAULT_CAMERA, distance: 60 });
  syncCamera(camera.get());
  return rt;
}

async function mutated(call: OpCall, intent: string): Promise<OpResult> {
  const r = await useStore.getState().mutate(call, intent);
  if (!r.ok) throw new Error(r.error.what);
  return r.result;
}

/** Screen position of a point of the open sketch. */
function screenOf(id: string): { x: number; y: number } {
  const sk = activeSketch()!;
  return projector(sk)(sk.points.find((p) => p.id === id)!.pos)!;
}

describe("another client of the runtime", () => {
  /** The store on a runtime that a second client, `agent`, shares. */
  const shared = async () => {
    const rt = new CadRuntime(kernel, solver);
    const t: Transport = {
      onmessage: null,
      postMessage(message) {
        const { id, body } = message as Envelope<Request>;
        setTimeout(() => t.onmessage?.({ data: { nuocad: 1, id, body: rt.handle(body, session) } }), 0);
      },
    };
    const session = rt.connect((p) => setTimeout(() => t.onmessage?.({ data: { nuocad: 1, body: p } }), 0));
    queueMicrotask(() => t.onmessage?.({ data: { nuocad: 1, kind: "ready" } }));
    endTool();
    useStore.setState({ dialog: null, selection: [], busy: false, messages: [], status: null, replay: null });
    await useStore.getState().connect(t);
    return { rt, agent: rt.connect() };
  };

  // Value: protects=the app draws what another client of its runtime changed (an agent's server beside it, served over a
  // port): the runtime pushes the revision, and the store fetches and adopts a snapshot; fails_when=the store ignores the
  // push, adopts it into a client a later connect replaced, or the runtime pushes to nobody; why_new=further clients are
  // new (docs/plans/2026-11-22-mcp-library.md); seam=a session of CadRuntime with a push; no_claim=the file name an
  // agent's Open leaves the app with.
  it("shows the design another client changed", async () => {
    const { rt, agent } = await shared();
    expect(useStore.getState().snapshot?.state.revision).toBe(0);
    const r = rt.handle({ kind: "mutate", mutation: { call: { op: "sketch.create", params: { plane: "XY" } }, intent: "the agent's sketch", expectedRevision: 0 } }, agent);
    expect(r.kind === "mutated" && r.ok).toBe(true);
    await vi.waitFor(() => expect(useStore.getState().snapshot?.state.revision).toBe(1));
    expect(useStore.getState().snapshot?.state.activeSketch).not.toBeNull();
    expect(useStore.getState().tab).toBe("SKETCH");
  });

  /** The log of a design with a box A of `length`: two of them are at one revision, each with a body A. */
  const design = (length: number) => {
    const ops = new DesignOps(kernel, solver);
    const r = ops.execute("solid.box", { length, width: 10, height: 10, name: "A" }, { intent: "a cube", expected_revision: 0, operationId: `cube ${length}` });
    if (!r.ok) throw new Error(r.error.what);
    return serializeLog(ops.entries(), new Date(0).toISOString());
  };

  // The dialog's cut was previewed on the one design and landed in the other.
  it("closes a dialog when another client opens another design, and refuses a change meant for the one before", async () => {
    const { rt, agent } = await shared();
    const open = (length: number) => {
      const r = rt.handle({ kind: "open", log: design(length) }, agent);
      expect(r.kind === "opened" && r.ok).toBe(true);
    };
    const length = () => useStore.getState().snapshot?.state.bodies[0]?.measures.bbox.max[0];
    open(10);
    await vi.waitFor(() => expect(length()).toBeCloseTo(10, 6));
    const step = useStore.getState().snapshot!.state.steps[0]!.stepId;
    await editFeature(step);
    useStore.getState().select({ kind: "body", body: "A" });
    expect(useStore.getState().dialog).not.toBeNull();
    // Sent before the app hears of the other design; the second waits until the first's answer has shown it.
    open(20);
    const cut = () => useStore.getState().mutate({ op: "execute", id: "solid.sphere", params: { radius: 2, operation: "cut", targets: ["A"] } }, "a cut in the first");
    const refused = { ok: false, error: { code: "Conflict", what: "another design was opened meanwhile" } };
    expect(await Promise.all([cut(), cut()])).toMatchObject([refused, refused]);
    expect(rt.ops.getState().revision).toBe(1);
    expect(length()).toBeCloseTo(20, 6);
    expect(useStore.getState()).toMatchObject({ dialog: null, selection: [] });
    await useStore.getState().settled();
    expect((await useStore.getState().mutate({ op: "execute", id: "solid.sphere", params: { radius: 2, operation: "cut", targets: ["A"] } }, "a cut in the second")).ok).toBe(true);
  });

  // The finish was refused for the design before, and the dialog opened on the new one, where its OK made a body.
  it.each(["solid.sphere", "solid.extrude", "solid.fillet", "solid.combine", "appearance.assign", "solid.move"])("does not open the dialog of %s when another design is opened while the sketch is finished", async (command) => {
    const { rt, agent } = await shared();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "a square");
    const designs = useStore.getState().designs;
    const started = start(command);
    expect(rt.handle({ kind: "open", log: design(10) }, agent).kind).toBe("opened");
    await started;
    await vi.waitFor(() => expect(useStore.getState().designs).toBeGreaterThan(designs));
    await useStore.getState().settled();
    expect(useStore.getState().dialog).toBeNull();
    expect(rt.ops.getState().revision).toBe(1);
  });

  // The same design at an earlier revision has the same points: the release moved the one of the design just opened.
  it("drops a drag, a tool's step and an image on its way when another client opens another design", async () => {
    const { dragMove, dragPress, dragRelease } = await import("../src/ui/sketch/drag.js");
    const { rt, agent } = await shared();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "a square");
    const earlier = serializeLog(rt.ops.entries(), new Date(0).toISOString());
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [40, 0], radius: 3 } }, "a circle");
    const corner = activeSketch()!.points.find((p) => p.pos[0] === 20 && p.pos[1] === 10)!;
    const at = screenOf(corner.id);
    const open = async () => {
      const designs = useStore.getState().designs;
      expect(rt.handle({ kind: "open", log: earlier }, agent).kind).toBe("opened");
      await vi.waitFor(() => expect(useStore.getState().designs).toBeGreaterThan(designs));
      await useStore.getState().settled();
    };
    expect(dragPress(at.x, at.y)).toBe(true);
    dragMove(at.x + 40, at.y + 25);
    await open();
    await dragRelease();
    await useStore.getState().settled();
    expect(rt.ops.getState().revision).toBe(useStore.getState().snapshot!.state.revision);
    expect(activeSketch()!.points.find((p) => p.id === corner.id)!.pos).toEqual([20, 10]);
    expect(rt.ops.foldedSteps().map((s) => s.command)).not.toContain("sketch.drag");
    // A line begun in the one design does not go on in the other.
    startTool("sketch.line");
    await place({ pos: [5, 5] });
    expect(useTool.getState().pts).toHaveLength(1);
    // Asked for in the old design, and still in the queue as the other one comes.
    rt.handle({ kind: "open", log: earlier }, agent);
    const before = useStore.getState().mutate({ op: "undo" }, "undo");
    const image = useStore.getState().addAsset(new Uint8Array([1]));
    expect((await before).ok).toBe(false);
    expect(await image).toMatchObject({ ok: false, error: { code: "Conflict", what: "another design was opened meanwhile" } });
    expect([useStore.getState().tool, useTool.getState().pts]).toEqual([null, []]);
  });

  // A file still being picked, an open value field, menu, question or model run went on in the other design.
  it("ends what waits for a file, a value or an answer when another client opens another design", async () => {
    const { setFileIO } = await import("../src/ui/file.js");
    const { insertStep } = await import("../src/ui/stepFile.js");
    const { useChoiceMenu } = await import("../src/ui/shell/ChoiceMenu.js");
    const { useVectorize } = await import("../src/ui/vectorize.js");
    const { askInPage, useAsk } = await import("../src/ui/ask.js");
    const { recorder } = await import("../src/ui/track.js");
    let choose: (f: { name: string; bytes: Uint8Array }) => void = () => undefined;
    setFileIO({ pick: () => new Promise((done) => (choose = done)), save: async () => null, confirm: () => true });
    try {
      const { rt, agent } = await shared();
      await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
      await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "a square");
      const dim = await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l1"] } }, "its length");
      const earlier = serializeLog(rt.ops.entries(), new Date(0).toISOString());
      const id = activeSketch()!.constraints.at(-1)!.id, design = useStore.getState().designs;
      expect(dim).toBeTruthy();
      const inserting = insertStep(), answer = askInPage("Why?");
      startDimensionEdit(id);
      useDimEdit.setState({ text: "35 mm" });
      useChoiceMenu.setState({ at: { x: 0, y: 0 }, items: [] });
      useVectorize.setState({ open: true, stage: "failed" });
      rt.handle({ kind: "open", log: earlier }, agent);
      await vi.waitFor(() => expect(useStore.getState().designs).toBeGreaterThan(design));
      const revision = rt.ops.getState().revision;
      expect([useDimEdit.getState().id, useChoiceMenu.getState(), useVectorize.getState().open, useAsk.getState().question, await answer]).toEqual([null, null, false, null, null]);
      await applyDimensionEdit();
      recorder.start();
      choose({ name: "part.step", bytes: new TextEncoder().encode("ISO-10303-21;") });
      await inserting;
      expect(useStore.getState().status).toMatchObject({ error: true, text: "The file was not brought in: another design was opened meanwhile" });
      // What was asked for before the wait names its design.
      const late = await useStore.getState().mutate({ op: "undo" }, "undo", design);
      expect(late).toMatchObject({ ok: false, error: { code: "Conflict" } });
      expect(await useStore.getState().addAsset(new Uint8Array([1]), design)).toMatchObject({ ok: false, error: { code: "Conflict" } });
      expect(rt.ops.getState().revision).toBe(revision);
      // The other design is saved with its session: what the first one's files are called is no part of it.
      useStore.getState().say("Insert STEP: part.step: another design was opened meanwhile", true);
      useStore.getState().select({ kind: "sketch", step: "x" });
      expect(recorder.text("x")!.text).toContain(`"step":"x"`);
      expect(recorder.text("x")!.text).not.toMatch(/part\.step|refused/);
    } finally {
      recorder.dispose();
      setFileIO(null);
    }
  });

  it("leaves a design once when the app opens another one itself", async () => {
    const { onDesignLeft } = await import("../src/ui/store.js");
    await shared();
    const before = useStore.getState().designs;
    let left = 0;
    const stop = onDesignLeft(() => void left++);
    try {
      expect((await useStore.getState().replaceDocument({ kind: "open", log: design(10) })).ok).toBe(true);
      await useStore.getState().settled();
      expect([left, useStore.getState().designs - before]).toEqual([1, 1]);
    } finally {
      stop();
    }
  });

  // The app kept the file of the design it showed before: Save wrote the agent's design over it.
  it("does not save another client's design over the file of the one before, nor this sitting's session into it", async () => {
    const { openFile, saveDesign, setFileIO } = await import("../src/ui/file.js");
    const { recorder } = await import("../src/ui/track.js");
    const { newProject, writeProject } = await import("../src/project/container.js");
    const saved: unknown[] = [];
    setFileIO({ pick: async () => null, save: async (name, _, handle) => (saved.push([name, handle]), { name, handle }), confirm: () => true });
    try {
      const { rt, agent } = await shared();
      expect(await openFile({ name: "mine.nuocad", bytes: writeProject(newProject(design(10))), handle: "mine" })).toBe(true);
      expect(await saveDesign()).toBe(true);
      expect(saved).toEqual([["mine.nuocad", "mine"]]);
      useStore.getState().select({ kind: "body", body: "A" });
      expect(recorder.text("x")!.text).toContain(`"body":"A"`);
      const r = rt.handle({ kind: "open", log: design(20) }, agent);
      expect(r.kind === "opened" && r.ok).toBe(true);
      // Pressed while the app still shows the first: its log is gone from the runtime, so nothing is written.
      expect(await saveDesign()).toBe(false);
      expect(useStore.getState().status).toMatchObject({ error: true, text: "Save: another design was opened meanwhile" });
      expect(saved).toHaveLength(1);
      expect(useStore.getState().doc).toEqual(UNTITLED);
      expect(recorder.text("x")!.text).not.toContain(`"body":"A"`);
      expect(await saveDesign()).toBe(true);
      expect(saved[1]).toEqual(["Untitled.nuocad", null]);
    } finally {
      recorder.dispose();
      setFileIO(null);
    }
  });

  it("keeps the other design apart from a Save whose picker was open when it came", async () => {
    const { saveDesign, setFileIO } = await import("../src/ui/file.js");
    const { rt, agent } = await shared();
    const first = rt.handle({ kind: "open", log: design(10) }, agent);
    expect(first.kind).toBe("opened");
    await vi.waitFor(() => expect(useStore.getState().snapshot?.state.bodies).toHaveLength(1));
    const pickers: ((name: string) => void)[] = [];
    setFileIO({ pick: async () => null, save: () => new Promise((done) => pickers.push((name) => done({ name, handle: "first" }))), confirm: () => true });
    try {
      const saving = saveDesign();
      await vi.waitFor(() => expect(pickers).toHaveLength(1));
      rt.handle({ kind: "open", log: design(20) }, agent);
      await vi.waitFor(() => expect(useStore.getState().snapshot?.state.bodies[0]?.measures.bbox.max[0]).toBeCloseTo(20, 6));
      pickers[0]!("first.nuocad");
      expect(await saving).toBe(true);
      expect(useStore.getState().doc).toEqual(UNTITLED);
    } finally {
      setFileIO(null);
    }
  });
});

describe("app state and sketch tools", () => {
  // Value: protects=mutations go to the runtime one at a time, each reading the revision when it is sent, and busy
  // holds until the last answers; the client keeps exactly the meshes the snapshot references; fails_when=two quick
  // edits both carry the revision before either (the second is a Conflict), busy clears while one is still queued,
  // or meshes of removed bodies pile up; why_new=pre-landing review; seam=an in-process transport over CadRuntime.
  it("queues mutations and keeps the meshes the snapshot uses", async () => {
    const rt = await connected();
    const s = useStore.getState();
    const a = s.mutate({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    const b = s.mutate({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, "a square");
    expect(useStore.getState().busy).toBe(true);
    const [ra, rb] = await Promise.all([a, b]);
    expect([ra.ok, rb.ok]).toEqual([true, true]);
    expect(useStore.getState().busy).toBe(false);
    expect(rt.ops.getState().revision).toBe(2);
    const mesh = { purpose: "display" as const, positions: new Float32Array(), normals: new Float32Array(), indices: new Uint32Array(), faces: [], lines: new Float32Array(), edges: [] };
    const snap = { ...useStore.getState().snapshot!, bodies: [{ name: "B", step: "x", maker: "x", meshId: "m2", faces: [], edges: [] }, { name: "C", step: "y", maker: "y", meshId: "m3", faces: [], edges: [] }], meshes: { m3: mesh } };
    expect([...mergeMeshes(new Map([["m1", mesh], ["m2", mesh]]), snap).keys()]).toEqual(["m2", "m3"]);
  });

  // Value: protects=the no-tool drag gesture: a press on a point grabs it, each move previews sketch.drag without an
  // entry, the release commits one step (Undo takes it back), Esc drops the drag, a press on empty space grabs nothing,
  // a tool opening mid-drag takes the gesture over, a drag started while the last one lands keeps its preview, and a
  // drag the constraints hold commits nothing, even released before its preview answered; fails_when=moves write
  // entries, the release commits a call other than the one previewed, Esc leaves the preview up, a stale grab outlives
  // a tool, the landing drag clears the next one's preview, or the no-move check depends on a preview having answered;
  // why_new=sketch.drag is new (the rest: pre-landing review); seam=an in-process transport; no_claim=the pointer
  // threshold and pointercancel in Viewport.tsx (React) and snapping on release.
  it("drags sketch geometry with no tool out", async () => {
    const rt = await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [5, 5] } }, "a point");
    const rev = () => rt.ops.getState().revision;
    const start = rev();
    /** Waits for the preview of the drag to sketch point `to` (the call the move sent, from where the press was, with
     *  the snap the move found). */
    const previewed = async (entity: string, from: readonly [number, number], to: readonly [number, number]) => {
      const g = { entity, from: [from[0], from[1]] as [number, number], with: [], sketch: sk.stepId };
      const key = previewKey(dragCall(g, [to[0], to[1]], dragSnapAt(g, [to[0], to[1]], pixelSize(camera.get()), { ctrl: false, alt: false })), designNow(useStore.getState().snapshot!.state));
      for (let i = 0; i < 50 && useStore.getState().previewFor !== key; i++) await new Promise((r) => setTimeout(r, 2));
      expect(useStore.getState().previewFor).toBe(key);
    };
    const sk = activeSketch()!;
    const at = screenOf("p1"), to = projector(sk)([12, -3])!;
    expect(dragPress(at.x, at.y)).toBe(true);
    dragMove(to.x, to.y);
    // The preview moved the point; nothing was written.
    await previewed("p1", toSketch(sk, at.x, at.y)!, toSketch(sk, to.x, to.y)!);
    const shown = useStore.getState().preview!.snapshot.sketches.find((k) => k.stepId === sk.stepId)!;
    expectClose(shown.points.find((p) => p.id === "p1")!.pos, [12, -3], 1e-6);
    expect(rev()).toBe(start);
    await dragRelease();
    expect(dragCancel()).toBe(false); // the release let go of the grab
    expect(rev()).toBe(start + 1);
    expectClose(activeSketch()!.points.find((p) => p.id === "p1")!.pos, [12, -3], 1e-6);
    expect(useStore.getState().preview).toBeNull();
    expect(rt.ops.foldedSteps().at(-1)!.command).toBe("sketch.drag");

    // Esc drops a drag: the preview goes, nothing lands.
    const back = screenOf("p1"), away = projector(activeSketch()!)([0, 20])!;
    expect(dragPress(back.x, back.y)).toBe(true);
    dragMove(away.x, away.y);
    // Wait for the move's preview to answer (nothing left in flight), so the cancel's clearing is synchronous.
    await previewed("p1", toSketch(sk, back.x, back.y)!, toSketch(sk, away.x, away.y)!);
    expect(useStore.getState().preview).not.toBeNull();
    // Generated by /ship coverage audit: (0, 20) lines up with the origin, and Esc takes the overlay's snap down too.
    expect(useDragSnap.getState().snap?.target).toEqual({ kind: "align" });
    expect(dragCancel()).toBe(true);
    expect(useDragSnap.getState().snap).toBeNull();
    expect(useStore.getState().preview).toBeNull();
    expect(rev()).toBe(start + 1);
    // A drag that comes back to where it was pressed is no drag: the release lands nothing and shows no error, and the
    // frame back at the press point shows the committed sketch (pre-landing review: sketch.drag refuses a zero move).
    const pressed = screenOf("p1");
    expect(dragPress(pressed.x, pressed.y)).toBe(true);
    dragMove(away.x, away.y);
    dragMove(pressed.x, pressed.y);
    await dragRelease();
    await useStore.getState().settled();
    expect(rev()).toBe(start + 1);
    expect(useStore.getState().status?.error ?? false).toBe(false);
    expect(useStore.getState().preview).toBeNull();
    // Empty space grabs nothing, nor does the fixed origin.
    const empty = projector(activeSketch()!)([-15, -15])!;
    expect(dragPress(empty.x, empty.y)).toBe(false);
    const origin = screenOf("origin");
    expect(dragPress(origin.x, origin.y)).toBe(false);

    // A tool opening mid-drag takes the gesture over: the grab is gone, so Esc and the release are the tool's.
    const grabbed = screenOf("p1");
    expect(dragPress(grabbed.x, grabbed.y)).toBe(true);
    dragMove(away.x, away.y);
    startTool("sketch.line");
    expect(dragCancel()).toBe(false);
    endTool();
    await new Promise((r) => setTimeout(r, 10));

    // A drag started while the last one lands keeps its own preview.
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [-5, 5] } }, "another point");
    const first = screenOf("p1"), second = screenOf("p2"), near = projector(activeSketch()!)([20, 0])!, far = projector(activeSketch()!)([-20, 0])!;
    expect(dragPress(first.x, first.y)).toBe(true);
    dragMove(near.x, near.y);
    const landing = dragRelease();
    expect(dragPress(second.x, second.y)).toBe(true);
    dragMove(far.x, far.y);
    await landing;
    await previewed("p2", toSketch(sk, second.x, second.y)!, toSketch(sk, far.x, far.y)!);
    expect(useStore.getState().preview).not.toBeNull();
    expect(dragCancel()).toBe(true);
    await mutated({ op: "undo" }, "not the drag to the right");
    await mutated({ op: "undo" }, "not the other point");

    // A tool opened while a drag lands: tools preview through dry runs, so the drag's preview still goes and the tool
    // draws on the committed sketch (pre-landing review: leaving it up hid what the tool drew).
    const mine = screenOf("p1");
    expect(dragPress(mine.x, mine.y)).toBe(true);
    dragMove(near.x, near.y);
    await previewed("p1", toSketch(sk, mine.x, mine.y)!, toSketch(sk, near.x, near.y)!);
    const landingUnderTool = dragRelease();
    startTool("sketch.point");
    await landingUnderTool;
    await useStore.getState().settled();
    for (let i = 0; i < 50 && useStore.getState().preview !== null; i++) await new Promise((r) => setTimeout(r, 2));
    expect(useStore.getState().preview).toBeNull();
    endTool();
    await mutated({ op: "undo" }, "not that drag");

    // A dialog opened while a drag lands owns the preview: the landing leaves the dialog's preview alone.
    const again = screenOf("p1");
    expect(dragPress(again.x, again.y)).toBe(true);
    dragMove(near.x, near.y);
    const landingUnderDialog = dragRelease();
    useStore.getState().openDialog({ kind: "createSketch" });
    const dialogCall: OpCall = { op: "sketch.edit", command: "sketch.point", params: { point: [1, 1] } };
    useStore.getState().requestPreview(dialogCall);
    await landingUnderDialog;
    // A preview asked while an edit is in flight waits for it to land and is built on the design as it then stands.
    const asked = previewKey(dialogCall, designNow(useStore.getState().snapshot?.state));
    // A reset after the landing (the bug) runs in the same callback that answers this preview, so it never shows as asked.
    for (let i = 0; i < 50 && useStore.getState().previewFor !== asked; i++) await new Promise((r) => setTimeout(r, 2));
    expect(useStore.getState().previewFor).toBe(asked);
    useStore.getState().openDialog(null);
    await mutated({ op: "undo" }, "not that drag either");

    // A point the constraints hold: released before its preview answers, the drag still commits nothing.
    await mutated({ op: "sketch.edit", command: "sketch.constraint.fix", params: { entity: "p1", fixed: true } }, "pin it");
    const held = screenOf("p1"), there = projector(activeSketch()!)([30, 30])!;
    expect(dragPress(held.x, held.y)).toBe(true);
    dragMove(there.x, there.y);
    const pinned = rev();
    await dragRelease();
    expect(rev()).toBe(pinned);
    expect(useStore.getState().status!.text).toContain("p1 cannot move");
    await mutated({ op: "undo" }, "unpin");
    await mutated({ op: "undo" }, "not the drag");
    expectClose(activeSketch()!.points.find((p) => p.id === "p1")!.pos, [5, 5], 1e-6);
  });

  // Value: protects=the drag gesture snaps as it moves (the overlay's snap state, the preview at the snapped spot) and
  // lands the snap's constraint in the drag's one step, which one Undo takes back; Ctrl/Cmd or Alt suppresses the snap;
  // fails_when=the release drops the constraint, lands it as a second step, the overlay keeps a stale snap after the
  // release, or the suppress chord is ignored; why_new=drag snapping is new; seam=an in-process transport;
  // no_claim=the SVG overlay itself (React).
  it("snaps a dragged end and lets go with its constraint", async () => {
    const rt = await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[10, 10], [20, 10]] } }, "l1");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[30, -5], [40, -15]] } }, "l2");
    const start = rt.ops.getState().revision;
    const sk = activeSketch()!;
    const near = projector(sk)([20.2, 10.15])!;
    const grabbed = screenOf("l2.start");
    expect(dragPress(grabbed.x, grabbed.y)).toBe(true);
    // Ctrl held: no snap; nor with Alt held.
    dragMove(near.x, near.y, { ctrl: true, alt: false });
    expect(useDragSnap.getState().snap).toBeNull();
    dragMove(near.x, near.y, { ctrl: false, alt: true });
    expect(useDragSnap.getState().snap).toBeNull();
    dragMove(near.x, near.y);
    expect(useDragSnap.getState().snap?.target).toEqual({ kind: "point", id: "l1.end" });
    await dragRelease();
    expect(useDragSnap.getState().snap).toBeNull();
    expect(rt.ops.getState().revision).toBe(start + 1);
    const after = activeSketch()!;
    expectClose(after.points.find((p) => p.id === "l2.start")!.pos, [20, 10], 1e-9);
    expect(after.constraints.some((k) => k.kind.kind === "coincident" && k.kind.a === "l2.start" && k.kind.b === "l1.end")).toBe(true);
    await mutated({ op: "undo" }, "not the drag");
    expect(activeSketch()!.constraints.some((k) => k.kind.kind === "coincident")).toBe(false);
    expectClose(activeSketch()!.points.find((p) => p.id === "l2.start")!.pos, [30, -5], 1e-9);
  });

  // Generated by /ship coverage audit.
  // Value: protects=a release on a snap the sketch cannot take lands the drag without the constraint and tells the user
  // why as an error (dragRelease reading the reply's `dragged.snap.error`, upstream drag_end); fails_when=dragRelease
  // stops reading the reply's snap error (or the reply renames it), so the drag silently lands unsnapped while the
  // overlay had shown "Pt"; why_new=the engine drop is tested in tests/drag.test.ts, the UI message nowhere;
  // seam=an in-process transport; no_claim=the wording of the engine's reason.
  it("says why a drag landed without its snap", async () => {
    const rt = await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[10, 10], [20, 10]] } }, "l1");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[30, -5], [40, -15]] } }, "l2");
    await mutated({ op: "sketch.edit", command: "sketch.constraint.fix", params: { entity: "l1.end", fixed: true } }, "pin l1's end");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l2"], value: 10 } }, "l2 10 long");
    await mutated({ op: "sketch.edit", command: "sketch.constraint.fix", params: { entity: "l2.end", fixed: true } }, "pin l2's end");
    const start = rt.ops.getState().revision;
    const grabbed = screenOf("l2.start"), near = projector(activeSketch()!)([20.2, 10.15])!;
    expect(dragPress(grabbed.x, grabbed.y)).toBe(true);
    dragMove(near.x, near.y);
    expect(useDragSnap.getState().snap?.target).toEqual({ kind: "point", id: "l1.end" });
    await dragRelease();
    // l2's pinned far end is 32 mm from l1's end and l2 is 10 long: the Coincident cannot hold, the drag still lands.
    expect(rt.ops.getState().revision).toBe(start + 1);
    expect(activeSketch()!.constraints.some((k) => k.kind.kind === "coincident")).toBe(false);
    expect(useStore.getState().status).toMatchObject({ error: true, text: expect.stringMatching(/^The drag landed without its snap: .*over-constrain/) });
  });

  // Generated by /ship coverage audit.
  // Value: protects=dragSnapAt's moving points: a grabbed line's ends slide by the cursor's move from the press (not to
  // the cursor), and a point held by a Fix snaps nothing (pointLocked); fails_when=a line's ends are put at the cursor
  // (the snap test above grabs only a point), or a locked point shows a snap ring and sends a constraint the drag cannot
  // honour; why_new=no test grabbed a line or a locked point while snapping; seam=an in-process transport;
  // no_claim=points `fixed` in the model (pointLocked's other branch: only the origin is, and it is not grabbable).
  it("snaps a dragged line by the cursor's move, and nothing for a locked point", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[10, 10], [20, 10]] } }, "l1");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[30, -5], [40, -15]] } }, "l2");
    const px = 0.1;
    // Grabbed at its middle (35, -10) and moved to (25.2, 5.1), l2 slides by (-9.8, 15.1): its start lands at (20.2, 10.1),
    // 0.22 mm (2.2 px) off l1's end. Put at the cursor instead, the start would be 5 mm away and snap to nothing there.
    const line = { entity: "l2", from: [35, -10] as [number, number], with: [] };
    const slid = dragSnapAt(line, [25.2, 5.1], px, { ctrl: false, alt: false })!;
    expect([slid.point, slid.target]).toEqual(["l2.start", { kind: "point", id: "l1.end" }]);
    expectClose(slid.offset, [-0.2, -0.1], 1e-9);
    // Pinned by a Fix, the same end near the same point snaps nothing.
    await mutated({ op: "sketch.edit", command: "sketch.constraint.fix", params: { entity: "l2.start", fixed: true } }, "pin l2's start");
    expect(dragSnapAt({ entity: "l2.start", from: [30, -5], with: [] }, [20.2, 10.1], px, { ctrl: false, alt: false })).toBeNull();
  });

  // Value: protects=a sketch tool ignores clicks while an edit is in flight, and the curve-pair constraints' click picks
  // curves as their hover does (a corner click names a side, not the corner point), while Tangent takes the corner
  // point (upstream tools.rs curve_operands, #12092); fails_when=a click during an edit builds on the sketch before it,
  // Parallel picks the corner point, or Tangent cannot pick an end; why_new=pre-landing review, the pick rule moved
  // with upstream #12092; seam=an in-process transport; no_claim=the hover drawing.
  it("ignores clicks while busy and picks Parallel's curves and Tangent's end points on click as on hover", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, "a square");
    startTool("sketch.constraint.coincident");
    const corner = screenOf("p2"); // (10, 0): p1 shares the origin
    useStore.setState({ busy: true });
    await toolClick(corner.x, corner.y, false);
    expect(useTool.getState().picks).toEqual([]);
    useStore.setState({ busy: false });
    await toolClick(corner.x, corner.y, false);
    expect(useTool.getState().picks).toEqual(["p2"]); // points first for the pick tools that take points (#12092)
    startTool("sketch.constraint.parallel");
    await toolClick(corner.x, corner.y, false);
    expect(useTool.getState().picks).toHaveLength(1); // Parallel takes no point: the side under the corner
    expect(activeSketch()!.curves.map((c) => c.id)).toContain(useTool.getState().picks[0]);
    startTool("sketch.constraint.tangent");
    await toolClick(corner.x, corner.y, false);
    expect(useTool.getState().picks).toEqual(["p2"]); // Tangent takes a curve's end point
  });

  // Value: protects=undo, redo and other commands drop what the tool has pending, and a chained line whose edit was
  // in flight when that happened does not chain from it; Create Sketch cancelled forgets the tool it was opened for;
  // fails_when=the next line starts from an end that undo removed, or a later sketch starts the stale tool;
  // why_new=pre-landing review; seam=an in-process transport.
  it("drops pending tool state on other commands and a cancelled Create Sketch", async () => {
    await connected();
    await start("sketch.line");
    expect(useStore.getState().dialog?.kind).toBe("createSketch");
    expect(pendingToolAfterSketch()).toBe("sketch.line");
    useStore.getState().openDialog(null);
    expect(pendingToolAfterSketch()).toBeNull();
    await start("sketch.line");
    await createSketchOn("XY");
    expect(useStore.getState().tool).toBe("sketch.line");
    await place({ pos: [0, 0] });
    expect(useTool.getState().pts).toHaveLength(1);
    const drawing = place({ pos: [10, 0] });
    resetToolPending(); // undo pressed while the line was being drawn
    await drawing;
    expect(useTool.getState().pts).toEqual([]);
    await place({ pos: [0, 5] });
    await start("edit.undo");
    expect(useTool.getState().pts).toEqual([]);
    expect(useStore.getState().tool).toBe("sketch.line");
  });

  // Value: protects=the inline dimension editor amends the step that placed the dimension with the new value, and only
  // that length changes (the core keeps the dimension the step recorded, its scale factor included); Enter on the value
  // as it opened changes nothing; a driven dimension has no value to edit; fails_when=the edit rescales the sketch (QA
  // ISSUE-002), targets another step, or an unchanged Enter sends the rounded value back; why_new=pre-landing QA, /ship
  // re-run 2 Red Team; seam=an in-process transport.
  it("edits a dimension's value from the inline editor", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, "a square");
    const w = await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l1"], value: 20, scale_sketch: true } }, "20 wide");
    const edit = dimensionAmend(w.created!.dimensions[0]!, 40)!;
    expect(edit).toEqual({ stepId: w.feature, params: { value: 40 } });
    await mutated({ op: "amend", ...edit }, "40 wide");
    const p3 = activeSketch()!.points.find((p) => p.id === "p3")!.pos;
    expect([p3[0], p3[1]].map((v) => Number(v.toFixed(9)))).toEqual([40, 20]);
    // Enter on the value as the editor opened it changes nothing (the shown value is rounded).
    const revision = useStore.getState().snapshot!.state.revision;
    startDimensionEdit(w.created!.dimensions[0]!);
    await applyDimensionEdit();
    expect([useDimEdit.getState().id, useStore.getState().snapshot!.state.revision]).toEqual([null, revision]);
    const ref = await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l2"], driven: true } }, "the height, for reference");
    expect(dimensionAmend(ref.created!.dimensions[0]!, 30)).toBeNull();
    // A second sketch numbers its dimensions afresh: its k-id is the first sketch's too, and the open one is edited.
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "sketch.create", params: { plane: "XZ" } }, "another sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [7, 7] } }, "a small square");
    const w2 = await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l1"], value: 7, scale_sketch: true } }, "7 wide");
    expect(w2.created!.dimensions[0]).toBe(w.created!.dimensions[0]);
    expect(dimensionAmend(w2.created!.dimensions[0]!, 9)!.stepId).toBe(w2.feature);
  });

  // Value: protects=editing an offset's dimension in the viewport amends the offset step: the first side's value as
  // `distance` with its sign kept (the side it went), the second side's as `distance2`, a symmetric offset's either as
  // `distance`; fails_when=the sign is dropped (the amend reruns the offset on the other side) or the sides' params are
  // swapped; why_new=dimensionAmend's sketch.offset branch is new and untested; seam=an in-process transport;
  // no_claim=the editor's text entry (covered by the inline editor tests).
  it("amends an offset step from its dimensions, each side's own distance", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "a rectangle");
    const o = await mutated({ op: "sketch.edit", command: "sketch.offset", params: { curves: ["l1"], distance: -2, distance2: 3 } }, "2 out, 3 in");
    const [outer, inner] = o.created!.dimensions;
    expect(dimensionAmend(outer!, 4)).toEqual({ stepId: o.feature, params: { distance: -4 } });
    expect(dimensionAmend(inner!, 5)).toEqual({ stepId: o.feature, params: { distance2: 5 } });
    await mutated({ op: "amend", ...dimensionAmend(outer!, 4)! }, "4 out");
    const box = (ids: readonly string[]) => {
      const sk = activeSketch()!;
      const pts = ids.flatMap((id) => {
        const c = sk.curves.find((x) => x.id === id) as { start: string; end: string };
        return [c.start, c.end].map((p) => sk.points.find((q) => q.id === p)!.pos);
      });
      return [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
    };
    // The outer side moved out to 4 under the same ids; the inner side kept its 3.
    expectClose(box(o.sides![0]!.curves), [-4, -4, 44, 34], 1e-7);
    expectClose(box(o.sides![1]!.curves), [3, 3, 37, 27], 1e-7);
    const both = await mutated({ op: "sketch.edit", command: "sketch.offset", params: { curves: ["l1"], distance: 1, symmetric: true } }, "1 each way");
    for (const k of both.created!.dimensions) expect(dimensionAmend(k, 1.5)).toEqual({ stepId: both.feature, params: { distance: 1.5 } });
    // Several groups in one step: each group places its first side's dimension, then its second's.
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [100, 0], radius: 10 } }, "a circle apart");
    const two = await mutated({ op: "sketch.edit", command: "sketch.offset", params: { curves: ["l1", "c1"], distance: 1, distance2: 2 } }, "two groups, two sides");
    expect(two.created!.dimensions).toHaveLength(4);
    expect(dimensionAmend(two.created!.dimensions[2]!, 3)).toEqual({ stepId: two.feature, params: { distance: 3 } });
    expect(dimensionAmend(two.created!.dimensions[3]!, 4)).toEqual({ stepId: two.feature, params: { distance2: 4 } });
  });

  // Value: protects=the inline dimension editor's Enter: changed text amends and closes the editor; unreadable or
  // non-positive text is refused in the status line and the editor stays; an Enter while another edit is in flight waits
  // for it and builds its amend from the snapshot that edit leaves (a dimensioned shape's other role keeps its new value),
  // and an editor opened on another dimension meanwhile stays open; fails_when=Enter sends nothing or leaves the editor
  // open, garbage is sent, the busy Enter is dropped or built from the stale snapshot (the first role's edit is undone),
  // or the first amend's landing closes the second editor; why_new=/ship review testing, state machines and Codex;
  // seam=an in-process transport; no_claim=the editor's rendering and focus.
  it("applies, refuses and queues the inline dimension editor's Enter", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    const b = await mutated({ op: "sketch.edit", command: "sketch.draw.dimensioned", params: { command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 5] }, dimensions: { width: 10, height: 5 } } }, "B 10 x 5");
    const [kw, kh] = b.created!.dimensions;
    const dims = () => useStore.getState().snapshot!.steps.find((x) => x.stepId === b.feature)!.params["dimensions"];
    startDimensionEdit(kw!);
    for (const text of ["2*3", "0 mm"]) {
      useDimEdit.setState({ text });
      await applyDimensionEdit();
      expect(useStore.getState().status, text).toMatchObject({ error: true });
      expect(useDimEdit.getState().id, text).toBe(kw);
    }
    useDimEdit.setState({ text: "12 mm" });
    await applyDimensionEdit();
    expect([useDimEdit.getState().id, dims()]).toEqual([null, { width: 12, height: 5 }]);
    // Width in flight, then the height's Enter: it waits, and the width edit stays.
    startDimensionEdit(kw!);
    useDimEdit.setState({ text: "14 mm" });
    const first = applyDimensionEdit();
    startDimensionEdit(kh!);
    useDimEdit.setState({ text: "6 mm" });
    const second = applyDimensionEdit();
    await first;
    expect(useDimEdit.getState().id).toBe(kh); // the width's landing leaves the height's editor open
    await second;
    expect([useDimEdit.getState().id, dims()]).toEqual([null, { width: 14, height: 6 }]);
  });

  // Value: protects=a preview the runtime accepts but whose step would not build (a fillet too large to fit) shows its
  // error like a refusal, so OK stays off and no failed step lands; fails_when=the preview counts as good and each OK
  // appends another failed fillet; why_new=pre-landing review pass 3 (red team); seam=an in-process transport;
  // no_claim=the dialog's rendering.
  it("shows an unbuildable preview's error", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "an outline");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const e = await mutated({ op: "solid.extrude", params: { distance: 10 } }, "a plate");
    useStore.setState({ previewError: null });
    useStore.getState().requestPreview({ op: "solid.fillet", params: { edges: { all: e.feature }, radius: 50 } });
    for (let i = 0; i < 100 && !useStore.getState().previewError; i++) await new Promise((r) => setTimeout(r, 5));
    expect(useStore.getState().previewError).toBeTruthy();
    useStore.getState().requestPreview(null);
  });

  // Value: protects=a dialog takes Enter only from its own fields or with nothing focused (Enter on its buttons is the
  // button's own, a held Enter acts once) and Esc from inside it; an open menu keeps Esc, Enter and the arrows, a
  // press on its own button is left to that button, and Up from no lit row takes the last row; fails_when=Enter on OK
  // applies twice, Enter on Cancel applies, Enter in the command line applies, Esc in a menu also cancels the dialog,
  // a second click on File reopens the menu, or Up lights the row before last; why_new=pre-landing review passes 1
  // and 2; seam=stand-in elements (no DOM in the unit lane); no_claim=the React wiring (checked in the browser).
  it("scopes dialog and menu keys", () => {
    const g = globalThis as { document?: unknown };
    const saved = g.document;
    const body = { contains: () => false };
    g.document = { body };
    try {
      const field = { tagName: "INPUT" }, select = { tagName: "SELECT" }, ok = { tagName: "BUTTON" }, cmdline = { tagName: "INPUT" };
      const dialog = { contains: (n: unknown) => n === field || n === select || n === ok } as unknown as Element;
      const act = (key: string, target: object, repeat = false) => dialogKeyAction(key, target as Element, dialog, repeat);
      expect(act("Enter", field)).toBe("apply");
      expect(act("Enter", select)).toBe("apply"); // the Direction list keeps focus after a click
      expect(act("Enter", body)).toBe("apply");
      expect(act("Enter", ok)).toBeNull(); // the button clicks itself
      expect(act("Enter", cmdline)).toBeNull();
      expect(act("Enter", field, true)).toBeNull();
      expect(act("Escape", ok)).toBe("cancel");
      expect(act("Escape", cmdline)).toBeNull();
    } finally {
      g.document = saved;
    }
    const button = { contains: (n: unknown) => n === button }, menu = { contains: (n: unknown) => n === menu };
    // A collapsed panel's drop-down has two buttons that open it (the panel's button and its label): a press on either
    // is left to it, which toggles the menu closed rather than closing it here and opening it again on the click.
    const label = { contains: (n: unknown) => n === label };
    const anchors = [button, null, label] as unknown as Element[];
    expect(pressClosesMenu(button as unknown as Node, menu as unknown as Element, anchors)).toBe(false);
    expect(pressClosesMenu(label as unknown as Node, menu as unknown as Element, anchors)).toBe(false);
    expect(pressClosesMenu(menu as unknown as Node, menu as unknown as Element, anchors)).toBe(false);
    expect(pressClosesMenu({} as Node, menu as unknown as Element, anchors)).toBe(true);
    expect(pressClosesMenu({} as Node, menu as unknown as Element)).toBe(true);
    expect(["Escape", "Enter", " ", "ArrowUp", "ArrowDown"].every((k) => MENU_KEYS.has(k))).toBe(true);
    expect(MENU_KEYS.has("l")).toBe(false);
    expect([nextLit([1, 3, 4], -1, true), nextLit([1, 3, 4], -1, false), nextLit([1, 3, 4], 1, false), nextLit([1, 3, 4], 4, true)]).toEqual([1, 4, 4, 1]);
  });

  // Value: protects=a held key acts once: undo, redo, Delete and command keys skip the browser's auto-repeat; Delete
  // with a dialog open retracts nothing, Esc leaves a dialog whose edit is in flight, and Backspace with nothing
  // selected keeps a tool's pending points;
  // fails_when=holding Ctrl+Z undoes the whole history at the repeat rate, Delete retracts the feature a dialog edits,
  // or a stray Backspace drops a line's chain; why_new=pre-landing review passes 1 and 2; seam=the keydown listener
  // with stand-in events and a counting mutate; no_claim=focus handling (checked in the browser).
  it("acts once per key press", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    const g = globalThis as unknown as { addEventListener: unknown; removeEventListener: unknown; innerWidth: number; innerHeight: number };
    const saved = [g.addEventListener, g.removeEventListener];
    const handlers = new Map<string, (e: unknown) => void>();
    g.addEventListener = (type: string, fn: (e: unknown) => void, capture?: boolean) => handlers.set(capture === true ? `${type}:capture` : type, fn);
    g.removeEventListener = () => undefined;
    g.innerWidth ??= 800;
    g.innerHeight ??= 600;
    const real = useStore.getState().mutate;
    const calls: string[] = [];
    useStore.setState({ mutate: (call) => (calls.push(call.op), Promise.resolve({ ok: false, error: { code: "Internal", what: "counted", recovery: "", sideEffects: "none", context: {} } })) });
    try {
      const { installKeys } = await import("../src/ui/keys.js");
      installKeys();
      const key = (k: string, repeat: boolean, ctrl = false) => handlers.get("keydown")!({ key: k, repeat, ctrlKey: ctrl, metaKey: false, altKey: false, shiftKey: false, target: { tagName: "DIV" }, preventDefault: () => undefined });
      key("z", true, true);
      key("z", false, true);
      useStore.setState({ selection: [{ kind: "feature", step: useStore.getState().snapshot!.state.steps[0]!.stepId }] });
      key("Delete", true);
      useTool.setState({ pts: [{ pos: [0, 0] }] }); // a pending point the retract may remove
      key("Delete", false);
      expect(calls).toEqual(["undo", "retract"]);
      expect(useTool.getState().pts).toEqual([]);
      // With a dialog open its picks are not the selection: Delete retracts nothing.
      useStore.setState({ dialog: { kind: "measure", items: [] } });
      key("Delete", false);
      expect(calls).toEqual(["undo", "retract"]);
      // Esc does not cancel a dialog whose edit is in flight; once it answers, Esc closes it.
      useStore.setState({ busy: true });
      key("Escape", false);
      expect(useStore.getState().dialog?.kind).toBe("measure");
      useStore.setState({ busy: false });
      key("Escape", false);
      expect(useStore.getState().dialog).toBeNull();
      useStore.setState({ dialog: null, selection: [] });
      // Backspace with nothing selected deletes nothing, so a line's pending chain stays.
      startTool("sketch.line");
      useTool.setState({ pts: [{ pos: [0, 0] }] });
      key("Backspace", false);
      expect(useTool.getState().pts).toHaveLength(1);
      endTool();
      key("L", true);
      expect(useStore.getState().tool).toBeNull();
    } finally {
      useStore.setState({ mutate: real, selection: [] });
      [g.addEventListener, g.removeEventListener] = saved;
    }
  });

  // Value: protects=a dialog's live preview (preview.rs): while one preview is out only the latest request waits (the
  // ones in between are never sent); the last good preview stays up while the next one computes, and once the current
  // draft is refused nothing is previewed and its error shows (upstream #3254); an answer that arrives after the dialog
  // closed is dropped; fails_when=pending requests queue up (every keystroke replays), a 9 mm body is still drawn while
  // the field says 0 mm, or the generation check goes (a closed dialog shows a ghost body); why_new=no test drove
  // requestPreview or openDialog's reset, the refusal row aligned with upstream by /ship's review; seam=an in-process
  // transport over CadRuntime; no_claim=the dialogs' React wiring (checked in the browser).
  it("coalesces previews, hides the last good one on a refusal and drops one that answers late", async () => {
    const rt = await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "an outline");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const sent: number[] = [];
    const handle = rt.handle.bind(rt);
    /** When set, the runtime answers every preview `failed` (a defect, or a worker that died). */
    let failing = false;
    /** The limits the previews were sent with, in place of which they get `limit` when it is set. */
    const limits = new Set<number | undefined>();
    let limit: number | null = null;
    const defect = { code: "Internal" as const, what: "runtime defect", recovery: "", sideEffects: "unknown" as const, context: {} };
    rt.handle = (req) => {
      if (req.kind === "preview" && req.call.op === "solid.extrude") sent.push(req.call.params.distance as number);
      if (req.kind === "preview" && failing) return { kind: "failed", error: defect };
      if (req.kind !== "preview") return handle(req);
      limits.add(req.limitMs);
      return handle(limit === null ? req : { ...req, limitMs: limit });
    };
    const extrude = (distance: number): OpCall => ({ op: "solid.extrude", params: { distance } });
    const settle = async () => {
      for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
    };
    /** The height of the previewed body: the extrude distance it was built with. */
    const height = () => {
      const p = useStore.getState().preview!;
      const pos = p.meshes.get(p.snapshot.bodies[0]!.meshId)!.positions;
      return Math.max(...pos.filter((_, i) => i % 3 === 2));
    };
    const s = useStore.getState();
    s.requestPreview(extrude(5));
    s.requestPreview(extrude(7));
    s.requestPreview(extrude(9));
    await settle();
    expect(sent).toEqual([5, 9]); // 7 was replaced by 9 while 5 was out
    expect(height()).toBeCloseTo(9, 5);
    expect(useStore.getState().previewError).toBeNull();
    s.requestPreview(extrude(0));
    expect(height()).toBeCloseTo(9, 5); // still up while the next one computes
    await settle();
    expect(useStore.getState().previewError).toContain("/distance");
    expect(useStore.getState().preview).toBeNull();
    s.requestPreview(extrude(4));
    s.openDialog(null); // Cancel while the preview is out
    await settle();
    expect(sent.at(-1)).toBe(4);
    expect(useStore.getState().preview).toBeNull();
    expect(useStore.getState().previewError).toBeNull();
    // Value (extension): protects=a runtime `failed` answer to the current preview shows as its error, and one that
    // answers after the dialog closed is dropped like any late preview; fails_when=a failed answer skips the overtaking
    // check (a closed dialog's defect lands in the next dialog's error row) or is not shown at all; why_new=no test
    // answered a preview `failed`; seam=none (the in-process runtime's handle wrapped, as above); no_claim=the worker.
    failing = true;
    s.requestPreview(extrude(6));
    await settle();
    expect(useStore.getState().previewError).toBe("runtime defect");
    s.requestPreview(extrude(8));
    s.openDialog(null);
    await settle();
    expect([sent.at(-1), useStore.getState().previewError]).toEqual([8, null]);
    // One that takes too long is stopped. That is no error: OK stays on, and builds it without a limit.
    failing = false;
    limit = 1e-9;
    s.requestPreview(extrude(11));
    await settle();
    const { previewError, previewStopped, previewFor, preview } = useStore.getState();
    expect([...limits]).toEqual([30_000]);
    expect({ previewError, preview }).toEqual({ previewError: null, preview: null });
    expect(previewStopped).toContain("longer than 30 s");
    expect(okState(previewFor, previewFor, false, previewError, previewStopped !== null)).toEqual({ enabled: true, current: true });
    s.openDialog(null);
    expect(useStore.getState().previewStopped).toBeNull();
  });

  // Value: protects=values typed into the centre arc's value boxes over its stages land with the arc as one
  // sketch.draw.dimensioned step (sketch_dims.rs): the radius typed before the second point is kept for the third,
  // the sweep typed in degrees reaches the core in degrees and places the end, and the tool stays on with its points
  // cleared; fails_when=the stage change drops the locked radius (the arc lands without its dimension), the sweep goes
  // in radians, or typed values go as a plain sketch.edit; why_new=dims.ts helpers and the op are tested apart, no
  // test drives the tool between them; seam=an in-process transport and a recording mutate; no_claim=the boxes'
  // screen placement and keyboard focus (checked in the browser).
  it("commits a centre arc's typed radius and sweep with the arc", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    const real = useStore.getState().mutate;
    const calls: OpCall[] = [];
    useStore.setState({ mutate: (call, intent) => (calls.push(call), real(call, intent)) });
    try {
      startTool("sketch.arc.center_point");
      await place({ pos: [30, 0] });
      expect(useTool.getState().boxes.map((b) => b.label)).toEqual(["Radius"]);
      setBox(0, "8");
      await place({ pos: [38, 0] }); // where the typed radius puts the start
      expect(useTool.getState().boxes.map((b) => b.label)).toEqual(["Sweep"]);
      setBox(0, "90 deg");
      await place({ pos: [30, 8] });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ op: "sketch.edit", command: "sketch.draw.dimensioned", params: { command: "sketch.arc.center_point", dimensions: { radius: 8, sweep: 90 } } });
      const inner = (calls[0] as { params: { params: Record<string, unknown> } }).params.params;
      expect(inner["sweep"]).toBeCloseTo(90, 9);
      expect(inner["end"]).toBeUndefined();
      const sk = activeSketch()!;
      expect(sk.constraints.filter((c) => c.kind.kind === "radius").map((c) => [(c.kind as { value: number }).value, c.driven])).toEqual([[8, false]]);
      const end = sk.points.find((p) => p.id === "a1.end")!.pos;
      expect(Math.hypot(end[0] - 30, end[1] - 8)).toBeLessThan(1e-6);
      expect([useStore.getState().tool, useTool.getState().pts]).toEqual(["sketch.arc.center_point", []]);
    } finally {
      useStore.setState({ mutate: real });
    }
  });

  // Value: protects=upstream #2166's tool part (ported at e94900933daf): the three-point arc tool sends each point snapped
  // onto an existing point by its id, the through point included, so the core holds the arc on that point; fails_when=
  // runShape sends the through point as coordinates (the arc passes the point once and nothing holds it there; this
  // passed the whole suite); why_new=the core test sends the id itself and no test drove the arc tool (/ship coverage
  // audit); seam=an in-process runtime; no_claim=a through point snapped onto a curve or a midpoint, and the preview.
  it("sends a three-point arc's snapped through point by its id", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[-20, 0], [20, 0]] } }, "a chord");
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [0, 10] } }, "the arc's top");
    startTool("sketch.arc.three_point");
    for (const id of ["l1.start", "l1.end", "p1"]) {
      const at = screenOf(id);
      toolMove(at.x, at.y, { ctrl: false, alt: false, shift: false });
      await toolClick(at.x, at.y, false);
    }
    expect(useStore.getState().snapshot!.steps.at(-1)).toMatchObject({ command: "sketch.arc.three_point", params: { start: "l1.start", end: "l1.end", through: "p1" } });
    const sk = activeSketch()!;
    const arc = sk.curves.find((c) => c.type === "arc")!;
    expect(sk.constraints.some((k) => k.kind.kind === "point_on_curve" && k.kind.point === "p1" && k.kind.curve === arc.id)).toBe(true);
    expect([useStore.getState().tool, useTool.getState().pts]).toEqual(["sketch.arc.three_point", []]);
    endTool();
  });

  // Value: protects=upstream #3099's tool part (ported at f79cbc216cf9): the Center Diameter Circle tool sends a second
  // click snapped onto a point as `through`, so the core holds the circle on that point, and a second click on empty
  // space sends a radius alone; fails_when=runShape sends only the radius (the circle drawn from a line's midpoint
  // through its end keeps its size when the line changes); why_new=solidcraft sync to f79cbc216cf9; seam=an in-process
  // runtime; no_claim=a typed diameter (it drops the snap, so no through point is sent) and the preview.
  it("sends a centre circle's snapped second click as its through point", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 10], [20, 10]] } }, "a diameter");
    startTool("sketch.circle.center");
    const click = async (at: { x: number; y: number }) => {
      toolMove(at.x, at.y, { ctrl: false, alt: false, shift: false });
      await toolClick(at.x, at.y, false);
    };
    const [a, b] = [screenOf("l1.start"), screenOf("l1.end")];
    await click({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    await click(b);
    expect(useStore.getState().snapshot!.steps.at(-1)).toMatchObject({ command: "sketch.circle.center", params: { center: "mid:l1", through: "l1.end" } });
    let sk = activeSketch()!;
    const c = sk.curves.find((k) => k.type === "circle")!;
    expect(sk.constraints.some((k) => k.kind.kind === "point_on_curve" && k.kind.point === "l1.end" && k.kind.curve === c.id)).toBe(true);
    await click(projector(sk)([60, 40])!);
    await click(projector(sk)([65, 40])!);
    sk = activeSketch()!;
    expect(sk.curves.filter((k) => k.type === "circle")).toHaveLength(2);
    expect(useStore.getState().snapshot!.steps.at(-1)!.params).not.toHaveProperty("through");
    endTool();
  });

  // Value: protects=the Dimension tool (dim_view.rs): a picked line shows what it measures, the typed value commits as
  // a driving dimension with scale_sketch (the sketch's first one scales it) and clears the picks, and a pick the
  // sketch already determines is placed at once as a driven reference (the core's cause "determined" reaches the tool
  // through the dry run); fails_when=the measured value is not shown, the commit drops scale_sketch, or a determined
  // pick waits for a second pick instead of placing a reference; why_new=the core's refusal and its cause are tested,
  // not the tool that acts on them; seam=an in-process transport; no_claim=pinning the text by a click and the value
  // box's placement.
  it("measures a picked line, commits the typed value and places a determined one as a reference", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, "a square");
    const middle = (a: string, b: string) => {
      const p = screenOf(a), q = screenOf(b);
      return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    };
    startTool("sketch.dimension");
    const bottom = middle("p1", "p2"); // l1
    await toolClick(bottom.x, bottom.y, false);
    expect(useTool.getState().dim).toMatchObject({ entities: ["l1"], text: "10", typed: false });
    setDimensionText("25");
    await commitDimension();
    expect(useTool.getState()).toMatchObject({ dim: null, picks: [] });
    const p3 = activeSketch()!.points.find((p) => p.id === "p3")!.pos;
    expect([p3[0], p3[1]].map((v) => Number(v.toFixed(9)))).toEqual([25, 25]); // the first dimension scaled the square
    const top = middle("p3", "p4"); // l3: the sides tie its length to l1's
    await toolClick(top.x, top.y, false);
    const refs = activeSketch()!.constraints.filter((c) => c.driven);
    expect(refs.map((c) => c.kind)).toMatchObject([{ kind: "length", curve: "l3" }]);
    expect(useTool.getState()).toMatchObject({ dim: null, picks: [] });
    expect(useStore.getState().status?.error).toBe(false);
  });

  // Value: protects=upstream #4872's tool part (ported at 2741cd9a8b0b): a click on a line's midpoint picks the line (one
  // pick measures its length), also where an earlier dimension left a point held at that midpoint, a second midpoint makes
  // the dimension measure between the two midpoints, and the text position picks horizontal or vertical as soon as it
  // leaves their box; a circle and a line's midpoint, either order, pair the circle with the line (no midpoint is offered
  // after the circle), and the midpoint just picked is not offered again; fails_when=the midpoint snap is dropped (two
  // lines measure an angle), the first pick stops measuring its line, a held midpoint is picked as a bare point, the text
  // above the box reads the distance between them, a circle pairs with the midpoint (the refusal then speaks of a point's
  // distance to a circle), or the picked midpoint keeps its offered ring around the picked one; why_new=solidcraft sync
  // to 2741cd9a8b0b, the held-midpoint and circle rows (/ship coverage audit: dropping either guard in dimensionMidpoint
  // or dimensionPicks passed the suite), the offered ring (2026-10-25 design review); seam=an in-process runtime;
  // no_claim=the rings the overlay draws (offeredMidpoint decides which), and the line-to-circle gap itself (not ported,
  // so both orders end in its refusal).
  // Value: protects=upstream b6f1641750 (#31937): while a value is typed into the Dimension tool, its picks are lit on the
  // sketch as the typed value's preview leaves it (the line's midpoint ring and the draft), not where the line was;
  // nothing typed, the committed sketch; fails_when=the ring stays at the old midpoint while the sketch is drawn at the
  // typed value; why_new=solidcraft port at b01cd951; seam=toolClick, setDimensionText, the store's preview, pickedOn,
  // midpointRings; no_claim=the SVG drawing itself (no DOM lane).
  it("lights the Dimension tool's picks where a typed value puts them", async () => {
    // Scaled about the sketch origin, the line's middle moves with the typed value (about its middle it would stay).
    setPref("first_dimension_scales_about_origin", true);
    onTestFinished(() => setPref("first_dimension_scales_about_origin", false));
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 0]], connect: false } }, "a base");
    const sk = () => activeSketch()!;
    const m1 = projector(sk())([10, 0])!;
    startTool("sketch.dimension");
    toolMove(m1.x, m1.y, { ctrl: false, alt: false, shift: false });
    await toolClick(m1.x, m1.y, false);
    expect(useTool.getState()).toMatchObject({ picks: ["l1"], midSnap: "mid:l1", dim: { text: "20" } });
    const rings = () => midpointRings("sketch.dimension", useTool.getState(), pickedOn(sk(), useTool.getState().dim, useStore.getState().preview?.snapshot.sketches)).picked;
    expect(rings()).toEqual([[10, 0]]);
    setDimensionText("60");
    for (let i = 0; i < 200 && !useStore.getState().preview; i++) await new Promise((r) => setTimeout(r, 2));
    const ends = (k: SketchView) => {
      const l = k.curves.find((c) => c.id === "l1") as Extract<SketchView["curves"][number], { type: "line" }>;
      return [l.start, l.end].map((id) => k.points.find((p) => p.id === id)!.pos);
    };
    const [a, b] = ends(useStore.getState().preview!.snapshot.sketches.find((k) => k.stepId === sk().stepId)!);
    expect(Math.hypot(b![0] - a![0], b![1] - a![1])).toBeCloseTo(60, 6); // the preview has the line at 60 mm
    const [ring] = rings();
    expect(ring![0]).toBeCloseTo((a![0] + b![0]) / 2, 6);
    expect(ring![1]).toBeCloseTo((a![1] + b![1]) / 2, 6);
    expect(ring![0]).toBeCloseTo(30, 6); // moved off the committed midpoint
    expect(ends(sk())).toEqual([[0, 0], [20, 0]]); // the design still has it at 20 mm
    toolEscape();
    endTool();
  });

  it("dimensions between line midpoints", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 0]], connect: false } }, "a base");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[10, 10], [40, 30]], connect: false } }, "a slant");
    const sk = () => activeSketch()!;
    const at = (p: [number, number]) => projector(sk())(p)!;
    const move = (q: { x: number; y: number }) => toolMove(q.x, q.y, { ctrl: false, alt: false, shift: false });
    startTool("sketch.dimension");
    const m1 = at([10, 0]);
    move(m1);
    expect(useTool.getState().hoverMid).toMatchObject({ line: "l1", at: [10, 0] });
    await toolClick(m1.x, m1.y, false);
    expect(useTool.getState()).toMatchObject({ picks: ["l1"], midSnap: "mid:l1", dim: { entities: ["l1"], text: "20" } });
    // Still over it, the midpoint just picked shows as picked only, not offered again.
    move(m1);
    expect([useTool.getState().hoverMid?.line, offeredMidpoint(useTool.getState())]).toEqual(["l1", null]);
    const m2 = at([25, 20]);
    move(m2);
    await toolClick(m2.x, m2.y, false);
    expect(useTool.getState().picks).toEqual(["mid:l1", "mid:l2"]);
    const above = at([17, 22]);
    move(above);
    // The new reading comes from a dry run toolMove starts and does not await: wait for it, bounded.
    for (let i = 0; i < 100 && useTool.getState().dim?.text !== "15"; i++) await new Promise((r) => setTimeout(r, 2));
    expect(useTool.getState().dim).toMatchObject({ entities: ["mid:l1", "mid:l2"], text: "15" });
    await commitDimension();
    const placedDim = sk().constraints.filter((c) => c.kind.kind === "distance_x");
    expect(placedDim.map((c) => (c.kind as { value: number }).value)).toEqual([15]);
    // The point that dimension left at the base's middle still picks the base (tools.rs: an earlier dimension may already
    // have materialized this midpoint), so one click measures it, as on a fresh midpoint.
    move(m1);
    await toolClick(m1.x, m1.y, false);
    expect(useTool.getState()).toMatchObject({ picks: ["l1"], midSnap: "mid:l1", dim: { entities: ["l1"], text: "20" } });
    toolEscape();
    // A circle and a line's midpoint in either order, as upstream's
    // midpoint_selection_keeps_line_circle_gap_dimensions_in_both_orders: the line, not its midpoint, goes with the
    // circle, so the dimension is the line-to-circle gap (#1803), not a point's distance to the circle; after the circle
    // no midpoint is offered.
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[30, -20], [50, -20]], connect: false } }, "a rail");
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [40, -10], radius: 3, connect: false } }, "a disc");
    const rim = at([43, -10]), m3 = at([40, -20]);
    useStore.getState().say("");
    await toolClick(rim.x, rim.y, false);
    expect(useTool.getState().picks).toEqual(["c1"]);
    move(m3);
    expect(useTool.getState().hoverMid).toBeNull();
    await toolClick(m3.x, m3.y, false);
    expect(useTool.getState().dim).toMatchObject({ entities: ["c1", "l3"], text: "7" }); // the rail 10 from the centre, radius 3
    toolEscape();
    move(m3);
    await toolClick(m3.x, m3.y, false);
    expect(useTool.getState()).toMatchObject({ picks: ["l3"], midSnap: "mid:l3" });
    await toolClick(rim.x, rim.y, false);
    expect(useTool.getState().dim).toMatchObject({ entities: ["l3", "c1"], text: "7" });
    expect(sk().constraints.filter((c) => c.kind.kind === "midpoint").map((c) => (c.kind as { curve: string }).curve)).toEqual(["l1", "l2"]);
    toolEscape();
    endTool();
  });

  // Value: protects=upstream #4872's tool part (ported at 2741cd9a8b0b): after a line's midpoint, a click on another
  // line's body or on a point makes the dimension measure from that midpoint to it (tools.rs dimension_picks), and it
  // lands as such; fails_when=the first pick stays the line (the distance from the line, or its length, is measured), the
  // second pick is read as its own midpoint snap, or the point is dropped; why_new=2026-10-25 testing review (only
  // midpoint pairs and the circle rows were covered); seam=an in-process runtime; no_claim=the rings the overlay draws.
  it("dimensions from a line's midpoint to a line or a point", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 0]], connect: false } }, "a base");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[30, -50], [30, 50]], connect: false } }, "an upright");
    const sk = () => activeSketch()!;
    const at = (p: [number, number]) => projector(sk())(p)!;
    const click = async (q: { x: number; y: number }) => {
      toolMove(q.x, q.y, { ctrl: false, alt: false, shift: false });
      await toolClick(q.x, q.y, false);
    };
    startTool("sketch.dimension");
    await click(at([10, 0]));
    expect(useTool.getState()).toMatchObject({ picks: ["l1"], midSnap: "mid:l1" });
    await click(at([30, 35])); // the upright's body, well away from its midpoint and ends
    expect(useTool.getState()).toMatchObject({ picks: ["mid:l1", "l2"], dim: { entities: ["mid:l1", "l2"], text: "20" } });
    toolEscape();
    await click(at([10, 0]));
    await click(at([30, 50])); // the upright's top end
    expect(useTool.getState().dim?.entities).toEqual(["mid:l1", "l2.end"]);
    expect(Number(useTool.getState().dim?.text)).toBeCloseTo(Math.hypot(20, 50), 2);
    await commitDimension();
    expect(useStore.getState().status?.error).toBe(false);
    const values = sk().constraints.flatMap((c) => ("value" in c.kind ? [(c.kind as { value: number }).value] : []));
    expect(values.some((v) => Math.abs(v - Math.hypot(20, 50)) < 1e-2)).toBe(true);
    toolEscape();
    endTool();
  });

  // Value: protects=upstream #4691's tool part (ported at 2741cd9a8b0b): the Point tool sends a click snapped to a line's
  // midpoint as "mid:<line>" and one snapped onto a curve as "on:<curve>:x,y", so the core holds the point there, and a
  // click on empty space as coordinates; fails_when=runShape sends coordinates for either snap (the point stays behind
  // when the line changes); why_new=solidcraft sync to 2741cd9a8b0b, the on-curve row (/ship coverage audit: dropping the
  // on: clause in runShape passed the suite); seam=an in-process runtime; no_claim=a snap to an existing point (sent as
  // its place).
  it("sends a point clicked on a midpoint as the snap", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 10], [20, 10]] } }, "a rail");
    startTool("sketch.point");
    const click = async (q: { x: number; y: number }) => {
      toolMove(q.x, q.y, { ctrl: false, alt: false, shift: false });
      await toolClick(q.x, q.y, false);
    };
    await click(projector(activeSketch()!)([10, 10])!);
    expect(useStore.getState().snapshot!.steps.at(-1)).toMatchObject({ command: "sketch.point", params: { point: "mid:l1" } });
    expect(activeSketch()!.constraints.some((k) => k.kind.kind === "midpoint" && k.kind.curve === "l1")).toBe(true);
    // On the rail away from its ends and middle: the on-curve snap, held on the rail by its constraint.
    await click(projector(activeSketch()!)([4, 10])!);
    const on = useStore.getState().snapshot!.steps.at(-1)!;
    expect([on.command, String(on.params["point"]).startsWith("on:l1:")]).toEqual(["sketch.point", true]);
    const held = activeSketch()!.constraints.filter((k) => k.kind.kind === "point_on_curve" && k.kind.curve === "l1");
    expect(held).toHaveLength(1);
    const q = activeSketch()!.points.find((x) => x.id === (held[0]!.kind as { point: string }).point)!;
    expectClose(q.pos, [4, 10], 1e-6);
    await click(projector(activeSketch()!)([30, 40])!);
    expect(Array.isArray(useStore.getState().snapshot!.steps.at(-1)!.params["point"])).toBe(true);
    endTool();
  });

  // Value: protects=upstream #4909 and #3838's tool part (ported at 2741cd9a8b0b): Finish Sketch and the double Esc that
  // takes a blank sketch away leave the camera where it is, and Cancel Sketch takes the sketch away, or, refused, leaves
  // it open and says why under its own name; fails_when=leaving a sketch glides the view back to where it was before, or
  // a refused cancel closes the sketch, stays silent, or names itself "sketch.cancel" (the vendored registry predates
  // it); why_new=solidcraft sync to 2741cd9a8b0b (the label: 2026-10-25 Red Team); seam=an in-process runtime;
  // no_claim=the camera turning to face a new sketch (the viewport does that, from the store's request).
  it("leaves the camera where it is on leaving a sketch, and cancels one", async () => {
    await connected();
    camera.set({ ...DEFAULT_CAMERA, yaw: 0.3, pitch: 0.2, distance: 80 });
    await createSketchOn("XY");
    // The view turned while sketching (the viewport faces a new sketch; here by hand): leaving keeps it, where the view
    // from before the sketch used to come back.
    const turned = { ...DEFAULT_CAMERA, yaw: 0, pitch: Math.PI / 2 - 0.01, distance: 50 };
    camera.set(turned);
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [10, 0]] } }, "a line");
    await finishSketch();
    expect([useStore.getState().snapshot!.state.activeSketch, camera.goal()]).toEqual([null, turned]);
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a blank sketch");
    await escapeSketch();
    expect([useStore.getState().snapshot!.sketches.length, camera.goal()]).toEqual([1, turned]);
    await mutated({ op: "sketch.create", params: { plane: "XZ" } }, "another sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [10, 0]] } }, "a line");
    // The FINISH SKETCH panel's button, as at 54dafd85, where Cancel Sketch joined the registry.
    expect(disabledReason("sketch.cancel")).toBeNull();
    await start("sketch.cancel");
    expect([useStore.getState().snapshot!.state.activeSketch, useStore.getState().snapshot!.sketches.length]).toEqual([null, 1]);
    expect(disabledReason("sketch.cancel")).toBe("no sketch is being edited");
    await mutated({ op: "undo" }, "back to it");
    await finishSketch();
    await mutated({ op: "undo" }, "not finished after all");
    const open = useStore.getState().snapshot!.state.activeSketch;
    await cancelSketch();
    expect(useStore.getState().snapshot!.state.activeSketch).toBe(open);
    expect(useStore.getState().status).toMatchObject({ error: true, text: expect.stringMatching(/^Cancel Sketch: .*finished before/) });
  });

  // Value: protects=a worker that fails to start (OCCT's or the sketch solver's WASM did not load) says why: startError names the
  // reason, the app is not ready, and nothing is requested; fails_when=the client ignores a failed hello (the app waits
  // forever on "Starting the CAD runtime…"); why_new=2026-10-25 testing review; seam=a stand-in transport;
  // no_claim=the worker's own load error event.
  it("shows why the CAD runtime did not start", async () => {
    const sent: unknown[] = [];
    const t: Transport = { postMessage: (m) => void sent.push(m), onmessage: null };
    useStore.setState({ ready: false, startError: null });
    const connecting = useStore.getState().connect(t);
    t.onmessage!({ data: { nuocad: 1, kind: "failed", error: "OpenCascade wasm did not load" } });
    await connecting;
    expect(useStore.getState()).toMatchObject({ ready: false, startError: expect.stringContaining("did not start: OpenCascade wasm did not load") });
    expect(sent).toEqual([]);
    useStore.setState({ startError: null });
  });

  // Value: protects=a feature that is deleted leaves the selection (Undo brings it back unselected), so Enter cannot open
  // Edit Extrude on it and a second Delete is not refused in red, while an extrude that only fails stays; a face or edge
  // selection leaves when its body is rebuilt (its index means another edge then) and stays while the body is unchanged;
  // fails_when=adopt() keeps a selection of a retracted step, drops a failed one, or keeps an edge index across a
  // rebuild (Fillet then preselects an edge nobody picked); why_new=2026-10-25 testing review (the pruning had no test;
  // the failed, undo and edge rows: the third pass's state-machine and Red Team reviews); seam=an in-process runtime;
  // no_claim=selections of bodies (pruned by name).
  it("drops a deleted feature from the selection", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "an outline");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const e = await mutated({ op: "solid.extrude", params: { distance: 5, name: "X" } }, "a plate");
    useStore.getState().select({ kind: "feature", step: e.feature });
    expect(useStore.getState().selection).toHaveLength(1);
    await mutated({ op: "retract", stepId: e.feature }, "delete it");
    expect(useStore.getState().selection).toEqual([]);
    await mutated({ op: "undo" }, "back again"); // Undo brings it back unselected
    expect(useStore.getState().selection).toEqual([]);
    // An extrude whose sketch was deleted fails but is not retracted: it stays selected (Edit Extrude may move it).
    const sketchStep = useStore.getState().snapshot!.steps.find((x) => x.command === "sketch.create")!.stepId;
    useStore.getState().select({ kind: "feature", step: e.feature });
    await mutated({ op: "retract", stepId: sketchStep }, "delete the sketch");
    expect(useStore.getState().selection).toEqual([{ kind: "feature", step: e.feature }]);
    await mutated({ op: "undo" }, "the sketch back");
    // An edge is an index into its body's mesh: when the body is rebuilt (here by Undo of a fillet) it leaves the
    // selection, so Fillet does not preselect whatever edge has that index now.
    await mutated({ op: "solid.fillet", params: { edges: [{ step: e.feature, role: "side:l1|side:l2" }], radius: 1 } }, "a corner");
    useStore.getState().select({ kind: "edge", body: "X", index: 1 });
    await mutated({ op: "undo" }, "no corner");
    expect(useStore.getState().selection).toEqual([]);
    useStore.getState().select({ kind: "edge", body: "X", index: 1 });
    await mutated({ op: "sketch.create", params: { plane: "XZ" } }, "the body unchanged");
    expect(useStore.getState().selection).toEqual([{ kind: "edge", body: "X", index: 1 }]);
  });

  // Value: protects=lib.rs edit_feature: editing a feature while a sketch is open finishes the sketch first
  // (finish_sketch_for_edit), so the amend is not made inside it and Cancel Sketch keeps its way back, and the open
  // sketch's own item does nothing (edit_sketch); Edit Extrude of a default extrude of two outlines lands a new distance
  // from its dialog; fails_when=the dialog opens with the sketch still open, or the open sketch's item reports "editing a
  // finished sketch is not ported" in red, another sketch's item finishes the open sketch for nothing, Edit Fillet skips
  // the finish, or the dialog's amend is refused; why_new=2026-10-25 Red Team and state-machine reviews (the other-sketch
  // and fillet rows: the third pass); seam=an in-process runtime and the dialog's call builder; no_claim=the dialog's
  // rendering.
  it("finishes the open sketch before Edit Feature and leaves its own item alone", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "one");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [30, 0], p1: [50, 10] } }, "another");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const e = await mutated({ op: "solid.extrude", params: { distance: 5 } }, "every profile");
    const open = await mutated({ op: "sketch.create", params: { plane: "XZ" } }, "a second sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [10, 0]] } }, "a line");
    const errors = () => useStore.getState().messages.filter((m) => m.error).length;
    const before = errors();
    await editFeature(open.feature);
    expect([useStore.getState().snapshot!.state.activeSketch, useStore.getState().dialog, errors()]).toEqual([open.feature, null, before]);
    // Another sketch's item: the open sketch is finished, and Edit Sketch opens that one.
    const first = useStore.getState().snapshot!.steps.find((x) => x.command === "sketch.create")!.stepId;
    await editFeature(first);
    expect(useStore.getState().snapshot!.state.activeSketch).toBe(first);
    expect(useStore.getState().snapshot!.steps.filter((x) => x.command === "sketch.finish" && x.params["sketch"] === open.feature)).toHaveLength(1);
    await editFeature(e.feature);
    expect(useStore.getState().snapshot!.state.activeSketch).toBeNull();
    const d = useStore.getState().dialog as Extract<Dialog, { kind: "extrude" }>;
    expect([d.kind, d.editing]).toEqual(["extrude", e.feature]);
    await mutated(extrudeCall({ ...d, distance: "8 mm" }) as OpCall, "thicker, from the dialog");
    expect(useStore.getState().snapshot!.state.bodies[0]!.measures.volume_mm3).toBeCloseTo(2 * 200 * 8, 6);
    useStore.getState().openDialog(null);
    // Edit Fillet takes the same way: the open sketch is finished first.
    const f = await mutated({ op: "solid.fillet", params: { edges: [{ step: e.feature, role: "side:l1|side:l2" }], radius: 1 } }, "a corner");
    await mutated({ op: "sketch.create", params: { plane: "YZ" } }, "a third sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [5, 0]] } }, "a line");
    await editFeature(f.feature);
    const fd = useStore.getState().dialog as Extract<Dialog, { kind: "fillet" }>;
    expect([useStore.getState().snapshot!.state.activeSketch, fd.kind, fd.editing]).toEqual([null, "fillet", f.feature]);
    useStore.getState().openDialog(null);
  });

  // Value: protects=viewport picking (viewport.rs pick): an edge within 6 px is picked before the face around it, an
  // edge behind the nearest face is never picked through it except in Wireframe, a face in front of an origin plane wins unless Create
  // Sketch shows the planes through bodies, and hidden bodies and a dialog's accepted kinds filter the pick;
  // fails_when=the depth check goes (a click on the top face selects the hidden back edge for a fillet), planes win
  // through bodies outside Create Sketch, or hidden bodies (their faces or their edges) or the accepted kinds are
  // ignored; why_new=pick.ts has no test (the hidden edge row: 2026-10-25 testing review); seam=an in-process transport
  // for the body's mesh; no_claim=pick tolerances at other zooms and how planes are drawn.
  it("picks visible edges first, never through a face, and planes through bodies only in Create Sketch", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "an outline");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 10 } }, "a plate");
    const s = useStore.getState();
    const body = s.snapshot!.bodies[0]!;
    const input: PickInput = { bodies: s.snapshot!.bodies, meshes: s.meshes, hidden: new Set(), planeSize: 6, accept: new Set(["edge", "face", "plane"]), planesXray: false };
    // From the home view (front-right-top) the front-right vertical edge is in sight; the back-left one is behind the
    // top face; the XY plane's square under the plate is behind its front face.
    const front = project([40, 0, 5]), behind = project([0, 30, 5]), under = project([5, 3, 0]);
    const edge = pickAt(front.x, front.y, input)?.sel;
    expect(edge?.kind).toBe("edge");
    expect(body.edges[(edge as { index: number }).index]!.ref?.role).toBe("side:l1|side:l2");
    expect(pickAt(behind.x, behind.y, input)?.sel).toMatchObject({ kind: "face", body: body.name });
    expect(pickAt(behind.x, behind.y, { ...input, accept: new Set(["edge"]) })).toBeNull(); // the Fillet dialog takes edges only
    expect(pickAt(under.x, under.y, input)?.sel).toMatchObject({ kind: "face", body: body.name });
    expect(pickAt(under.x, under.y, { ...input, planesXray: true })?.sel).toEqual({ kind: "plane", name: "XY" });
    expect(pickAt(under.x, under.y, { ...input, hidden: new Set([body.name]) })?.sel).toEqual({ kind: "plane", name: "XY" });
    expect(pickAt(front.x, front.y, { ...input, planeSize: 0, hidden: new Set([body.name]) })).toBeNull(); // nor a hidden body's edge
    // Upstream's 6 px: 5 px off the edge still picks it, 8 px off picks the face beside it.
    expect(pickAt(front.x - 5, front.y, { ...input, planeSize: 0 })?.sel.kind).toBe("edge");
    expect(pickAt(front.x - 8, front.y, { ...input, planeSize: 0 })?.sel.kind).toBe("face");
    // Wireframe draws no faces, so nothing hides the back edge (viewport.rs:4124); the face is still picked off edges.
    expect(pickAt(behind.x, behind.y, { ...input, wireframe: true })?.sel.kind).toBe("edge");
    expect(pickAt(front.x - 8, front.y, { ...input, planeSize: 0, wireframe: true })?.sel.kind).toBe("face");
  });

  // Value: protects=TODOS "Fillet hover and clicks pick against the committed bodies while a preview is drawn": with a
  // Fillet preview drawn, the edge lit under the pointer is the edge a click picks. Picks are tested against the
  // committed bodies (upstream view_pick: the session's world, under the preview's layer), and the hovered edge is lit
  // from the committed body's mesh over the preview, as upstream's build_highlight draws it; fails_when=the hover's
  // committed index is lit on the preview's mesh, whose edges are numbered anew (after the first pick another edge
  // lights than the one a click takes); why_new=2026-10-25 Red Team, third pass; seam=an in-process runtime and the
  // viewport's pick input; no_claim=the WebGL drawing (checked in the browser).
  it("lights the edge a click picks while a Fillet preview is drawn", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "an outline");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const e = await mutated({ op: "solid.extrude", params: { distance: 10, name: "X" } }, "a plate");
    const s = useStore.getState();
    const committed = s.snapshot!.bodies;
    const mesh = s.meshes.get(committed[0]!.meshId)!;
    const linesOf = (m: { lines: Float32Array; edges: readonly { start: number; count: number }[] }, k: number) => {
      const r = m.edges[k];
      return r ? Array.from(m.lines.slice(3 * r.start, 3 * (r.start + r.count))) : [];
    };
    // No preview: a body lights its own hover.
    const plain = hoverLit({ kind: "edge", body: "X", index: 3 }, committed, committed);
    expect(plain).toEqual({ body: { kind: "edge", body: "X", index: 3 }, over: null });
    // The Fillet dialog with the front-right corner picked, and its preview drawn.
    const corner = committed[0]!.edges.findIndex((x) => x.ref?.role === "side:l1|side:l2");
    const call: OpCall = { op: "solid.fillet", params: { edges: [{ step: e.feature, role: "side:l1|side:l2" }], radius: 3 } };
    s.openDialog({ kind: "fillet", edges: [{ body: "X", index: corner, ref: { step: e.feature, role: "side:l1|side:l2" }, label: "side:l1|side:l2" }], radius: "3 mm" });
    s.requestPreview(call);
    const key = previewKey(call, designNow(s.snapshot!.state));
    for (let i = 0; i < 100 && useStore.getState().previewFor !== key; i++) await new Promise((r) => setTimeout(r, 5));
    const preview = useStore.getState().preview!;
    expect(preview.snapshot.bodies[0]!.meshId).not.toBe(committed[0]!.meshId);
    const drawnMesh = preview.meshes.get(preview.snapshot.bodies[0]!.meshId)!;
    // What is lit for a hover on each committed edge (as pickAt over the committed bodies names it) is that edge.
    let renumbered = 0;
    for (let k = 0; k < mesh.edges.length; k++) {
      const lit = hoverLit({ kind: "edge", body: "X", index: k }, committed, preview.snapshot.bodies);
      const lines = lit.over ? linesOf(useStore.getState().meshes.get(lit.over.meshId)!, lit.over.index) : lit.body?.kind === "edge" ? linesOf(drawnMesh, lit.body.index) : [];
      if (JSON.stringify(linesOf(drawnMesh, k)) !== JSON.stringify(linesOf(mesh, k))) renumbered++;
      expect(lines, `edge ${k}`).toEqual(linesOf(mesh, k));
    }
    expect(renumbered).toBeGreaterThan(0); // the preview's numbering differs: the check above is not vacuous
    // A face (Redefine and Intersect take faces with a preview drawn) is lit over the preview from the committed mesh too.
    expect(hoverLit({ kind: "face", body: "X", index: 2 }, committed, preview.snapshot.bodies)).toEqual({ body: null, over: { kind: "face", body: "X", meshId: committed[0]!.meshId, index: 2 } });
    // A whole body (a Browser row hovered) names no index: the preview's body of that name lights it.
    expect(hoverLit({ kind: "body", body: "X" }, committed, preview.snapshot.bodies)).toEqual({ body: { kind: "body", body: "X" }, over: null });
    // A pick at the corner, under the preview's rounded face, is still the committed corner: a click there takes it out.
    const at = project([40, 0, 5]);
    const input: PickInput = { bodies: committed, meshes: useStore.getState().meshes, hidden: new Set(), planeSize: 0, accept: new Set(["edge"]), planesXray: false };
    expect(pickAt(at.x, at.y, input)?.sel).toEqual({ kind: "edge", body: "X", index: corner });
    s.requestPreview(null);
    useStore.getState().openDialog(null);
  });

  // Value: protects=picking raycasts against the mesh the snapshot carries now: a fresh runtime numbers its meshes
  // from m1 again, and a pick must not hit the previous runtime's body of the same id; fails_when=pick meshes are
  // cached by mesh id (a 5 x 5 plate picked as the 40 x 30 one); why_new=pre-landing review pass 2 (testing);
  // seam=an in-process transport; no_claim=GPU resources (pick meshes are never drawn).
  it("picks the current mesh when a new runtime reuses a mesh id", async () => {
    const plate = async (p1: [number, number]): Promise<PickInput> => {
      await connected();
      await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
      await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1 } }, "an outline");
      await mutated({ op: "sketch.finish", params: {} }, "done");
      await mutated({ op: "solid.extrude", params: { distance: 10 } }, "a plate");
      const s = useStore.getState();
      return { bodies: s.snapshot!.bodies, meshes: s.meshes, hidden: new Set(), planeSize: 0, accept: new Set(["face"]), planesXray: false };
    };
    const big = await plate([40, 30]);
    const at = project([30, 25, 10]); // on the big plate's top, beside where a 5 x 5 plate ends
    expect(pickAt(at.x, at.y, big)?.sel.kind).toBe("face");
    const small = await plate([5, 5]);
    expect(small.bodies[0]!.meshId).toBe(big.bodies[0]!.meshId); // both are mesh "m1"
    expect(pickAt(at.x, at.y, small)).toBeNull();
  });

  // Value: protects=a runtime's `failed` answer (a defect, or a worker that died) becomes a refusal with an error in
  // the status line, busy clears, the design is read again, and the next mutation still lands; a failed dry run of the
  // Dimension tool says so and drops its picks, and a dry run answering after Esc changes nothing; fails_when=mutate
  // throws on `failed` (every tool's edit rejects), the store keeps a stale revision, or a late dry run brings back a
  // dimension the user cleared; why_new=pre-landing review pass 2; seam=an in-process transport whose handle is
  // wrapped; no_claim=the worker's own guard.
  it("turns failed answers into refusals and drops late Dimension answers", async () => {
    const rt = await connected();
    const handle = rt.handle.bind(rt);
    let failing: Request["kind"] | null = "mutate";
    const defect = { code: "Internal" as const, what: "runtime defect", recovery: "", sideEffects: "unknown" as const, context: {} };
    rt.handle = (req) => {
      if (req.kind === failing) {
        if (req.kind === "mutate") handle(req); // it landed before the defect
        return { kind: "failed", error: defect };
      }
      return handle(req);
    };
    const r = await useStore.getState().mutate({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    expect(r.ok).toBe(false);
    expect(useStore.getState().status).toMatchObject({ error: true });
    expect(useStore.getState().busy).toBe(false);
    expect(useStore.getState().snapshot!.state.revision).toBe(rt.ops.getState().revision); // read again
    failing = null;
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, "a square");
    startTool("sketch.dimension");
    const p = screenOf("p2"), q = screenOf("p3");
    failing = "preview";
    await toolClick((p.x + q.x) / 2, (p.y + q.y) / 2, false);
    expect(useStore.getState().status).toMatchObject({ error: true, text: "Dimension: runtime defect" });
    expect(useTool.getState()).toMatchObject({ dim: null, picks: [] });
    failing = null;
    const pending = toolClick((p.x + q.x) / 2, (p.y + q.y) / 2, false);
    resetToolPending(); // Esc while the dry run is out
    await pending;
    expect(useTool.getState()).toMatchObject({ dim: null, picks: [] });
  });

  // Value: protects=a worker that dies answers every waiting and later request as `failed`, one that dies before it is
  // ready rejects `ready` (the startup banner shows why), and a request sent before the worker's hello waits for it
  // (answered failed when the hello fails); fails_when=a dead worker leaves the mutation queue waiting forever with busy
  // set, or a request posted during startup is lost; why_new=pre-landing review pass 2 (red team; the startup rows: the
  // 2026-10-25 third pass); seam=a stand-in transport; no_claim=the browser's Worker error event shape beyond .message.
  it("answers failed when the worker dies", async () => {
    const t: Transport = { onmessage: null, postMessage: () => undefined };
    const client = new RuntimeClient(t);
    t.onmessage!({ data: { nuocad: 1, kind: "ready" } });
    await client.ready;
    const waiting = client.request({ kind: "snapshot" });
    t.onerror!({ message: "out of memory" });
    expect(await waiting).toMatchObject({ kind: "failed", error: { what: expect.stringContaining("out of memory") } });
    expect((await client.request({ kind: "snapshot" })).kind).toBe("failed");
    const early: Transport = { onmessage: null, postMessage: () => undefined };
    const starting = new RuntimeClient(early);
    early.onerror!(new Error("module failed to load"));
    await expect(starting.ready).rejects.toThrow("module failed to load");
    // A request sent while the worker still loads waits for its hello (posted before, it would find no handler and get
    // no answer); after a failed hello it answers failed.
    const sent: unknown[] = [];
    const loading: Transport = { onmessage: null, postMessage: (m) => void sent.push(m) };
    const first = new RuntimeClient(loading);
    const asked = first.request({ kind: "snapshot" });
    await Promise.resolve();
    expect(sent).toEqual([]);
    loading.onmessage!({ data: { nuocad: 1, kind: "ready" } });
    await first.ready;
    await Promise.resolve();
    expect(sent).toEqual([{ nuocad: 1, id: 1, body: { kind: "snapshot" } }]);
    void asked;
    const broken: Transport = { onmessage: null, postMessage: (m) => void sent.push(m) };
    const never = new RuntimeClient(broken);
    const early2 = never.request({ kind: "snapshot" });
    broken.onmessage!({ data: { nuocad: 1, kind: "failed", error: "wasm 404" } });
    expect(await early2).toMatchObject({ kind: "failed", error: { what: expect.stringContaining("did not start: wasm 404") } });
    expect(sent).toHaveLength(1);
  });

  /** The keydown listener installKeys adds, driven with stand-in events (no DOM in the unit lane). */
  const standInKeys = async () => {
    const g = globalThis as unknown as { addEventListener: unknown; removeEventListener: unknown; innerWidth: number; innerHeight: number };
    const saved = [g.addEventListener, g.removeEventListener];
    const handlers = new Map<string, (e: unknown) => void>();
    g.addEventListener = (type: string, fn: (e: unknown) => void, capture?: boolean) => handlers.set(capture === true ? `${type}:capture` : type, fn);
    g.removeEventListener = () => undefined;
    g.innerWidth ??= 800;
    g.innerHeight ??= 600;
    const { installKeys } = await import("../src/ui/keys.js");
    installKeys();
    [g.addEventListener, g.removeEventListener] = saved;
    return (k: string, timeStamp: number, shift = false, repeat = false) =>
      handlers.get("keydown")!({ key: k, repeat, ctrlKey: false, metaKey: false, altKey: false, shiftKey: shift, timeStamp, target: { tagName: "DIV" }, preventDefault: () => undefined });
  };
  const settled = async () => {
    for (let i = 0; i < 40 && (useStore.getState().busy || i < 4); i++) await new Promise((r) => setTimeout(r, 2));
  };
  const sketching = () => useStore.getState().snapshot!.state.activeSketch !== null;
  /** Turns "Double Esc finishes the sketch" on for one test (off by default since upstream f44cc19ede). */
  const doubleEscFinishes = () => {
    setPref("escape_twice_finishes_sketch", true);
    onTestFinished(() => setPref("escape_twice_finishes_sketch", false));
  };

  // Value: protects=upstream #3950 (ported at e94900933daf): a second Esc within 0.4 s finishes the open sketch, keeping
  // it, also when the first press put a tool down; presses further apart, another key between them, or a pair outside a
  // sketch only clear; a sketch left blank is taken away instead (one retract) so no empty sketch stays behind;
  // fails_when=single presses finish, a double press keeps a blank sketch, or a tool's Esc is not counted;
  // why_new=solidcraft sync to e94900933daf; seam=the keydown listener with stand-in events and an in-process runtime;
  // no_claim=the value box's own Esc (React) and the camera's return.
  it("finishes a sketch on a quick double Esc and takes a blank one away", async () => {
    await connected();
    const key = await standInKeys();
    doubleEscFinishes();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [30, 10]] } }, "a line");
    key("Escape", 1000), key("Escape", 1600); // apart
    key("Escape", 3000), key("x", 3050), key("Escape", 3100); // another key between
    await settled();
    expect(sketching()).toBe(true);
    startTool("sketch.line");
    key("Escape", 6000); // puts the tool down
    key("Escape", 6200); // and finishes
    await settled();
    expect(sketching()).toBe(false);
    expect(useStore.getState().snapshot!.sketches).toHaveLength(1);
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a blank sketch");
    key("Escape", 8000), key("Escape", 8100);
    await settled();
    expect(sketching()).toBe(false);
    expect(useStore.getState().snapshot!.sketches).toHaveLength(1); // the blank one is gone
    expect(useStore.getState().snapshot!.steps.at(-1)).toMatchObject({ command: "sketch.create", retracted: true });
    const revision = useStore.getState().snapshot!.state.revision;
    key("Escape", 10000), key("Escape", 10100); // outside a sketch: nothing lands
    await settled();
    expect(useStore.getState().snapshot!.state.revision).toBe(revision);
  });

  // Value: protects=the spline tools' gestures (tools.rs undo_spline_point, finish, periodic_start_snap) and the ellipse
  // tool's three clicks, each sending its command; fails_when=Backspace deletes or drops all points, Esc drops the spline,
  // a click on the start adds a point or sends no periodic, or the tool ends; why_new=no test drove the new tools;
  // seam=none (an in-process runtime, stand-in key events); no_claim=the right-click finish (Viewport.tsx) and snapping.
  it("draws splines and an ellipse with the tools: Backspace takes a point back, Esc finishes, a click on the start closes", async () => {
    await connected();
    const key = await standInKeys();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    const steps = () => useStore.getState().snapshot!.steps;
    startTool("sketch.spline.fit_point");
    for (const pos of [[5, 5], [15, 12], [25, 5], [30, 20]] as const) await place({ pos });
    const before = steps().length;
    key("Backspace", 20000);
    expect(useTool.getState().pts.map((p) => p.pos)).toEqual([[5, 5], [15, 12], [25, 5]]);
    expect(steps()).toHaveLength(before);
    // A double-click (two clicks on one spot) places one point: a spline's consecutive points must differ, and a
    // repeated one made the finished spline refused.
    const spot = projector(activeSketch()!)([28, 15])!;
    toolMove(spot.x, spot.y, { ctrl: false, alt: false, shift: false });
    await toolClick(spot.x, spot.y, false);
    await toolClick(spot.x, spot.y, false);
    expect(useTool.getState().pts).toHaveLength(4);
    key("Backspace", 20500);
    // Esc finishes with the points so far: an open spline, and the tool stays out for the next.
    key("Escape", 21000);
    await settled();
    expect(steps().at(-1)).toMatchObject({ command: "sketch.spline.fit_point", params: { points: [[5, 5], [15, 12], [25, 5]] } });
    expect((steps().at(-1) as { params: Record<string, unknown> }).params["periodic"]).toBeUndefined();
    expect([useStore.getState().tool, useTool.getState().pts]).toEqual(["sketch.spline.fit_point", []]);
    // Three points down, a click 2 px from the first closes the spline round it (within 8 px).
    for (const pos of [[0, -20], [10, -20], [10, -10]] as const) await place({ pos });
    const first = projector(activeSketch()!)([0, -20])!;
    toolMove(first.x + 2, first.y, { ctrl: false, alt: false, shift: false });
    await toolClick(first.x + 2, first.y, false);
    await settled();
    expect(steps().at(-1)).toMatchObject({ command: "sketch.spline.fit_point", params: { points: [[0, -20], [10, -20], [10, -10]], periodic: true } });
    const closed = activeSketch()!.curves.find((c) => c.type === "spline" && c.periodic);
    expect(closed?.type === "spline" && closed.points.length === 4 && closed.points[3] === closed.points[0]).toBe(true);
    expect(useTool.getState().pts).toEqual([]);
    // The ellipse: its centre, the end of its major axis, then a point on it.
    startTool("sketch.ellipse");
    for (const pos of [[40, 0], [50, 0], [40, 4]] as const) await place({ pos });
    await settled();
    expect(steps().at(-1)).toMatchObject({ command: "sketch.ellipse", params: { center: [40, 0], major: [50, 0], minor: [40, 4] } });
    expect(activeSketch()!.curves.find((c) => c.type === "ellipse")).toMatchObject({ r: 4 });
    expect([useStore.getState().tool, useTool.getState().pts]).toEqual(["sketch.ellipse", []]);
    endTool();
  });

  // Value: protects=a press on a selected point drags the whole selection (`with` the others), Esc mid-drag drops only
  // the drag (the selection and the open sketch stay), a dialog opening mid-drag takes the gesture over, and a move after
  // the sketch closed drops the grab; fails_when=dragPress ignores the selection, keys.ts lets the drag's Esc fall through
  // to clearing the selection, the store subscription misses dialogs, or dragMove previews a drag after its sketch closed;
  // why_new=the gesture test covers a lone point, the tool takeover and dragCancel called directly; seam=the keydown
  // listener with stand-in events and an in-process runtime; no_claim=the pointer threshold and pointercancel in
  // Viewport.tsx (React).
  it("drags a selection by a selected point, and drops a drag on Esc, a dialog or a sketch change", async () => {
    const rt = await connected();
    const key = await standInKeys();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [5, 5] } }, "a point");
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [-5, 5] } }, "another point");
    const sk = activeSketch()!;
    const pt = (id: string) => activeSketch()!.points.find((p) => p.id === id)!.pos;
    useStore.getState().select({ kind: "skpoint", id: "p1" });
    useStore.getState().select({ kind: "skpoint", id: "p2" }, "toggle");
    const at = screenOf("p1"), to = projector(sk)([8, 9])!;
    expect(dragPress(at.x, at.y)).toBe(true);
    dragMove(to.x, to.y);
    const call = dragCall({ entity: "p1", from: toSketch(sk, at.x, at.y)!, with: ["p2"], sketch: sk.stepId }, toSketch(sk, to.x, to.y)!);
    const key0 = previewKey(call, designNow(rt.ops.getState()));
    for (let i = 0; i < 50 && useStore.getState().previewFor !== key0; i++) await new Promise((r) => setTimeout(r, 2));
    expect(useStore.getState().previewFor).toBe(key0); // the preview is of the selection drag
    await dragRelease();
    expectClose(pt("p1"), [8, 9], 1e-6);
    expectClose(pt("p2"), [-2, 9], 1e-6); // moved by the same (3, 4)
    expect(rt.ops.foldedSteps().at(-1)!.params).toMatchObject({ entity: "p1", with: ["p2"] });

    // Esc drops the drag and nothing else: the selection and the sketch stay.
    const back = screenOf("p1"), away = projector(activeSketch()!)([0, 20])!;
    expect(dragPress(back.x, back.y)).toBe(true);
    dragMove(away.x, away.y);
    key("Escape", 50_000);
    expect(dragCancel()).toBe(false);
    expect(useStore.getState().selection).toHaveLength(2);
    expect(useStore.getState().snapshot!.state.activeSketch).not.toBeNull();

    // A dialog opening mid-drag takes the gesture over.
    expect(dragPress(back.x, back.y)).toBe(true);
    dragMove(away.x, away.y);
    useStore.getState().openDialog({ kind: "createSketch" });
    expect(dragCancel()).toBe(false);
    useStore.getState().openDialog(null);

    // The sketch closing under a grab, another opening: the next move drops the grab rather than previewing a drag of
    // the first sketch's point in the second.
    expect(dragPress(back.x, back.y)).toBe(true);
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a second sketch");
    dragMove(away.x, away.y);
    expect(dragCancel()).toBe(false);
    expect(useStore.getState().preview).toBeNull();
    expect(useStore.getState().previewFor).toBeNull();
  });

  /** The key listeners installKeys adds, driven with stand-in events (no DOM in the unit lane). */
  const keyListeners = async () => {
    const g = globalThis as unknown as { addEventListener: unknown; removeEventListener: unknown; innerWidth: number; innerHeight: number };
    const saved = [g.addEventListener, g.removeEventListener];
    const handlers = new Map<string, (e: unknown) => void>();
    g.addEventListener = (type: string, fn: (e: unknown) => void, capture?: boolean) => handlers.set(capture === true ? `${type}:capture` : type, fn);
    g.removeEventListener = () => undefined;
    g.innerWidth ??= 800;
    g.innerHeight ??= 600;
    const keys = await import("../src/ui/keys.js");
    keys.installKeys();
    [g.addEventListener, g.removeEventListener] = saved;
    const ev = (key: string, timeStamp: number, o: { repeat?: boolean; shift?: boolean; ctrl?: boolean; meta?: boolean } = {}) => ({ key, repeat: o.repeat ?? false, ctrlKey: o.ctrl ?? false, metaKey: o.meta ?? false, altKey: false, shiftKey: o.shift ?? false, timeStamp, target: { tagName: "DIV" }, preventDefault: () => undefined });
    return {
      ...keys,
      handlers,
      ev,
      down: (key: string, t: number, o: Parameters<typeof ev>[2] = {}) => handlers.get("keydown")!(ev(key, t, o)),
      up: (key: string, t: number) => handlers.get("keyup")!(ev(key, t)),
    };
  };
  const deg = (rad: number) => (rad * 180) / Math.PI;
  /** The signed difference between two headings in degrees, past the wrap. */
  const apart = (a: number, b: number) => ((((a - b) % 360) + 540) % 360) - 180;

  // Value: protects=upstream #4090 (ported at f79cbc216cf9): an arrow tap is one animated 15° step, and a tap while a
  // step is in flight turns from where that step is going (30° in all); held past 150 ms the turn goes on at 90°/s by
  // frame time (Shift twice as fast) and moves where the tap's step is going rather than cutting it short, so a press is
  // one step plus the steady turn; key repeat changes nothing, a stalled frame turns 0.1 s worth at most, and only the
  // arrow's release or blur stops it; fails_when=key repeats each start a step, the taps do not add up, the hold
  // cancels the tap's step (a 200 ms Shift press ends near 30°, not past 90°), another key's release stops the turn, a
  // stall jolts it, or blur leaves it turning; why_new=solidcraft sync to f79cbc216cf9 (release, stall, blur: /ship
  // coverage audit; the step kept: /ship review Red Team); seam=the key listeners with stand-in events, stepKeyHold and
  // camera.tick driven by hand for the frames; no_claim=the frame loop itself (requestAnimationFrame; browser). Left
  // and right turn the other way than upstream's, as a mouse drag does (owner, 2026-12-14): Left lowers the yaw.
  it("steps the view per arrow tap and turns it steadily while an arrow is held", async () => {
    const { down, up, handlers, stepKeyHold, TAP_MS } = await keyListeners();
    const settle = () => camera.tick(performance.now() + 60_000);
    camera.set({ ...DEFAULT_CAMERA, yaw: 0 });
    down("ArrowLeft", 1000), up("ArrowLeft", 1050);
    expect(stepKeyHold(1066)).toBe(false);
    expect(deg(camera.goal().yaw)).toBeCloseTo(-15, 9);
    camera.tick(performance.now() + 200); // part way
    const mid = deg(camera.get().yaw);
    expect(mid < 0 && mid > -15).toBe(true);
    down("ArrowLeft", 1300), up("ArrowLeft", 1350);
    expect(deg(camera.goal().yaw)).toBeCloseTo(-30, 9);
    settle();
    expect(deg(camera.get().yaw)).toBeCloseTo(-30, 9);
    /** Holds an arrow for a second of 16 ms frames; returns the turn each frame adds to where the view is going. */
    const hold = (key: string, shift: boolean, repeats: boolean) => {
      camera.set({ ...DEFAULT_CAMERA, yaw: 0 });
      down(key, 5000, { shift });
      const steps: number[] = [];
      for (let i = 1, t = 5016; t <= 6000; i++, t += 16) {
        if (repeats && i % 3 === 0) down(key, t, { repeat: true, shift }); // the browser's key repeat, every third frame
        const before = camera.goal().yaw;
        expect(stepKeyHold(t)).toBe(true);
        steps.push(deg(camera.goal().yaw - before));
      }
      up(key, 6000);
      const held = camera.goal().yaw;
      expect(stepKeyHold(6016)).toBe(false);
      expect(camera.goal().yaw).toBe(held);
      settle();
      // The tap's step and the steady turn, end to end.
      expect(apart(deg(camera.get().yaw), (key === "ArrowLeft" ? -1 : 1) * (shift ? 90 : 15) + steps.reduce((a, b) => a + b, 0))).toBeCloseTo(0, 9);
      return steps;
    };
    const plain = hold("ArrowRight", false, false);
    const firstTurn = plain.findIndex((d) => d !== 0);
    expect(5016 + 16 * firstTurn).toBeGreaterThanOrEqual(5000 + TAP_MS);
    for (const d of plain.slice(firstTurn)) expect(d).toBeCloseTo(90 * 0.016, 9);
    expect(hold("ArrowRight", false, true)).toEqual(plain);
    for (const d of hold("ArrowLeft", true, false).slice(firstTurn)) expect(d).toBeCloseTo(-180 * 0.016, 9);
    // Held past the tap's 0.5 s step, with the camera ticking every frame: the turn goes on at 90°/s on the camera itself.
    camera.set({ ...DEFAULT_CAMERA, yaw: 0 });
    const h0 = performance.now();
    down("ArrowRight", h0);
    const late: number[] = [];
    for (let t = h0 + 16; t <= h0 + 1000; t += 16) {
      camera.tick(t);
      const before = camera.get().yaw;
      stepKeyHold(t);
      if (t - h0 >= 700) late.push(deg(camera.get().yaw - before));
    }
    up("ArrowRight", h0 + 1000);
    for (const d of late) expect(d).toBeCloseTo(90 * 0.016, 9);
    // A press just past a tap, with the step animating: one quarter turn plus the frames past the tap, never less.
    camera.set({ ...DEFAULT_CAMERA, yaw: 0 });
    const t0 = performance.now();
    down("ArrowLeft", t0, { shift: true });
    let past = 0;
    for (let t = t0 + 16; t <= t0 + 200; t += 16) {
      camera.tick(t);
      stepKeyHold(t);
      if (t - t0 >= TAP_MS) past++;
    }
    up("ArrowLeft", t0 + 200);
    settle();
    expect(apart(deg(camera.get().yaw), -(90 + past * 180 * 0.016))).toBeCloseTo(0, 6);
    // Another key's release leaves the turn going; a frame after a stall turns at most 0.1 s worth; blur ends the hold
    // (a window that loses focus sends no keyup).
    camera.set({ ...DEFAULT_CAMERA, yaw: 0 });
    down("ArrowRight", 9000);
    stepKeyHold(9016);
    up("Shift", 9100);
    expect(stepKeyHold(9200)).toBe(true);
    const before = camera.goal().yaw;
    stepKeyHold(11200); // two seconds later
    expect(deg(camera.goal().yaw - before)).toBeCloseTo(9, 9);
    handlers.get("blur")!({});
    expect(stepKeyHold(11216)).toBe(false);
    settle();
  });

  // Value: protects=the view keys as upstream binds them: Up raises the eye 15° and Down lowers it (view_navigation.rs
  // turn: "up" is +pitch); a held arrow ends when Cmd or Ctrl goes down or Cmd comes up (macOS sends no keyup for a key
  // released under Cmd); a second arrow takes the hold over, so only its release ends it; an open menu keeps the arrows
  // (no step, no hold, no pan); Ctrl+arrows pan at once, so two pans add up; fails_when=the vertical arrows turn the
  // wrong way (as they did since the UI port), a hold outlives an arrow released under Cmd (the view spins on), the
  // first arrow's release ends a second arrow's turn, arrows turn the view behind a menu, or a pan animates and a second
  // pan starts from the first one's middle; why_new=/ship review (state machines, design); seam=the key listeners with
  // stand-in events; no_claim=the menu's own key handling (React) and the operating system's key events.
  it("binds the view keys as upstream: pitch, Cmd release, a second arrow, menus and pans", async () => {
    const { down, up, stepKeyHold, handlers, ev } = await keyListeners();
    const settle = () => camera.tick(performance.now() + 60_000);
    camera.set({ ...DEFAULT_CAMERA, yaw: 0, pitch: 0 });
    down("ArrowUp", 1000), up("ArrowUp", 1050);
    expect(deg(camera.goal().pitch)).toBeCloseTo(15, 9);
    down("ArrowDown", 1100), up("ArrowDown", 1150);
    expect(deg(camera.goal().pitch)).toBeCloseTo(0, 9);
    settle();
    // Cmd going down, or Cmd coming up, ends a hold whose arrow may have been released under it.
    for (const end of [() => down("Meta", 2300, { meta: true }), () => up("Meta", 2300), () => down("Control", 2300, { ctrl: true })]) {
      down("ArrowLeft", 2000);
      expect(stepKeyHold(2200)).toBe(true);
      end();
      expect(stepKeyHold(2316)).toBe(false);
      settle();
    }
    // A second arrow takes the hold over.
    down("ArrowRight", 3000);
    down("ArrowUp", 3050);
    up("ArrowRight", 3100);
    expect(stepKeyHold(3300)).toBe(true);
    up("ArrowUp", 3400);
    expect(stepKeyHold(3416)).toBe(false);
    settle();
    // An open menu keeps the arrows.
    useStore.setState({ menus: 1 });
    try {
      const at = camera.get();
      down("ArrowLeft", 4000);
      down("ArrowRight", 4050, { ctrl: true });
      expect(stepKeyHold(4300)).toBe(false);
      expect(camera.goal()).toEqual(at);
    } finally {
      useStore.setState({ menus: 0 });
    }
    // Ctrl+arrows pan at once: no animation, and two pans add up.
    camera.set({ ...DEFAULT_CAMERA, target: [0, 0, 0] });
    down("ArrowRight", 5000, { ctrl: true });
    const once = camera.get().target;
    expect(camera.goal()).toBe(camera.get());
    expect(Math.hypot(...once)).toBeGreaterThan(0);
    down("ArrowRight", 5010, { ctrl: true });
    camera.get().target.forEach((v, i) => expect(v).toBeCloseTo(2 * once[i]!, 9));
    // The model moves with the arrow, as under a pan drag.
    const size = { width: view.width, height: view.height };
    Object.assign(view, { width: 800, height: 600 });
    try {
      for (const [key, dx, dy] of [["ArrowRight", 1, 0], ["ArrowLeft", -1, 0], ["ArrowUp", 0, -1], ["ArrowDown", 0, 1]] as const) {
        camera.set({ ...DEFAULT_CAMERA, target: [0, 0, 0] });
        syncCamera(camera.get());
        const a = project([0, 0, 0])!;
        down(key, 6000, { ctrl: true });
        syncCamera(camera.get());
        const b = project([0, 0, 0])!;
        expect([key, Math.sign(Math.round(b.x - a.x)), Math.sign(Math.round(b.y - a.y))]).toEqual([key, dx, dy]);
      }
    } finally {
      Object.assign(view, size);
    }
    // A repeat after the hold ended (blur) starts nothing, and an arrow typed into a text field is the field's.
    camera.set({ ...DEFAULT_CAMERA, yaw: 0 });
    down("ArrowLeft", 7000);
    handlers.get("blur")!({});
    const g0 = camera.goal().yaw;
    down("ArrowLeft", 7300, { repeat: true });
    expect([camera.goal().yaw, stepKeyHold(7500)]).toEqual([g0, false]);
    settle();
    const at = camera.goal();
    handlers.get("keydown")!({ ...ev("ArrowLeft", 8000), target: { tagName: "INPUT" } });
    expect([camera.goal(), stepKeyHold(8300)]).toEqual([at, false]);
  });

  // Value: protects=the camera across a glide: a glide sets out the short way round, one whose end a held arrow moves
  // past half a turn from its start keeps turning the way it set out (its sweep moves with its end), set during a glide
  // cancels it, and an idle tick changes nothing and reports no animation (the viewport then stops re-rendering);
  // fails_when=animateTo turns the long way past ±180°, retarget lets the short way round flip the view about 100°
  // backwards in one frame, set leaves the glide running, or an idle tick keeps the render loop busy; why_new=/ship
  // review (state machines; the short way: 2026-10-25 testing review); seam=none; no_claim=the render loop (scene.tsx
  // useFrame).
  it("keeps a retargeted glide turning the way it set out, and lets set cancel it", () => {
    const rad = (d: number) => (d * Math.PI) / 180;
    camera.set({ ...DEFAULT_CAMERA, yaw: 0 });
    camera.animateTo({ ...DEFAULT_CAMERA, yaw: rad(171) }, 0);
    camera.tick(200);
    const before = camera.get().yaw;
    camera.retarget({ ...camera.goal(), yaw: camera.goal().yaw + rad(20) }); // past half a turn from where it started
    camera.tick(216);
    const step = deg(camera.get().yaw - before);
    expect(step > 0 && step < 20).toBe(true); // on the way it set out, not flipped back the short way
    camera.tick(60_000);
    expect(apart(deg(camera.get().yaw), 191)).toBeCloseTo(0, 9);
    // From 172° to -172° a glide turns 16° through 180°, not 344° back through 0°.
    camera.set({ ...DEFAULT_CAMERA, yaw: rad(172) });
    camera.animateTo({ ...DEFAULT_CAMERA, yaw: rad(-172) }, 0);
    camera.tick(250); // halfway through its 0.5 s
    expect(apart(deg(camera.get().yaw), 180)).toBeCloseTo(0, 6);
    camera.animateTo({ ...DEFAULT_CAMERA, yaw: 1 }, 0);
    camera.tick(100);
    const c = { ...camera.get(), target: [5, 0, 0] as V3 };
    camera.set(c);
    expect(camera.goal()).toBe(camera.get());
    expect(camera.tick(60_000)).toBe(false);
    expect(camera.get()).toEqual(c);
    const idle = camera.get();
    expect([camera.tick(70_000), camera.get()]).toEqual([false, idle]);
  });

  // Value: protects=an open menu takes the view keys until it closes: each opening counts once and its release counts
  // once, so two menus block until both are gone; fails_when=a lost or doubled decrement leaves the arrows dead after the
  // first menu, or a second menu's close frees them early; why_new=/ship review (state machines: Menu mount/unmount);
  // seam=the store action Menu's effect calls; no_claim=React running the effect.
  it("counts each open menu once while it holds the view keys", () => {
    const base = useStore.getState().menus;
    const a = useStore.getState().claimViewKeys(), b = useStore.getState().claimViewKeys();
    expect(useStore.getState().menus).toBe(base + 2);
    a();
    a();
    expect(useStore.getState().menus).toBe(base + 1);
    b();
    expect(useStore.getState().menus).toBe(base);
  });

  // Value: protects=leaving the page asks first only while the design has changes its file does not hold, and Ctrl+S,
  // Ctrl+Shift+S, Ctrl+O and Ctrl+N save, save as, open and start a new design instead of letting the browser save or open
  // a page (also from a text field, or from a box that stops the key's propagation); fails_when=a reload drops unsaved
  // work without asking, a saved design still asks, a file key reaches the browser, or the listener is not in the capture
  // phase; why_new=/ship review Red Team (the capture phase: 2026-10-25 design review), Save and Open
  // (docs/plans/2026-11-18-construction-replay.md step 1); seam=the key listeners with stand-in events, a stand-in FileIO
  // and an in-process runtime; no_claim=the browser's own leave dialog and file pickers, keys the browser keeps (Ctrl+N,
  // Ctrl+W in Chrome), and real DOM propagation (the stand-in records the capture flag).
  it("asks before leaving unsaved work, and the file keys save, open and start anew", async () => {
    const { handlers, ev } = await keyListeners();
    const leaving = () => {
      let asked = false;
      handlers.get("beforeunload")!({ preventDefault: () => (asked = true) });
      return asked;
    };
    const { setFileIO } = await import("../src/ui/file.js");
    const calls: string[] = [];
    let disk: Uint8Array | null = null;
    setFileIO({
      pick: async () => (calls.push("pick"), disk && { name: "plate.nuocad", bytes: disk }),
      save: async (name, bytes, handle) => (calls.push(`save ${name} ${handle === null ? "ask" : "same"}`), (disk = bytes), { name: "plate.nuocad", handle: "h" }),
      confirm: () => (calls.push("confirm"), true),
    });
    useStore.setState({ snapshot: null, doc: UNTITLED });
    expect(leaving()).toBe(false); // not connected yet
    await connected();
    expect(leaving()).toBe(false);
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    expect(leaving()).toBe(true);
    // The capture-phase listener has them before a value box or the S box can keep the key to itself.
    const fileKey = handlers.get("keydown:capture")!;
    const press = async (key: string, o: { ctrl?: boolean; shift?: boolean } = {}, tagName = "DIV") => {
      let p = false;
      fileKey({ ...ev(key, 2000, { ctrl: true, ...o }), target: { tagName }, preventDefault: () => (p = true) });
      await new Promise((r) => setTimeout(r, 20));
      await useStore.getState().settled();
      return p;
    };
    expect(await press("s", {}, "INPUT")).toBe(true); // from a field too
    expect(calls).toEqual(["save Untitled.nuocad ask"]);
    expect([leaving(), useStore.getState().doc.name, useStore.getState().status?.text]).toEqual([false, "plate", "Saved plate.nuocad"]);
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "the outline");
    expect(await press("s")).toBe(true);
    expect(calls.at(-1)).toBe("save plate.nuocad same");
    expect(await press("S", { shift: true })).toBe(true); // Save As asks again
    expect(calls.at(-1)).toBe("save plate.nuocad ask");
    const revision = useStore.getState().snapshot!.state.revision;
    expect(await press("n")).toBe(true);
    expect([useStore.getState().snapshot!.state.revision, useStore.getState().doc.name, calls.includes("confirm")]).toEqual([0, "Untitled", false]);
    expect(await press("o")).toBe(true);
    expect(calls.at(-1)).toBe("pick");
    const s = useStore.getState();
    expect([s.snapshot!.state.revision, s.doc.name, s.snapshot!.state.activeSketch !== null, s.tab, leaving()]).toEqual([revision, "plate", true, "SKETCH", false]);
    // Unsaved work asks before it goes.
    await mutated({ op: "undo" }, "undo");
    expect(await press("n")).toBe(true);
    expect(calls.at(-1)).toBe("confirm");
    setFileIO(null);
  });

  // Value: protects=a design saved in the app opens as it was: its timeline, undo and redo (the plan's first "Done when"),
  // the project's other files kept on the next save, and a refused file leaving the open design alone; fails_when=Open
  // drops the redo the saved design had, or the opened project's assets are lost on save, or a broken file replaces the
  // design; why_new=Save and Open; seam=the store and src/ui/file.ts with a stand-in FileIO over an in-process runtime;
  // no_claim=the browser's pickers and downloads.
  it("saves and opens a design with its timeline, undo and redo", async () => {
    const { openFile, saveDesign, setFileIO } = await import("../src/ui/file.js");
    const { readProject, writeProject } = await import("../src/project/container.js");
    let disk: Uint8Array | null = null;
    setFileIO({ pick: async () => null, save: async (name, bytes) => ((disk = bytes), { name, handle: null }), confirm: () => true });
    await connected();
    useStore.setState({ doc: UNTITLED });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the plate");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 5 } }, "plate thickness");
    await mutated({ op: "undo" }, "undo");
    const before = useStore.getState().snapshot!;
    // A project with an asset this app does not use yet: it survives Open and Save.
    expect(await saveDesign()).toBe(true);
    const r = readProject(disk!);
    if (!r.ok) throw new Error(r.error.what);
    const asset = new Uint8Array([1, 2, 3]);
    const { assetName } = await import("../src/project/container.js");
    const withAsset = writeProject({ ...r.project, files: new Map([[assetName(asset, "bin"), asset]]) });
    await connected(); // a reloaded page
    useStore.setState({ doc: UNTITLED });
    expect(await openFile({ name: "plate.nuocad", bytes: withAsset })).toBe(true);
    const after = useStore.getState().snapshot!;
    expect(featureList(after)).toEqual(featureList(before));
    expect([after.state.revision, after.state.head, after.bodies.length]).toEqual([before.state.revision, before.state.head, 0]);
    await mutated({ op: "redo" }, "redo");
    expect(useStore.getState().snapshot!.bodies.map((b) => b.name)).toEqual(["Body1"]);
    await mutated({ op: "undo" }, "undo");
    expect(useStore.getState().snapshot!.state.activeSketch).toBeNull();
    expect(await saveDesign()).toBe(true);
    const again = readProject(disk!);
    // The asset is kept, and this sitting's session track (Open started it) goes in beside it.
    const files = again.ok ? [...again.project.files.keys()] : [];
    expect(files.filter((k) => !k.startsWith("sessions/"))).toEqual([assetName(asset, "bin")]);
    expect(files.filter((k) => k.startsWith("sessions/"))).toHaveLength(1);
    // A broken file is refused and the design stays.
    const kept = useStore.getState().snapshot!.state.revision;
    expect(await openFile({ name: "broken.jsonl", bytes: new TextEncoder().encode('{"kind":"header","schema":99}\n') })).toBe(false);
    expect(useStore.getState().status?.text).toContain("E_LOG_SCHEMA_NEWER");
    expect(useStore.getState().snapshot!.state.revision).toBe(kept);
    setFileIO(null);
  });

  // Value: protects=Open and New Design drop unsaved work only when the person agrees: a declined confirm, or an Open
  // whose picker is cancelled, keeps the design, its revision and its name; fails_when=dropChanges' answer is ignored,
  // or the document is replaced before the picker answers; why_new=the file-key test's confirm always agrees;
  // seam=src/ui/file.ts with a stand-in FileIO over an in-process runtime; no_claim=the browser's confirm dialog.
  it("keeps unsaved work when the person declines to drop it", async () => {
    const { newDesign, openDesign, setFileIO } = await import("../src/ui/file.js");
    const calls: string[] = [];
    let agree = false;
    setFileIO({ pick: async () => (calls.push("pick"), null), save: async () => null, confirm: () => (calls.push("confirm"), agree) });
    await connected();
    useStore.setState({ doc: { ...UNTITLED, name: "plate" } });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    expect([await newDesign(), await openDesign()]).toEqual([false, false]);
    expect(calls).toEqual(["confirm", "confirm"]); // declined: Open never asks for a file
    agree = true;
    expect(await openDesign()).toBe(false); // the picker cancelled
    expect(calls.slice(2)).toEqual(["confirm", "pick"]);
    const s = useStore.getState();
    expect([s.snapshot!.state.revision, s.doc.name, s.snapshot!.state.activeSketch !== null]).toEqual([1, "plate", true]);
    setFileIO(null);
  });

  // Value: protects=a design the desktop app is handed (a .nuocad file opened with it, src/electron/main.ts) asks before
  // dropping unsaved work as Open does, opens under its file's name, and keeps no handle, so Save asks where;
  // fails_when=openGiven skips dropChanges, or passes a handle Save would write through; why_new=the desktop's
  // open-file path is new (EL4); seam=src/ui/file.ts openGiven with a stand-in FileIO; no_claim=the system's events.
  it("opens a design handed over from outside the page as Open does", async () => {
    const { openGiven, saveDesign, setFileIO } = await import("../src/ui/file.js");
    const calls: string[] = [];
    let agree = false;
    let disk: Uint8Array | null = null;
    setFileIO({ pick: async () => null, save: async (name, bytes, handle) => (calls.push(`save ${String(handle)}`), (disk = bytes), { name, handle: "h" }), confirm: () => (calls.push("confirm"), agree) });
    await connected();
    useStore.setState({ doc: UNTITLED });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    expect(await saveDesign()).toBe(true);
    const given = disk!;
    await connected();
    useStore.setState({ doc: { ...UNTITLED, name: "plate" } });
    await mutated({ op: "sketch.create", params: { plane: "XZ" } }, "unsaved work");
    calls.length = 0;
    expect(await openGiven({ name: "bracket.nuocad", bytes: given })).toBe(false);
    expect([calls, useStore.getState().doc.name]).toEqual([["confirm"], "plate"]);
    agree = true;
    expect(await openGiven({ name: "bracket.nuocad", bytes: given, handle: "ignored" })).toBe(true);
    expect(useStore.getState().doc.name).toBe("bracket");
    calls.length = 0;
    await mutated({ op: "sketch.finish", params: {} }, "an edit");
    expect(await saveDesign()).toBe(true);
    expect(calls).toEqual(["save null"]);
    setFileIO(null);
  });

  // Value: protects=a bare log (.jsonl) opens as the design it holds and is saved as a project in a new file: Save asks
  // where (the handle Open got names the log file) and writes a zip holding the same entries under a fresh manifest;
  // fails_when=the log's handle is kept (Save overwrites the .jsonl with a zip), or the bare log is kept as the design's
  // project; why_new=the save and open tests open zips only; seam=src/ui/file.ts openFile and saveDesign with a stand-in
  // FileIO over an in-process runtime; no_claim=the browser's pickers.
  it("opens a bare log and saves it as a project in a new file", async () => {
    const { openFile, saveDesign, setFileIO } = await import("../src/ui/file.js");
    const { readProject } = await import("../src/project/container.js");
    const saves: { name: string; handle: unknown; bytes: Uint8Array }[] = [];
    setFileIO({ pick: async () => null, save: async (name, bytes, handle) => (saves.push({ name, handle, bytes }), { name, handle: "the new file" }), confirm: () => true });
    await connected();
    useStore.setState({ doc: UNTITLED });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the plate");
    const log = await useStore.getState().fetchLog();
    if (!log.ok) throw new Error(log.error.what);
    await connected(); // a reloaded page
    useStore.setState({ doc: UNTITLED });
    expect(await openFile({ name: "plate.jsonl", bytes: new TextEncoder().encode(log.log), handle: "the log file" })).toBe(true);
    const s = useStore.getState();
    expect([s.snapshot!.state.revision, s.doc.name, s.doc.handle, s.doc.project]).toEqual([2, "plate", null, null]);
    expect(await saveDesign()).toBe(true);
    expect([saves[0]!.name, saves[0]!.handle]).toEqual(["plate.nuocad", null]);
    const r = readProject(saves[0]!.bytes);
    if (!r.ok) throw new Error(r.error.what);
    expect(r.project.manifest).toEqual({ format: "nuocad-project/1" });
    expect(r.project.log.split("\n").slice(1)).toEqual(log.log.split("\n").slice(1)); // the same entries; the header's time is the save's
    expect(useStore.getState().doc.handle).toBe("the new file");
    setFileIO(null);
  });

  // Value: protects=a Save that did not write keeps the design marked unsaved under its old name and file: a write that
  // throws (disk full, permission) says why, a cancelled picker says nothing, and a runtime that cannot answer the log
  // writes nothing; fails_when=setDoc runs before the write succeeds or on a cancel (the page then closes without asking
  // and the work is lost), or a failed fetchLog still calls the writer; why_new=the save tests' writer always succeeds;
  // seam=src/ui/file.ts saveDesign with a stand-in FileIO over an in-process runtime whose handle is wrapped;
  // no_claim=the browser's File System Access errors beyond Error.message.
  it("keeps the design unsaved when Save throws, is cancelled or cannot read the log", async () => {
    const { saveDesign, setFileIO } = await import("../src/ui/file.js");
    let answer: "throw" | "cancel" = "throw";
    let writes = 0;
    setFileIO({
      pick: async () => null,
      save: async () => {
        writes++;
        if (answer === "throw") throw new Error("disk full");
        return null;
      },
      confirm: () => true,
    });
    const rt = await connected();
    const doc = { ...UNTITLED, name: "plate", handle: "the plate file" };
    useStore.setState({ doc });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    expect(await saveDesign()).toBe(false);
    expect(useStore.getState().status).toMatchObject({ error: true, text: "Save: disk full" });
    expect([useStore.getState().doc, unsaved(useStore.getState())]).toEqual([doc, true]);
    answer = "cancel";
    useStore.setState({ status: null });
    expect(await saveDesign(true)).toBe(false);
    expect([useStore.getState().doc, unsaved(useStore.getState()), useStore.getState().status]).toEqual([doc, true, null]);
    const handle = rt.handle.bind(rt);
    rt.handle = (req) => (req.kind === "log" ? { kind: "failed", error: { code: "Internal", what: "runtime defect", recovery: "", sideEffects: "unknown", context: {} } } : handle(req));
    expect(await saveDesign()).toBe(false);
    expect(useStore.getState().status).toMatchObject({ error: true, text: "Save: runtime defect" });
    expect([writes, useStore.getState().doc, useStore.getState().busy]).toEqual([2, doc, false]);
    setFileIO(null);
  });

  // Value: protects=a held arrow stops turning the view on the next frame once the keyboard goes elsewhere (the S box or
  // a menu opens), as upstream's view_keys_blocked ends the hold; fails_when=the frame loop's keysElsewhere check, or its
  // menu or text-field clause, goes (the view keeps spinning behind the S box, a right-click menu or while typing);
  // why_new=/ship review (testing
  // specialist; the menu row: coverage re-audit);
  // seam=the key listeners with stand-in events and a captured requestAnimationFrame; no_claim=a focused text field
  // (the same check; the stand-in has no DOM).
  it("ends a held arrow's turn when the S box opens", async () => {
    const g = globalThis as unknown as { addEventListener: unknown; removeEventListener: unknown; innerWidth: number; innerHeight: number; requestAnimationFrame?: (cb: (t: number) => void) => number };
    const saved = [g.addEventListener, g.removeEventListener, g.requestAnimationFrame] as const;
    const handlers = new Map<string, (e: unknown) => void>();
    const frames: ((t: number) => void)[] = [];
    g.addEventListener = (type: string, fn: (e: unknown) => void, capture?: boolean) => handlers.set(capture === true ? `${type}:capture` : type, fn);
    g.removeEventListener = () => undefined;
    g.innerWidth ??= 800;
    g.innerHeight ??= 600;
    g.requestAnimationFrame = (cb) => frames.push(cb);
    try {
      const { installKeys, stepKeyHold } = await import("../src/ui/keys.js");
      installKeys();
      camera.set({ ...DEFAULT_CAMERA, yaw: 0 });
      handlers.get("keydown")!({ key: "ArrowRight", repeat: false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, timeStamp: 5000, target: { tagName: "DIV" }, preventDefault: () => undefined });
      frames.shift()!(5100);
      const step = camera.goal().yaw;
      frames.shift()!(5200); // past the tap: the held arrow turns the view on
      const turned = camera.goal().yaw;
      expect(turned).not.toBe(step);
      useStore.setState({ sbox: { x: 0, y: 0 } });
      frames.shift()!(5216);
      expect(frames).toHaveLength(0); // the loop stopped
      expect(stepKeyHold(5232)).toBe(false);
      expect(camera.goal().yaw).toBe(turned);
      // A menu opening mid-hold (a right-click) ends it the same way.
      useStore.setState({ sbox: null });
      handlers.get("keydown")!({ key: "ArrowRight", repeat: false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, timeStamp: 7000, target: { tagName: "DIV" }, preventDefault: () => undefined });
      frames.shift()!(7100);
      frames.shift()!(7200);
      const held = camera.goal().yaw;
      useStore.setState({ menus: 1 });
      frames.shift()!(7216);
      expect(frames).toHaveLength(0);
      expect(stepKeyHold(7232)).toBe(false);
      expect(camera.goal().yaw).toBe(held);
      useStore.setState({ menus: 0 });
      // So does a text field taking the keyboard.
      handlers.get("keydown")!({ key: "ArrowRight", repeat: false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, timeStamp: 9000, target: { tagName: "DIV" }, preventDefault: () => undefined });
      frames.shift()!(9100);
      frames.shift()!(9200);
      const typed = camera.goal().yaw;
      (globalThis as { document?: unknown }).document = { activeElement: { tagName: "INPUT" } };
      frames.shift()!(9216);
      expect(frames).toHaveLength(0);
      expect(stepKeyHold(9232)).toBe(false);
      expect(camera.goal().yaw).toBe(typed);
    } finally {
      delete (globalThis as { document?: unknown }).document;
      useStore.setState({ menus: 0 });
      [g.addEventListener, g.removeEventListener] = saved;
      if (saved[2]) g.requestAnimationFrame = saved[2];
      else delete g.requestAnimationFrame;
      useStore.setState({ sbox: null });
      handlers.get("blur")?.({});
    }
  });

  // Value: protects=each dialog opening is its own: opening the same dialog again bumps the generation (its instance and
  // preview start afresh), and Create Sketch's commit closes only the opening it started from; fails_when=opening a
  // dialog leaves the generation as it was (a re-opened dialog would keep its old instance), or Create Sketch's commit
  // landing late closes a newer opening; why_new=/ship review Red Team; seam=an in-process runtime; no_claim=the React
  // remount itself (DialogDock keys each instance by the generation; checked in the browser).
  it("gives each dialog opening its own generation", async () => {
    await connected();
    const gen = () => useStore.getState().dialogGen;
    const g0 = gen();
    useStore.getState().openDialog({ kind: "createSketch" });
    useStore.getState().openDialog({ kind: "createSketch" });
    expect(gen()).toBe(g0 + 2);
    const landing = createSketchOn("XY"); // its commit is in flight...
    useStore.getState().openDialog({ kind: "createSketch" }); // ...when the dialog is opened afresh
    await landing;
    expect(useStore.getState().dialog).toEqual({ kind: "createSketch" });
    useStore.getState().openDialog(null);
  });

  // Value: protects=QA ISSUE-002: after an earlier amend reorders the profiles, Edit Feature on an index-picked extrude shows
  // the region it recorded and OK keeps building it (14400 mm³, A), and the fillet dialog labels an index pick with the
  // edge it recorded and sends the pick back unchanged, so the record stays; a fillet picked by role is labelled and found
  // by its role, and OK with an edge added rounds both; fails_when=the dialog reads the index in the current area order
  // and OK switches the extrude to B (120000 mm³), the fillet dialog labels its pick by index instead of the edge it
  // recorded, or a role pick gets a match of its own; why_new=/ship re-run QA and Red Team, D1 item 8, the role rows from
  // /ship's review; seam=an in-process runtime; no_claim=the dialogs' drawing, and a fillet whose producer's edges
  // reorder before the edit.
  it("edits an extrude and a fillet in their dialogs on what they recorded", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "A 40x30");
    const b = await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [100, 0], p1: [110, 10] } }, "B 10x10");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const e = await mutated({ op: "solid.extrude", params: { distance: 10, profiles: [0], name: "X" } }, "the largest region (A)");
    await mutated({ op: "amend", stepId: b.feature, params: { p1: [200, 100] } }, "B grows past A");
    await editFeature(e.feature);
    const d = useStore.getState().dialog as Extract<Dialog, { kind: "extrude" }>;
    expect(d.profiles.map((c) => ("curves" in c ? [...c.curves].sort() : c))).toEqual([["l1", "l2", "l3", "l4"]]);
    await mutated(extrudeCall({ ...d, distance: "12 mm" }) as OpCall, "thicker, from the dialog");
    const volume = () => useStore.getState().snapshot!.state.bodies.find((x) => x.name === "X")!.measures.volume_mm3;
    expect(volume()).toBeCloseTo(40 * 30 * 12, 6);
    const corner = useStore.getState().snapshot!.state.steps.find((x) => x.stepId === e.feature)!.topology!.edges.find((x) => x.role === "side:l1|side:l2")!.index;
    const f = await mutated({ op: "solid.fillet", params: { edges: [{ step: e.feature, index: corner }], radius: 1 } }, "a corner by index");
    await editFeature(f.feature);
    const fd = useStore.getState().dialog as Extract<Dialog, { kind: "fillet" }>;
    expect(fd.edges.map((x) => x.label)).toEqual(["side:l1|side:l2"]);
    await mutated(filletCall({ ...fd, radius: "2 mm" }) as OpCall, "rounder, from the dialog");
    expect(useStore.getState().snapshot!.steps.find((x) => x.stepId === f.feature)!.picks).toEqual([{ step: e.feature, role: "side:l1|side:l2" }]);
    expect(volume()).toBeCloseTo(40 * 30 * 12 - (1 - Math.PI / 4) * 4 * 12, 6);
    // A fillet picked by role: labelled and found by its role; OK with an edge added rounds both.
    await mutated({ op: "retract", stepId: f.feature }, "no corner fillet");
    const g = await mutated({ op: "solid.fillet", params: { edges: [{ step: e.feature, role: "side:l1|side:l2" }], radius: 1 } }, "a corner by role");
    await editFeature(g.feature);
    const gd = useStore.getState().dialog as Extract<Dialog, { kind: "fillet" }>;
    expect(gd.edges.map((x) => [x.label, x.match])).toEqual([["side:l1|side:l2", undefined]]);
    expect(picksEdge(gd.edges[0]!, { step: e.feature, role: "side:l1|side:l2" })).toBe(true);
    await mutated(filletCall({ ...gd, edges: [...gd.edges, { body: "X", index: -1, ref: { step: e.feature, role: "side:l3|side:l4" }, label: "side:l3|side:l4" }] }) as OpCall, "and the opposite corner");
    expect(volume()).toBeCloseTo(40 * 30 * 12 - 2 * (1 - Math.PI / 4) * 1 * 12, 6);
    useStore.getState().openDialog(null);
  });

  // Value: protects=Edit Fillet on a fillet settled by a rebind finds its pick on the body by the rebound edge (not the
  // retracted producer's), and OK with an edge of that body added lands; fails_when=picks ignore the resolution (the chip
  // lights nothing and an added edge is refused "edges of one body"); why_new=/ship re-run 2 state machines (fillet
  // rebound × picks changed); seam=an in-process runtime; no_claim=the highlight drawing.
  it("edits a rebound fillet in its dialog and adds an edge of the rebound body", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "R");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const a = await mutated({ op: "solid.extrude", params: { distance: 10, name: "A" } }, "A");
    const f = await mutated({ op: "solid.fillet", params: { edges: [{ step: a.feature, role: "side:l1|side:l2" }], radius: 2 } }, "round A");
    await mutated({ op: "retract", stepId: a.feature }, "drop A");
    const a2 = await mutated({ op: "solid.extrude", params: { distance: 10, name: "A" } }, "A again");
    const key = useStore.getState().snapshot!.state.conflicts[0]!.conflictKey;
    await mutated({ op: "resolve", conflictKey: key, choice: { rebind: { step: a2.feature, role: "side:l1|side:l2" } } }, "the same corner");
    await editFeature(f.feature);
    const fd = useStore.getState().dialog as Extract<Dialog, { kind: "fillet" }>;
    expect(picksEdge(fd.edges[0]!, { step: a2.feature, role: "side:l1|side:l2" })).toBe(true);
    const added = { body: "A", index: -1, ref: { step: a2.feature, role: "side:l1|top" }, label: "side:l1|top" };
    await mutated(filletCall({ ...fd, edges: [...fd.edges, added] }) as OpCall, "and the top edge");
    expect(useStore.getState().snapshot!.state.steps.find((x) => x.stepId === f.feature)!.status).toBe("ok");
    useStore.getState().openDialog(null);
  });

  // The dialog of a blend that asks for its edge again says so, not the words the blend was made with.
  it("shows why a blend in conflict is not built while its size is edited", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "R");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const a = await mutated({ op: "solid.extrude", params: { distance: 10, name: "A" } }, "A");
    const f = await mutated({ op: "solid.fillet", params: { edges: [{ step: a.feature, role: "side:l1|side:l2" }], radius: 2 } }, "round A");
    await mutated({ op: "retract", stepId: a.feature }, "drop A");
    const { error } = useStore.getState().snapshot!.state.steps.find((x) => x.stepId === f.feature)!;
    expect(error).toBeTruthy();
    useStore.setState({ previewError: null });
    useStore.getState().requestPreview({ op: "amend", stepId: f.feature!, params: { radius: 1 } });
    for (let i = 0; i < 100 && !useStore.getState().previewError; i++) await new Promise((r) => setTimeout(r, 5));
    expect(useStore.getState().previewError).toBe(error);
    useStore.getState().requestPreview(null);
  });

  // A new size says nothing of which edge a pick was: the edges go with it only once the selection was changed.
  it("sends a blend's edges from its dialog only when they were picked anew", async () => {
    await connected();
    const box = await mutated({ op: "execute", id: "solid.box", params: { length: 40, width: 30, height: 10, corner: [0, 0, 0], name: "Plate" } }, "a plate");
    const [one, two] = useStore.getState().snapshot!.state.steps.find((x) => x.stepId === box.feature)!.topology!.edges.map((e) => ({ step: box.feature, role: e.role }));
    for (const kind of ["fillet", "chamfer"] as const) {
      const made = await mutated({ op: "execute", id: `solid.${kind}`, params: { edges: [one], ...(kind === "fillet" ? { radius: 1 } : { distance: 1 }) } }, kind);
      await editFeature(made.feature);
      const opened = () => useStore.getState().dialog as Extract<Dialog, { kind: "fillet" | "chamfer" }>;
      const edges = () => {
        const d = opened(), call = (d.kind === "fillet" ? filletCall(d) : chamferCall(d)) as { params: Record<string, unknown> };
        return call.params["edges"];
      };
      useStore.getState().patchDialog(kind === "fillet" ? { radius: "2 mm" } : { distance: "2 mm" });
      expect(edges()).toBeUndefined();
      const picks = opened().edges;
      useStore.getState().patchDialog({ edges: [...picks, { body: "Plate", index: -1, ref: two!, label: two!.role! }] });
      expect(edges()).toEqual([one, two]);
      // Taken out and picked again, the same edge is meant.
      useStore.getState().patchDialog({ edges: [...picks] });
      expect(edges()).toEqual([one]);
      useStore.getState().openDialog(null);
      await mutated({ op: "retract", stepId: made.feature }, "again");
    }
  });

  // Value: protects=QA ISSUE-004's dialog part: after the producer's edges reorder, Edit Fillet labels an index pick with
  // the edge it recorded and finds it on the body by that edge (a click on it removes the pick, never adds a second),
  // and OK with an edge added keeps rounding the recorded one; fails_when=OK rounds the edge the index names now (a 30
  // mm edge: 60.09 instead of 68.67 mm³ removed) or the viewport compares the click's role with the index;
  // why_new=/ship re-run testing, state machines and design, D3 item 4; seam=an in-process runtime; no_claim=the
  // edges' highlight drawing.
  it("edits an index-picked fillet in its dialog after its producer's edges reorder", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    const puck = await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [200, 0], radius: 5 } }, "a puck");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "R");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const x = await mutated({ op: "solid.extrude", params: { distance: 10, name: "X" } }, "both regions");
    const bottom = x.edges!.find((e) => e.role === "bottom|side:l1")!.index; // a 40 mm edge
    const f = await mutated({ op: "solid.fillet", params: { edges: [{ step: x.feature, index: bottom }], radius: 2 } }, "by index");
    await mutated({ op: "retract", stepId: puck.feature }, "no puck: the index now names a 30 mm edge");
    await editFeature(f.feature);
    const fd = useStore.getState().dialog as Extract<Dialog, { kind: "fillet" }>;
    expect(fd.edges.map((e) => e.label)).toEqual(["bottom|side:l1"]);
    expect(picksEdge(fd.edges[0]!, { step: x.feature, role: "bottom|side:l1" })).toBe(true);
    const added = { body: "X", index: -1, ref: { step: x.feature, role: "side:l1|top" }, label: "side:l1|top" }; // a viewport pick is by role
    await mutated(filletCall({ ...fd, edges: [...fd.edges, added] }) as OpCall, "round the top edge too");
    const v = useStore.getState().snapshot!.state.bodies.find((b) => b.name === "X")!.measures.volume_mm3!;
    expect(40 * 30 * 10 - v).toBeCloseTo(2 * (1 - Math.PI / 4) * 4 * 40, 4);
    useStore.getState().openDialog(null);
  });

  // Value: protects=a quick double Esc right after a blank sketch's first entity is placed decides on the sketch that edit
  // leaves: it is finished with its line, never taken away; fails_when=escapeSketch reads the snapshot before the queued
  // edit lands and retracts the sketch.create after it (the sketch and its line are gone); why_new=/ship re-run review D1
  // item 6 (state machines: edit in flight × quick second Esc); seam=the keydown listener with stand-in events and an
  // in-process runtime that answers after a tick; no_claim=an edit refused while queued (the next test).
  it("finishes, not discards, a sketch whose first entity is still landing on a quick double Esc", async () => {
    await connected();
    const key = await standInKeys();
    doubleEscFinishes();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a blank sketch");
    void useStore.getState().mutate({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [30, 10]] } }, "its first line");
    expect(useStore.getState().busy).toBe(true);
    key("Escape", 1000), key("Escape", 1100);
    await settled();
    expect(sketching()).toBe(false);
    const snap = useStore.getState().snapshot!;
    expect(snap.steps.find((x) => x.command === "sketch.create")!.retracted).toBe(false);
    expect(snap.sketches[0]!.curves.map((c) => c.id)).toEqual(["l1"]);
  });

  // Value: protects=a double Esc while a blank sketch's queued first edit is refused waits for it: the sketch is still
  // blank and named by no step, so it is taken away; fails_when=escapeSketch finishes on the stale "busy" state or keeps an
  // empty sketch; why_new=/ship re-run 2 state machines (edit in flight refused × quick second Esc); seam=the keydown
  // listener with stand-in events and an in-process runtime; no_claim=the camera's return.
  it("takes a blank sketch away on a quick double Esc when its queued first edit is refused", async () => {
    await connected();
    const key = await standInKeys();
    doubleEscFinishes();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a blank sketch");
    void useStore.getState().mutate({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [0, 0]] } }, "a zero-length line, refused");
    key("Escape", 1000), key("Escape", 1100);
    await settled();
    expect(sketching()).toBe(false);
    expect(useStore.getState().snapshot!.steps.find((x) => x.command === "sketch.create")!.retracted).toBe(true);
  });

  // Value: protects=a second quick Esc pair while the first waits for a queued edit finds the sketch already being finished:
  // it lands nothing and shows no error, and a sketch whose entities were drawn and deleted again is blank, so it is
  // taken away as upstream's is_blank does, its line and delete steps going with it (retracted, no error);
  // fails_when=both pairs send sketch.finish (the second refused in red), or the draw-then-delete sketch is finished
  // and an empty sketch stays in the timeline; why_new=/ship re-run state machines and Red Team (reproduced), D3 items 6
  // and 7 (the blank row followed upstream once a retracted sketch took its steps along: 2026-10-25 second review pass);
  // seam=the keydown listener with stand-in events and an in-process runtime that answers after a tick; no_claim=the
  // camera's return.
  it("finishes a sketch once on two quick Esc pairs, and takes away one whose entities were deleted", async () => {
    await connected();
    const key = await standInKeys();
    doubleEscFinishes();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a blank sketch");
    const errors = () => useStore.getState().messages.filter((m) => m.error).length;
    const before = errors();
    void useStore.getState().mutate({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [30, 10]] } }, "its first line");
    key("Escape", 1000), key("Escape", 1100), key("Escape", 1200), key("Escape", 1300);
    await settled();
    expect(sketching()).toBe(false);
    expect(errors()).toBe(before);
    expect(useStore.getState().snapshot!.steps.filter((x) => x.command === "sketch.finish")).toHaveLength(1);

    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "another sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [10, 0]] } }, "a line");
    await mutated({ op: "sketch.edit", command: "sketch.delete", params: { entities: ["l1"] } }, "deleted again");
    key("Escape", 3000), key("Escape", 3100);
    await settled();
    expect(sketching()).toBe(false);
    const snap = useStore.getState().snapshot!;
    const second = snap.steps.filter((x) => x.command === "sketch.create").at(-1)!.stepId;
    expect(snap.steps.find((x) => x.stepId === second)!.retracted).toBe(true);
    expect(snap.state.steps.filter((x) => x.command === "sketch.line" || x.command === "sketch.delete").slice(-2).map((x) => x.status)).toEqual(["retracted", "retracted"]);
    expect([snap.sketches.length, errors()]).toEqual([1, before]);
  });

  // Value: protects=a blank sketch is taken away on a double Esc whatever builds on it, as upstream's is_blank (an
  // extrude of a sketch reopened by retracting its finish then fails, as it would with the empty sketch kept); Enter edits
  // the selected feature outside a sketch only, once per press, and in a sketch leaves the sketch, its tool and the
  // dialog alone (upstream binds no Edit Feature to Enter; Edit Feature would finish the sketch); fails_when=a blank
  // sketch is finished because an extrude names it, Enter in a sketch lands sketch.finish and ends the tool, or a held
  // Enter starts the edit again; why_new=2026-10-25 state-machine review and Codex (third pass); seam=the keydown
  // listener with stand-in events and an in-process runtime; no_claim=the dialog's rendering.
  it("takes a blank sketch away whatever builds on it, and keeps Enter out of an open sketch", async () => {
    await connected();
    const key = await standInKeys();
    doubleEscFinishes();
    const sk = await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    const disc = await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [0, 0], radius: 5 } }, "a disc");
    const fin = await mutated({ op: "sketch.finish", params: {} }, "done");
    const puck = await mutated({ op: "solid.extrude", params: { distance: 5, name: "Puck" } }, "a puck");
    await mutated({ op: "retract", stepId: fin.feature }, "reopen it");
    await mutated({ op: "retract", stepId: disc.feature }, "the disc goes");
    key("Escape", 1000), key("Escape", 1100);
    await settled();
    const snap = useStore.getState().snapshot!;
    expect([snap.state.activeSketch, snap.steps.find((x) => x.stepId === sk.feature)!.retracted]).toEqual([null, true]);
    expect(snap.state.steps.find((x) => x.stepId === puck.feature)!.status).toBe("failed");

    await connected();
    const enter = await standInKeys();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "an outline");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const e = await mutated({ op: "solid.extrude", params: { distance: 5, name: "X" } }, "a plate");
    useStore.getState().select({ kind: "feature", step: e.feature });
    const second = await mutated({ op: "sketch.create", params: { plane: "XZ" } }, "a second sketch");
    startTool("sketch.line");
    enter("Enter", 2000);
    await settled();
    expect([useStore.getState().snapshot!.state.activeSketch, useStore.getState().tool, useStore.getState().dialog]).toEqual([second.feature, "sketch.line", null]);
    endTool();
    await finishSketch();
    useStore.getState().select({ kind: "feature", step: e.feature });
    enter("Enter", 3000, false, true); // a held key's repeat
    await settled();
    expect(useStore.getState().dialog).toBeNull();
    enter("Enter", 3100);
    await settled();
    expect((useStore.getState().dialog as Extract<Dialog, { kind: "extrude" }>).editing).toBe(e.feature);
    useStore.getState().openDialog(null);
  });

  // Value: protects=a dialog commits only what its preview answered, on the design it answered for: while a changed
  // field's preview is out, or after an undo, the shown preview (and its error) belongs to the earlier call or revision, so
  // OK waits (it stays on, and a press applies once the current preview lands without an error) and the old error is not
  // shown; fails_when=the coalesced earlier answer, or the previous revision's, is taken as the current call's (Enter
  // commits a fillet that cannot fit), or OK turns off on every keystroke; why_new=/ship re-run Red Team (D3 item 8) and
  // re-run 2 Codex and design; seam=the store's preview queue with an in-process runtime that answers after a tick, and
  // okState; no_claim=the dialog's rendering.
  it("tells which call and revision the shown preview answers while a newer one is out", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    const a: OpCall = { op: "sketch.edit", command: "sketch.point", params: { point: [1, 1] } };
    const b: OpCall = { op: "sketch.edit", command: "sketch.point", params: { point: [2, 2] } };
    const now = () => designNow(useStore.getState().snapshot!.state);
    useStore.getState().requestPreview(a);
    useStore.getState().requestPreview(b); // waits behind a
    await new Promise((r) => setTimeout(r, 0));
    expect(useStore.getState().preview).not.toBeNull();
    expect(useStore.getState().previewFor).toBe(previewKey(a, now()));
    expect(okState(previewKey(b, now()), useStore.getState().previewFor, true, null)).toEqual({ enabled: true, current: false });
    for (let i = 0; i < 20 && useStore.getState().previewFor !== previewKey(b, now()); i++) await new Promise((r) => setTimeout(r, 2));
    expect(useStore.getState().previewFor).toBe(previewKey(b, now()));
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [5, 5] } }, "another edit underneath");
    expect(useStore.getState().previewFor).not.toBe(previewKey(b, now())); // the earlier design's preview
    expect(okState(previewKey(b, now()), previewKey(b, now()), true, "too large")).toEqual({ enabled: false, current: true });
    expect(okState(null, null, false, null).enabled).toBe(false);
    expect(okState(previewKey(b, now()), previewKey(b, now()), true, null)).toEqual({ enabled: true, current: true }); // the clean preview of these fields
    expect(okState(previewKey(b, now()), previewKey(b, now()), false, null)).toEqual({ enabled: false, current: true }); // answered without a preview
    useStore.getState().requestPreview(null);
    expect(useStore.getState().previewFor).toBeNull();
  });

  // Value: protects=upstream #3045 (ported at e94900933daf): Shift+R starts the last tool or dialog again, while R alone
  // is still the rectangle, and a command that runs at once is not what it repeats; fails_when=Shift+R starts the
  // rectangle or nothing, or a command that runs at once replaces the repeated one; why_new=solidcraft sync to
  // e94900933daf; seam=the keydown listener with stand-in events; no_claim=the radial menu (not ported) and the
  // viewport menu's Repeat row's rendering.
  it("repeats the last tool on Shift+R", async () => {
    await connected();
    const key = await standInKeys();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await start("sketch.line");
    endTool();
    await start("sketch.construction"); // runs at once (and only says so): not a tool or dialog, so not repeated
    key("R", 100, true);
    expect(useStore.getState().tool).toBe("sketch.line");
    expect(lastCommand()).toBe("sketch.line"); // the viewport menu's Repeat row names it
    endTool();
    key("r", 200);
    expect(useStore.getState().tool).toBe("sketch.rectangle.two_point");
    endTool();
  });

  // Value: protects=upstream #3168 (ported at e94900933daf): before anything is typed, moving a dimension's text to where
  // it measures something else (from across a slanted line to above its span) re-derives the value, so Enter places the
  // horizontal span as it measures and nothing moves; fails_when=the aligned length is applied as the horizontal span
  // (the first dimension then scales the sketch and the line's end leaves (20, 10)); why_new=solidcraft sync to
  // e94900933daf; seam=an in-process runtime; no_claim=the live preview's drawing.
  it("re-derives a type-first dimension when its text moves to another kind", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 10]] } }, "a slanted line");
    startTool("sketch.dimension");
    const a = screenOf("l1.start"), b = screenOf("l1.end");
    await toolClick((a.x + b.x) / 2, (a.y + b.y) / 2, false);
    expect(Number(useTool.getState().dim!.text)).toBeCloseTo(Math.hypot(20, 10), 2);
    const above = projector(activeSketch()!)([15, 40])!;
    toolMove(above.x, above.y, { ctrl: false, alt: false, shift: false });
    await settled();
    expect(useTool.getState().dim).toMatchObject({ text: "20", typed: false });
    await commitDimension();
    const k = activeSketch()!.constraints.find((c) => c.kind.kind === "distance_x");
    expect(k?.kind).toMatchObject({ value: 20 });
    expect(activeSketch()!.points.find((p) => p.id === "l1.end")!.pos.map((v) => Number(v.toFixed(9)))).toEqual([20, 10]);
    endTool();
  });

  // Value: protects=the re-derivation's stale-answer guard and its click path: a value typed while the dry run for a
  // moved text is still out wins over that run's answer, and a click that places the text where it measures something
  // else re-derives before the text is pinned; fails_when=the late answer overwrites what the user typed (25 becomes 20)
  // or a click-placed text keeps the aligned length; why_new=the re-derive test covers only a move with nothing typed;
  // seam=an in-process runtime; no_claim=a run answered after Esc (the dimension is gone either way).
  it("keeps a value typed while a re-derivation is out and re-derives on a click-placed text", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 10]] } }, "a slanted line");
    startTool("sketch.dimension");
    const a = screenOf("l1.start"), b = screenOf("l1.end");
    const onLine = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const above = projector(activeSketch()!)([15, 40])!;
    await toolClick(onLine.x, onLine.y, false);
    toolMove(above.x, above.y, { ctrl: false, alt: false, shift: false }); // its dry run is still out...
    setDimensionText("25"); // ...when the user types
    await settled();
    expect(useTool.getState().dim).toMatchObject({ text: "25", typed: true });
    toolEscape();
    await toolClick(onLine.x, onLine.y, false);
    expect(Number(useTool.getState().dim!.text)).toBeCloseTo(Math.hypot(20, 10), 2);
    await toolClick(above.x, above.y, false); // places the text above the line: the horizontal span
    expect(useTool.getState().dim).toMatchObject({ text: "20", typed: false, pinned: true });
    await commitDimension(); // Enter with nothing typed places what the pinned text measures, and nothing scales
    expect(activeSketch()!.constraints.find((c) => c.kind.kind === "distance_x")?.kind).toMatchObject({ value: 20 });
    expect(activeSketch()!.points.find((p) => p.id === "l1.end")!.pos.map((v) => Number(v.toFixed(9)))).toEqual([20, 10]);
    endTool();
  });

  // Value: protects=Enter while a moved text's re-derivation is still out places what the text position measures (the
  // horizontal span, 20), not the previous kind's value the box still shows, so the first dimension scales nothing;
  // fails_when=commitDimension sends the shown aligned 22.361 as the span's value (l1.end moves to (22.361, 11.18));
  // why_new=/ship re-run review D1 item 5 (state machines: re-derivation in flight × Enter); seam=an in-process runtime
  // that answers after a tick; no_claim=a typed value (it is sent as typed).
  it("commits what the text position measures when Enter comes while its re-derivation is out", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 10]] } }, "a slanted line");
    startTool("sketch.dimension");
    const a = screenOf("l1.start"), b = screenOf("l1.end");
    await toolClick((a.x + b.x) / 2, (a.y + b.y) / 2, false);
    const above = projector(activeSketch()!)([15, 40])!;
    toolMove(above.x, above.y, { ctrl: false, alt: false, shift: false }); // its dry run is still out...
    expect(Number(useTool.getState().dim!.text)).toBeCloseTo(Math.hypot(20, 10), 2);
    await commitDimension(); // ...when Enter comes
    expect(activeSketch()!.constraints.find((c) => c.kind.kind === "distance_x")?.kind).toMatchObject({ value: 20 });
    expect(activeSketch()!.points.find((p) => p.id === "l1.end")!.pos.map((v) => Number(v.toFixed(9)))).toEqual([20, 10]);
    endTool();
  });

  // Value: protects=upstream #2087's tool part (ported at e94900933daf): in Horizontal/Vertical, Shift offers a line's
  // midpoint (hovered, then picked within 12 px) and the alignment is sent as {midpoint}, placing a midpoint point that
  // lines up with the other pick, and the picked midpoint is not offered again; fails_when=Shift picks the line itself or
  // the line's end, or the picked midpoint keeps its offered ring; why_new=solidcraft sync to e94900933daf (the offer
  // row: 2026-10-25 testing review); seam=an in-process runtime; no_claim=the ring and label's drawing.
  it("aligns a Shift-picked line midpoint", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 4]] } }, "a slant");
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [3, 10], radius: 2 } }, "a disc");
    startTool("sketch.constraint.horizontal_vertical");
    const mid = projector(activeSketch()!)([10, 2])!;
    toolMove(mid.x, mid.y, { ctrl: false, alt: false, shift: true });
    expect(useTool.getState().hoverMid).toMatchObject({ line: "l1", at: [10, 2] });
    await toolClick(mid.x, mid.y, false, { shift: true });
    expect(useTool.getState().picks).toEqual(["mid:l1"]);
    // Still over it with Shift, the picked midpoint is not offered again (only its picked ring shows).
    toolMove(mid.x, mid.y, { ctrl: false, alt: false, shift: true });
    expect([useTool.getState().hoverMid?.line, offeredMidpoint(useTool.getState())]).toEqual(["l1", null]);
    const c = screenOf("c1.center");
    await toolClick(c.x, c.y, false);
    expect(useTool.getState().picks).toEqual([]);
    const sk = activeSketch()!;
    const m = sk.constraints.find((k) => k.kind.kind === "midpoint")!.kind as { point: string };
    expect(sk.constraints.some((k) => k.kind.kind === "vertical_points")).toBe(true);
    expect(sk.points.find((p) => p.id === m.point)!.pos[0]).toBeCloseTo(sk.points.find((p) => p.id === "c1.center")!.pos[0], 9);
    // A refused alignment (the midpoint with the point that already holds it) keeps the first pick for another try.
    await toolClick(mid.x, mid.y, false, { shift: true });
    const held = projector(sk)(sk.points.find((p) => p.id === m.point)!.pos)!;
    await toolClick(held.x, held.y, false);
    expect(useTool.getState().picks).toEqual(["mid:l1"]);
    endTool();
  });

  // Value: protects=the constraint tools reach what the commands offer on free-form curves: clicks on two splines, on a
  // spline and a circle, on a point and a spline and on an ellipse and a circle land Tangent, Coincident (the point on the
  // curve) and Concentric, and two splines joined at an end take Curvature; fails_when=a tool's picker passes over a spline or
  // an ellipse, or sends picks the command refuses; why_new=the commands refused these, so no click was tested;
  // seam=an in-process runtime; no_claim=where the solved curves are (sketch-curve-constraints.test.ts).
  it("lands the constraints of splines and ellipses from clicks on them", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    const draw = async (command: string, params: object) => void (await mutated({ op: "sketch.edit", command, params } as OpCall, "a curve"));
    await draw("sketch.spline.fit_point", { points: [[0, 0], [10, 8], [20, 0]], connect: false });
    await draw("sketch.spline.fit_point", { points: [[0, 20], [10, 12], [20, 20]], connect: false });
    await draw("sketch.circle.center", { center: [10, -8], radius: 5 });
    await draw("sketch.point", { point: [30, 6] });
    await draw("sketch.ellipse", { center: [45, 0], major: [57, 0], minor_radius: 6, axes: false });
    await draw("sketch.circle.center", { center: [47, 1], radius: 2 });
    await draw("sketch.spline.control_point", { points: [[0, 40], [8, 48], [16, 48], [24, 40]], connect: false });
    await draw("sketch.spline.control_point", { points: [[24, 40], [32, 32], [40, 32], [48, 42]] });
    const middle = (id: string): [number, number] => {
      const sk = activeSketch()!, c = sk.curves.find((x) => x.id === id)!, at = (p: string) => sk.points.find((q) => q.id === p)!.pos;
      if (c.type === "spline") return splineAt(c.points.map(at), c.control, c.degree, c.periodic, 0.25) as [number, number];
      if (c.type === "circle") return [at(c.center)[0] - c.r * Math.SQRT1_2, at(c.center)[1] + c.r * Math.SQRT1_2];
      if (c.type === "line") return [(at(c.start)[0] + 3 * at(c.end)[0]) / 4, (at(c.start)[1] + 3 * at(c.end)[1]) / 4];
      if (c.type !== "ellipse") throw new Error(id);
      const [o, m] = [at(c.center), at(c.major)];
      return [o[0] - (m[1] - o[1]) * (c.r / Math.hypot(m[0] - o[0], m[1] - o[1])), o[1] + (m[0] - o[0]) * (c.r / Math.hypot(m[0] - o[0], m[1] - o[1]))];
    };
    const pick = async (tool: string, ...ids: string[]) => {
      const before = activeSketch()!.constraints.length;
      startTool(tool);
      for (const id of ids) {
        const point = activeSketch()!.points.find((p) => p.id === id);
        const { x, y } = projector(activeSketch()!)(point ? point.pos : middle(id))!;
        await toolClick(x, y, false);
      }
      endTool();
      return activeSketch()!.constraints.slice(before).map((k) => k.kind.kind);
    };
    const loose = activeSketch()!.points.find((p) => Math.hypot(p.pos[0] - 30, p.pos[1] - 6) < 1e-9)!.id;
    expect(await pick("sketch.constraint.tangent", "s1", "s2")).toEqual(["tangent"]);
    expect(await pick("sketch.constraint.tangent", "c1", "s1")).toEqual(["tangent"]);
    expect(await pick("sketch.constraint.coincident", loose, "s1")).toEqual(["point_on_curve"]);
    expect(await pick("sketch.constraint.concentric", "e1", "c2")).toEqual(["concentric"]);
    expect(await pick("sketch.constraint.curvature", "s3", "s4")).toEqual(["smooth"]);
    // A dragged end snaps onto a spline, but not onto one its line is tangent to along the way: the touch would move there.
    await draw("sketch.line", { points: [[100, 9], [128, 9]], connect: false, infer: false });
    await draw("sketch.spline.fit_point", { points: [[100, 0], [110, 8], [120, 0], [130, 4]], connect: false });
    const line = activeSketch()!.curves.at(-2)!.id, spline = activeSketch()!.curves.at(-1)!.id, end = (activeSketch()!.curves.at(-2) as { end: string }).end;
    const snapped = () => dragSnapAt({ entity: end, from: activeSketch()!.points.find((p) => p.id === end)!.pos as [number, number], with: [] }, middle(spline), 0.1, { ctrl: false, alt: false })?.target;
    expect(snapped()).toMatchObject({ id: spline });
    expect(await pick("sketch.constraint.tangent", line, spline)).toEqual(["tangent"]);
    expect(snapped()).not.toMatchObject({ id: spline });
  });

  // Value: protects=upstream #3836's tool part (ported at f79cbc216cf9): the MidPoint tool sends its picks as a and b in
  // pick order, so two picked lines centre the second on the first, and a preselected pair of lines does the same; the
  // lines then share one MidPoint glyph naming both constraints, which hovered lights both lines and their point and is
  // labelled with both ids, and deleting it removes both constraints and the point they shared once nothing else holds
  // it (a line drawn from it keeps it); a point and a line keep a glyph of their own;
  // fails_when=the tool reorders two lines as point and line (refused), each line draws its own glyph on the shared
  // point, Delete leaves the second constraint or a floating point behind, hovering lights one line only or labels one
  // id, or dimming hides a lit or failing glyph (upstream lets those win); why_new=solidcraft sync to f79cbc216cf9 (the
  // look, label and lit entities: /ship review); seam=an in-process runtime; no_claim=the drawing itself (React).
  it("centres a picked line on another's midpoint and shares one glyph for them", async () => {
    await connected();
    const { deleteSketchSelection } = await import("../src/ui/viewport/Viewport.js");
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 0]], connect: false } }, "a base");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[5, 10], [35, 14]], connect: false } }, "a slant");
    startTool("sketch.constraint.midpoint");
    for (const at of [[15, 0], [27.5, 13]] as const) {
      const q = projector(activeSketch()!)(at)!;
      await toolClick(q.x, q.y, false);
    }
    expect(useStore.getState().snapshot!.steps.at(-1)).toMatchObject({ command: "sketch.constraint.midpoint", params: { a: "l1", b: "l2" } });
    endTool();
    let sk = activeSketch()!;
    const mids = sk.constraints.filter((k) => k.kind.kind === "midpoint");
    expect(mids.map((k) => (k.kind as { curve: string }).curve)).toEqual(["l1", "l2"]);
    const q = (mids[0]!.kind as { point: string }).point;
    const glyphs = layoutGlyphs(sk, projector(sk)).filter((g) => g.icon === "c_midpoint");
    expect(glyphs.map((g) => [g.id, g.name, g.group])).toEqual([[mids[0]!.id, `MidPoint (${mids[0]!.id}, ${mids[1]!.id})`, [mids[0]!.id, mids[1]!.id]]]);
    expect(glyphGroup(sk, mids[1]!.id)).toEqual([mids[0]!.id, mids[1]!.id]);
    expect(glyphDeletion(sk, mids[0]!.id)).toEqual([mids[0]!.id, mids[1]!.id, q]);
    // Hovered or selected, it lights both lines and the point, and its label names both constraints, at the pointer.
    const shared = glyphs[0]!;
    expect(sketchSelAt(sk, shared.x + 2, shared.y)).toEqual({ kind: "skcons", id: shared.id });
    expect(useAnnotationPointer.getState().at).toEqual({ x: shared.x + 2, y: shared.y });
    sketchSelAt(sk, -500, -500);
    expect(useAnnotationPointer.getState().at).toBeNull();
    expect(glyphEntities(sk, shared)).toEqual({ curves: ["l1", "l2"], points: [q] });
    expect(glyphLabel(shared, new Set(), new Set())).toBe(`MidPoint (${mids[0]!.id}, ${mids[1]!.id})`);
    expect(glyphLabel(shared, new Set([mids[0]!.id]), new Set())).toBe(`MidPoint (${mids[0]!.id}, ${mids[1]!.id}), redundant: already implied by other constraints`);
    // Failing beats lit beats dimmed; the content dims only when every constraint is redundant; the box never dims.
    const [k1, k2] = [mids[0]!.id, mids[1]!.id];
    const look = (lit: boolean, conflicting: string[], redundant: string[], inactive: string[] = []) => glyphLook(shared, { lit, conflicting: new Set(conflicting), redundant: new Set(redundant), inactive: new Set(inactive) });
    expect(look(false, [], [k1])).toEqual({ fill: "var(--glyph_bg)", edge: "var(--glyph_edge)", ink: "var(--glyph_text)", dim: false, dashed: false });
    expect(look(false, [], [k1, k2]).dim).toBe(true);
    expect(look(true, [], [k1, k2])).toEqual({ fill: "var(--accent_soft)", edge: "var(--accent)", ink: "var(--accent)", dim: false, dashed: false });
    expect(look(true, [k2], [k1, k2])).toEqual({ fill: "var(--accent_soft)", edge: "var(--error)", ink: "var(--error)", dim: false, dashed: false });
    expect(look(false, [k2], [k1, k2])).toEqual({ fill: "var(--glyph_bg)", edge: "var(--error)", ink: "var(--error)", dim: false, dashed: false });
    // A constraint that holds nothing now has a dashed box, lit or not, and says so; its content dims as a redundant one's.
    expect(look(false, [], [], [k1, k2])).toEqual({ fill: "var(--glyph_bg)", edge: "var(--glyph_edge)", ink: "var(--glyph_text)", dim: true, dashed: true });
    expect(look(true, [], [], [k1, k2])).toMatchObject({ edge: "var(--accent)", dim: false, dashed: true });
    expect(glyphLabel(shared, new Set(), new Set([k1]))).toContain("inactive: its curves no longer share an end");
    // A line drawn from the shared point holds it: Delete takes the constraints only.
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [q, [40, 40]] } }, "a spoke from it");
    expect(glyphDeletion(activeSketch()!, mids[0]!.id)).toEqual([mids[0]!.id, mids[1]!.id]);
    await mutated({ op: "retract", stepId: useStore.getState().snapshot!.steps.at(-1)!.stepId }, "no spoke");
    useStore.getState().select({ kind: "skcons", id: mids[0]!.id });
    await deleteSketchSelection();
    sk = activeSketch()!;
    expect(sk.constraints.some((k) => k.kind.kind === "midpoint")).toBe(false);
    expect(sk.points.some((p) => p.id === q)).toBe(false);
    expect(preselectionCall("sketch.constraint.midpoint", [{ kind: "skcurve", id: "l1" }, { kind: "skcurve", id: "l2" }])).toEqual({ op: "sketch.edit", command: "sketch.constraint.midpoint", params: { a: "l1", b: "l2" } });
    expect(preselectionCall("sketch.constraint.midpoint", [{ kind: "skpoint", id: "l1.end" }, { kind: "skpoint", id: "l2.end" }])).toBeNull();
    const loose = (await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [50, 50] } }, "a loose point")).created!.points[0]!;
    await mutated({ op: "sketch.edit", command: "sketch.constraint.midpoint", params: { a: "l1", b: loose } }, "the point to the base's middle");
    const own = activeSketch()!.constraints.find((k) => k.kind.kind === "midpoint")!;
    expect(glyphDeletion(activeSketch()!, own.id)).toEqual([own.id]);
  });

  // Value: protects=deleting a shared MidPoint glyph removes only its constraints when another constraint (a dimension)
  // holds the shared point, and never sends a fixed point (the origin); fails_when=the held-by-a-constraint check or the
  // fixed check in glyphDeletion goes (the point and its dimension go too, or Delete is refused: the origin cannot be
  // deleted); why_new=/ship coverage audit (both guard mutants passed the suite); seam=an in-process runtime;
  // no_claim=the glyph's drawing, and a point a curve holds (covered by the test above).
  it("keeps a shared midpoint point that something else holds when its glyph is deleted", async () => {
    await connected();
    const { deleteSketchSelection } = await import("../src/ui/viewport/Viewport.js");
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[10, 0], [30, 0]], connect: false } }, "a base");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[10, 10], [40, 14]], connect: false } }, "a slant");
    const q = (await mutated({ op: "sketch.edit", command: "sketch.constraint.midpoint", params: { a: "l1", b: "l2" } }, "centred")).created!.points[0]!;
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: [q, "l1.start"], type: "horizontal", value: 10 } }, "10 from the base's start");
    const shared = (point: string) => activeSketch()!.constraints.filter((k) => k.kind.kind === "midpoint" && k.kind.point === point).map((k) => k.id);
    expect(glyphDeletion(activeSketch()!, shared(q)[0]!)).toEqual(shared(q));
    useStore.getState().select({ kind: "skcons", id: shared(q)[0]! });
    await deleteSketchSelection();
    let sk = activeSketch()!;
    expect([shared(q), sk.points.some((p) => p.id === q), sk.constraints.some((k) => k.kind.kind === "distance_x")]).toEqual([[], true, true]);
    // The origin as the shared point: the line's middle comes to it, a second line joins, and Delete leaves the origin.
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[-10, -20], [10, -24]], connect: false } }, "a low line");
    await mutated({ op: "sketch.edit", command: "sketch.constraint.midpoint", params: { a: "origin", b: "l3" } }, "centred on the origin");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[-5, 30], [15, 30]], connect: false } }, "a high line");
    await mutated({ op: "sketch.edit", command: "sketch.constraint.midpoint", params: { a: "l3", b: "l4" } }, "centred on the low line");
    expect(shared("origin")).toHaveLength(2);
    expect(glyphDeletion(activeSketch()!, shared("origin")[0]!)).toEqual(shared("origin"));
    useStore.getState().select({ kind: "skcons", id: shared("origin")[0]! });
    const revision = useStore.getState().snapshot!.state.revision;
    await deleteSketchSelection();
    sk = activeSketch()!;
    expect(useStore.getState().snapshot!.state.revision).toBeGreaterThan(revision);
    expect([shared("origin"), sk.points.some((p) => p.id === "origin")]).toEqual([[], true]);
  });

  // Value: protects=the Fillet and Chamfer tools' corner picked by its two curves (#1824): a first curve click asks for
  // the second, the same curve twice is refused, the second opens the value box, and Enter sends {a, b, radius} and
  // clears the tool; fails_when=a curve click is ignored (only corner points worked before) or applyCorner still wants a
  // corner point; why_new=/ship review round 2 (testing specialist); seam=an in-process transport; no_claim=the
  // drawing of the picked curves.
  it("fillets a corner picked as its two curves", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [10, 0]], connect: false, infer: false } }, "a line");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[20, 5], [20, 20]], connect: false, infer: false } }, "a line it does not reach");
    startTool("sketch.fillet");
    const sk = activeSketch()!;
    const m1 = projector(sk)([5, 0])!, m2 = projector(sk)([20, 12])!;
    await toolClick(m1.x, m1.y, false);
    expect(useTool.getState().picks).toEqual(["l1"]);
    await toolClick(m1.x, m1.y, false);
    expect(useStore.getState().status?.error).toBe(true);
    await toolClick(m2.x, m2.y, false);
    expect(useTool.getState().picks).toEqual(["l1", "l2"]);
    expect(useTool.getState().boxes).toHaveLength(1);
    setBox(0, "3");
    await enterBoxes();
    expect(useTool.getState().picks).toEqual([]);
    const arcs = activeSketch()!.curves.filter((c) => c.type === "arc");
    expect(arcs).toHaveLength(1);
    const step = useStore.getState().snapshot!.steps.at(-1)!;
    expect(step.command).toBe("sketch.fillet");
    expect(step.params).toMatchObject({ a: "l1", b: "l2", radius: 3 });
  });

  // Value: protects=the timeline's Export DXF (exportSketchDxf): it saves the sketch's DXF under the sketch's name with
  // characters a file name cannot hold replaced, and refuses, naming the step and opening no save dialog, while a step
  // does not build; fails_when=the gate or the name cleanup goes, or the refusal reads in the error's long form;
  // why_new=/ship review round 2 (testing specialist); seam=a stub showSaveFilePicker; no_claim=the download fallback
  // (a browser without the File System Access API).
  it("exports a sketch as DXF from the timeline, and refuses while a step does not build", async () => {
    await connected();
    const s = await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "a plate");
    await mutated({ op: "sketch.finish", params: {} }, "finish");
    const w = globalThis as unknown as { showSaveFilePicker?: unknown };
    const saved: { name?: string | undefined; text?: string } = {};
    w.showSaveFilePicker = async (o: { suggestedName: string }) => ((saved.name = o.suggestedName), { name: o.suggestedName, createWritable: async () => ({ write: async (d: Uint8Array) => void (saved.text = new TextDecoder().decode(d)), close: async () => {} }) });
    try {
      await exportSketchDxf(s.feature, "Plate: v2");
      expect(saved.name).toBe("Plate_ v2.dxf");
      expect(saved.text).toContain("\nENTITIES\n");
      expect(useStore.getState().status).toMatchObject({ error: false });
      expect(useStore.getState().status?.text).toMatch(/^Exported Plate: v2 to Plate_ v2\.dxf \(export record x\d+, kept with the design when it is saved\)$/);
      // The export's evidence record (src/project/evidence.ts): the file's hash and the revision it came from.
      const { evidenceOf } = await import("../src/project/evidence.js");
      const { sha256Bytes } = await import("../src/util/sha256.js");
      const record = evidenceOf(useStore.getState().doc.project).records.at(-1)!;
      expect(record).toMatchObject({ command: "sketch.export_dxf", params: { sketch: s.feature }, rev: useStore.getState().snapshot!.state.revision });
      expect(record.files).toEqual([{ name: "Plate_ v2.dxf", bytes: saved.text!.length, sha256: sha256Bytes(new TextEncoder().encode(saved.text!)) }]);
      expect(useStore.getState().doc.changed).toBe(true);

      const ex = await mutated({ op: "solid.extrude", params: { distance: 20 } }, "a block");
      const fi = await mutated({ op: "solid.fillet", params: { edges: { all: ex.feature }, radius: 1 } }, "round it");
      await useStore.getState().mutate({ op: "amend", stepId: fi.feature, params: { radius: 50 } }, "a radius that cannot fit");
      saved.name = undefined;
      await exportSketchDxf(s.feature, "Plate");
      expect(saved.name).toBeUndefined();
      expect(useStore.getState().status?.error).toBe(true);
      expect(useStore.getState().status?.text).toMatch(new RegExp(`^Export DXF: export is refused while steps do not build: solid\\.fillet ${fi.feature}`));
    } finally {
      delete w.showSaveFilePicker;
    }
  });
});

describe("vendored icons", () => {
  // Value: protects=the upstream SVG masters the UI injects as HTML (Icon.tsx renders them with dangerouslySetInnerHTML)
  // carry no active content: no script, event handler, link or embedded document; fails_when=a pin move brings in a
  // master with such content and it runs in the app's origin; why_new=pre-landing review pass 2 (security);
  // seam=none; no_claim=a sanitiser (renderIcon passes other markup through as written).
  it("render without active content", () => {
    const masters = fs.readdirSync(ICONS, { recursive: true }).map(String).filter((f) => f.endsWith(".svg"));
    expect(masters.length).toBeGreaterThan(100);
    for (const f of masters) {
      const html = renderIcon(fs.readFileSync(path.join(ICONS, f), "utf8"), { dark: false, uid: "t" });
      expect(html, f).not.toMatch(/\son[a-z]+\s*=|href\s*=|<script|<foreignObject|<image|<use\b|javascript:/i);
    }
  });
});

describe("sketch tool states", () => {
  /** An open sketch with a 10 x 10 square (l1..l4, corners p1..p4), the tool started. */
  const sketchWith = async (tool: string): Promise<CadRuntime> => {
    const rt = await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, "a square");
    startTool(tool);
    return rt;
  };
  /** Screen position of the middle of line `id`. */
  const midOf = (id: string) => {
    const sk = activeSketch()!;
    const l = sk.curves.find((c) => c.id === id) as { start: string; end: string };
    const a = screenOf(l.start), b = screenOf(l.end);
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };
  const clickMid = (id: string) => toolClick(midOf(id).x, midOf(id).y, false);
  const sent = (rt: CadRuntime) => rt.ops.foldedSteps().map((x) => x.command);
  const pending = () => { const t = useTool.getState(); return { pts: t.pts.length, picks: t.picks.length, dim: t.dim !== null }; };
  /** Every mutation the runtime receives is refused while `refusing` is true (a sketch.create refusal, a shape refusal). */
  const refusingRuntime = (rt: CadRuntime) => {
    const handle = rt.handle.bind(rt);
    const state = { refusing: false };
    rt.handle = (req) => (state.refusing && req.kind === "mutate" ? { kind: "mutated", ok: false, error: { code: "BadParams", what: "refused", recovery: "", sideEffects: "none", context: {} }, snapshot: rt.snapshot() } : handle(req));
    return state;
  };
  const rows: [string, () => Promise<void>][] = [
    ["line: the second point commits and the next segment chains from its end", async () => {
      const rt = await sketchWith("sketch.line");
      await place({ pos: [20, 0] });
      await place({ pos: [30, 0] });
      expect(sent(rt).at(-1)).toBe("sketch.line");
      expect(useTool.getState().pts.map((p) => p.ref)).toEqual(["l5.end"]);
      expect(useStore.getState().tool).toBe("sketch.line");
    }],
    ["line: Esc drops the chain and keeps the tool; a second Esc ends it", async () => {
      await sketchWith("sketch.line");
      await place({ pos: [20, 0] });
      toolEscape();
      expect(pending()).toEqual({ pts: 0, picks: 0, dim: false });
      expect(useStore.getState().tool).toBe("sketch.line");
      toolEscape();
      expect(useStore.getState().tool).toBeNull();
    }],
    ["shape: Esc and another command drop the first corner, the tool stays", async () => {
      await sketchWith("sketch.rectangle.two_point");
      await place({ pos: [20, 0] });
      toolEscape();
      expect(pending().pts).toBe(0);
      await place({ pos: [20, 0] });
      await start("edit.redo"); // another command (Redo, with nothing to redo; Construction now keeps a shape's points)
      expect(pending().pts).toBe(0);
      expect(useStore.getState().tool).toBe("sketch.rectangle.two_point");
    }],
    ["shape: a refusal that answers after Esc does not bring the corner back", async () => {
      const rt = await sketchWith("sketch.rectangle.two_point");
      const r = refusingRuntime(rt);
      await place({ pos: [20, 0] });
      r.refusing = true;
      const second = place({ pos: [30, 10] });
      resetToolPending();
      await second;
      r.refusing = false;
      expect(pending().pts).toBe(0);
    }],
    ["shape: a refused shape keeps its first corner for another try", async () => {
      const rt = await sketchWith("sketch.rectangle.two_point");
      const r = refusingRuntime(rt);
      await place({ pos: [20, 0] });
      r.refusing = true;
      await place({ pos: [30, 10] });
      r.refusing = false;
      expect(pending().pts).toBe(1);
    }],
    ["pick: the second pick sends the constraint in pick order and clears the picks", async () => {
      const rt = await sketchWith("sketch.constraint.equal");
      await clickMid("l1");
      expect(pending().picks).toBe(1);
      await clickMid("l2");
      expect(rt.ops.foldedSteps().at(-1)).toMatchObject({ command: "sketch.constraint.equal", params: { a: "l1", b: "l2" } });
      expect(pending().picks).toBe(0);
    }],
    ["pick: Esc and another command drop a pick, the tool stays", async () => {
      await sketchWith("sketch.constraint.equal");
      await clickMid("l1");
      toolEscape();
      expect(pending().picks).toBe(0);
      await clickMid("l1");
      await start("edit.redo"); // another command (Redo, with nothing to redo; Construction now keeps a shape's points)
      expect(pending().picks).toBe(0);
      expect(useStore.getState().tool).toBe("sketch.constraint.equal");
    }],
    ["horizontal/vertical: a line commits at once; a first point waits and Esc drops it", async () => {
      const rt = await sketchWith("sketch.constraint.horizontal_vertical");
      const corner = screenOf("p2");
      await toolClick(corner.x, corner.y, false);
      expect(pending().picks).toBe(1);
      toolEscape();
      expect(pending().picks).toBe(0);
      await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[20, 0], [30, 1]] } }, "a slant");
      await clickMid("l5");
      expect(rt.ops.foldedSteps().at(-1)).toMatchObject({ command: "sketch.constraint.horizontal_vertical", params: { line: "l5" } });
      expect(pending().picks).toBe(0);
    }],
    ["horizontal/vertical: a click while busy picks nothing", async () => {
      await sketchWith("sketch.constraint.horizontal_vertical");
      const corner = screenOf("p2");
      useStore.setState({ busy: true });
      await toolClick(corner.x, corner.y, false);
      useStore.setState({ busy: false });
      expect(pending().picks).toBe(0);
    }],
    ["dimension: Esc, another command and a busy click leave nothing pending", async () => {
      const rt = await sketchWith("sketch.dimension");
      await clickMid("l1");
      expect(pending().dim).toBe(true);
      toolEscape();
      expect(pending()).toEqual({ pts: 0, picks: 0, dim: false });
      await clickMid("l1");
      await start("edit.redo"); // another command (Redo, with nothing to redo; Construction now keeps a shape's points)
      expect(pending()).toEqual({ pts: 0, picks: 0, dim: false });
      useStore.setState({ busy: true });
      await clickMid("l1");
      await commitDimension();
      useStore.setState({ busy: false });
      expect(pending()).toEqual({ pts: 0, picks: 0, dim: false });
      expect(sent(rt).filter((c) => c === "sketch.dimension")).toHaveLength(0);
    }],
    ["line and shape: a click or Enter while an edit is in flight places nothing", async () => {
      for (const tool of ["sketch.line", "sketch.rectangle.two_point"]) {
        const rt = await sketchWith(tool);
        await place({ pos: [20, 0] });
        const at = projector(activeSketch()!)([30, 5])!;
        toolMove(at.x, at.y, { ctrl: false, alt: false, shift: false }); // a hover, so only the busy gate can stop it
        const before = sent(rt).length;
        useStore.setState({ busy: true });
        await toolClick(at.x, at.y, false);
        await enterBoxes();
        useStore.setState({ busy: false });
        expect(pending().pts).toBe(1);
        expect(sent(rt)).toHaveLength(before);
      }
    }],
    ["pick: an answer after another tool started leaves that tool alone", async () => {
      const rt = await sketchWith("sketch.constraint.equal");
      await clickMid("l1");
      const out = clickMid("l2");
      expect(pending().picks).toBe(0);
      startTool("sketch.constraint.parallel");
      await out;
      expect(useStore.getState().tool).toBe("sketch.constraint.parallel");
      expect(pending()).toEqual({ pts: 0, picks: 0, dim: false });
      expect(rt.ops.foldedSteps().at(-1)).toMatchObject({ command: "sketch.constraint.equal" });
    }],
    ["horizontal/vertical: a second point sends both; another command or tool drops a first one", async () => {
      const rt = await sketchWith("sketch.constraint.horizontal_vertical");
      await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [30, 3] } }, "a free point");
      const a = screenOf("p2"), b = screenOf("p5");
      await toolClick(a.x, a.y, false);
      expect(pending().picks).toBe(1);
      await toolClick(b.x, b.y, false);
      expect(rt.ops.foldedSteps().at(-1)).toMatchObject({ command: "sketch.constraint.horizontal_vertical", params: { points: ["p2", "p5"] } });
      expect(pending().picks).toBe(0);
      await toolClick(a.x, a.y, false);
      await start("edit.redo"); // another command (Redo, with nothing to redo; Construction now keeps a shape's points)
      expect(pending().picks).toBe(0);
      expect(useStore.getState().tool).toBe("sketch.constraint.horizontal_vertical");
      await toolClick(a.x, a.y, false);
      const out = toolClick(b.x, b.y, false);
      startTool("sketch.constraint.equal");
      await out;
      expect(useStore.getState().tool).toBe("sketch.constraint.equal");
      expect(pending()).toEqual({ pts: 0, picks: 0, dim: false });
    }],
    ["dimension: Enter while an edit is in flight commits nothing", async () => {
      const rt = await sketchWith("sketch.dimension");
      await clickMid("l1");
      setDimensionText("25");
      useStore.setState({ busy: true });
      await commitDimension();
      useStore.setState({ busy: false });
      expect(pending().dim).toBe(true);
      expect(sent(rt).filter((c) => c === "sketch.dimension")).toHaveLength(0);
    }],
    // The /ship coverage audit's row: without commitDimension's first guard, unreadable text commits the measured value
    // silently; without the second, the core's refusal replaces the tool's wording (each passed the whole suite).
    // Text that is not a plain length goes to the core as an expression (decision 50): only an empty box is unreadable here.
    ["dimension: typed text it cannot read, or a length not above zero, is refused in the status line and nothing is sent", async () => {
      const rt = await sketchWith("sketch.dimension");
      await clickMid("l1");
      for (const [text, says] of [["  ", "type a length"], ["0", "greater than zero"], ["-4 mm", "greater than zero"]] as const) {
        setDimensionText(text);
        await commitDimension();
        expect(useStore.getState().status, text).toMatchObject({ error: true });
        expect(useStore.getState().status!.text, text).toContain(says);
        expect(pending().dim, text).toBe(true); // the value stays for another try
      }
      expect(sent(rt).filter((c) => c === "sketch.dimension")).toHaveLength(0);
      setDimensionText("25");
      await commitDimension();
      expect([pending().dim, sent(rt).filter((c) => c === "sketch.dimension").length]).toEqual([false, 1]);
    }],
    ["deferred tool: an undo that reopens a sketch, then Esc, drops it", async () => {
      await connected();
      await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
      await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, "a square");
      await mutated({ op: "sketch.finish", params: {} }, "done");
      await start("sketch.line");
      await start("edit.undo"); // the sketch is open again, Create Sketch still shows
      useStore.getState().openDialog(null);
      expect(pendingToolAfterSketch()).toBeNull();
    }],
    ["deferred tool: another command drops it, a refused sketch keeps it, another tool replaces it", async () => {
      const rt = await connected();
      await start("sketch.line");
      await start("solid.extrude"); // replaces Create Sketch with no sketch made
      expect(pendingToolAfterSketch()).toBeNull();
      useStore.getState().openDialog(null);
      await start("sketch.line");
      const r = refusingRuntime(rt);
      r.refusing = true;
      await createSketchOn("XY");
      r.refusing = false;
      expect(useStore.getState().dialog?.kind).toBe("createSketch");
      expect(pendingToolAfterSketch()).toBe("sketch.line");
      await start("sketch.circle.center");
      expect(pendingToolAfterSketch()).toBe("sketch.circle.center");
      expect(useStore.getState().dialog?.kind).toBe("createSketch");
    }],
  ];
  // Value: protects=the sketch tools' state matrix: per tool kind (chained line, two-point shape, pick, horizontal/
  // vertical, dimension, a tool waiting for Create Sketch) what commit, Esc, another command, a click while an edit is
  // in flight, an answer arriving after a reset, and a dimension's unreadable or non-positive typed value do to the
  // pending points, picks and dimension and what is sent; fails_when=a cell drops or keeps pending state wrongly (a chain
  // from a removed end, a corner back after Esc, a second constraint while busy, a stale deferred tool, garbage text
  // placed as the measured value); why_new=pre-landing review pass 2 (state machines: untested cells), the typed-value
  // row from the /ship coverage audit; seam=an in-process transport; no_claim=hover drawing and value boxes (other tests).
  for (const [name, row] of rows) it(name, row);
});

describe("the CREATE tools ported from 122f1135", () => {
  /** The calls the tool sends while `run` drives it, each landing in the runtime. */
  async function recorded(run: () => Promise<void>): Promise<OpCall[]> {
    const real = useStore.getState().mutate;
    const calls: OpCall[] = [];
    useStore.setState({ mutate: (call, intent) => (calls.push(call), real(call, intent)) });
    try {
      await run();
    } finally {
      useStore.setState({ mutate: real });
    }
    return calls;
  }
  const open = async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
  };

  // Value: protects=each new shape tool sends its command with upstream's params (tools.rs run_shape) after the right
  // number of clicks and stays on with its points cleared; fails_when=a tool sends a shape after too few clicks, maps a
  // click to the wrong key, or ends after one shape; why_new=the tools are new; seam=an in-process runtime;
  // no_claim=snapping of each click (the shared snap path is tested above).
  it("sends each new shape after its clicks, with upstream's params", async () => {
    await open();
    const cases: [string, [number, number][], Record<string, unknown>][] = [
      ["sketch.rectangle.center", [[0, 0], [10, 5]], { center: [0, 0], corner: [10, 5] }],
      ["sketch.rectangle.three_point", [[20, 0], [30, 0], [30, 4]], { p0: [20, 0], p1: [30, 0], p2: [30, 4] }],
      ["sketch.circle.two_point", [[40, 0], [50, 0]], { p0: [40, 0], p1: [50, 0] }],
      ["sketch.circle.three_point", [[60, 0], [70, 0], [65, 5]], { p0: [60, 0], p1: [70, 0], p2: [65, 5] }],
      ["sketch.polygon.edge", [[0, 30], [10, 30]], { p0: [0, 30], p1: [10, 30], sides: 6 }],
      ["sketch.slot.center_to_center", [[20, 30], [40, 30], [40, 33]], { p0: [20, 30], p1: [40, 30], width: 6 }],
      ["sketch.line.midpoint", [[60, 30], [65, 30]], { mid: [60, 30], end: [65, 30] }],
    ];
    for (const [cmd, clicks, params] of cases) {
      startTool(cmd);
      const calls = await recorded(async () => {
        for (const c of clicks) await place({ pos: c });
      });
      expect(calls, cmd).toHaveLength(1);
      const sent = calls[0] as { command: string; params: Record<string, unknown> };
      expect(sent.command, cmd).toBe(cmd);
      for (const [k, v] of Object.entries(params)) {
        if (typeof v === "number") expect(sent.params[k] as number, `${cmd} ${k}`).toBeCloseTo(v, 9);
        else expect(sent.params[k], `${cmd} ${k}`).toEqual(v);
      }
      expect([useStore.getState().tool, useTool.getState().pts]).toEqual([cmd, []]);
    }
    // Every shape landed: 4 + 4 (and 2 diagonals) + 1 + 1 + 6 (and a support circle) + 4 (and an axis) + 1 curves.
    expect(activeSketch()!.curves).toHaveLength(4 + 6 + 1 + 1 + 7 + 5 + 1);
  });

  // Value: protects=the polygon's Sides box is a count that shapes the polygon and never becomes a dimension, and a
  // typed radius does (sketch_dims.rs is_dimension); fails_when=Sides goes to sketch.draw.dimensioned as a role (the
  // core refuses it) or is ignored; why_new=the count box is new; seam=an in-process runtime; no_claim=the box's place.
  it("takes a polygon's typed sides as a count and its typed radius as a dimension", async () => {
    await open();
    startTool("sketch.polygon.inscribed");
    await place({ pos: [0, 0] });
    expect(useTool.getState().boxes.map((b) => [b.label, b.kind])).toEqual([["Radius", "length"], ["Sides", "count"]]);
    setBox(1, "8");
    setBox(0, "12");
    const calls = await recorded(() => place({ pos: [0, 9] }));
    expect(calls[0]).toMatchObject({ command: "sketch.draw.dimensioned", params: { command: "sketch.polygon.inscribed", params: { sides: 8 }, dimensions: { radius: 12 } } });
    expect(activeSketch()!.curves.filter((c) => c.type === "line")).toHaveLength(8);
    expect(validateBoxes([{ label: "Sides", kind: "count", text: "2", locked: true }])).toContain("whole number from 3");
    expect(validateBoxes([{ label: "Sides", kind: "count", text: "5.5", locked: true }])).toContain("whole number from 3");
  });

  // Value: protects=a slot's length typed at the second click survives into the third stage and lands with the width
  // (the centre arc's history rule, extended to slots); fails_when=the stage change drops the length; why_new=slots are
  // new; seam=an in-process runtime; no_claim=the boxes' placement.
  it("commits a slot's typed length and width with the slot", async () => {
    await open();
    startTool("sketch.slot.center_to_center");
    await place({ pos: [0, 0] });
    setBox(0, "30");
    await place({ pos: [30, 0] });
    expect(useTool.getState().boxes.map((b) => b.label)).toEqual(["Width"]);
    setBox(0, "8");
    const calls = await recorded(() => place({ pos: [15, 4] }));
    expect(calls[0]).toMatchObject({ command: "sketch.draw.dimensioned", params: { command: "sketch.slot.center_to_center", params: { width: 8 }, dimensions: { length: 30, width: 8 } } });
  });

  // Value: protects=upstream 80fb02f0b (#10279, sketch_dims_tests.rs an_ellipse_takes_a_typed_major_and_minor_radius):
  // the Ellipse tool shows Major radius after the centre and Minor radius after the end of the major axis; a typed major
  // radius puts that end at that distance toward the cursor, a typed minor radius puts the third point on the minor axis
  // on the cursor's side, and both land as the ellipse's dimensions (major_radius and minor_radius, a space in the label
  // turned to `_`), the major one kept from the first stage; fails_when=the tool shows no boxes, the stage change drops
  // the major radius, the role goes as "major radius" (the core refuses it), or the points ignore the typed values;
  // why_new=the boxes are new; seam=an in-process runtime, the hover set in the tool's state; no_claim=the boxes' place.
  it("commits an ellipse's typed major and minor radius with the ellipse", async () => {
    await open();
    startTool("sketch.ellipse");
    await place({ pos: [0, 0] });
    expect(useTool.getState().boxes.map((b) => b.label)).toEqual(["Major radius"]);
    useTool.setState({ hover: { pos: [20, 10], label: "" } });
    setBox(0, "25");
    await enterBoxes();
    const dir = [20 / Math.hypot(20, 10), 10 / Math.hypot(20, 10)];
    const m = useTool.getState().pts[1]!.pos;
    expect(Math.hypot(m[0] - dir[0]! * 25, m[1] - dir[1]! * 25)).toBeLessThan(1e-9);
    expect(useTool.getState().boxes.map((b) => b.label)).toEqual(["Minor radius"]);
    useTool.setState({ hover: { pos: [0, 30], label: "" } });
    setBox(0, "8");
    const calls = await recorded(() => enterBoxes());
    expect(calls[0]).toMatchObject({ command: "sketch.draw.dimensioned", params: { command: "sketch.ellipse", dimensions: { major_radius: 25, minor_radius: 8 } } });
    const e = activeSketch()!.curves.find((c) => c.type === "ellipse") as { r: number; center: string; major: string };
    expect(Math.abs(e.r - 8)).toBeLessThan(1e-6);
    const sizes = activeSketch()!.constraints.filter((c) => c.kind.kind === "distance" || c.kind.kind === "radius").map((c) => [c.kind.kind, (c.kind as { value: number }).value]);
    expect(sizes).toEqual([["distance", 25], ["radius", 8]]);
  });

  // Value: protects=the tangent arc tool takes only the end of a drawn line or arc as its start (upstream #10653) and
  // sends that point's id; fails_when=a click elsewhere starts it (the core refuses on the second click) or the start
  // goes as coordinates (the arc is not held tangent); why_new=the tool is new; seam=an in-process runtime;
  // no_claim=the preview's look.
  it("starts a tangent arc only at the end of a line or arc", async () => {
    await open();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 0]] } }, "a line");
    startTool("sketch.arc.tangent");
    const end = screenOf("l1.end");
    toolMove(end.x + 200, end.y - 150, { ctrl: false, alt: false, shift: false });
    await toolClick(end.x + 200, end.y - 150, false);
    expect(useTool.getState().pts).toEqual([]);
    toolMove(end.x, end.y, { ctrl: false, alt: false, shift: false });
    await toolClick(end.x, end.y, false);
    expect(useTool.getState().pts).toMatchObject([{ pos: [20, 0], ref: "l1.end" }]);
    const calls = await recorded(() => place({ pos: [20, 20] }));
    expect(calls[0]).toMatchObject({ command: "sketch.arc.tangent", params: { start: "l1.end", end: [20, 20] } });
    expect(activeSketch()!.constraints.some((c) => c.kind.kind === "tangent")).toBe(true);
  });

  // Value: protects=the previews draw what the commands will (tools.rs polygon_outline, preview_sketch); fails_when=a
  // preview's orientation or size differs from the shape that lands; why_new=the outlines are new; seam=none;
  // no_claim=how the scene draws them.
  it("previews the shapes the commands draw", () => {
    const hex = polygonOutline("sketch.polygon.inscribed", [0, 0], [0, 10], 6)!;
    expect(hex).toHaveLength(7);
    expectClose(hex[0]!, [0, 10]);
    const square = polygonOutline("sketch.polygon.edge", [0, 0], [10, 0], 4)!;
    expectClose(square[2]!, [10, 10]);
    expect(polygonOutline("sketch.polygon.edge", [0, 0], [0, 0], 4)).toBeNull();
    expect(slotCentres("sketch.slot.overall", [0, 0], [40, 0], 10)).toEqual([[5, 0], [35, 0]]);
    expect(slotCentres("sketch.slot.overall", [0, 0], [8, 0], 10)).toBeNull();
    expect(slotCentres("sketch.slot.center_point", [10, 0], [25, 0], 4)).toEqual([[-5, 0], [25, 0]]);
    expect(slotWidthAt([0, 0], [10, 0], [5, 3])).toBeCloseTo(6, 9);
    const slot = slotOutline([0, 0], [10, 0], 4)!;
    expect(Math.max(...slot.map((q) => q[0]))).toBeCloseTo(12, 6);
    expect(Math.max(...slot.map((q) => q[1]))).toBeCloseTo(2, 6);
    expectClose(rectangle3Outline([0, 0], [10, 0], [3, 4])![2]!, [10, 4]);
    expect(rectangle3Outline([0, 0], [10, 0], [3, 0])).toBeNull();
    expect(circle3Outline([0, 0], [1, 1], [2, 2])).toBeNull();
    const m = { points: [{ id: "origin", pos: [0, 0] as [number, number], fixed: true }, { id: "l1.start", pos: [0, 0] as [number, number], fixed: false }, { id: "l1.end", pos: [20, 0] as [number, number], fixed: false }], curves: [{ id: "l1", type: "line" as const, start: "l1.start", end: "l1.end", construction: false }], constraints: [], counters: {} };
    expect(tangentArcStartsAt(m, "l1.end")).toBe(true);
    expect(tangentArcStartsAt(m, "origin")).toBe(true); // l1.start sits on the origin: the line's start leaves from there too
    expect(tangentArcStartsAt(m, "mid:l1")).toBe(false);
    const arc = tangentArcOutline(m, "l1.end", [20, 20])!;
    expectClose(arc[0]!, [20, 0]);
    expectClose(arc.at(-1)!, [20, 20]);
    expect(Math.max(...arc.map((q) => q[0]))).toBeCloseTo(30, 3); // round the centre (20, 10), out to the right
    expect(previewPolylines("sketch.slot.center_point", [[10, 0]], [25, 0])).toEqual([[[-5, 0], [25, 0]]]);
  });

  // Value: protects=spline and ellipse previews match what the commands draw, a fit spline closes only with 3 distinct
  // points down, an ellipse snaps On and the command holds the point there; fails_when=a control spline closes, the
  // ellipse preview's minor radius differs from the command's, or a spline's curve offers no On; why_new=splineTool.ts
  // and the ellipse snap are new; seam=none; no_claim=how the scene draws the polylines.
  it("previews splines and ellipses as the commands draw them, and snaps On an ellipse and a spline's curve", () => {
    const fit = "sketch.spline.fit_point", ctrl = "sketch.spline.control_point";
    const tri: [number, number][] = [[0, 0], [10, 0], [10, 10]];
    expect(closesSpline(fit, tri, 8)).toBe(true);
    expect(closesSpline(fit, tri, 8.5)).toBe(false);
    expect(closesSpline(fit, [[0, 0], [10, 0], [0, 0]], 0)).toBe(false); // two distinct points
    expect(closesSpline(ctrl, tri, 0)).toBe(false); // only a fit spline closes smoothly
    // Through the points and on to the cursor.
    const [through] = splinePreview(fit, [[0, 0], [10, 10]], [20, 0]);
    expectClose([...through![0]!, ...through!.at(-1)!], [0, 0, 20, 0]);
    expect(Math.min(...through!.map((q) => Math.hypot(q[0] - 10, q[1] - 10)))).toBeLessThan(1e-9);
    // Closing: round through the first point again, the cursor left out.
    const [round] = splinePreview(fit, tri, [3, 3], true);
    expectClose([...round![0]!, ...round!.at(-1)!], [0, 0, 0, 0]);
    expect(Math.min(...round!.map((q) => Math.hypot(q[0] - 3, q[1] - 3)))).toBeGreaterThan(1);
    // A control spline: its curve (upstream control_spline_is_clamped: (5, 7.5) at its middle) and its control polygon.
    const [curve, polygon] = splinePreview(ctrl, [[0, 0], [0, 10], [10, 10]], [10, 0]);
    expect(Math.min(...curve!.map((q) => Math.hypot(q[0] - 5, q[1] - 7.5)))).toBeLessThan(1e-9);
    expect(polygon).toEqual([[0, 0], [0, 10], [10, 10], [10, 0]]);
    expect(splinePreview(fit, [], [1, 1])).toEqual([]);
    // The ellipse tool: its major axis after one click, then the ellipse through the cursor (b = 3.2 / √(1 − 0.6²) = 4),
    // and nothing for a cursor outside the major span, which the command refuses.
    expect(previewPolylines("sketch.ellipse", [[0, 0]], [10, 0])).toEqual([[[0, 0], [10, 0]]]);
    const [outline] = previewPolylines("sketch.ellipse", [[0, 0], [10, 0]], [6, 3.2]);
    expect(Math.max(...outline!.map((q) => Math.abs((q[0] / 10) ** 2 + (q[1] / 4) ** 2 - 1)))).toBeLessThan(1e-9);
    expect(ellipseOutline([0, 0], [10, 0], [12, 3])).toBeNull();
    expect(previewPolylines("sketch.ellipse", [[0, 0], [10, 0]], [12, 3])).toEqual([]);
    // Snapping: the ellipse and the spline's curve offer On (the spline's points snap as points).
    const ops = new DesignOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.ellipse({ center: [0, 0], major: [10, 0], minor_radius: 4, axes: false }, meta(ops, "an ellipse")));
    must(ops.sketch.splineFitPoint({ points: [[20, 0], [30, 10], [40, 0]], connect: false }, meta(ops, "a spline")));
    const curves = snapCurves(ops.sketches().at(-1)!);
    expect(curves.map((c) => c.id)).toEqual(["e1", "s1"]);
    const snap = (cursor: [number, number]) => snapPoint({ cursor, px: 0.1, points: [], curves, minor: 1, snapOn: true, suppress: false, midpointsOnly: false });
    const on = snap([6.1, 3.3]);
    expect(on).toMatchObject({ label: "On", ref: expect.stringMatching(/^on:e1:/) });
    expect(snap([30, 10.2])).toMatchObject({ label: "On", ref: expect.stringMatching(/^on:s1:/) });
    // The command takes the snap and holds the line's start on the exact curve.
    const l = must(ops.sketch.line({ points: [on.ref as unknown as [number, number], [0, 10]] }, meta(ops, "a line from the ellipse")));
    const sk = ops.sketches().at(-1)!, line = sk.curves.find((c) => c.id === l.created!.curves[0]);
    const start = sk.points.find((p) => line?.type === "line" && p.id === line.start)!.pos;
    expect(Math.abs((start[0] / 10) ** 2 + (start[1] / 4) ** 2 - 1)).toBeLessThan(1e-9);
  });

  it("offers each new tool in the command model as implemented", () => {
    for (const id of ["sketch.rectangle.center", "sketch.rectangle.three_point", "sketch.circle.two_point", "sketch.circle.three_point", "sketch.polygon.inscribed", "sketch.polygon.circumscribed", "sketch.polygon.edge", "sketch.slot.center_to_center", "sketch.slot.overall", "sketch.slot.center_point", "sketch.line.midpoint", "sketch.arc.tangent"]) {
      expect(IMPLEMENTED.has(id), id).toBe(true);
      expect(hint(id), id).not.toBe("Click in the sketch");
    }
  });
});

describe("Symmetry and Toggle Driven in the app", () => {
  // Value: protects=the Symmetry tool takes three picks in order and sends them as a, b and line (tools.rs Pick(3)),
  // and a three-entity preselection applies at once; fails_when=it runs after two picks or sends the picks in the wrong
  // keys; why_new=the tool is new; seam=an in-process runtime; no_claim=picking itself (tested above).
  it("sends Symmetry's three picks as a, b and the line", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, -10], [0, 10]] } }, "a mirror line");
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [5, 3] } }, "a");
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [-7, 1] } }, "b");
    startTool("sketch.constraint.symmetry");
    const at = (id: string) => screenOf(id);
    const mid = projector(activeSketch()!)([0, 5])!;
    for (const [x, y] of [[at("p1").x, at("p1").y], [at("p2").x, at("p2").y]]) await toolClick(x!, y!, false);
    expect(useTool.getState().picks).toEqual(["p1", "p2"]);
    await toolClick(mid.x, mid.y, false);
    const k = activeSketch()!.constraints.find((c) => c.kind.kind === "symmetric");
    expect(k?.kind).toEqual({ kind: "symmetric", a: "p1", b: "p2", curve: "l1" });
    expect(preselectionCall("sketch.constraint.symmetry", [{ kind: "skpoint", id: "p1" }, { kind: "skpoint", id: "p2" }, { kind: "skcurve", id: "l1" }])).toEqual({ op: "sketch.edit", command: "sketch.constraint.symmetry", params: { a: "p1", b: "p2", line: "l1" } });
    expect(preselectionCall("sketch.constraint.symmetry", [{ kind: "skpoint", id: "p1" }, { kind: "skpoint", id: "p2" }])).toBeNull();
  });

  // Value: protects=the right-click menu's Toggle Driven Dimension sends sketch.toggle_driven for the dimension and the
  // dimension turns driven, then driving, and its value can be edited after (the toggle step records `driven: false`
  // as it lands, so the amend goes there); fails_when=the action sends the wrong id or no step, or the toggle step keeps
  // no `driven` and the edit says the dimension has no value to change; why_new=the action is new, the edit after it a
  // /code-review finding; seam=an in-process runtime; no_claim=the menu's rendering.
  it("toggles a dimension driven and back from the menu action", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [30, 0]] } }, "a line");
    const d = await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l1"], value: 30 } }, "30 long");
    const id = d.created!.dimensions[0]!;
    const { toggleDrivenDimension } = await import("../src/ui/viewport/Viewport.js");
    await toggleDrivenDimension(id);
    expect(activeSketch()!.constraints.find((c) => c.id === id)!.driven).toBe(true);
    await toggleDrivenDimension(id);
    expect(activeSketch()!.constraints.find((c) => c.id === id)!.driven).toBe(false);
    const toggle = useStore.getState().snapshot!.steps.at(-1)!;
    expect(toggle.params).toMatchObject({ constraint: id, driven: false });
    expect(dimensionAmend(id, 20)).toEqual({ stepId: toggle.stepId, params: { value: 20 } });
    await mutated({ op: "amend", ...dimensionAmend(id, 20)! }, "20 long");
    expect((activeSketch()!.constraints.find((c) => c.id === id)!.kind as { value: number }).value).toBeCloseTo(20, 9);
  });
});

describe("the MODIFY tools Trim, Extend and Break", () => {
  // Value: protects=a click on a curve sends sketch.trim, .extend or .break with the curve and where the click landed
  // (tools.rs), points are not picked by these tools, and the tool stays on; fails_when=the click picks a point, sends
  // screen coordinates, or ends the tool; why_new=the tools are new; seam=an in-process runtime; no_claim=the trim
  // preview's colour.
  it("sends the curve under the click and where it landed", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 0]] } }, "a line");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[10, -5], [10, 5]] } }, "a cutter");
    startTool("sketch.trim");
    const sk = activeSketch()!;
    const at = projector(sk)([16, 0])!;
    toolMove(at.x, at.y, { ctrl: false, alt: false, shift: false });
    expect(useTool.getState().hoverHit).toMatchObject({ kind: "curve", id: "l1" });
    await toolClick(at.x, at.y, false);
    const l1 = activeSketch()!.curves.find((c) => c.id === "l1") as { end: string };
    expect(activeSketch()!.points.find((p) => p.id === l1.end)!.pos[0]).toBeCloseTo(10, 6);
    expect(useStore.getState().tool).toBe("sketch.trim");
    expect(IMPLEMENTED.has("sketch.extend") && IMPLEMENTED.has("sketch.break")).toBe(true);
  });

  /** Upstream's ladder (sketch_trim_drag_ui_tests.rs): two horizontal lines crossed by a vertical one, l3, with Trim on. */
  async function ladder(): Promise<CadRuntime> {
    const rt = await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 0]], connect: false } }, "lower");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 10], [20, 10]], connect: false } }, "upper");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[10, -5], [10, 15]], connect: false } }, "across");
    startTool("sketch.trim");
    return rt;
  }

  /** Presses at the first sketch point and moves through the rest in `n` steps per leg, as the viewport routes it. */
  function pressAndMove(path: [number, number][], n = 8): { x: number; y: number } {
    const scr = (q: [number, number]) => projector(activeSketch()!)(q)!;
    const a = scr(path[0]!);
    toolPress(a.x, a.y);
    let last = a;
    for (let i = 1; i < path.length; i++) {
      const from = scr(path[i - 1]!), to = scr(path[i]!);
      for (let k = 1; k <= n; k++) trimDragTo((last = { x: from.x + ((to.x - from.x) * k) / n, y: from.y + ((to.y - from.y) * k) / n }).x, last.y);
    }
    return last;
  }

  // Upstream dragging_across_pieces_trims_them_all_in_one_undo_step.
  it("trims every piece a Trim drag crosses when it is let go, in one step", async () => {
    const rt = await ladder();
    const revision = rt.ops.getState().revision;
    // Value (extension, /ship coverage audit): protects=the drag's dry run works on a copy, so the sketch on screen is
    // untouched until the release; fails_when=trimmedAlong trims the shown sketch's own arrays (asModel shares points
    // and curves); why_new=revision alone does not see the shown sketch change; seam=none; no_claim=the preview's drawing.
    const shown = structuredClone(activeSketch()!);
    // A zigzag across the vertical line's middle piece, three times, then down across the lower line's right half.
    const end = pressAndMove([[5, 8], [15, 7], [5, 5], [15, -3]]);
    // While dragging: nothing has changed yet, and the two pieces to go light up (the middle piece once).
    expect(useTool.getState().trimRemoved).toHaveLength(2);
    expect(useTool.getState().hoverHit).toBeNull();
    expect(rt.ops.getState().revision).toBe(revision);
    expect(activeSketch()).toEqual(shown);
    await toolClick(end.x, end.y, true);
    expect(rt.ops.getState().revision).toBe(revision + 1);
    expect(useTool.getState().trimPath).toBeNull();
    const sk = activeSketch()!;
    expect(sk.curves).toHaveLength(4);
    const at = (id: string) => sk.points.find((p) => p.id === id)!.pos;
    const l3 = sk.curves.find((c) => c.id === "l3") as { start: string; end: string };
    expectClose(at(l3.start), [10, -5], 1e-6);
    expectClose(at(l3.end), [10, 0], 1e-6);
    const l1 = sk.curves.find((c) => c.id === "l1") as { end: string };
    expectClose(at(l1.end), [10, 0], 1e-6); // the lower line keeps its left half
    expect(useStore.getState().tool).toBe("sketch.trim"); // Trim stays on for the next piece
  });

  // Upstream a_click_still_trims_one_piece_and_an_empty_drag_nothing and a_click_that_moves_along_a_piece_still_trims_it.
  it("takes a Trim drag that crosses nothing as a click where it is let go", async () => {
    const rt = await ladder();
    const revision = rt.ops.getState().revision;
    const away = pressAndMove([[1, 3], [8, 7]], 6);
    expect(useTool.getState().trimRemoved).toEqual([]);
    await toolClick(away.x, away.y, true);
    expect(rt.ops.getState().revision).toBe(revision); // let go on nothing: nothing trimmed
    // A press beside the middle piece that moves along it, crossing nothing: the release trims the piece under it.
    const along = pressAndMove([[10.05, 3], [10.05, 7]], 6);
    expect(useTool.getState().trimRemoved).toEqual([]);
    toolMove(along.x, along.y, { ctrl: false, alt: false, shift: false });
    await toolClick(along.x, along.y, true);
    expect(rt.ops.getState().revision).toBe(revision + 1);
    expect(activeSketch()!.curves).toHaveLength(4);
  });

  it("drops a Trim drag on Esc and keeps the tool", async () => {
    const rt = await ladder();
    const revision = rt.ops.getState().revision;
    pressAndMove([[5, 8], [15, 7]]);
    expect(useTool.getState().trimPath).not.toBeNull();
    toolEscape();
    expect(useTool.getState().trimPath).toBeNull();
    expect(useStore.getState().tool).toBe("sketch.trim");
    expect(rt.ops.getState().revision).toBe(revision);

    // Value (extension, /ship coverage audit): protects=a Trim drag let go while an edit is in flight is dropped, not
    // trimmed on the stale sketch on screen, and the drag ends; fails_when=the busy gate on the release goes, or the
    // drag survives it; why_new=the busy gate is tested for clicks only; seam=none; no_claim=a real in-flight edit (busy
    // is set by hand).
    const end = pressAndMove([[5, 8], [15, 7]]);
    expect(useTool.getState().trimRemoved).toHaveLength(1);
    useStore.setState({ busy: true });
    await toolClick(end.x, end.y, true);
    useStore.setState({ busy: false });
    expect(useTool.getState().trimPath).toBeNull();
    expect(rt.ops.getState().revision).toBe(revision);
  });

  // Value: protects=a Trim drag the browser cancels (the viewport's pointercancel) is dropped, whether its path crossed
  // pieces or not, so a later plain click trims only what it lands on; fails_when=the cancel leaves trimPath set and the
  // next click commits the stale path as sketch.trim.path; why_new=/ship review found the cancel kept the path;
  // seam=none; no_claim=the browser event itself (the viewport handler calls trimDragCancel, not exercised here).
  it("drops a Trim drag the browser cancels, crossed or not, so the next click trims only what it lands on", async () => {
    const rt = await ladder();
    const revision = rt.ops.getState().revision;
    for (const path of [[[5, 8], [15, 7]], [[1, 3], [8, 7]]] as [number, number][][]) {
      pressAndMove(path);
      expect(useTool.getState().trimPath).not.toBeNull();
      trimDragCancel();
      expect(useTool.getState().trimPath).toBeNull();
      expect(useTool.getState().trimRemoved).toEqual([]);
      // A click away from every curve trims nothing; with the stale path kept it committed sketch.trim.path.
      const empty = projector(activeSketch()!)([1, 3])!;
      toolPress(empty.x, empty.y);
      toolMove(empty.x, empty.y, { ctrl: false, alt: false, shift: false });
      await toolClick(empty.x, empty.y, false);
      expect(rt.ops.getState().revision).toBe(revision);
    }
  });

  // Value: protects=a Trim drag longer than sketch.trim.path takes stops adding points at MAX_PATH_POINTS, and the op
  // takes exactly that many, so letting go of a long drag still trims; fails_when=the drag's cap goes or the op's bound
  // drops below it (the release is refused as BadParams and nothing is trimmed); why_new=the hostile-path test checks
  // 2001 points refused, not the drag's cap nor 2000 accepted; seam=none; no_claim=drag speed on a real pointer.
  it("caps a long Trim drag at the points sketch.trim.path takes, and still trims it", async () => {
    const rt = await ladder();
    const revision = rt.ops.getState().revision;
    // Across the vertical line's middle piece, out to empty space right of the ladder, then back and forth there.
    const end = pressAndMove([[5, 8], [15, 8], [30, 8]]);
    const a = projector(activeSketch()!)([30, 8])!;
    for (let i = 0; i < MAX_PATH_POINTS + 100; i++) trimDragTo(a.x + (i % 2 ? 0 : 6), a.y);
    expect(useTool.getState().trimPath).toHaveLength(MAX_PATH_POINTS);
    expect(useTool.getState().trimRemoved).toHaveLength(1);
    // The cap is said, so a drag that stops lighting pieces up is not a silent mystery.
    expect(useStore.getState().status).toMatchObject({ error: true, text: expect.stringContaining(`at most ${MAX_PATH_POINTS} points`) });
    await toolClick(end.x, end.y, true);
    expect(rt.ops.getState().revision).toBe(revision + 1);
    expect(rt.ops.foldedSteps().at(-1)).toMatchObject({ command: "sketch.trim.path" });
    expect(activeSketch()!.curves).toHaveLength(4);
  });

  // Value: protects=the release point ends a Trim drag's path, so a flick across a piece under TRIM_STEP_PX before
  // letting go still trims it along the path; fails_when=the path stops at its last 4 px step and the release becomes a
  // click (or nothing); why_new=/code-review (upstream drops the release point too); seam=none; no_claim=real pointer
  // events (the viewport routes moves to trimDragTo).
  it("runs a Trim drag's path on to where it is let go", async () => {
    const rt = await ladder();
    const revision = rt.ops.getState().revision;
    const scr = (q: [number, number]) => projector(activeSketch()!)(q)!;
    const from = scr([5, 3]), cut = scr([10, 3]);
    toolPress(from.x, from.y);
    trimDragTo(cut.x - 2, cut.y); // the last step stops 2 px short of the middle piece
    expect(useTool.getState().trimPath).toHaveLength(2);
    expect(useTool.getState().trimRemoved).toEqual([]);
    trimDragTo(cut.x + 1, cut.y); // 3 px on, past it: under TRIM_STEP_PX, so no new point
    expect(useTool.getState().trimPath).toHaveLength(2);
    await toolClick(cut.x + 1, cut.y, true);
    expect(rt.ops.getState().revision).toBe(revision + 1);
    expect(rt.ops.foldedSteps().at(-1)).toMatchObject({ command: "sketch.trim.path" });
    expect(activeSketch()!.curves).toHaveLength(4); // the middle piece is gone
  });

  // Value: protects=a Trim drag whose dry run throws still sends its path to sketch.trim.path on release, which trims
  // what it crosses on the real sketch; fails_when=a failed dry run reads as "crossed nothing" and the release becomes a
  // click (or nothing); why_new=/code-review; seam=the shown sketch (a curve on a point it does not list stands in for
  // any state the copy cannot trim); no_claim=which states make the dry run throw.
  it("leaves a Trim drag whose dry run throws to sketch.trim.path", async () => {
    const rt = await ladder();
    const revision = rt.ops.getState().revision;
    const snap = useStore.getState().snapshot!;
    const id = snap.state.activeSketch;
    const broken = { id: "lx", type: "line", start: "nowhere", end: "nowhere.else", construction: false } as unknown as SketchView["curves"][number];
    useStore.setState({ snapshot: { ...snap, sketches: snap.sketches.map((k) => (k.stepId === id ? { ...k, curves: [...k.curves, broken] } : k)) } });
    const end = pressAndMove([[5, 8], [15, 7]]);
    expect(useTool.getState().trimRemoved).toEqual([]); // the dry run threw: nothing lights up
    await toolClick(end.x, end.y, true);
    expect(rt.ops.getState().revision).toBe(revision + 1);
    expect(rt.ops.foldedSteps().at(-1)).toMatchObject({ command: "sketch.trim.path" });
    expect(activeSketch()!.curves).toHaveLength(4);
  });

  // Upstream f7d66d2b5 (#7410): the Break tool snaps a click on a corner to the point there, so the click separates.
  it("separates a corner's curves with a Break click near the corner", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 0], [20, 10]] } }, "a chain");
    startTool("sketch.break");
    const near = projector(activeSketch()!)([20, 0.3])!; // a few pixels off the corner, on l2
    toolMove(near.x, near.y, { ctrl: false, alt: false, shift: false });
    expect(useTool.getState().hoverHit).toMatchObject({ kind: "curve", id: "l2" });
    await toolClick(near.x, near.y, false);
    const sk = activeSketch()!;
    const l1 = sk.curves.find((c) => c.id === "l1") as { end: string }, l2 = sk.curves.find((c) => c.id === "l2") as { start: string };
    expect(l2.start).not.toBe(l1.end);
    expectClose(sk.points.find((p) => p.id === l2.start)!.pos, [20, 0], 1e-9);
    expect(sk.curves).toHaveLength(2);
  });

  // Value: protects=Extend's pair chord (sketch_tools.rs EXTEND_PAIR): a Shift-click remembers the first curve and where
  // it was clicked, a second Shift-click on another curve sends the two-curve form with one point per curve, and a plain
  // click extends one curve; fails_when=the first Shift-click runs a one-curve extend, the pair loses its points, or a
  // pending pick survives a plain click; why_new=the two-curve form is new; seam=an in-process runtime; no_claim=the
  // hover preview's drawing (extendPreview is tested in sketch-modify.test.ts).
  it("extends two curves to where they meet with Shift, and one with a plain click", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [8, 0]], connect: false, infer: false } }, "a");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[12, 6], [12, 2]], connect: false, infer: false } }, "b");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[30, -5], [30, 5]], connect: false, infer: false } }, "a wall");
    startTool("sketch.extend");
    const sk = activeSketch()!;
    const shift = { ctrl: false, alt: false, shift: true };
    const onA = projector(sk)([7, 0])!, onB = projector(sk)([12, 3])!;
    toolMove(onA.x, onA.y, shift);
    await toolClick(onA.x, onA.y, false, { shift: true });
    expect(useTool.getState().picks).toEqual(["l1"]);
    // A second Shift-click on the same curve says why nothing happens (it starts no pair).
    await toolClick(onA.x, onA.y, false, { shift: true });
    expect(useStore.getState().status).toMatchObject({ error: true, text: "Extend: Shift-click a different curve" });
    expect(useTool.getState().picks).toEqual(["l1"]);
    expect(activeSketch()!.curves.find((c) => c.id === "l1")).toBeDefined();
    const end = (id: string) => activeSketch()!.points.find((p) => p.id === (activeSketch()!.curves.find((c) => c.id === id) as { end: string }).end)!.pos;
    expect(end("l1")).toEqual([8, 0]); // nothing ran yet
    toolMove(onB.x, onB.y, shift);
    await toolClick(onB.x, onB.y, false, { shift: true });
    expect(end("l1")[0]).toBeCloseTo(12, 6);
    expect(end("l2")[1]).toBeCloseTo(0, 6);
    expect(useTool.getState().picks).toEqual([]);

    // A plain click on a line extends it alone, to the wall, and drops a pending Shift pick (added by the /ship coverage
    // audit: the pick above was already spent, so a stale one surviving a plain click went unchecked). A second
    // Shift-click on the picked curve itself is no pair.
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[20, 3], [24, 3]], connect: false, infer: false } }, "c");
    const onWall = projector(activeSketch()!)([30, -3])!;
    toolMove(onWall.x, onWall.y, shift);
    await toolClick(onWall.x, onWall.y, false, { shift: true });
    await toolClick(onWall.x, onWall.y, false, { shift: true });
    expect(useTool.getState().picks).toEqual(["l3"]);
    const onC = projector(activeSketch()!)([23, 3])!;
    toolMove(onC.x, onC.y, { ctrl: false, alt: false, shift: false });
    await toolClick(onC.x, onC.y, false);
    expect(end("l4")[0]).toBeCloseTo(30, 6);
    expect(end("l3")).toEqual([30, 5]); // the wall was never extended
    expect(useTool.getState().picks).toEqual([]);
    expect(useStore.getState().tool).toBe("sketch.extend");
  });
});

describe("the corner tools and the rounded rectangle", () => {
  // Value: protects=Fillet and the chamfers pick a corner point, then show their value boxes beside it, and Enter sends
  // the corner with the typed values; the rounded rectangle sends a typed radius as its own parameter, never as a
  // dimension role (the core refuses one); fails_when=a corner tool runs on the click with no value, sends the box text
  // unparsed, or the rounded radius goes to sketch.draw.dimensioned; why_new=the tools are new; seam=an in-process
  // runtime; no_claim=the boxes' screen placement.
  it("fillets a picked corner with the typed radius, and draws a rounded rectangle", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [30, 20] } }, "a plate");
    startTool("sketch.fillet");
    const corner = screenOf("p3");
    await toolClick(corner.x, corner.y, false);
    expect(useTool.getState().boxes.map((b) => [b.label, b.text])).toEqual([["Radius", "2"]]);
    setBox(0, "4");
    await enterBoxes();
    const arc = activeSketch()!.curves.find((c) => c.type === "arc");
    expect(arc).toBeDefined();
    expect(activeSketch()!.constraints.find((c) => c.kind.kind === "radius")!.kind).toMatchObject({ value: 4 });
    expect(useTool.getState().pts).toEqual([]);
    startTool("sketch.chamfer.distance_angle");
    const other = screenOf("p1");
    await toolClick(other.x, other.y, false);
    expect(useTool.getState().boxes.map((b) => b.label)).toEqual(["Distance", "Angle"]);
    await enterBoxes(); // the defaults: 2 mm at 45°
    expect(activeSketch()!.curves.filter((c) => c.type === "line")).toHaveLength(5);

    startTool("sketch.rectangle.rounded");
    await place({ pos: [50, 0] });
    expect(useTool.getState().boxes.map((b) => [b.label, b.kind])).toEqual([["Radius", "param"]]);
    setBox(0, "3");
    const real = useStore.getState().mutate;
    const calls: OpCall[] = [];
    useStore.setState({ mutate: (call, intent) => (calls.push(call), real(call, intent)) });
    try {
      await place({ pos: [80, 20] });
    } finally {
      useStore.setState({ mutate: real });
    }
    expect(calls[0]).toMatchObject({ command: "sketch.rectangle.rounded", params: { p0: [50, 0], p1: [80, 20], radius: 3 } });
    expect(roundedOutline([0, 0], [10, 10], 5)).toBeNull();
    expect(roundedOutline([0, 0], [10, 10], 2)!.length).toBeGreaterThan(8);
  });
});

describe("Mirror in the app", () => {
  // Value: protects=Mirror sends the selection with the line clicked, and refuses with a message when nothing is
  // selected; fails_when=the tool sends the line among the entities, or an empty selection; why_new=the tool is new;
  // seam=an in-process runtime; no_claim=selecting by box. (Move is a dialog now: tests/ui-sketch-move.test.ts.)
  it("mirrors the selection about the clicked line", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, -10], [0, 10]] } }, "a mirror line");
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [8, 6], radius: 2 } }, "a hole");
    startTool("sketch.mirror");
    useStore.getState().select(null);
    const line = projector(activeSketch()!)([0, 3])!;
    await toolClick(line.x, line.y, false);
    expect(activeSketch()!.curves).toHaveLength(2); // nothing selected: refused with a message
    useStore.getState().select({ kind: "skcurve", id: "c1" } as never);
    await toolClick(line.x, line.y, false);
    expect(activeSketch()!.curves).toHaveLength(3);
    expect(activeSketch()!.constraints.some((c) => c.kind.kind === "symmetric")).toBe(true);
  });
});

describe("Edit Sketch in the app", () => {
  // Value: protects=double-clicking a finished sketch (browser row, timeline item, Enter) opens it with sketch.edit, the
  // body built on it rebuilds when it is finished, and Edit Sketch from the command model opens the selected sketch;
  // fails_when=Edit Feature on a sketch still says "not ported", sends an amend, or opens the wrong sketch; why_new=Edit
  // Sketch is new; seam=an in-process runtime; no_claim=the timeline's rendering.
  it("opens a finished sketch from Edit Feature, and rebuilds the body at Finish", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "a plate");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 10 } }, "10 mm");
    const sketch = useStore.getState().snapshot!.sketches[0]!.stepId;
    await editFeature(sketch);
    expect(useStore.getState().snapshot!.state.activeSketch).toBe(sketch);
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [20, 15], radius: 5 } }, "a hole");
    await finishSketch();
    expect(useStore.getState().snapshot!.state.activeSketch).toBeNull();
    expect(useStore.getState().snapshot!.state.bodies[0]!.measures.volume_mm3).toBeCloseTo(12000 - Math.PI * 250, 4);
    useStore.getState().select({ kind: "sketch", step: sketch });
    await start("sketch.edit");
    expect(useStore.getState().snapshot!.state.activeSketch).toBe(sketch);
    expect(IMPLEMENTED.has("sketch.edit")).toBe(true);
  });

  // Value: protects=Edit Sketch with a feature selected opens the sketch that feature was built from, and refuses a
  // feature built from no sketch rather than opening another; fails_when=a selected extrude falls back to the last
  // sketch; why_new=/code-review found the fallback; seam=an in-process runtime; no_claim=fillets traced to their
  // extrude's sketch.
  it("opens the sketch a selected extrude was built from, not the last sketch", async () => {
    await connected();
    const first = await mutated({ op: "sketch.create", params: { plane: "XY" } }, "Sketch1");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "a plate");
    await finishSketch();
    const e = await mutated({ op: "solid.extrude", params: { distance: 10 } }, "Extrude1");
    await mutated({ op: "sketch.create", params: { plane: "XZ" } }, "Sketch2");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [10, 0]] } }, "a line");
    await finishSketch();
    useStore.getState().select({ kind: "feature", step: e.feature });
    await start("sketch.edit");
    expect(useStore.getState().snapshot!.state.activeSketch).toBe(first.feature);
    await finishSketch();
    const f = await mutated({ op: "solid.fillet", params: { edges: [{ step: e.feature, role: "side:l1|side:l2" }], radius: 1 } }, "a corner");
    useStore.getState().select({ kind: "feature", step: f.feature });
    await start("sketch.edit");
    expect(useStore.getState().snapshot!.state.activeSketch).toBeNull();
    expect(useStore.getState().messages.at(-1)).toMatchObject({ error: true });
    expect(useStore.getState().messages.at(-1)!.text).toContain("not built from a sketch");
  });
});

describe("the Extrude dialog sends the default as the default", () => {
  // Value: protects=a selection equal to the default regions goes without profiles (a new extrude) or with profiles: null
  // (Edit Extrude), so the step records the rule and a plate with a hole keeps its body through Edit Sketch; fails_when=
  // the dialog sends {curves} picks for the default again (the extrude then fails "no profile is bounded by exactly …"
  // once the outline is rounded); why_new=/ship p2 red team found the app path never reached the "nested" rule;
  // seam=none; no_claim=the dialog's rendering.
  it("keeps a plate with a hole through Edit Extrude and Edit Sketch", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "a plate");
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [20, 15], radius: 5 } }, "a hole");
    await finishSketch();
    await start("solid.extrude");
    const d = useStore.getState().dialog as Extract<Dialog, { kind: "extrude" }>;
    expect(d.defaults).toEqual([{ curves: ["l1", "l2", "l3", "l4"] }]);
    const call = extrudeCall({ ...d, profiles: [{ curves: ["l4", "l3", "l2", "l1"] }] }) as { op: string; params: Record<string, unknown> };
    expect(call.params["profiles"]).toBeUndefined(); // the plate region, picked by hand, is the default
    expect((extrudeCall({ ...d, profiles: [{ curves: ["c1"] }] }) as { params: Record<string, unknown> }).params["profiles"]).toEqual([{ curves: ["c1"] }]);
    const made = await mutated(call as OpCall, "the plate");
    useStore.getState().openDialog(null);
    await editFeature(made.feature);
    const e = useStore.getState().dialog as Extract<Dialog, { kind: "extrude" }>;
    expect(e.profiles).toEqual([{ curves: ["l1", "l2", "l3", "l4"] }]); // the recorded "nested" rule: the hole is not selected
    const amend = extrudeCall({ ...e, distance: "12 mm" }) as { op: string; params: Record<string, unknown> };
    expect(amend.params["profiles"]).toBeNull();
    await mutated(amend as OpCall, "thicker");
    useStore.getState().openDialog(null);
    const sketch = useStore.getState().snapshot!.sketches[0]!.stepId;
    await editFeature(sketch);
    await mutated({ op: "sketch.edit", command: "sketch.fillet", params: { point: "p3", radius: 4 } }, "round a corner");
    await finishSketch();
    const st = useStore.getState().snapshot!.state;
    expect(st.steps.find((s) => s.command === "solid.extrude")!.status).toBe("ok");
    expect(st.bodies[0]!.measures.volume_mm3).toBeCloseTo((1200 - (1 - Math.PI / 4) * 16 - Math.PI * 25) * 12, 4);
  });
});

describe("Edit Feature keeps whole-sketch and whole-body selections", () => {
  // Value: protects=TODOS "Edit Feature keeps whole-body and whole-sketch selections": Edit Extrude of an extrude made
  // with profiles: "all" sends "all" back while its selection is left alone (edits of the Distance, Direction and Reverse
  // fields included), so a distance edit keeps it following the sketch (a region drawn later is extruded too, as
  // upstream's unchanged_all_profiles_includes_profiles_added_after_edit), and never the default; a pick or a clear makes
  // the selection explicit (upstream profile_selection_changed); fails_when=the dialog sends today's regions as {curves}
  // picks (the later region is left out) or the default ("nested"), or patchDialog drops "all" on a field edit that is
  // not a pick; why_new=/ship Codex outside review found the conversion, the "all" half from the 2026-10-22 Red Team
  // (D3 item 9), the field edits from the /ship coverage audit; seam=an in-process runtime; no_claim=the dialog's rendering.
  it("sends an 'all' extrude back as 'all' after a distance edit, and picks once the selection changes", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "a plate");
    await finishSketch();
    const made = await mutated({ op: "solid.extrude", params: { distance: 10, profiles: "all" } }, "every profile");
    await editFeature(made.feature);
    const e = useStore.getState().dialog as Extract<Dialog, { kind: "extrude" }>;
    expect(e.defaults).toBeUndefined();
    expect(e.profiles).toEqual([{ curves: ["l1", "l2", "l3", "l4"] }]); // every region lit
    // The fields as the dialog edits them: a direction tried and put back, then the distance typed.
    useStore.getState().patchDialog({ direction: "symmetric" });
    useStore.getState().patchDialog({ direction: "one", reverse: false });
    useStore.getState().patchDialog({ distance: "12 mm" });
    expect((useStore.getState().dialog as Extract<Dialog, { kind: "extrude" }>).all).toBe(true);
    const amend = extrudeCall(useStore.getState().dialog as Extract<Dialog, { kind: "extrude" }>) as { op: string; params: Record<string, unknown> };
    expect(amend.params["profiles"]).toBe("all");
    await mutated(amend as OpCall, "thicker, from the dialog");
    useStore.getState().openDialog(null);
    // A region drawn after the edit is extruded too: the step still takes every profile.
    const sketch = useStore.getState().snapshot!.sketches[0]!.stepId;
    await editFeature(sketch);
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [100, 0], p1: [110, 10] } }, "a second plate");
    await finishSketch();
    const body = useStore.getState().snapshot!.state.bodies[0]!.measures;
    expect(body.volume_mm3).toBeCloseTo((40 * 30 + 10 * 10) * 12, 6);
    // Taking a region out and putting it back is a change: the selection goes as picks from then on.
    await editFeature(made.feature);
    const s = useStore.getState();
    const d = s.dialog as Extract<Dialog, { kind: "extrude" }>;
    expect(d.profiles).toHaveLength(2);
    s.patchDialog({ profiles: d.profiles.slice(1) });
    s.patchDialog({ profiles: d.profiles });
    const picked = extrudeCall(useStore.getState().dialog as Extract<Dialog, { kind: "extrude" }>) as { params: Record<string, unknown> };
    expect(picked.params["profiles"]).toEqual(d.profiles);
    useStore.getState().openDialog(null);
  });

  // Value: protects=Edit Fillet of an {all: <step>} fillet opens as "All edges" and sends {all} back while the selection
  // is left alone (typing the Radius field included), so its radius can be changed in the dialog and it keeps rounding
  // the edges an earlier fillet made, and a radius that is not a positive length is refused before {all} is sent;
  // Clear makes the selection explicit; fails_when=the dialog opens with no edges and OK asks to select edges first, or
  // lists the extrude's edges (a list {all} does not mean: it misses an earlier fillet's edges and names one that fillet
  // took away), or sends a list although none was changed, or patchDialog drops all on a radius edit, or filletCall sends
  // {all} with an unparsed radius; why_new=2026-10-22 Red Team (D3 item 9) and the 2026-11-22 code review, the radius
  // field and refusal from the /ship coverage audit; seam=an in-process runtime; no_claim=the chip's drawing.
  it("edits an {all} fillet's radius and keeps it rounding every edge", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "a plate");
    await finishSketch();
    const e = await mutated({ op: "solid.extrude", params: { distance: 10, name: "X" } }, "a box");
    await mutated({ op: "solid.fillet", params: { edges: [{ step: e.feature, role: "side:l1|side:l2" }], radius: 3 } }, "one corner first");
    const f = await mutated({ op: "solid.fillet", params: { edges: { all: e.feature }, radius: 1 } }, "round every edge");
    const before = useStore.getState().snapshot!.state.bodies[0]!.measures.volume_mm3!;
    await editFeature(f.feature);
    const fd = useStore.getState().dialog as Extract<Dialog, { kind: "fillet" }>;
    expect(fd).toMatchObject({ edges: [], all: e.feature, editing: f.feature });
    expect(filletCall({ ...fd, radius: "0" })).toMatch(/^Radius must be a positive length/);
    useStore.getState().patchDialog({ radius: "0.5 mm" }); // typed into the Radius field
    const amend = filletCall(useStore.getState().dialog as Extract<Dialog, { kind: "fillet" }>);
    expect(amend).toEqual({ op: "amend", stepId: f.feature, params: { edges: { all: e.feature }, radius: 0.5 } });
    await mutated(amend as OpCall, "less round, from the dialog");
    const after = useStore.getState().snapshot!;
    expect(after.steps.find((x) => x.stepId === f.feature)!.params["edges"]).toEqual({ all: e.feature });
    expect(after.state.steps.find((x) => x.stepId === f.feature)!.status).toBe("ok");
    expect(after.state.bodies[0]!.measures.volume_mm3).toBeGreaterThan(before); // a smaller radius takes less away
    // Clear makes the selection explicit: OK then asks for edges.
    await editFeature(f.feature);
    useStore.getState().patchDialog({ edges: [] });
    const cleared = useStore.getState().dialog as Extract<Dialog, { kind: "fillet" }>;
    expect(cleared.all).toBeUndefined();
    expect(filletCall(cleared)).toBe("select edges first");
    useStore.getState().openDialog(null);
  });

  // Value: protects=Edit Extrude of an "all" step whose sketch has no closed region right now still sends a distance edit
  // back as "all"; fails_when=extrudeCall asks for a profile before it reads the dialog's all flag; why_new=the 2026-11-22
  // code review; seam=extrudeCall; no_claim=how the sketch lost its regions.
  it("sends an \"all\" extrude's distance edit while its sketch lists no regions", () => {
    const d: Extract<Dialog, { kind: "extrude" }> = { kind: "extrude", sketch: "s1", profiles: [], distance: "12 mm", direction: "one", reverse: false, editing: "e1", all: true };
    expect(extrudeCall(d)).toEqual({ op: "amend", stepId: "e1", params: { distance: 12, extent: null, direction: null, profiles: "all" } });
    const { all: _all, ...explicit } = d;
    expect(extrudeCall(explicit)).toMatch(/^select a profile/);
  });
});

describe("the Extrude dialog on regions that share their curves", () => {
  // Value: protects=both halves of a disc cut by a line are picked by a point (sketch view `pick`): the dialog's defaults
  // are those points and a hand selection of both goes as the default; Edit Extrude of a step picked by a point lights
  // the region holding it (its own pick) and OK rebuilds that half; a point naming no region is kept as sent;
  // fails_when=Edit Extrude drops point picks (OK then says "select a profile"), keeps the raw point (no region lights),
  // or sameRegions compares curves only; why_new=point picks are new (profiles.rs port); seam=none; no_claim=the viewport.
  it("edits a half disc picked by a point and sends both halves as the default", async () => {
    await connected();
    const sketch = (await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch")).feature;
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [0, 0], radius: 10 } }, "a disc");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[-15, 0], [15, 0]] } }, "across it");
    await finishSketch();
    await start("solid.extrude");
    const d = useStore.getState().dialog as Extract<Dialog, { kind: "extrude" }>;
    expect(d.profiles).toEqual([]); // two regions: none until picked
    expect(d.defaults).toHaveLength(2);
    expect(d.defaults!.every((p) => "point" in p)).toBe(true);
    const both = extrudeCall({ ...d, profiles: [...d.defaults!].reverse() }) as { params: Record<string, unknown> };
    expect(both.params["profiles"]).toBeUndefined();
    useStore.getState().openDialog(null);

    const regions = useStore.getState().snapshot!.sketches.find((k) => k.stepId === sketch)!.profiles;
    const upper = regions.find((r) => r.outer.every((q) => q[1] >= -1e-9))!;
    const made = await mutated({ op: "solid.extrude", params: { sketch, distance: 5, profiles: [{ point: [0, 5] }], name: "Upper" } }, "the upper half");
    await editFeature(made.feature);
    const e = useStore.getState().dialog as Extract<Dialog, { kind: "extrude" }>;
    expect(e.profiles).toEqual([upper.pick]);
    await mutated(extrudeCall({ ...e, distance: "12 mm" }) as OpCall, "thicker, from the dialog");
    const body = useStore.getState().snapshot!.state.bodies.find((x) => x.name === "Upper")!.measures;
    expect(body.volume_mm3).toBeCloseTo(50 * Math.PI * 12, 6);
    expect(body.bbox.min[1]).toBeCloseTo(0, 9);
    useStore.getState().openDialog(null);

    const miss = await mutated({ op: "solid.extrude", params: { sketch, distance: 5, profiles: [{ point: [0, 20] }], name: "Miss" } }, "outside the disc");
    await editFeature(miss.feature);
    expect((useStore.getState().dialog as Extract<Dialog, { kind: "extrude" }>).profiles).toEqual([{ point: [0, 20] }]);
    useStore.getState().openDialog(null);
  });
});

describe("construction replay in the app", () => {
  // Value: protects=the three paces (docs/plans/2026-11-18-construction-replay.md "Pacing"): recorded time against the
  // recording's own clock with idle gaps capped and a clock set back counted as no gap, so a slow rebuild delays one step
  // and is not added to the next; even spacing from the last drawing; fast with no wait; fails_when=recorded time measures
  // from the last step (delays add up), a long pause plays in full, or even spacing counts from the start;
  // why_new=the player is new; seam=src/ui/pacing.ts; no_claim=frame timing in a browser.
  it("paces steps in recorded time, evenly or as fast as possible", async () => {
    const { recordedClock, waitBefore, DEFAULT_PACE } = await import("../src/ui/pacing.js");
    const ats = ["2026-11-18T10:00:00.000Z", "2026-11-18T10:00:00.500Z", "2026-11-18T10:05:00.000Z", "2026-11-18T10:04:59.000Z", "bad", "2026-11-18T10:05:01.000Z"];
    const clock = recordedClock(ats, 2000);
    expect(clock).toEqual([0, 500, 2500, 2500, 2500, 2500]);
    const rec = { ...DEFAULT_PACE, mode: "recorded" as const, speed: 2 };
    // Started at t=1000 from entry 0: entry 1 is due at 1250, entry 2 at 2250, whenever the one before was drawn.
    expect(waitBefore(rec, clock, 1, 0, 1000, 1000, 1000)).toBe(250);
    expect(waitBefore(rec, clock, 2, 0, 1000, 1900, 1900)).toBe(350);
    expect(waitBefore(rec, clock, 2, 0, 1000, 2600, 2600)).toBe(0); // a slow step: late, not later still
    expect(waitBefore(rec, clock, 2, 1, 1000, 1000, 1000)).toBe(1000); // started from entry 1
    const even = { ...DEFAULT_PACE, mode: "even" as const, intervalMs: 500 };
    expect(waitBefore(even, clock, 3, 0, 0, 2000, 2100)).toBe(400);
    expect(waitBefore({ ...DEFAULT_PACE, mode: "fast" }, clock, 3, 0, 0, 0, 0)).toBe(0);
  });

  // Value: protects=a replay is view-only (decision 3): every way the UI changes the construction is refused (mutate,
  // preview, dry run, every command but Measure, an edit dialog, Open, New), while selection, the camera and Measure on
  // the prefix shown work; the worker refuses a mutation too; stepping there and back gives the same snapshot; the
  // histories switch keeping the place; play reaches the end; Esc ends the replay and the design is as it was;
  // fails_when=any entry point reaches the runtime during a replay, Measure reads the open design, or ending loses the
  // design; why_new=the player is new; seam=the store, src/ui/replay.ts and the key listener over an in-process runtime;
  // no_claim=the bar's rendering and the browser's frames.
  it("locks the design while it replays, and steps, plays and ends", async () => {
    const rt = await connected();
    useStore.setState({ doc: UNTITLED });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the plate");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 5 } }, "plate thickness");
    await mutated({ op: "solid.fillet", params: { edges: { all: useStore.getState().snapshot!.steps.at(-1)!.stepId }, radius: 1 } }, "round it");
    await mutated({ op: "undo" }, "no, not rounded");
    const before = useStore.getState().snapshot!;
    const { play, seek, setHistory, setPace, step, startReplay } = await import("../src/ui/replay.js");
    expect(await startReplay()).toBe(true);
    let s = useStore.getState();
    expect([s.replay!.at, s.replay!.histories.everything.length, s.replay!.histories.path.length, s.snapshot!.state.steps.length]).toEqual([0, 6, 4, 0]);
    // Locked: the store, the commands, the dialogs, the worker.
    const r = await s.mutate({ op: "undo" }, "undo");
    expect(r.ok ? null : r.error.code).toBe("Disabled");
    expect(await s.dryRun({ op: "undo" })).toBeNull();
    for (const id of ["sketch.create", "solid.extrude", "edit.undo", "edit.redo", "sketch.line"]) expect(disabledReason(id)).toMatch(/a replay is running/);
    s.openDialog({ kind: "fillet", edges: [], radius: "1 mm" });
    expect(useStore.getState().dialog).toBeNull();
    expect(rt.handle({ kind: "mutate", mutation: { call: { op: "undo" }, intent: "x", expectedRevision: 6 } })).toMatchObject({ kind: "mutated", ok: false, error: { code: "Disabled" } });
    const { newDesign, openDesign } = await import("../src/ui/file.js");
    expect([await newDesign(), await openDesign()]).toEqual([false, false]);
    // Stepping: the body arrives with the extrude, and stepping back and forth shows the same design.
    await step(4);
    await seek(4);
    s = useStore.getState();
    expect([s.replay!.at, s.snapshot!.bodies.map((b) => b.name)]).toEqual([4, ["Body1"]]);
    const at4 = s.snapshot!.state;
    await seek(5);
    expect(useStore.getState().snapshot!.state.bodies[0]!.measures.edges).toBeGreaterThan(at4.bodies[0]!.measures.edges); // the fillet
    await step(-1);
    expect(useStore.getState().snapshot!.state).toEqual(at4);
    // Free: selection and Measure, on the prefix shown.
    useStore.getState().select({ kind: "body", body: "Body1" });
    expect(disabledReason("inspect.measure")).toBeNull();
    await start("inspect.measure");
    expect(useStore.getState().dialog?.kind).toBe("measure");
    expect(rt.handle({ kind: "measure" })).toMatchObject({ kind: "measured", ok: true, bodies: [{ name: "Body1", measures: { volume_mm3: 40 * 30 * 5 } }] });
    useStore.getState().openDialog(null);
    // The path: the undone fillet and its undo are not in it; the place is kept.
    await setHistory("path");
    expect([useStore.getState().replay!.history, useStore.getState().replay!.at]).toEqual(["path", 4]);
    await setHistory("everything");
    expect(useStore.getState().replay!.at).toBe(4);
    // Play to the end as fast as possible: the design as recorded.
    setPace({ mode: "fast" });
    await play();
    s = useStore.getState();
    expect([s.replay!.at, s.replay!.playing, s.snapshot!.state.steps.map((x) => x.status)]).toEqual([6, false, before.state.steps.map((x) => x.status)]);
    // Esc ends it: the open design is back and can change again.
    const g = globalThis as unknown as { addEventListener: unknown; removeEventListener: unknown; innerWidth: number; innerHeight: number };
    const saved = [g.addEventListener, g.removeEventListener];
    const handlers = new Map<string, (e: unknown) => void>();
    g.addEventListener = (type: string, fn: (e: unknown) => void, capture?: boolean) => handlers.set(capture === true ? `${type}:capture` : type, fn);
    g.removeEventListener = () => undefined;
    g.innerWidth ??= 800;
    g.innerHeight ??= 600;
    (await import("../src/ui/keys.js")).installKeys();
    [g.addEventListener, g.removeEventListener] = saved;
    const esc = () => handlers.get("keydown")!({ key: "Escape", repeat: false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, timeStamp: 1, target: { tagName: "DIV" }, preventDefault: () => undefined });
    // Value (extension): protects=Esc with Measure open during a replay closes Measure and leaves the replay running;
    // fails_when=the replay's Esc branch loses its dialog guard (the first Esc ends the replay under an open dialog);
    // why_new=the Esc below runs with no dialog; seam=the key listener; no_claim=the S box's Esc (the same guard).
    await start("inspect.measure");
    esc();
    await useStore.getState().settled();
    expect([useStore.getState().dialog, useStore.getState().replay?.at]).toEqual([null, 6]);
    esc();
    await useStore.getState().settled(); // Esc queues the replay's end at once
    s = useStore.getState();
    expect([s.replay, s.snapshot!.state.revision, s.snapshot!.bodies.length]).toEqual([null, before.state.revision, before.bodies.length]);
    await mutated({ op: "redo" }, "the fillet after all");
    expect(useStore.getState().snapshot!.state.steps.at(-1)!.command).toBe("solid.fillet");
  });

  // Value: protects=Watch Recording replays a file without replacing the open design, and a recording that is refused
  // leaves no replay; fails_when=watching opens the file as the design, or a refused file locks the design;
  // why_new=the player is new; seam=src/ui/file.ts watchRecording with a stand-in FileIO; no_claim=the browser's picker.
  // Value: protects=Watch Recording reads the picked file through FileIO.read (the browser's: a worker) and names a refused
  // file's code; fails_when=watchRecording reads on the page (a large project freezes it) or drops the refusal's reason;
  // why_new=only Open's read went through FileIO.read in a test; seam=none; no_claim=the worker itself.
  it("watches a recording without replacing the open design", async () => {
    const { saveDesign, setFileIO, watchRecording } = await import("../src/ui/file.js");
    const { readDesignFile } = await import("../src/project/container.js");
    const { stopReplay } = await import("../src/ui/replay.js");
    let disk: Uint8Array | null = null;
    let reads = 0;
    setFileIO({
      pick: async () => disk && { name: "plate.nuocad", bytes: disk },
      save: async (name, bytes) => ((disk = bytes), { name, handle: null }),
      confirm: () => true,
      read: async (bytes) => (reads++, readDesignFile(bytes)),
    });
    await connected();
    useStore.setState({ doc: UNTITLED });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the plate");
    expect(await saveDesign()).toBe(true);
    await connected(); // another design open
    useStore.setState({ doc: UNTITLED });
    await mutated({ op: "sketch.create", params: { plane: "XZ" } }, "another sketch");
    expect(await watchRecording()).toBe(true);
    expect([useStore.getState().replay!.source, useStore.getState().replay!.histories.everything.map((e) => e.intent)]).toEqual(["plate.nuocad", ["a sketch", "the plate"]]);
    await stopReplay();
    expect([useStore.getState().replay, useStore.getState().snapshot!.state.revision]).toEqual([null, 1]);
    disk = new TextEncoder().encode('{"kind":"header","schema":99}\n');
    expect(await watchRecording()).toBe(false);
    expect(useStore.getState().replay).toBeNull();
    // A bare log is wrapped as it is, so its schema is refused when the replay begins; a broken zip is refused by the read.
    expect(useStore.getState().status).toMatchObject({ error: true, text: expect.stringContaining("E_LOG_SCHEMA_NEWER") });
    disk = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
    expect(await watchRecording()).toBe(false);
    expect([useStore.getState().replay, useStore.getState().status]).toMatchObject([null, { error: true, text: expect.stringContaining("Watch Recording plate.nuocad: E_PROJECT_ZIP") }]);
    expect(reads).toBe(3);
    setFileIO(null);
  });

  // Value: protects=the player's run counter and the store's show generation: a show overtaken by a later one is not
  // adopted (the bar shows what was asked last), a pause stops a play waiting for its next step where it is, and a pace
  // changed during a play goes on from there at the new pace to the end; fails_when=an older show's answer lands after a
  // newer one (scrubbing shows a stale design), the loop ignores `run` after its wait (a pause keeps stepping), or
  // setPace stops the play instead of resuming it; why_new=the replay test plays only from a standstill to the end;
  // seam=src/ui/replay.ts and the store over an in-process runtime; no_claim=the browser's frame timing (no
  // requestAnimationFrame here).
  it("drops an overtaken show, stops on pause and resumes at a changed pace", async () => {
    const { pause, play, setPace, startReplay, stopReplay } = await import("../src/ui/replay.js");
    await connected();
    useStore.setState({ doc: UNTITLED });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the plate");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 5 } }, "thick");
    expect(await startReplay()).toBe(true);
    const s = useStore.getState();
    const older = s.showReplay(1), newer = s.showReplay(3);
    expect([await older, await newer, useStore.getState().replay!.at]).toEqual([false, true, 3]);
    await s.showReplay(0);
    // gstack-timing-ok: an even pace waits this long before each step; the pause lands inside that wait.
    setPace({ mode: "even", intervalMs: 100, grow: false });
    const stopped = play();
    expect(useStore.getState().replay!.playing).toBe(true);
    pause();
    await stopped;
    expect([useStore.getState().replay!.at, useStore.getState().replay!.playing]).toEqual([0, false]);
    const first = play();
    setPace({ mode: "fast" }); // restarts the play at once at the new pace
    await first;
    await vi.waitFor(() => expect(useStore.getState().replay!.playing).toBe(false), { timeout: 5000 });
    expect([useStore.getState().replay!.at, useStore.getState().snapshot!.bodies.length]).toEqual([4, 1]);
    // Value (extension): protects=the end of the replay overtakes a show still waiting in the queue: it is not adopted
    // and does not count as shown; fails_when=endReplay stops overtaking the shows (the waiting show lands its prefix
    // just before the end and reports it shown); why_new=only a later show overtook one here, and tests/latest.test.ts
    // tests the rule apart from the store; seam=none; no_claim=the frames drawn.
    const late = useStore.getState().showReplay(2);
    await stopReplay();
    expect(await late).toBe(false);
    setPace({ grow: true }); // later tests play with the default growth
  });
});

describe("the session track", () => {
  // Value: protects=a track is refused against another log or past the log's revisions, several sittings merge in
  // revision order, and the state at a revision is the last event of each kind; fails_when=a track from another design
  // moves this one's camera, or a later sitting's events play before an earlier one's; why_new=the track is new (plan
  // step 4); seam=src/ui/track.ts; no_claim=the recorder (below).
  it("belongs to one log and merges its sittings", async () => {
    const { logIdOf, mergeTracks, parseTrack, serializeTrack, stateAt } = await import("../src/ui/track.js");
    const log = '{"kind":"header","schema":1}\n{"index":0,"parent":-1,"revision":1,"entry":{"operationId":"op-a"}}\n{"index":1}\n{"index":2}\n';
    const id = logIdOf(log);
    expect(id).toEqual({ first: "op-a", revision: 3 });
    const cam = (yaw: number) => ({ ...DEFAULT_CAMERA, yaw });
    const one = serializeTrack({ kind: "track", schema: 1, id: "s1", started: "2026-11-18T10:00:00.000Z", log: { first: "op-a", from: 0, to: 1 } }, [
      { rev: 0, t: 0, kind: "camera", camera: cam(0) },
      { rev: 1, t: 5, kind: "tool", tool: "sketch.line" },
    ]);
    const two = serializeTrack({ kind: "track", schema: 1, id: "s2", started: "2026-11-18T11:00:00.000Z", log: { first: "op-a", from: 1, to: 3 } }, [
      { rev: 2, t: 0, kind: "camera", camera: cam(2) },
      { rev: 3, t: 9, kind: "selection", selection: [{ kind: "body", body: "Body1" }] },
    ]);
    expect(parseTrack(one, { first: "op-b", revision: 3 })).toMatchObject({ ok: false, what: expect.stringContaining("another log") });
    expect(parseTrack(two, { first: "op-a", revision: 2 })).toMatchObject({ ok: false, what: expect.stringContaining("spans revisions 1 to 3") });
    const merged = mergeTracks([two, one, "not a track"], id);
    expect(merged.map((e) => [e.rev, e.kind])).toEqual([[0, "camera"], [1, "tool"], [2, "camera"], [3, "selection"]]);
    expect(stateAt(merged, 1).camera?.camera.yaw).toBe(0);
    expect(stateAt(merged, 2)).toMatchObject({ camera: { camera: { yaw: 2 } }, tool: { tool: "sketch.line" } });
    expect(stateAt(merged, 3).selection?.selection).toEqual([{ kind: "body", body: "Body1" }]);
  });

  // Value: protects=the recorder keeps the camera at each commit and where a move stopped, the selection and the tool,
  // keyed by revision, and Save writes it as sessions/<id>.jsonl beside the log; the player puts the recorded camera and
  // selection on the view at each entry shown, a camera the person moves lets go of it, and the toggle takes it again;
  // fails_when=the track is lost on save, keyed to the wrong revision, the player ignores it, or a gesture is overridden
  // by the next step; why_new=plan step 4; seam=the store, src/ui/track.ts, src/ui/file.ts and src/ui/replay.ts over an
  // in-process runtime with a stand-in FileIO; no_claim=the drawn pointer and dialog fields (not built).
  // Value: protects=a canvas resize redraws without stopping a camera glide (it took the recorded view away from a
  // replay that followed it, and cut short the turn onto a sketch); fails_when=the resize observer sets the camera
  // again; why_new=found driving the player in the browser, 2026-11-18; seam=CameraController.refresh; no_claim=the
  // ResizeObserver itself.
  it("keeps a camera glide through a resize", () => {
    const to = { ...DEFAULT_CAMERA, yaw: 1 };
    camera.set(DEFAULT_CAMERA);
    camera.animateTo(to, 0);
    camera.refresh();
    expect(camera.goal()).toBe(to);
    camera.tick(1e9);
    expect(camera.get().yaw).toBeCloseTo(1, 9);
  });

  it("records the view with the design and follows it on replay", async () => {
    const { recorder } = await import("../src/ui/track.js");
    const { saveDesign, setFileIO, watchRecording } = await import("../src/ui/file.js");
    const { setFollow, setPace, seek, stopReplay } = await import("../src/ui/replay.js");
    const { readProject, sessionsOf } = await import("../src/project/container.js");
    let disk: Uint8Array | null = null;
    setFileIO({ pick: async () => disk && { name: "plate.nuocad", bytes: disk }, save: async (name, bytes) => ((disk = bytes), { name, handle: null }), confirm: () => true });
    await connected();
    useStore.setState({ doc: UNTITLED });
    recorder.start();
    // gstack-timing-ok: the recorder keeps a camera once it has been still for 250 ms; that quiet period is the contract.
    const settle = () => new Promise((r) => setTimeout(r, 300));
    const view1 = { ...DEFAULT_CAMERA, yaw: 0.3, distance: 90 };
    camera.set(view1);
    await settle();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the plate");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 5 } }, "plate thickness");
    const view4 = { ...DEFAULT_CAMERA, yaw: 1.2, pitch: 0.2, distance: 120 };
    camera.set(view4);
    await settle();
    useStore.getState().select({ kind: "body", body: "Body1" });
    expect(await saveDesign()).toBe(true);
    recorder.dispose();
    const r = readProject(disk!);
    if (!r.ok) throw new Error(r.error.what);
    const [text] = [...sessionsOf(r.project).values()];
    const events = text!.trim().split("\n").slice(1).map((l) => JSON.parse(l) as { rev: number; kind: string });
    expect(events.filter((e) => e.kind === "camera").map((e) => e.rev)).toEqual([0, 0, 1, 2, 3, 4, 4]);
    expect(events.some((e) => e.kind === "selection" && e.rev === 4)).toBe(true);
    // Watched: the camera follows the recording, entry by entry.
    camera.set(DEFAULT_CAMERA);
    setPace({ mode: "fast" });
    expect(await watchRecording()).toBe(true);
    expect(useStore.getState().replay!.follow).toBe(true);
    expect(camera.goal()).toMatchObject({ yaw: 0.3, distance: 90 });
    await seek(4);
    expect(camera.goal()).toMatchObject({ yaw: 1.2, pitch: 0.2, distance: 120 });
    expect(useStore.getState().selection).toEqual([{ kind: "body", body: "Body1" }]);
    // A gesture lets go; the next step leaves the view where the person put it.
    camera.set({ ...view4, yaw: 2 });
    expect(useStore.getState().replay!.follow).toBe(false);
    await seek(1);
    expect(camera.goal().yaw).toBe(2);
    setFollow(true);
    expect(camera.goal()).toMatchObject({ yaw: 0.3, distance: 90 });
    await stopReplay();
    setFileIO(null);
  });

  // Value: protects=the player shows each revision's recorded display settings (hidden bodies, the origin, the Projected
  // Geometries and Sketch Grid switches, the construction drawing mode, the Sketch Report window), a track older than a field shows its
  // default, a revision before the track's first display event shows the person's own, and the person's own settings
  // come back when the replay ends (also one ended while it begins) without the recorder taking them for a change;
  // fails_when=applyTrack ignores the display event (TODOS "Sketch: what the 2026-11-22 round left": replaying them
  // changed nothing on screen), or the replay's settings stay after it ends; why_new=the display event was recorded but
  // never played; seam=src/ui/replay.ts applyTrack, startReplay, stopReplay; no_claim=the theme and snapping (the
  // viewer's own).
  it("shows the recorded display settings and gives the person's back when it ends", async () => {
    const { recorder } = await import("../src/ui/track.js");
    const { seek, setPace, startReplay, stopReplay } = await import("../src/ui/replay.js");
    const { drawingLineType } = await import("../src/ui/sketch/lineType.js");
    await connected();
    useStore.setState({ doc: UNTITLED });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the plate");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 5 } }, "plate thickness");
    const sketch = useStore.getState().snapshot!.sketches[0]!.stepId;
    // The person's own: the origin hidden, a body hidden that the design does not hold now, nothing else.
    const own = { hiddenBodies: new Set<string>(), hiddenMakers: new Set(["op-elsewhere"]), showOrigin: false, hiddenProjected: new Set<string>(), hiddenGrid: new Set<string>(), sketchReport: null };
    useStore.setState(own);
    recorder.start();
    const recorded = recorder.text("op-first")?.text;
    setPace({ mode: "fast" });
    expect(await startReplay()).toBe(true);
    const d = (rev: number, over: Record<string, unknown>) => ({ rev, t: rev, kind: "display" as const, hidden: [], origin: true, theme: "dark", snap: true, projected: [], construction: false, report: null, grid: [], ...over });
    useStore.getState().setReplayTrack([
      d(0, {}),
      d(2, { origin: false, projected: [sketch], construction: true, report: sketch, grid: [sketch] }),
      d(4, { hidden: ["Body1"] }),
    ], true);
    expect(useStore.getState().showOrigin).toBe(true); // revision 0's
    await seek(2);
    expect(useStore.getState()).toMatchObject({ showOrigin: false, sketchReport: sketch });
    expect([...useStore.getState().hiddenProjected]).toEqual([sketch]);
    expect([...useStore.getState().hiddenGrid]).toEqual([sketch]);
    expect(useStore.getState().snapshot!.state.activeSketch).toBe(sketch);
    expect(drawingLineType()).toBe(1);
    await seek(4);
    expect(useStore.getState()).toMatchObject({ showOrigin: true, sketchReport: null });
    expect([...useStore.getState().hiddenBodies]).toEqual(["Body1"]);
    expect([...useStore.getState().hiddenProjected]).toEqual([]);
    expect([...useStore.getState().hiddenGrid]).toEqual([]);
    // A track older than the newer fields: their defaults.
    useStore.getState().setReplayTrack([d(0, { grid: [sketch] }), { rev: 1, t: 1, kind: "display", hidden: [], origin: false, theme: "dark", snap: true }], true);
    await seek(2);
    expect(useStore.getState()).toMatchObject({ showOrigin: false, sketchReport: null });
    expect([...useStore.getState().hiddenGrid]).toEqual([]);
    expect(drawingLineType()).toBe(0);
    // A revision before the track's first display event shows the person's own settings, not the later recorded ones.
    useStore.getState().setReplayTrack([d(3, { hidden: ["Body1"], report: sketch })], true);
    await seek(4);
    expect([...useStore.getState().hiddenBodies]).toEqual(["Body1"]);
    await seek(1);
    expect(useStore.getState()).toMatchObject({ showOrigin: false, sketchReport: null });
    expect(useStore.getState()).toMatchObject({ hiddenBodies: new Set(), hiddenMakers: new Set(["op-elsewhere"]) });
    await stopReplay();
    expect(useStore.getState()).toMatchObject({ showOrigin: false, sketchReport: null });
    expect(useStore.getState()).toMatchObject({ hiddenBodies: new Set(), hiddenMakers: new Set(["op-elsewhere"]) });
    // Ended (Esc) while it begins: the start gives up, no replay stands, and the next replay still gives the person's back.
    const starting = startReplay();
    await stopReplay();
    expect(await starting).toBe(false);
    expect(useStore.getState().replay).toBeNull();
    expect(await startReplay()).toBe(true);
    useStore.getState().setReplayTrack([d(0, { origin: true, hidden: ["Body1"] })], true);
    await seek(1);
    expect(useStore.getState().showOrigin).toBe(true);
    await stopReplay();
    expect(useStore.getState()).toMatchObject({ showOrigin: false, sketchReport: null });
    expect(useStore.getState()).toMatchObject({ hiddenBodies: new Set(), hiddenMakers: new Set(["op-elsewhere"]) });
    // The recorder kept no display event of the replay or of the settings coming back.
    const displays = (text?: string) => (text ?? "").split("\n").filter((l) => l.includes('"kind":"display"'));
    expect(displays(recorder.text("op-first")?.text)).toEqual(displays(recorded));
    recorder.dispose();
  });
});

describe("the replay's presentation", () => {
  // Value: protects=the pointer's path through a step's recorded picks: it glides from where it was to each click and
  // presses near the end of the glide, traces a drag leaving a trail, and rests on the last pick; fails_when=the glide
  // skips a pick, a drag draws no trail, or the pointer jumps instead of easing; why_new=plan step 4 (a drawn pointer);
  // seam=none; no_claim=drawing it (SVG) and the frame timing.
  it("moves the pointer to each pick and traces a drag", async () => {
    const { GLIDE_MS, TRACE_MS, pointerAt, pointerMoves } = await import("../src/ui/viewport/ReplayOverlay.js");
    const track = [
      { rev: 3, t: 0, kind: "click", at: [10, 0, 0] },
      { rev: 3, t: 5, kind: "drag", path: [[20, 0, 0], [25, 0, 0], [30, 0, 0]] },
      { rev: 4, t: 9, kind: "click", at: [99, 0, 0] },
    ] as const;
    const moves = pointerMoves(track as never, 4);
    expect(moves).toEqual([{ to: [[10, 0, 0]], drag: false }, { to: [[20, 0, 0], [25, 0, 0], [30, 0, 0]], drag: true }]);
    expect(pointerAt([0, 0, 0], moves, GLIDE_MS / 2).at![0]).toBeCloseTo(5, 6); // half way, eased symmetrically
    expect(pointerAt([0, 0, 0], moves, GLIDE_MS * 0.9).pressing).toBe(true);
    const tracing = pointerAt([0, 0, 0], moves, 2 * GLIDE_MS + TRACE_MS / 2);
    expect([tracing.pressing, tracing.trail.length]).toEqual([true, 2]);
    expect(pointerAt([0, 0, 0], moves, Infinity)).toEqual({ at: [30, 0, 0], trail: [], pressing: false, done: true });
    expect(pointerAt(null, moves, 0).at).toEqual([10, 0, 0]); // no earlier position: it appears on the first pick
    expect(pointerAt([0, 0, 0], moves, GLIDE_MS / 4, 2).at![0]).toBeCloseTo(5, 6); // twice as fast
  });

  // Value: protects=at the even pace a step with many picks (an 8-point spline) speeds its glides up so the pointer
  // reaches the last pick before the next step, and a step whose glides fit keeps their pace; fails_when=the glides run
  // at their own pace past the interval (Codex at ship, 2026-12-14: the spline of Constraints and dimensions lost its
  // last clicks); why_new=the pointer test plays one step without a next one; seam=fitSpeed (the overlay passes it to
  // pointerAt); no_claim=the frame loop.
  it("fits a step's glides into the pause before the next step", async () => {
    const { GLIDE_MS, fitSpeed, pointerAt } = await import("../src/ui/viewport/ReplayOverlay.js");
    const spline = Array.from({ length: 8 }, (_, i) => ({ to: [[i * 10, 0, 0] as [number, number, number]], drag: false }));
    const budget = 0.8 * 1500;
    const speed = fitSpeed(spline, budget);
    expect(speed).toBeCloseTo((8 * GLIDE_MS) / budget, 9);
    expect(pointerAt([0, 0, 0], spline, budget, speed)).toMatchObject({ at: [70, 0, 0], done: true });
    expect(fitSpeed(spline.slice(0, 2), budget)).toBe(1);
    expect(fitSpeed(spline, 0)).toBe(1);
  });

  // Value: protects=the recorder keeps a click in model coordinates on the open sketch's plane and a drag as its thinned
  // path, at the revision before the step they make, and the card names the dialog a step was made with and its values;
  // fails_when=a pick lands at the revision after its step (the player would draw it a step late), a drag keeps every
  // move, or the card loses a field; why_new=plan step 4; seam=TrackRecorder.pressAt/moveTo/releaseAt (the viewport's
  // pointer handlers call them); no_claim=the viewport's own event plumbing.
  it("records clicks and drags in model coordinates, and the dialog a step was made with", async () => {
    const { MAX_DRAG_POINTS, TrackRecorder, dialogFields, picksFor, stateAt } = await import("../src/ui/track.js");
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    const rec = new TrackRecorder();
    rec.start();
    camera.set({ ...DEFAULT_CAMERA, ...lookFrom([0, 0, 1]), distance: 60 });
    syncCamera(camera.get());
    rec.pressAt(400, 300);
    rec.releaseAt(400, 300, false);
    rec.pressAt(100, 100);
    for (let i = 0; i < 200; i++) rec.moveTo(100 + i, 100);
    rec.releaseAt(300, 100, true);
    const events = rec.recorded();
    const picks = picksFor(events, 2);
    expect(picks.map((e) => e.kind)).toEqual(["click", "drag"]);
    const click = picks[0] as unknown as { at: number[] };
    expect(click.at[2]).toBeCloseTo(0, 9); // on the sketch plane
    expect(Math.hypot(click.at[0]!, click.at[1]!)).toBeLessThan(1e-6); // the viewport's middle is the origin here
    expect((picks[1] as unknown as { path: unknown[] }).path.length).toBeLessThanOrEqual(MAX_DRAG_POINTS + 1);
    rec.dispose();
    // Value (extension): protects=with no sketch open a click lands on the plane through the camera's target facing the
    // view (the viewport's middle is the target), and presses made while a replay runs are not recorded;
    // fails_when=worldAt's camera-plane fallback goes or faces the wrong way, or pressAt loses its replay guard (a
    // viewer's clicks become picks of the next step); why_new=the clicks above are all on an open sketch, and no press
    // above happens during a replay; seam=TrackRecorder.pressAt/releaseAt; no_claim=an edge-on view (onPlane null).
    await connected();
    const free = new TrackRecorder();
    free.start();
    camera.set({ ...DEFAULT_CAMERA, ...lookFrom([1, -1, 1]), target: [5, -3, 2], distance: 60 });
    syncCamera(camera.get());
    free.pressAt(400, 300);
    free.releaseAt(400, 300, false);
    const freeClick = free.recorded().at(-1) as unknown as { kind: string; at: number[] };
    expect(freeClick.kind).toBe("click");
    freeClick.at.forEach((v, i) => expect(v).toBeCloseTo([5, -3, 2][i]!, 6));
    const { startReplay, stopReplay } = await import("../src/ui/replay.js");
    expect(await startReplay()).toBe(true);
    const count = free.recorded().length;
    free.pressAt(100, 100);
    free.releaseAt(100, 100, false);
    expect(free.recorded().length).toBe(count);
    await stopReplay();
    free.dispose();
    expect(dialogFields({ kind: "extrude", sketch: null, distance: "10 mm", direction: "symmetric", reverse: true, profiles: [{ curves: ["l1"] }] })).toEqual([["Distance", "10 mm"], ["Direction", "Symmetric"], ["Reverse", "yes"], ["Profiles", "1"]]);
    // Edit Extrude of an "all" extrude takes every profile its sketch will have, not today's count (/ship review, 2026-11-23).
    expect(dialogFields({ kind: "extrude", sketch: null, distance: "10 mm", direction: "one", reverse: false, profiles: [{ curves: ["l1"] }], editing: "E1", all: true })).toEqual([["Distance", "10 mm"], ["Direction", "One side"], ["Profiles", "All profiles"]]);
    expect(dialogFields({ kind: "fillet", edges: [], radius: "2 mm" })).toEqual([["Radius", "2 mm"], ["Edges", "none"]]);
    // Edit Fillet of an {all} fillet lists no edges: the card says what its chip says (/ship review, 2026-11-23).
    expect(dialogFields({ kind: "fillet", edges: [], radius: "2 mm", editing: "F1", all: "E1" })).toEqual([["Radius", "2 mm"], ["Edges", "All edges"]]);
    expect(stateAt([{ rev: 1, t: 0, kind: "dialog", dialog: { kind: "measure", items: [] } }], 1).dialog?.dialog?.kind).toBe("measure");
  });

  // Value: protects=a demo watched from its project shows each step's caption and the dialog it was made in, from the
  // track recorded with it, and names the tool out at each point; fails_when=the overlay drops the caption, shows it a
  // step early or late, or the generated track is refused against its log; why_new=feature demos D2 (a caption per step
  // over the viewport); seam=startReplay of a watched project → ReplayOverlay; no_claim=the caption's layout and the
  // pointer's motion (covered above).
  it("shows a demo's caption and dialog card for the step playing", async () => {
    const { readProject, sessionsOf } = await import("../src/project/container.js");
    const { seek, shownRevision, startReplay, stopReplay } = await import("../src/ui/replay.js");
    const { overlayCards } = await import("../src/ui/viewport/ReplayOverlay.js");
    const { outLabel } = await import("../src/ui/shell/ReplayBar.js");
    const { stateAt } = await import("../src/ui/track.js");
    const r = readProject(new Uint8Array(fs.readFileSync(path.resolve(import.meta.dirname, "..", "demos", "sketch-basics.nuocad"))));
    if (!r.ok) throw new Error(r.error.what);
    await connected();
    expect(await startReplay({ text: r.project.log, source: "sketch-basics.nuocad", tracks: [...sessionsOf(r.project).values()], project: r.project })).toBe(true);
    const shown = async (rev: number) => {
      await seek(rev);
      const rp = useStore.getState().replay!;
      return { ...overlayCards(rp.track, shownRevision(rp)), out: outLabel(stateAt(rp.track, shownRevision(rp))) };
    };
    // The bar's "then:" names what was out once the step landed: the tool of the step after it.
    expect(await shown(1)).toMatchObject({ card: { title: "Create Sketch" }, caption: expect.stringContaining("Every part starts with a sketch"), out: commandLabel("sketch.line") });
    expect(await shown(2)).toMatchObject({ card: null, caption: expect.stringContaining("The Line tool draws a chain"), out: commandLabel("sketch.arc.tangent") });
    expect(await shown(11)).toEqual({
      card: { title: "Extrude", fields: [["Distance", "5 mm"], ["Direction", "One side"], ["Profiles", "1"]] },
      caption: expect.stringContaining("Extrude turns the profile into a solid"),
      out: null,
    });
    expect(await shown(0)).toMatchObject({ card: null, caption: null });
    await stopReplay();
  });

  // Value: protects=with no camera recorded, the view turns to what each step made: onto a sketch that opened, else onto
  // the bodies the step made or changed; fails_when=the camera stays put, or turns to bodies that did not change;
  // why_new=plan step 4 ("a camera that turns to each new feature"); seam=the store over an in-process runtime;
  // no_claim=how the turn looks.
  it("turns to each new feature when no camera was recorded", async () => {
    const { newFeature, seek, setPace, stopReplay, startReplay } = await import("../src/ui/replay.js");
    const { recorder } = await import("../src/ui/track.js");
    recorder.dispose();
    await connected();
    useStore.setState({ doc: UNTITLED });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [100, 100], p1: [140, 130] } }, "far away");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 5 } }, "thick");
    setPace({ mode: "fast" });
    expect(await startReplay()).toBe(true);
    expect(useStore.getState().replay!.track).toEqual([]);
    const look = useStore.getState().lookAtSketch;
    await seek(1);
    expect(useStore.getState().lookAtSketch).toBe(look + 1); // the sketch that opened
    await seek(3);
    camera.set({ ...DEFAULT_CAMERA, target: [0, 0, 0] });
    await seek(4);
    expect(camera.goal().target[0]).toBeCloseTo(120, 3); // onto the new body, centred on it
    expect(camera.goal().target[1]).toBeCloseTo(115, 3);
    const snap = useStore.getState().snapshot!;
    expect(newFeature(snap, snap)).toBeNull();
    // The view that turned to a sketch goes back when the sketch ends, unless the person turned it meanwhile. No Viewport
    // is mounted here, so the test does the Look At it would do.
    const { facedSketch } = await import("../src/ui/viewTurns.js");
    const { near } = await import("../src/ui/replay.js");
    const facing = { ...DEFAULT_CAMERA, yaw: 0, pitch: Math.PI / 2 };
    for (const turnedByPerson of [false, true]) {
      await seek(0);
      camera.set(DEFAULT_CAMERA);
      const before = camera.goal();
      await seek(1);
      camera.set(facing);
      facedSketch(snap.sketches[0]!.stepId, camera.goal());
      await seek(2);
      const turned = { ...camera.goal(), pitch: 0.3 };
      if (turnedByPerson) camera.set(turned);
      await seek(3);
      expect([camera.goal().yaw, camera.goal().pitch], String(turnedByPerson)).toEqual(turnedByPerson ? [turned.yaw, turned.pitch] : [before.yaw, before.pitch]);
      if (!turnedByPerson) expect(near(camera.goal(), before)).toBe(true);
    }
    await stopReplay();
  });

  // Value: protects=the player grows an extrude before it lands: the design before it with the extrude previewed, ending
  // at full size, and the step's own snapshot then replaces the preview; a sketch entry does not grow; fails_when=the
  // grow preview is never drawn, outlives the step, or a pause leaves it on screen; why_new=plan step 4 (a feature that
  // grows); seam=the store over an in-process runtime; no_claim=the frame timing between fractions.
  it("grows an extrude through the preview before it lands", async () => {
    const { grow, pause, startReplay, stopReplay } = await import("../src/ui/replay.js");
    await connected();
    useStore.setState({ doc: UNTITLED });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the plate");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 5 } }, "thick");
    expect(await startReplay()).toBe(true);
    await useStore.getState().showReplay(3);
    await grow(2);
    expect(useStore.getState().preview).toBeNull(); // a sketch entry does not grow
    await grow(4);
    const p = useStore.getState().preview!;
    expect([p.snapshot.bodies.length, useStore.getState().snapshot!.bodies.length]).toEqual([1, 0]);
    pause();
    await useStore.getState().settled();
    expect(useStore.getState().preview).toBeNull();
    await grow(4);
    await useStore.getState().showReplay(4);
    expect([useStore.getState().preview, useStore.getState().snapshot!.bodies.length]).toEqual([null, 1]);
    await stopReplay();
  });

  // Value: protects=Export Video plays the replay from the start, records the composed frames and downloads one file
  // named after the design, and says so when the browser cannot record; fails_when=it records before seeking to the
  // start, never stops the recorder, or downloads nothing; why_new=plan step 4 (export as a video); seam=VideoDeps (the
  // browser's canvas, MediaRecorder and download, stand-ins here); no_claim=the encoded pixels.
  it("exports the replay as a video", async () => {
    const { exportReplayVideo, videoName, videoType } = await import("../src/ui/video.js");
    const { setPace, startReplay, stopReplay } = await import("../src/ui/replay.js");
    expect(videoType((t) => t === "video/webm")).toBe("video/webm");
    expect(videoName("plate", "video/mp4")).toBe("plate-replay.mp4");
    await connected();
    useStore.setState({ doc: { ...UNTITLED, name: "plate" } });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the plate");
    setPace({ mode: "fast" });
    expect(await startReplay()).toBe(true);
    await useStore.getState().showReplay(2);
    const log: string[] = [];
    const ctx = new Proxy({}, { get: (_t, k) => (k === "measureText" ? () => ({ width: 10 }) : () => undefined) });
    const canvas = { width: 800, height: 600, clientWidth: 800, getContext: () => ctx, captureStream: () => ({}) } as unknown as HTMLCanvasElement;
    let downloaded: { name: string; size: number } | null = null;
    const ok = await exportReplayVideo({
      source: canvas,
      makeCanvas: (w, h) => (log.push(`canvas ${w}x${h}`), canvas),
      supported: (t) => t === "video/webm",
      makeRecorder: () => {
        const r = {
          ondataavailable: null as ((e: { data: Blob }) => void) | null,
          onstop: null as (() => void) | null,
          start: () => log.push(`start at ${useStore.getState().replay!.at}`),
          stop: () => (log.push(`stop at ${useStore.getState().replay!.at}`), r.ondataavailable?.({ data: new Blob(["frames"]) }), r.onstop?.()),
        };
        return r;
      },
      frame: () => 0,
      cancelFrame: () => undefined,
      afterRender: () => () => undefined,
      invalidate: () => undefined,
      download: (blob, name) => (downloaded = { name, size: blob.size }),
    });
    expect([ok, log, downloaded]).toEqual([true, ["canvas 800x600", "start at 0", "stop at 2"], { name: "plate-replay.webm", size: 6 }]);
    const refused = await exportReplayVideo({ source: null, makeCanvas: () => canvas, supported: () => false, makeRecorder: () => { throw new Error("no"); }, frame: () => 0, cancelFrame: () => undefined, afterRender: () => () => undefined, invalidate: () => undefined, download: () => undefined });
    expect([refused, useStore.getState().status?.error]).toEqual([false, true]);
    await stopReplay();
    // Value (extension): protects=a demo's caption is wrapped to the card's width in the video (a canvas draws one line
    // per fillText); fails_when=a long caption runs off the frame, or a word is dropped or split; why_new=feature demos D2
    // (the caption card in the video export); seam=wrapText with a stand-in measure; no_claim=the font's real widths.
    const { wrapText } = await import("../src/ui/video.js");
    const mono = { measureText: (t: string) => ({ width: 10 * t.length }) as TextMetrics };
    expect(wrapText(mono, "Every part starts  with a sketch", 120)).toEqual(["Every part", "starts with", "a sketch"]);
    expect(wrapText(mono, "Unbreakablewordhere ok", 50)).toEqual(["Unbreakablewordhere", "ok"]);
    expect(wrapText(mono, "", 50)).toEqual([]);
  });
});

describe("replay edge cases found in review", () => {
  const plate = async () => {
    await connected();
    useStore.setState({ doc: UNTITLED });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the plate");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 5 } }, "thick");
  };

  // Value: protects=leaving the page during a replay still asks while the open design is unsaved (the store shows a
  // prefix whose revision may equal the saved one); fails_when=unsaved() reads the shown prefix again;
  // why_new=/ship review (testing specialist: data loss); seam=unsaved over the store; no_claim=the browser's dialog.
  it("keeps the open design unsaved while a replay shows a prefix", async () => {
    const { startReplay, stopReplay } = await import("../src/ui/replay.js");
    await plate();
    expect(unsaved(useStore.getState())).toBe(true);
    expect(await startReplay()).toBe(true);
    expect([useStore.getState().snapshot!.state.revision, unsaved(useStore.getState())]).toEqual([0, true]);
    await stopReplay();
  });

  // Value: protects=a track read from a file hands the player only events of a shape it can draw: a camera without
  // numbers, a dialog of an unknown kind or without its fields, a click without a point are skipped, and the card never
  // throws, while a selected line midpoint is kept; fails_when=parseTrack keeps any of them, or drops a recorded "skmid"
  // selection (SEL_KINDS without it) (the camera turns to NaN or the overlay throws and unmounts the app);
  // why_new=/ship review (security specialist and core checklist); seam=parseTrack; no_claim=none beyond protects.
  it("skips track events of a shape the player cannot draw", async () => {
    const { dialogFields, parseTrack, serializeTrack } = await import("../src/ui/track.js");
    const good = { rev: 1, t: 0, kind: "click", at: [1, 2, 3] };
    // A selected line midpoint (Sel "skmid", upstream #5159) is a selection the player draws, so it is kept.
    const mid = { rev: 1, t: 0, kind: "selection", selection: [{ kind: "skmid", id: "l1" }] };
    const text = serializeTrack({ kind: "track", schema: 1, id: "s", started: "2026-11-18T10:00:00.000Z", log: { first: "op-a", from: 0, to: 1 } }, [
      good,
      { rev: 1, t: 0, kind: "click" },
      { rev: 1, t: 0, kind: "camera", camera: { target: [0, 0], yaw: "x" } },
      { rev: 1, t: 0, kind: "dialog", dialog: { kind: "fillet" } },
      { rev: 1, t: 0, kind: "dialog", dialog: { kind: "chamfer" } },
      { rev: 1, t: 0, kind: "dialog", dialog: { kind: "nonsense" } },
      { rev: 1, t: 0, kind: "selection", selection: [{ kind: "nonsense" }] },
      { rev: 1, t: 0, kind: "teleport" },
      mid,
    ] as never);
    const r = parseTrack(text, { first: "op-a", revision: 1 });
    expect(r.ok && r.events).toEqual([good, mid]);
    expect(dialogFields({ kind: "nonsense" } as never)).toEqual([]);
  });

  // Value: protects=recorded vertex, origin and axis selections and the Redefine and Intersect dialogs survive a save and
  // reopen, and an Intersect item without a string label or a Redefine with an unknown flip is skipped; fails_when=
  // dialogShapeOk or SEL_KINDS misses them (the replay drops them) or lets a malformed one through to the dialog, or the
  // replay card shows none of their fields;
  // why_new=/ship review (core checklist pass 1, adversarial reader); seam=parseTrack; no_claim=the dialogs' drawing.
  it("keeps recorded reference selections and the Redefine and Intersect dialogs", async () => {
    const { dialogFields, parseTrack, serializeTrack } = await import("../src/ui/track.js");
    const sel = { rev: 1, t: 0, kind: "selection", selection: [{ kind: "vertex", body: "B", index: 0 }, { kind: "origin" }, { kind: "axis", name: "X" }] };
    const redefine = { rev: 1, t: 0, kind: "dialog", dialog: { kind: "redefine", sketch: "s1", plane: null, planeLabel: null, flip: "keep" } };
    const intersect = { rev: 1, t: 0, kind: "dialog", dialog: { kind: "intersect", items: [{ ref: { body: { step: "e1" } }, label: "Body 1" }], bodies: true, projectionLink: true } };
    const text = serializeTrack({ kind: "track", schema: 1, id: "s", started: "2026-11-21T10:00:00.000Z", log: { first: "op-a", from: 0, to: 1 } }, [
      sel, redefine, intersect,
      { ...redefine, dialog: { ...redefine.dialog, flip: "sideways" } },
      { ...intersect, dialog: { ...intersect.dialog, items: [{ ref: {}, label: 7 }] } },
    ] as never);
    const r = parseTrack(text, { first: "op-a", revision: 1 });
    expect(r.ok && r.events).toEqual([sel, redefine, intersect]);
    // The replay card names their fields.
    expect(dialogFields(intersect.dialog as never)).toEqual([["Select", "Bodies"], ["Items", "Body 1"]]);
    expect(dialogFields({ ...redefine.dialog, planeLabel: "XZ", flip: "x" } as never)).toEqual([["Plane", "XZ"], ["Facing", "turned about x"]]);
  });

  // Value: protects=a recorded Offset dialog survives a save and reopen and shows its fields on the replay card;
  // fails_when=dialogShapeOk has no offset case and parseTrack drops the event; why_new=/code-review of the Offset
  // branch; seam=parseTrack; no_claim=the dialog's drawing.
  it("keeps a recorded Offset dialog and names its fields", async () => {
    const { dialogFields, parseTrack, serializeTrack } = await import("../src/ui/track.js");
    const dialog = { kind: "offset", curves: ["l1", "l2"], mode: "two", distance: "2 mm", distance2: "3 mm", flip: true, chain: false } as const;
    const ev = { rev: 1, t: 0, kind: "dialog", dialog };
    const text = serializeTrack({ kind: "track", schema: 1, id: "s", started: "2026-11-19T10:00:00.000Z", log: { first: "op-a", from: 0, to: 1 } }, [ev, { rev: 1, t: 0, kind: "dialog", dialog: { ...dialog, mode: "sideways" } }] as never);
    const r = parseTrack(text, { first: "op-a", revision: 1 });
    expect(r.ok && r.events).toEqual([ev]);
    expect(dialogFields(dialog)).toEqual([["Distance", "2 mm"], ["Direction", "Two Sides"], ["Distance 2", "3 mm"], ["Flip", "yes"], ["Chain", "off"], ["Curves", "2"]]);
  });

  it("keeps a recorded Chamfer dialog of each type, and skips one it cannot draw", async () => {
    const { parseTrack, serializeTrack } = await import("../src/ui/track.js");
    const dialog = { kind: "chamfer", edges: [{ body: "Box", index: 0, ref: { step: "E1", role: "a|b" }, label: "a|b" }], size: "equal", distance: "1 mm", distance2: "2 mm", angle: "45 deg", flip: false, corner: "mitre" } as const;
    const ev = (d: object) => ({ rev: 1, t: 0, kind: "dialog", dialog: d });
    const good = [ev(dialog), ev({ ...dialog, size: "two", flip: true }), ev({ ...dialog, size: "angle" }), ev({ ...dialog, edges: [], all: "E1", corner: "chamfer" })];
    const bad = [ev({ ...dialog, size: "round" }), ev({ ...dialog, distance2: 2 }), ev({ ...dialog, flip: "yes" }), ev({ ...dialog, corner: "round" }), ev({ ...dialog, edges: [{ label: 1 }] })];
    const text = serializeTrack({ kind: "track", schema: 1, id: "s", started: "2026-12-22T10:00:00.000Z", log: { first: "op-a", from: 0, to: 1 } }, [...good, ...bad] as never);
    const r = parseTrack(text, { first: "op-a", revision: 1 });
    expect(r.ok && r.events).toEqual(good);
  });

  // Value: protects=a recorded Move/Copy dialog survives a save and reopen in the states a person leaves it in (as Move
  // opens it, a Center point picked with Create Copy, the anchor placed and typed, From and To picked, Z Distance in a
  // 3D sketch, the 3D Manipulator with its anchor typed), shows its fields on the replay card, and a malformed one is
  // skipped; fails_when=dialogShapeOk's sketchMove case refuses a state the
  // dialog really has (parseTrack then drops every Move/Copy event of a recording) or lets a malformed one through to
  // the dialog, or dialogFields names the wrong Center; why_new=the Move/Copy dialog is new on this branch and no test read
  // its recorded events back; seam=parseTrack; no_claim=the dialog's drawing and its handles.
  it("keeps a recorded Move/Copy dialog and names its fields", async () => {
    const { dialogFields, parseTrack, serializeTrack } = await import("../src/ui/track.js");
    const { newMoveDialog } = await import("../src/ui/dialogs/sketchMove.js");
    const opened = newMoveDialog(["l1", "c1"]);
    const copied = { ...opened, center: { point: "p3" }, x: "5 mm", angle: "30 deg", copy: true, field: 2 as const };
    const anchored = { ...opened, center: { at: [1.5, -2] as const }, x: "3.25 mm", y: "-1 mm", anchor: true, anchorText: ["1.5", "-2 mm"] as const };
    const fromTo = { ...opened, from: "p1", to: "p4", input: 3 as const, x: "10 mm", y: "4 mm" };
    // In a 3D sketch with Z Distance, and with the 3D Manipulator (step W2 of the 3D sketches plan).
    const lifted = { ...opened, threeD: true, z: "4 mm", field: 3 as const };
    const spatial = { ...opened, spatial: true, move3: ["1 mm", "0 mm", "2 mm"] as const, turn3: ["90 deg", "0 deg", "0 deg"] as const, pivot3: [5, 10, 0] as const, anchor: true, anchorText3: ["5", "10", "x"] as const, field3: 3 as const };
    const good = [opened, copied, anchored, fromTo, lifted, spatial].map((dialog) => ({ rev: 1, t: 0, kind: "dialog", dialog }));
    const bad = [
      { ...opened, input: 4 },
      { ...opened, center: { point: "p3", at: [0, 0] } },
      { ...opened, center: { at: [1, 2, 3] } },
      { ...opened, anchorText: ["1"] },
      { ...opened, field: 4 },
      { ...opened, entities: ["l1", 7] },
      { ...opened, field3: 6 },
      { ...opened, move3: ["1 mm"] },
      { ...opened, pivot3: [1, 2] },
      { ...opened, spatial: "yes" },
    ].map((dialog) => ({ rev: 1, t: 0, kind: "dialog", dialog }));
    const text = serializeTrack({ kind: "track", schema: 1, id: "s", started: "2026-12-18T10:00:00.000Z", log: { first: "op-a", from: 0, to: 1 } }, [...good, ...bad] as never);
    const r = parseTrack(text, { first: "op-a", revision: 1 });
    expect(r.ok && r.events).toEqual(good);
    expect(dialogFields(opened)).toEqual([["X Distance", "0 mm"], ["Y Distance", "0 mm"], ["Angle", "0 deg"], ["Entities", "2"]]);
    expect(dialogFields(copied)).toEqual([["X Distance", "5 mm"], ["Y Distance", "0 mm"], ["Angle", "30 deg"], ["Center", "p3"], ["Create Copy", "yes"], ["Entities", "2"]]);
    expect(dialogFields(anchored)).toEqual([["X Distance", "3.25 mm"], ["Y Distance", "-1 mm"], ["Angle", "0 deg"], ["Center", "(1.5, -2)"], ["Entities", "2"]]);
    expect(dialogFields(lifted)).toEqual([["X Distance", "0 mm"], ["Y Distance", "0 mm"], ["Z Distance", "4 mm"], ["Angle", "0 deg"], ["Entities", "2"]]);
    expect(dialogFields(spatial)).toEqual([["3D Manipulator", "yes"], ["X Distance", "1 mm"], ["Y Distance", "0 mm"], ["Z Distance", "2 mm"], ["X Rotation", "90 deg"], ["Y Rotation", "0 deg"], ["Z Rotation", "0 deg"], ["Entities", "2"]]);
  });

  // Value: protects=a recorded Combine dialog and an Extrude dialog with Operation/Target Bodies survive track replay and
  // show their fields, while malformed Combine/Extrude dialog events are skipped; fails_when=dialogShapeOk misses combine
  // (parseTrack drops Combine dialogs) or dialogFields returns [] for combine; why_new=pre-landing review of solid.combine;
  // seam=parseTrack; no_claim=the dialog's drawing.
  it("keeps a recorded Combine dialog and Extrude operation/targets, and names their fields", async () => {
    const { dialogFields, parseTrack, serializeTrack } = await import("../src/ui/track.js");
    const combine = { kind: "combine", target: "A", tools: ["B", "C"], operation: "cut", keepTools: true, active: "tools" } as const;
    const extrude = { kind: "extrude", sketch: "s1", distance: "10 mm", direction: "one", reverse: false, profiles: [{ curves: ["l1"] }], operation: "join", targets: ["A"], pickTargets: true } as const;
    const ev1 = { rev: 1, t: 0, kind: "dialog", dialog: combine };
    const ev2 = { rev: 1, t: 0, kind: "dialog", dialog: extrude };
    const text = serializeTrack({ kind: "track", schema: 1, id: "s", started: "2026-12-13T10:00:00.000Z", log: { first: "op-a", from: 0, to: 1 } }, [
      ev1,
      ev2,
      { rev: 1, t: 0, kind: "dialog", dialog: { ...combine, operation: "invalid" } },
      { rev: 1, t: 0, kind: "dialog", dialog: { ...combine, active: "other" } },
      { rev: 1, t: 0, kind: "dialog", dialog: { ...extrude, operation: "auto" } },
    ] as never);
    const r = parseTrack(text, { first: "op-a", revision: 1 });
    expect(r.ok && r.events).toEqual([ev1, ev2]);
    expect(dialogFields(combine)).toEqual([["Target", "A"], ["Tools", "B, C"], ["Operation", "Cut"], ["Keep Tools", "yes"]]);
    expect(dialogFields(extrude)).toEqual([["Distance", "10 mm"], ["Direction", "One side"], ["Profiles", "1"], ["Operation", "Join"], ["Targets", "A"]]);
  });

  // Value: protects=a growth answered after a pause, a seek or the end is dropped, and ending a replay clears its growth
  // preview and closes a dialog opened on the prefix; fails_when=the growth generation is not bumped (a half-grown
  // feature reappears) or endReplay keeps the preview or Measure over the real design; why_new=/ship review (testing
  // specialist, Red Team); seam=the store over an in-process runtime; no_claim=the frames drawn.
  it("drops a growth answered after a pause, and ending clears the preview and the dialog", async () => {
    const { grow, pause, startReplay, stopReplay } = await import("../src/ui/replay.js");
    await plate();
    expect(await startReplay()).toBe(true);
    await useStore.getState().showReplay(3);
    const inFlight = useStore.getState().growReplay(4, 0.5);
    pause();
    expect(await inFlight).toBe(false);
    expect(useStore.getState().preview).toBeNull();
    // Value (extension): protects=a growth out when a later show is asked for is dropped: the show, not the half-grown
    // feature, is what the bar asks for; fails_when=growReplay stops watching the shows (the growth still counts and
    // draws its preview over the step); why_new=only a pause overtook a growth here; seam=none; no_claim=the order the
    // runtime answers in (in process the growth answers first, so the show's snapshot still clears the preview).
    const overtaken = useStore.getState().growReplay(4, 0.5);
    const shown = useStore.getState().showReplay(3);
    expect([await overtaken, await shown, useStore.getState().preview]).toEqual([false, true, null]);
    useStore.getState().openDialog({ kind: "measure", items: [] });
    await grow(4);
    expect([useStore.getState().preview !== null, useStore.getState().dialog?.kind]).toEqual([true, "measure"]);
    await stopReplay();
    expect([useStore.getState().preview, useStore.getState().dialog, useStore.getState().replay]).toEqual([null, null, null]);
  });

  // Value: protects=the session track stays valid across a replay: ending a replay records nothing at the prefix's
  // revision, and after a Save this sitting's track is merged once; fails_when=the recorder sees the step out of a replay
  // (the track then names a revision outside its range and is dropped whole) or the saved copy is merged beside the
  // live one (every click drawn twice); why_new=/ship review (Red Team, testing specialist); seam=TrackRecorder, saveDesign
  // and startReplay with a stand-in FileIO; no_claim=the pointer's drawing.
  it("keeps the session track valid across a replay and merges it once after a save", async () => {
    const { logIdOf, parseTrack, recorder } = await import("../src/ui/track.js");
    const { saveDesign, setFileIO } = await import("../src/ui/file.js");
    const { seek, setPace, startReplay, stopReplay } = await import("../src/ui/replay.js");
    setFileIO({ pick: async () => null, save: async (name) => ({ name, handle: null }), confirm: () => true });
    await plate();
    recorder.start(); // from revision 4
    recorder.pressAt(400, 300);
    recorder.releaseAt(400, 300, false);
    await mutated({ op: "undo" }, "undo");
    setPace({ mode: "fast" });
    expect(await startReplay()).toBe(true);
    await seek(1);
    useStore.getState().select({ kind: "body", body: "Body1" });
    await stopReplay();
    const log = await useStore.getState().fetchLog();
    const id = logIdOf(log.ok ? log.log : "");
    const track = recorder.text(id.first)!;
    expect(parseTrack(track.text, id).ok).toBe(true);
    expect(await saveDesign()).toBe(true);
    expect(await startReplay()).toBe(true);
    expect(useStore.getState().replay!.track.filter((e) => e.kind === "click")).toHaveLength(1);
    await stopReplay();
    recorder.dispose();
    setFileIO(null);
  });

  // Value: protects=Save says when the file carries this sitting's session, a file command's message (which can name
  // another file) stays out of the track, and Save a Copy Without Sessions writes the same log with no track while the
  // open design keeps its file; fails_when=Save hides the track, an Open refusal naming other-design.nuocad lands in the
  // shared file, or the copy keeps a track, takes over the design's file or loses its log; why_new=/ship review (Red
  // Team: the track is a recording that leaves with the file); seam=saveDesign, saveCopyWithoutSessions and the recorder
  // with a stand-in FileIO; no_claim=the browser's save picker.
  it("says when Save adds the session, keeps file names out of it, and saves a copy without sessions", async () => {
    const { recorder } = await import("../src/ui/track.js");
    const { saveCopyWithoutSessions, saveDesign, setFileIO } = await import("../src/ui/file.js");
    const { readProject } = await import("../src/project/container.js");
    const saved: { name: string; bytes: Uint8Array; handle: unknown }[] = [];
    setFileIO({ pick: async () => null, save: async (name, bytes, handle) => (saved.push({ name, bytes, handle }), { name, handle: `h:${name}` }), confirm: () => true });
    await plate();
    recorder.start();
    useStore.getState().say("Open other-design.nuocad: E_PROJECT_ZIP: not a zip", true);
    useStore.getState().say("Replay: E_LOG_LINE: line 3 of other-design.nuocad is not a record", true);
    useStore.getState().say("Measure: pick two entities", true);
    recorder.pressAt(400, 300);
    recorder.releaseAt(400, 300, false);
    expect(await saveDesign()).toBe(true);
    expect(useStore.getState().status?.text).toContain("with this sitting's session");
    const read = (b: Uint8Array) => {
      const r = readProject(b);
      if (!r.ok) throw new Error(r.error.what);
      return { log: r.project.log, tracks: [...r.project.files].filter(([n]) => n.startsWith("sessions/")).map(([, v]) => new TextDecoder().decode(v)) };
    };
    const first = read(saved[0]!.bytes);
    expect(first.tracks).toHaveLength(1);
    expect(first.tracks[0]).toContain("Measure: pick two entities");
    expect(first.tracks[0]).not.toContain("other-design");
    const doc = useStore.getState().doc;
    expect(await saveCopyWithoutSessions()).toBe(true);
    const copy = read(saved[1]!.bytes);
    // The same log (its header names when it was saved, so it is left out).
    const entries = (log: string) => log.split("\n").slice(1).join("\n");
    expect([saved[1]!.name, saved[1]!.handle, copy.tracks, entries(copy.log)]).toEqual([`${doc.name} (without sessions).nuocad`, null, [], entries(first.log)]);
    expect(useStore.getState().doc).toBe(doc);
    expect(useStore.getState().status?.text).toContain("without session tracks");
    recorder.dispose();
    setFileIO(null);
  });

  // Value: protects=a Save that returns after Open or New Design replaced the design leaves the new design's file alone,
  // and two overlapping Saves of one design both count; fails_when=the saved design's name and handle are put on the
  // opened or new one (its next Save overwrites the other file), or the later of two Saves reports a switch;
  // why_new=/ship review (adversarial); seam=saveDesign and openFile with a stand-in FileIO whose save waits;
  // no_claim=the browser's permission prompt.
  it("keeps an opened design's file when a Save returns after the Open", async () => {
    const { openFile, saveDesign, setFileIO } = await import("../src/ui/file.js");
    let disk: Uint8Array | null = null;
    let release: () => void = () => {};
    let held = false;
    setFileIO({ pick: async () => null, save: async (name, bytes) => (held && (await new Promise<void>((r) => (release = r))), (disk = bytes), { name, handle: `h:${name}` }), confirm: () => true });
    await plate();
    expect(await saveDesign()).toBe(true); // other.nuocad's bytes, to open below
    const other = disk!;
    useStore.setState({ doc: { ...UNTITLED, name: "first" } });
    held = true;
    const saving = saveDesign(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(await openFile({ name: "other.nuocad", bytes: other, handle: "h:other" })).toBe(true);
    release();
    expect(await saving).toBe(true);
    expect([useStore.getState().doc.name, useStore.getState().doc.handle]).toEqual(["other", "h:other"]);
    // The first Save of an untitled design, and New Design while it waits: the new design stays untitled.
    const { newDesign } = await import("../src/ui/file.js");
    useStore.setState({ doc: UNTITLED });
    const first = saveDesign();
    await new Promise((r) => setTimeout(r, 0));
    expect(await newDesign()).toBe(true);
    release();
    expect(await first).toBe(true);
    expect([useStore.getState().doc.name, useStore.getState().doc.handle]).toEqual(["Untitled", null]);
    // Two Saves of the same design that overlap: the later one still records what it wrote.
    held = false;
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "another sketch");
    const [a, b] = await Promise.all([saveDesign(), saveDesign()]);
    expect([a, b, useStore.getState().doc.savedRevision]).toEqual([true, true, useStore.getState().snapshot!.state.revision]);
    expect(useStore.getState().status?.text).not.toContain("another design");
    setFileIO(null);
  });

  // Value: protects=New Design asks about unsaved work once the edits already queued have landed; fails_when=it reads
  // the design before a queued edit lands (the edit is then replaced without a question); why_new=/ship review (Red
  // Team); seam=newDesign with a stand-in FileIO; no_claim=the browser's confirm.
  it("asks about an edit still on its way before New Design replaces it", async () => {
    const { newDesign, setFileIO } = await import("../src/ui/file.js");
    let asked = 0;
    setFileIO({ pick: async () => null, save: async () => null, confirm: () => (asked++, false) });
    await connected();
    useStore.setState({ doc: UNTITLED });
    void useStore.getState().mutate({ op: "sketch.create", params: { plane: "XY" } }, "a sketch"); // not awaited
    expect(await newDesign()).toBe(false);
    expect([asked, useStore.getState().snapshot!.state.revision]).toEqual([1, 1]);
    setFileIO(null);
  });

  // Value: protects=an export whose replay is stopped before its end saves nothing and says so, and the export always
  // stops copying frames; fails_when=a cut-short recording is downloaded as if complete, or the paint hook outlives the
  // export; why_new=/ship review (Red Team); seam=VideoDeps; no_claim=the encoded pixels.
  it("cancels a video export when the replay is stopped before its end", async () => {
    const { exportReplayVideo } = await import("../src/ui/video.js");
    const { setPace, startReplay, stopReplay } = await import("../src/ui/replay.js");
    await plate();
    setPace({ mode: "fast" });
    expect(await startReplay()).toBe(true);
    const ctx = new Proxy({}, { get: (_t, k) => (k === "measureText" ? () => ({ width: 10 }) : () => undefined) });
    const canvas = { width: 800, height: 600, clientWidth: 800, getContext: () => ctx, captureStream: () => ({}) } as unknown as HTMLCanvasElement;
    let painting = 0, downloaded = 0;
    const ok = await exportReplayVideo({
      source: canvas,
      makeCanvas: () => canvas,
      supported: () => true,
      makeRecorder: () => {
        const r = { ondataavailable: null, onstop: null as (() => void) | null, start: () => void stopReplay(), stop: () => r.onstop?.() };
        return r;
      },
      frame: () => 0,
      cancelFrame: () => undefined,
      afterRender: () => (painting++, () => painting--),
      invalidate: () => undefined,
      download: () => downloaded++,
    });
    await useStore.getState().settled();
    expect([ok, downloaded, painting, useStore.getState().status?.text]).toEqual([false, 0, 0, "Export Video: cancelled (the replay was stopped before its end)"]);
  });
});

describe("replay hardening, round 3", () => {
  // Value: protects=a track header without a string start or integer range is refused, a camera far outside the model
  // and a dialog with more items than a person picks are skipped, and the recorder records nothing while a replay runs
  // and keeps its range's end at the highest revision it saw; fails_when=two tracks with a bad start throw while merging,
  // a 1e308 camera reaches the view, or an event at a replay's prefix revision shrinks the track's range;
  // why_new=/ship review round 3 (Codex, native adversarial); seam=parseTrack, mergeTracks, TrackRecorder;
  // no_claim=the camera-settle timer's own timing.
  it("validates track headers and bounds, and records nothing during a replay", async () => {
    const { mergeTracks, parseTrack, serializeTrack, TrackRecorder } = await import("../src/ui/track.js");
    const head = (o: Record<string, unknown> = {}) => ({ kind: "track", schema: 1, id: "s", started: "2026-11-18T10:00:00.000Z", log: { first: "op-a", from: 0, to: 1 }, ...o });
    const id = { first: "op-a", revision: 1 };
    expect(parseTrack(serializeTrack(head({ started: null }) as never, []), id).ok).toBe(false);
    expect(parseTrack(serializeTrack(head({ log: { first: "op-a", from: 0.5, to: 1 } }) as never, []), id).ok).toBe(false);
    expect(() => mergeTracks([serializeTrack(head({ started: null }) as never, []), serializeTrack(head({ started: null, id: "t" }) as never, [])], id)).not.toThrow();
    const far = { rev: 1, t: 0, kind: "camera", camera: { ...DEFAULT_CAMERA, target: [1e308, 0, 0] } };
    const many = { rev: 1, t: 0, kind: "dialog", dialog: { kind: "measure", items: Array.from({ length: 1001 }, () => ({ kind: "body", body: "B" })) } };
    const r = parseTrack(serializeTrack(head() as never, [far, many] as never), id);
    expect(r.ok && r.events).toEqual([]);

    const { setPace, startReplay, stopReplay } = await import("../src/ui/replay.js");
    await connected();
    useStore.setState({ doc: UNTITLED });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the plate");
    const rec = new TrackRecorder();
    rec.start(); // from revision 2
    camera.set({ ...DEFAULT_CAMERA, yaw: 0.4 }); // arms the 250 ms settle timer
    setPace({ mode: "fast" });
    expect(await startReplay()).toBe(true); // the shown prefix is revision 0
    rec.pressAt(400, 300);
    rec.releaseAt(400, 300, false);
    // gstack-timing-ok: the settle timer fires after 250 ms; this waits it out to show it records nothing mid-replay.
    await new Promise((done) => setTimeout(done, 300));
    expect(rec.recorded().filter((e) => e.kind === "click" || e.rev < 2)).toEqual([]);
    await stopReplay();
    const log = await useStore.getState().fetchLog();
    const { logIdOf } = await import("../src/ui/track.js");
    const lid = logIdOf(log.ok ? log.log : "");
    expect(parseTrack(rec.text(lid.first)!.text, lid).ok).toBe(true);
    rec.dispose();
  });

  // Value: protects=play() says whether it reached the end itself; an export stopped during its final hold is not saved;
  // the bar's controls are locked while it records and unlocked after; a failure after recording started still stops
  // the recorder and the stream; fails_when=a pace change or a seek to the end reads as a finished export, or a thrown
  // export leaves MediaRecorder running; why_new=/ship review round 3 (native adversarial, Codex, Red Team);
  // seam=VideoDeps and the replay controller; no_claim=the 30-minute cap (it needs a real clock).
  it("reports a stopped play, cancels an export ended during its hold, and always stops the recorder", async () => {
    const { exportReplayVideo, useExporting } = await import("../src/ui/video.js");
    const { pause, play, seek, setPace, startReplay, stopReplay } = await import("../src/ui/replay.js");
    await connected();
    useStore.setState({ doc: UNTITLED });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the plate");
    setPace({ mode: "fast" });
    expect(await startReplay()).toBe(true);
    expect(await play()).toBe(true);
    await seek(0);
    const stopped = play();
    pause();
    expect(await stopped).toBe(false);

    const ctx = new Proxy({}, { get: (_t, k) => (k === "measureText" ? () => ({ width: 10 }) : () => undefined) });
    let tracksStopped = 0;
    const canvas = { width: 800, height: 600, clientWidth: 800, getContext: () => ctx, captureStream: () => ({ getTracks: () => [{ stop: () => tracksStopped++ }] }) } as unknown as HTMLCanvasElement;
    const deps = (onStart: () => void, state: { v: string }) => ({
      source: canvas,
      makeCanvas: () => canvas,
      supported: () => true,
      makeRecorder: () => {
        const r = { get state() { return state.v; }, ondataavailable: null, onstop: null as (() => void) | null, start: () => ((state.v = "recording"), onStart()), stop: () => ((state.v = "inactive"), r.onstop?.()) };
        return r;
      },
      frame: () => 0,
      cancelFrame: () => undefined,
      afterRender: () => () => undefined,
      invalidate: () => undefined,
      download: () => {
        throw new Error("nothing is downloaded");
      },
    });
    // Ended during the final hold: cancelled, nothing saved, the controls unlocked.
    const s1 = { v: "inactive" };
    // gstack-timing-ok: the play (fast, two entries) is over well before 500 ms, the hold lasts 1000 ms after it.
    const run = exportReplayVideo(deps(() => setTimeout(() => void seek(0), 500), s1));
    expect(useExporting.getState()).toBe(true);
    expect(await run).toBe(false);
    expect([useStore.getState().status?.text, useExporting.getState(), s1.v]).toEqual(["Export Video: cancelled (the replay was stopped before its end)", false, "inactive"]);
    // Following the recorded view or not during the hold changes the replay, not what was recorded: still saved.
    const s3 = { v: "inactive" };
    let saved = "";
    const d3 = deps(() => setTimeout(() => useStore.getState().setReplayTrack(null, false), 500), s3);
    expect(await exportReplayVideo({ ...d3, download: (_b, name) => void (saved = name) })).toBe(true);
    expect(saved).toBe("Untitled-replay.webm");
    // A failure after recording started: the recorder and the stream are stopped.
    const s2 = { v: "inactive" };
    const d2 = { ...deps(() => undefined, s2), invalidate: () => undefined };
    const failing = exportReplayVideo({ ...d2, makeRecorder: () => {
      const r = d2.makeRecorder();
      return { ...r, get state() { return s2.v; }, start: () => { r.start(); throw new Error("encoder gone"); } };
    } });
    expect(await failing).toBe(false);
    expect([s2.v, tracksStopped >= 1, useExporting.getState()]).toEqual(["inactive", true, false]);
    await stopReplay();
  });
});

describe("replay review fixes, round 4", () => {
  // Value: protects=a play whose step the runtime refuses or fails stops as a play: the bar offers Play again and Export
  // Video is not locked; fails_when=play() returns on a failed show without clearing `playing`; why_new=/code-review
  // 2026-11-18; seam=play() over the store (its showReplay stood in to fail); no_claim=why the runtime failed.
  it("stops playing when the runtime does not show a step", async () => {
    const { play, startReplay, stopReplay } = await import("../src/ui/replay.js");
    const { recorder } = await import("../src/ui/track.js");
    recorder.dispose();
    await connected();
    useStore.setState({ doc: UNTITLED });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    expect(await startReplay()).toBe(true);
    const showReplay = useStore.getState().showReplay;
    useStore.setState({ showReplay: async () => false });
    expect(await play()).toBe(false);
    expect(useStore.getState().replay!.playing).toBe(false);
    useStore.setState({ showReplay });
    expect(await play()).toBe(true); // Play works again without a Pause first
    await stopReplay();
  });

  // Value: protects=a replay compares the view only against cameras it placed itself, so following a track without a
  // camera at its first revision is not let go by the next redraw; fails_when=the camera the previous replay placed is
  // kept and a resize (camera.refresh) reads as the person moving the view; why_new=/code-review 2026-11-18;
  // seam=src/ui/replay.ts over the store and the camera; no_claim=the gesture handlers.
  it("forgets the camera the last replay placed", async () => {
    const { startReplay, stopReplay } = await import("../src/ui/replay.js");
    const { recorder } = await import("../src/ui/track.js");
    recorder.dispose();
    await connected();
    useStore.setState({ doc: UNTITLED });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    expect(await startReplay()).toBe(true);
    useStore.getState().setReplayTrack([{ rev: 0, t: 0, kind: "camera", camera: { ...DEFAULT_CAMERA, yaw: 0.7 } }], true);
    expect(camera.goal().yaw).toBeCloseTo(0.7, 9);
    await stopReplay();
    camera.set({ ...DEFAULT_CAMERA, yaw: 1.4 });
    expect(await startReplay()).toBe(true);
    useStore.getState().setReplayTrack([{ rev: 0, t: 0, kind: "selection", selection: [] }], true);
    camera.refresh();
    expect(useStore.getState().replay!.follow).toBe(true);
    await stopReplay();
  });

  // Value: protects=the first step of a replay is compared with the empty design, not the open one, so it turns onto the
  // sketch the step opened even while the open design edits that same sketch; and the File menu's Replay Construction
  // reads the open design's revision while a replay shows its empty start; fails_when=the design before the step is the
  // snapshot the replay began on, or the menu reads the shown prefix; why_new=/code-review 2026-11-18; seam=the store
  // and src/ui/replay.ts; no_claim=the camera's glide onto the sketch (tests above).
  it("turns onto the first sketch while the open design edits it, and keeps Replay Construction enabled", async () => {
    const { seek, setPace, startReplay, stopReplay } = await import("../src/ui/replay.js");
    const { openRevision } = await import("../src/ui/store.js");
    const { recorder } = await import("../src/ui/track.js");
    recorder.dispose();
    await connected();
    useStore.setState({ doc: UNTITLED });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch, left open");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the plate");
    expect(useStore.getState().snapshot!.state.activeSketch).not.toBeNull();
    const revision = useStore.getState().snapshot!.state.revision;
    setPace({ mode: "fast" });
    expect(await startReplay()).toBe(true);
    expect([useStore.getState().snapshot!.state.revision, openRevision(useStore.getState())]).toEqual([0, revision]);
    const look = useStore.getState().lookAtSketch;
    await seek(1);
    expect(useStore.getState().lookAtSketch).toBe(look + 1);
    await stopReplay();
  });

  // Value: protects=a drag recorded as one point (no plane point at its release) is traced as resting on that point;
  // fails_when=the trace reads past the path's end and the pointer vanishes; why_new=/code-review 2026-11-18;
  // seam=pointerAt; no_claim=the overlay's drawing.
  it("rests the pointer on a one-point drag", async () => {
    const { GLIDE_MS, TRACE_MS, pointerAt } = await import("../src/ui/viewport/ReplayOverlay.js");
    const p = pointerAt([0, 0, 0], [{ to: [[1, 2, 3]], drag: true }], GLIDE_MS + TRACE_MS / 2);
    expect([p.at, p.trail, p.pressing]).toEqual([[1, 2, 3], [[1, 2, 3]], true]);
    expect(pointerAt([0, 0, 0], [{ to: [[1, 2, 3]], drag: true }], GLIDE_MS + TRACE_MS).at).toEqual([1, 2, 3]);
  });

  // Value: protects=Open reads the file where the IO reads it (the browser's: a worker), and the page staying live
  // meanwhile cannot lose work: an edit made during the read asks again before the design is replaced, and a replay
  // begun during it refuses the Open; fails_when=Open reads on the page, or replaces a design edited or replaying since
  // the confirm; why_new=/code-review 2026-11-18 (the read moved off the page); seam=src/ui/file.ts with a stand-in
  // FileIO over an in-process runtime; no_claim=the worker itself (a browser API).
  it("reads an opened file through the IO and guards what changed during the read", async () => {
    const { openFile, saveDesign, setFileIO } = await import("../src/ui/file.js");
    const { readDesignFile } = await import("../src/project/container.js");
    const { startReplay, stopReplay } = await import("../src/ui/replay.js");
    const { recorder } = await import("../src/ui/track.js");
    recorder.dispose();
    let disk: Uint8Array | null = null;
    let asked = 0;
    let during: () => Promise<unknown> = async () => undefined;
    setFileIO({
      pick: async () => null,
      save: async (name, bytes) => ((disk = bytes), { name, handle: null }),
      confirm: () => (asked++, false),
      read: async (bytes) => (await during(), readDesignFile(bytes)),
    });
    await connected();
    useStore.setState({ doc: UNTITLED });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    expect(await saveDesign()).toBe(true);
    // Unchanged during the read: opens without asking.
    expect(await openFile({ name: "plate.nuocad", bytes: disk! })).toBe(true);
    expect(asked).toBe(0);
    // Edited during the read: asked, declined, the edit stays.
    during = () => mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "an edit while reading");
    expect(await openFile({ name: "plate.nuocad", bytes: disk! })).toBe(false);
    expect([asked, useStore.getState().snapshot!.state.revision]).toEqual([1, 2]);
    // A replay begun during the read: refused.
    during = () => startReplay();
    expect(await openFile({ name: "plate.nuocad", bytes: disk! })).toBe(false);
    expect(useStore.getState().status?.text).toContain("a replay is running");
    await stopReplay();
    expect(useStore.getState().snapshot!.state.revision).toBe(2);
    setFileIO(null);
  });

  // Value: protects=an edit still on its way when Open's read answers is asked about before the opened file replaces it;
  // fails_when=openFile compares the revision before the queued edits land (the edit is then replaced unasked);
  // why_new=the read test's edit lands before the read answers; seam=none; no_claim=the worker's timing in a browser.
  it("asks about an edit still on its way when an opened file's read answers", async () => {
    const { openFile, saveDesign, setFileIO } = await import("../src/ui/file.js");
    const { readDesignFile } = await import("../src/project/container.js");
    const { recorder } = await import("../src/ui/track.js");
    recorder.dispose();
    let disk: Uint8Array | null = null;
    let asked = 0;
    let during = (): void => undefined;
    setFileIO({
      pick: async () => null,
      save: async (name, bytes) => ((disk = bytes), { name, handle: null }),
      confirm: () => (asked++, false),
      read: async (bytes) => (during(), readDesignFile(bytes)),
    });
    await connected();
    useStore.setState({ doc: UNTITLED });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    expect(await saveDesign()).toBe(true);
    // Sent as the read answers (a drag keeps sending edits while a large file reads): it has not landed yet then.
    during = () => void useStore.getState().mutate({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "an edit on its way");
    expect(await openFile({ name: "plate.nuocad", bytes: disk! })).toBe(false);
    expect([asked, useStore.getState().snapshot!.state.revision]).toEqual([1, 2]);
    setFileIO(null);
  });

  // Value: protects=the browser's Open reads the file in src/project/worker.ts, and Save writes it there (a STEP
  // asset deflates for seconds, which froze the page), the same bytes as on the page and a bounds refusal the same; on
  // the page when the worker cannot load, cannot start, cannot be sent the project or answers what cannot be read; the
  // worker ended either way; fails_when=a worker error, a garbled answer or a message that cannot be sent leaves Open
  // or Save waiting forever or failed, a blocked worker fails them, a worker outlives its answer, its URL names no file,
  // the worker's file differs from the page's, or its refusal is lost; why_new=the read tests replace the whole FileIO, so the browser's read never ran; the final read-only review
  // of PR #66 found Save deflating on the page; seam=none; no_claim=a browser's module-worker loading, the bundler's
  // worker chunk, structured cloning and transfer.
  it("reads and writes a design file in a worker, and on the page when the worker cannot load", async () => {
    const { openFile, saveCopyWithoutSessions, saveDesign, setFileIO } = await import("../src/ui/file.js");
    const { newProject, readDesignFile, writeProject } = await import("../src/project/container.js");
    const { recorder } = await import("../src/ui/track.js");
    recorder.dispose();
    let disk: Uint8Array | null = null;
    setFileIO({ pick: async () => null, save: async (name, bytes) => ((disk = bytes), { name, handle: null }), confirm: () => true });
    await connected();
    useStore.setState({ doc: UNTITLED });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the plate");
    expect(await saveDesign()).toBe(true);
    // A stand-in for the browser's Worker that runs the real worker module: worker.ts sets the scope's onmessage
    // once, and what it posts reaches the page's worker object as a message.
    type Handler = ((e: { data: unknown }) => void) | null;
    let current: { onmessage: Handler } | null = null;
    const scope: { onmessage: Handler; postMessage(m: unknown): void } = { onmessage: null, postMessage: (m) => void setTimeout(() => current?.onmessage?.({ data: m }), 0) };
    // loads: the real worker answers · fails: it does not load · garbles: its answer cannot be deserialized ·
    // blocked: the page may not start a worker at all (a CSP without worker-src).
    // copies: the message cannot be sent (a project too large to copy).
    let mode: "loads" | "fails" | "garbles" | "blocked" | "copies" = "loads";
    let ended = 0;
    const urls: URL[] = [];
    const posted: unknown[] = [];
    class StandInWorker {
      onmessage: Handler = null;
      onerror: ((e: unknown) => void) | null = null;
      onmessageerror: ((e: unknown) => void) | null = null;
      constructor(url: URL) {
        if (mode === "blocked") throw new Error("SecurityError: the page may not start a worker");
        urls.push(url);
        current = this;
      }
      postMessage(bytes: unknown) {
        if (mode === "copies") throw new DOMException("Data cannot be cloned, out of memory.", "DataCloneError");
        posted.push(bytes);
        setTimeout(() => {
          if (mode === "loads") scope.onmessage?.({ data: bytes });
          else if (mode === "garbles") this.onmessageerror?.({ data: null });
          else this.onerror?.(new Error("the worker did not load"));
        }, 0);
      }
      terminate() {
        ended++;
      }
    }
    vi.stubGlobal("self", scope);
    vi.stubGlobal("Worker", StandInWorker);
    try {
      await import("../src/project/worker.js");
      setFileIO(null); // the browser's IO
      await connected(); // a reloaded page
      useStore.setState({ doc: UNTITLED });
      expect(await openFile({ name: "plate.nuocad", bytes: disk! })).toBe(true);
      expect([useStore.getState().snapshot!.state.revision, ended, fs.existsSync(urls[0]!)]).toEqual([2, 1, true]);
      mode = "fails";
      await connected();
      useStore.setState({ doc: UNTITLED });
      expect(await openFile({ name: "plate.nuocad", bytes: disk! })).toBe(true);
      expect([useStore.getState().snapshot!.state.revision, ended]).toEqual([2, 2]);
      mode = "garbles";
      await connected();
      useStore.setState({ doc: UNTITLED });
      expect(await openFile({ name: "plate.nuocad", bytes: disk! })).toBe(true);
      expect([useStore.getState().snapshot!.state.revision, ended]).toEqual([2, 3]);
      mode = "blocked";
      await connected();
      useStore.setState({ doc: UNTITLED });
      expect(await openFile({ name: "plate.nuocad", bytes: disk! })).toBe(true);
      expect([useStore.getState().snapshot!.state.revision, ended, urls.length]).toEqual([2, 3, 3]);
      // Save writes in the worker too: the bytes the page would write of the project it was sent, and the file opens.
      const written: Uint8Array[] = [];
      const handle = { name: "copy.nuocad", getFile: async () => ({ arrayBuffer: async () => new ArrayBuffer(0) }), createWritable: async () => ({ write: async (b: Uint8Array) => void written.push(b), close: async () => {} }) };
      vi.stubGlobal("showSaveFilePicker", async () => handle);
      mode = "loads";
      expect(await saveDesign(true)).toBe(true);
      expect(await saveCopyWithoutSessions()).toBe(true);
      expect([ended, urls.length]).toEqual([5, 5]);
      const sent = posted.slice(-2).map((m) => (m as { write: Project }).write);
      expect(sent[0]!.files.size).toBeGreaterThan(sent[1]!.files.size); // the session track, left out of the copy
      expect(written.map((b, k) => Buffer.from(b).equals(Buffer.from(writeProject(sent[k]!))))).toEqual([true, true]);
      // On the page when the worker cannot start or answers what cannot be read.
      mode = "blocked";
      expect(await saveCopyWithoutSessions()).toBe(true);
      mode = "garbles";
      expect(await saveCopyWithoutSessions()).toBe(true);
      expect(ended).toBe(6);
      // ... or the project cannot be sent to it, the worker ended all the same.
      mode = "copies";
      expect(await saveCopyWithoutSessions()).toBe(true);
      expect(ended).toBe(7);
      expect(written).toHaveLength(5);
      for (const b of written) expect(readDesignFile(b)).toMatchObject({ ok: true, zip: true });
      // A project past the bounds (more parts than a project may hold): the worker's refusal is Save's, nothing written.
      mode = "loads";
      const many = new Map<string, Uint8Array>();
      for (let i = 0; i <= 10_000; i++) many.set(`notes/${i}.txt`, new Uint8Array([i & 255]));
      useStore.setState({ doc: { ...useStore.getState().doc, project: { ...newProject(""), files: many } } });
      expect(await saveCopyWithoutSessions()).toBe(false);
      expect(useStore.getState().status).toMatchObject({ error: true, text: expect.stringContaining("more than the 10000 a project may hold") });
      expect([written.length, ended]).toEqual([5, 8]);
      // Value: protects=a save the page writes itself (no worker, or one whose answer is lost) past the bounds is refused
      // in words too, Save returning; fails_when=the page's writeProject throws out of the worker's error handler, so the
      // refusal is lost and Save waits for good; why_new=the refusal above came from a worker that answered; seam=none;
      // no_claim=a worker that throws something other than the bounds' refusal (a browser's onerror).
      for (const m of ["garbles", "blocked"] as const) {
        mode = m;
        useStore.getState().say("", false);
        expect(await saveCopyWithoutSessions(), m).toBe(false);
        expect(useStore.getState().status, m).toMatchObject({ error: true, text: expect.stringContaining("more than the 10000 a project may hold") });
      }
      expect([written.length, ended]).toEqual([5, 9]);
    } finally {
      vi.unstubAllGlobals();
      setFileIO(null);
    }
  });
});

describe("the sketch pattern dialogs", () => {
  // Value: protects=Circular and Rectangular Pattern open with the selection as their entities, take the centre or the
  // direction from a click in the sketch, preview and apply one call, open an existing pattern from its glyph with its
  // settings, and step a quantity with Up and Down within its limits (#18585); fails_when=the selection is lost, a click
  // lands in the wrong input, the call carries a string count or the wrong alignment, or an edit makes a new pattern;
  // why_new=the dialogs are new; seam=an in-process runtime and the dialog's call; no_claim=the dialog's layout.
  it("opens with the selection, takes the centre from a click, applies, and edits from the glyph", async () => {
    await connected();
    // Extended. Value: protects=the pattern commands wait for an open sketch, drop the origin from the selection they take,
    // and are what Shift+R repeats; fails_when=disabledReason, start's origin filter or DIALOG_COMMANDS lose the pattern
    // commands; why_new=no test started them outside the happy path; seam=none; no_claim=the toolbar's greyed look.
    expect(disabledReason("sketch.pattern.circular")).toBe("no sketch is being edited");
    expect(disabledReason("sketch.pattern.rectangular")).toBe("no sketch is being edited");
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    expect(disabledReason("sketch.pattern.circular")).toBeNull();
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [20, 0], radius: 2 } }, "a hole");
    useStore.getState().select({ kind: "skcurve", id: "c1" } as never);
    useStore.getState().select({ kind: "skpoint", id: "origin" } as never, "toggle");
    await start("sketch.pattern.circular");
    expect(lastCommand()).toBe("sketch.pattern.circular");
    let d = useStore.getState().dialog as PatternDialogState;
    expect(d.kind).toBe("sketchPattern");
    expect(d.entities).toEqual(["c1"]);
    expect(patternCall(d)).toContain("centre");
    patternDialogClick(activeSketch()!, { kind: "skpoint", id: "origin" });
    d = useStore.getState().dialog as PatternDialogState;
    expect(patternCall(d)).toEqual({ op: "sketch.edit", command: "sketch.pattern.circular", params: { entities: ["c1"], center: "origin", count: 6, angle: 360, alignment: "right", reversed: false } });
    useStore.getState().patchDialog({ count: "4", centered: true } as never);
    const r = await useStore.getState().mutate(patternCall(useStore.getState().dialog as PatternDialogState) as OpCall, "four holes");
    expect(r.ok).toBe(true);
    const sk = activeSketch()!;
    expect(sk.patterns).toHaveLength(1);
    const glyph = sk.patterns![0]!.instances[0]!.constraints[0]!;
    expect(patternGlyphs(sk).get(glyph)).toEqual({ at: "origin", icon: "sketch_circ_pattern" });
    // Extended. Value: protects=one glyph per pattern however many relations it holds, and a click on it names the relation
    // a double-click edits; fails_when=layoutGlyphs draws a glyph per pattern relation or none; why_new=only patternGlyphs
    // was checked, not the layout that calls it; seam=none; no_claim=the glyph's look.
    const patternRelations = sk.constraints.filter((c) => c.kind.kind === "pattern_point" || c.kind.kind === "pattern_radius");
    expect(patternRelations).toHaveLength(6);
    const glyphs = layoutGlyphs(sk, projector(sk)).filter((g) => patternRelations.some((c) => c.id === g.id));
    expect(glyphs.map((g) => [g.id, g.icon])).toEqual([[glyph, "sketch_circ_pattern"]]);
    expect(sketchSelAt(sk, glyphs[0]!.x, glyphs[0]!.y)).toEqual({ kind: "skcons", id: glyph });
    expect(editPatternOf(sk, glyph)).toBe(true);
    d = useStore.getState().dialog as PatternDialogState;
    expect(d.editing).toBe(sk.patterns![0]!.id);
    expect([d.count, d.centered, d.flip]).toEqual(["4", true, false]);
    // A click on one of the edited pattern's own copies picks nothing (the preview may draw it elsewhere).
    patternDialogClick(sk, { kind: "skcurve", id: sk.patterns![0]!.instances[0]!.curves[0]! });
    expect((useStore.getState().dialog as PatternDialogState).entities).toEqual(d.entities);
    useStore.getState().openDialog(null);
  });

  // Value: protects=a rectangular pattern's glyph sits on its seed, and its dialog maps alignment and reversal to Center and
  // Flip so OK unchanged keeps every copy and id; fails_when=editPatternDialog drops the left-is-flipped rule or the
  // centre flag, or patternGlyphs puts the glyph elsewhere; why_new=only the circular edit was opened; seam=none;
  // no_claim=direction lines picked in the dialog.
  it("opens a rectangular pattern with its Flip and Center, and OK unchanged moves nothing", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.circleCenter({ center: [5, 5], radius: 2 }, meta(ops, "a hole")));
    must(ops.sketch.patternRectangular({ entities: ["c1"], count: 3, spacing: 10, alignment: "left", count2: 3, spacing2: 8, alignment2: "center", reversed2: true }, meta(ops, "a grid")));
    const sk = ops.sketches().at(-1)!;
    const p = sk.patterns![0]!;
    const centres = () => {
      const v = ops.sketches().at(-1)!;
      return v.patterns![0]!.instances.map((i) => {
        const c = v.curves.find((x) => x.id === i.curves[0]) as { center: string };
        return v.points.find((q) => q.id === c.center)!.pos;
      });
    };
    const before = centres();
    const first = p.instances[0]!.constraints[0]!;
    const seedCentre = (sk.curves.find((c) => c.id === "c1") as { center: string }).center;
    expect(patternGlyphs(sk).get(first)).toEqual({ at: seedCentre, icon: "sketch_rect_pattern" });
    expect(patternGlyphs(sk).get(p.instances[1]!.constraints[0]!)).toBeUndefined();
    const d = editPatternDialog(p);
    expect([d.editing, d.command, d.count, d.spacing, d.count2, d.spacing2]).toEqual([p.id, "sketch.pattern.rectangular", "3", "10 mm", "3", "8 mm"]);
    expect([d.flip, d.centered, d.flip2, d.centered2]).toEqual([true, false, true, true]);
    const call = patternCall(d) as OpCall & { command: string; params: Record<string, unknown> };
    const r = must(ops.execute(call.command, call.params, meta(ops, "OK unchanged")));
    expect(r.created!.curves).toEqual([]);
    const after = centres();
    expect(after).toHaveLength(8);
    after.forEach((q, i) => expectClose(q, before[i]!, 1e-9));
  });

  it("builds the rectangular call, refuses expressions and too many instances, and steps quantities", () => {
    const d = { ...newPatternDialog("sketch.pattern.rectangular", ["l1"]), direction: "l2", count: "3", spacing: "12.5 mm", count2: "2", flip2: true };
    expect(patternCall(d)).toEqual({
      op: "sketch.edit",
      command: "sketch.pattern.rectangular",
      params: { entities: ["l1"], count: 3, spacing: 12.5, count2: 2, spacing2: 20, direction: "l2", direction2: null, alignment: "right", alignment2: "right", reversed: false, reversed2: true },
    });
    expect(patternCall({ ...d, count: "n + 1" })).toContain("not ported");
    expect(patternCall({ ...d, count: "30", count2: "20" })).toContain("at most 500");
    expect(patternCall({ ...d, spacing: "0" })).toContain("non-zero");
    expect(stepCount("5", 1, 1, 10)).toBe("6");
    expect(stepCount("1", -1, 1, 10)).toBeNull();
    expect(stepCount("10", 1, 1, 10)).toBeNull();
    expect(quantityLimit("4")).toBe(125);
    // A pick into Direction must be a line; a second click on it clears it.
    const sk = { curves: [{ id: "l2", type: "line" }, { id: "c1", type: "circle" }] } as never;
    expect(pickIntoPattern({ ...d, input: 1 }, sk, { kind: "skcurve", id: "c1" })).toContain("straight");
    expect(pickIntoPattern({ ...d, input: 1 }, sk, { kind: "skcurve", id: "l2" })).toEqual({ direction: null });
    expect(pickIntoPattern({ ...d, input: 0 }, sk, { kind: "skcurve", id: "c1" })).toEqual({ entities: ["l1", "c1"] });
    // A rectangular pattern of one instance is the original alone (it would leave no glyph to reopen it by).
    expect(patternCall({ ...d, count: "1", count2: "1" })).toContain("at least 2");
    // An edit opens with the exact values (OK sends every field: a rounded one would change the pattern).
    const exact = editPatternDialog({ id: "pat1", entities: ["c1"], kind: { type: "circular", center: "origin", count: 7, angle: 360 / 7, alignment: "right", reversed: false }, instances: [] });
    expect((patternCall(exact) as { params: { angle: number } }).params.angle).toBe(360 / 7);
  });

  // Value: protects=a recorded session track keeps the pattern dialog's events and the replay card names its values;
  // fails_when=parseTrack drops a sketchPattern dialog (no case) or dialogFields returns nothing for it; why_new=/ship
  // testing specialist; seam=parseTrack; no_claim=the card's look.
  it("keeps a pattern dialog in a recorded track", async () => {
    const { dialogFields, parseTrack, serializeTrack } = await import("../src/ui/track.js");
    const dialog = { ...newPatternDialog("sketch.pattern.circular", ["c1"]), center: "origin" };
    const event = { rev: 1, t: 0, kind: "dialog", dialog };
    const text = serializeTrack({ kind: "track", schema: 1, id: "s", started: "2026-11-18T10:00:00.000Z", log: { first: "op-a", from: 0, to: 1 } }, [event] as never);
    const r = parseTrack(text, { first: "op-a", revision: 1 });
    expect(r.ok && r.events).toEqual([event]);
    expect(dialogFields(dialog)).toEqual([["Quantity", "6"], ["Total angle", "360 deg"], ["Entities", "1"]]);
    // A pattern dialog whose picks, active input or flags are the wrong shape is skipped, not opened (/code-review:
    // dialogShapeOk checked the text fields alone).
    for (const bad of [{ direction: 5 }, { center: ["origin"] }, { input: 9 }, { flip: "yes" }, { centered2: undefined }, { editing: 3 }]) {
      const e = { rev: 1, t: 0, kind: "dialog", dialog: { ...dialog, ...bad } };
      const t = serializeTrack({ kind: "track", schema: 1, id: "s", started: "2026-11-18T10:00:00.000Z", log: { first: "op-a", from: 0, to: 1 } }, [e] as never);
      const parsed = parseTrack(t, { first: "op-a", revision: 1 });
      expect(parsed.ok && parsed.events).toEqual([]);
    }
  });
});
