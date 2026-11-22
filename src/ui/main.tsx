// The browser app's entry point: the CAD runtime worker and the app mounted on #root, through the package's UI entry
// as an embedding app mounts it (docs/library.md).

import { mountNuoCAD } from "../lib/ui.js";

const runtime = new Worker(new URL("../runtime/worker.ts", import.meta.url), { type: "module" });
mountNuoCAD(document.getElementById("root")!, { runtime });
