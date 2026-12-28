// The extensions that come with NuoCAD, registered wherever its runtime is loaded (src/runtime/load.ts, worker.ts). They
// are made with nothing but `nuocad/sdk`: what one of them needs, any extension can use.

import { registeredExtensions, registerExtension } from "../ops/commands/index.js";
import { BLENDER } from "./blender/index.js";

export const BUNDLED = [BLENDER];

/** Registers them, those that are not yet. */
export function registerBundledExtensions(): void {
  const there = new Set(registeredExtensions().map((e) => e.id));
  for (const e of BUNDLED) if (!there.has(e.id)) registerExtension(e);
}
