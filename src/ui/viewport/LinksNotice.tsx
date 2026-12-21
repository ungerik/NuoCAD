// The notice a design opens with when its linked files changed, are gone or were not checked (step A3a, decision 56 of
// docs/plans/2026-11-18-extensions-mesh-assemblies.md; src/ui/links.ts noticeLinksOnOpen): "2 linked files changed:
// bracket.step, cover.step", with Update Links… as its action and a close. Nothing is read in on its own. Drawn as the
// wheel hint's notice is (WheelHintNotice.tsx), above it; it stays until it is closed or acted on, or another design opens.

import { dismissLinkNotice, openUpdateLinks, useLinks } from "../links";

export function LinksNotice() {
  const notice = useLinks((l) => l.notice);
  if (!notice) return null;
  return (
    <div className="wheel-hint links-notice" role="status" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <span className="wheel-hint-dot" aria-hidden="true" />
      <span className="wheel-hint-text">{notice}</span>
      <button className="wheel-hint-btn primary" onClick={() => openUpdateLinks()}>
        Update Links…
      </button>
      <button className="wheel-hint-close" aria-label="Close" title="Close" onClick={() => dismissLinkNotice()}>
        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M7 7l6 6M13 7l-6 6" />
        </svg>
      </button>
    </div>
  );
}
