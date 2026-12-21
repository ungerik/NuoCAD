// The demo banner (docs/plans/2026-11-18-construction-replay.md, "Feature demos", D4; owner, 2026-12-14: "the
// information that we are running a demo should be more prominent, with a prominent stop button"): across the top of the
// viewport while a demo plays, its title and step, and one large button for what can be done now. Playing: Stop
// (Space). Stopped: Resume, or Continue from here myself (Take over: the design shown becomes the person's own and the
// rest of the demo is dropped, so it cannot be resumed). At the end: Take over and Watch again. × leaves the demo (Esc).

import { Badge, Button } from "../components/ui/index.js";
import { useExporting } from "../exporting";
import { useStore } from "../store";
import { stopReplay } from "../replay";
import { resumeDemo, stopDemo, takeOverDemo, takeOverRefusal, useDemos, watchDemoAgain } from "../demos";

export function DemoBanner() {
  const playing = useDemos((d) => d.playing);
  const rp = useStore((s) => s.replay);
  // While Export Video records the demo its playback stays as it is, as in the replay bar; × (End Replay) cancels it.
  const exporting = useExporting();
  if (!playing || !rp) return null;
  const total = rp.histories[rp.history].length;
  const atEnd = rp.at >= total;
  const refusal = takeOverRefusal(rp);
  const takeOver = refusal ?? `Open the design as it is now as your own, unsaved design; undo walks back through the demo's steps.${atEnd ? "" : " The rest of the demo is dropped: it cannot be resumed after."}`;
  return (
    <div className={`demo-banner${rp.playing ? " playing" : ""}`} role="region" aria-label="Demo" onPointerDown={(e) => e.stopPropagation()}>
      <Badge variant="default" className="demo-badge">
        {rp.playing && <span className="dot" />}
        {rp.playing ? "Demo playing" : atEnd ? "Demo finished" : "Demo stopped"}
      </Badge>
      <span className="demo-name">{playing.demo.title}</span>
      <span className="demo-step cad-num tabular-nums">
        step {rp.at} of {total}
      </span>
      {rp.playing ? (
        <Button variant="destructive" size="sm" className="demo-btn stop" disabled={exporting} title="Stop the demo at this step, to resume it or to continue yourself from here (Space)" onClick={stopDemo}>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><rect x="1" y="1" width="10" height="10" rx="1.5" fill="currentColor" /></svg>
          Stop
        </Button>
      ) : (
        <>
          {!atEnd && (
            <Button variant="default" size="sm" className="demo-btn primary" disabled={exporting} title="Play the demo on from this step (Space)" onClick={resumeDemo}>
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 1 L11 6 L2 11 Z" fill="currentColor" /></svg>
              Resume
            </Button>
          )}
          <Button variant={atEnd ? "default" : "secondary"} size="sm" className={`demo-btn${atEnd ? " primary" : ""}`} disabled={exporting || refusal !== null} title={takeOver} onClick={() => void takeOverDemo()}>
            {atEnd ? "Take over the design" : "Continue from here myself"}
          </Button>
          {atEnd && (
            <Button variant="secondary" size="sm" className="demo-btn" disabled={exporting} title="Play the demo again from its start" onClick={() => void watchDemoAgain()}>
              Watch again
            </Button>
          )}
        </>
      )}
      <Button variant="ghost-muted" size="icon-sm" className="demo-close" aria-label="Leave the demo" title="Leave the demo, back to your own design (Esc)" onClick={() => void stopReplay()}>
        ×
      </Button>
    </div>
  );
}
