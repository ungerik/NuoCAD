// How large the kernel module is and how large it would be with every family of operations (the kernel plan,
// docs/plans/2026-12-27-occt-kernel-module.md, "The size projection"). In the container first:
//
//   scripts/kernel/container.sh bash -c 'cargo run -q -p xtask -- size && mkdir -p build/size &&
//     cp "$NUOCAD_KERNEL_OWN"/module-release/size/*.wasm "$NUOCAD_KERNEL_OWN"/module-release/size/*.symbols build/size/'
//   bun scripts/kernel/size.ts [<folder with slice.wasm, whole.wasm, occt.wasm, named.wasm and slice.js.symbols>]
//
// OCCT's share is measured: `whole` holds every class today's adapter uses. NuoCAD's share is the bytes of the module for
// each line of TypeScript that was translated, times the lines still to translate. The least it can be counts the
// functions of the operations, their geometry and the shim alone; the most counts everything the kernel adds to OCCT, the
// types that cross to JavaScript and Rust's own library included, as if all of that grew with every line.

import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import { parseAst } from "rolldown/parseAst";
import { MODULE_METHODS } from "../../src/kernel/module.js";
import type { Method } from "../../src/kernel/requests.js";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const folder = path.resolve(process.argv[2] ?? path.join(ROOT, "kernel/build/size"));
const TODAY = "node_modules/replicad-opencascadejs/dist/replicad_single.wasm";
/** Of today's file, as compressed for the website; how much more a new one may be. */
const BOUND = 1.1;

// ---- Sizes ----

interface Size { readonly raw: number; readonly gzip: number; readonly brotli: number }
/** With the settings a release is compressed with (scripts/lib/brotli.ts). */
async function sizeOf(bytes: Uint8Array): Promise<Size> {
  const params = { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY, [constants.BROTLI_PARAM_LGWIN]: constants.BROTLI_MAX_WINDOW_BITS, [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length };
  const [zipped, brotli] = await Promise.all([promisify(gzip)(bytes, { level: 9 }), promisify(brotliCompress)(bytes, { params })]);
  return { raw: bytes.length, gzip: zipped.length, brotli: brotli.length };
}
const mb = (n: number) => (n / 1e6).toFixed(2);
const row = (what: string, s: Size) => console.log(`${what.padEnd(58)} ${mb(s.raw).padStart(7)} ${mb(s.gzip).padStart(7)} ${mb(s.brotli).padStart(7)}`);

/** The size of each function in a module's code, by the name its symbols file gives. */
function functionSizes(wasm: Uint8Array, symbols: string): Map<string, number> {
  const names = new Map(symbols.split("\n").filter(Boolean).map((l) => [Number(l.slice(0, l.indexOf(":"))), l.slice(l.indexOf(":") + 1)]));
  let at = 8;
  const number = () => {
    let value = 0, shift = 1;
    for (;;) {
      const b = wasm[at++]!;
      value += (b & 127) * shift;
      if (b < 128) return value;
      shift *= 128;
    }
  };
  /** Past a number and as many bytes as it says, or as many as are given. */
  const skip = (bytes?: number) => {
    const n = number();
    at += bytes ?? n;
  };
  let imported = 0;
  const out = new Map<string, number>();
  while (at < wasm.length) {
    const id = wasm[at++]!, length = number(), end = at + length;
    if (id === 2) {
      for (let n = number(); n > 0; n--) {
        for (let k = 0; k < 2; k++) skip();
        const kind = wasm[at++]!;
        if (kind !== 0) throw new Error(`the module imports something else than a function (kind ${kind})`);
        skip(0), imported++;
      }
    } else if (id === 10) {
      const count = number();
      for (let k = 0; k < count; k++) {
        const size = number(), name = names.get(imported + k) ?? "?";
        out.set(name, (out.get(name) ?? 0) + size);
        at += size;
      }
    }
    at = end;
  }
  return out;
}

// ---- Lines of TypeScript ----

/** What the plan counts as the kernel to translate: today's adapter and the geometry that belongs to it. */
const ADAPTER = "src/kernel/replicad.ts";
const GEOMETRY = ["bezier", "booleanCheck", "chamferSides", "fair", "heightFill", "helix", "matchSide", "mitre", "shellSamples", "spacePath", "taperclose", "tessellation", "twist"].map((f) => `src/kernel/${f}.ts`);
/** The methods of `GeometryKernel` that the module has. */
const METHODS: readonly string[] = MODULE_METHODS;
const until = (method: Method, names: readonly string[]) => (METHODS.includes(method) ? [] : names);
/** Named by those and not translated: how a helical sweep is made, until the sweeps are in the module, and tessellated STEP
 *  geometry, which `readStep` refuses until the module makes solids of meshes. */
const LEFT = new Set([
  ...until("screwSweep", ["screwCheck", "screwFrame", "screwPoint", "screwWalls", "toScrew", "sectionCurves", "sectionPolygon"]),
  ...until("meshToSolid", ["meshStepText", "planarFacets"]),
]);

interface Node { readonly type: string; readonly start: number; readonly end: number; readonly [k: string]: unknown }
const isNode = (x: unknown): x is Node => !!x && typeof x === "object" && typeof (x as Node).type === "string";
interface Piece { readonly lines: number; readonly uses: ReadonlySet<string> }

function namesIn(node: unknown, to = new Set<string>()): Set<string> {
  if (Array.isArray(node)) node.forEach((n) => namesIn(n, to));
  else if (isNode(node)) {
    if (node.type === "Identifier") to.add(node.name as string);
    if (node.type === "MemberExpression" && (node.object as Node).type === "ThisExpression" && !node.computed) to.add(`this.${(node.property as Node).name as string}`);
    for (const [k, v] of Object.entries(node)) if (k !== "type" && typeof v === "object") namesIn(v, to);
  }
  return to;
}

interface Source { readonly pieces: ReadonlyMap<string, Piece>; readonly imports: ReadonlyMap<string, { readonly file: string; readonly name: string }> }

/** Each declaration of a file with its lines, the comment over it included, and the names it uses; and what it imports from
 *  the files beside it, by the name it has here. */
function source(file: string): Source {
  const text = fs.readFileSync(path.join(ROOT, file), "utf8"), out = new Map<string, Piece>(), imports = new Map<string, { file: string; name: string }>();
  const lineOf = (at: number) => text.slice(0, at).split("\n").length;
  let last = 0;
  const put = (names: readonly string[], node: Node) => {
    const end = lineOf(node.end), lines = end - last;
    last = end;
    names.forEach((n, i) => out.set(n, { lines: (out.get(n)?.lines ?? 0) + (i ? 0 : lines), uses: new Set([...(out.get(n)?.uses ?? []), ...namesIn(node), ...names]) }));
  };
  for (const s of (parseAst(text, { lang: "ts" }) as unknown as Node).body as Node[]) {
    if (s.type === "ImportDeclaration") {
      const from = path.join(path.dirname(file), (s.source as Node).value as string).replace(/\.js$/, ".ts");
      for (const i of s.specifiers as Node[]) if (i.type === "ImportSpecifier") imports.set((i.local as Node).name as string, { file: from, name: (i.imported as Node).name as string });
    }
    const d = s.type.startsWith("Export") && isNode(s.declaration) ? s.declaration : s;
    const name = isNode(d.id) ? (d.id.name as string) : null;
    if (d.type === "ClassDeclaration" && name === "ReplicadKernel") for (const m of (d.body as Node).body as Node[]) put([`this.${(m.key as Node).name as string}`], m);
    else if (d.type === "VariableDeclaration") put((d.declarations as Node[]).map((v) => ((v.id as Node).name as string | undefined) ?? "(pattern)"), d);
    else put([name ?? "(imports)"], d);
  }
  return { pieces: out, imports };
}

function translated(): { done: number; all: number } {
  const files = new Map([ADAPTER, ...GEOMETRY].map((f) => [f, source(f)]));
  const todo = METHODS.map((m) => ({ name: `this.${m}`, file: ADAPTER })), seen = new Set<Piece>();
  let done = 0;
  for (const { name, file } of todo) {
    const piece = LEFT.has(name) ? undefined : files.get(file)?.pieces.get(name);
    if (!piece || seen.has(piece)) continue;
    seen.add(piece);
    done += piece.lines;
    for (const use of piece.uses) todo.push(files.get(file)!.imports.get(use) ?? { name: use, file });
  }
  const all = [ADAPTER, ...GEOMETRY].reduce((n, f) => n + fs.readFileSync(path.join(ROOT, f), "utf8").split("\n").length - 1, 0);
  return { done, all };
}

// ---- The report ----

const read = (name: string) => fs.readFileSync(path.join(folder, `${name}.wasm`));
const [today, slice, whole, occt, named] = (await Promise.all([fs.readFileSync(path.join(ROOT, TODAY)), read("slice"), read("whole"), read("occt"), read("named")].map(sizeOf))) as [Size, Size, Size, Size, Size];
console.log(`${"MB".padEnd(58)} ${"raw".padStart(7)} ${"gzip".padStart(7)} ${"brotli".padStart(7)}`);
row("today's module", today);
row("NuoCAD's module", slice);
row("  with the functions' names in it", named);
row("OCCT alone, with every class today's adapter uses", occt);
row("NuoCAD's module with every such class", whole);

const kernel: Size = { raw: whole.raw - occt.raw, gzip: whole.gzip - occt.gzip, brotli: whole.brotli - occt.brotli };
row("  so the kernel adds", kernel);
const sizes = functionSizes(read("slice"), fs.readFileSync(path.join(folder, "slice.js.symbols"), "utf8"));
const sum = (is: (name: string) => boolean) => [...sizes].reduce((n, [name, size]) => (is(name) ? n + size : n), 0);
const isShim = (n: string) => /\bnk_|\bnk::|^nk_/.test(n);
const isOperations = (n: string) => /\bnuocad_kernel(_geom|_geom_solidcore|_occt)?::/.test(n);
const operations = sum((n) => isOperations(n) || isShim(n)), types = sum((n) => !isOperations(n) && /nuocad_kernel_(api|wasm)|serde/.test(n));
console.log(`\nof the module's code: the operations, their geometry and the shim ${mb(operations)} MB, the types that cross to JavaScript ${mb(types)} MB`);

const { done, all } = translated(), left = all - done;
console.log(`${METHODS.length} methods of the interface are in the module`);
console.log(`lines of TypeScript: ${all}, translated ${done}, still to translate ${left}`);
// What compresses is the whole kernel's part; the operations' own is taken to compress as well as all of it.
const projected = (as: keyof Size) => {
  const least = (operations * kernel[as]) / kernel.raw / done, most = kernel[as] / done;
  return { least, most, low: whole[as] + least * left, high: whole[as] + most * left };
};
const { least, most, low, high } = projected("brotli");
for (const as of ["raw", "gzip"] as const) console.log(`projected for all families, ${as}: ${mb(projected(as).low)} to ${mb(projected(as).high)} MB; today ${mb(today[as])} MB`);
console.log(`bytes for each translated line, compressed (brotli): ${least.toFixed(1)} to ${most.toFixed(1)}`);
console.log(`projected for all families, brotli: ${mb(low)} to ${mb(high)} MB; today ${mb(today.brotli)} MB, the bound ${mb(BOUND * today.brotli)} MB`);
const part = (n: number) => `${n > today.brotli ? "+" : "−"}${Math.abs(100 * (n / today.brotli - 1)).toFixed(1)}%`;
console.log(`against today: ${part(low)} to ${part(high)}: ${high <= BOUND * today.brotli ? "within the bound" : low > BOUND * today.brotli ? "over the bound" : "not decided"}`);
console.log(`the bound is met as long as a line takes no more than ${((BOUND * today.brotli - whole.brotli) / left).toFixed(1)} compressed bytes`);
