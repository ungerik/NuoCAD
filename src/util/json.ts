// Helpers for values parsed from JSON (params, files, messages): no CAD knowledge, no imports.

/** A JSON object: not null, not an array. */
export const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** Canonical JSON: object keys sorted at every level; numbers rounded to 1e-9 when `round` (memo keys), exact otherwise.
 *  The text JSON.stringify gives for the value with its keys in that order (tests/json.test.ts holds it to that), written
 *  directly: every replay hashes every step, and a replacer rebuilds each object first. */
export function canonical(value: unknown, round = false): string {
  return write(value, round) as string; // undefined for a value JSON has no text for, as JSON.stringify answers
}

function write(v: unknown, round: boolean): string | undefined {
  switch (typeof v) {
    case "string": return JSON.stringify(v);
    case "number": return Number.isFinite(v) ? String(round ? rounded(v) : v) : "null";
    case "boolean": return v ? "true" : "false";
    case "object": break;
    default: return JSON.stringify(v); // undefined, a function or a symbol: none; a bigint throws
  }
  if (v === null) return "null";
  if (typeof (v as { toJSON?: unknown }).toJSON === "function") return write((v as { toJSON(): unknown }).toJSON(), round);
  if (Array.isArray(v)) {
    let out = "[";
    for (let i = 0; i < v.length; i++) out += (i ? "," : "") + (write(v[i], round) ?? "null");
    return out + "]";
  }
  const keys = Object.keys(v).sort();
  // An object lists the keys that are array indices first, by number, whatever order they were added in.
  const first = keys[0];
  if (first !== undefined && first <= ":" && keys.some(isIndex)) keys.sort((a, b) => (isIndex(a) ? (isIndex(b) ? Number(a) - Number(b) : -1) : isIndex(b) ? 1 : 0));
  let out = "{";
  for (const k of keys) {
    const text = write((v as Record<string, unknown>)[k], round);
    if (text !== undefined) out += (out.length > 1 ? "," : "") + JSON.stringify(k) + ":" + text;
  }
  return out + "}";
}

/** `v` rounded to nine decimals, as Number(v.toFixed(9)) gives it. Most numbers of a sketch have no more: one that is the
 *  nearest number to a count of billionths is itself (below 4e6 its neighbours lie closer than half a billionth), which is
 *  told without the text. */
function rounded(v: number): number {
  if (Number.isInteger(v) || (Math.abs(v) < 4e6 && Math.round(v * 1e9) / 1e9 === v)) return v;
  return Number(v.toFixed(9));
}

/** Whether an object key is an array index ("0" to "4294967294"), as JavaScript orders an object's keys. */
const isIndex = (k: string): boolean => /^(0|[1-9]\d{0,9})$/.test(k) && Number(k) < 2 ** 32 - 1;
