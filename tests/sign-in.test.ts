// Signing in to Dropbox, OneDrive, Google Drive and GitHub (docs/plans/2026-12-21-file-storage.md, "Signing in"): the shared OAuth
// steps (src/storage/signIn.ts), the desktop listener on a real port (src/electron/cloudSignIn.ts), the browser's window
// and callback page (src/ui/cloudSignIn.ts, src/ui/public/oauth-callback.html), and keeping and renewing the tokens
// (src/ui/storage.ts). The services are stand-ins; nothing here reaches the network.

import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCloudSignIn } from "../src/electron/cloudSignIn.js";
import { GitHubBackend } from "../src/storage/github.js";
import type { FetchLike } from "../src/storage/http.js";
import { awaitDeviceSignIn, beginDeviceSignIn, beginGooglePageSignIn, beginSignIn, cloudTokensOf, codeFromAnswer, DESKTOP_REDIRECT_URI, redeemCode, refreshTokens, tokensFromAnswer, type CloudTokens } from "../src/storage/signIn.js";
import { StorageError } from "../src/storage/types.js";
import { canSignIn, signInTo } from "../src/ui/cloudSignIn.js";
import { configurePrefsStorage } from "../src/ui/prefs.js";
import { cloudToken, connectCloud, disconnectCloud, STORAGE_SETTINGS_KEY, useStorageUI } from "../src/ui/storage.js";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
const form = (init?: RequestInit) => Object.fromEntries(new URLSearchParams(String(init?.body)));
const code = (p: Promise<unknown>) => p.then(() => "no error", (e: unknown) => (e instanceof StorageError ? e.code : e));
const HOUR = 3600_000;

describe("the OAuth steps", () => {
  it("asks each service for its app, with PKCE and a state of its own", async () => {
    const a = await beginSignIn("dropbox", "https://nuocad.com/oauth-callback.html");
    const b = await beginSignIn("dropbox", "https://nuocad.com/oauth-callback.html");
    const q = new URL(a.url).searchParams;
    expect(new URL(a.url).origin).toBe("https://www.dropbox.com");
    expect(q.get("client_id")).toBe("c55mg837fd7kkg4");
    expect(q.get("token_access_type")).toBe("offline");
    expect(q.get("code_challenge")).toBe(createHash("sha256").update(a.codeVerifier).digest("base64url"));
    expect(q.get("state")).toBe(a.state);
    expect(a.url).not.toContain(a.codeVerifier);
    expect(a.state).not.toBe(b.state);
    expect(a.codeVerifier).not.toBe(b.codeVerifier);
    const m = new URL((await beginSignIn("onedrive", DESKTOP_REDIRECT_URI)).url);
    expect(m.pathname).toBe("/common/oauth2/v2.0/authorize"); // personal and work accounts
    expect(m.searchParams.get("scope")).toBe("Files.ReadWrite.AppFolder offline_access");
    expect(m.searchParams.get("redirect_uri")).toBe("http://localhost:47615/oauth/callback");
  });

  it("takes only its own answer, and says why a service refused", async () => {
    const p = await beginSignIn("onedrive", DESKTOP_REDIRECT_URI);
    expect(codeFromAnswer(p, `?code=abc&state=${p.state}`)).toBe("abc");
    expect(codeFromAnswer(p, "?code=abc&state=another")).toBeNull();
    expect(codeFromAnswer(p, "?error=access_denied")).toBeNull();
    expect(() => codeFromAnswer(p, `?error=access_denied&state=${p.state}`)).toThrow("NuoCAD was not given access to OneDrive.");
    expect(() => codeFromAnswer(p, `?error=server_error&error_description=down&state=${p.state}`)).toThrow("OneDrive did not sign you in: down");
    expect(() => codeFromAnswer(p, `?state=${p.state}`)).toThrow("it sent no code");
  });

  it("redeems the code with the verifier, and tells an ended sign-in from one that may pass", async () => {
    const p = await beginSignIn("dropbox", DESKTOP_REDIRECT_URI);
    const seen: Record<string, string>[] = [];
    const tokens = await redeemCode(p, "abc", async (_u, init) => (seen.push(form(init)), json({ access_token: "A", refresh_token: "R", expires_in: 14400 })), 1000);
    expect(tokens).toEqual({ accessToken: "A", refreshToken: "R", expiresAt: 1000 + 4 * HOUR });
    expect(seen[0]).toEqual({ client_id: "c55mg837fd7kkg4", grant_type: "authorization_code", code: "abc", redirect_uri: DESKTOP_REDIRECT_URI, code_verifier: p.codeVerifier });
    // Dropbox keeps the refresh token, Microsoft sends a new one.
    expect((await refreshTokens("dropbox", "R", async () => json({ access_token: "A2", expires_in: 1 }), 0)).refreshToken).toBe("R");
    expect((await refreshTokens("onedrive", "R", async () => json({ access_token: "A2", refresh_token: "R2", expires_in: 1 }), 0)).refreshToken).toBe("R2");
    expect(await code(refreshTokens("onedrive", "R", async () => json({ error: "invalid_grant", error_description: "AADSTS700084: ended\r\nTrace ID: x" }, 400)))).toBe("Unauthorized");
    expect(await code(refreshTokens("github", "R", async () => json({ error: "bad_refresh_token" })))).toBe("Unauthorized"); // HTTP 200
    expect(await code(refreshTokens("dropbox", "R", async () => new Response("oops", { status: 500 })))).toBe("Network");
    expect(await code(refreshTokens("dropbox", "R", async () => json({}, 200)))).toBe("Network");
  });

  it("asks Google for the files NuoCAD made only: a page for the token itself, the app for one it can renew", async () => {
    const app = new URL((await beginSignIn("gdrive", DESKTOP_REDIRECT_URI)).url).searchParams;
    expect(Object.fromEntries(app)).toMatchObject({ response_type: "code", scope: "https://www.googleapis.com/auth/drive.file", access_type: "offline", prompt: "consent", code_challenge_method: "S256" });
    const p = await beginGooglePageSignIn("https://nuocad.com/oauth-callback.html");
    const page = new URL(p.url).searchParams;
    expect(Object.fromEntries(page)).toEqual({ client_id: expect.stringMatching(/^507501471954-.*\.apps\.googleusercontent\.com$/), response_type: "token", redirect_uri: "https://nuocad.com/oauth-callback.html", state: p.state, scope: "https://www.googleapis.com/auth/drive.file" });
    expect(page.get("client_id")).not.toBe(app.get("client_id"));
    expect(tokensFromAnswer(p, `?access_token=A&token_type=Bearer&expires_in=3599&state=${p.state}`, 1000)).toEqual({ accessToken: "A", expiresAt: 1000 + 3599_000 });
    expect(tokensFromAnswer(p, "?access_token=A&state=another")).toBeNull();
    expect(() => tokensFromAnswer(p, `?error=access_denied&state=${p.state}`)).toThrow("NuoCAD was not given access to Google Drive.");
    expect(() => tokensFromAnswer(p, `?state=${p.state}`)).toThrow("it sent no token");
  });

  it("asks GitHub until the code was entered, as slowly as GitHub says", async () => {
    const device = await beginDeviceSignIn(async (u, init) => (expect(String(u)).toBe("https://github.com/login/device/code"), expect(form(init)).toEqual({ client_id: "Iv23ligAJrctYWFNw1P8" }), json({ device_code: "D", user_code: "WDJB-MJHT", expires_in: 900, interval: 5 })));
    expect(device.userCode).toBe("WDJB-MJHT");
    const answers: (() => Response)[] = [() => json({ error: "authorization_pending" }), () => { throw new TypeError("offline"); }, () => json({ error: "slow_down", interval: 10 }), () => json({ access_token: "ghu_1", token_type: "bearer" })];
    const slept: number[] = [];
    const tokens = await awaitDeviceSignIn(device, async () => answers.shift()!(), async (ms) => void slept.push(ms));
    expect(slept).toEqual([5000, 5000, 5000, 10000]);
    expect(tokens).toEqual({ accessToken: "ghu_1", expiresAt: Number.MAX_SAFE_INTEGER });
    expect(await code(awaitDeviceSignIn(device, async () => json({ error: "access_denied" }), async () => undefined))).toBe("Cancelled");
    expect(await code(awaitDeviceSignIn({ ...device, expiresAt: 0 }, async () => json({ error: "authorization_pending" }), async () => undefined))).toBe("Cancelled");
  });

  it("reads back only whole tokens", () => {
    const t: CloudTokens = { accessToken: "A", refreshToken: "R", expiresAt: 5 };
    expect(cloudTokensOf(JSON.parse(JSON.stringify(t)))).toEqual(t);
    for (const bad of [null, "A", {}, { accessToken: "", expiresAt: 1 }, { accessToken: "A" }, { accessToken: "x".repeat(20000), expiresAt: 1 }]) expect(cloudTokensOf(bad)).toBeNull();
  });
});

/** A port nobody listens on. */
async function freePort(): Promise<number> {
  const s = http.createServer().listen(0, "127.0.0.1");
  await new Promise((r) => s.once("listening", r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

describe("the desktop edition's sign-in", () => {
  const service: FetchLike = async (_u, init) => (form(init)["code"] === "good" ? json({ access_token: "A", refresh_token: "R", expires_in: 3600 }) : json({ error: "invalid_grant" }, 400));

  it("opens the browser, takes the answer on its own port, and closes it", async () => {
    const port = await freePort();
    const at = `http://127.0.0.1:${port}`;
    let page = "";
    const s = createCloudSignIn({
      port,
      fetch: service,
      openExternal: async (url) => {
        const state = new URL(url).searchParams.get("state")!;
        expect((await fetch(`${at}/other?code=good&state=${state}`)).status).toBe(404);
        expect((await fetch(`${at}/oauth/callback?code=good&state=wrong`)).status).toBe(400);
        const res = await fetch(`${at}/oauth/callback?code=good&state=${state}`);
        expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
        page = await res.text();
      },
    });
    const answer = await s.signIn("dropbox");
    expect(answer).toMatchObject({ ok: true, tokens: { accessToken: "A", refreshToken: "R" } });
    expect(page).toContain("NuoCAD is connected to Dropbox");
    expect(page).not.toContain("good");
    await expect(fetch(`${at}/oauth/callback`)).rejects.toThrow();
    expect(await s.signIn("ftp")).toMatchObject({ ok: false });
  });

  it("says when the person refused, and escapes what the service sent", async () => {
    const port = await freePort();
    let page = "";
    const s = createCloudSignIn({ port, fetch: service, openExternal: async (url) => void (page = await (await fetch(`http://127.0.0.1:${port}/oauth/callback?error=x&error_description=%3Cimg%20src%3Dx%3E&state=${new URL(url).searchParams.get("state")}`)).text()) });
    expect(await s.signIn("onedrive")).toMatchObject({ ok: false, code: "Unauthorized" });
    expect(page).not.toContain("<img");
  });

  it("ends a waiting sign-in on cancel, when a second one starts, and after its time", async () => {
    const port = await freePort();
    let opened = 0;
    const s = createCloudSignIn({ port, fetch: service, waitMs: 400, openExternal: async () => void opened++ });
    const first = s.signIn("dropbox");
    await vi.waitFor(() => expect(opened).toBe(1));
    const second = s.signIn("onedrive");
    expect(await first).toMatchObject({ ok: false, code: "Cancelled" });
    await vi.waitFor(() => expect(opened).toBe(2)); // the port was free again
    s.cancel();
    expect(await second).toMatchObject({ ok: false, code: "Cancelled" });
    expect(await s.signIn("dropbox")).toMatchObject({ ok: false, message: "The sign-in was not finished in time. Try again." });
  });

  it("sends Google the app's secret with each request, and to nobody else; a build without one has no sign-in", async () => {
    const port = await freePort();
    const seen: Record<string, string>[] = [];
    const o = {
      port,
      fetch: (async (_u, init) => (seen.push(form(init)), json({ access_token: "A", refresh_token: "R", expires_in: 3599 }))) as FetchLike,
      openExternal: async (url: string) => void (await fetch(`http://127.0.0.1:${port}/oauth/callback?code=good&state=${new URL(url).searchParams.get("state")}`)),
    };
    const s = createCloudSignIn({ ...o, googleSecret: "shh" });
    expect(await s.signIn("gdrive")).toMatchObject({ ok: true, tokens: { accessToken: "A", refreshToken: "R" } });
    expect(await s.refresh("gdrive", "R")).toMatchObject({ ok: true });
    expect(await s.signIn("dropbox")).toMatchObject({ ok: true });
    expect(seen.map((f) => [f["grant_type"], f["client_secret"]])).toEqual([["authorization_code", "shh"], ["refresh_token", "shh"], ["authorization_code", undefined]]);
    const without = createCloudSignIn({ ...o, googleSecret: "" });
    expect(await without.signIn("gdrive")).toMatchObject({ ok: false, code: "Unsupported" });
    expect(await without.refresh("gdrive", "R")).toMatchObject({ ok: false });
    expect(seen).toHaveLength(3);
  });

  it("names the port when another program holds it", async () => {
    const other = http.createServer().listen(0, "127.0.0.1");
    await new Promise((r) => other.once("listening", r));
    const { port } = other.address() as AddressInfo;
    const openExternal = vi.fn(async () => undefined);
    const answer = await createCloudSignIn({ port, fetch: service, openExternal }).signIn("dropbox");
    expect(answer).toMatchObject({ ok: false, message: expect.stringContaining(`Another program uses port ${port}`) });
    expect(openExternal).not.toHaveBeenCalled();
    await new Promise((r) => other.close(r));
  });

  it("signs in to GitHub with a code, opening nothing by itself", async () => {
    let polls = 0;
    const openExternal = vi.fn(async () => undefined);
    const s = createCloudSignIn({
      openExternal,
      pollMs: 1,
      fetch: async (u) => (String(u).endsWith("/device/code") ? json({ device_code: "D", user_code: "AAAA-BBBB" }) : ++polls < 3 ? json({ error: "authorization_pending" }) : json({ access_token: "ghu_1" })),
    });
    const codes: string[] = [];
    expect(await s.signIn("github", (c) => codes.push(c))).toMatchObject({ ok: true, tokens: { accessToken: "ghu_1" } });
    expect(codes).toEqual(["AAAA-BBBB"]);
    expect(openExternal).not.toHaveBeenCalled();
    polls = -1e9;
    const waiting = s.signIn("github", () => s.cancel());
    expect(await waiting).toMatchObject({ ok: false, code: "Cancelled" });
  });
});

describe("the browser's sign-in", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is offered at NuoCAD's own addresses only, and never for GitHub", () => {
    for (const [origin, yes] of [["https://nuocad.com", true], ["http://localhost:5173", true], ["http://localhost:5180", false], ["https://example.org", false]] as const) {
      vi.stubGlobal("location", { origin });
      expect(canSignIn("dropbox"), origin).toBe(yes);
      expect(canSignIn("github"), origin).toBe(false);
    }
  });

  /** Runs the callback page's script as the browser would at `search` or `hash`. */
  function callbackPage(search: string, hash = ""): { readonly address: string; readonly closed: boolean } {
    const html = fs.readFileSync(new URL("../src/ui/public/oauth-callback.html", import.meta.url), "utf8");
    const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
    const out = { address: "", closed: false };
    vm.runInNewContext(script, { location: { search, hash, pathname: "/oauth-callback.html" }, BroadcastChannel, history: { replaceState: (_s: unknown, _t: string, url: string) => (out.address = url) }, window: { close: () => (out.closed = true) } });
    return out;
  }

  it("takes the answer from the callback page, another tab's left alone", async () => {
    vi.stubGlobal("location", { origin: "https://nuocad.com" });
    const popup = { opener: {} as unknown, closed: false, close: vi.fn(), location: { href: "about:blank" } };
    vi.stubGlobal("window", { open: () => popup });
    vi.stubGlobal("fetch", async (_u: string, init?: RequestInit) => json({ access_token: `for ${form(init)["code"]}`, expires_in: 60 }));
    const done = signInTo("dropbox", new AbortController().signal);
    await vi.waitFor(() => expect(popup.location.href).toContain("dropbox.com"));
    expect(popup.opener).toBeNull();
    const q = new URL(popup.location.href).searchParams;
    expect(q.get("redirect_uri")).toBe("https://nuocad.com/oauth-callback.html");
    callbackPage("?code=other&state=another");
    expect(callbackPage(`?code=mine&state=${q.get("state")}`)).toEqual({ address: "/oauth-callback.html", closed: true });
    expect((await done).accessToken).toBe("for mine");
    expect(popup.close).toHaveBeenCalled();
  });

  it("takes Google's token from the callback page, asking for nothing more", async () => {
    vi.stubGlobal("location", { origin: "https://nuocad.com" });
    const popup = { opener: {} as unknown, close: vi.fn(), location: { href: "about:blank" } };
    vi.stubGlobal("window", { open: () => popup });
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    const done = signInTo("gdrive", new AbortController().signal);
    await vi.waitFor(() => expect(popup.location.href).toContain("accounts.google.com"));
    const state = new URL(popup.location.href).searchParams.get("state");
    callbackPage("", "#access_token=other&state=another");
    expect(callbackPage("", `#state=${state}&access_token=mine&expires_in=3599`)).toEqual({ address: "/oauth-callback.html", closed: true });
    const tokens = await done;
    expect(tokens.accessToken).toBe("mine");
    expect(tokens.refreshToken).toBeUndefined();
    expect(fetched).not.toHaveBeenCalled();
    expect(callbackPage("", "")).toEqual({ address: "", closed: false }); // opened by hand
  });

  it("says when the browser blocked the window, and stops on cancel", async () => {
    vi.stubGlobal("location", { origin: "https://nuocad.com" });
    vi.stubGlobal("window", { open: () => null });
    await expect(signInTo("onedrive", new AbortController().signal)).rejects.toThrow("Allow pop-up windows");
    const popup = { opener: null, close: vi.fn(), location: { href: "" } };
    vi.stubGlobal("window", { open: () => popup });
    const a = new AbortController();
    const done = signInTo("onedrive", a.signal);
    a.abort();
    expect(await code(done)).toBe("Cancelled");
    expect(popup.close).toHaveBeenCalled();
  });
});

describe("keeping a sign-in", () => {
  const kept = new Map<string, string>();
  const ui = () => useStorageUI.getState();
  const old = (over: Partial<CloudTokens> = {}): CloudTokens => ({ accessToken: "old", refreshToken: "R", expiresAt: Date.now() - 1, ...over });
  beforeEach(() => {
    kept.clear();
    configurePrefsStorage({ storage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) } });
    ui().updateSettings({ rememberCredentials: false, dropboxToken: "", dropboxSignIn: null, onedriveSignIn: null, gdriveSignIn: null, githubSignIn: null });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    configurePrefsStorage({ storage: null });
  });

  it("renews it once for all who ask, and keeps the new one", async () => {
    let asked = 0;
    vi.stubGlobal("fetch", async () => (asked++, json({ access_token: "new", refresh_token: "R2", expires_in: 3600 })));
    ui().updateSettings({ onedriveSignIn: old() });
    expect(await Promise.all([cloudToken("onedrive"), cloudToken("onedrive"), cloudToken("onedrive")])).toEqual(["new", "new", "new"]);
    expect(asked).toBe(1);
    expect(ui().settings.onedriveSignIn?.refreshToken).toBe("R2");
    expect(await cloudToken("onedrive")).toBe("new");
    expect(asked).toBe(1);
  });

  it("forgets one that ended, and keeps one that only could not be renewed now", async () => {
    vi.stubGlobal("fetch", async () => json({ error: "invalid_grant" }, 400));
    ui().updateSettings({ dropboxSignIn: old() });
    await expect(cloudToken("dropbox")).rejects.toThrow("Your Dropbox sign-in has ended. Connect to Dropbox again under File › Save As… or Open….");
    expect(ui().settings.dropboxSignIn).toBeNull();
    vi.stubGlobal("fetch", async () => { throw new TypeError("offline"); });
    ui().updateSettings({ dropboxSignIn: old() });
    expect(await code(cloudToken("dropbox"))).toBe("Network");
    expect(ui().settings.dropboxSignIn).not.toBeNull();
    ui().updateSettings({ dropboxSignIn: old({ expiresAt: Date.now() + 60_000 }) });
    expect(await cloudToken("dropbox")).toBe("old"); // a minute left
  });

  it("uses Google's in the browser until its hour is over, then asks to connect again", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("nothing renews it"); }));
    ui().updateSettings({ gdriveSignIn: { accessToken: "G", expiresAt: Date.now() + 60_000 } });
    expect(await cloudToken("gdrive")).toBe("G");
    ui().updateSettings({ gdriveSignIn: { accessToken: "G", expiresAt: Date.now() - 1 } });
    await expect(cloudToken("gdrive")).rejects.toThrow("Your Google Drive sign-in has ended.");
    expect(ui().settings.gdriveSignIn).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not bring back one disconnected while it was renewed", async () => {
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", (u: string) => (String(u).endsWith("/revoke") ? Promise.resolve(json(null)) : new Promise<Response>((r) => (answer = r))));
    ui().updateSettings({ dropboxSignIn: old() });
    const token = cloudToken("dropbox");
    await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
    disconnectCloud("dropbox");
    answer(json({ access_token: "new", expires_in: 3600 }));
    expect(await token).toBeNull();
    expect(ui().settings.dropboxSignIn).toBeNull();
  });

  it("writes it to browser storage only when told to remember, and reads it back", () => {
    const signIn = old({ expiresAt: Date.now() + HOUR });
    ui().updateSettings({ dropboxSignIn: signIn });
    expect(kept.get(STORAGE_SETTINGS_KEY)).not.toContain("old");
    ui().updateSettings({ rememberCredentials: true });
    expect(JSON.parse(kept.get(STORAGE_SETTINGS_KEY)!).dropboxSignIn).toEqual(signIn);
    configurePrefsStorage({ storage: { getItem: (k) => kept.get(k) ?? null, setItem: () => undefined } });
    expect(ui().settings.dropboxSignIn).toEqual(signIn);
  });

  it("in the desktop edition, keeps it in the keychain and has the main process sign in and renew", async () => {
    const saved: (string | null)[] = [];
    const cloud = {
      signIn: async (_p: string, onCode?: (c: string) => void) => (onCode?.("AAAA-BBBB"), { ok: true, tokens: { accessToken: "ghu_1", expiresAt: Date.now() - 1, refreshToken: "ghr_1" } }),
      cancel: () => undefined,
      refresh: async () => ({ ok: true, tokens: { accessToken: "ghu_2", expiresAt: Date.now() + HOUR, refreshToken: "ghr_2" } }),
    };
    vi.stubGlobal("nuocadDesktop", { edition: "desktop", cloud, secrets: { load: async () => null, save: async (t: string | null) => (saved.push(t), { kept: t !== null, encrypted: true }) } });
    expect(canSignIn("github")).toBe(true);
    expect(canSignIn("gdrive")).toBe(false); // a build without Google's secret
    ui().updateSettings({ rememberCredentials: true });
    const codes: string[] = [];
    await connectCloud("github", new AbortController().signal, (c) => codes.push(c));
    expect(codes).toEqual(["AAAA-BBBB"]);
    expect(await cloudToken("github")).toBe("ghu_2");
    await vi.waitFor(() => expect(saved.at(-1)).toContain("ghr_2"));
    expect(kept.get(STORAGE_SETTINGS_KEY)).not.toContain("gh");
    ui().updateSettings({ rememberCredentials: false, githubSignIn: null });
  });

  it("is remembered by default in the desktop edition only, and a choice made stays", () => {
    const fresh = () => (configurePrefsStorage({ storage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) } }), ui().settings.rememberCredentials);
    kept.clear();
    expect(fresh()).toBe(false);
    vi.stubGlobal("nuocadDesktop", { edition: "desktop", secrets: { load: async () => null, save: async () => ({ kept: true, encrypted: true }) } });
    kept.clear();
    expect(fresh()).toBe(true);
    ui().updateSettings({ rememberCredentials: false });
    expect(fresh()).toBe(false);
  });

  it("in the desktop edition, brings every remembered sign-in back after a restart, and none that was not", async () => {
    let box: string | null = null;
    vi.stubGlobal("nuocadDesktop", { edition: "desktop", secrets: { load: async () => box, save: async (t: string | null) => ((box = t), { kept: t !== null, encrypted: true }) } });
    const keys = ["dropboxSignIn", "onedriveSignIn", "gdriveSignIn", "githubSignIn"] as const;
    const all = Object.fromEntries(keys.map((k) => [k, old({ accessToken: k, expiresAt: Date.now() + HOUR })]));
    /** The page starts anew: its settings are read from its storage and the keychain. */
    const restart = () => configurePrefsStorage({ storage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) } });
    ui().updateSettings(all);
    restart();
    expect(ui().settings.gdriveSignIn).toBeNull();
    ui().updateSettings({ ...all, rememberCredentials: true });
    await vi.waitFor(() => expect(box).toContain("gdriveSignIn"));
    restart();
    expect(ui().settings.gdriveSignIn).toBeNull(); // not in the page's own storage
    await vi.waitFor(() => expect(keys.map((k) => ui().settings[k])).toEqual(keys.map((k) => all[k])));
    ui().updateSettings({ rememberCredentials: false, ...Object.fromEntries(keys.map((k) => [k, null])) });
  });
});

describe("GitHub's repositories for a sign-in", () => {
  it("are those the app is installed on, over every page, newest first", async () => {
    const repo = (n: number) => ({ name: `r${n}`, full_name: `a/r${n}`, description: null, private: false, default_branch: "main", updated_at: `2026-12-${String(10 + (n % 15)).padStart(2, "0")}T00:00:00Z`, owner: { login: "a" } });
    const asked: string[] = [];
    const gh = new GitHubBackend({
      getToken: () => "ghu_1",
      fetch: async (u) => {
        const url = new URL(String(u));
        asked.push(url.pathname);
        if (url.pathname === "/user/installations") return json({ installations: [{ id: 7 }] });
        const page = Number(url.searchParams.get("page"));
        return json({ total_count: 130, repositories: Array.from({ length: page === 1 ? 100 : 30 }, (_, i) => repo((page - 1) * 100 + i)) });
      },
    });
    const repos = await gh.listUserRepos();
    expect(repos).toHaveLength(130);
    expect(repos[0]!.updatedAt >= repos.at(-1)!.updatedAt).toBe(true);
    expect(asked).toEqual(["/user/installations", "/user/installations/7/repositories", "/user/installations/7/repositories"]);
  });
});
