// Help › About NuoCAD (src/ui/about.ts): the version, the copyright with a link to the licence, the source on GitHub,
// solidcraft's credit, in the desktop app Electron's and Chromium's licences, and on the hosted site its legal notice
// and privacy policy. A small window in the Preferences frame, modal as Preferences and the demos are: the rest of the
// app is inert meanwhile, and Esc closes it.

import { useEffect, useRef } from "react";
import { version } from "../../../package.json";
import { closeAbout, COPYRIGHT, LICENCE_NAME, licenceUrl, REPOSITORY, useAbout } from "../about";
import { Button } from "../components/ui/button.js";
import { desktop, DESKTOP_ASSETS, downloadUrl, RELEASES, type DesktopSystem } from "../desktop";

function Link(props: { href: string; children: React.ReactNode }) {
  return (
    <a href={props.href} target="_blank" rel="noopener noreferrer">
      {props.children}
    </a>
  );
}

export function AboutWindow() {
  const { open, legal, downloads } = useAbout();
  const backdrop = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const own = backdrop.current;
    if (!open || !own?.parentElement) return;
    const before = document.activeElement;
    const others = [...own.parentElement.children].filter((c) => c !== own && !c.hasAttribute("inert"));
    for (const c of others) c.setAttribute("inert", "");
    close.current?.focus();
    // Esc closes it, before the app's own keys (capture): those do not run behind it.
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") e.preventDefault(), closeAbout();
      e.stopPropagation();
    };
    addEventListener("keydown", key, true);
    return () => {
      removeEventListener("keydown", key, true);
      for (const c of others) c.removeAttribute("inert");
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, [open]);
  if (!open) return null;
  return (
    <div ref={backdrop} className="prefs-backdrop" onPointerDown={(e) => e.target === e.currentTarget && closeAbout()}>
      <div className="prefs about" role="dialog" aria-modal="true" aria-label="About NuoCAD">
        <div className="prefs-title">
          <span>About NuoCAD</span>
          <Button ref={close} variant="unstyled" size="unstyled" className="prefs-close" title="Close (Esc)" aria-label="Close" onClick={closeAbout}>
            ×
          </Button>
        </div>
        <div className="about-body">
          <p className="about-name">
            NuoCAD <span className="about-version">v{version}</span>
            {desktop() && <span className="about-edition"> desktop</span>}
          </p>
          <p>
            {COPYRIGHT}. Licensed under the <Link href={licenceUrl()}>{LICENCE_NAME}</Link>.
          </p>
          <p>
            Source: <Link href={REPOSITORY}>{REPOSITORY.replace(/^https:\/\//, "")}</Link>
          </p>
          {downloads && (
            <p className="about-download">
              Desktop app:{" "}
              {(Object.keys(DESKTOP_ASSETS) as DesktopSystem[]).map((k) => (
                <span key={k}>
                  <Link href={downloadUrl(k)}>{DESKTOP_ASSETS[k].label}</Link>
                  {" · "}
                </span>
              ))}
              <Link href={RELEASES}>all downloads</Link>
            </p>
          )}
          <p className="about-credit">A browser CAD app whose UI and command vocabulary are ported from solidcraft (MIT).</p>
          {desktop() && (
            <p className="about-electron">
              Runs in Electron (MIT, in Licences and source), which includes Chromium:{" "}
              <Link href="./LICENSES.chromium.html">Chromium's licences</Link>
            </p>
          )}
          {legal && (
            <p className="about-legal">
              <Link href={legal.legalNotice}>Legal notice</Link> · <Link href={legal.privacy}>Privacy</Link>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
