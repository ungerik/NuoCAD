// The tests that call only the slice's methods and still cannot be compared between two adapters, each with its reason
// (docs/kernel-gate-km0-measuring.md). scripts/kernel/frozen-set.ts leaves out every test whose title starts with `name`.

export const LEFT_OUT: readonly { readonly file: string; readonly name: string; readonly reason: string }[] = [];
