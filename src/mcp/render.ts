// The compact renderer (docs/plans/2026-11-21-agent-interface.md, stage 4): the text block beside a tool's JSON, for a
// model to read in few tokens. Empty fields are dropped, numbers rounded (to 0.000001, and under 1e-9 to 0), lists of
// like rows written as tables, long lists cut with a count. A host replaces it by wrapping the tools.

import type { ErrorBase } from "../ops/errors.js";

export interface RenderOptions {
  /** Rows of a list shown before the rest is counted. Default 20. */
  readonly maxRows?: number;
}

/** A value as indented `key: value` lines, tables for lists of like rows. */
export function renderCompact(value: unknown, options: RenderOptions = {}): string {
  const maxRows = options.maxRows ?? 20;
  const lines: string[] = [];
  write(lines, value, 0, maxRows);
  return lines.join("\n");
}

/** A refusal: its code and what happened, then the fix and the next safe action. */
export function renderRefusal(e: ErrorBase): string {
  const lines = [`refused (${e.code}): ${e.what}`];
  if (e.fix) lines.push(`fix: ${e.fix}`);
  lines.push(`recovery: ${e.recovery}`);
  if (e.sideEffects !== "none") lines.push(`side effects: ${e.sideEffects}`);
  const context = Object.fromEntries(Object.entries(e.context).filter(([, v]) => !isEmpty(v)));
  if (Object.keys(context).length) lines.push(renderCompact({ context }));
  return lines.join("\n");
}

function isEmpty(v: unknown): boolean {
  if (v === null || v === undefined || v === "") return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return Object.values(v as object).every(isEmpty);
  return false;
}

function scalar(v: unknown, maxRows = Infinity): string {
  if (typeof v === "number") return num(v);
  if (typeof v === "string") return /^[\w.:/@#+-][\w .:/@#+()-]*$/.test(v) && v.trim() === v ? v : JSON.stringify(v);
  if (Array.isArray(v)) {
    const shown = v.slice(0, maxRows).map((x) => scalar(x));
    return `[${[...shown, ...(v.length > shown.length ? [`… ${v.length - shown.length} more`] : [])].join(", ")}]`;
  }
  return String(v);
}

function num(v: number): string {
  if (!Number.isFinite(v)) return String(v);
  if (Math.abs(v) < 1e-9) return "0";
  return String(Number(v.toFixed(6)));
}

const isScalar = (v: unknown): boolean => v === null || typeof v !== "object" || (Array.isArray(v) && v.every((x) => x === null || typeof x !== "object"));
const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

function write(lines: string[], value: unknown, depth: number, maxRows: number, key?: string): void {
  const pad = "  ".repeat(depth);
  const head = key === undefined ? "" : `${key}:`;
  if (isScalar(value)) {
    lines.push(`${pad}${head}${key === undefined ? "" : " "}${scalar(value, maxRows)}`);
    return;
  }
  if (Array.isArray(value)) {
    const shown = value.slice(0, maxRows);
    const more = value.length - shown.length;
    if (key !== undefined) lines.push(`${pad}${head} ${value.length} ${value.length === 1 ? "item" : "items"}`);
    const inner = key === undefined ? depth : depth + 1;
    if (shown.every(isRecord) && shown.every((r) => Object.values(r).every(isScalar))) {
      table(lines, shown as Record<string, unknown>[], inner);
    } else {
      for (const item of shown) {
        if (isScalar(item)) lines.push(`${"  ".repeat(inner)}- ${scalar(item)}`);
        else {
          lines.push(`${"  ".repeat(inner)}-`);
          write(lines, item, inner + 1, maxRows);
        }
      }
    }
    if (more > 0) lines.push(`${"  ".repeat(inner)}… ${more} more`);
    return;
  }
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => !isEmpty(v));
  if (key !== undefined) lines.push(`${pad}${head}`);
  const inner = key === undefined ? depth : depth + 1;
  for (const [k, v] of entries) write(lines, v, inner, maxRows, k);
}

/** Like rows as a table: one header of the keys any row has (empty columns dropped), one line per row. */
function table(lines: string[], rows: Record<string, unknown>[], depth: number): void {
  const pad = "  ".repeat(depth);
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => rows.some((r) => !isEmpty(r[k])));
  lines.push(`${pad}| ${keys.join(" | ")} |`);
  for (const r of rows) lines.push(`${pad}| ${keys.map((k) => (isEmpty(r[k]) ? "" : scalar(r[k]))).join(" | ")} |`);
}
