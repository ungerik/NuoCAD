// The browser app's entry point: the CAD runtime worker and the app mounted on #root, through the package's UI entry
// as an embedding app mounts it (docs/library.md); then the app's own demo gallery (src/ui/demoCatalog.ts) and, in
// nuocad.com's release alone (scripts/build-release.sh sets VITE_LEGAL_LINKS), that site's legal notice and privacy
// note in the Help menu (src/ui/about.ts) and its visitor wording for what is not there yet (src/ui/unported.ts): another
// host of this build has its own operator and pages, and the package leaves them out too. Vite folds the test into a
// constant, so no other build bundles either.

import { mountNuoCAD } from "../lib/ui.js";
import { appDemos } from "./demoCatalog";
import { setDemoCatalog } from "./demos";
import { NUOCAD_COM, setDesktopDownloads, setLegalLinks } from "./about";
import { unsaved, useStore } from "./store";
import { setUnportedWording } from "./unported";
import { VISITOR_WORDING } from "./unportedVisitor";
import type {} from "../electron/api.js";

const NUOCAD_COM_RELEASE = import.meta.env.VITE_LEGAL_LINKS === "nuocad.com";

// Before the app first renders, so no control shows the developer wording first.
if (NUOCAD_COM_RELEASE) setUnportedWording(VISITOR_WORDING);
const runtime = new Worker(new URL("../runtime/worker.ts", import.meta.url), { type: "module" });
const mounted = mountNuoCAD(document.getElementById("root")!, { runtime });
setDemoCatalog(appDemos());
// The desktop edition (src/electron/) is told when the runtime answered or why it did not start.
// The web edition offers it for download (Help, About).
const desktop = window.nuocadDesktop;
if (desktop) {
  void mounted.ready.then(() => desktop.ready(useStore.getState().startError));
  // The window's title names the design and whether it has unsaved changes.
  let shown = "";
  const tell = () => {
    const s = useStore.getState();
    const now = `${s.doc.name}\n${unsaved(s)}`;
    if (now !== shown) (shown = now), desktop.document(s.doc.name, unsaved(s));
  };
  tell();
  useStore.subscribe(tell);
} else setDesktopDownloads(true);
if (NUOCAD_COM_RELEASE) setLegalLinks(NUOCAD_COM);
