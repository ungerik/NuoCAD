// The browser app's UI runtime: a dedicated Web Worker that loads OCCT and planegcs once and answers protocol requests,
// so a long rebuild never freezes the page. Vite bundles this file as a module worker and emits the two .wasm files.

import occt from "replicad-opencascadejs/wasm?url";
import planegcs from "@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm?url";
import { serveRuntime } from "./serve.js";

void serveRuntime({ occt, planegcs });
