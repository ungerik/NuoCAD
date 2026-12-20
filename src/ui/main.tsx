// The browser app's entry point: the CAD runtime worker and the app mounted on #root, through the package's UI entry
// as an embedding app mounts it (docs/library.md); then the app's own demo gallery (src/ui/demoCatalog.ts) and, in
// nuocad.com's release alone (scripts/build-release.sh sets VITE_LEGAL_LINKS), that site's legal notice and privacy
// note in the Help menu (src/ui/about.ts): another host of this build has its own operator and pages, and the package
// leaves them out too.

import { mountNuoCAD } from "../lib/ui.js";
import { appDemos } from "./demoCatalog";
import { setDemoCatalog } from "./demos";
import { NUOCAD_COM, setLegalLinks } from "./about";

const runtime = new Worker(new URL("../runtime/worker.ts", import.meta.url), { type: "module" });
mountNuoCAD(document.getElementById("root")!, { runtime });
setDemoCatalog(appDemos());
if (import.meta.env.VITE_LEGAL_LINKS === "nuocad.com") setLegalLinks(NUOCAD_COM);
