// The desktop edition's storage credentials (docs/plans/2026-12-21-file-storage.md, "Remember tokens"): the GitHub,
// Dropbox, Google Drive and OneDrive tokens and the S3 keys the page remembers, kept by the main process in the
// operating system's keychain (safeStorage), as the compute token is (compute.ts), never in the page's localStorage.
// The storage backends call those services from the page, so the page reads them back at start; on disk they are only
// ever encrypted, or, where the system has no keychain (Linux without a secret service), in a file only this account
// may read, which the page says.
//
// No Electron import: main.ts hands in the secret box, the tests a stand-in.

import fs from "node:fs";
import path from "node:path";
import { errorText } from "../util/error.js";
import type { SecretsRead, SecretsState } from "./api.js";
import { writeWhole, type SecretBox } from "./compute.js";

const SECRETS_FILE = "storage-secrets.json";
/** What could not be read when new credentials had to be kept, for a later start that can (SetAside). */
const UNREAD_FILE = "storage-secrets-unread.json";
/** The largest text the page may keep: a few tokens and keys, with room to spare. */
export const MAX_SECRETS_BYTES = 64 * 1024;

export interface StorageSecrets {
  /** The text kept, or null when none is; with a problem when there is one that could not be read now. */
  load(): Promise<SecretsRead>;
  /** Keeps `text` in place of what was kept; null forgets everything, also what could not be read. Answers where it is
   *  kept. */
  save(text: unknown): Promise<SecretsState>;
}

/** The credentials in a kept text, by name. */
function credentialsIn(text: string | null): Record<string, unknown> {
  try {
    const p: unknown = JSON.parse(text ?? "{}");
    return p !== null && typeof p === "object" ? (p as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** What the files hold: the credentials' text, encrypted by the keychain or not. */
interface Kept {
  readonly encrypted: boolean;
  readonly data: string;
}

/** A kept text set aside, and the services disconnected since: theirs don't come back. The file holds them oldest first. */
interface SetAside extends Kept {
  readonly without: readonly string[];
}

/** The service a credential is for: its token and its sign-in, or both keys of S3, stand for each other. */
const serviceOf = (name: string): string => name.replace(/(Token|SignIn|AccessKeyId|SecretAccessKey)$/, "");
const servicesIn = (text: string | null): Set<string> => new Set(Object.entries(credentialsIn(text)).flatMap(([k, v]) => (v ? [serviceOf(k)] : [])));

export function createStorageSecrets(o: { readonly userData: string; readonly box: SecretBox }): StorageSecrets {
  const file = path.join(o.userData, SECRETS_FILE);
  const unreadFile = path.join(o.userData, UNREAD_FILE);
  /** Asked once and only when something is to be read or kept: asking reads (or makes) the app's key in the keychain,
   *  which on macOS may ask for the password, so a start with nothing kept never asks. */
  let available: Promise<boolean> | null = null;
  const keychain = () => (available ??= o.box.available().catch(() => false));
  /** Keeping and forgetting run one at a time, in the order asked: a slow encrypt never lands after a Forget. */
  let ops: Promise<unknown> = Promise.resolve();
  /** The last read failed: the page doesn't know what the file holds, so new credentials go beside it. */
  let unread = false;
  /** The credentials the page has, as last read or asked to be kept; null: none, or not known. */
  let known: string | null = null;

  const setAside = (): readonly SetAside[] => {
    try {
      const p: unknown = JSON.parse(fs.readFileSync(unreadFile, "utf8"));
      if (Array.isArray(p)) return p as SetAside[];
    } catch {
      // None.
    }
    return [];
  };
  /** The services the page had and doesn't in `text`: disconnected in between. */
  const goneFrom = (text: string): string[] => {
    const now = servicesIn(text);
    return [...servicesIn(known)].filter((x) => !now.has(x));
  };
  /** Takes note in the texts set aside of the services disconnected by `text`, and with `also` sets the file aside too. */
  const keepAside = (text: string, also: boolean): void => {
    const old = setAside();
    const now = also && fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Kept) : null;
    const all = now && !old.some((k) => k.data === now.data) ? [...old, { ...now, without: [] }] : old;
    const gone = goneFrom(text);
    if (all.length > old.length || (all.length && gone.length)) writeWhole(unreadFile, JSON.stringify(all.map((k) => ({ ...k, without: [...new Set([...k.without, ...gone])] })) satisfies SetAside[]));
  };

  const write = async (text: string): Promise<boolean> => {
    const encrypted = await keychain();
    const data = encrypted ? (await o.box.encrypt(text)).toString("base64") : text;
    fs.mkdirSync(o.userData, { recursive: true });
    keepAside(text, unread);
    writeWhole(file, JSON.stringify({ encrypted, data } satisfies Kept));
    [unread, known] = [false, text];
    return encrypted;
  };

  /** `text` with the credentials set aside before, of the services it has none of, once they can be read. */
  const withUnread = async (text: string | null): Promise<string | null> => {
    const kept = setAside();
    if (kept.length === 0) return text;
    let all: Record<string, unknown> = Object.fromEntries(Object.entries(credentialsIn(text)).filter(([, v]) => v));
    const still: SetAside[] = [];
    for (const k of [...kept].reverse()) {
      try {
        const old = credentialsIn(k.encrypted ? await o.box.decrypt(Buffer.from(k.data, "base64")) : k.data);
        const has = servicesIn(JSON.stringify(all));
        all = { ...all, ...Object.fromEntries(Object.entries(old).filter(([name, v]) => v && !has.has(serviceOf(name)) && !k.without.includes(serviceOf(name)))) };
      } catch {
        still.unshift(k);
      }
    }
    if (still.length === kept.length) return text;
    const both = Object.keys(all).length ? JSON.stringify(all) : null;
    try {
      if (both) await write(both);
      if (still.length) writeWhole(unreadFile, JSON.stringify(still));
      else fs.rmSync(unreadFile, { force: true });
    } catch {
      // Tried again at the next start.
    }
    return both;
  };

  const read = async (): Promise<SecretsRead> => {
    unread = false;
    const failed = (e: unknown): SecretsRead => {
      unread = true;
      return { text: null, problem: `The remembered sign-ins could not be read from this computer (${errorText(e)}). They are still kept: restart NuoCAD to try again.` };
    };
    let raw: string;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "ENOENT" ? { text: await withUnread(null) } : failed(e);
    }
    let saved: { data?: unknown; encrypted?: unknown } | null;
    try {
      saved = JSON.parse(raw) as typeof saved;
    } catch {
      return { text: null }; // damaged: there is nothing to read back, now or later
    }
    if (typeof saved?.data !== "string") return { text: null };
    try {
      const text = saved.encrypted === true ? await o.box.decrypt(Buffer.from(saved.data, "base64")) : saved.data;
      known = text;
      // Kept in a plain file while the keychain could not encrypt it: now that it can, it moves there.
      const encrypted = saved.encrypted === true || ((await keychain()) && (await write(text).catch(() => false)));
      return { text: await withUnread(text), ...(encrypted ? {} : { encrypted: false as const }) };
    } catch (e) {
      return failed(e);
    }
  };

  return {
    load() {
      const op = ops.then(read);
      ops = op.catch(() => undefined);
      return op;
    },
    save(v) {
      const text = typeof v === "string" && v.length > 0 ? v : null;
      const op = ops.then(async (): Promise<SecretsState> => {
        if (text !== null && Buffer.byteLength(text) > MAX_SECRETS_BYTES) {
          return { kept: fs.existsSync(file), encrypted: false, problem: `The credentials are too long to keep (over ${MAX_SECRETS_BYTES / 1024} KiB): they last until the app quits.` };
        }
        try {
          if (text === null) {
            fs.rmSync(file, { force: true });
            fs.rmSync(unreadFile, { force: true });
            known = null;
            return { kept: false, encrypted: false };
          }
          if (servicesIn(text).size === 0) {
            // None left. The keychain isn't asked for that: it may ask the user for the password.
            // One that could not be read may have the service just disconnected: it is set aside without that.
            const aside = unread && goneFrom(text).length > 0;
            keepAside(text, aside);
            if (!unread || aside) fs.rmSync(file, { force: true });
            known = null;
            return { kept: false, encrypted: false };
          }
          return { kept: true, encrypted: await write(text) };
        } catch (e) {
          if (text === null) return { kept: true, encrypted: false, problem: `The remembered credentials could not be removed from this computer (${errorText(e)}).` };
          // What was kept before stays, or a full disk while one sign-in is renewed would end them all. A service the user
          // disconnected must not come back at the next start, though: the others' are set aside without it.
          if (goneFrom(text).length) {
            try {
              keepAside(text, true);
            } catch {
              fs.rmSync(unreadFile, { force: true });
            }
            fs.rmSync(file, { force: true });
          }
          known = text;
          return { kept: false, encrypted: false, problem: `The credentials could not be kept on this computer (${errorText(e)}): the new ones last until the app quits.` };
        }
      });
      ops = op.catch(() => undefined);
      return op;
    },
  };
}
