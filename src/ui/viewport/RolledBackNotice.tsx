// Over the view while the history is rolled back (docs/plans/2027-01-01-agent-command-interfaces.md, "Rolling the history
// back in the app"): how much of the design is left out, where new features go, and the way back to the end.

import { leftOut, markerHeld, moveMarker } from "../shell/historyMarker";
import { useStore } from "../store";

export function RolledBackNotice() {
  const snap = useStore((s) => s.snapshot), replay = useStore((s) => s.replay);
  const at = snap?.state.rolledBack;
  if (!at || replay) return null;
  const held = markerHeld(snap);
  return (
    <div className="rollback-notice" role="status" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <span>{`History rolled back: ${leftOut(at)}. New features go in ${at.after ? `after ${at.after.name}` : "at the start"}.`}</span>
      <button className="wheel-hint-btn primary" disabled={held !== null} title={held ?? "Show the complete design again"} onClick={() => void moveMarker("timeline.roll_to_end")}>
        Roll to End
      </button>
    </div>
  );
}
