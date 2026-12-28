// How a second adapter of GeometryKernel is plugged into the tests beside today's (docs/kernel-gate-km0-measuring.md,
// "Plugging in a second adapter"). KERNEL_SECOND names a TypeScript or JavaScript file, relative to the repository, that
// exports `openAdapter`.

import path from "node:path";
import { pathToFileURL } from "node:url";
import type { GeometryKernel } from "../../src/kernel/types.js";
import type { Carrying } from "./carried.js";
import type { Method } from "./methods.js";

export interface SecondAdapter {
  /** What the reports call it. */
  readonly name: string;
  /** The methods it implements. A call of any other is stopped by the harness, whatever `kernel` would do with it. */
  readonly methods: readonly Method[];
  /** It refuses with KernelFailure of src/kernel/types.ts: the app asks for that class. Its bodies are objects of its own
   *  with `__brand: "Body"`, by which the harness finds them in arguments and results. */
  readonly kernel: Partial<GeometryKernel>;
  /** Allocates memory that has nothing to do with the next call and keeps some of it, so that the call finds its instance's
   *  heap in another state: KERNEL_DISTURB=1 runs it before every call. OCCT orders some results by memory address. */
  readonly disturb?: () => void;
  /** Takes over bodies that only today's adapter made. With it a run compares the methods this adapter has and leaves the
   *  others to today's; without it, and always in a run of the frozen set, a call of any other is a difference. */
  readonly carrying?: Carrying;
  /** One call into the module that does nothing there, for scripts/kernel/timing.ts to time. */
  readonly emptyCall?: () => void;
}

export type OpenAdapter = () => Promise<SecondAdapter>;

const ROOT = path.resolve(import.meta.dirname, "..", "..");
/** Today's adapter once more, its bodies hidden behind handles: what the harness is checked with. */
const TODAY = "tests/kernel-gate/today.ts";

/** The `openAdapter` a file exports. */
export async function adapterFile(file: string): Promise<OpenAdapter> {
  const from = path.resolve(ROOT, file);
  const { openAdapter } = (await import(/* @vite-ignore */ pathToFileURL(from).href)) as { openAdapter?: OpenAdapter };
  if (!openAdapter) throw new Error(`${from} exports no openAdapter (tests/kernel-gate/adapter.ts)`);
  return openAdapter;
}

export async function openSecond(file: string | undefined): Promise<SecondAdapter> {
  if (file === "") throw new Error("KERNEL_SECOND names no file");
  return (await adapterFile(file ?? TODAY))();
}
