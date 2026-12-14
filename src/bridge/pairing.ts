// Pairing (design.md "Bridge security and browser gate"; docs/compute-bridge.md): the bridge prints a short-lived code in
// its terminal; the app sends it once to POST /v1/pair and gets a bearer token it keeps in its preferences. A code is
// single-use, lasts `ttlMs`, and is burnt after MAX_WRONG wrong tries; the next code is printed when one is asked for.
// The bridge keeps only each token's SHA-256 (in its state file when it has one), so a copy of that file pairs nobody.
// The state file is the source of truth: `nuocad-bridge --unpair` rewrites it from another process, so a running bridge
// reads it again whenever it changed before it checks a token or writes the file.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** No 0/O or 1/I: a code is read off a terminal and typed. */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const MAX_WRONG = 5;

export type PairRefusal = "no_code" | "expired" | "wrong";

export interface PairingOptions {
  readonly ttlMs: number;
  /** Where the code is shown (the terminal). */
  readonly print: (code: string, minutes: number) => void;
  readonly now?: () => number;
  readonly stateFile?: string | null;
  readonly random?: (n: number) => Uint8Array;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
/** What tells one version of the state file from the next (a write replaces the file: a new inode), "none" without one. */
function stamp(f: string): string {
  try {
    const s = fs.statSync(f);
    return `${s.ino}:${s.size}:${s.mtimeMs}`;
  } catch {
    return "none";
  }
}
/** A code as typed: upper case, without spaces or dashes. */
export const normalCode = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

export class Pairing {
  private current: { code: string; until: number; wrong: number } | null = null;
  private readonly tokens = new Set<string>();
  /** The stamp of the state file as this Pairing last read or wrote it. */
  private seen = "";
  private readonly now: () => number;
  private readonly random: (n: number) => Uint8Array;

  constructor(private readonly o: PairingOptions) {
    this.now = o.now ?? (() => Date.now());
    this.random = o.random ?? ((n) => new Uint8Array(randomBytes(n)));
    this.reload();
  }

  /** The code in force, a new one (printed) when there is none or it expired. */
  code(): string {
    if (!this.current || this.now() >= this.current.until) {
      const bytes = this.random(8);
      const code = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join("");
      this.current = { code, until: this.now() + this.o.ttlMs, wrong: 0 };
      this.o.print(`${code.slice(0, 4)}-${code.slice(4)}`, Math.round(this.o.ttlMs / 60_000));
    }
    return this.current.code;
  }

  /** A token for the right code (which is then used up), or why not. An expired or burnt code prints a fresh one. */
  pair(given: string): { token: string } | { refused: PairRefusal } {
    const c = this.current;
    if (!c) {
      this.code();
      return { refused: "no_code" };
    }
    if (this.now() >= c.until) {
      this.current = null;
      this.code();
      return { refused: "expired" };
    }
    const a = Buffer.from(normalCode(given)), b = Buffer.from(c.code);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      if (++c.wrong >= MAX_WRONG) {
        this.current = null;
        this.code();
      }
      return { refused: "wrong" };
    }
    this.current = null;
    const token = Buffer.from(this.random(32)).toString("base64url");
    // Another process may have unpaired since the last read: its file stands, with only this token added.
    this.reload();
    this.tokens.add(sha(token));
    try {
      this.writeState();
    } catch {
      // Not kept across a restart: the app pairs again then.
    }
    return { token };
  }

  /** Whether `token` was given by a pairing. */
  accepts(token: string | null): boolean {
    if (token === null || token.length < 16) return false;
    this.reload();
    return this.tokens.has(sha(token));
  }

  /** Forgets every pairing (`nuocad-bridge --unpair`; a running bridge reads the emptied file at its next request).
   *  Throws when the state file cannot be written: the pairings would stay. */
  unpairAll(): void {
    this.tokens.clear();
    this.writeState();
  }

  /** The tokens' hashes from the state file again, when it changed since this Pairing last read or wrote it. */
  private reload(): void {
    const f = this.o.stateFile;
    if (!f) return;
    const at = stamp(f);
    if (at === this.seen) return;
    const hashes = at === "none" ? [] : this.readState(f);
    // Unreadable or damaged just now (EMFILE, EIO, a hand edit): keep the pairings held and read it again next time,
    // so a passing failure never empties them (the next pairing would write that loss to disk).
    if (hashes === null) return;
    this.seen = at;
    this.tokens.clear();
    for (const h of hashes) this.tokens.add(h);
  }

  /** The hashes in the state file, null when it cannot be read or parsed. */
  private readState(f: string): string[] | null {
    try {
      const v = JSON.parse(fs.readFileSync(f, "utf8")) as { tokens?: unknown };
      return Array.isArray(v.tokens) ? v.tokens.filter((t): t is string => typeof t === "string" && /^[0-9a-f]{64}$/.test(t)) : [];
    } catch {
      return null;
    }
  }

  /** Throws when the file cannot be written. */
  private writeState(): void {
    const f = this.o.stateFile;
    if (!f) return;
    fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
    const tmp = `${f}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, `${JSON.stringify({ tokens: [...this.tokens] }, null, 1)}\n`, { mode: 0o600 });
      fs.renameSync(tmp, f);
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw e;
    }
    this.seen = stamp(f);
  }
}
