// A kernel whose requests something else answers or sees first: the recorder, the harness that runs two adapters, and the
// tests' stand-ins.

import type { Budget } from "../../src/kernel/generated/api.js";
import type { AnswerOf, Kernel, KernelRequest, Op, Outcome, RequestOf } from "../../src/kernel/kernel.js";
import { KernelFailure } from "../../src/kernel/types.js";

export type Run = (request: KernelRequest, budget?: Budget) => Outcome<unknown>;

/** `kernel` with `run` in place of its own, which `take` asks too, a spy on it included. Every other member (`memoryBytes`, the bodies' ledger,
 *  its class) is the kernel's own and runs on the kernel itself, so that what it keeps, it keeps there. A member that is
 *  set on the result, as a test's spy is, stands in place of either. */
export function wrapped<K extends Kernel>(kernel: K, run: Run): K {
  const take = (request: KernelRequest): unknown => {
    const r = it.run(request);
    if (r.ok) return r.value;
    throw KernelFailure.of(r.failure, request);
  };
  const bound = new WeakMap<object, unknown>();
  const it: K = new Proxy(Object.assign(Object.create(kernel) as K, { run, take }), {
    get(replaced, name) {
      if (Object.hasOwn(replaced, name)) return (replaced as unknown as Record<PropertyKey, unknown>)[name];
      const own = (kernel as unknown as Record<PropertyKey, unknown>)[name];
      if (typeof own !== "function") return own;
      if (!bound.has(own)) bound.set(own, own.bind(kernel));
      return bound.get(own);
    },
  });
  return it;
}

/** What answers an operation in the kernel's place: as `take` does, with a value or a throw. */
export type StandIns = { readonly [O in Op]?: (request: RequestOf<O>) => AnswerOf<RequestOf<O>> };

/** `kernel` with `standIns` for the operations they name. What a stand-in throws comes through `run` as it is, but for a
 *  failure of the module's. */
export function withStandIns<K extends Kernel>(kernel: K, standIns: StandIns): K {
  return wrapped(kernel, (request, budget) => {
    const stand = standIns[request.op] as ((request: KernelRequest) => unknown) | undefined;
    if (!stand) return kernel.run(request, budget);
    try {
      return { ok: true, value: stand(request), history: null, notices: [], spent: null };
    } catch (e) {
      if (e instanceof KernelFailure && e.failure) return { ok: false, failure: e.failure };
      throw e;
    }
  });
}
