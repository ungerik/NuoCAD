// Commands as TypeScript declarations, for a script that calls them (upstream engine.script_types,
// crates/engine/src/cmd/inspect.rs and script_api.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd, behaviour re-implemented
// from reading, see ATTRIBUTION.md): written from the same JSON Schemas describe_command gives, so a compiler finds a wrong
// key or value before the design does.

import type { CommandDescription } from "../runtime/protocol.js";

type Json = Readonly<Record<string, unknown>>;
const isJson = (v: unknown): v is Json => v !== null && typeof v === "object" && !Array.isArray(v);
const NAME = /^[A-Za-z_$][\w$]*$/;
const doc = (text: unknown, pad: string): string => (typeof text === "string" && text ? `${pad}/** ${text.replace(/\*\//g, "* /").replace(/\s*\n\s*/g, " ")} */\n` : "");

/** A JSON Schema of this project's schema builders as a TypeScript type. What a type cannot say (a range, a length) is left
 *  to the command's own check. */
export function typeOf(schema: unknown, pad = ""): string {
  if (schema === false) return "never";
  if (!isJson(schema)) return "unknown";
  if ("const" in schema) return JSON.stringify(schema["const"]);
  if (Array.isArray(schema["enum"])) return schema["enum"].map((v) => JSON.stringify(v)).join(" | ");
  const many = schema["anyOf"] ?? schema["oneOf"];
  if (Array.isArray(many)) {
    // Keys said beside the choices hold for each of them.
    const own = schema["properties"] !== undefined ? `${typeOf({ ...schema, anyOf: undefined, oneOf: undefined }, pad)} & ` : "";
    return `${own}(${[...new Set(many.map((s) => typeOf(s, pad)))].join(" | ")})`;
  }
  if (Array.isArray(schema["allOf"])) return schema["allOf"].map((s) => `(${typeOf(s, pad)})`).join(" & ");
  const type = schema["type"];
  if (Array.isArray(type)) return type.map((t) => typeOf({ ...schema, type: t }, pad)).join(" | ");
  switch (type) {
    case "string": return "string";
    case "number":
    case "integer": return "number";
    case "boolean": return "boolean";
    case "null": return "null";
    case "array": {
      const first = schema["prefixItems"];
      if (Array.isArray(first)) return `readonly [${first.map((s) => typeOf(s, pad)).join(", ")}${schema["items"] === undefined || schema["items"] === false ? "" : `, ...(${typeOf(schema["items"], pad)})[]`}]`;
      return `readonly (${typeOf(schema["items"], pad)})[]`;
    }
    default: break;
  }
  const properties = schema["properties"], more = schema["additionalProperties"];
  if (type !== "object" && !isJson(properties)) return "unknown";
  const required = new Set(Array.isArray(schema["required"]) ? schema["required"] : []), inner = `${pad}  `;
  const rows = Object.entries(isJson(properties) ? properties : {}).map(([k, s]) => `${doc(isJson(s) ? s["description"] : undefined, inner)}${inner}readonly ${NAME.test(k) ? k : JSON.stringify(k)}${required.has(k) ? "" : "?"}: ${typeOf(s, inner)};\n`);
  // An index beside named keys has to allow their types too.
  if (more !== false) rows.push(`${inner}readonly [key: string]: ${rows.length || !isJson(more) ? "unknown" : typeOf(more, inner)};\n`);
  return rows.length ? `{\n${rows.join("")}${pad}}` : "Record<string, never>";
}

/** The declarations of `commands`, as one module. */
export function scriptTypes(commands: readonly CommandDescription[]): string {
  const rows = commands.map((c) => `${doc(c.summary, "  ")}  readonly ${JSON.stringify(c.id)}: {\n    readonly effects: ${JSON.stringify(c.effects)};\n    readonly params: ${typeOf(c.params, "    ")};\n    readonly result: ${c.result ? typeOf(c.result, "    ") : "Record<string, unknown>"};\n  };\n`);
  return `// NuoCAD commands, written by describe_command. Lengths are mm and angles degrees unless a value says otherwise.
export interface NuocadCommands {
${rows.join("")}}
export type CommandId = keyof NuocadCommands;
export type Params<I extends CommandId> = NuocadCommands[I]["params"];
export type Result<I extends CommandId> = NuocadCommands[I]["result"];
/** The commands that change the design, and those that only read it. */
export type Changes = { [I in CommandId]: NuocadCommands[I]["effects"] extends "mutating" ? I : never }[CommandId];
export type Reads = { [I in CommandId]: NuocadCommands[I]["effects"] extends "read-only" ? I : never }[CommandId];
/** The tools \`execute\`, \`read\` and \`batch\` with these types: what a script wraps its client in. */
export interface NuocadClient {
  execute<I extends Changes>(call: { readonly id: I; readonly params: Params<I>; readonly intent: string; readonly expected_revision: number; readonly operationId?: string }): Promise<Result<I>>;
  read<I extends Reads>(call: { readonly id: I; readonly params: Params<I> }): Promise<{ readonly value: Result<I>; readonly revision: number }>;
  /** A value of a step may name what an earlier one made, as "$0", which the types of single calls do not allow. */
  batch(call: { readonly steps: readonly { [I in Changes]: { readonly id: I; readonly params: { readonly [K in keyof Params<I>]: Params<I>[K] | \`$\${string}\` }; readonly intent?: string } }[Changes][]; readonly intent: string; readonly expected_revision: number }): Promise<Record<string, unknown>>;
}
`;
}
