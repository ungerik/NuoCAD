// The demo banner (docs/plans/2026-11-18-construction-replay.md, "Feature demos", D4; owner, 2026-12-14: "the
// information that we are running a demo should be more prominent, with a prominent stop button"): across the top of the
// viewport while a demo plays, its title and step, and one large button for what can be done now. Playing: Stop
// (Space). Stopped: Resume, or Continue from here myself (Take over: the design shown becomes the person's own and the
// rest of the demo is dropped, so it cannot be resumed). At the end: Take over and Watch again. × leaves the demo (Esc).
//
// A design a link opened to be played or viewed (docs/plans/2026-12-27-design-links.md) has the same banner in its own
// words. Presented without the app around it (`ui=none`), it shows a small NuoCAD button instead, which brings the app
// back, and the banner only while there is something to click (it waits, or was stopped).

import logo from "../assets/brand/logo.svg";
import { Badge, Button } from "../components/ui/index.js";
import { useExporting } from "../exporting";
import { useStore } from "../store";
import { stopReplay } from "../replay";
import { leaveBare, playViewed, resumeDemo, stopDemo, takeOverDemo, takeOverRefusal, useDemos, watchDemoAgain } from "../demos";

export function DemoBanner() {
  const playing = useDemos((d) => d.playing);
  const rp = useStore((s) => s.replay);
  // While Export Video records the demo its playback stays as it is, as in the replay bar; × (End Replay) cancels it.
  const exporting = useExporting();
  if (!playing || !rp) return null;
  const total = rp.histories[rp.history].length;
  const atEnd = rp.at >= total;
  const { kind, view, bare } = playing.watch;
  const demo = kind === "demo";
  if (bare && (rp.playing || view || atEnd)) return <BareButton />;
  const refusal = takeOverRefusal(rp);
  const takeOver = refusal ?? `Open the design as it is now as your own, unsaved design; undo walks back through ${demo ? "the demo's" : "its"} steps.${atEnd ? "" : ` The rest ${demo ? "of the demo " : ""}is dropped: it cannot be resumed after.`}`;
  /** A linked design that waits for a click to begin. */
  const fresh = rp.at === 0 && !demo;
  const state = view ? "Viewing" : rp.playing ? "playing" : atEnd ? "finished" : fresh ? "ready" : "stopped";
  const it = demo ? "demo" : "design";
  return (
    <>
    {bare && <BareButton />}
    <div className={`demo-banner${rp.playing ? " playing" : ""}`} role="region" aria-label={demo ? "Demo" : "Linked design"} onPointerDown={(e) => e.stopPropagation()}>
      <Badge variant="default" className="demo-badge">
        {rp.playing && <span className="dot" />}
        {demo && !view ? `Demo ${state}` : state[0]!.toUpperCase() + state.slice(1)}
      </Badge>
      <span className="demo-name">{playing.demo.title}</span>
      {!(view && atEnd) && (
        <span className="demo-step cad-num tabular-nums">
          step {rp.at} of {total}
        </span>
      )}
      {view ? (
        <>
          <Button variant="unstyled" size="unstyled" className="demo-btn primary" disabled={exporting || refusal !== null} title={takeOver} onClick={() => void takeOverDemo()}>
            Edit a copy
          </Button>
          <Button variant="unstyled" size="unstyled" className="demo-btn" disabled={exporting} title="Play how the design was built, step by step" onClick={() => void playViewed()}>
            Watch how it was built
          </Button>
        </>
      ) : rp.playing ? (
        <Button variant="unstyled" size="unstyled" className="demo-btn stop" disabled={exporting} title={`Stop the ${it} at this step, to resume it or to continue yourself from here (Space)`} onClick={stopDemo}>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><rect x="1" y="1" width="10" height="10" rx="1.5" fill="currentColor" /></svg>
          Stop
        </Button>
      ) : (
        <>
          {!atEnd && (
            <Button variant="unstyled" size="unstyled" className="demo-btn primary" disabled={exporting} title={fresh ? `Play the ${it} (Space)` : `Play the ${it} on from this step (Space)`} onClick={resumeDemo}>
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 1 L11 6 L2 11 Z" fill="currentColor" /></svg>
              {fresh ? "Play" : "Resume"}
            </Button>
          )}
          <Button variant="unstyled" size="unstyled" className={`demo-btn${atEnd ? " primary" : ""}`} disabled={exporting || refusal !== null} title={takeOver} onClick={() => void takeOverDemo()}>
            {atEnd ? "Take over the design" : "Continue from here myself"}
          </Button>
          {atEnd && (
            <Button variant="unstyled" size="unstyled" className="demo-btn" disabled={exporting} title={`Play the ${it} again from its start`} onClick={() => void watchDemoAgain()}>
              Watch again
            </Button>
          )}
        </>
      )}
      <Button variant="unstyled" size="unstyled" className="demo-close" aria-label={`Leave the ${it}`} title={`Leave the ${it}, back to your own design (Esc)`} onClick={() => void stopReplay()}>
        ×
      </Button>
    </div>
    </>
  );
}

/** What stays of NuoCAD around a design presented without the app: a button that brings the app back. */
function BareButton() {
  return (
    <Button variant="unstyled" size="unstyled" className="bare-button" title="Show the whole app" onPointerDown={(e) => e.stopPropagation()} onClick={leaveBare}>
      <img src={logo} alt="" draggable={false} />
      NuoCAD
    </Button>
  );
}
