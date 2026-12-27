// Signing in to Dropbox, OneDrive, Google Drive and GitHub (docs/plans/2026-12-21-file-storage.md, "Signing in"): OAuth 2.0 for
// NuoCAD's own app at each service, without a server. The page (src/ui/cloudSignIn.ts) and the
// desktop edition's main process (src/electron/cloudSignIn.ts) share this file.
//
// - Dropbox and OneDrive: PKCE. Each edition opens the service's page in its own way and gets the answer back at its own
//   address; the rest is the same.
// - Google Drive: the same in the desktop edition, but Google wants the desktop app's client secret with each request for
//   tokens. Google does not count it as secret (every copy of the app holds it); the repository is public, so the builds
//   get it (vite.electron.config.ts) and it is not in the code. The web app can't have its client's secret, so a page asks
//   for the access token itself: Google sends it back in the address, it lasts an hour, and nothing renews it.
// - GitHub: the device flow, where the user types a code shown here into GitHub's page. The desktop edition only: GitHub's
//   token endpoint answers no web page (it sends no CORS headers).
//
// The client IDs are public, as every PKCE app's are: they are in the address of the sign-in page. They belong to
// NuoCAD at nuocad.com, its dev server and its desktop app, whose return addresses are registered at each service; an app
// that embeds NuoCAD registers its own, so this file is not part of the library's exports.

import { GDRIVE_SCOPE } from "./gdrive.js";
import { createPkcePair, safeFetch, type FetchLike } from "./http.js";
import { StorageError } from "./types.js";

/** The services whose page sends the browser back with the answer. */
export type RedirectProvider = "dropbox" | "onedrive" | "gdrive";
export type SignInProvider = RedirectProvider | "github";

interface ProviderFacts {
  readonly label: string;
  readonly clientId: string;
  readonly tokenUrl: string;
  /** Sent with each request for tokens. */
  readonly tokenParams: Readonly<Record<string, string>>;
}

/** Files in the app's own folder only, and a refresh token. */
const ONEDRIVE_SCOPE = "Files.ReadWrite.AppFolder offline_access";

export const SIGN_IN_PROVIDERS: Readonly<Record<SignInProvider, ProviderFacts>> = {
  dropbox: {
    label: "Dropbox",
    clientId: "c55mg837fd7kkg4",
    tokenUrl: "https://api.dropboxapi.com/oauth2/token",
    tokenParams: {},
  },
  onedrive: {
    label: "OneDrive",
    clientId: "f78d5e35-37e2-415f-ab40-830e70ee7f65",
    // "common": personal Microsoft accounts and work or school ones (Entra ID).
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    tokenParams: { scope: ONEDRIVE_SCOPE },
  },
  gdrive: {
    label: "Google Drive",
    clientId: "507501471954-mgtvuprt2o83p4lubvlviv3hep1t0eid.apps.googleusercontent.com",
    tokenUrl: "https://oauth2.googleapis.com/token",
    tokenParams: {},
  },
  // A GitHub App, not an OAuth App: it reaches only the repositories its user installed it on, and only their contents.
  github: {
    label: "GitHub",
    clientId: "Iv23ligAJrctYWFNw1P8",
    tokenUrl: "https://github.com/login/oauth/access_token",
    tokenParams: {},
  },
};

/** The browser edition's client at Google: a site is one of its own there, beside the desktop app's above. */
const GOOGLE_WEB_CLIENT_ID = "507501471954-lv5n0sh6994cr1itjb9k6oqov8mi9u7v.apps.googleusercontent.com";

/** The page a sign-in opens, and what is sent with its address beside what every service takes. */
const AUTHORIZE: Readonly<Record<RedirectProvider, { readonly url: string; readonly params: Readonly<Record<string, string>> }>> = {
  // No scope: Dropbox then asks for the ones the app is registered with.
  dropbox: { url: "https://www.dropbox.com/oauth2/authorize", params: { token_access_type: "offline" } },
  onedrive: {
    url: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    params: { scope: ONEDRIVE_SCOPE, response_mode: "query", prompt: "select_account" },
  },
  // "consent": Google gives a refresh token only when it asks for access, which it otherwise does once per account.
  gdrive: { url: "https://accounts.google.com/o/oauth2/v2/auth", params: { scope: GDRIVE_SCOPE, access_type: "offline", prompt: "consent" } },
};

/** Where the user types the code of a GitHub sign-in. */
export const GITHUB_DEVICE_PAGE = "https://github.com/login/device";
/** Where the user chooses the repositories the GitHub App may use. */
export const GITHUB_INSTALL_PAGE = "https://github.com/apps/nuocad/installations/new";

export function isSignInProvider(v: unknown): v is SignInProvider {
  return v === "dropbox" || v === "onedrive" || v === "gdrive" || v === "github";
}

/** What a sign-in gives: the access token, when it ends (ms since 1970), and the token that gets the next one. */
export interface CloudTokens {
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly expiresAt: number;
}

/** The longest token taken from a service or from storage: work accounts' are a few thousand characters. */
const MAX_TOKEN = 16 * 1024;
const isToken = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= MAX_TOKEN;

/** Tokens read back from storage, or null for anything else. */
export function cloudTokensOf(v: unknown): CloudTokens | null {
  if (typeof v !== "object" || v === null) return null;
  const t = v as Record<string, unknown>;
  if (!isToken(t["accessToken"]) || typeof t["expiresAt"] !== "number" || !Number.isFinite(t["expiresAt"])) return null;
  return { accessToken: t["accessToken"], expiresAt: t["expiresAt"], ...(isToken(t["refreshToken"]) ? { refreshToken: t["refreshToken"] } : {}) };
}

/** A sign-in under way: the page to open, and what its answer is checked against. The verifier never leaves the app. */
export interface PendingSignIn {
  readonly provider: RedirectProvider;
  readonly url: string;
  readonly state: string;
  readonly redirectUri: string;
  readonly codeVerifier: string;
}

export async function beginSignIn(provider: RedirectProvider, redirectUri: string): Promise<PendingSignIn> {
  const page = AUTHORIZE[provider];
  const { verifier, challenge } = await createPkcePair();
  const state = (await createPkcePair()).verifier; // 256 random bits, as the verifier is
  const qs = new URLSearchParams({
    client_id: SIGN_IN_PROVIDERS[provider].clientId,
    response_type: "code",
    redirect_uri: redirectUri,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...page.params,
  });
  return { provider, url: `${page.url}?${qs.toString()}`, state, redirectUri, codeVerifier: verifier };
}

/** A Google Drive sign-in in the browser edition, whose answer holds the access token (tokensFromAnswer), not a code. */
export async function beginGooglePageSignIn(redirectUri: string): Promise<PendingSignIn> {
  const state = (await createPkcePair()).verifier;
  const qs = new URLSearchParams({ client_id: GOOGLE_WEB_CLIENT_ID, response_type: "token", redirect_uri: redirectUri, state, scope: GDRIVE_SCOPE });
  return { provider: "gdrive", url: `${AUTHORIZE.gdrive.url}?${qs.toString()}`, state, redirectUri, codeVerifier: "" };
}

/** The code in the query the service sent the browser back with: null when the query answers another sign-in (its state
 *  is not this one's); throws when the service, or the person there, said no. */
export function codeFromAnswer(pending: PendingSignIn, search: string): string | null {
  return fromAnswer(pending, new URLSearchParams(search), "code");
}

/** The tokens in the answer to beginGooglePageSignIn, as codeFromAnswer has the code. */
export function tokensFromAnswer(pending: PendingSignIn, search: string, now = Date.now()): CloudTokens | null {
  const q = new URLSearchParams(search);
  const accessToken = fromAnswer(pending, q, "access_token");
  if (accessToken === null) return null;
  if (!isToken(accessToken)) throw new StorageError("BadFormat", `${SIGN_IN_PROVIDERS[pending.provider].label} sent a token NuoCAD can't use.`);
  return { accessToken, expiresAt: now + lifetime(q.get("expires_in")) };
}

function fromAnswer(pending: PendingSignIn, q: URLSearchParams, field: "code" | "access_token"): string | null {
  if (q.get("state") !== pending.state) return null;
  const { label } = SIGN_IN_PROVIDERS[pending.provider];
  const error = q.get("error");
  if (error === "access_denied") throw new StorageError("Cancelled", `NuoCAD was not given access to ${label}.`);
  const value = q.get(field);
  if (error || !value) {
    const why = (q.get("error_description") ?? error ?? (field === "code" ? "it sent no code" : "it sent no token")).slice(0, 300);
    throw new StorageError("Unauthorized", `${label} did not sign you in: ${why}`);
  }
  return value;
}

/** How long a token lasts (ms), from the seconds a service names; an hour where it names none. */
function lifetime(seconds: unknown): number {
  const s = Number(seconds);
  return Number.isFinite(s) && s > 0 ? s * 1000 : 3600_000;
}

/** Errors that say the credentials sent no longer hold; anything else (a 500, a 429) may pass. */
const ENDED = new Set(["invalid_grant", "interaction_required", "login_required", "consent_required", "bad_refresh_token"]);

/** Posts a form to one of a service's sign-in endpoints. GitHub answers errors with HTTP 200, and in JSON only if asked. */
async function post(url: string, form: Readonly<Record<string, string>>, fetchFn: FetchLike): Promise<{ readonly res: Response; readonly data: Record<string, unknown> }> {
  const res = await safeFetch(fetchFn, url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(form).toString(),
  });
  let data: Record<string, unknown> = {};
  try {
    data = ((await res.json()) ?? {}) as Record<string, unknown>;
  } catch {
    // No JSON: the status says what there is to say.
  }
  return { res, data };
}

function refused(provider: SignInProvider, res: Response, data: Record<string, unknown>): StorageError {
  const error = typeof data["error"] === "string" ? data["error"] : "";
  const why = typeof data["error_description"] === "string" ? data["error_description"].split(/\r?\n/)[0]!.slice(0, 300) : error || `HTTP ${res.status}`;
  return new StorageError(ENDED.has(error) ? "Unauthorized" : "Network", `${SIGN_IN_PROVIDERS[provider].label} did not sign you in: ${why}`);
}

async function requestTokens(provider: SignInProvider, grant: Readonly<Record<string, string>>, fetchFn: FetchLike, now: number): Promise<CloudTokens> {
  const p = SIGN_IN_PROVIDERS[provider];
  const { res, data } = await post(p.tokenUrl, { client_id: p.clientId, ...p.tokenParams, ...grant }, fetchFn);
  return tokensIn(provider, res, data, now);
}

function tokensIn(provider: SignInProvider, res: Response, data: Record<string, unknown>, now: number): CloudTokens {
  if (!res.ok || !isToken(data["access_token"])) throw refused(provider, res, data);
  return {
    accessToken: data["access_token"],
    // GitHub names no end for a token that has none (the app's setting "Expire user authorization tokens" off).
    expiresAt: provider === "github" && !(Number(data["expires_in"]) > 0) ? Number.MAX_SAFE_INTEGER : now + lifetime(data["expires_in"]),
    ...(isToken(data["refresh_token"]) ? { refreshToken: data["refresh_token"] } : {}),
  };
}

const withSecret = (clientSecret: string | undefined): Readonly<Record<string, string>> => (clientSecret ? { client_secret: clientSecret } : {});

/** Trades the code of a finished sign-in for tokens. `clientSecret`: the desktop app's at Google. */
export function redeemCode(pending: PendingSignIn, code: string, fetchFn: FetchLike, now = Date.now(), clientSecret?: string): Promise<CloudTokens> {
  return requestTokens(pending.provider, { grant_type: "authorization_code", code, redirect_uri: pending.redirectUri, code_verifier: pending.codeVerifier, ...withSecret(clientSecret) }, fetchFn, now);
}

/** New tokens for a refresh token. Microsoft sends a new refresh token with them, Dropbox and Google keep the one there is. A
 *  StorageError "Unauthorized" means the sign-in has ended; any other failure may pass. */
export async function refreshTokens(provider: SignInProvider, refreshToken: string, fetchFn: FetchLike, now = Date.now(), clientSecret?: string): Promise<CloudTokens> {
  return { refreshToken, ...(await requestTokens(provider, { grant_type: "refresh_token", refresh_token: refreshToken, ...withSecret(clientSecret) }, fetchFn, now)) };
}

/** A GitHub sign-in under way: the code the user types into GITHUB_DEVICE_PAGE, and the one that asks for its answer. */
export interface DeviceSignIn {
  readonly userCode: string;
  readonly deviceCode: string;
  readonly intervalMs: number;
  readonly expiresAt: number;
}

export async function beginDeviceSignIn(fetchFn: FetchLike, now = Date.now()): Promise<DeviceSignIn> {
  const { res, data } = await post("https://github.com/login/device/code", { client_id: SIGN_IN_PROVIDERS.github.clientId }, fetchFn);
  const userCode = data["user_code"], deviceCode = data["device_code"];
  if (!res.ok || !isToken(userCode) || !isToken(deviceCode)) throw refused("github", res, data);
  const seconds = (v: unknown, other: number) => (Number(v) > 0 ? Number(v) : other) * 1000;
  return { userCode, deviceCode, intervalMs: seconds(data["interval"], 5), expiresAt: now + seconds(data["expires_in"], 900) };
}

/** Asks GitHub, no faster than it allows, until the user typed the code, said no, or the code ended. */
export async function awaitDeviceSignIn(device: DeviceSignIn, fetchFn: FetchLike, sleep: (ms: number) => Promise<void>): Promise<CloudTokens> {
  const p = SIGN_IN_PROVIDERS.github;
  let interval = device.intervalMs;
  for (;;) {
    await sleep(interval);
    if (Date.now() >= device.expiresAt) throw new StorageError("Cancelled", "The code was not entered in time. Try again.");
    let answer: Awaited<ReturnType<typeof post>>;
    try {
      answer = await post(p.tokenUrl, { client_id: p.clientId, device_code: device.deviceCode, grant_type: "urn:ietf:params:oauth:grant-type:device_code" }, fetchFn);
    } catch (e) {
      if (e instanceof StorageError && e.code === "Network") continue; // the network may come back before the code ends
      throw e;
    }
    const error = answer.data["error"];
    if (error === "authorization_pending" || answer.res.status >= 500) continue;
    if (error === "slow_down") {
      interval = Math.max(interval + 5000, Number(answer.data["interval"]) * 1000 || 0);
      continue;
    }
    if (error === "access_denied") throw new StorageError("Cancelled", "NuoCAD was not given access to GitHub.");
    if (error === "expired_token") throw new StorageError("Cancelled", "The code was not entered in time. Try again.");
    return tokensIn("github", answer.res, answer.data, Date.now());
  }
}

/** Where the desktop edition's sign-in comes back to: registered at each service, so the port is fixed. */
export const DESKTOP_SIGN_IN_PORT = 47615;
export const DESKTOP_REDIRECT_PATH = "/oauth/callback";
export const DESKTOP_REDIRECT_URI = `http://localhost:${DESKTOP_SIGN_IN_PORT}${DESKTOP_REDIRECT_PATH}`;

/** The browser edition's: a page of the site itself (src/ui/public/oauth-callback.html), at the origins registered. */
export const BROWSER_REDIRECT_PATH = "/oauth-callback.html";
export const SIGN_IN_ORIGINS: readonly string[] = ["https://nuocad.com", "http://localhost:5173", "http://localhost:5174"];
