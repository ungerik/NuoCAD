// The command definitions (docs/plans/2026-11-21-agent-interface.md, stage 1): an explicit list, no directory scan,
// so a bundler sees every one. Importing this module loads no WASM and touches no DOM (scripts/gen-catalogue.ts
// imports it). The map by id lives here rather than in registry.ts, which the definitions import.

import type { AnyCommandDef } from "../registry.js";
import { inspectMeasure } from "./inspect.measure.js";
import { sketchExportDxf } from "./sketch.export_dxf.js";
import { sketchInspect } from "./sketch.inspect.js";
import { sketchSolve } from "./sketch.solve.js";

export const DEFINITIONS: readonly AnyCommandDef[] = [sketchInspect, sketchSolve, inspectMeasure, sketchExportDxf];

/** Every definition by its id. */
export const REGISTRY: ReadonlyMap<string, AnyCommandDef> = new Map(DEFINITIONS.map((d) => [d.id, d]));
