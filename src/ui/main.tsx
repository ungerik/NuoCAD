// The browser app's entry point: the CAD runtime worker and the app mounted on #root, through the package's UI entry
// as an embedding app mounts it (docs/library.md); then the app's own demo gallery (src/ui/demoCatalog.ts) and the
// hosted site's legal notice and privacy note in the Help menu (src/ui/about.ts), which the package leaves out.

import { mountNuoCAD } from "../lib/ui.js";
import { appDemos } from "./demoCatalog";
import { setDemoCatalog } from "./demos";
import { NUOCAD_COM, setLegalLinks } from "./about";

const runtime = new Worker(new URL("../runtime/worker.ts", import.meta.url), { type: "module" });
mountNuoCAD(document.getElementById("root")!, { runtime });
setDemoCatalog(appDemos());
setLegalLinks(NUOCAD_COM);
