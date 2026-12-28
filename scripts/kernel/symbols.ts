// Gives the frames of a crash in the kernel module their names and source lines. The shipped module has neither, so the
// engine says `wasm-function[1234]:0x56789`; two files that are not shipped have them: the symbols file by the function's
// number, the source map by the place in the module.
//
//   bun scripts/kernel/symbols.ts <folder with nuocad-kernel.js.symbols and nuocad-kernel.wasm.map> < stack.txt

import fs from "node:fs";
import path from "node:path";

const DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** The source line of places in a module. In a module's map every entry is on line 1, its column the place in the file. */
export function linesOf(map: string): (place: number) => string | null {
  const { mappings, sources } = JSON.parse(map) as { mappings: string; sources: string[] };
  const places: number[] = [], files: number[] = [], lines: number[] = [];
  let place = 0, file = 0, line = 0;
  for (const entry of mappings.split(",")) {
    // Each number is written in base 64 from its lowest digits on, five bits a digit; its lowest bit is the sign.
    const numbers: number[] = [];
    let value = 0, shift = 1;
    for (const c of entry) {
      const digit = DIGITS.indexOf(c);
      value += (digit & 31) * shift;
      shift *= 32;
      if (digit < 32) numbers.push(value % 2 ? -(value - 1) / 2 : value / 2), (value = 0), (shift = 1);
    }
    place += numbers[0] ?? 0;
    // An entry with a place alone ends the one before it: from there on the code belongs to no line.
    const has = numbers.length >= 4;
    if (has) file += numbers[1]!, line += numbers[2]!;
    places.push(place), files.push(has ? file : -1), lines.push(line);
  }
  return (at) => {
    let low = 0, high = places.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (places[middle]! <= at) low = middle + 1;
      else high = middle;
    }
    // As the container names it: this checkout is /repo there, and OCCT and the shim have names of their own.
    return low && files[low - 1]! >= 0 ? `${sources[files[low - 1]!]!.replace(/^(\.\.\/)+(repo\/)?/, "")}:${lines[low - 1]! + 1}` : null;
  };
}

export function namedStack(stack: string, symbols: string, map?: string): string {
  const names = new Map(symbols.split("\n").map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1)])), lineAt = map ? linesOf(map) : () => null;
  return stack.replace(/wasm-function\[(\d+)\](?::(0x[0-9a-f]+))?/g, (all, n: string, at?: string) => {
    const line = at ? lineAt(Number(at)) : null;
    return names.has(n) ? `${names.get(n)}${line ? ` at ${line}` : ""} (${all})` : all;
  });
}

/** `namedStack` with the files of a module's folder. */
export function namedStackOf(stack: string, folder: string): string {
  const [symbols, map] = ["nuocad-kernel.js.symbols", "nuocad-kernel.wasm.map"].map((f) => path.join(folder, f)).map((f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : undefined));
  return symbols === undefined ? stack : namedStack(stack, symbols, map);
}

if (import.meta.main) {
  const folder = process.argv[2];
  if (!folder) throw new Error("usage: bun scripts/kernel/symbols.ts <the module's folder> < stack");
  process.stdout.write(namedStackOf(fs.readFileSync(0, "utf8"), folder));
}
