// Whether a value the kernel module gave has the form that the generated types (src/kernel/generated/api.ts) say it has.
// The types are written from the Rust ones by a tool and the values by another, so a type can say what no value does.

import fs from "node:fs";
import path from "node:path";
import { parseAst } from "rolldown/parseAst";

interface Node { readonly type: string; readonly [k: string]: unknown }
const nameOf = (n: unknown): string => String((n as Node).name ?? (n as Node).value);

const text = fs.readFileSync(path.resolve(import.meta.dirname, "../../src/kernel/generated/api.ts"), "utf8");
const TYPES = new Map<string, { readonly body: Node; readonly params: readonly string[] }>();
for (const s of (parseAst(text, { lang: "ts" }) as unknown as { body: Node[] }).body) {
  const d = (s.declaration ?? s) as Node;
  if (d.type !== "TSTypeAliasDeclaration") continue;
  const params = ((d.typeParameters as Node | null)?.params as Node[] | undefined) ?? [];
  TYPES.set(nameOf(d.id), { body: d.typeAnnotation as Node, params: params.map((p) => nameOf(p.name)) });
}

type Bound = ReadonlyMap<string, readonly [Node, Bound]>;
const NONE: Bound = new Map();
const shown = (v: unknown) => (JSON.stringify(v) ?? String(v)).slice(0, 80);
const ARRAYS: Record<string, unknown> = { Uint8Array, Float32Array, Float64Array, Uint32Array };

/** The fields of an object type, one named elsewhere or one put together from several. */
function membersOf(type: Node): readonly Node[] {
  if (type.type === "TSIntersectionType") return (type.types as Node[]).flatMap(membersOf);
  if (type.type === "TSTypeLiteral") return type.members as Node[];
  const named = type.type === "TSTypeReference" ? TYPES.get(nameOf(type.typeName)) : undefined;
  if (!named || named.params.length) throw new Error(`an intersection with a type of the kind ${type.type}`);
  return membersOf(named.body);
}

function misfit(value: unknown, type: Node, at: string, bound: Bound): string | null {
  const wrong = (what: string) => `${at}: ${shown(value)} is not ${what}`;
  switch (type.type) {
    case "TSNumberKeyword": return typeof value === "number" && Number.isFinite(value) ? null : wrong("a number");
    case "TSStringKeyword": return typeof value === "string" ? null : wrong("a text");
    case "TSBooleanKeyword": return typeof value === "boolean" ? null : wrong("true or false");
    case "TSUnknownKeyword": return null;
    case "TSNullKeyword": return value === null ? null : wrong("null");
    case "TSLiteralType": return value === (type.literal as Node).value ? null : wrong(shown((type.literal as Node).value));
    case "TSParenthesizedType": case "TSTypeOperator": return misfit(value, type.typeAnnotation as Node, at, bound);
    case "TSArrayType": return Array.isArray(value) ? first(value.map((v, i) => () => misfit(v, type.elementType as Node, `${at}[${i}]`, bound))) : wrong("a list");
    case "TSTupleType": {
      const parts = type.elementTypes as Node[];
      if (!Array.isArray(value) || value.length !== parts.length) return wrong(`${parts.length} values`);
      return first(parts.map((p, i) => () => misfit(value[i], p, `${at}[${i}]`, bound)));
    }
    case "TSUnionType": {
      const all = (type.types as Node[]).map((t) => misfit(value, t, at, bound));
      return all.includes(null) ? null : `${at}: ${shown(value)} is of no form of ${all.length}: ${all.map((w) => w!.slice(at.length)).join("; ").slice(0, 600)}`;
    }
    case "TSIntersectionType": case "TSTypeLiteral": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return wrong("an object");
      const left = new Map(Object.entries(value));
      for (const m of membersOf(type)) {
        const key = nameOf(m.key);
        if (!left.has(key)) {
          if (!m.optional) return `${at}.${key} is missing`;
          continue;
        }
        const why = misfit(left.get(key), (m.typeAnnotation as Node).typeAnnotation as Node, `${at}.${key}`, bound);
        if (why) return why;
        left.delete(key);
      }
      return left.size ? `${at}.${[...left.keys()][0]!} is in no type` : null;
    }
    case "TSTypeReference": {
      const name = nameOf(type.typeName), args = ((type.typeArguments as Node | null)?.params as Node[] | undefined) ?? [];
      if (name === "ReadonlyArray") return Array.isArray(value) ? first(value.map((v, i) => () => misfit(v, args[0]!, `${at}[${i}]`, bound))) : wrong("a list");
      if (name in ARRAYS) return value instanceof (ARRAYS[name] as new () => object) ? null : wrong(name);
      const given = bound.get(name);
      if (given) return misfit(value, given[0], at, given[1]);
      const t = TYPES.get(name);
      if (!t) throw new Error(`no type ${name}`);
      return misfit(value, t.body, at, new Map(t.params.map((p, i) => [p, [args[i]!, bound]])));
    }
  }
  throw new Error(`a type of the kind ${type.type}`);
}

function first(tries: readonly (() => string | null)[]): string | null {
  for (const t of tries) {
    const why = t();
    if (why) return why;
  }
  return null;
}

/** Why `value` is not of the type, an expression over the generated types such as `Done<Answers["measure"]>`; null where it is. */
export function misfitOf(value: unknown, name: string): string | null {
  const type = ((parseAst(`type X = ${name}`, { lang: "ts" }) as unknown as { body: Node[] }).body[0]!).typeAnnotation as Node;
  return misfit(value, type, "it", NONE);
}

/** The type of the answer's value for a request, as a name `misfitOf` takes. */
export function answerTo(op: string): string {
  const member = (TYPES.get("Answers")!.body.members as Node[]).find((m) => nameOf(m.key) === op);
  if (!member) throw new Error(`Answers has no ${op}`);
  const a = (member.typeAnnotation as Node).typeAnnotation as Node & { start: number; end: number };
  return text.slice(a.start, a.end);
}
