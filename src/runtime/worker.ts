// The browser app's UI runtime: a dedicated Web Worker that loads OCCT and planegcs once and answers protocol requests,
// so a long rebuild never freezes the page. Vite bundles this file as a module worker and emits the two .wasm files.
//
// It says ready as soon as the sketch solver is there (answer.ts). Everything that belongs to OCCT, its .wasm and the
// code around it (replicad and src/kernel/replicad.ts, a chunk of its own), loads beside that and is waited for only by
// what needs a solid.

import occt from "replicad-opencascadejs/wasm?url";
import planegcs from "@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm?url";
import { initPlanegcsSolver } from "../sketch/planegcs.js";
import { registerBundledExtensions } from "../extensions/index.js";
import { serveLoading } from "./answer.js";
import type { GeometryKernel } from "../kernel/types.js";

registerBundledExtensions();
const solver = initPlanegcsSolver({ locateFile: () => planegcs });
// The .wasm is asked for now, not once the chunk that uses it has run: it is by far the largest download.
const module = compiled(occt);
module.catch(() => undefined); // initReplicadKernel reports it
const kernel: Promise<GeometryKernel> = import("../kernel/replicad.js").then((m) => m.initReplicadKernel({ module }));

void serveLoading({ kernel, solver });

/** Compiled while it downloads. A host that serves .wasm under another content type, or this one with a parameter, both
 *  of which a streaming compile refuses, has it compiled from its bytes. A download that fails or breaks off is asked
 *  for once more: it is the largest, and without it there are no solids until the page is loaded again. */
async function compiled(url: string, again = true): Promise<WebAssembly.Module> {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    const streams = response.headers.get("content-type")?.toLowerCase() === "application/wasm";
    return await (streams ? WebAssembly.compileStreaming(response) : WebAssembly.compile(await response.arrayBuffer()));
  } catch (e) {
    if (again) return compiled(url, false);
    throw e;
  }
}
