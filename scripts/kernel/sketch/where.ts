// Tells the solver of the gate which test it is solving for (gate-solver.ts).

import path from "node:path";
import { beforeEach } from "vitest";

beforeEach(({ task }) => {
  const names: string[] = [];
  for (let t: { name: string; suite?: unknown } | undefined = task; t; t = t.suite as typeof t) names.unshift(t.name);
  (globalThis as Record<symbol, unknown>)[Symbol.for("ks0.where")] = `${path.basename(task.file.name)} > ${names.filter((n) => n !== task.file.name).join(" > ")}`;
});
