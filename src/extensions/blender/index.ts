// The Blender extension that comes with NuoCAD: it reads .blend files (step E10 of
// docs/plans/2026-11-18-extensions-mesh-assemblies.md, "Blender files"). It is made with nothing but `nuocad/sdk`, as any
// extension is, and its reader loads once a .blend is inserted.

import type { ExtensionDef } from "../../lib/sdk.js";
import { isBlend, isPacked } from "./file.js";

export const BLENDER: ExtensionDef = {
  id: "com.nuocad.blender",
  version: "1.0.0",
  importers: [
    {
      format: "blend",
      title: "Blender",
      extensions: [".blend"],
      sniff: (b) => isBlend(b) || isPacked(b),
      convert: async (input) => (await import("./convert.js")).convert(input),
    },
  ],
};
