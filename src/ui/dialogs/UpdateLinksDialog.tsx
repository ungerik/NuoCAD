// UPDATE LINKS (File › Update Links…, step A3a, decision 56 of docs/plans/2026-11-18-extensions-mesh-assemblies.md):
// every linked file with its import, its file, its state and when its copy was read in, the Changed ones ticked;
// Relink… and Break Link on each row; Update brings the ticked ones in as one undo step. After it, a report per file:
// parts, placements, bodies and faces kept, new and gone, the properties the file changed, the steps that now conflict
// (each selects its step; Pick again… opens it to pick its reference again, as a double-click does) and the references
// rebound to a moved face, the files that failed, and what the update warns of (the project near its limits). The logic
// is src/ui/links.ts.

import { useState } from "react";
import { BADGE_TEXT, BADGE_TIP, breakLink, fileName, readAtText, relinkLink, reportRows, tickedLinks, updateLinks, useLinks, OLDER_UNITS_TIP, type LinkOutcome, type UpdateLinksState } from "../links";
import { featureList } from "../shell/features";
import { editFeature } from "../shell/Browser";
import { focusRequirement, requirementTitle } from "../interference";
import { useStore } from "../store";
import { Frame } from "./Dialogs";

export function UpdateLinksDialog({ d }: { d: UpdateLinksState }) {
  const s = useStore.getState();
  const { links, error, outcome } = useLinks();
  const snap = useStore((x) => x.snapshot);
  const busy = useStore((x) => x.busy);
  const [running, setRunning] = useState(false);
  const ticked = tickedLinks(d.ticked, links);
  const older = links.filter((l) => l.older_units);
  const names = new Map((snap ? featureList(snap) : []).map((f) => [f.step, f.name]));
  const reqs = new Map((snap?.state.requirement_rows ?? []).map((r) => [r.step, requirementTitle(r)]));
  const stepName = (step: string) => names.get(step) ?? reqs.get(step) ?? step;
  const isRequirement = (step: string) => reqs.has(step);
  const toggle = (step: string) => s.patchDialog({ ticked: ticked.includes(step) ? ticked.filter((x) => x !== step) : [...ticked, step] });
  const run = async (f: () => Promise<LinkOutcome | null>) => {
    setRunning(true);
    try {
      await f();
    } finally {
      setRunning(false);
    }
  };
  const update = () => void run(() => updateLinks(links.filter((l) => ticked.includes(l.step)), d.keepUnits === true));
  const idle = !running && !busy;
  return (
    <Frame title="UPDATE LINKS" okLabel={running ? "Updating…" : "Update"} cancelLabel="Close" ok={{ enabled: idle && ticked.length > 0, run: update }} className="links-dialog">
      {links.length === 0 && <span className="hint full">{error ?? "The design has no linked file: Insert STEP links the file it brings in."}</span>}
      {links.length > 0 && (
        <div className="full links" role="list" aria-label="Linked files">
          {links.map((l) => (
            <div key={l.step} className="link" role="listitem">
              <input type="checkbox" checked={ticked.includes(l.step)} aria-label={`Update ${l.name}`} onChange={() => toggle(l.step)} />
              <span className="name" title={l.file}>{l.name}</span>
              <span className={`link-badge ${l.badge}`} title={[l.reason ?? BADGE_TIP[l.badge], ...(l.older_units ? [OLDER_UNITS_TIP] : [])].join("; ")}>{BADGE_TEXT[l.badge]}</span>
              <span className="file" title={l.file}>{fileName(l.file)}</span>
              <span className="read" title={l.read_at ? `when its copy was last read in: ${l.read_at}` : "when its copy was last read in: the design does not say"}>{readAtText(l.read_at) && `read ${readAtText(l.read_at)}`}</span>
              <span className="acts">
                <button className="btn" disabled={!idle} title="pick the file's new place (or another file): its parts, bodies and faces are matched as an update's" onClick={() => void run(() => relinkLink(l))}>Relink…</button>
                <button className="btn" disabled={!idle} title="keep the bodies, faces and every reference as imported bodies, no longer read again" onClick={() => void run(() => breakLink(l))}>Break Link</button>
              </span>
            </div>
          ))}
        </div>
      )}
      {older.length > 0 && (
        <>
          <span className="lbl">Keep Saved Size</span>
          <input type="checkbox" aria-label="Keep Saved Size" checked={d.keepUnits === true} title="off: a part saved by a version that read an inch as 1 mm gets its real size, 25.4 times larger, its file changed or not; on: it keeps the size it was saved with, also where its file changed" onChange={(e) => s.patchDialog({ keepUnits: e.target.checked })} style={{ justifySelf: "start" }} />
          <span className="hint full">{`${older.map((l) => l.name).join(", ")}: saved by a version that read an inch as 1 mm. ${d.keepUnits === true ? "Update keeps that size." : "Update gives the ticked ones their real size."}`}</span>
        </>
      )}
      {outcome && <LinkReportView outcome={outcome} stepName={stepName} isRequirement={isRequirement} />}
    </Frame>
  );
}

/** What the last Update or Relink did, per file (decision 56). */
function LinkReportView({ outcome, stepName, isRequirement }: { outcome: LinkOutcome; stepName: (step: string) => string; isRequirement: (step: string) => boolean }) {
  const s = useStore.getState();
  const pick = (step: string) => {
    if (isRequirement(step)) void focusRequirement(step);
    else s.select({ kind: "feature", step });
  };
  // A conflict's step opened to pick its reference again: selected, and its editor open (a double-click does the same).
  const pickAgain = (step: string) => {
    if (isRequirement(step)) {
      void focusRequirement(step);
      return;
    }
    pick(step);
    void editFeature(step);
  };
  const nothing = outcome.report.length === 0 && outcome.failed.length === 0 && outcome.warnings.length === 0;
  return (
    <div className="full results" role="table" aria-label="Update Links report">
      {nothing && <div className="hint">{outcome.text}</div>}
      {outcome.report.map((r) => (
        <div key={r.step} className="group" role="rowgroup">
          <div className="head" role="row">{r.file ? `${r.name} (${fileName(r.file)})` : r.name}</div>
          {reportRows(r).map((row, k) => (
            <div key={k} className="row" role="row" title={row.names || undefined}>
              <span role="cell">{row.label}</span>
              <span role="cell">{row.value}</span>
            </div>
          ))}
          {r.conflicts.map((step) => {
            const req = isRequirement(step);
            return (
              <div key={`c${step}`} className="row conflict" role="row">
                <span role="cell">Conflict</span>
                <span role="cell" className="steps">
                  <button className="linkish" title={req ? "show this requirement" : "select it; double-click to open it and pick its reference again"} onClick={() => pick(step)} onDoubleClick={() => pickAgain(step)}>{stepName(step)}</button>
                  {!req && <button className="btn pick-again" title={`open ${stepName(step)} to pick its reference into the import again`} onClick={() => pickAgain(step)}>Pick again…</button>}
                </span>
              </div>
            );
          })}
          {r.moved_refs.map((m, k) => (
            <div key={`m${k}`} className="row" role="row" title={`rebound from ${m.from} to ${m.to}, a face that moved a little`}>
              <span role="cell">Moved reference</span>
              <span role="cell"><button className="linkish" onClick={() => pick(m.step)}>{stepName(m.step)}</button>{` ${m.from} → ${m.to}`}</span>
            </div>
          ))}
        </div>
      ))}
      {outcome.failed.length > 0 && (
        <div className="group error" role="rowgroup">
          <div className="head" role="row">Not updated</div>
          {outcome.failed.map((f) => (
            <div key={f.step} className="row" role="row" title={f.error}>
              <span role="cell">{f.name}</span>
              <span role="cell">{f.error}</span>
            </div>
          ))}
        </div>
      )}
      {outcome.warnings.length > 0 && (
        <div className="group warn" role="rowgroup" aria-label="Warnings">
          <div className="head" role="row">Warning</div>
          {outcome.warnings.map((w, k) => (
            <div key={k} className="row" role="row">
              <span role="cell" className="warning">{w}</span>
            </div>
          ))}
        </div>
      )}
      {outcome.unchanged.length > 0 && outcome.report.length + outcome.failed.length > 0 && (
        <div className="hint">{`Unchanged: ${outcome.unchanged.map((u) => u.name).join(", ")}`}</div>
      )}
    </div>
  );
}
