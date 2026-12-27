// Signing in to Dropbox, OneDrive, Google Drive and GitHub from the app (docs/plans/2026-12-21-file-storage.md, "Signing in"). In the browser
// edition the service's page opens in a small window and comes back to public/oauth-callback.html, which hands its answer
// to this page over a BroadcastChannel: the services cut a window's link to the page that opened it, a channel of the
// same origin they can't. In the desktop edition the main process does it (src/electron/cloudSignIn.ts), and
// only there can it be done for GitHub (signIn.ts).
//
// This file only gets tokens; storage.ts keeps them and asks for new ones when they end.

import type { SignInAnswer } from "../electron/api.js";
import { beginGooglePageSignIn, beginSignIn, BROWSER_REDIRECT_PATH, codeFromAnswer, redeemCode, refreshTokens, SIGN_IN_ORIGINS, SIGN_IN_PROVIDERS, tokensFromAnswer, type CloudTokens, type SignInProvider } from "../storage/signIn";
import { StorageError } from "../storage/types";
import { desktop } from "./desktop";

/** The channel public/oauth-callback.html answers on. */
export const SIGN_IN_CHANNEL = "nuocad-oauth";

/** Whether this page can sign in: the services send people back only to the addresses registered for NuoCAD, so an app
 *  that embeds it, or a dev server on another port, takes a pasted access token instead. */
export function canSignIn(provider: SignInProvider): boolean {
  const app = desktop();
  if (app) return provider === "gdrive" ? app.cloud?.googleDrive === true : Boolean(app.cloud);
  if (provider === "github") return false;
  const origin = (globalThis as { location?: { origin?: string } }).location?.origin;
  return origin !== undefined && SIGN_IN_ORIGINS.includes(origin);
}

function tokensOr(answer: SignInAnswer): CloudTokens {
  if (!answer.ok) throw new StorageError(answer.code, answer.message);
  return answer.tokens;
}

const cancelled = () => new StorageError("Cancelled", "The sign-in was cancelled.");
const pageFetch = (input: string | URL, init?: RequestInit) => fetch(input, init);

/** Signs in to a service and answers its tokens. Called from a click, or the browser blocks the window. For GitHub,
 *  `onCode` gets the code to type into its page (GITHUB_DEVICE_PAGE). */
export async function signInTo(provider: SignInProvider, signal: AbortSignal, onCode?: (userCode: string) => void): Promise<CloudTokens> {
  const cloud = desktop()?.cloud;
  if (cloud) {
    const stop = () => cloud.cancel();
    signal.addEventListener("abort", stop, { once: true });
    try {
      return tokensOr(await cloud.signIn(provider, onCode));
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }
  if (provider === "github") throw new StorageError("Unsupported", "Signing in to GitHub works in the desktop app only.");
  // Opened before anything is awaited, while the click still counts; it goes to the service once its address is made.
  const popup = window.open("about:blank", "nuocad-sign-in", "popup,width=560,height=720");
  if (!popup) throw new StorageError("Forbidden", `The browser blocked the ${SIGN_IN_PROVIDERS[provider].label} window. Allow pop-up windows for this site and try again.`);
  const channel = new BroadcastChannel(SIGN_IN_CHANNEL);
  try {
    const redirectUri = `${location.origin}${BROWSER_REDIRECT_PATH}`;
    const pending = provider === "gdrive" ? await beginGooglePageSignIn(redirectUri) : await beginSignIn(provider, redirectUri);
    /** The code of the answer, or for Google the tokens themselves. */
    const answered = await new Promise<string | CloudTokens>((resolve, reject) => {
      if (signal.aborted) return reject(cancelled());
      signal.addEventListener("abort", () => reject(cancelled()), { once: true });
      channel.onmessage = (e: MessageEvent<unknown>) => {
        const search = (e.data as { search?: unknown } | null)?.search;
        if (typeof search !== "string") return;
        try {
          const a = provider === "gdrive" ? tokensFromAnswer(pending, search) : codeFromAnswer(pending, search);
          if (a !== null) resolve(a); // null: another tab's sign-in
        } catch (err) {
          reject(err);
        }
      };
      popup.opener = null; // the service's page gets no hold on this one
      popup.location.href = pending.url;
    });
    const tokens = typeof answered === "string" ? await redeemCode(pending, answered, pageFetch) : answered;
    if (signal.aborted) throw cancelled();
    return tokens;
  } finally {
    channel.close();
    popup.close();
  }
}

/** New tokens for a sign-in whose access token ended. */
export async function renewSignIn(provider: SignInProvider, refreshToken: string): Promise<CloudTokens> {
  const cloud = desktop()?.cloud;
  return cloud ? tokensOr(await cloud.refresh(provider, refreshToken)) : refreshTokens(provider, refreshToken, pageFetch);
}
