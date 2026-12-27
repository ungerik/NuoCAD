// The desktop edition's sign-in to Dropbox, OneDrive, Google Drive and GitHub (docs/plans/2026-12-21-file-storage.md, "Signing in"): the
// service's page opens in the user's own browser, where they may be signed in already and can see whose page it is, and
// comes back to a listener on this computer that is open only while a sign-in waits. The main process trades the code for
// tokens and renews them, not the page: Microsoft gives tokens for a desktop app only to requests without a web origin.
// GitHub's sign-in needs no listener: its user types a code into GitHub's page, and the main process asks until they did.
//
// No Electron import: main.ts hands in the fetch and the browser, the tests stand-ins.

import http from "node:http";
import type { FetchLike } from "../storage/http.js";
import { awaitDeviceSignIn, beginDeviceSignIn, beginSignIn, codeFromAnswer, DESKTOP_REDIRECT_PATH, DESKTOP_REDIRECT_URI, DESKTOP_SIGN_IN_PORT, isSignInProvider, redeemCode, refreshTokens, SIGN_IN_PROVIDERS, type CloudTokens, type PendingSignIn, type SignInProvider } from "../storage/signIn.js";
import { StorageError } from "../storage/types.js";
import { errorText } from "../util/error.js";
import type { SignInAnswer } from "./api.js";

/** How long a sign-in waits for the browser. */
const WAIT_MS = 10 * 60_000;

export interface CloudSignIn {
  /** Signs in: opens the browser, waits for its answer. A second call ends the first. For GitHub, `onCode` gets the
   *  code the user types into GitHub's page, which the app opens when they have it. */
  signIn(provider: unknown, onCode?: (userCode: string) => void): Promise<SignInAnswer>;
  /** Ends the sign-in that waits, if one does. */
  cancel(): void;
  refresh(provider: unknown, refreshToken: unknown): Promise<SignInAnswer>;
}

const failed = (e: unknown): SignInAnswer => ({ ok: false, code: e instanceof StorageError ? e.code : "IO", message: errorText(e) });

/** The page the browser ends on: text only, nothing loaded. */
function page(title: string, text: string): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>NuoCAD</title><body style="font:16px/1.6 system-ui,sans-serif;max-width:32rem;margin:20vh auto;padding:0 1.25rem"><h1 style="font-size:1.4rem">${esc(title)}</h1><p>${esc(text)}</p></body></html>`;
}

function answer(res: http.ServerResponse, status: number, title: string, text: string): void {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    Connection: "close",
  });
  res.end(page(title, text));
}

/** Calls `then` once the browser has the page (or gave up on it): the listener closes after that. */
function whenSent(res: http.ServerResponse, then: () => void): void {
  if (res.destroyed) then();
  else res.once("close", then);
}

function listen(server: http.Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
}

/** `googleSecret`: the desktop app's client secret at Google, in a build that has one; without it Google Drive has no sign-in. */
export function createCloudSignIn(o: { readonly fetch: FetchLike; readonly openExternal: (url: string) => Promise<void>; readonly googleSecret?: string; readonly port?: number; readonly waitMs?: number; readonly pollMs?: number }): CloudSignIn {
  const secretFor = (provider: SignInProvider) => (provider === "gdrive" ? o.googleSecret : undefined);
  const offered = (provider: unknown): provider is SignInProvider => isSignInProvider(provider) && (provider !== "gdrive" || Boolean(o.googleSecret));
  const port = o.port ?? DESKTOP_SIGN_IN_PORT;
  /** The sign-in that waits, and its end: its listeners are closed by then, so the next one can take the same port. */
  let current: { readonly cancel: () => void; readonly ended: Promise<unknown> } | null = null;

  async function wait(pending: PendingSignIn, signal: AbortSignal): Promise<CloudTokens> {
    let settle!: { readonly resolve: (t: CloudTokens) => void; readonly reject: (e: unknown) => void };
    const done = new Promise<CloudTokens>((resolve, reject) => (settle = { resolve, reject }));
    done.catch(() => undefined); // it may fail while the listeners still open
    let taken = false;
    const onRequest = (req: http.IncomingMessage, res: http.ServerResponse) => {
      const url = new URL(req.url ?? "/", DESKTOP_REDIRECT_URI);
      if (req.method !== "GET" || url.pathname !== DESKTOP_REDIRECT_PATH) return answer(res, 404, "Not found", "NuoCAD waits here for a sign-in only.");
      let code: string | null;
      try {
        code = codeFromAnswer(pending, url.search);
      } catch (e) {
        whenSent(res, () => settle.reject(e));
        return answer(res, 200, "Not signed in", `${errorText(e)} You can close this page and return to NuoCAD.`);
      }
      // Not this sign-in's answer (an old tab reloaded, another program's request): the one that is may still come.
      if (code === null || taken) return answer(res, 400, "Not this sign-in", "This page belongs to a sign-in that has ended. Start again in NuoCAD.");
      taken = true;
      redeemCode(pending, code, o.fetch, Date.now(), secretFor(pending.provider)).then(
        (tokens) => {
          whenSent(res, () => settle.resolve(tokens));
          answer(res, 200, `NuoCAD is connected to ${SIGN_IN_PROVIDERS[pending.provider].label}`, "You can close this page and return to NuoCAD.");
        },
        (e: unknown) => {
          whenSent(res, () => settle.reject(e));
          answer(res, 200, "Not signed in", `${errorText(e)} You can close this page and return to NuoCAD.`);
        },
      );
    };
    const stop = () => settle.reject(new StorageError("Cancelled", "The sign-in was cancelled."));
    signal.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(() => settle.reject(new StorageError("Cancelled", "The sign-in was not finished in time. Try again.")), o.waitMs ?? WAIT_MS);
    // "localhost" is 127.0.0.1 or ::1, as the browser pleases: both, where the system has both.
    const servers = [http.createServer(onRequest), http.createServer(onRequest)];
    try {
      try {
        await listen(servers[0]!, port, "127.0.0.1");
        await listen(servers[1]!, port, "::1").catch((e: NodeJS.ErrnoException) => {
          if (e.code === "EADDRINUSE") throw e; // another program would get this sign-in's answer
        });
      } catch (e) {
        const inUse = (e as NodeJS.ErrnoException).code === "EADDRINUSE";
        throw new StorageError("IO", inUse ? `Another program uses port ${port} on this computer, which the sign-in comes back to. Close it and try again.` : `The sign-in could not listen on this computer: ${errorText(e)}`);
      }
      if (!signal.aborted) await o.openExternal(pending.url);
      else stop();
      return await done;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      await Promise.all(servers.map((s) => new Promise<void>((resolve) => (s.close(() => resolve()), s.closeAllConnections()))));
    }
  }

  async function waitForDevice(signal: AbortSignal, onCode: (userCode: string) => void): Promise<CloudTokens> {
    const stopped = new Promise<never>((_resolve, reject) => {
      const stop = () => reject(new StorageError("Cancelled", "The sign-in was cancelled."));
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop, { once: true });
    });
    stopped.catch(() => undefined);
    const device = await Promise.race([beginDeviceSignIn(o.fetch), stopped]);
    onCode(device.userCode);
    // A cancelled sign-in stops asking at its next turn: the sleep ends in the error.
    const sleep = (ms: number) => Promise.race([new Promise<void>((resolve) => setTimeout(resolve, o.pollMs ?? ms)), stopped]);
    return Promise.race([awaitDeviceSignIn(device, o.fetch, sleep), stopped]);
  }

  return {
    signIn(provider, onCode = () => undefined) {
      if (!offered(provider)) return Promise.resolve(failed(new StorageError("Unsupported", "this build has no sign-in for that service")));
      const before = current;
      before?.cancel();
      const abort = new AbortController();
      const run = async (): Promise<SignInAnswer> => {
        await before?.ended;
        try {
          return { ok: true, tokens: provider === "github" ? await waitForDevice(abort.signal, onCode) : await wait(await beginSignIn(provider, DESKTOP_REDIRECT_URI), abort.signal) };
        } catch (e) {
          return failed(e);
        }
      };
      const ended = run();
      current = { cancel: () => abort.abort(), ended };
      return ended;
    },
    cancel() {
      current?.cancel();
    },
    async refresh(provider, refreshToken) {
      if (!offered(provider) || typeof refreshToken !== "string" || !refreshToken || refreshToken.length > 16 * 1024) return failed(new StorageError("BadFormat", "unknown storage service or sign-in"));
      try {
        return { ok: true, tokens: await refreshTokens(provider, refreshToken, o.fetch, Date.now(), secretFor(provider)) };
      } catch (e) {
        return failed(e);
      }
    },
  };
}
