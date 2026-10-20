// The command line's parser (ui-egui palette.rs:21-65), apart from React so it can be tested.

import { BY_ID, COMMANDS } from "../commands";

/** Splits "head rest" at the first space or `{`; resolves the head as an id, case-insensitive id, or label. */
export function parseCommandLine(line: string): { id: string | null; json: string | null } {
  const text = line.trim();
  const cut = text.search(/[\s{]/);
  const head = cut < 0 ? text : text.slice(0, cut);
  const rest = cut < 0 ? "" : text.slice(cut).trim();
  const lower = head.toLowerCase();
  const byId = BY_ID.get(head) ?? COMMANDS.find((c) => c.id.toLowerCase() === lower);
  if (byId) return { id: byId.id, json: rest || null };
  // A label head with JSON after it ("Extrude {…}"), else the whole line as a label search (prefix matches first).
  if (rest.startsWith("{")) {
    const byLabel = COMMANDS.find((c) => c.label.toLowerCase() === lower);
    if (byLabel) return { id: byLabel.id, json: rest };
  }
  const q = text.toLowerCase();
  const hits = COMMANDS.filter((c) => c.label.toLowerCase().includes(q) || c.id.includes(q));
  hits.sort((a, b) => Number(b.label.toLowerCase().startsWith(q)) - Number(a.label.toLowerCase().startsWith(q)));
  return { id: hits[0]?.id ?? null, json: null };
}
