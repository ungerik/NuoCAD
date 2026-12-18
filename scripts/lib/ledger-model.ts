// The shapes of docs/solidcraft-port-ledger.json the ledger scripts share, and its command scope.

/** One ported (or not) upstream unit: a command, a feature kind, a module. */
export interface LedgerUnit { id: string; kind: string; source: string | null; target: string | null; status: string; lastReconciled: string | null; workflowTag: string; notes: string }

/** Which upstream commands the port covers: named ids and id prefixes, less the excluded ids. */
export interface LedgerScope { ids: string[]; prefixes: string[]; exclude: string[] }

/** The commands of `commands` the scope covers, in their order. */
export function inScope<C extends { readonly id: string }>(commands: readonly C[], { ids, prefixes, exclude }: LedgerScope): C[] {
  return commands.filter((c) => (ids.includes(c.id) || prefixes.some((p) => c.id.startsWith(p))) && !exclude.includes(c.id));
}
