// Loads the design file a link names on another site (docs/plans/2026-12-27-design-links.md, "Another address"). It asks
// first, once per site while the page is open, except for GitHub's file server: loading tells the site the person's IP
// address. In a browser the page fetches it itself, without cookies or a referrer, which the site must allow
// (cross-origin reads); in the desktop app the main process does (src/mcp/fetchDesign.ts), as its page may reach no site.

import { checkedDesignUrl, GITHUB_FILES, LINKED_URL_BYTES, LINKED_URL_EXPANDED } from "../project/link";
import type { ReadBounds } from "../project/container";
import { errorText } from "../util/error";
import { desktop } from "./desktop";
import { askLink } from "./linkWindow";

const TIMEOUT_MS = 30_000;
/** The sites the person agreed to since the page loaded. */
const agreed = new Set<string>([GITHUB_FILES]);

export interface FetchedDesign {
  readonly bytes: Uint8Array;
  /** The file's name in the address. */
  readonly name: string;
  readonly bounds: ReadBounds;
}

/** The design at `address`; null when the person said no. */
export async function fetchDesign(address: string): Promise<FetchedDesign | { readonly error: readonly string[] } | null> {
  const url = checkedDesignUrl(address);
  if (typeof url === "string") return { error: [`The link cannot be used: ${url}.`] };
  if (!agreed.has(url.hostname)) {
    const yes = await askLink("Load a design from another site?", [`This link loads a design from ${url.hostname}.`, "That site will see your IP address and that you use NuoCAD."], [{ id: "yes", label: "Load it", primary: true }, { id: "no", label: "Cancel" }]);
    if (yes !== "yes") return null;
    agreed.add(url.hostname);
  }
  const name = fileName(url);
  const bounds: ReadBounds = { file: LINKED_URL_BYTES, total: LINKED_URL_EXPANDED };
  const d = desktop();
  if (d) {
    const r = await d.fetchDesign(url.href);
    return "error" in r ? { error: [`The design could not be loaded: ${r.error}.`] } : { bytes: r.bytes, name, bounds };
  }
  try {
    const late = AbortSignal.timeout(TIMEOUT_MS);
    // A redirect could lead to a site the person was not asked about, and a page is not told where to.
    const r = await fetch(url, { redirect: "error", credentials: "omit", referrerPolicy: "no-referrer", signal: late });
    if (!r.ok) return { error: [`${url.hostname} answered ${r.status}${r.status === 404 ? ": there is no such file" : ""}.`] };
    const bytes = await bounded(r, LINKED_URL_BYTES);
    return bytes ? { bytes, name, bounds } : { error: [`The design is larger than the ${LINKED_URL_BYTES / 2 ** 20} MiB a link may load.`] };
  } catch (e) {
    if (e instanceof Error && e.name === "TimeoutError") return { error: [`${url.hostname} did not send the design within ${TIMEOUT_MS / 1000} seconds.`] };
    // A browser says no more than "failed" for a site that is down and one that refuses other sites' pages.
    return { error: [`The design could not be loaded from ${url.hostname} (${errorText(e)}). The site is not reachable, it does not let other sites read its files, or it sends on to another address.`, `You can download ${url.href} yourself and open it with File › Open….`] };
  }
}

/** A response's bytes, or null once they are more than `max`. */
async function bounded(r: Response, max: number): Promise<Uint8Array | null> {
  if (Number(r.headers.get("content-length")) > max) return void r.body?.cancel(), null;
  const reader = r.body?.getReader();
  if (!reader) return new Uint8Array(await r.arrayBuffer());
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) return void reader.cancel(), null;
    chunks.push(value);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const c of chunks) out.set(c, at), (at += c.length);
  return out;
}

function fileName(url: URL): string {
  const last = url.pathname.split("/").at(-1) ?? "";
  try {
    return decodeURIComponent(last) || url.hostname;
  } catch {
    return last || url.hostname;
  }
}
