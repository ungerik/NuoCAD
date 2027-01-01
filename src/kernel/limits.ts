// A time limit for everything one call asks of the kernel (docs/kernel-api.md, "A deadline"). What a limit stops has not
// failed: it would be built with more time, or on a faster machine. So it is thrown as a KernelStopped, which no place that
// gets over a KernelFailure catches, and whoever set the limit refuses the whole call.

/** A call ran into its time limit. */
export class KernelStopped extends Error {
  constructor(
    /** The limit, in ms. */
    readonly limit: number,
  ) {
    super(`stopped after ${limit / 1000} s`);
  }
}

/** What a kernel offers beside Kernel (kernel.ts) when it can hold a call to a limit. */
export interface Limits {
  /** Runs `f` for at most `ms`. The kernel looks at the clock before each request and at some points inside one, so `f` can
   *  take longer, but never stops sooner. Throws a KernelStopped when a request was stopped or not begun, also where `f` got
   *  over that. Inside another limit it is that one's. */
  within<T>(ms: number, f: () => T): T;
  /** Throws a KernelStopped when the limit of the call that runs has passed. */
  stopWhenOver(): void;
  /** Whether the call that runs was stopped: what it has made since is not to be kept. */
  readonly stopped: boolean;
}

/** `kernel` as one that can be held to a limit, or null: a LateKernel is none until it has loaded. */
export const limitsOf = (kernel: object | undefined): Limits | null => (kernel && "within" in kernel ? (kernel as Limits) : null);

/** For a catch that gets over whatever a kernel request threw: a stop goes on. */
export function unlessStopped(e: unknown): void {
  if (e instanceof KernelStopped) throw e;
}
