// The guarded fetcher of the desktop app and nuocad-mcp (src/mcp/fetchDesign.ts): no address inside the person's
// network, the connection made to the address that was checked, and bounds on size, time and redirects. The requests go
// to a server on this machine in place of the site.

import http, { type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchDesignFile, isPublicAddress, type FetchParts } from "../src/mcp/fetchDesign.js";

describe("which addresses are public", () => {
  it("refuses every private, local and reserved one", () => {
    for (const a of ["0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "127.255.255.254", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.0.2.1", "192.168.1.1", "198.18.0.1", "203.0.113.9", "224.0.0.1", "240.0.0.1", "255.255.255.255"]) expect([a, isPublicAddress(a)]).toEqual([a, false]);
    for (const a of ["::", "::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::7f00:1", "fc00::1", "fd12::1", "fe80::1", "ff02::1", "2001::1", "2001:db8::1", "2002:7f00:1::", "nonsense", ""]) expect([a, isPublicAddress(a)]).toEqual([a, false]);
  });
  it("takes public ones", () => {
    for (const a of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "185.199.108.133", "2606:50c0:8000::153", "2a00:1450:4001::200e"]) expect([a, isPublicAddress(a)]).toEqual([a, true]);
  });
});

let server: http.Server;
let answer: RequestListener = (_q, r) => r.end();
const seen: { host: string | undefined; path: string | undefined; headers: http.IncomingHttpHeaders }[] = [];
/** The address the last connection was given by the fetcher's lookup. */
let connectedTo: unknown = null;
beforeAll(async () => {
  server = http.createServer((q, r) => (seen.push({ host: q.headers.host, path: q.url, headers: q.headers }), answer(q, r)));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
afterAll(() => void server.close());

const parts = (over: FetchParts = {}): FetchParts => ({
  resolve: async () => [{ address: "93.184.216.34", family: 4 }],
  request: (url, options, on) => {
    options.lookup!("x", { all: false }, (_e, address) => void (connectedTo = address));
    return http.request({ host: "127.0.0.1", port: (server.address() as AddressInfo).port, path: url.pathname, headers: { ...options.headers, host: url.host } as http.OutgoingHttpHeaders, ...(options.signal ? { signal: options.signal } : {}) }, on);
  },
  ...over,
});

describe("fetching a design", () => {
  it("answers the bytes, connected to the address it checked, without credentials", async () => {
    answer = (_q, r) => r.end("design");
    const r = await fetchDesignFile("https://example.com/a.nuocad", parts());
    expect("bytes" in r && new TextDecoder().decode(r.bytes)).toBe("design");
    expect(connectedTo).toBe("93.184.216.34");
    const { headers } = seen.at(-1)!;
    expect([headers.cookie, headers.authorization, headers.referer]).toEqual([undefined, undefined, undefined]);
  });

  it("asks nothing of an address inside the network", async () => {
    const before = seen.length;
    const inside = { error: expect.stringMatching(/not on the public internet/) };
    expect(await fetchDesignFile("https://127.0.0.1/a", parts())).toEqual(inside);
    expect(await fetchDesignFile("https://[::1]/a", parts())).toEqual(inside);
    expect(await fetchDesignFile("https://2130706433/a", parts())).toEqual(inside);
    expect(await fetchDesignFile("https://printer.example/a", parts({ resolve: async () => [{ address: "192.168.1.9", family: 4 }] }))).toEqual(inside);
    // One private address among public ones is enough.
    expect(await fetchDesignFile("https://both.example/a", parts({ resolve: async () => [{ address: "8.8.8.8", family: 4 }, { address: "10.0.0.1", family: 4 }] }))).toEqual(inside);
    expect(seen.length).toBe(before);
  });

  it("checks each redirect again, and follows a few only", async () => {
    answer = (q, r) => (q.url === "/a" ? r.writeHead(302, { location: "/b" }).end() : r.end("there"));
    expect(await fetchDesignFile("https://example.com/a", parts())).toMatchObject({ url: "https://example.com/b" });
    for (const [to, why] of [["http://example.com/b", /https:\/\/ address only/], ["file:///etc/passwd", /https:\/\/ address only/], ["https://192.168.0.1/b", /public internet/]] as const) {
      answer = (_q, r) => void r.writeHead(302, { location: to }).end();
      expect(await fetchDesignFile("https://example.com/a", parts())).toEqual({ error: expect.stringMatching(why) });
    }
    answer = (_q, r) => void r.writeHead(302, { location: "/a" }).end();
    expect(await fetchDesignFile("https://example.com/a", parts())).toEqual({ error: expect.stringMatching(/more than 5 times/) });
  });

  it("stays on the site the person agreed to, when asked to", async () => {
    answer = (q, r) => (q.url === "/a" ? r.writeHead(302, { location: "/b" }).end() : r.end("there"));
    expect(await fetchDesignFile("https://example.com/a", parts({ sameHost: true }))).toMatchObject({ url: "https://example.com/b" });
    answer = (_q, r) => void r.writeHead(302, { location: "https://other.example/b" }).end();
    const before = seen.length;
    expect(await fetchDesignFile("https://example.com/a", parts({ sameHost: true }))).toEqual({ error: expect.stringContaining("example.com sent on to another site, other.example") });
    expect(seen.length, "the other site is not asked").toBe(before + 1);
  });

  it("stops at the size and time bounds, declared or not", async () => {
    answer = (_q, r) => void r.writeHead(200, { "content-length": "5000" }).end(Buffer.alloc(5000));
    expect(await fetchDesignFile("https://example.com/a", parts({ maxBytes: 1024 }))).toEqual({ error: expect.stringMatching(/larger than/) });
    answer = (_q, r) => (r.write(Buffer.alloc(800)), void setTimeout(() => r.end(Buffer.alloc(800)), 5));
    expect(await fetchDesignFile("https://example.com/a", parts({ maxBytes: 1024 }))).toEqual({ error: expect.stringMatching(/larger than/) });
    answer = (_q, r) => void r.write("slow");
    expect(await fetchDesignFile("https://example.com/a", parts({ timeoutMs: 80 }))).toEqual({ error: "example.com did not send the design in time" });
    expect(await fetchDesignFile("https://example.com/a", parts({ timeoutMs: 80, resolve: () => new Promise(() => undefined) }))).toEqual({ error: "example.com did not send the design in time" });
  });

  it("says what the site answered, and takes no half of a file", async () => {
    answer = (_q, r) => void r.writeHead(404).end();
    expect(await fetchDesignFile("https://example.com/a", parts())).toEqual({ error: "example.com answered 404 (no such file)" });
    answer = (_q, r) => (r.writeHead(200, { "content-length": "100" }), r.write("half"), void setTimeout(() => r.destroy(), 5));
    expect(await fetchDesignFile("https://example.com/a", parts())).toHaveProperty("error");
  });
});
