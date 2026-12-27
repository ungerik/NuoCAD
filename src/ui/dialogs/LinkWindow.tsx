// The windows of design links (src/ui/linkWindow.ts): a modal question over the app, as Preferences is modal, and the
// notice that a linked design is still building, whose Stop reloads the page without the link (the runtime has no way to
// give up a step it is computing).

import { useEffect, useRef } from "react";
import { Button } from "../components/ui/button.js";
import { answerLink, useLinkWindow, type LinkQuestion } from "../linkWindow";
import { stopBuilding } from "../openLink";

export function LinkWindow() {
  const { question, building } = useLinkWindow();
  return (
    <>
      {building !== null && !question && (
        <div className="link-building" role="status">
          <span>
            Still building <b>{building}</b>…
          </span>
          <Button variant="unstyled" size="unstyled" className="demo-btn stop" title="Give up: reload NuoCAD without this link" onClick={stopBuilding}>
            Stop
          </Button>
        </div>
      )}
      {question && <Question key={question.title + question.text.join()} q={question} />}
    </>
  );
}

function Question({ q }: { q: LinkQuestion }) {
  const backdrop = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const own = backdrop.current;
    if (!own?.parentElement) return;
    const before = document.activeElement;
    const others = [...own.parentElement.children].filter((c) => c !== own && !c.hasAttribute("inert"));
    for (const c of others) c.setAttribute("inert", "");
    main.current?.focus();
    // Esc answers nothing; the app's own keys do not run behind the window (capture).
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") e.preventDefault(), answerLink(null);
      e.stopPropagation();
    };
    addEventListener("keydown", key, true);
    return () => {
      removeEventListener("keydown", key, true);
      for (const c of others) c.removeAttribute("inert");
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div ref={backdrop} className="prefs-backdrop link-question">
      <div className="prefs link" role="alertdialog" aria-modal="true" aria-label={q.title}>
        <div className="prefs-title">
          <span>{q.title}</span>
        </div>
        <div className="link-text">
          {q.text.map((t, i) => (
            <p key={i}>{t}</p>
          ))}
        </div>
        <div className="link-buttons">
          {q.choices.map((c) => (
            <button
              key={c.id}
              ref={c.primary ? main : undefined}
              className={`demo-btn${c.primary ? " primary" : ""}`}
              onClick={() => {
                c.now?.();
                answerLink(c.id);
              }}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
