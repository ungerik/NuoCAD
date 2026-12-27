// What doc.link and doc.open_link share between their hosts (src/ops/commands/link.ts): the MCP server (files.ts) and
// the app's tab (src/ui/agent/designLinks.ts). No Node and no page here.

import type { ErrorBase } from "../ops/errors.js";
import { LINK_CAMERAS, linkHash, LINK_MODES, LINK_PACES, LONG_LINK, MAX_MADE_LINK, readLinkHash, type LinkOptions } from "../project/link.js";

/** A link an agent may repeat in its text; a longer one goes to the user another way, as one wrong character of the
 *  thousands breaks it. */
export const MAX_TYPED_LINK = 500;

/** What fetching a linked design file answers (fetchDesign.ts): its bytes and where they came from, or why not. */
export type Fetched = { readonly bytes: Uint8Array; readonly url: string } | { readonly error: string };

const refused = (what: string, pointer: string, got: unknown): { error: ErrorBase } => ({ error: { code: "BadParams", what, recovery: "correct the param; nothing was changed", sideEffects: "none", context: { pointer, got } } });

/** doc.link's params as a link's options, each as a link's reader takes it. */
export function linkOptions(p: Readonly<Record<string, unknown>>): { options: LinkOptions } | { error: ErrorBase } {
  const options: LinkOptions = {
    ...(p["mode"] != null ? { mode: p["mode"] as (typeof LINK_MODES)[number] } : {}),
    ...(p["pace"] != null ? { pace: p["pace"] as (typeof LINK_PACES)[number] } : {}),
    ...(p["step"] != null ? { step: p["step"] as number } : {}),
    ...(p["speed"] != null ? { speed: p["speed"] as number } : {}),
    ...(p["at"] != null ? { at: p["at"] as number } : {}),
    ...(p["loop"] === true ? { loop: true } : {}),
    ...(p["paused"] === true ? { paused: true } : {}),
    ...(p["ui"] != null ? { ui: "none" } : {}),
    ...(p["cam"] != null ? { cam: p["cam"] as (typeof LINK_CAMERAS)[number] } : {}),
    ...(p["name"] != null ? { name: p["name"] as string } : {}),
  };
  // Read back as whoever opens the link reads it: an option it would leave out is refused here.
  const back = readLinkHash(linkHash({ kind: "demo", name: "x" }, options));
  if (!back.ok || !back.link) return refused("the link's options cannot be read back", "", p);
  const lost = (Object.keys(options) as (keyof LinkOptions)[]).find((k) => back.link!.options[k] === undefined);
  return lost ? refused(`a link takes no ${lost} of ${String(options[lost])}`, `/${lost}`, options[lost]) : { options };
}

export function tooLongLink(characters: number): { error: ErrorBase } {
  return { error: { code: "BadParams", what: `the link would be ${characters} characters long, more than the ${MAX_MADE_LINK} NuoCAD makes`, recovery: "save the design as a .nuocad file for the user to send, or link to that file's https address", sideEffects: "none", context: { characters } } };
}

/** What an agent is told of a design made with version `made` that this one builds otherwise. */
export function differsText(made: string): string {
  return `made with NuoCAD ${made}; this version builds something else from the same steps`;
}

/** What to tell the user about a link's length, when something may cut it. */
export function linkAdvice(characters: number): string | null {
  return characters > LONG_LINK ? `the link is ${characters} characters long: some chat apps cut it (Discord takes 2000); email keeps it` : null;
}
