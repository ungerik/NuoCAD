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
/** The largest text the page may keep: a few tokens and keys, with room to spare. */
export const MAX_SECRETS_BYTES = 64 * 1024;

export interface StorageSecrets {
  /** The text kept, or null when none is; with a problem when there is one that could not be read now. */
  load(): Promise<SecretsRead>;
  /** Keeps `text`, or with null forgets what was kept; answers where it is kept. */
  save(text: unknown): Promise<SecretsState>;
}

export function createStorageSecrets(o: { readonly userData: string; readonly box: SecretBox }): StorageSecrets {
  const file = path.join(o.userData, SECRETS_FILE);
  /** Asked once and only when something is to be read or kept: asking reads (or makes) the app's key in the keychain,
   *  which on macOS may ask for the password, so a start with nothing kept never asks. */
  let available: Promise<boolean> | null = null;
  const keychain = () => (available ??= o.box.available().catch(() => false));
  /** Keeping and forgetting run one at a time, in the order asked: a slow encrypt never lands after a Forget. */
  let ops: Promise<unknown> = Promise.resolve();
  /** The last read failed: the page doesn't know what the file holds, so a keep that fails too leaves it alone. */
  let unread = false;

  const write = async (text: string): Promise<boolean> => {
    const encrypted = await keychain();
    const data = encrypted ? (await o.box.encrypt(text)).toString("base64") : text;
    fs.mkdirSync(o.userData, { recursive: true });
    writeWhole(file, JSON.stringify({ encrypted, data }));
    return encrypted;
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
      return (e as NodeJS.ErrnoException).code === "ENOENT" ? { text: null } : failed(e);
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
      // Kept in a plain file while the keychain could not encrypt it: now that it can, it moves there.
      if (saved.encrypted !== true && (await keychain())) await write(text).catch(() => undefined);
      return { text };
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
            return { kept: false, encrypted: false };
          }
          const encrypted = await write(text);
          unread = false;
          return { kept: true, encrypted };
        } catch (e) {
          if (text === null) return { kept: true, encrypted: false, problem: `The remembered credentials could not be removed from this computer (${errorText(e)}).` };
          // What was kept before must not come back at the next start in their place, unless the page never saw it.
          try {
            if (!unread) fs.rmSync(file, { force: true });
          } catch {
            // Left as it was: the next start reads the credentials kept before.
          }
          return { kept: false, encrypted: false, problem: `The credentials could not be kept on this computer (${errorText(e)}): they last until the app quits.` };
        }
      });
      ops = op.catch(() => undefined);
      return op;
    },
  };
}
