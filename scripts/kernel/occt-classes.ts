// Which classes of OpenCascade today's kernel adapter uses, read from its source (src/kernel/) and from the source of the
// replicad functions it calls, and what the bindings declare of them (docs/kernel-gate-km0-measuring.md, "The OCCT
// classes today's adapter uses").
//
// Writes docs/kernel-gate-km0-occt-classes.md, the list, and scripts/kernel/occt-classes.cpp: one C++ function that calls
// each constructor and method the adapter calls, itself never called. Linked once into the new kernel module, it brings in
// what the whole kernel needs of OCCT, so that its size can be measured before the kernel is written. --check only says
// whether the two are up to date.

import fs from "node:fs";
import path from "node:path";
import { parseAst } from "rolldown/parseAst";
import { readFlags } from "./args.js";

const USAGE = `usage: bun scripts/kernel/occt-classes.ts [--check]
  writes docs/kernel-gate-km0-occt-classes.md and scripts/kernel/occt-classes.cpp
  --check    writes nothing; exit 1 when they are not what would be written now`;

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const BINDINGS = "node_modules/replicad-opencascadejs/dist/replicad_single.d.ts";
const REPLICAD = "node_modules/replicad/dist";
export const LIST = "docs/kernel-gate-km0-occt-classes.md", CPP = "scripts/kernel/occt-classes.cpp";

interface Node { readonly type: string; readonly start: number; readonly [k: string]: unknown }
const isNode = (x: unknown): x is Node => !!x && typeof x === "object" && typeof (x as Node).type === "string";
const parsed = (text: string, lang: "ts" | "dts" | "js"): Node => parseAst(text, { lang }) as unknown as Node;

// ---- What code uses: names, not types ----

/** Expressions and declarations that TypeScript adds and that hold code. Every other TS node is a type. */
const HOLDS_CODE = new Set(["TSAsExpression", "TSNonNullExpression", "TSSatisfiesExpression", "TSTypeAssertion", "TSInstantiationExpression", "TSParameterProperty"]);

/** What a piece of code uses: every name in an expression, and with how many arguments each is called or constructed (null:
 *  a number that can't be read, from `f(...args)` or a function passed on). */
export class Uses {
  /** Each name, with the places in the text where it stands. */
  readonly names = new Map<string, number[]>();
  readonly calls = new Map<string, Set<number | null>>();
  readonly made = new Map<string, Set<number | null>>();

  read(node: unknown): this {
    if (Array.isArray(node)) node.forEach((n) => this.read(n));
    else if (isNode(node)) this.one(node);
    return this;
  }
  add(other: Uses): void {
    for (const [n, at] of other.names) this.names.set(n, [...(this.names.get(n) ?? []), ...at]);
    for (const [from, to] of [[other.calls, this.calls], [other.made, this.made]] as const) for (const [n, counts] of from) for (const c of counts) set(to, n).add(c);
  }
  private one(node: Node): void {
    if (node.type.startsWith("TS") && !HOLDS_CODE.has(node.type)) return;
    if (node.type === "ImportDeclaration") return;
    if (node.type === "Identifier" || node.type === "PrivateIdentifier") return this.name(node);
    if (node.type === "CallExpression" || node.type === "NewExpression") {
      const callee = plain(node.callee), args = node.arguments as Node[];
      const last = callee?.type === "MemberExpression" ? (callee.property as Node) : callee;
      if (last?.type === "Identifier") set(node.type === "NewExpression" ? this.made : this.calls, last.name as string).add(args.some((a) => a.type === "SpreadElement") ? null : args.length);
    }
    for (const [k, v] of Object.entries(node)) if (k !== "type" && typeof v === "object") this.read(v);
  }
  private name(node: Node): void {
    const n = node.name as string;
    this.names.set(n, [...(this.names.get(n) ?? []), node.start]);
  }
}

/** An expression without the brackets, casts and `!` round it. */
function plain(node: unknown): Node | undefined {
  let n = node;
  while (isNode(n) && (n.type === "ParenthesizedExpression" || n.type === "ChainExpression" || HOLDS_CODE.has(n.type))) n = n.expression;
  return isNode(n) ? n : undefined;
}
function set<K, V>(m: Map<K, Set<V>>, k: K): Set<V> {
  if (!m.has(k)) m.set(k, new Set());
  return m.get(k)!;
}

// ---- What the bindings declare ----

interface Param { readonly type: string; readonly optional: boolean }
export interface Member { readonly name: string; readonly isStatic: boolean; readonly params: readonly Param[]; readonly returns: readonly string[] }
export interface Bound { readonly name: string; readonly base: string | null; readonly members: readonly Member[] }
export interface Bindings { readonly classes: ReadonlyMap<string, Bound>; readonly enums: ReadonlySet<string> }

export function bindings(text: string): Bindings {
  const classes = new Map<string, Bound>(), enums = new Set<string>();
  /** The text of a type, and every name in it. */
  const typeOf = (n: unknown): string => (isNode(n) ? text.slice(n.start, n.end as number).replace(/^:\s*/, "").trim() : "unknown");
  for (const d of parsed(text, "dts").body as Node[]) {
    const s = d.type.startsWith("Export") && isNode(d.declaration) ? d.declaration : d;
    if (s.type === "VariableDeclaration") for (const v of s.declarations as Node[]) enums.add((v.id as Node).name as string);
    if (s.type !== "ClassDeclaration") continue;
    const name = (s.id as Node).name as string, members: Member[] = [];
    for (const m of (s.body as Node).body as Node[]) {
      const key = m.key as Node | undefined, f = m.value as Node | undefined;
      if (key?.type !== "Identifier" || !isNode(f) || m.computed) continue;
      const params = (f.params as Node[]).map((p) => ({ type: typeOf(p.typeAnnotation), optional: !!p.optional }));
      members.push({ name: key.name as string, isStatic: !!m.static, params, returns: typeOf(f.returnType).match(/\w+/g) ?? [] });
    }
    classes.set(name, { name, base: isNode(s.superClass) ? (s.superClass.name as string) : null, members });
  }
  return { classes, enums };
}

/** The class that declares `member`, `name` or one it is derived from. */
function declaring(b: Bindings, name: string, member: string): Bound | undefined {
  for (let c = b.classes.get(name); c; c = c.base ? b.classes.get(c.base) : undefined) if (c.members.some((m) => m.name === member)) return c;
  return undefined;
}

// ---- replicad's source, as its source maps carry it ----

/** replicad's own source files by name. */
export function replicadSource(): Map<string, string> {
  const files = new Map<string, string>(), dir = path.join(ROOT, REPLICAD);
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".js.map")).sort()) {
    const map = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as { sources: string[]; sourcesContent?: (string | null)[] };
    map.sources.forEach((s, i) => {
      const text = map.sourcesContent?.[i];
      if (text && !s.includes("node_modules")) files.set(s.replace(/^(\.\.\/)+/, ""), text);
    });
  }
  return files;
}

/** What the code of replicad does that `from` reaches: from each function of replicad it names, the ones those name, and
 *  of each class its constructor and the methods whose name is called anywhere in the code reached. Which class an object is
 *  of can't be read from the source, so a method counts for every class reached that has one of that name: the answer may
 *  hold too much, and misses only what is reached without a name. */
export function reachedIn(files: ReadonlyMap<string, string>, from: Uses): Uses {
  interface Piece { readonly uses: Uses; readonly methods: ReadonlyMap<string, Uses> }
  const pieces = new Map<string, Piece[]>();
  const put = (name: string, p: Piece) => pieces.set(name, [...(pieces.get(name) ?? []), p]);
  const always = new Uses();
  for (const [, text] of files) {
    for (const s of parsed(text, "ts").body as Node[]) {
      const d = s.type.startsWith("Export") ? (s.declaration as Node | null) : s;
      if (!d) continue;
      if (d.type === "ClassDeclaration") {
        const own = new Uses().read(d.superClass), methods = new Map<string, Uses>();
        for (const m of (d.body as Node).body as Node[]) {
          const key = m.key as Node | undefined;
          if (m.type === "MethodDefinition" && m.kind !== "constructor" && key?.type === "Identifier" && !m.computed) {
            const u = methods.get(key.name as string) ?? new Uses();
            methods.set(key.name as string, u.read(m.value));
          } else own.read(m.value);
        }
        put((d.id as Node).name as string, { uses: own, methods });
      } else if (d.type === "FunctionDeclaration") put((d.id as Node | null)?.name as string, { uses: new Uses().read(d.params).read(d.body), methods: new Map() });
      else if (d.type === "VariableDeclaration") for (const v of d.declarations as Node[]) put((v.id as Node).name as string, { uses: new Uses().read(v.init), methods: new Map() });
      else always.read(d);
    }
  }
  const all = new Uses(), done = new Set<Uses>(), known = new Set([...from.names.keys(), ...always.names.keys()]);
  const take = (u: Uses): boolean => {
    if (done.has(u)) return false;
    done.add(u);
    all.add(u);
    for (const n of u.names.keys()) known.add(n);
    return true;
  };
  for (let more = true; more; ) {
    more = false;
    for (const [name, ps] of pieces) {
      if (!known.has(name)) continue;
      for (const p of ps) {
        more = take(p.uses) || more;
        for (const [m, u] of p.methods) if (known.has(m)) more = take(u) || more;
      }
    }
  }
  return all;
}

// ---- The classes used ----

export interface Used {
  readonly name: string;
  /** Named in the adapter's own source: the files and lines, each line once. */
  readonly inAdapter: readonly string[];
  /** Named by a function of replicad that the adapter reaches. */
  readonly inReplicad: boolean;
  /** Its constructors with a number of arguments the code passes, and its methods the code calls, the inherited too. */
  readonly calls: readonly { readonly on: string; readonly member: Member }[];
}
export interface Report {
  readonly named: readonly Used[];
  /** Classes only answered by what the named ones are asked, and used through that. */
  readonly answered: readonly Used[];
  readonly enums: readonly string[];
  /** C++ of the bindings' build and not of OCCT. */
  readonly foreign: readonly Used[];
}

/** Classes the build of replicad-opencascadejs adds in C++ of its own; what they use of OCCT is not in the package. */
const FOREIGN = /^(Replicad\w+|BRepToolsWrapper|GeomToolsWrapper|OCJS)$/;

export function used(b: Bindings, adapter: ReadonlyMap<string, string>, replicad: ReadonlyMap<string, string>): Report {
  const own = new Uses(), places = new Map<string, string[]>();
  for (const [file, text] of adapter) {
    const u = new Uses().read(parsed(text, "ts").body);
    const lines = text.split("\n").reduce<number[]>((at, l) => [...at, at.at(-1)! + l.length + 1], [0]);
    for (const [n, at] of u.names) if (b.classes.has(n)) places.set(n, [...(places.get(n) ?? []), ...at.map((i) => `${file}:${lines.findIndex((start) => start > i)}`)]);
    own.add(u);
  }
  const theirs = reachedIn(replicad, own), both = new Uses();
  both.add(own);
  both.add(theirs);

  const fits = (m: Member, counts: ReadonlySet<number | null> | undefined): boolean => !!counts && [...counts].some((n) => n === null || (n <= m.params.length && n >= m.params.filter((p) => !p.optional).length));
  const callsOf = (name: string): Used["calls"] => {
    const calls: { on: string; member: Member }[] = [];
    for (const m of b.classes.get(name)!.members) if (m.name === "constructor" && fits(m, both.made.get(name))) calls.push({ on: name, member: m });
    for (const n of both.calls.keys()) {
      if (n === "delete" || n === "isNull" || n === "constructor") continue; // the first two are the bindings' own
      const on = declaring(b, name, n);
      for (const m of on?.members ?? []) if (m.name === n && fits(m, both.calls.get(n))) calls.push({ on: on!.name, member: m });
    }
    return calls;
  };
  const one = (name: string): Used => ({ name, inAdapter: [...new Set(places.get(name) ?? [])], inReplicad: theirs.names.has(name), calls: callsOf(name) });
  const names = [...b.classes.keys()].filter((n) => own.names.has(n) || theirs.names.has(n)).sort();
  const named = names.filter((n) => !FOREIGN.test(n)).map(one), foreign = names.filter((n) => FOREIGN.test(n)).map(one);
  const seen = new Set(names), answered: Used[] = [];
  const queue = [...named];
  for (let u = queue.shift(); u; u = queue.shift()) {
    for (const r of new Set(u.calls.flatMap((c) => c.member.returns))) {
      if (seen.has(r) || !b.classes.has(r) || FOREIGN.test(r)) continue;
      seen.add(r);
      const a = one(r);
      answered.push(a);
      queue.push(a);
    }
  }
  answered.sort((x, y) => (x.name < y.name ? -1 : 1));
  return { named, answered, foreign, enums: [...b.enums].filter((e) => own.names.has(e) || theirs.names.has(e)).sort() };
}

// ---- C++ ----

/** The C++ name of a class as the bindings spell it: `NCollection_Array1_gp_Pnt` is an instance of a template. */
export function cppName(name: string): string {
  const nested = /^(Bnd_Box|Bnd_Box2d|gp_Dir|gp_Dir2d)_(Limits|D)$/.exec(name);
  if (nested) return `${nested[1]}::${nested[2]}`;
  const t = /^(NCollection_(?:HArray1|HArray2|Array1|Array2|List|Sequence|HSequence|IndexedMap|IndexedDataMap|DataMap|Map))_(.+)$/.exec(name);
  if (!t) return name;
  let rest = t[2]!;
  const hasher = /^(.+)_(TopTools_ShapeMapHasher)$/.exec(rest);
  if (hasher) rest = hasher[1]!;
  const items = t[1] === "NCollection_IndexedDataMap" || t[1] === "NCollection_DataMap" ? (/^(TopoDS_Shape)_(.+)$/.exec(rest)?.slice(1) ?? [rest]) : [rest];
  return `${t[1]}<${[...items.map(cppName), ...(hasher ? [hasher[2]!] : [])].join(", ")}>`;
}
const isTransient = (b: Bindings, name: string): boolean => {
  for (let c = b.classes.get(name); c; c = c.base ? b.classes.get(c.base) : undefined) if (c.name === "Standard_Transient") return true;
  return false;
};
const headers = (cpp: string): string[] => (cpp.match(/\w+/g) ?? []).filter((w) => /_|^(TopoDS|BRepGProp|BRepLib|BRepTools|BRepBndLib|BinTools|GeomConvert|GeomLib|GeomAPI|TopExp|BRepMesh|GCPnts|ElCLib|ElSLib|GeomProjLib|GProp|gp|BRepAlgo|BRepAlgoAPI|XCAFDoc|TDF)$/.test(w));

/** One argument of a call, as something that turns into what the C++ parameter is. */
function argument(b: Bindings, type: string): { text: string; needs: string[] } {
  const t = type.replace(/\s*\|\s*(null|undefined)/g, "").trim();
  if (t === "number") return { text: "Number()", needs: [] };
  if (t === "boolean") return { text: "Truth()", needs: [] };
  if (t === "string") return { text: "Text()", needs: [] };
  if (b.enums.has(t)) return { text: `Some<${cppName(t)}>()`, needs: headers(cppName(t)) };
  if (b.classes.has(t)) return { text: `${isTransient(b, t) ? "Shared" : "Some"}<${cppName(t)}>()`, needs: headers(cppName(t)) };
  throw new Error(`the bindings hold no class for a parameter's type (${type}), so JavaScript can't make this call`);
}

/** Calls the bindings declare otherwise than OCCT 8.0.1 has them. */
const NOT_CALLED: readonly { readonly call: RegExp; readonly why: string }[] = [
  { call: /^TCollection_ExtendedString\.SetValue\(/, why: "not called (the arrays have a method of this name), and its string is a single character in C++" },
];
/** What the C++ of the bindings' build is known to need of OCCT though its source is not in the package: replicad's
 *  mesh and edge extractors mesh a shape and read the triangles of its faces and the points of its edges. */
const UNSEEN = { headers: ["BRepMesh_IncrementalMesh", "BRep_Tool", "Poly_Triangulation", "Poly_PolygonOnTriangulation", "TopLoc_Location"], lines: [
  "new BRepMesh_IncrementalMesh(Some<TopoDS_Shape>(), Number(), Truth(), Number(), Truth());",
  "(void)BRep_Tool::Triangulation(Some<TopoDS_Face>(), Some<TopLoc_Location>());",
  "(void)BRep_Tool::PolygonOnTriangulation(Some<TopoDS_Edge>(), Shared<Poly_Triangulation>(), Some<TopLoc_Location>());",
  "some<Poly_Triangulation>().ComputeNormals();",
] };
/** The arguments C++ wants where the bindings answer with what C++ writes into them. */
const ARGUMENTS: Readonly<Record<string, string>> = {
  "Geom2dAPI_InterCurveCurve.Segment(number)": "Number(), Shared<Geom2d_Curve>(), Shared<Geom2d_Curve>()",
};

export function cpp(b: Bindings, r: Report): { text: string; skipped: string[] } {
  const include = new Set<string>(UNSEEN.headers), skipped: string[] = [], blocks: string[] = [], written = new Set<string>();
  for (const u of [...r.named, ...r.answered]) {
    const name = cppName(u.name), lines: string[] = [];
    headers(name).forEach((h) => include.add(h));
    for (const { on, member: m } of u.calls) {
      const key = `${on}.${m.name}(${m.params.map((p) => p.type).join(", ")})`;
      if (written.has(key)) continue;
      written.add(key);
      const why = NOT_CALLED.find((l) => l.call.test(key))?.why;
      if (why) {
        skipped.push(`${key}: ${why}`);
        continue;
      }
      try {
        const args = m.params.map((p) => argument(b, p.type));
        args.forEach((a) => a.needs.forEach((h) => include.add(h)));
        headers(cppName(on)).forEach((h) => include.add(h));
        const list = ARGUMENTS[key] ?? args.map((a) => a.text).join(", "), at = cppName(on);
        lines.push(m.name === "constructor" ? `  new ${at}(${list});` : m.isStatic ? `  (void)${at}::${m.name}(${list});` : `  (void)some<${at}>().${m.name}(${list});`);
      } catch (e) {
        skipped.push(`${key}: ${(e as Error).message}`);
      }
    }
    blocks.push(`  // ${name}${u.inAdapter.length ? "" : u.inReplicad ? " (replicad)" : " (answered)"}\n${lines.length ? `${lines.join("\n")}\n` : `  (void)sizeof(${name});\n`}`);
  }
  blocks.push(`  // Meshing, which the adapter reaches only through C++ of the bindings' build\n${UNSEEN.lines.map((l) => `  ${l}\n`).join("")}`);
  const nested = [...include].filter((h) => !/^(Limits)$/.test(h)).sort();
  return { skipped, text: `// Written by scripts/kernel/occt-classes.ts from today's kernel adapter. Do not edit: run the script again.
//
// Every class of OCCT that src/kernel/ and the replicad functions it calls use, with each constructor and method they
// call. nuocad_occt_classes is never called (it would crash at once): linked into the new kernel module, it keeps in the
// file what the whole kernel needs of OCCT, so that the module's size can be measured before the kernel is written.
// It must reach the linker as an object file, or be named to it (-u nuocad_occt_classes): nothing refers to it.
// docs/kernel-gate-km0-measuring.md says what it leaves out.

${nested.map((h) => `#include <${h}.hxx>`).join("\n")}

#include <type_traits>

namespace {
/** Read afresh each time, so the compiler can't tell that nothing is there and drop the calls. */
void* volatile nothing = nullptr;
template <class T> T& some() { return *static_cast<T*>(nothing); }
/** Arguments that turn into what a parameter is: a value or a reference to it, a handle, any kind of number. */
template <class T> struct Some { operator T&() const { return some<T>(); } };
template <class T> struct Shared : Some<T> { operator opencascade::handle<T>&() const { return some<opencascade::handle<T>>(); } };
struct Number { template <class T, class = std::enable_if_t<std::is_arithmetic_v<T> && !std::is_same_v<T, bool>>> operator T&() const { return some<T>(); } };
struct Truth { operator bool&() const { return some<bool>(); } };
struct Text { operator const char*() const { return some<const char*>(); } };
}  // namespace

extern "C" __attribute__((used)) void nuocad_occt_classes() {
${blocks.join("\n")}}
` };
}

// ---- The list ----

export function list(r: Report, skipped: readonly string[]): string {
  const short = (u: Used): string => {
    const names = [...new Set(u.calls.map((c) => (c.member.name === "constructor" ? "`new`" : `\`${c.member.name}\``)))];
    return names.join(", ") || "its type only";
  };
  const by = (u: Used): string => [u.inAdapter.length ? `adapter (${u.inAdapter.length})` : "", u.inReplicad ? "replicad" : ""].filter(Boolean).join(", ");
  const adapter = r.named.filter((u) => u.inAdapter.length), only = r.named.filter((u) => !u.inAdapter.length);
  const table = (us: readonly Used[], who: boolean) => [`| Class |${who ? " Named by |" : ""} Called |`, `|---|${who ? "---|" : ""}---|`, ...us.map((u) => `| \`${cppName(u.name)}\` |${who ? ` ${by(u)} |` : ""} ${short(u)} |`)].join("\n");
  return `# OCCT classes that today's kernel adapter uses

Written by \`scripts/kernel/occt-classes.ts\` from \`src/kernel/\` and from replicad's source. Do not edit: run
\`bun scripts/kernel/occt-classes.ts\` again. What the list is for and what it leaves out is in
[kernel-gate-km0-measuring.md](kernel-gate-km0-measuring.md), "The OCCT classes today's adapter uses".

The columns name the constructors (\`new\`) and methods of a class that the code calls. The source does not say of which
class an object is, so a method counts for every class that has one of its name: a few are listed that are never called.

## Named in the adapter: ${adapter.length} classes

The number is how many lines of the adapter's source name the class.

${table(adapter, true)}

## Named only by the replicad functions the adapter calls: ${only.length} classes

${table(only, false)}

## Answered by a call on one of these: ${r.answered.length} classes

Named nowhere, but objects of these classes come back from the calls above and are used.

${table(r.answered, false)}

## Enumerations: ${r.enums.length}

${r.enums.map((e) => `\`${e}\``).join(", ")}

## C++ that the bindings' build adds: ${r.foreign.length} classes

Not of OCCT. The package holds them compiled only, so what they use of OCCT can't be read: ${r.foreign.map((u) => `\`${u.name}\``).join(", ")}.
The C++ file names OCCT's mesher for them by hand (\`UNSEEN\` in the script).
${skipped.length ? `\n## Calls the C++ file leaves out: ${skipped.length}\n\n${skipped.map((s) => `- \`${s.slice(0, s.indexOf("): ") + 1)}\`: ${s.slice(s.indexOf("): ") + 3)}`).join("\n")}\n` : ""}`;
}

export function fromRepository(): { report: Report; cpp: string; list: string } {
  const b = bindings(fs.readFileSync(path.join(ROOT, BINDINGS), "utf8"));
  const adapter = new Map(fs.readdirSync(path.join(ROOT, "src/kernel")).filter((f) => f.endsWith(".ts")).sort().map((f) => [`src/kernel/${f}`, fs.readFileSync(path.join(ROOT, "src/kernel", f), "utf8")]));
  const report = used(b, adapter, replicadSource());
  const c = cpp(b, report);
  return { report, cpp: c.text, list: list(report, c.skipped) };
}

if (import.meta.main) {
  const { given } = readFlags(USAGE, { "--check": false }, false), made = fromRepository();
  for (const [file, text] of [[LIST, made.list], [CPP, made.cpp]] as const) {
    const at = path.join(ROOT, file);
    if (!given.has("--check")) fs.writeFileSync(at, text);
    else if (!fs.existsSync(at) || fs.readFileSync(at, "utf8") !== text) {
      console.error(`${file} is not what scripts/kernel/occt-classes.ts writes now`);
      process.exitCode = 1;
    }
  }
  const { named, answered, enums, foreign } = made.report;
  console.log(`${named.filter((u) => u.inAdapter.length).length} classes named in the adapter, ${named.filter((u) => !u.inAdapter.length).length} only by replicad, ${answered.length} answered; ${enums.length} enumerations; ${foreign.length} of the bindings' own`);
}
