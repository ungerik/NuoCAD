// File › Copy Link… and Open Link… (src/ui/copyLink.ts), modal as the demo gallery is.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "../components/ui/button.js";
import { copyableLink, lengthAdvice, linkedDesign } from "../copyLink";
import { closeCopyLink, useCopyLink } from "../linkWindow";
import { openLinkText } from "../openLink";
import type { LinkMode, LinkOptions } from "../../project/link";
import { useStore } from "../store";
import type { Demo } from "../demos";

export function CopyLinkWindow() {
  const { open, demo, options, asked } = useCopyLink();
  return open === "copy" ? <CopyLink key={asked} demo={demo} given={options} /> : open === "open" ? <OpenLink /> : null;
}

function Window({ title, children }: { title: string; children: ReactNode }) {
  const backdrop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const own = backdrop.current;
    if (!own?.parentElement) return;
    const before = document.activeElement;
    const others = [...own.parentElement.children].filter((c) => c !== own && !c.hasAttribute("inert"));
    for (const c of others) c.setAttribute("inert", "");
    own.querySelector<HTMLElement>("[data-first]")?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") e.preventDefault(), closeCopyLink();
      e.stopPropagation();
    };
    // Esc before anything else.
    const esc = (e: KeyboardEvent) => void (e.key === "Escape" && key(e));
    addEventListener("keydown", esc, true);
    return () => {
      removeEventListener("keydown", esc, true);
      for (const c of others) c.removeAttribute("inert");
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, []);
  // The other keys go to the window's fields first and stop at the window, so the app's own keys do not run behind it.
  // Stopped by React, not by a listener on the element: that would keep them from React's own, and so from the fields.
  return (
    <div ref={backdrop} className="prefs-backdrop" onKeyDown={(e) => e.stopPropagation()} onPointerDown={(e) => e.target === e.currentTarget && closeCopyLink()}>
      <div className="prefs link" role="dialog" aria-modal="true" aria-label={title}>
        <div className="prefs-title">
          <span>{title}</span>
          <Button variant="unstyled" size="unstyled" className="prefs-close" title="Close (Esc)" aria-label="Close" onClick={closeCopyLink}>
            ×
          </Button>
        </div>
        {children}
      </div>
    </div>
  );
}

const OPENS: readonly { readonly mode: LinkMode; readonly label: string }[] = [
  { mode: "edit", label: "As a copy to edit" },
  { mode: "view", label: "To look at, read-only" },
  { mode: "play", label: "Playing how it was built" },
];

function CopyLink({ demo, given }: { demo: Demo | null; given: LinkOptions }) {
  const [mode, setMode] = useState<LinkMode>(given.mode ?? (demo ? "play" : "edit"));
  const [bare, setBare] = useState(given.ui === "none");
  const [loop, setLoop] = useState(given.loop === true);
  const [sessions, setSessions] = useState(false);
  const [design, setDesign] = useState<Awaited<ReturnType<typeof linkedDesign>> | null>(null);
  useEffect(() => {
    if (demo) return;
    let live = true;
    // The link of the other choice is not to be copied while this one is made.
    setDesign(null);
    void linkedDesign(sessions).then((d) => live && setDesign(d));
    return () => void (live = false);
  }, [demo, sessions]);
  const link = useMemo(() => {
    // The default for the source is not said.
    const { mode: _mode, ui: _ui, loop: _loop, ...rest } = given;
    const options: LinkOptions = { ...rest, ...(mode === (demo ? "play" : "edit") ? {} : { mode }), ...(bare && mode !== "edit" ? { ui: "none" as const } : {}), ...(loop && mode === "play" ? { loop: true as const } : {}) };
    if (demo) return copyableLink({ demo: demo.name }, options);
    return design && "data" in design ? copyableLink(design, options) : null;
  }, [demo, design, mode, bare, loop, given]);
  const advice = link === null ? null : lengthAdvice(link);
  const field = useRef<HTMLTextAreaElement>(null);
  const copy = async () => {
    if (link === null) return;
    try {
      await navigator.clipboard.writeText(link);
    } catch {
      // Without permission for the clipboard, the link stands selected to be copied by hand.
      field.current?.select();
      return useStore.getState().say("The browser did not let NuoCAD copy: the link is selected, press Ctrl+C (⌘C on a Mac)", true);
    }
    closeCopyLink();
    useStore.getState().say(`Copied a link to ${demo ? `the demo "${demo.title}"` : useStore.getState().doc.name} (${link.length.toLocaleString("en")} characters)`);
  };
  return (
    <Window title={demo ? `Copy a link to "${demo.title}"` : "Copy Link"}>
      <div className="link-form">
        <label htmlFor="link-mode">Opens</label>
        <select id="link-mode" data-first value={mode} onChange={(e) => setMode(e.target.value as LinkMode)}>
          {OPENS.map((o) => (
            <option key={o.mode} value={o.mode}>
              {o.label}
            </option>
          ))}
        </select>
        {mode !== "edit" && (
          <label className="full">
            <input type="checkbox" checked={bare} onChange={(e) => setBare(e.target.checked)} /> Only the 3D view, for presenting
          </label>
        )}
        {mode === "play" && (
          <label className="full">
            <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} /> Play again and again
          </label>
        )}
        {!demo && (
          <label className="full">
            <input type="checkbox" checked={sessions} onChange={(e) => setSessions(e.target.checked)} /> Include my session (view, clicks, voice notes, export history)
          </label>
        )}
        {link !== null && !advice?.tooLong && <textarea ref={field} className="full" readOnly aria-label="Link" value={link} onFocus={(e) => e.currentTarget.select()} />}
        <p className="full note">
          {design && "error" in design ? design.error : link === null ? "Making the link…" : (advice?.text ?? `${link.length.toLocaleString("en")} characters.`)}
        </p>
        {!demo && <p className="full note">The link holds the design itself: every step with its time and description, undone ones included. Anyone with the link can open it, and it shows the design as it is now, not later changes.</p>}
      </div>
      <div className="link-buttons">
        <button className="demo-btn" onClick={closeCopyLink}>
          Cancel
        </button>
        <button className="demo-btn primary" disabled={link === null || advice?.tooLong === true} onClick={() => void copy()}>
          Copy Link
        </button>
      </div>
    </Window>
  );
}

function OpenLink() {
  const [text, setText] = useState("");
  const go = () => {
    closeCopyLink();
    void openLinkText(text);
  };
  return (
    <Window title="Open Link">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) go();
        }}
      >
        <div className="link-form">
          <textarea
            className="full"
            data-first
            aria-label="Link"
            placeholder="A NuoCAD link, or the https:// address of a .nuocad file"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && text.trim()) e.preventDefault(), go();
            }}
          />
        </div>
        <div className="link-buttons">
          <button type="button" className="demo-btn" onClick={closeCopyLink}>
            Cancel
          </button>
          <button type="submit" className="demo-btn primary" disabled={!text.trim()}>
            Open
          </button>
        </div>
      </form>
    </Window>
  );
}
