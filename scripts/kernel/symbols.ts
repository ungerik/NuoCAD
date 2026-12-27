// Gives the frames of a crash in the kernel module their names. The shipped module has no function names, so the engine
// says `wasm-function[1234]`; the symbols file beside it, which is not shipped, has them by that number.
//
//   bun scripts/kernel/symbols.ts <nuocad-kernel.js.symbols> < stack.txt

import fs from "node:fs";

export function namedStack(stack: string, symbols: string): string {
  const names = new Map(symbols.split("\n").map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1)]));
  return stack.replace(/wasm-function\[(\d+)\]/g, (all, n: string) => (names.has(n) ? `${names.get(n)} (${all})` : all));
}

if (import.meta.main) {
  const file = process.argv[2];
  if (!file) throw new Error("usage: bun scripts/kernel/symbols.ts <symbols file> < stack");
  process.stdout.write(namedStack(fs.readFileSync(0, "utf8"), fs.readFileSync(file, "utf8")));
}
