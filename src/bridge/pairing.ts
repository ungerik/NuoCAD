// Pairing (design.md "Bridge security and browser gate"; docs/compute-bridge.md): the bridge prints a short-lived code in
// its terminal; the app sends it once to POST /v1/pair and gets a bearer token it keeps in its preferences. A code is
// single-use, lasts `ttlMs`, and is burnt after MAX_WRONG wrong tries; the next code is printed when one is asked for.
// The bridge keeps only each token's SHA-256 (in its state file when it has one), so a copy of that file pairs nobody.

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
/** A code as typed: upper case, without spaces or dashes. */
export const normalCode = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

export class Pairing {
  private current: { code: string; until: number; wrong: number } | null = null;
  private readonly tokens = new Set<string>();
  private readonly now: () => number;
  private readonly random: (n: number) => Uint8Array;

  constructor(private readonly o: PairingOptions) {
    this.now = o.now ?? (() => Date.now());
    this.random = o.random ?? ((n) => new Uint8Array(randomBytes(n)));
    for (const h of this.readState()) this.tokens.add(h);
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
    this.tokens.add(sha(token));
    this.writeState();
    return { token };
  }

  /** Whether `token` was given by a pairing. */
  accepts(token: string | null): boolean {
    return token !== null && token.length >= 16 && this.tokens.has(sha(token));
  }

  /** Forgets every pairing (`nuocad-bridge --unpair`). */
  unpairAll(): void {
    this.tokens.clear();
    this.writeState();
  }

  private readState(): string[] {
    const f = this.o.stateFile;
    if (!f) return [];
    try {
      const v = JSON.parse(fs.readFileSync(f, "utf8")) as { tokens?: unknown };
      return Array.isArray(v.tokens) ? v.tokens.filter((t): t is string => typeof t === "string" && /^[0-9a-f]{64}$/.test(t)) : [];
    } catch {
      return [];
    }
  }

  private writeState(): void {
    const f = this.o.stateFile;
    if (!f) return;
    try {
      fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
      const tmp = `${f}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify({ tokens: [...this.tokens] }, null, 1)}\n`, { mode: 0o600 });
      fs.renameSync(tmp, f);
    } catch {
      // Not kept across a restart: the app pairs again then.
    }
  }
}
