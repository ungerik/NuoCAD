// Dev server hot updates for modules that subscribe at load (useStore.subscribe, camera.subscribe): running such a module
// again would add its listeners a second time, so an edit, a preview or a closing card would go out twice. Those modules
// reload the page instead. A production build has no import.meta.hot, and this does nothing.

import type { ViteHotContext } from "vite/types/hot.js";

/** Call as `reloadOnHotUpdate(import.meta.hot)` in a module whose load subscribes to something that outlives it. */
export function reloadOnHotUpdate(hot: ViteHotContext | undefined): void {
  hot?.dispose(() => location.reload());
}
