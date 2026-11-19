// What Project, Intersect or Include 3D would take under the pointer (sketch_tools.rs ModelRef hover): another sketch's
// curve traced, or a corner or point ringed, in the projected-geometry colour, with its name beside it. Model edges and
// faces light through the viewport's own hover.

import { useEffect, useReducer } from "react";
import { useStore } from "../store";
import { camera } from "../viewport/camera";
import { isReferenceTool, useReference } from "./reference";

export function ReferenceOverlay() {
  const hover = useReference((s) => s.hover);
  const tool = useStore((s) => s.tool);
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => camera.subscribe(tick), []);
  // A tool that ends leaves nothing lit.
  useEffect(() => {
    if (!isReferenceTool(tool)) useReference.setState({ hover: null });
  }, [tool]);
  if (!hover || !isReferenceTool(tool)) return null;
  return (
    <>
      <svg style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
        {hover.polyline ? (
          <polyline points={hover.polyline.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke="var(--sketch_projected)" strokeWidth={3} />
        ) : (
          <circle cx={hover.x} cy={hover.y} r={6} fill="none" stroke="var(--sketch_projected)" strokeWidth={2} />
        )}
      </svg>
      <div className="snaplabel" style={{ left: hover.x + 12, top: hover.y - 24 }}>
        {hover.label}
      </div>
    </>
  );
}
