// The desktop edition's storage credentials (docs/plans/2026-12-21-file-storage.md, "Remember tokens"): the GitHub,
// Dropbox, Google Drive and OneDrive tokens and the S3 keys the page remembers, kept by the main process in the
// operating system's keychain (safeStorage), as the compute token is (compute.ts), never in the page's localStorage.
// The storage backends call those services from the page, so the page reads them back at start; on disk they are only
// ever encrypted, or, where the system has no keychain (Linux without a secret service), in a file only this account
// may read, which the page says.
//
// No Electron import: main.ts hands in the secret box, the tests a stand-in.

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { errorText } from "../util/error.js";
import { isRecord } from "../util/json.js";
import type { SecretsRead, SecretsState } from "./api.js";
import { writeWhole, type SecretBox } from "./compute.js";

const SECRETS_FILE = "storage-secrets.json";
/** What could not be read when new credentials had to be kept, for a later start that can (SetAside). */
const UNREAD_FILE = "storage-secrets-unread.json";
/** One of the two files above under another name: it could not even be opened when it was to be replaced. */
const UNOPENED_FILE = /^storage-secrets-unopened-[0-9a-f-]{36}\.json$/;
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

/** A kept text set aside, or the name of a file that could not be opened (UNOPENED_FILE), and the services disconnected
 *  since: theirs don't come back. The file holds them oldest first. */
type SetAside = (Kept | { readonly file: string }) & { readonly without: readonly string[] };

/** What a file of ours holds, null when there is none or it is damaged; throws when it can't be opened. */
function readJson(file: string): unknown {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** The texts set aside that a file holds: the list of them (UNREAD_FILE), or one text (SECRETS_FILE). */
const asideIn = (held: unknown): SetAside[] =>
  (Array.isArray(held) ? held : [held]).flatMap((k: unknown) => {
    if (!isRecord(k) || (typeof k["data"] !== "string" && !(typeof k["file"] === "string" && UNOPENED_FILE.test(k["file"])))) return [];
    return [{ ...k, without: Array.isArray(k["without"]) ? k["without"] : [] } as unknown as SetAside];
  });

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

  /** The services the page had and doesn't in `text`: disconnected in between. */
  const goneFrom = (text: string): string[] => {
    const now = servicesIn(text);
    return [...servicesIn(known)].filter((x) => !now.has(x));
  };
  /** Takes note in the texts set aside of the services disconnected by `text`, and with `also` sets the file aside too. One
   *  that can't be opened is renamed, which needs no reading: it would be lost under the file written in its place. `also`
   *  can be the file's texts themselves, once it is gone. */
  const keepAside = (text: string, also: boolean | readonly SetAside[], gone = goneFrom(text)): void => {
    const renamed: { from: string; to: string }[] = [];
    const heldBy = (from: string): SetAside[] => {
      try {
        return asideIn(readJson(from));
      } catch {
        const name = `storage-secrets-unopened-${randomUUID()}.json`;
        const to = path.join(o.userData, name);
        fs.renameSync(from, to);
        renamed.push({ from, to });
        return [{ file: name, without: [] }];
      }
    };
    try {
      // With nothing to note, the list stays as it is, opened or not.
      if (!also && gone.length === 0) return;
      const old = heldBy(unreadFile);
      const now = also === true ? heldBy(file) : also || [];
      const all = [...old, ...now.filter((k) => !old.some((x) => "data" in x && "data" in k && x.data === k.data))];
      if (all.length > old.length || (all.length && gone.length) || renamed.length) writeWhole(unreadFile, JSON.stringify(all.map((k) => ({ ...k, without: [...new Set([...k.without, ...gone])] })) satisfies SetAside[]));
    } catch (e) {
      // Without the list that names them, nothing would look for the renamed files again.
      for (const { from, to } of renamed) fs.renameSync(to, from);
      throw e;
    }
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

  /** The texts set aside, with those of the renamed files that can be opened by now in their files' places. */
  const setAside = (): { readonly kept: readonly SetAside[]; readonly opened: readonly string[] } => {
    const opened: string[] = [];
    const open = (all: readonly SetAside[]): SetAside[] =>
      all.flatMap((k) => {
        if (!("file" in k)) return [k];
        const at = path.join(o.userData, k.file);
        let held: unknown;
        try {
          held = readJson(at);
        } catch {
          return [k];
        }
        opened.push(at);
        return open(asideIn(held).map((x) => ({ ...x, without: [...x.without, ...k.without] })));
      });
    try {
      return { kept: open(asideIn(readJson(unreadFile))), opened };
    } catch {
      return { kept: [], opened }; // not to be opened now: it stays as it is
    }
  };

  /** `text` with the credentials set aside before, of the services it has none of, once they can be read. */
  const withUnread = async (text: string | null): Promise<string | null> => {
    const { kept, opened } = setAside();
    if (kept.length === 0 && opened.length === 0) return text;
    let all: Record<string, unknown> = Object.fromEntries(Object.entries(credentialsIn(text)).filter(([, v]) => v));
    const still: SetAside[] = [];
    for (const k of [...kept].reverse()) {
      try {
        if ("file" in k) throw new Error("not opened");
        const old = credentialsIn(k.encrypted ? await o.box.decrypt(Buffer.from(k.data, "base64")) : k.data);
        const has = servicesIn(JSON.stringify(all));
        all = { ...all, ...Object.fromEntries(Object.entries(old).filter(([name, v]) => v && !has.has(serviceOf(name)) && !k.without.includes(serviceOf(name)))) };
      } catch {
        still.unshift(k);
      }
    }
    if (still.length === kept.length && opened.length === 0) return text;
    const both = Object.keys(all).length ? JSON.stringify(all) : null;
    try {
      if (both) await write(both);
      if (still.length) writeWhole(unreadFile, JSON.stringify(still));
      else fs.rmSync(unreadFile, { force: true });
      for (const at of opened) fs.rmSync(at, { force: true });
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
            for (const name of fs.existsSync(o.userData) ? fs.readdirSync(o.userData) : []) if (UNOPENED_FILE.test(name)) fs.rmSync(path.join(o.userData, name), { force: true });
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
              // The file goes anyway, which makes room on a full disk to keep the others' in the list.
              let others: SetAside[] = [];
              try {
                others = asideIn(readJson(file));
              } catch {
                // It can't be opened.
              }
              fs.rmSync(file, { force: true });
              try {
                keepAside(text, others);
              } catch {
                try {
                  // The longer list may not fit where the one there does. What the file had is lost then, and an older
                  // account of the same service must not take its place.
                  keepAside(text, false, [...servicesIn(known)]);
                } catch {
                  fs.rmSync(unreadFile, { force: true });
                }
              }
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
