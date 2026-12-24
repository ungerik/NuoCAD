// What the client passes to the model with the user's next message: the picks as text, as the app's selection block has
// them (src/mcp/view.ts selectionBlock), and as values.

import { commandRef, type Picked } from "../scene.js";

/** How many picks the model is sent, a line each: a face cut into a grid of pieces may be thousands. */
export const MAX_LISTED = 200;

/** What the model is told of a pick that no command can name (commandRef), so that it asks rather than guesses. */
const UNNAMED = "no command can name it yet";

/** What the model is told of a pick's `path`. */
const PLACES = ` A path names the place the user clicked, of a component that stands in several: a command that takes one has it beside the ref (a sketch's plane as {face: ref, path}, a projection of {edge: ref, path} or of {sketch, curve, path}); without it the component's first place is meant.`;

/** A pick as the model reads it: the kind, the label, the ref a command takes, and the place where there are several. */
function item(p: Picked): Record<string, unknown> {
  const at = p.path ? { path: p.path } : {};
  if (p.kind === "body") return { kind: "body", body: p.body, label: p.label, ...at };
  if (p.kind === "sketch_curve") return { kind: "sketch_curve", label: p.label, ref: { sketch: p.sketch, curve: p.id }, ...at };
  const ref = commandRef(p.ref);
  return { kind: p.kind, body: p.body, index: p.index, label: p.label, ref, ...at, ...(ref ? {} : { note: UNNAMED }) };
}

const refText = (r: { step: string; role?: string; index?: number } | null) => (r ? ` {step: ${r.step}${r.role !== undefined ? `, role: ${r.role}` : ""}${r.index !== undefined ? `, index: ${r.index}` : ""}}` : ` (${UNNAMED})`);

const HEADS: Readonly<Record<Picked["kind"], string>> = { body: "Bodies", face: "Faces", edge: "Edges", vertex: "Corners", sketch_curve: "Sketch curves" };

/** `picks` for the model: the first MAX_LISTED of them, with how many there are. */
export function contextOf(picks: readonly Picked[]): { readonly text: string; readonly selection: { readonly count: number; readonly items: readonly Record<string, unknown>[] } } {
  const listed = picks.slice(0, MAX_LISTED);
  const lines = [`[Picked by the user in NuoCAD's 3D view in the chat: ${picks.length} item(s). A ref goes on naming its face, edge or corner through the steps added after it, though the view gives it a newer one then; the app's own selection is not changed.${listed.some((p) => p.path) ? PLACES : ""}]`];
  for (const kind of Object.keys(HEADS) as Picked["kind"][]) {
    const of = listed.filter((p) => p.kind === kind);
    if (!of.length) continue;
    lines.push(`${HEADS[kind]}:`);
    for (const p of of) lines.push(`- ${p.label}${p.kind === "sketch_curve" ? ` {sketch: ${p.sketch}, curve: ${p.id}}` : p.kind === "body" ? "" : refText(commandRef(p.ref))}${p.path ? ` path: ${JSON.stringify(p.path)}` : ""}`);
  }
  if (picks.length > listed.length) lines.push(`(and ${picks.length - listed.length} more the user picked, not listed)`);
  return { text: lines.join("\n"), selection: { count: picks.length, items: listed.map(item) } };
}
