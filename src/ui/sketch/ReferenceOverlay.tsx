// What Project, Intersect or Include 3D would take under the pointer (sketch_tools.rs ModelRef hover): another sketch's
// curve traced, or a corner or point ringed, in the projected-geometry colour, with its name beside it. Model edges and
// faces light through the viewport's own hover. The constraint tools ring a body's corner or an edge's middle the same
// way, and the ones picked in the accent colour.

import { useEffect, useReducer } from "react";
import { isPlaneDialog } from "../dialogs/planes";
import { picksLine } from "../dialogs/solidPattern";
import { useStore } from "../store";
import { camera } from "../viewport/camera";
import { project } from "../viewport/view";
import { isReferenceTool, pickedModel, takesModelPicks, useReference } from "./reference";
import { useTool } from "./tools";

export function ReferenceOverlay() {
  const hover = useReference((s) => s.hover);
  const tool = useStore((s) => s.tool);
  const picks = useTool((s) => s.picks);
  const bodies = useStore((s) => s.snapshot?.bodies);
  // Offset Plane, Plane at Angle and the patterns light the sketch line or point they would take (viewport/planePick.ts),
  // Split Body the curve (splitPick.ts).
  const choosing = useStore((s) => isPlaneDialog(s.dialog) || picksLine(s.dialog) || s.dialog?.kind === "splitBody");
  const shows = isReferenceTool(tool) || takesModelPicks(tool) || choosing;
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => camera.subscribe(tick), []);
  // A tool or dialog that ends leaves nothing lit.
  useEffect(() => {
    if (!shows) useReference.setState({ hover: null });
  }, [shows]);
  const picked = takesModelPicks(tool) && bodies ? pickedModel(picks, bodies).points.map((p) => project([...p])) : [];
  if (!shows || (!hover && !picked.length)) return null;
  return (
    <>
      <svg style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
        {picked.map((p, i) => (
          <circle key={i} cx={p.x} cy={p.y} r={6} fill="none" stroke="var(--accent)" strokeWidth={2} />
        ))}
        {hover && (hover.polyline ? (
          <polyline points={hover.polyline.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke="var(--sketch_projected)" strokeWidth={3} />
        ) : (
          <circle cx={hover.x} cy={hover.y} r={6} fill="none" stroke="var(--sketch_projected)" strokeWidth={2} />
        ))}
      </svg>
      {hover && (
        <div className="snaplabel" style={{ left: hover.x + 12, top: hover.y - 24 }}>
          {hover.label}
        </div>
      )}
    </>
  );
}
