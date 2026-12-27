// Fetches a design file for a link, for the desktop app's main process and nuocad-mcp (docs/plans/2026-12-27-design-links.md,
// "Another address"). Both run on the person's computer, inside their network, so a link must not reach what only they can:
// https on its usual port, public addresses only, the connection made to the very address checked (a name that resolves
// to another one a moment later changes nothing), each redirect checked again, no cookies or credentials, no referrer, and
// bounds on size and time. Node only.

import dns from "node:dns/promises";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { checkedDesignUrl, LINKED_URL_BYTES } from "../project/link.js";
import { errorText } from "../util/error.js";
import type { Fetched } from "./designLinks.js";

export const FETCH_TIMEOUT_MS = 30_000;
export const MAX_REDIRECTS = 5;

/** The IPv4 ranges that are not public (IANA's special-purpose registry), multicast and reserved ones included. */
const PRIVATE_V4: readonly (readonly [string, number])[] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
];
/** Within IPv6's one public range (2000::/3), the parts that are not: tunnels that hold an IPv4 address (Teredo, 6to4)
 *  and documentation. */
const PRIVATE_V6: readonly (readonly [string, number])[] = [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
];
const notPublic = new BlockList();
for (const [net, bits] of PRIVATE_V4) notPublic.addSubnet(net, bits, "ipv4");
for (const [net, bits] of PRIVATE_V6) notPublic.addSubnet(net, bits, "ipv6");
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");

/** Whether an address is one on the public internet. An IPv6 address is public only inside 2000::/3, so loopback,
 *  link-local, unique local, multicast, IPv4-mapped and NAT64 addresses are not. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !notPublic.check(address, "ipv4");
  return family === 6 && publicV6.check(address, "ipv6") && !notPublic.check(address, "ipv6");
}

export type Resolve = (host: string) => Promise<readonly { readonly address: string; readonly family: number }[]>;

export interface FetchParts {
  /** Follows a redirect only within the address's own host: the desktop app's person agreed to that one (they are asked
   *  by its name). */
  readonly sameHost?: boolean;
  // Replaceable in tests:
  readonly resolve?: Resolve;
  /** Makes the request; the default is https.request. */
  readonly request?: (url: URL, options: https.RequestOptions, answer: (r: IncomingMessage) => void) => ReturnType<typeof https.request>;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}

/** The bytes at an https address, or why not. */
export async function fetchDesignFile(address: string, parts: FetchParts = {}): Promise<Fetched> {
  const late = AbortSignal.timeout(parts.timeoutMs ?? FETCH_TIMEOUT_MS);
  let next = address;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const url = checkedDesignUrl(next);
    if (typeof url === "string") return { error: url };
    if (parts.sameHost && url.hostname !== new URL(address).hostname) return { error: `${new URL(address).hostname} sent on to another site, ${url.hostname}. To load the design from there, open its address there` };
    let r: Awaited<ReturnType<typeof once>>;
    try {
      r = await once(url, late, parts);
    } catch (e) {
      return { error: late.aborted ? `${url.hostname} did not send the design in time` : `${url.hostname}: ${errorText(e)}` };
    }
    if ("bytes" in r) return { bytes: r.bytes, url: url.href };
    if ("error" in r) return r;
    try {
      next = new URL(r.location, url).href;
    } catch {
      return { error: `${url.hostname} sent on to an address that is none` };
    }
  }
  return { error: `the address was sent on more than ${MAX_REDIRECTS} times` };
}

async function once(url: URL, late: AbortSignal, parts: FetchParts): Promise<{ bytes: Uint8Array } | { location: string } | { error: string }> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const found = isIP(host) ? [{ address: host, family: isIP(host) }] : await raced((parts.resolve ?? ((h) => dns.lookup(h, { all: true })))(host), late);
  // One private address among several refuses the name: which one the connection would take is not ours to say.
  if (found.length === 0 || !found.every((a) => isPublicAddress(a.address))) return { error: `${url.hostname} is not on the public internet, and a link does not reach into your network` };
  // The connection asks no name server again: it gets the addresses checked here.
  const lookup = ((_host: string, options: { all?: boolean }, done: (e: null, address: unknown, family?: number) => void) => (options.all ? done(null, found) : done(null, found[0]!.address, found[0]!.family))) as unknown as LookupFunction;
  const max = parts.maxBytes ?? LINKED_URL_BYTES;
  return new Promise((resolve, reject) => {
    const req = (parts.request ?? ((u, o, a) => https.request(u, o, a)))(url, { method: "GET", lookup, agent: false, signal: late, headers: { accept: "*/*", "user-agent": "NuoCAD" } }, (res) => {
      const status = res.statusCode ?? 0;
      const answer = (a: { location: string } | { error: string }) => (resolve(a), void res.destroy());
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) return answer({ location: res.headers.location });
      if (status !== 200) return answer({ error: `${url.hostname} answered ${status}${status === 404 ? " (no such file)" : ""}` });
      const tooLarge = { error: `the design is larger than the ${max / 2 ** 20} MiB a link may load` };
      if (Number(res.headers["content-length"]) > max) return answer(tooLarge);
      const chunks: Buffer[] = [];
      let n = 0;
      res.on("data", (c: Buffer) => {
        n += c.length;
        if (n > max) answer(tooLarge);
        else chunks.push(c);
      });
      res.on("end", () => resolve({ bytes: new Uint8Array(Buffer.concat(chunks)) }));
      res.on("error", reject);
      // A connection cut before the end is no design.
      res.on("aborted", () => reject(new Error("the connection was cut")));
    });
    req.on("error", reject);
    req.end();
  });
}

/** A promise that ends with the time bound, which a name server's answer does not know of. */
function raced<T>(p: Promise<T>, late: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (late.aborted) return reject(late.reason as Error);
    late.addEventListener("abort", () => reject(late.reason as Error), { once: true });
    p.then(resolve, reject);
  });
}
