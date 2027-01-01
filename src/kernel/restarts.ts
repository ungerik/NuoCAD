// A kernel that can start again after a crash. OCCT now and then runs into a trap (an offset that has no answer, a pointer
// into nothing), which ends the module's instance and every body in it; the design's log, which says how each body is
// made, is untouched. So whoever keeps a design starts the kernel again and builds the design anew
// (src/runtime/runtime.ts CadRuntime.request, DesignOps.rebuild).

/** What a kernel offers beside Kernel (kernel.ts) when it can start again. */
export interface Restarts {
  /** How it crashed; null while it runs. Until it has started again it refuses every call. */
  readonly crashed: string | null;
  /** How often it started again. The bodies made before the last time are gone, and it refuses them. */
  readonly restarted: number;
  /** Starts it again, with no bodies; nothing happens while it runs. It rejects when a new instance cannot be had. */
  restart(): Promise<void>;
}

/** `kernel` as one that can start again, or null where it cannot; a LateKernel can once it has loaded.
 *  Undefined where a DesignOps is made without one, to list its commands. */
export const restartsOf = (kernel: object | undefined): Restarts | null => (kernel && "restart" in kernel ? (kernel as Restarts) : null);

/** How `kernel` crashed; null while it runs, or when it is one that cannot start again. */
export const crashOf = (kernel: object | undefined): string | null => restartsOf(kernel)?.crashed ?? null;

/** How often one thing may crash the kernel. The first time can be the fault of what ran before it. */
const TRIES = 2;

/** What crashed a kernel: a step, a requirement or a body to be drawn that did so twice is not run again, or a design that
 *  holds it could never be opened. */
export class Crashes {
  private readonly counts = new Map<string, number>();
  private readonly how = new Map<string, string>();
  private running: (() => string) | null = null;
  /** Whether the crash that ended the kernel is counted already. */
  private counted = false;
  /** How many crashes were laid to something. */
  blamed = 0;

  constructor(private readonly kernel: object) {}

  /** Runs `f`, whose crash is the fault of what `key` names, unless something inside it says better (`blame`). `key` is
   *  asked after the crash, so it may not ask the kernel. */
  during<T>(key: () => string, f: () => T): T {
    const outer = this.running;
    this.settle();
    this.running = key;
    try {
      return f();
    } finally {
      this.settle();
      this.running = outer;
    }
  }

  /** From here on what `during` runs is the fault of `key`. */
  blame(key: string): void {
    this.settle();
    if (this.running) this.running = () => key;
  }

  /** Whether what `key` names crashed the kernel too often to be run again. */
  knows(key: () => string): boolean {
    return this.counts.size > 0 && (this.counts.get(key()) ?? 0) >= TRIES;
  }

  /** How what `key` names crashed the kernel the last time. */
  said(key: () => string): string | null {
    return this.how.get(key()) ?? null;
  }

  private settle(): void {
    const crash = crashOf(this.kernel), crashed = crash !== null;
    const count = crashed && !this.counted;
    this.counted = crashed;
    if (!count || !this.running) return;
    const key = this.running();
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    this.how.set(key, crash!);
    this.blamed++;
  }
}

const crashes = new WeakMap<object, Crashes>();

/** What crashed `kernel`, for every design built on it. */
export function crashesOf(kernel: object): Crashes {
  let c = crashes.get(kernel);
  if (!c) crashes.set(kernel, (c = new Crashes(kernel)));
  return c;
}
