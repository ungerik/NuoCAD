// The progress window of Vectorize with Unlimited-SVG (src/ui/vectorize.ts): the canvas, the provider, the time since it
// started and what the provider says (queued, drawing, how much so far), with Cancel; a failure's message with what to
// do; or, with no provider set up, a link to Preferences › Compute. A floating panel apart from the CAD dialogs, so no
// session track records it.

import { useEffect, useState } from "react";
import { Button } from "../components/ui/index.js";
import { openPreferences } from "./prefsPages";
import { cancelVectorize, closeVectorize, elapsedText, useVectorize, vectorizeCanvas } from "../vectorize";

export function VectorizeDialog() {
  const v = useVectorize();
  const [now, setNow] = useState(() => Date.now());
  const ticking = v.open && (v.stage === "preparing" || v.stage === "running");
  useEffect(() => {
    if (!ticking) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ticking]);
  if (!v.open) return null;
  const p = v.progress;
  const amount = p?.tokens ? `${p.tokens.toLocaleString()} tokens${p.chars ? `, ${Math.round(p.chars / 1024).toLocaleString()} kB of SVG` : ""}` : p?.fraction !== undefined ? `${Math.round(p.fraction * 100)} %` : null;
  return (
    <div className="voicepanel vectorize" role="dialog" aria-label="Vectorize with Unlimited-SVG" onPointerDown={(e) => e.stopPropagation()}>
      <div className="title">Vectorize with Unlimited-SVG</div>
      <div className="body">
        <span className="lbl">Canvas</span>
        <span className="full-rest">{v.name}</span>
        {v.stage === "setup" ? (
          <>
            <span className="hint full" role="alert">{v.error?.text}</span>
            <span className="hint full">
              Unlimited-SVG runs on a GPU: a Hugging Face Endpoint you deploy, the free (queued) Hugging Face Space, or your own
              machine through the local bridge. Choose one in Preferences › Compute.
            </span>
          </>
        ) : (
          <>
            <span className="lbl">Runs on</span>
            <span className="full-rest">{v.host}</span>
            {v.stage !== "failed" && (
              <>
                <span className="lbl">Elapsed</span>
                <span className="full-rest elapsed cad-num tabular-nums" aria-live="off">{elapsedText(Math.max(0, now - v.startedAt))}</span>
                <span className="full status" aria-live="polite">{p?.message ?? "Starting…"}{amount ? ` (${amount})` : ""}</span>
                <span className="hint full">A large drawing takes minutes. The drawing opens in Insert SVG when it is done, placed on the picture.</span>
              </>
            )}
            {v.stage === "failed" && <div className="error full" role="alert">{v.error?.text}</div>}
          </>
        )}
      </div>
      <div className="footer">
        {v.stage === "setup" && (
          <Button
            variant="default"
            size="xs"
            className="btn ok"
            onClick={() => {
              closeVectorize();
              openPreferences("Compute");
            }}
          >
            Open Compute Preferences…
          </Button>
        )}
        {v.stage === "failed" && (
          <>
            {(v.error?.code === "auth" || v.error?.code === "not_configured" || v.error?.code === "network") && (
              <Button
                variant="secondary"
                size="xs"
                className="btn"
                onClick={() => {
                  closeVectorize();
                  openPreferences("Compute");
                }}
              >
                Compute Preferences…
              </Button>
            )}
            <Button variant="secondary" size="xs" className="btn" onClick={() => v.canvas && void vectorizeCanvas(v.canvas)}>
              Try Again
            </Button>
          </>
        )}
        <Button
          variant={v.stage === "failed" || v.stage === "setup" ? "secondary" : "default"}
          size="xs"
          className={`btn${v.stage === "failed" || v.stage === "setup" ? "" : " ok"}`}
          onClick={() => (v.stage === "failed" || v.stage === "setup" ? closeVectorize() : cancelVectorize())}
        >
          {v.stage === "failed" || v.stage === "setup" ? "Close" : "Cancel"}
        </Button>
      </div>
    </div>
  );
}
