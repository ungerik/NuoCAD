// The page's first script (index.html): starts the CAD runtime's worker, then loads the app (main.tsx). It is small and
// imports nothing, so the worker, and the WebAssembly it asks for, load beside the app's code instead of after it has
// loaded and run. The build lists the app's own chunks in index.html (vite.config.ts firstPaint), so importing them
// here costs no further round trip.

// `?kernel=replicad` runs the design on the kernel before NuoCAD's own, until that one goes (src/runtime/worker-replicad.ts).
const runtime = new URLSearchParams(location.search).get("kernel") === "replicad"
  ? new Worker(new URL("../runtime/worker-replicad.ts", import.meta.url), { type: "module" })
  : new Worker(new URL("../runtime/worker.ts", import.meta.url), { type: "module" });
// A worker that did not load says so at once, before the app is there to hear it. (A hello said that early is asked for
// again, src/runtime/client.ts.)
let failed: ErrorEvent | null = null;
runtime.onerror = (e) => void (failed = e);
// The build runs this script `async` from the page's head: from the browser's cache it may run before #root is parsed.
const parsed = new Promise<void>((done) => {
  if (document.readyState !== "loading") done();
  else document.addEventListener("DOMContentLoaded", () => done(), { once: true });
});
void Promise.all([import("./main"), parsed]).then(
  ([app]) => {
    app.start(runtime); // which connects: the runtime's client listens from here on
    if (failed) runtime.onerror?.(failed);
  },
  async (e: unknown) => {
    // The app's code did not load: the frame index.html draws would say "Loading" for good.
    await parsed;
    const status = document.querySelector("#frame [role=status]");
    if (status) status.textContent = "NuoCAD did not load. Check your connection and reload the page.";
    throw e;
  },
);
