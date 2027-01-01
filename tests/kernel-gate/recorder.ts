// The recorder round a Kernel, for tests only: it notes which operations each test asks for, so that the tests and
// recorded sessions that need only some of them can be listed (scripts/kernel/frozen-set.ts). tests/support.ts
// puts it round the kernel when KERNEL_RECORD names a directory, and it writes one JSON file per test file there.
//
// Counted are the calls from outside the kernel. What an adapter calls on itself (fillet reads the topology) is its own
// business and another adapter's may differ. Calls made outside a test (a beforeAll that builds the part its tests read)
// count for every test of the file.

import fs from "node:fs";
import path from "node:path";
import type { Kernel, Op } from "../../src/kernel/kernel.js";
import { wrapped } from "./wrapped.js";

/** What one test file did with the shared kernel. */
export interface FileCalls {
  /** Relative to the repository. */
  readonly file: string;
  /** Calls by operation made outside any test: in hooks. */
  readonly hooks: Readonly<Partial<Record<Op, number>>>;
  readonly tests: readonly TestCalls[];
}

export interface TestCalls {
  /** The titles of the describes round it and its own, joined as vitest joins them. */
  readonly name: string;
  readonly calls: Readonly<Partial<Record<Op, number>>>;
}

/** The name of the JSON file that holds what a test file did. */
export const reportName = (file: string): string => `${file.replace(/[\\/]/g, "__")}.json`;

type Counts = Partial<Record<Op, number>>;

export class CallRecorder {
  private readonly hooks: Counts = {};
  private readonly tests: { name: string; calls: Counts }[] = [];
  private current: Counts = this.hooks;

  /** `kernel` with each call from outside noted. The adapter's own calls to itself stay its own. */
  watch<K extends Kernel>(kernel: K): K {
    return wrapped(kernel, (request, budget) => {
      this.current[request.op] = (this.current[request.op] ?? 0) + 1;
      return kernel.run(request, budget);
    });
  }

  start(name: string): void {
    this.tests.push({ name, calls: (this.current = {}) });
  }

  end(): void {
    this.current = this.hooks;
  }

  of(file: string): FileCalls {
    return { file, hooks: this.hooks, tests: this.tests };
  }

  write(dir: string, file: string): void {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, reportName(file)), JSON.stringify(this.of(file)));
  }
}
