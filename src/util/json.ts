// Helpers for values parsed from JSON (params, files, messages): no CAD knowledge, no imports.

/** A JSON object: not null, not an array. */
export const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** Canonical JSON: object keys sorted at every level; numbers rounded to 1e-9 when `round` (memo keys), exact otherwise. */
export function canonical(value: unknown, round = false): string {
  return JSON.stringify(value, (_k, v) => {
    if (typeof v === "number" && round) return Number(v.toFixed(9));
    if (v !== null && typeof v === "object" && !Array.isArray(v)) return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    return v;
  });
}
