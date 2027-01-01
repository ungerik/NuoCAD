// The comparison's rules for every operation, from the six families' files. `memoryBytes` has none: how much
// memory an instance has is its own.

import type { Op } from "../../../src/kernel/kernel.js";
import type { Rules } from "../compare.js";
import { EXCHANGE } from "./exchange.js";
import { ROUNDS } from "./rounds.js";
import { SECTIONS } from "./sections.js";
import { SOLIDS } from "./solids.js";
import { SURFACES } from "./surfaces.js";
import { SWEEPS } from "./sweeps.js";

export const RULES: Rules<Op> = { ...SOLIDS, ...ROUNDS, ...SWEEPS, ...SURFACES, ...EXCHANGE, ...SECTIONS };
