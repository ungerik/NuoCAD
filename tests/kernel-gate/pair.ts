// Two adapters of GeometryKernel as one, for tests: every call runs on today's adapter and on the second, and the two
// results are compared (compare.ts). The caller gets today's result and today's bodies, so a test goes on as it does
// without the harness, and what differs is kept until the test ends (switch.ts fails it then): a refusal thrown
// here instead would be caught by the code under test, as a kernel's own refusal is.
//
// Bodies are kept in pairs: each body today's adapter returns is remembered with the second adapter's body from the same
// place of the same result, and a later call hands each adapter its own. A second adapter that has only some of the methods
// can take over what the others made (carried.ts): every call of a method it has is then compared, whatever made its
// bodies, and the report says how many calls were left to today's adapter.

import { isMeshBody } from "../../src/kernel/meshbody.js";
import type { Body, GeometryKernel } from "../../src/kernel/types.js";
import type { SecondAdapter } from "./adapter.js";
import { bytesOf, partsOf, type Carrying } from "./carried.js";
import { bodiesIn, exchangeBodies } from "./bodies.js";
import { compareBodies, Comparison, newTally, outcomeOf, sameEnd, type Outcome, type Reader, type Tally } from "./compare.js";
import { RULES } from "./families/index.js";
import { METHODS, type Method } from "./methods.js";

export interface MethodTally extends Tally {
  calls: number;
  /** Calls both adapters refused with the same sentence. */
  refused: number;
  /** Bodies read and compared after the call that made them. */
  bodies: number;
  /** Calls whose results differ. */
  different: number;
  /** Bodies today's adapter handed over before its calls, those handed over again among them. */
  carried: number;
  /** Calls that ran on today's adapter only: the second has not the method, or not yet what the call needs of it. */
  left: number;
  /** Reads of bodies it made that the second adapter does not have for such a body yet, and that were not compared. */
  unread: number;
}

export const newMethodTally = (): MethodTally => ({ ...newTally(), calls: 0, refused: 0, bodies: 0, different: 0, carried: 0, left: 0, unread: 0 });

/** What a run compared, by method. */
export type Tallies = Partial<Record<Method, MethodTally>>;

export class OutsideSlice extends Error {
  constructor(readonly method: Method, name: string) {
    super(`${name} does not implement GeometryKernel.${method}, and no other adapter answers for it`);
  }
}

export class Watch {
  readonly tallies: Tallies = {};
  private differences: string[] = [];

  of(method: Method): MethodTally {
    return (this.tallies[method] ??= newMethodTally());
  }

  report(line: string): void {
    this.differences.push(line);
  }

  /** What differed since the last time it was asked, or null. */
  take(): string | null {
    const found = this.differences;
    this.differences = [];
    if (!found.length) return null;
    return `the kernel's adapters differ in ${found.length} call(s):\n${found.slice(0, 5).join("\n")}${found.length > 5 ? `\n… and ${found.length - 5} more` : ""}`;
  }
}

/** `base` with every method of GeometryKernel replaced by `method(name)`; what else a caller asks of it is still there. */
function withMethods<K extends object>(base: K, method: (name: Method) => (...args: unknown[]) => unknown): K {
  const out = Object.create(base) as Record<string, unknown>;
  for (const m of METHODS) out[m] = method(m);
  return out as K;
}

const outside = (watch: Watch, second: SecondAdapter, m: Method) => (): never => {
  // Kept as well as thrown: some callers take any failure of a read for "cannot be read" and go on.
  const e = new OutsideSlice(m, second.name);
  watch.report(e.message);
  throw e;
};

type Call = (...args: readonly unknown[]) => unknown;
const calling = (k: object, m: Method) => (k as Record<Method, Call | undefined>)[m];

/** The second adapter on its own, in today's place. */
export function alone(second: SecondAdapter, watch: Watch, disturb = false): GeometryKernel {
  return withMethods(second.kernel, (m) => {
    // Said beside the module's methods, as no operation of it.
    if (m === "memoryBytes" && second.kernel.memoryBytes) return () => second.kernel.memoryBytes!();
    const f = second.methods.includes(m) ? calling(second.kernel, m) : undefined;
    if (!f) return outside(watch, second, m);
    return (...args) => {
      watch.of(m).calls++;
      if (disturb) second.disturb?.();
      return f.apply(second.kernel, args);
    };
  }) as GeometryKernel;
}

export interface Pairing {
  /** Runs before every call of either: see SecondAdapter. */
  readonly disturb?: (() => void) | undefined;
  /** Leaves the methods the second adapter has not to today's, and hands their bodies over. */
  readonly carry?: boolean;
}

/** Today's adapter and the second side by side. */
export function pair<K extends GeometryKernel>(today: K, second: SecondAdapter, watch: Watch, { disturb, carry = false }: Pairing = {}): K {
  if (carry && !second.carrying) throw new Error(`${second.name} takes no bodies over (tests/kernel-gate/adapter.ts, carrying)`);
  const carrying = carry ? second.carrying! : null;
  const theirs = new WeakMap<Body, Body>();
  let call = 0;

  /** The second adapter's own body for one of today's. A mesh body that a command read from a file is plain data of
   *  src/kernel/meshbody.ts and no adapter's: both take it as it is. */
  const other = (body: Body): Body => {
    const b = theirs.get(body);
    if (b) return b;
    if (isMeshBody(body)) return body;
    throw new Unpaired();
  };

  /** Gives the second adapter a body for each of today's in `args`, and sees that the two sides share the same parts. The
   *  bodies both adapters made themselves stay as long as they do. */
  const handOver = (args: readonly unknown[], { take, parts }: Carrying, tally: MethodTally): void => {
    const own = [...new Set(bodiesIn(args).map((x) => x.body))].filter((b) => !isMeshBody(b));
    const over = (bodies: readonly Body[]) => {
      const taken = take(bodies, () => bytesOf(bodies));
      if (taken.length !== bodies.length) throw new Error(`${second.name} took ${bodies.length} bodies over and has ${taken.length}`);
      bodies.forEach((b, i) => theirs.set(b, taken[i]!));
      tally.carried += bodies.length;
    };
    const alike = () => own.length < 2 || partsOf(own) === parts(own.map(other));
    const missing = own.filter((b) => !theirs.has(b));
    if (missing.length) over(missing);
    if (alike()) return;
    over(own);
    if (!alike()) throw new Error("bodies handed over together do not share the parts they share on today's adapter");
  };

  return withMethods(today, (m) => {
    const ours = calling(today, m);
    if (m === "memoryBytes" && carrying) return () => today.memoryBytes();
    const their = second.methods.includes(m) ? calling(second.kernel, m) : undefined;
    if (!ours || (!their && !carrying)) return outside(watch, second, m);
    if (!their) return (...args) => {
      watch.of(m).left++;
      return ours.apply(today, args);
    };
    const rule = RULES[m as keyof typeof RULES] as (c: Comparison, a: unknown, b: unknown, args: readonly unknown[]) => void;
    return (...args) => {
      const n = ++call, tally = watch.of(m), c = new Comparison(tally);
      tally.calls++;
      const differs = () => {
        tally.different++;
        watch.report(`call ${n}, ${m}:\n${c.lines.map((l) => `  ${l}`).join("\n")}`);
      };
      // The second adapter's arguments first: today's adapter may not have made a body in them.
      const handed = outcomeOf(() => {
        if (carrying) handOver(args, carrying, tally);
        return exchangeBodies(args, other);
      });
      disturb?.();
      const a = outcomeOf(() => ours.apply(today, args));
      if ("thrown" in handed) {
        if (!carrying && !(handed.thrown instanceof Unpaired)) throw handed.thrown;
        c.say(carrying ? `its bodies can't be handed over (${String(handed.thrown)}): the call ran on today's adapter only` : "a body in its arguments was made by neither adapter, or by a call the second adapter refused: the call ran on today's adapter only");
        differs();
        return given(a);
      }
      disturb?.();
      const b = outcomeOf(() => their.apply(second.kernel, handed.value as unknown[]));
      if (carrying?.lacks && "thrown" in b && carrying.lacks(b.thrown)) {
        tally.calls--;
        tally.left++;
        return given(a);
      }
      if (sameEnd(c, a, b)) {
        const x = (a as { value: unknown }).value;
        // A result of another form than the interface's must not throw into the command that asked: it is a difference.
        const compared = outcomeOf(() => {
          const mine = bodiesIn(x), its = new Map(bodiesIn(b.value).map((y) => [y.path, y.body]));
          for (const { path, body } of mine) if (its.has(path) && !theirs.has(body)) theirs.set(body, its.get(path)!);
          rule(c, x, b.value, args);
          for (const { path, body } of mine) {
            const twin = its.get(path);
            its.delete(path);
            if (!twin) {
              c.say(`a body at ${path || "the result"} that the second adapter's result has not (a body is an object with __brand: "Body")`);
              continue;
            }
            tally.bodies++;
            tally.unread += compareBodies(c, today, body, second.kernel as Reader, twin, carrying?.lacks);
          }
          for (const path of its.keys()) c.say(`no body at ${path || "the result"}, where the second adapter's result has one`);
        });
        if ("thrown" in compared) c.say(`the second adapter's result can't be compared: ${String(compared.thrown)}`);
      } else if ("thrown" in a && !c.lines.length) tally.refused++;
      if (c.lines.length) differs();
      return given(a);
    };
  });
}

class Unpaired extends Error {}

function given<T>(o: Outcome<T>): T {
  if ("thrown" in o) throw o.thrown;
  return o.value;
}
