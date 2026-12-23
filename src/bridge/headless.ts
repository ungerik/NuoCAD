// The bridge's own headless runtime (docs/plans/2026-12-18-agent-views.md, step V10, the owner's decision 7): what an
// agent's session works on while no NuoCAD tab is linked, instead of answering Unavailable. The same tools as the tab
// lists (the view tools drawn in software, `ui` refused), over a CAD runtime in Node (OCCT's wasm, as nuocad-mcp runs
// it), loaded when the first such call comes, not at the bridge's start. No file handlers: a file command answers
// Unavailable here, since the bridge has no design folder of its own.

import type { McpSurface } from "../mcp/dispatch.js";

export async function headlessSurface(): Promise<McpSurface> {
  const [{ loadCadRuntime }, { toolContext }, { nuocadTools }, { nuocadResources }, { viewResources, viewTools }, { uiTools }, { headlessViewEndpoint }] = await Promise.all([
    import("../runtime/load.js"),
    import("../mcp/context.js"),
    import("../mcp/tools.js"),
    import("../mcp/resources.js"),
    import("../mcp/view.js"),
    import("../mcp/ui.js"),
    import("../view/headless.js"),
  ]);
  const runtime = await loadCadRuntime();
  const context = toolContext(runtime);
  const endpoint = headlessViewEndpoint(async () => {
    const r = await context.request({ kind: "snapshot" });
    if (r.kind !== "snapshot") throw new Error(`the runtime answered ${r.kind} to a snapshot`);
    return r.snapshot;
  }, { unsaved: () => runtime.ops.revision > 0 }); // no file holds any of it
  // The view resources too (the selection), as the relay lists them: none goes unanswered for want of a tab.
  return { tools: [...nuocadTools(), ...viewTools(endpoint), ...uiTools(null)], resources: [...nuocadResources(), ...viewResources(endpoint)], context };
}
