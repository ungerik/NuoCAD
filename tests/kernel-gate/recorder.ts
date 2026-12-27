// The recorder round a GeometryKernel, for tests only: it notes which methods each test calls, so that the tests and
// recorded sessions that need only some of the methods can be listed (scripts/kernel/frozen-set.ts). tests/support.ts
// puts it round the kernel when KERNEL_RECORD names a directory, and it writes one JSON file per test file there.
//
// Counted are the calls from outside the kernel. What an adapter calls on itself (fillet reads the topology) is its own
// business and another adapter's may differ. Calls made outside a test (a beforeAll that builds the part its tests read)
// count for every test of the file.

import fs from "node:fs";
import path from "node:path";
import { METHODS, type Method } from "./methods.js";

/** What one test file did with the shared kernel. */
export interface FileCalls {
  /** Relative to the repository. */
  readonly file: string;
  /** Calls by method made outside any test: in hooks. */
  readonly hooks: Readonly<Partial<Record<Method, number>>>;
  readonly tests: readonly TestCalls[];
}

export interface TestCalls {
  /** The titles of the describes round it and its own, joined as vitest joins them. */
  readonly name: string;
  readonly state: string;
  readonly calls: Readonly<Partial<Record<Method, number>>>;
}

type Counts = Partial<Record<Method, number>>;

/** `kernel` with `before` called ahead of each call from outside. The adapter's own calls to itself stay its own, and
 *  what a test asks of it beside the methods (its class) is still there. */
export function watched<K extends object>(kernel: K, before: (method: Method) => void): K {
  const out = Object.create(kernel) as Record<string, unknown>;
  for (const m of METHODS) {
    const f = (kernel as Record<string, unknown>)[m];
    if (typeof f !== "function") continue;
    out[m] = (...args: unknown[]) => {
      before(m);
      return (f as (...a: unknown[]) => unknown).apply(kernel, args);
    };
  }
  return out as K;
}

export class CallRecorder {
  private readonly hooks: Counts = {};
  private readonly tests: { name: string; state: string; calls: Counts }[] = [];
  private current: Counts = this.hooks;

  watch<K extends object>(kernel: K): K {
    return watched(kernel, (m) => (this.current[m] = (this.current[m] ?? 0) + 1));
  }

  start(name: string): void {
    this.tests.push({ name, state: "run", calls: (this.current = {}) });
  }

  end(state: string): void {
    const test = this.tests.at(-1);
    if (test) test.state = state;
    this.current = this.hooks;
  }

  of(file: string): FileCalls {
    return { file, hooks: this.hooks, tests: this.tests };
  }

  write(dir: string, file: string): void {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${file.replace(/[\\/]/g, "__")}.json`), JSON.stringify(this.of(file)));
  }
}
