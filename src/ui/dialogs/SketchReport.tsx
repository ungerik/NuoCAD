// The Sketch Report window (ui-egui sketch_report.rs, #6262): sketch.inspect of the sketch that was open when it opened,
// read again whenever the design changes, with Copy JSON for the whole result. A window of its own beside the dialogs,
// so it stays open while the sketch tools edit; Close takes it away and changes nothing in the design.

import { useEffect, useRef, useState } from "react";
import type { Result } from "../../ops/errors";
import type { SketchInspected } from "../../sketch/inspect";
import { Button } from "../components/ui/index.js";
import { REPORT_CLASS, useDialogFocus } from "../shell/focus";
import { useStore } from "../store";
import { reportRows } from "./reportRows";

/** Rows of unconstrained curves and points shown before the list scrolls (sketch_report.rs LIST_ROWS). */
const LIST_ROWS = 8;

export function SketchReportWindow() {
  const sketch = useStore((s) => s.sketchReport);
  const revision = useStore((s) => s.snapshot?.state.revision);
  const [r, setR] = useState<Result<SketchInspected> | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  // At most one read in flight: an inspect queues behind the design's edits and can take seconds on a large sketch, so
  // revisions that arrive meanwhile ask for one more read when it lands, not one each.
  const reading = useRef<{ busy: boolean; again: boolean; live: boolean; sketch: string | null }>({ busy: false, again: false, live: true, sketch: null });
  useEffect(() => {
    const st = reading.current;
    st.sketch = sketch;
    // Closed: a read still in flight is dropped, never shown when the window opens again.
    st.live = sketch !== null;
    if (!sketch) return setR(null);
    const read = () => {
      st.busy = true;
      st.again = false;
      const target = st.sketch;
      if (!target) return void (st.busy = false);
      const landed = (x: Result<SketchInspected> | null) => {
        st.busy = false;
        // The answer is for the sketch it asked about: one for a sketch the window has left is dropped.
        if (!st.live || st.sketch !== target) return st.live && st.sketch ? read() : undefined;
        if (st.again) return read();
        if (x) setR(x);
      };
      // A failed request (the runtime gone) frees the guard, so the next revision reads again.
      useStore.getState().inspectSketch(target).then(landed, () => landed(null));
    };
    if (st.busy) st.again = true;
    else read();
    return () => {
      st.live = false;
    };
  }, [sketch, revision]);
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(ref, sketch !== null);
  if (!sketch) return null;
  return (
    <div ref={ref} className={`dialog ${REPORT_CLASS}`} tabIndex={-1} role="dialog" aria-label="Sketch Report" onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <div className="title">
        <Button variant="unstyled" size="unstyled" className="fold" aria-label={collapsed ? "Expand" : "Collapse"} aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>{collapsed ? "+" : "−"}</Button>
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
            <Button variant="unstyled" size="unstyled" className="btn" onClick={() => useStore.setState({ sketchReport: null })}>
              Close
            </Button>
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
      {unmeasured ? (
        // Past the probe budget nothing was measured: listing every entity as free would read as a finding.
        <div>Not measured which curves and points are fully constrained: the sketch is too large to check point by point.</div>
      ) : loose.length === 0 ? (
        <div>Everything is fully constrained.</div>
      ) : (
        <details open>
          <summary>Not fully constrained ({loose.length})</summary>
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
      <Button variant="unstyled" size="unstyled" className="btn" style={{ marginTop: 6 }} onClick={() => void navigator.clipboard?.writeText(JSON.stringify(v, null, 2))}>
        Copy JSON
      </Button>
    </div>
  );
}
