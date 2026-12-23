// Command ids matched by pattern and by nearness: shared by the op layer, the runtime protocol and the MCP tools layer
// (src/mcp), which must not load the op layer. No imports.

/** After the name of a body the design no longer has, where another body has the name now (cadops.ts bodyNameNow, and the
 *  names in an open dialog): it names no body, so a step or a dialog cannot take the other for it. */
export const GONE = " (missing)";

/** Whether `id` matches one of the patterns: an id, or a prefix ending in `*` (`sketch.*`, `*` for every command). */
export function matchesCommand(id: string, patterns: readonly string[]): boolean {
  return patterns.some((p) => (p.endsWith("*") ? id.startsWith(p.slice(0, -1)) : id === p));
}

/** The id of `among` nearest to `id` by edit distance (none for an id too long to be a typo, or an empty list). */
export function nearestId(id: string, among: readonly string[]): string | null {
  return id.length > 200 ? null : ([...among].sort((a, b) => lev(a, id) - lev(b, id))[0] ?? null);
}

function lev(a: string, b: string): number {
  const m = a.length, n = b.length;
  const d: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = d[0]!;
    d[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = d[j]!;
      d[j] = Math.min(d[j]! + 1, d[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return d[n]!;
}
