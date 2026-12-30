// The browser app, which boot.ts starts on the CAD runtime's worker: mounted on #root, through the package's UI entry
// as an embedding app mounts it (docs/library.md); then the app's own demo gallery (src/ui/demoCatalog.ts) and, in
// nuocad.com's release (scripts/build-release.sh sets VITE_LEGAL_LINKS) and the desktop app its operator distributes
// (VITE_EDITION), that site's legal notice and privacy note in the Help menu (src/ui/about.ts), and in nuocad.com's
// release and the desktop app's GitHub release (VITE_DESKTOP_RELEASE) the visitor wording for what is not there yet
// (src/ui/unported.ts): another host of this build has its own operator and pages, and the package leaves them out
// too. Vite folds the tests into constants, so no other build bundles either.

import { mountNuoCAD } from "../lib/ui.js";
import { setDemoCatalog } from "./demos";
import { NUOCAD_COM, NUOCAD_COM_ONLINE, setDesktopDownloads, setLegalLinks } from "./about";
import { openGiven } from "./file";
import { kernelSettled, unsaved, useStore } from "./store";
import { setUnportedWording } from "./unported";
import { VISITOR_WORDING } from "./unportedVisitor";
import { desktop } from "./desktop";
import { followAddress, openLinkText } from "./openLink";
import { followUpdates } from "./updates";
import { offerRecovery, startAutosave } from "./autosave";

const NUOCAD_COM_RELEASE = import.meta.env.VITE_LEGAL_LINKS === "nuocad.com";

export function start(runtime: Worker): void {
  // Before the app first renders, so no control shows the developer wording first. The desktop app built for GitHub
  // Releases words it for users too; a local package keeps the developer wording (the electron-edition plan, decision 7).
  if (NUOCAD_COM_RELEASE || import.meta.env.VITE_DESKTOP_RELEASE === "github") setUnportedWording(VISITOR_WORDING);
  // Unsaved changes are kept in case of a crash: the app's own, as an app that embeds NuoCAD has its own way to keep designs.
  startAutosave();
  const mounted = mountNuoCAD(document.getElementById("root")!, { runtime });
  // The gallery's list (each demo's calls and picture) is not needed for the first render: it comes once the app drew.
  const listed = mounted.ready.then(() => import("./demoCatalog")).then(
    (m) => setDemoCatalog(m.appDemos()),
    () => useStore.getState().say("The demos did not load. Reload the page to see them.", true),
  );
  // What was left unsaved last time. A page opened for a design link shows that: File › Recover Unsaved Designs… has them.
  if (location.hash.length <= 1) void mounted.ready.then(offerRecovery);
  // A design link in the page's address (docs/plans/2026-12-27-design-links.md), now or pasted into the tab later.
  followAddress(listed);
  // The desktop edition (src/electron/) is told when the runtime loaded whole or why it did not start, and then hands over
  // the designs the system asked it to open.
  // The web edition offers it for download (Help, About).
  const d = desktop();
  if (d) {
    // A design the system hands the app (a .nuocad file opened with it) opens as File › Open's would, each after the one
    // before (which may still ask about unsaved changes), so the last one given is the one that stays open.
    let opening: Promise<unknown> = Promise.resolve();
    d.onOpenFile((file) => void (opening = opening.then(() => openGiven(file)).catch(() => undefined)));
    // So does a nuocad:// link.
    d.onOpenLink((link) => void (opening = opening.then(() => listed).then(() => openLinkText(link)).catch(() => undefined)));
    // Updates (EL5): the main process checks and installs; the page says so and offers Help › Restart to Update.
    followUpdates(d);
    void mounted.ready.then(kernelSettled).then(() => d.ready(useStore.getState().startError));
    // The window's title names the design and whether it has unsaved changes.
    let shown: { name: string; edited: boolean } | null = null;
    const tell = () => {
      const s = useStore.getState();
      const name = s.doc.name;
      const edited = unsaved(s);
      if (!shown || shown.name !== name || shown.edited !== edited) {
        shown = { name, edited };
        d.document(name, edited);
      }
    };
    tell();
    useStore.subscribe(tell);
  } else setDesktopDownloads(true);
  // The desktop app links them too, on the site: nuocad.com's operator distributes it (docs/plans/2026-12-20-electron-
  // edition.md, decision 6). Its build (scripts/electron-package.ts) sets VITE_EDITION.
  if (import.meta.env.VITE_EDITION === "desktop") d && setLegalLinks(NUOCAD_COM_ONLINE);
  else if (NUOCAD_COM_RELEASE) setLegalLinks(NUOCAD_COM);
}
