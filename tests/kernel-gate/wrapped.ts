// A kernel with other methods in place of its own, for the recorder and the harness that runs two adapters.

import { METHODS, type Method } from "./methods.js";

export type Call = (...args: unknown[]) => unknown;

/** `k`'s method `m` as a function of its own, or undefined where it has none. */
export const methodOf = (k: object, m: Method): Call | undefined => (k as Partial<Record<Method, Call>>)[m]?.bind(k);

/** `kernel` with `method(name)` in place of each method that is a request. Every other member (`memoryBytes`, the bodies'
 *  ledger, its class) is the kernel's own and runs on the kernel itself, so that what it keeps, it keeps there. A member
 *  that is set on the result, as a test's spy is, stands in place of either. */
export function wrapped<K extends object>(kernel: K, method: (name: Method) => Call): K {
  const bound = new WeakMap<Call, Call>();
  return new Proxy(Object.assign(Object.create(kernel) as K, Object.fromEntries(METHODS.map((m) => [m, method(m)]))), {
    get(replaced, name) {
      if (Object.hasOwn(replaced, name)) return (replaced as Record<PropertyKey, unknown>)[name];
      const own = (kernel as Record<PropertyKey, unknown>)[name];
      if (typeof own !== "function") return own;
      const f = own as Call;
      if (!bound.has(f)) bound.set(f, f.bind(kernel) as Call);
      return bound.get(f);
    },
  });
}
