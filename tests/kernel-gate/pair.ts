// Two kernels as one, for tests: every call runs on the first, the kernel module that ships, and on the
// second, and the two results are compared (compare.ts). The caller gets the first's result and bodies, so a test goes on
// as it does without the harness, and what differs is kept until the test ends (switch.ts fails it then): a refusal thrown
// here instead would be caught by the code under test, as a kernel's own refusal is.
//
// Bodies are kept in pairs: each body the first adapter returns is remembered with the second adapter's body from the same
// place of the same result, and a later call hands each adapter its own.

import { isMeshBody } from "../../src/kernel/meshbody.js";
import type { Kernel, Op } from "../../src/kernel/kernel.js";
import { KernelFailure, type Body } from "../../src/kernel/types.js";
import type { SecondAdapter } from "./adapter.js";
import { bodiesIn, exchangeBodies } from "./bodies.js";
import { compareBodies, Comparison, newTally, outcomeOf, sameEnd, type Outcome, type Moved, type Reader, type Tally } from "./compare.js";
import { RULES } from "./families/index.js";
import { wrapped, type Run } from "./wrapped.js";

export interface OpTally extends Tally {
  calls: number;
  /** Calls both adapters refused with the same sentence. */
  refused: number;
  /** Bodies read and compared after the call that made them. */
  bodies: number;
  /** Calls whose results differ. */
  different: number;
}

export const newOpTally = (): OpTally => ({ ...newTally(), calls: 0, refused: 0, bodies: 0, different: 0 });

/** What a run compared, by operation. */
export type Tallies = Partial<Record<Op, OpTally>>;

export class OutsideSlice extends Error {
  constructor(readonly op: Op, name: string) {
    super(`${name} does not implement ${op}, and no other adapter answers for it`);
  }
}

export class Watch {
  readonly tallies: Tallies = {};
  private differences: string[] = [];
  private gravest: Moved | null = null;

  of(op: Op): OpTally {
    return (this.tallies[op] ??= newOpTally());
  }

  report(line: string, moved: Moved = "geometry"): void {
    this.differences.push(line);
    if (this.gravest !== "geometry") this.gravest = moved;
  }

  /** What the differences that `take` gives next come to; null where there are none. */
  get moved(): Moved | null {
    return this.gravest;
  }

  /** What differed since the last time it was asked, or null. */
  take(): string | null {
    const found = this.differences;
    this.differences = [];
    this.gravest = null;
    if (!found.length) return null;
    return `the kernel's adapters differ in ${found.length} call(s):\n${found.slice(0, 5).join("\n")}${found.length > 5 ? `\n… and ${found.length - 5} more` : ""}`;
  }
}

const outside = (watch: Watch, second: SecondAdapter, op: Op): never => {
  // Kept as well as thrown: some callers take any failure of a read for "cannot be read" and go on.
  const e = new OutsideSlice(op, second.name);
  watch.report(e.message);
  throw e;
};

/** The second adapter on its own, in the first's place. */
export function alone(second: SecondAdapter, watch: Watch, disturb = false): Kernel {
  return wrapped(second.kernel, (request, budget) => {
    if (!second.ops.includes(request.op)) outside(watch, second, request.op);
    watch.of(request.op).calls++;
    if (disturb) second.disturb?.();
    return second.kernel.run(request, budget);
  });
}

/** The two adapters side by side. `disturb` runs before every call of either: see SecondAdapter. */
export function pair<K extends Kernel>(first: K, second: SecondAdapter, watch: Watch, disturb?: () => void): K {
  const theirs = new WeakMap<Body, Body>();
  let call = 0;

  /** The second adapter's own body for one of the first's. A mesh body that a command read from a file is plain data of
   *  src/kernel/meshbody.ts and no adapter's: both take it as it is. */
  const other = (body: Body): Body => {
    const b = theirs.get(body);
    if (b) return b;
    if (isMeshBody(body)) return body;
    throw new Unpaired();
  };

  return wrapped(first, (request, budget) => {
    const { op } = request;
    if (!second.ops.includes(op)) outside(watch, second, op);
    const rule = RULES[op] as (c: Comparison, a: unknown, b: unknown, request: unknown) => void;
    const n = ++call, tally = watch.of(op), c = new Comparison(tally);
    tally.calls++;
    const differs = () => {
      tally.different++;
      watch.report(`call ${n}, ${op}:\n${c.lines.map((l) => `  ${l}`).join("\n")}`, c.moved ?? undefined);
    };
    // The second adapter's request ahead of the call: the first may not have made a body in it.
    const handed = outcomeOf(() => exchangeBodies(request, other));
    disturb?.();
    const ours = outcomeOf(() => first.run(request, budget));
    if ("thrown" in handed) {
      if (!(handed.thrown instanceof Unpaired)) throw handed.thrown;
      c.say("a body in its request was made by neither adapter, or by a call the second adapter refused: the call ran on the first adapter only");
      differs();
      return given(ours);
    }
    disturb?.();
    const its = outcomeOf(() => second.kernel.run(handed.value, budget));
    const a = ended(ours), b = ended(its);
    if (sameEnd(c, a, b)) {
      const x = (a as { value: unknown }).value;
      // An answer of another form than the interface's must not throw into the command that asked: it is a difference.
      const compared = outcomeOf(() => {
        const mine = bodiesIn(x), twins = new Map(bodiesIn(b.value).map((y) => [y.path, y.body]));
        for (const { path, body } of mine) if (twins.has(path) && !theirs.has(body)) theirs.set(body, twins.get(path)!);
        rule(c, x, b.value, request);
        c.exact("the notices", noticesOf(ours), noticesOf(its));
        for (const { path, body } of mine) {
          const twin = twins.get(path);
          twins.delete(path);
          if (!twin) {
            c.say(`a body at ${path || "the result"} that the second adapter's result has not (a body is an object with __brand: "Body")`);
            continue;
          }
          tally.bodies++;
          compareBodies(c, first, body, second.kernel as Reader, twin);
        }
        for (const path of twins.keys()) c.say(`no body at ${path || "the result"}, where the second adapter's result has one`);
      });
      if ("thrown" in compared) c.say(`the second adapter's result can't be compared: ${String(compared.thrown)}`);
    } else if ("thrown" in a && !c.lines.length) tally.refused++;
    if (c.lines.length) differs();
    return given(ours);
  });
}

type Ran = Outcome<ReturnType<Run>>;

/** How a run ended for its caller: with a value, or with what `take` throws. */
const ended = (ran: Ran): Outcome<unknown> => ("thrown" in ran ? ran : ran.value.ok ? { value: ran.value.value } : { thrown: KernelFailure.of(ran.value.failure) });
const noticesOf = (ran: Ran): string[] => ("value" in ran && ran.value.ok ? ran.value.notices.map((n) => `${n.code}: ${n.detail}`) : []);

class Unpaired extends Error {}

function given<T>(o: Outcome<T>): T {
  if ("thrown" in o) throw o.thrown;
  return o.value;
}
