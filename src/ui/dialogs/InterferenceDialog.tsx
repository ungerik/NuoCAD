// INTERFERENCE (ui-egui dialogs_assembly.rs Asm::Interference, at b01cd9515700): Bodies (all when none are picked),
// Clearance, Compute; the pairs that interfere (their shared volumes red in the view), those too close, each body's
// nearest, those not checked and those intended; Copy CSV; a listed pair marked intended with why, or a saved one
// unmarked. NuoCAD adds Make requirement: the chosen pair kept at least a minimum apart, checked on every later change.
// The logic is src/ui/interference.ts.

import { useEffect, useState } from "react";
import type { ClearanceResult } from "../../ops/commands/inspect.clearance";
import { Button, Input } from "../components/ui/index.js";
import { chosenPair, interferenceCsv, interferenceGroups, listedPairs, makeRequirement, markPair, runInterference } from "../interference";
import { rolledTo, useStore, type InterferenceState } from "../store";
import { Chip, Frame } from "./Dialogs";

export function InterferenceDialog({ d }: { d: InterferenceState }) {
  const s = useStore.getState();
  const revision = useStore((x) => x.snapshot?.state.revision ?? 0), back = useStore(rolledTo);
  const busy = useStore((x) => x.busy);
  const [shown, setShown] = useState<{ result: ClearanceResult; revision: number; of: string } | null>(null);
  const [running, setRunning] = useState(false);
  const asked = JSON.stringify([d.bodies, d.clearance]);
  const compute = async () => {
    setRunning(true);
    const r = await runInterference(d);
    setRunning(false);
    if ("error" in r) {
      setShown(null);
      return s.setDialogError(r.error);
    }
    setShown({ ...r, of: asked });
  };
  // A result stays for the design and the fields it was for: a change (an undo, an agent's edit, a mark) checks again.
  useEffect(() => {
    if (shown && shown.revision !== revision) void compute();
  }, [revision]);
  useEffect(() => {
    if (shown) void compute();
  }, [back]);
  const stale = shown !== null && shown.of !== asked;
  // A pair is acted on only from a result for the design and the fields as they are: after a change the list may name a
  // pair that is no longer there or no longer apart, until it is computed again.
  const current = shown !== null && !stale && shown.revision === revision;
  const r = shown?.result ?? null;
  const groups = r ? interferenceGroups(r) : [];
  const pairs = r ? listedPairs(r) : [];
  const pair = chosenPair(d, pairs);
  const csv = r ? interferenceCsv(r) : null;
  const act = async (f: () => Promise<{ text: string; error: boolean }>) => {
    const out = await f();
    useStore.getState().say(out.text, out.error);
    if (!out.error) s.patchDialog({ reason: "", prose: "" });
  };
  return (
    <Frame title="INTERFERENCE" cancelLabel="Close">
      <span className="lbl">Bodies</span>
      <Chip text={d.bodies.length ? `${d.bodies.length} selected` : "All bodies"} filled={d.bodies.length > 0} active title="click bodies in the viewport (click again to remove); none picked checks every body" onClear={() => s.patchDialog({ bodies: [] })} />
      <span className="lbl">Clearance</span>
      <Input unstyled numeric value={d.clearance} aria-label="Clearance" title="pairs closer than this (mm) are listed too" onChange={(e) => s.patchDialog({ clearance: e.target.value })} onKeyDown={(e) => e.key === "Enter" && (e.stopPropagation(), void compute())} />
      <Button variant="unstyled" size="unstyled" className="btn full" disabled={running} onClick={() => void compute()}>
        {running ? "Computing…" : stale ? "Compute again" : "Compute"}
      </Button>
      {r && !running && (
        <>
          <span className="lbl">Checked</span>
          <span>{`${r.bodies} bodies`}</span>
          {r.overlaps.length === 0 && r.unchecked.length === 0 && <span className="hint full">{r.note ? "nothing was checked: there is no pair of bodies to compare" : "no interference"}</span>}
          {groups.length > 0 && (
            <div className="full results" role="table" aria-label="Interference results">
              {groups.map((g) => (
                <div key={g.key} className={`group ${g.severity}`} role="rowgroup">
                  <div className="head" role="row">{g.label}</div>
                  {g.rows.map((row, k) => (
                    <div key={k} className="row" role="row" title={row.help}>
                      <span role="cell">{row.label}</span>
                      <span role="cell">{row.value}</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
          {csv && (
            <Button variant="unstyled" size="unstyled" className="btn full" onClick={() => void navigator.clipboard?.writeText(csv).then(() => useStore.getState().say("Interference results copied as CSV"), () => useStore.getState().say("the clipboard refused the CSV", true))}>
              Copy CSV
            </Button>
          )}
          {pair && !current && <span className="hint full">The fields changed since: Compute again to act on a pair</span>}
          {pair && (
            <>
              <span className="lbl">Pair</span>
              <select value={pair.label} onChange={(e) => s.patchDialog({ pair: e.target.value })}>
                {pairs.map((p) => (
                  <option key={p.label} value={p.label}>
                    {p.label}
                  </option>
                ))}
              </select>
              {pair.intended ? (
                <>
                  <span className="lbl">Why it is meant</span>
                  <span title={pair.intended.reason}>{pair.intended.reason}</span>
                  {pair.intended.saved ? (
                    <Button variant="unstyled" size="unstyled" className="btn full" disabled={busy || !current} onClick={() => void act(() => markPair(d, pair))}>Unmark</Button>
                  ) : (
                    <span className="hint full">Declared intended for this session only; not saved in the design</span>
                  )}
                </>
              ) : (
                <>
                  <span className="lbl">Why it is meant</span>
                  <Input unstyled value={d.reason} placeholder="soldered to its pad" aria-label="Why it is meant" onChange={(e) => s.patchDialog({ reason: e.target.value })} />
                  <Button variant="unstyled" size="unstyled" className="btn full" disabled={busy || !current || !d.reason.trim()} onClick={() => void act(() => markPair(d, pair))}>Mark intended</Button>
                </>
              )}
              <span className="lbl">Minimum gap</span>
              <Input unstyled numeric value={d.minimum} placeholder={d.clearance || "0"} aria-label="Minimum gap" title="the gap (mm) the pair must keep: every later change is checked against it" onChange={(e) => s.patchDialog({ minimum: e.target.value })} />
              <span className="lbl">Requirement</span>
              <Input unstyled value={d.prose} placeholder="the lid clears the chip" aria-label="Requirement" title="what the gap is for, in a sentence: the requirement's prose" onChange={(e) => s.patchDialog({ prose: e.target.value })} />
              <Button variant="unstyled" size="unstyled" className="btn full" disabled={busy || !current || !d.prose.trim()} onClick={() => void act(() => makeRequirement(d, pair))}>Make requirement</Button>
            </>
          )}
        </>
      )}
    </Frame>
  );
}
