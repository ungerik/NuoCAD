// What a solidcraft design lost on its way into NuoCAD (src/ui/importReport.ts): the features left out, each with the
// reason, and those that came out different. Modal in the Preferences frame as About is; Esc closes it.

import { useEffect, useRef } from "react";
import { Button } from "../components/ui/button.js";
import { closeImportReport, reportText, useImportReport } from "../importReport";

export function ImportReportWindow() {
  const shown = useImportReport((s) => s.shown);
  const backdrop = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const own = backdrop.current;
    if (!shown || !own?.parentElement) return;
    const before = document.activeElement;
    const others = [...own.parentElement.children].filter((c) => c !== own && !c.hasAttribute("inert"));
    for (const c of others) c.setAttribute("inert", "");
    close.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") e.preventDefault(), closeImportReport();
      e.stopPropagation();
    };
    addEventListener("keydown", key, true);
    return () => {
      removeEventListener("keydown", key, true);
      for (const c of others) c.removeAttribute("inert");
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, [shown]);
  if (!shown) return null;
  const { file, report: r } = shown;
  return (
    <div ref={backdrop} className="prefs-backdrop" onPointerDown={(e) => e.target === e.currentTarget && closeImportReport()}>
      <div className="prefs import-report" role="dialog" aria-modal="true" aria-label="Opened from solidcraft">
        <div className="prefs-title">
          <span>Opened from solidcraft</span>
          <Button ref={close} variant="unstyled" size="unstyled" className="prefs-close" title="Close (Esc)" aria-label="Close" onClick={closeImportReport}>
            ×
          </Button>
        </div>
        <div className="about-body">
          <p>
            {r.converted} of the {r.features} features of {file} {r.converted === 1 ? "is" : "are"} in the design, as steps you can edit. The file itself stays as it is: Save asks where to keep the NuoCAD design.
          </p>
          {r.left_out.length > 0 && (
            <section aria-label="Left out">
              <h3>Left out ({r.left_out.length})</h3>
              <ul>
                {r.left_out.map((x, i) => (
                  <li key={i}>
                    <b>{x.feature}</b> <span className="about-version">{x.type.replaceAll("_", " ")}</span>: {x.why}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {r.changed.length > 0 && (
            <section aria-label="Different">
              <h3>Different ({r.changed.length})</h3>
              <ul>
                {r.changed.map((x, i) => (
                  <li key={i}>
                    <b>{x.feature}</b>: {x.what}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        <div className="prefs-footer">
          <Button variant="unstyled" size="unstyled" className="btn" onClick={() => void navigator.clipboard?.writeText(reportText(file, r))}>
            Copy
          </Button>
          <span className="spacer" />
          <Button variant="unstyled" size="unstyled" className="btn ok" onClick={closeImportReport}>
            Close
          </Button>
        </div>
      </div>
    </div>
  );
}
