// "Recover unsaved design?" (src/ui/autosave.ts; ui-egui recovery_ui.rs): the designs a crash or a closed tab left unsaved,
// each with Recover and Discard; Later (also Esc) keeps them for the next start. Modal in the Preferences frame as
// ImportReportWindow is.

import { useEffect, useRef, useState } from "react";
import { Button } from "../components/ui/button.js";
import { ago, closeRecovery, confirmDiscard, discardCopies, placeName, recoverDesign, useRecovery } from "../autosave";
import type { KeptCopy } from "../keptCopies";
import { errorText } from "../../util/error";

export function RecoveryWindow() {
  const open = useRecovery((s) => s.open);
  return open ? <Recovery /> : null;
}

function Recovery() {
  const copies = useRecovery((s) => s.copies);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const later = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const own = backdrop.current;
    if (!own?.parentElement) return;
    const before = document.activeElement;
    const others = [...own.parentElement.children].filter((c) => c !== own && !c.hasAttribute("inert"));
    for (const c of others) c.setAttribute("inert", "");
    later.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") e.preventDefault(), closeRecovery();
      e.stopPropagation();
    };
    addEventListener("keydown", key, true);
    return () => {
      removeEventListener("keydown", key, true);
      for (const c of others) c.removeAttribute("inert");
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  const run = async (work: () => Promise<string | null>) => {
    setBusy(true);
    setError(null);
    setError(await work().catch(errorText));
    setBusy(false);
  };
  const recover = (c: KeptCopy) =>
    run(async () => {
      const r = await recoverDesign(c.id);
      if (!r) return null;
      if ("error" in r) return `${c.name}: ${r.error}`;
      closeRecovery();
      return null;
    });
  const discard = (which: readonly KeptCopy[]) =>
    run(async () => {
      if (confirmDiscard(which)) await discardCopies(which.map((c) => c.id));
      return null;
    });

  return (
    <div ref={backdrop} className="prefs-backdrop">
      <div className="prefs import-report recovery" role="dialog" aria-modal="true" aria-label="Recover unsaved design?">
        <div className="prefs-title">
          <span>{copies.length ? "Recover unsaved design?" : "Recover Unsaved Designs"}</span>
          <Button variant="unstyled" size="unstyled" className="prefs-close" title="Later (Esc)" aria-label="Close" onClick={closeRecovery}>
            ×
          </Button>
        </div>
        <div className="about-body">
          <p>{copies.length ? `NuoCAD closed before ${copies.length === 1 ? "this design was" : "these designs were"} saved. The last changes were kept on this computer.` : "There is nothing to recover: no design was left with unsaved changes."}</p>
          {error && (
            <p className="recovery-error" role="alert">
              {error}
            </p>
          )}
          <ul>
            {copies.map((c) => (
              <li key={c.id}>
                <div>
                  <b>{c.name}</b>
                  <div className="about-version">
                    {placeName(c.place) ?? "never saved"} · {c.steps} {c.steps === 1 ? "step" : "steps"} · {ago(c.at)}
                  </div>
                </div>
                <Button variant="unstyled" size="unstyled" className="btn ok" disabled={busy} aria-label={`Recover ${c.name}`} onClick={() => void recover(c)}>
                  Recover
                </Button>
                <Button variant="unstyled" size="unstyled" className="btn" disabled={busy} aria-label={`Discard ${c.name}`} onClick={() => void discard([c])}>
                  Discard
                </Button>
              </li>
            ))}
          </ul>
        </div>
        <div className="prefs-footer">
          {copies.length > 1 && (
            <Button variant="unstyled" size="unstyled" className="btn" disabled={busy} onClick={() => void discard(copies)}>
              Discard All…
            </Button>
          )}
          <span className="spacer" />
          <Button ref={later} variant="unstyled" size="unstyled" className="btn" onClick={closeRecovery}>
            {copies.length ? "Later" : "Close"}
          </Button>
        </div>
      </div>
    </div>
  );
}
