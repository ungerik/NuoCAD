// What an agent asks of the user, as a card over the model (docs/plans/2026-12-18-agent-views.md, step V12; the state is
// agent/ask.ts): the question; what is selected so far, for a pick; a slider and a box for each value, previewed as they
// move; a line for a note; Done and Decline. It is no dialog: the model, the browser and the commands work beside it.

import { reloadOnHotUpdate } from "../hot";
import { answerAsk, askBlocked, askPicks, declineAsk, fieldProblem, fieldValue, previewProblem, setAskNote, setAskValue, slideAskValue, unitOf, useAgentAsk, type AskField, type OpenAsk } from "../agent/ask";
import { Button } from "../components/ui/index.js";
import { formatBare } from "../sketch/snap";
import { useStore } from "../store";

reloadOnHotUpdate(import.meta.hot);

/** Keys that are the card's while one of its buttons has the focus: the app's Enter edits the feature picked, and its Delete
 *  deletes it (keys.ts). */
const CARD_KEYS: ReadonlySet<string> = new Set(["Enter", "Delete", "Backspace"]);

/** Picks named on the card; the rest are counted. */
const NAMED = 4;

const one: Readonly<Record<string, string>> = { vertex: "a corner", edge: "an edge", axis: "an axis", origin: "the origin", profile: "a sketch region", occurrence: "a placed component", feature: "a feature" };
const many: Readonly<Record<string, string>> = { body: "bodies", vertex: "corners", axis: "axes", canvas: "canvases", profile: "sketch regions", occurrence: "placed components" };
const words = (k: string) => k.replaceAll("_", " ");

/** What to select, in words: "a face", "2 edges", "1 to 3 faces or edges". */
export function askedPicks({ kinds, min, max }: NonNullable<OpenAsk["pick"]>): string {
  if (min === 1 && max === 1) return (kinds ?? ["item"]).map((k) => one[k] ?? `${/^[aeiou]/.test(k) ? "an" : "a"} ${words(k)}`).join(" or ");
  const what = (kinds ?? ["item"]).map((k) => many[k] ?? `${words(k)}s`).join(" or ");
  return max === null ? (min === 1 ? `one or more ${what}` : `${min} or more ${what}`) : min === max ? `${min} ${what}` : `${min} ${max === min + 1 ? "or" : "to"} ${max} ${what}`;
}

export function AgentAsk() {
  const open = useAgentAsk((a) => a.open);
  // Whatever Done hangs on: the selection, a dialog, a replay, the preview.
  const s = useStore();
  // A replay's bar and banner take the place; the request waits for its end.
  if (!open || s.replay) return null;
  const blocked = askBlocked(open, s), picks = open.pick ? askPicks(open.pick, s) : [];
  const why = open.error ?? (s.dialog ? null : previewProblem(open, s));
  return (
    <div className="agent-ask" role="region" aria-label="The agent asks" onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()} onKeyDown={(e) => CARD_KEYS.has(e.key) && !e.ctrlKey && !e.metaKey && e.stopPropagation()}>
      <div className="ask-head">
        <span className="ask-badge">Agent asks</span>
        <span className="ask-prompt">{open.prompt}</span>
      </div>
      {open.pick && (
        <div className="ask-picks" aria-live="polite">
          {picks.length ? (
            <>
              {picks.slice(0, NAMED).map((p, i) => (
                <span key={i} className="ask-pick">
                  {p.label}
                </span>
              ))}
              {picks.length > NAMED && <span className="ask-more">and {picks.length - NAMED} more</span>}
            </>
          ) : (
            <span className="ask-more">Select {askedPicks(open.pick)}, on the model or in the browser.</span>
          )}
        </div>
      )}
      {open.fields.map((f, i) => (
        <Field key={i} field={f} index={i} disabled={open.sending} />
      ))}
      {why && (
        <div className="ask-error" role="alert">
          {why}
        </div>
      )}
      <div className="ask-foot">
        <input className="ask-note" type="text" value={open.note} disabled={open.sending} placeholder="Add a note (optional)" aria-label="Note to the agent" onChange={(e) => setAskNote(e.target.value)} />
        <Button variant="unstyled" size="unstyled" className="ask-btn" disabled={open.sending} title="Tell the agent you won't; the design stays as it is" onClick={declineAsk}>
          Decline
        </Button>
        <Button variant="unstyled" size="unstyled" className="ask-btn primary" disabled={open.sending || blocked !== null} title={blocked ?? "Give the agent this answer"} onClick={() => void answerAsk()}>
          Done
        </Button>
      </div>
    </div>
  );
}

function Field({ field: f, index, disabled }: { readonly field: AskField; readonly index: number; readonly disabled: boolean }) {
  const v = fieldValue(f), problem = fieldProblem(f), unit = unitOf(f);
  const text = f.text ?? (f.was === null ? "" : formatBare(f.was));
  return (
    <label className="ask-value">
      <span className="ask-label" title={f.label}>
        {f.label}
      </span>
      <input type="range" aria-label={`${f.label}, slider`} min={f.from} max={f.to} step={f.by} value={v ?? f.from} disabled={disabled} onChange={(e) => slideAskValue(index, Number(e.target.value))} />
      <input type="text" inputMode="decimal" className="cad-num" aria-label={f.label} aria-invalid={problem !== null} title={problem ?? undefined} value={text} disabled={disabled} onChange={(e) => setAskValue(index, e.target.value)} onKeyDown={(e) => e.key === "Enter" && void answerAsk()} />
      <span className="ask-unit">{unit}</span>
      {problem && <span className="ask-problem">{problem}</span>}
    </label>
  );
}
