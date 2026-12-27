// Help › Demos… (docs/plans/2026-11-18-construction-replay.md, "Feature demos", D3): a large window with the demos as
// cards by feature group, each led by its picture of the finished part, then what it builds, its step count and the
// commands it shows. Picking one closes the window and plays the demo over
// the open design, which the replay leaves untouched. File › Open Demo Design… opens the same window to open a demo's finished
// design instead, without its replay (openDemoDesign). Modal, as Preferences: the rest of the app is inert meanwhile.

import { useEffect, useRef } from "react";
import { Badge, Button } from "../components/ui/index.js";
import { closeDemos, openDemoDesign, openDemos, playDemo, useDemos, type Demo } from "../demos";
import { openCopyLink } from "../linkWindow";
import { useStore, type AppState } from "../store";

/** The demos grouped for the window, in the catalog's order. */
export function demoGroups(list: readonly Demo[]): { group: string; demos: Demo[] }[] {
  const out: { group: string; demos: Demo[] }[] = [];
  for (const d of list) {
    const last = out.at(-1);
    if (last?.group === d.group) last.demos.push(d);
    else out.push({ group: d.group, demos: [d] });
  }
  return out;
}

export function DemosWindow() {
  const { list, open, mode } = useDemos();
  const toOpen = mode === "open";
  const backdrop = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  /** Whether the window closes to play a demo: the focus then stays off the button that opened it (Help, in the app
   *  bar), so Space reaches the demo (Stop) and does not click that button. */
  const toDemo = useRef(false);
  /** The element that had the focus when the window opened: it gets it back when the window closes, or when a picked
   *  demo could not start. */
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    const own = backdrop.current;
    if (!open || !own?.parentElement) return;
    const before = document.activeElement;
    opener.current = before;
    const others = [...own.parentElement.children].filter((c) => c !== own && !c.hasAttribute("inert"));
    for (const c of others) c.setAttribute("inert", "");
    first.current?.focus();
    // Esc closes it, before the app's own keys (capture): those do not run behind it.
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") e.preventDefault(), closeDemos();
      e.stopPropagation();
    };
    addEventListener("keydown", key, true);
    return () => {
      removeEventListener("keydown", key, true);
      for (const c of others) c.removeAttribute("inert");
      if (!toDemo.current && before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
      toDemo.current = false;
    };
  }, [open]);
  if (!open) return null;
  let n = 0;
  return (
    <div ref={backdrop} className="prefs-backdrop" onPointerDown={(e) => e.target === e.currentTarget && closeDemos()}>
      <div className="prefs demos" role="dialog" aria-modal="true" aria-label={toOpen ? "Open Demo Design" : "Demos"}>
        <div className="prefs-title">
          <span>{toOpen ? "Open Demo Design" : "Demos"}</span>
          <Button variant="unstyled" size="unstyled" className="prefs-close" title="Close (Esc)" aria-label="Close" onClick={closeDemos}>
            ×
          </Button>
        </div>
        <div className="demos-body">
          <p className="demos-intro">
            {toOpen
              ? "Open the finished design of a demo, without watching it being built. It replaces your design as a new, unsaved design; undo walks back through the demo's steps."
              : "Watch how a part is built, step by step. Your design stays as it is; orbit the view while a demo plays, and press Esc to end it."}
          </p>
          {demoGroups(list).map(({ group, demos }) => (
            <section key={group}>
              <h3>{group}</h3>
              <div className="demo-grid">
                {demos.map((d) => (
                  <div key={d.name} className="demo-cell">
                  <button ref={n++ === 0 ? first : undefined} className="demo-card" title={toOpen ? `Open "${d.title}"` : `Watch "${d.title}": ${d.steps} steps`} onClick={() => {
                    const back = opener.current;
                    if (toOpen) {
                      void openDemoDesign(d).then((ok) => {
                        if (!ok && back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
                      });
                      return;
                    }
                    toDemo.current = true;
                    // A demo that could not start gives the focus back; one a later pick replaced leaves it to that pick.
                    void playDemo(d).then((ok) => {
                      if (ok === false && back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
                    });
                  }}>
                    <span className="demo-picture">{d.image ? <img src={d.image} alt={`${d.title}: the finished part`} draggable={false} /> : <span className="demo-nopicture">{d.title}</span>}</span>
                    <span className="demo-head">
                      <span className="demo-title">{d.title}</span>
                      <Badge variant="muted" className="demo-steps cad-num tabular-nums">{d.steps} steps</Badge>
                    </span>
                    <span className="demo-desc">{d.description}</span>
                    <span className="demo-commands">{d.commands.join(" · ")}</span>
                  </button>
                  <Button variant="unstyled" size="unstyled" className="demo-link" title={`Copy a link that plays "${d.title}"`} onClick={() => (closeDemos(), openCopyLink(d))}>
                    Copy Link…
                  </Button>
                  </div>
                ))}
              </div>
            </section>
          ))}
          {list.length === 0 && <div className="prefs-none">No demos in this build</div>}
        </div>
      </div>
    </div>
  );
}

/** Whether the viewport shows its link to the gallery: the app has demos, and the design is empty with nothing under
 *  way (no replay, tool, dialog or open sketch). */
export function showsDemosLink(s: AppState, demos: number): boolean {
  return demos > 0 && s.ready && !s.replay && !s.tool && !s.dialog && s.snapshot !== null && s.snapshot.steps.length === 0 && s.snapshot.state.activeSketch === null;
}

/** The empty design's link to Help › Demos…. */
export function DemosLink() {
  const demos = useDemos((d) => d.list.length);
  const shown = useStore((s) => showsDemosLink(s, demos));
  if (!shown) return null;
  return (
    <Button variant="unstyled" size="unstyled" className="demos-link" onPointerDown={(e) => e.stopPropagation()} onClick={openDemos}>
      New to NuoCAD? Watch a demo
    </Button>
  );
}
