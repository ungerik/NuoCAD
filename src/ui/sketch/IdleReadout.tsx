// The idle cursor readout (readout.ts): with a sketch open and no tool running, the pointer's place on the sketch beside
// it, in text_dim at the size of the tools' readout.

import { useStore } from "../store";
import { idlePoint, READOUT, readoutText, useIdlePointer } from "./readout";
import { activeSketch, projector, toSketch } from "./tools";

export function IdleReadout() {
  const at = useIdlePointer((s) => s.at);
  const tool = useStore((s) => s.tool);
  useStore((s) => s.snapshot);
  const sk = activeSketch();
  if (!at || tool || !sk) return null;
  const p = idlePoint(sk, projector(sk), at.x, at.y, toSketch(sk, at.x, at.y));
  if (!p) return null;
  return (
    <div className="coords" style={{ left: at.x + READOUT.x, top: at.y + READOUT.y }}>
      {readoutText(p)}
    </div>
  );
}
