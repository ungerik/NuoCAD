// COMPARE DESIGNS (NuoCAD's own dialog over inspect.compare_designs): two states of a design or two files, the tolerance
// and Compute; the bodies that were added, removed or changed with their volumes, and the steps that differ. What differs
// is drawn over the design, a body alone when its row is clicked. The logic is src/ui/compareDesigns.ts.

import { useEffect, useRef, useState } from "react";
import type { CompareDesignsResult } from "../../ops/commands/inspect.compare_designs";
import type { HistoryLine } from "../../ops/cadops";
import { choiceLabel, designGroups, designsOverlay, dropChoice, historyOptions, pickDesign, runCompareDesigns } from "../compareDesigns";
import { Button, Input } from "../components/ui/index.js";
import { rolledTo, useStore, type CompareDesignsState, type DesignChoice } from "../store";
import { Frame } from "./Dialogs";
import { SelectRow } from "./HelixDialogs";

function Side({ label, choice, history, set }: { label: string; choice: DesignChoice; history: readonly HistoryLine[]; set: (c: DesignChoice) => void }) {
  const doc = useStore((x) => x.doc);
  const pick = async () => {
    const file = await pickDesign();
    if (file) set(file);
  };
  const choose = (from: DesignChoice["from"]) => {
    if (from === "file") return void pick();
    set(from === "revision" ? { from, revision: history.at(-1)?.revision ?? 0 } : { from });
  };
  const options: (readonly [DesignChoice["from"], string])[] = [["now", "The design now"], ...(doc.savedRevision > 0 || choice.from === "saved" ? [["saved", "As last saved"] as const] : []), ["revision", "At a step…"], ["file", choice.from === "file" ? choice.name : "A file…"]];
  return (
    <>
      <SelectRow label={label} value={choice.from} options={options} set={choose} />
      {choice.from === "revision" && <SelectRow label="After" name={`${label} step`} value={String(choice.revision)} options={historyOptions(history)} set={(r) => set({ from: "revision", revision: Number(r) })} />}
      {choice.from === "file" && (
        <Button variant="unstyled" size="unstyled" className="btn full" onClick={() => void pick()}>
          Another file…
        </Button>
      )}
    </>
  );
}

export function CompareDesignsDialog({ d }: { d: CompareDesignsState }) {
  const s = useStore.getState();
  const revision = useStore((x) => x.snapshot?.state.revision ?? 0), back = useStore(rolledTo);
  const saved = useStore((x) => x.doc.savedRevision);
  const [history, setHistory] = useState<readonly HistoryLine[]>([]);
  const [shown, setShown] = useState<{ result: CompareDesignsResult; revision: number; of: string } | null>(null);
  const [running, setRunning] = useState(false);
  // The dialog may be closed, or asked again, while a comparison runs: only the last one's answer is shown.
  const run = useRef(0);
  const choices = useRef([d.a, d.b]);
  choices.current = [d.a, d.b];
  useEffect(() => {
    // React's strict mode runs this, its cleanup and this again as the dialog opens: it is open after that.
    run.current = 0;
    return () => {
      run.current = -1;
      choices.current.forEach(dropChoice);
    };
  }, []);
  useEffect(() => {
    let left = false;
    void s.history().then((h) => void (!left && setHistory(h)));
    return () => void (left = true);
  }, [revision]);
  const asked = JSON.stringify([d.a, d.b, d.tolerance, saved]);
  const now = useRef(asked);
  now.current = asked;
  const set = (key: "a" | "b") => (c: DesignChoice) => {
    // Closed while the file picker was open.
    if (run.current < 0) return dropChoice(c);
    dropChoice(choices.current[key === "a" ? 0 : 1]!);
    s.setDialogError(null);
    s.patchDialog({ [key]: c, body: null });
  };
  const compute = async () => {
    const mine = ++run.current;
    setRunning(true);
    const r = await runCompareDesigns(d);
    if (run.current !== mine) return;
    setRunning(false);
    if ("error" in r) {
      // Of something else than the fields ask by now: nobody is waiting for it.
      if (now.current !== asked) return;
      setShown(null);
      return s.setDialogError(r.error);
    }
    s.setDialogError(null);
    s.patchDialog({ body: null });
    setShown({ ...r, of: asked });
  };
  // The history rolled back or forward: what stands for the design as it is now is another one.
  useEffect(() => {
    if (shown && shown.of === asked && shown.revision === revision) void compute();
  }, [back]);
  // Another choice or tolerance, or a design changed since: the result no longer answers what is asked, and leaves the view.
  const r = shown && shown.of === asked && shown.revision === revision ? shown.result : null;
  useEffect(() => {
    s.setOverlay(r && shown ? designsOverlay(r, shown.revision, d.body) : null);
  }, [r, d.body]);
  return (
    <Frame title="COMPARE DESIGNS" cancelLabel="Close">
      <Side label="First" choice={d.a} history={history} set={set("a")} />
      <Side label="Second" choice={d.b} history={history} set={set("b")} />
      <span className="lbl">Tolerance</span>
      <Input unstyled numeric value={d.tolerance} aria-label="Tolerance" title="surfaces closer than this (mm) are the same" onChange={(e) => s.patchDialog({ tolerance: e.target.value })} onKeyDown={(e) => e.key === "Enter" && (e.stopPropagation(), void compute())} />
      {!r && <span className="hint full">{shown && shown.of === asked ? "The design changed since: compute it again." : `Lists the bodies that differ between ${choiceLabel(d.a)} and ${choiceLabel(d.b)}.`}</span>}
      <Button variant="unstyled" size="unstyled" className="btn full" disabled={running} onClick={() => void compute()}>
        {running ? "Comparing…" : "Compute"}
      </Button>
      {r && !running && (
        <>
          <span className="full" role="status">{r.verdict}</span>
          <div className="full results compare-results" role="group" aria-label="Comparison results">
            {designGroups(r).map((g) => (
              <div key={g.label} className={`group ${g.severity}`}>
                <div className="head">{g.label}</div>
                {g.rows.map((row, k) =>
                  row.body !== undefined ? (
                    <button key={k} type="button" className="row place" title={row.help} aria-pressed={d.body === row.body} onClick={() => s.patchDialog({ body: d.body === row.body ? null : row.body! })}>
                      <span>{row.label}</span>
                      <span>{row.value}</span>
                    </button>
                  ) : (
                    <div key={k} className="row" title={row.help}>
                      <span>{row.label}</span>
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
