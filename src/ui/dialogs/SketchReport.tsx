// The Sketch Report window (ui-egui sketch_report.rs, #6262): sketch.inspect of the sketch that was open when it opened,
// read again whenever the design changes, with Copy JSON for the whole result. A window of its own beside the dialogs,
// so it stays open while the sketch tools edit; Close takes it away and changes nothing in the design.

import { useEffect, useState } from "react";
import type { Result } from "../../ops/errors";
import type { SketchInspected } from "../../sketch/inspect";
import { useStore } from "../store";
import { reportRows } from "./reportRows";

/** Rows of unconstrained curves and points shown before the list scrolls (sketch_report.rs LIST_ROWS). */
const LIST_ROWS = 8;

export function SketchReportWindow() {
  const sketch = useStore((s) => s.sketchReport);
  const revision = useStore((s) => s.snapshot?.state.revision);
  const [r, setR] = useState<Result<SketchInspected> | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    if (!sketch) return setR(null);
    let live = true;
    void useStore.getState().inspectSketch(sketch).then((x) => live && setR(x));
    return () => {
      live = false;
    };
  }, [sketch, revision]);
  if (!sketch) return null;
  return (
    <div className="dialog report-window" onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <div className="title">
        <button className="fold" onClick={() => setCollapsed(!collapsed)}>{collapsed ? "+" : "−"}</button>
        <span>SKETCH REPORT</span>
      </div>
      {!collapsed && (
        <>
          <div className="body">
            {r && !r.ok && <div className="error full">{r.error.what}</div>}
            {r?.ok && <ReportBody v={r.value} />}
          </div>
          <div className="footer">
            <span className="spacer" />
            <button className="btn" onClick={() => useStore.setState({ sketchReport: null })}>
              Close
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function ReportBody({ v }: { v: SketchInspected }) {
  const { rows, loose, unmeasured } = reportRows(v);
  return (
    <div className="measures sketch-report">
      {rows.map(([k, x]) => (
        <div key={k}>
          <span className="k">{k}</span>
          {x}
        </div>
      ))}
      {loose.length === 0 ? (
        <div>Everything is fully constrained.</div>
      ) : (
        <details open>
          <summary title={unmeasured ? "not measured: the sketch is too large" : undefined}>Not fully constrained ({loose.length})</summary>
          <div style={{ maxHeight: LIST_ROWS * 18, overflowY: "auto" }}>
            {loose.map(([k, id]) => (
              <div key={`${k}:${id}`}>
                <span className="k">{k}</span>
                {id}
              </div>
            ))}
          </div>
        </details>
      )}
      <button className="btn" style={{ marginTop: 6 }} onClick={() => void navigator.clipboard?.writeText(JSON.stringify(v, null, 2))}>
        Copy JSON
      </button>
    </div>
  );
}
