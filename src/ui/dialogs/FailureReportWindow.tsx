// What the geometry kernel says of something it could not build (src/ui/failureReport.ts): the error's sentence, the
// kernel's record of it, and a file to report it with. Modal in the Preferences frame as About is; Esc closes it.

import { useRef } from "react";
import { Button } from "../components/ui/button.js";
import { closeFailureReport, recordRows, saveFailureReport, useFailureReport } from "../failureReport";
import { useModal } from "./modal";

export function FailureReportWindow() {
  const r = useFailureReport((s) => s.shown);
  const close = useRef<HTMLButtonElement>(null);
  const backdrop = useModal(r !== null, close, closeFailureReport);
  const of = r?.failures.find((f) => f.step === r.step);
  if (!r || !of) return null;
  return (
    <div ref={backdrop} className="prefs-backdrop" onPointerDown={(e) => e.target === e.currentTarget && closeFailureReport()}>
      <div className="prefs import-report" role="dialog" aria-modal="true" aria-label="Kernel failure report">
        <div className="prefs-title">
          <span>Kernel failure report</span>
          <Button ref={close} variant="unstyled" size="unstyled" className="prefs-close" title="Close (Esc)" aria-label="Close" onClick={closeFailureReport}>
            ×
          </Button>
        </div>
        <div className="about-body">
          <p>
            {of.step === null ? "The last change that was refused" : `Step ${of.step}`} <span className="about-version">{of.command}</span>: {of.what}
          </p>
          {recordRows(of.kernel).map((row) => (
            <section key={row.name} aria-label={row.name}>
              <h3>{row.name}</h3>
              <ul>
                {row.says.map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            </section>
          ))}
          <p>The report file holds {r.again ? "the geometry the kernel failed on" : "the whole design with its files"}, so that whoever gets it can look into the fault. NuoCAD sends it nowhere.</p>
        </div>
        <div className="prefs-footer">
          <Button variant="unstyled" size="unstyled" className="btn" onClick={() => void saveFailureReport(r)}>
            Save Report…
          </Button>
          <span className="spacer" />
          <Button variant="unstyled" size="unstyled" className="btn ok" onClick={closeFailureReport}>
            Close
          </Button>
        </div>
      </div>
    </div>
  );
}
