// The Insert SVG dialog's ghost: the drawing as the insert would place it, on the sketch plane, in the preview colour
// for a sketch (preview_sketch), drawn over the model. The dialog works it out (dialogs/insertSvg.ts useInsertGhost).

import { useThree } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import { useInsertGhost } from "../dialogs/insertSvg";
import { useCadTokens } from "../theme/hooks";
import { disposeLine, lineSegments } from "./lines";
import { toWorld } from "./scene";

export function InsertSvgGhost() {
  const ghost = useInsertGhost((x) => x.ghost);
  const cadTokens = useCadTokens();
  const invalidate = useThree((s) => s.invalidate);
  const line = useMemo(() => {
    if (!ghost || !ghost.polylines.length) return null;
    const pos: number[] = [];
    for (const poly of ghost.polylines) {
      for (let i = 1; i < poly.length; i++) {
        const a = toWorld(ghost.frame, poly[i - 1]!), b = toWorld(ghost.frame, poly[i]!);
        pos.push(a.x, a.y, a.z, b.x, b.y, b.z);
      }
    }
    if (!pos.length) return null;
    const l = lineSegments(pos, { color: cadTokens.preview_sketch, width: 1.5, opacity: 0.85, depthTest: false });
    l.renderOrder = 9;
    return l;
  }, [ghost, cadTokens.preview_sketch]);
  useEffect(() => {
    invalidate();
    return () => {
      if (line) disposeLine(line);
      invalidate();
    };
  }, [line, invalidate]);
  return line ? <primitive object={line} /> : null;
}
