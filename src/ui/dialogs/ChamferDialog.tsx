// Chamfer dialog, ported from solidcraft crates/ui-egui/src/dialogs.rs (Kind::Chamfer, which shares Fillet's) at
// 0b976da3: Edges, Chamfer Type (Equal Distance, Two Distances, Distance and Angle), its sizes, Flip where the two faces
// differ, and Corners where three edges can meet (upstream looks whether they do), with live preview. Upstream's Tangent
// Chain box is left out: a chamfer here always follows the chain.

import { useEffect } from "react";
import { Input } from "../components/ui/index.js";
import { designNow, useStore, type Dialog } from "../store";
import { CHAMFER_CORNERS, CHAMFER_TYPES, chamferCall, chamferCorner } from "./calls";
import { Chip, Frame, useApply } from "./Dialogs";

type ChamferDialogState = Extract<Dialog, { kind: "chamfer" }>;

/** Upstream's ui.chamfer_corner_tip and ui.chamfer_corner_equal_only. */
const CORNERS_TIP = "Where three or more chamfered edges meet at a corner, such as the three edges of a box corner.\nMitre: the chamfers run on until they meet in a point.\nChamfer: the corner itself is cut off by a flat face through the ends of the chamfers.";
const CORNERS_EQUAL_ONLY = "A chamfered corner is made for equal-distance chamfers only. Chamfers with two distances or an angle meet in a mitre.";

/** The size as typed, for the timeline: `2 mm`, `2 mm × 5 mm`, `2 mm at 30 deg`. */
const sizeText = (d: ChamferDialogState): string => (d.size === "two" ? `${d.distance} × ${d.distance2}` : d.size === "angle" ? `${d.distance} at ${d.angle}` : d.distance);

export function ChamferDialog({ d }: { d: ChamferDialogState }) {
  const s = useStore.getState();
  const call = chamferCall(d);
  const design = useStore((x) => designNow(x.snapshot?.state));
  useEffect(() => {
    s.requestPreview(typeof call === "string" ? null : call);
    // As Fillet's: an {all} chamfer lists no edges, so a bad size is said there too.
    s.setDialogError(typeof call === "string" && (d.edges.length || d.all !== undefined) ? call : null);
  }, [JSON.stringify(call), design]);
  const apply = async () => {
    if (typeof call === "string" || useStore.getState().busy) return;
    const gen = useStore.getState().dialogGen;
    const r = await s.mutate(call, d.editing ? `edit the chamfer: ${sizeText(d)}` : `chamfer ${d.edges.length} edge${d.edges.length === 1 ? "" : "s"} by ${sizeText(d)}`);
    if (r.ok && r.result.evaluation.status !== "failed" && useStore.getState().dialogGen === gen) s.openDialog(null);
  };
  const ok = useApply(call, () => void apply());
  const field = (label: string, key: "distance" | "distance2" | "angle", first = false) => (
    <>
      <span className="lbl">{label}</span>
      <Input unstyled numeric type="text" aria-label={label} autoFocus={first} value={d[key]} onChange={(e) => s.patchDialog({ [key]: e.target.value })} onFocus={(e) => e.target.select()} />
    </>
  );
  return (
    <Frame title={d.editing ? "EDIT CHAMFER" : "CHAMFER"} ok={ok}>
      <span className="lbl">Edges</span>
      <Chip
        text={d.all !== undefined ? "All edges" : d.edges.length ? `${d.edges.length} selected` : "Select"}
        filled={d.all !== undefined || d.edges.length > 0}
        active
        title={d.all !== undefined ? "every edge of the body as it stands when the chamfer runs (clear to pick edges instead)" : "click edges in the viewport (click again to remove); the edges that run smoothly on from one are cut with it"}
        onClear={() => s.patchDialog({ edges: [] })}
      />
      <span className="lbl">Chamfer Type</span>
      <select aria-label="Chamfer Type" value={d.size} onChange={(e) => s.patchDialog({ size: e.target.value as ChamferDialogState["size"] })}>
        {Object.entries(CHAMFER_TYPES).map(([size, label]) => (
          <option key={size} value={size}>
            {label}
          </option>
        ))}
      </select>
      {field("Distance", "distance", true)}
      {d.size === "two" && field("Distance 2", "distance2")}
      {d.size === "angle" && field("Angle", "angle")}
      {d.size !== "equal" && (
        <>
          <span className="lbl">Flip</span>
          <input
            type="checkbox"
            aria-label="Flip"
            title="Distance runs along the face that faces up most; Flip measures it along the other face"
            checked={d.flip}
            onChange={(e) => s.patchDialog({ flip: e.target.checked })}
            style={{ justifySelf: "start" }}
          />
        </>
      )}
      {(d.all !== undefined || d.edges.length > 2 || d.corner === "chamfer") && (
        <>
          <span className="lbl">Corners</span>
          <select
            aria-label="Corners"
            title={d.size === "equal" ? CORNERS_TIP : CORNERS_EQUAL_ONLY}
            disabled={d.size !== "equal" && d.cornerWas !== "flat"}
            value={chamferCorner(d)}
            onChange={(e) => s.patchDialog({ corner: e.target.value as ChamferDialogState["corner"] })}
          >
            {Object.entries(CHAMFER_CORNERS).map(([corner, label]) => (
              <option key={corner} value={corner}>
                {label}
              </option>
            ))}
          </select>
        </>
      )}
    </Frame>
  );
}
