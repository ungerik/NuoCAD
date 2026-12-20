// The browser app's entry point: the CAD runtime worker and the app mounted on #root, through the package's UI entry
// as an embedding app mounts it (docs/library.md); then the app's own demo gallery (src/ui/demoCatalog.ts) and, in
// nuocad.com's release alone (scripts/build-release.sh sets VITE_LEGAL_LINKS), that site's legal notice and privacy
// note in the Help menu (src/ui/about.ts) and its visitor wording for what is not there yet (src/ui/unported.ts): another
// host of this build has its own operator and pages, and the package leaves them out too. Vite folds the test into a
// constant, so no other build bundles either.

import { mountNuoCAD } from "../lib/ui.js";
import { appDemos } from "./demoCatalog";
import { setDemoCatalog } from "./demos";
import { NUOCAD_COM, setLegalLinks } from "./about";
import { setUnportedWording } from "./unported";
import { VISITOR_WORDING } from "./unportedVisitor";

const NUOCAD_COM_RELEASE = import.meta.env.VITE_LEGAL_LINKS === "nuocad.com";

// Before the app first renders, so no control shows the developer wording first.
if (NUOCAD_COM_RELEASE) setUnportedWording(VISITOR_WORDING);
const runtime = new Worker(new URL("../runtime/worker.ts", import.meta.url), { type: "module" });
mountNuoCAD(document.getElementById("root")!, { runtime });
setDemoCatalog(appDemos());
if (NUOCAD_COM_RELEASE) setLegalLinks(NUOCAD_COM);
