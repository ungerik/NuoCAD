// The desktop edition's app files (docs/plans/2026-12-20-electron-edition.md, step EL1): the built browser app
// (dist/app) served to the window under app://nuocad/, a privileged standard and secure scheme, so the page has an
// origin of its own (its storage persists in the app's user data, its module worker and WASM load as on https) and
// file:// is never the page's origin. Pure functions, no Electron: the main process hands them the request's URL and
// reads the file they name; the tests check them under Node.
//
// design.md "Local MCP in browser and Electron" (decided 2026-10-15): load only the packaged or trusted app content. A
// URL resolves to a file inside the app folder or to nothing: no `..`, no encoded separators, no other host.

import path from "node:path";
import { MAX_FILE_TEXT } from "../project/link.js";

export const APP_SCHEME = "app";
export const APP_HOST = "nuocad";
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;

/** The file under `root` that an app:// URL names, or null for a URL the app folder does not answer (another scheme or
 *  host, a path that leaves the folder, an encoded slash or NUL). A path ending in `/` is its index.html. */
export function appFile(root: string, url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== `${APP_SCHEME}:` || u.host !== APP_HOST) return null;
  // An encoded separator or NUL would let a segment smuggle a path past the check below.
  if (/%2f|%5c|%00/i.test(u.pathname)) return null;
  let rel: string;
  try {
    rel = decodeURIComponent(u.pathname);
  } catch {
    return null;
  }
  if (rel.endsWith("/")) rel += "index.html";
  const base = path.resolve(root);
  const file = path.resolve(base, `.${rel}`);
  return file.startsWith(base + path.sep) ? file : null;
}

const TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  // A demo's project file (the gallery fetches it): a zip.
  ".nuocad": "application/zip",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
};

/** The Content-Type a file is served under; unknown kinds as bytes. WASM must be application/wasm, or streaming
 *  compilation refuses it. */
export function contentType(file: string): string {
  return TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

/** Where the page may send a design the user saves to, or fetch one from, a storage service (src/storage/): GitHub,
 *  Dropbox, Google Drive, OneDrive (Graph, and the hosts it hands out for a file's content: personal accounts', then work
 *  and school ones') and the S3 services with hosts of their own. An S3 server at any other address is out of reach. */
export const STORAGE_HOSTS: readonly string[] = [
  "https://api.github.com",
  "https://api.dropboxapi.com",
  "https://content.dropboxapi.com",
  "https://www.googleapis.com",
  "https://graph.microsoft.com",
  "https://api.onedrive.com",
  "https://*.1drv.com",
  "https://*.microsoftpersonalcontent.com",
  "https://*.sharepoint.com",
  "https://*.amazonaws.com",
  "https://*.r2.cloudflarestorage.com",
  "https://*.backblazeb2.com",
  "https://*.digitaloceanspaces.com",
  "https://*.wasabisys.com",
];

/** The window's Content-Security-Policy, sent with the app's HTML. Scripts only from the app folder, and WASM compiled
 *  ('wasm-unsafe-eval', which OCCT and the sketch solver need); no frames, no plugins, no form posts. The page reaches the storage
 *  services by name (STORAGE_HOSTS) and no other web server: compute goes through the main process (EL3, compute.ts),
 *  and loopback neither: agents reach the window over IPC from the main process's own listener (EL6, agentServer.ts),
 *  not through nuocad-bridge. */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  // React writes style attributes, and the theme sets custom properties on the root element.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  `connect-src 'self' data: blob: ${STORAGE_HOSTS.join(" ")}`,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
].join("; ");

/** Whether a URL is the app's own page: app://nuocad/, or in development the dev server the main process was told to
 *  load (never in a packaged app). Navigation anywhere else is refused and https links open in the user's browser. */
export function isAppUrl(url: string, devOrigin: string | null): boolean {
  try {
    const u = new URL(url);
    // URL gives a non-special scheme's origin as "null": app:// is compared by scheme and host.
    if (u.protocol === `${APP_SCHEME}:` && u.host === APP_HOST) return true;
    return devOrigin !== null && u.origin === devOrigin;
  } catch {
    return false;
  }
}

/** Whether a navigation the window starts replaces its page with the app's own again (a reload): only then does the page
 *  lose its agent link and its readiness for given designs. A navigation off the app (a dropped file, a link) is
 *  cancelled by will-navigate after it started, and the page stays as it was. */
export function reloadsPage(d: { readonly isMainFrame: boolean; readonly isSameDocument: boolean; readonly url: string }, devOrigin: string | null): boolean {
  return d.isMainFrame && !d.isSameDocument && isAppUrl(d.url, devOrigin);
}

/** Whether a link the page opens may go to the user's browser: web pages and mail only, never a file or a program. */
export function opensOutside(url: string): boolean {
  try {
    const p = new URL(url).protocol;
    return p === "https:" || p === "http:" || p === "mailto:";
  } catch {
    return false;
  }
}

/** Chromium's licences, which the packaged app carries beside its own (scripts/electron-package.ts) and About links. */
export const CHROMIUM_LICENCES = "LICENSES.chromium.html";

/** Whether a link the page opens shows in a window of the app's own: a text file of the app (its licences.txt), or
 *  Chromium's licences page, shown without scripts and without the preload. */
export function opensInWindow(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === `${APP_SCHEME}:` && u.host === APP_HOST && (u.pathname.endsWith(".txt") || u.pathname === `/${CHROMIUM_LICENCES}`);
  } catch {
    return false;
  }
}

/** The nuocad:// design links among a start's arguments, or handed over by the system: each at most as long as a link
 *  the page reads. What they say is the page's to judge (src/project/link.ts). */
export function designLinks(args: readonly string[]): string[] {
  return args.filter((a) => /^nuocad:\/\//i.test(a) && a.length <= MAX_FILE_TEXT);
}

/** The designs a start names: the arguments that are `.nuocad` files (Windows and Linux open a file with the app by
 *  passing its path), resolved against the directory the start came from. Flags and anything else are left out. */
export function designPaths(args: readonly string[], cwd: string): string[] {
  return args.filter((a) => !a.startsWith("-") && !/^nuocad:\/\//i.test(a) && /\.nuocad$/i.test(a)).map((a) => path.resolve(cwd, a));
}

/** How the app starts again once a quit has ended, with `files` (app.relaunch): the same program, which on Linux is
 *  the AppImage file (`appImage`, which an update replaced), not the folder it was mounted at; the app's folder too
 *  when it runs unpackaged (`electron <folder>`); then the designs. */
export function relaunchOptions(o: { readonly platform: string; readonly appImage: string | undefined; readonly argv: readonly string[]; readonly packaged: boolean; readonly files: readonly string[] }): { execPath?: string; args: string[] } {
  const appImage = o.platform === "linux" ? o.appImage : undefined;
  return { ...(appImage ? { execPath: appImage } : {}), args: [...o.argv.slice(1, o.packaged ? 1 : 2), ...o.files] };
}
