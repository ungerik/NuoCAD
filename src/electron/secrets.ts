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

/** The kept texts that could not be read, the oldest first, and the services disconnected since: theirs don't come back. */
interface SetAside {
  readonly kept: readonly Kept[];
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
  /** The text the file holds, as last read or written; null: none, or not known. */
  let known: string | null = null;

  const setAside = (): SetAside => {
    try {
      const p = JSON.parse(fs.readFileSync(unreadFile, "utf8")) as SetAside;
      if (Array.isArray(p.kept) && Array.isArray(p.without)) return p;
    } catch {
      // None.
    }
    return { kept: [], without: [] };
  };
  /** The services `known` has and `text` doesn't: disconnected in between. */
  const goneFrom = (text: string): string[] => {
    const now = servicesIn(text);
    return [...servicesIn(known)].filter((x) => !now.has(x));
  };
  /** Sets the file aside when it could not be read, ahead of writing `text` in its place. */
  const keepUnread = (text: string): void => {
    const old = setAside();
    const more: Kept[] = [];
    if (unread && fs.existsSync(file)) {
      const now = JSON.parse(fs.readFileSync(file, "utf8")) as Kept;
      if (!old.kept.some((k) => k.data === now.data)) more.push(now);
    }
    const gone = goneFrom(text).filter((x) => !old.without.includes(x));
    if (more.length || (old.kept.length && gone.length)) writeWhole(unreadFile, JSON.stringify({ kept: [...old.kept, ...more], without: [...old.without, ...gone] } satisfies SetAside));
  };

  const write = async (text: string): Promise<boolean> => {
    const encrypted = await keychain();
    const data = encrypted ? (await o.box.encrypt(text)).toString("base64") : text;
    fs.mkdirSync(o.userData, { recursive: true });
    keepUnread(text);
    writeWhole(file, JSON.stringify({ encrypted, data } satisfies Kept));
    [unread, known] = [false, text];
    return encrypted;
  };

  /** `text` with the credentials set aside before, of the services it has none of, once they can be read. */
  const withUnread = async (text: string | null): Promise<string | null> => {
    const { kept, without } = setAside();
    if (kept.length === 0) return text;
    let all: Record<string, unknown> = Object.fromEntries(Object.entries(credentialsIn(text)).filter(([, v]) => v));
    const still: Kept[] = [];
    for (const k of [...kept].reverse()) {
      try {
        const old = credentialsIn(k.encrypted ? await o.box.decrypt(Buffer.from(k.data, "base64")) : k.data);
        const has = servicesIn(JSON.stringify(all));
        all = { ...all, ...Object.fromEntries(Object.entries(old).filter(([name, v]) => v && !has.has(serviceOf(name)) && !without.includes(serviceOf(name)))) };
      } catch {
        still.unshift(k);
      }
    }
    if (still.length === kept.length) return text;
    const both = Object.keys(all).length ? JSON.stringify(all) : null;
    try {
      if (both) await write(both);
      if (still.length) writeWhole(unreadFile, JSON.stringify({ kept: still, without } satisfies SetAside));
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
            if (fs.existsSync(unreadFile)) keepUnread(text);
            if (!unread) fs.rmSync(file, { force: true });
            known = null;
            return { kept: false, encrypted: false };
          }
          return { kept: true, encrypted: await write(text) };
        } catch (e) {
          if (text === null) return { kept: true, encrypted: false, problem: `The remembered credentials could not be removed from this computer (${errorText(e)}).` };
          // What was kept before stays, or a full disk while one sign-in is renewed would end them all. Unless one of them
          // is gone now: a service the user disconnected must not come back at the next start.
          try {
            if (!unread && goneFrom(text).length) fs.rmSync(file, { force: true });
          } catch {
            // Left as it was: the next start reads the credentials kept before.
          }
          return { kept: false, encrypted: false, problem: `The credentials could not be kept on this computer (${errorText(e)}): the new ones last until the app quits.` };
        }
      });
      ops = op.catch(() => undefined);
      return op;
    },
  };
}
