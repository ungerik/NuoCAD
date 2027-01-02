// COMPARE BODIES (NuoCAD's own dialog over inspect.compare; upstream lists the command in INSPECT without one): the two
// bodies, the tolerance and Compute; how the second differs from the first, how far apart their surfaces are, and each
// place where only one has material, shown in the view and alone when its row is clicked. It moves nothing: Move/Copy
// lines the bodies up first. The logic is src/ui/compareBodies.ts.

import { useEffect, useRef, useState } from "react";
import type { CompareResult } from "../../ops/commands/inspect.compare";
import { compareGroups, compareHeadline, compareOverlay, furtherPlaces, runCompare } from "../compareBodies";
import { Button, Input } from "../components/ui/index.js";
import { rolledTo, useStore, type CompareBodiesState } from "../store";
import { Chip, Frame } from "./Dialogs";

export function CompareBodiesDialog({ d }: { d: CompareBodiesState }) {
  const s = useStore.getState();
  const revision = useStore((x) => x.snapshot?.state.revision ?? 0), back = useStore(rolledTo);
  const further = furtherPlaces(d, useStore((x) => x.snapshot?.bodies) ?? []);
  const [shown, setShown] = useState<{ result: CompareResult; revision: number; of: string } | null>(null);
  const [running, setRunning] = useState(false);
  // The dialog may be closed, or asked again, while a comparison runs: only the last one's answer is shown.
  const run = useRef(0);
  useEffect(() => () => void (run.current = -1), []);
  const asked = JSON.stringify([d.a, d.b, d.tolerance]);
  const now = useRef(asked);
  now.current = asked;
  const compute = async () => {
    const mine = ++run.current;
    setRunning(true);
    const r = await runCompare(d);
    if (run.current !== mine) return;
    setRunning(false);
    if ("error" in r) {
      // Of something else than the fields ask by now: nobody is waiting for it.
      if (now.current !== asked) return;
      setShown(null);
      return s.setDialogError(r.error);
    }
    s.setDialogError(null);
    s.patchDialog({ region: null });
    setShown({ ...r, of: asked });
  };
  // A result stays for the design it was for: a change (an undo, an agent's edit) compares again, unless the fields ask
  // something else by now, which waits for Compute.
  useEffect(() => {
    if (shown && shown.of === asked && shown.revision !== revision) void compute();
  }, [revision]);
  useEffect(() => {
    if (shown && shown.of === asked) void compute();
  }, [back]);
  // Other bodies, another tolerance, or a design changed while the comparison ran: the result no longer answers what is
  // asked, and its places leave the view.
  const r = shown && shown.of === asked && shown.revision === revision ? shown.result : null;
  const outdated = shown !== null && shown.of === asked && shown.revision !== revision;
  useEffect(() => {
    s.setOverlay(r && shown ? compareOverlay(r, shown.revision, d.region) : null);
  }, [r, d.region]);
  return (
    <Frame title="COMPARE BODIES" cancelLabel="Close">
      <span className="lbl">First</span>
      <Chip text={d.a ?? "Select"} filled={d.a !== null} active={d.active === "a"} title="the body to compare with, such as the original: click it in the viewport or the browser" onClear={() => s.patchDialog({ a: null, active: "a", region: null })} onActivate={() => s.patchDialog({ active: "a" })} />
      <span className="lbl">Second</span>
      <Chip text={d.b ?? "Select"} filled={d.b !== null} active={d.active === "b"} title="the body compared, such as the changed or imported part: click it in the viewport or the browser" onClear={() => s.patchDialog({ b: null, active: "b", region: null })} onActivate={() => s.patchDialog({ active: "b" })} />
      <span className="lbl">Tolerance</span>
      <Input unstyled numeric value={d.tolerance} aria-label="Tolerance" title="surfaces closer than this (mm) agree" onChange={(e) => s.patchDialog({ tolerance: e.target.value })} onKeyDown={(e) => e.key === "Enter" && (e.stopPropagation(), void compute())} />
      {!r && <span className="hint full">{outdated ? "The design changed during the comparison: compute it again." : "Compares the bodies where they stand. Line them up first with Move/Copy."}</span>}
      {further && <span className="hint full">{further}</span>}
      <Button variant="unstyled" size="unstyled" className="btn full" disabled={running || !d.a || !d.b} onClick={() => void compute()}>
        {running ? "Comparing…" : "Compute"}
      </Button>
      {r && !running && (
        <>
          <span className="full" role="status">{compareHeadline(r)}</span>
          <div className="full results compare-results" role="group" aria-label="Comparison results">
            {compareGroups(r).map((g, i) => (
              <div key={i} className={`group ${g.severity}`}>
                <div className="head">{g.label}</div>
                {g.rows.map((row, k) =>
                  row.region !== undefined ? (
                    <button key={k} type="button" className="row place" title={row.help} aria-pressed={d.region === row.region} onClick={() => s.patchDialog({ region: d.region === row.region ? null : row.region! })}>
                      <span>{row.label}</span>
                      <span>{row.value}</span>
                    </button>
                  ) : (
                    <div key={k} className="row" title={row.help}>
                      <span className={row.value ? "" : "warning"}>{row.label}</span>
                      {row.value && <span>{row.value}</span>}
                    </div>
                  ),
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </Frame>
  );
}
