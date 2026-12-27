// The construction axes and points in the view (ui-egui viewport.rs construction_axis_segments and the construction star at
// 0b976da3): an axis a dashed line across the model, a point a small star of three lines, in the construction geometry's
// colour, lit under the pointer and when selected or picked in a dialog, the one a dialog previews drawn as selected. A
// body in front hides an axis, except while a dialog waits for one; a point shows through the model always. The camera
// sizes them (view/datums.ts), so zooming redraws them.

import { useEffect, useMemo } from "react";
import type { AxisView, PointView } from "../../ops/cadops";
import type { DisplayTessellation } from "../../kernel/types";
import { axisDashes, axisSpan, pointStar, shownDatums, type Segment } from "../../view/datums";
import { sceneBounds, type Bounds } from "../../view/scene";
import { pickedDatums } from "../dialogs/datums";
import { isPlaneDialog } from "../dialogs/planes";
import { useStore } from "../store";
import { useCadTokens } from "../theme/hooks";
import { useOriginSize } from "./ConstructionPlanes";
import { disposeLine, lineSegments } from "./lines";

const NONE: ReadonlyMap<string, DisplayTessellation> = new Map();

/** The box axes are drawn across: of what the view shows, the dialog's preview included. */
function useShownBox(): Bounds | null {
  const snapshot = useStore((s) => s.snapshot);
  const preview = useStore((s) => s.preview?.snapshot);
  const drafts = useStore((s) => s.preview?.meshes ?? NONE);
  const meshes = useStore((s) => s.meshes);
  const hiddenBodies = useStore((s) => s.hiddenBodies);
  return useMemo(() => sceneBounds({ snapshot: snapshot && { ...snapshot, ...preview }, meshes: drafts.size ? new Map([...meshes, ...drafts]) : meshes, hiddenBodies }), [snapshot, preview, drafts, meshes, hiddenBodies]);
}

export function ConstructionLines({ xray }: { xray: boolean }) {
  const axes = useStore((s) => s.preview?.snapshot.axes ?? s.snapshot?.axes);
  const points = useStore((s) => s.preview?.snapshot.points ?? s.snapshot?.points);
  const drafted = useStore((s) => (isPlaneDialog(s.dialog) ? (s.dialog.editing ?? s.preview?.snapshot.result.feature) : undefined));
  const dialog = useStore((s) => s.dialog);
  const hidden = useStore((s) => s.hiddenPlanes);
  const selection = useStore((s) => s.selection);
  const hover = useStore((s) => s.hover);
  const size = useOriginSize();
  const box = useShownBox();
  const picked = useMemo(() => new Set<unknown>(isPlaneDialog(dialog) ? pickedDatums(dialog) : dialog?.kind === "solidPattern" ? [(dialog.axis?.value as { axis?: unknown } | undefined)?.axis] : []), [dialog]);
  // One being edited shows even when its eye is off, and so does one whose browser row is under the pointer.
  const shown = <T extends AxisView | PointView>(all: readonly T[] | undefined, kind: "caxis" | "cpoint"): readonly T[] => [...shownDatums(all, hidden), ...(all ?? []).filter((x) => hidden.has(x.id) && (x.id === drafted || (hover?.kind === kind && hover.step === x.id)))];
  const look = (id: string, kind: "caxis" | "cpoint"): Look =>
    hover?.kind === kind && hover.step === id ? "lit" : id === drafted ? "draft" : picked.has(id) || selection.some((x) => (x.kind === kind || x.kind === "feature") && x.step === id) ? "lit" : "plain";
  return (
    <>
      {shown(axes, "caxis").map((a) => (
        <Dashes key={a.id} at={axisSpan(a, size, box)} size={size} look={look(a.id, "caxis")} xray={xray} />
      ))}
      {shown(points, "cpoint").map((p) => (
        <Star key={p.id} at={p.at} size={size} look={look(p.id, "cpoint")} />
      ))}
    </>
  );
}

/** As it is, under the pointer or selected, or what a dialog makes. */
type Look = "plain" | "lit" | "draft";
const AXIS_WIDTH: Readonly<Record<Look, number>> = { plain: 1.6, lit: 3, draft: 2 };
const POINT_WIDTH: Readonly<Record<Look, number>> = { plain: 2, lit: 4, draft: 4 };

const flat = (segments: readonly Segment[]): number[] => segments.flatMap(([a, b]) => [...a, ...b]);

function Dashes({ at, size, look, xray }: { at: Segment; size: number; look: Look; xray: boolean }) {
  const key = JSON.stringify(at), over = xray || look === "draft";
  return <Lines positions={useMemo(() => flat(axisDashes(at, size)), [key, size])} width={AXIS_WIDTH[look]} lit={look !== "plain"} over={over} />;
}

function Star({ at, size, look }: { at: PointView["at"]; size: number; look: Look }) {
  const key = JSON.stringify(at);
  return <Lines positions={useMemo(() => flat(pointStar(at, size)), [key, size])} width={POINT_WIDTH[look]} lit={look !== "plain"} over />;
}

function Lines({ positions, width, lit, over }: { positions: number[]; width: number; lit: boolean; over: boolean }) {
  const tokens = useCadTokens();
  const color = lit ? tokens.sel_edge : tokens.construction_geom;
  const lines = useMemo(() => lineSegments(positions, { color, width, depthTest: !over }), [positions, color, width, over]);
  useEffect(() => () => disposeLine(lines), [lines]);
  return <primitive object={lines} renderOrder={over ? 7 : 0} />;
}
