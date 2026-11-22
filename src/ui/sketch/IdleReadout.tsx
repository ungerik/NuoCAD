// The idle cursor readout (readout.ts), ported from ui-egui sketch_cursor_readout.rs: with a sketch open and no tool
// running, the pointer's place on the sketch beside it, in text_dim at the size of the tools' readout.
// Upstream read at solidcraft 578451de (ATTRIBUTION.md).

import { useStore } from "../store";
import { idlePoint, READOUT, readoutText, useIdlePointer } from "./readout";
import { activeSketch, hidesLinked, projector, toSketch } from "./tools";

export function IdleReadout() {
  const at = useIdlePointer((s) => s.at);
  const tool = useStore((s) => s.tool);
  useStore((s) => s.snapshot);
  useStore((s) => s.hiddenProjected);
  const sk = activeSketch();
  if (!at || tool || !sk) return null;
  const p = idlePoint(sk, projector(sk), at.x, at.y, toSketch(sk, at.x, at.y), hidesLinked(sk));
  if (!p) return null;
  return (
    <div className="coords" style={{ left: at.x + READOUT.x, top: at.y + READOUT.y }}>
      {readoutText(p)}
    </div>
  );
}
