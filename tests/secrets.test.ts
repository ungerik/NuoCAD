// No secret of a storage provider in the repository, which is public: neither in a tracked file nor in a new one that
// git would take (so a run before the commit finds it), nor one built into the web app. The client IDs of
// src/storage/signIn.ts are public. Google's desktop client secret comes from the environment or .env.local
// (vite.electron.config.ts), which git ignores.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { resolveConfig } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");
const git = (...args: string[]) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 2 ** 20 });

/** What the providers' secrets look like; Microsoft's client secrets have "8Q~" as their fourth to sixth character. */
const SECRETS: Readonly<Record<string, RegExp>> = {
  "Google client secret": /GOCSPX-[\w-]{20,}/,
  "Google access token": /ya29\.[\w-]{30,}/,
  "Google refresh token": /(?<![\w/])1\/\/0[\w-]{30,}/,
  "Google API key": /(?<![\w+/])AIza[\w-]{35}(?![\w+/])/,
  "GitHub token": /\bgh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{40,}/,
  "Dropbox token": /\bsl\.(?:u\.)?[\w-]{40,}/,
  "Microsoft client secret": /(?<![\w~.-])[\w~.-]{3}8Q~[\w~.-]{31,34}/,
  "Amazon access key": /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  "private key": /-----BEGIN [A-Z ]{0,20}PRIVATE KEY-----/,
};

/** The kinds of secret in a text: never the secret itself, which a failing run in CI would print for everyone. */
const secretsIn = (text: string) => Object.entries(SECRETS).filter(([, r]) => r.test(text)).map(([kind]) => kind);

describe("storage providers' secrets", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("are in no file of the repository", () => {
    const files = git("ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0").filter(Boolean);
    expect(files.length).toBeGreaterThan(500);
    const found: string[] = [];
    for (const f of files) {
      const p = path.join(ROOT, f);
      if (!fs.existsSync(p) || !fs.lstatSync(p).isFile()) continue; // deleted and not committed yet, or a link
      for (const kind of secretsIn(fs.readFileSync(p, "latin1"))) found.push(`${f}: ${kind}`);
    }
    expect(found, "take the secret out before committing; one already pushed is replaced at its provider").toEqual([]);
  });

  it("are known by their looks", () => {
    // Put together here, so this file holds none.
    const x = (n: number) => "a1B2c3D4e5".repeat(8).slice(0, n);
    const like = { "Google client secret": `GOCSPX-${x(28)}`, "Google access token": `ya29.${x(60)}`, "Google refresh token": `1//0${x(60)}`, "Google API key": `AIza${x(35)}`, "GitHub token": `ghu_${x(36)}`, "Dropbox token": `sl.u.${x(70)}`, "Microsoft client secret": `Ab~8Q~${x(34)}`, "Amazon access key": `AKIA${"A1B2C3D4E5F6G7H8"}`, "private key": `-----BEGIN ${"RSA "}PRIVATE KEY-----` };
    expect(Object.keys(like)).toEqual(Object.keys(SECRETS));
    for (const [kind, text] of Object.entries(like)) expect(secretsIn(`const s = "${text}";`), kind).toEqual([kind]);
    expect(secretsIn(fs.readFileSync(path.join(ROOT, "src/storage/signIn.ts"), "utf8"))).toEqual([]);
  });

  it("stay on this computer in .env.local, and reach the desktop app's main process only", async () => {
    expect(git("check-ignore", ".env.local", ".env.production.local").trim().split("\n")).toHaveLength(2);
    vi.stubEnv("NUOCAD_GOOGLE_DESKTOP_SECRET", "the-secret");
    const defined = async (configFile: string, mode: string) => {
      const c = await resolveConfig({ root: ROOT, configFile, mode, logLevel: "silent" }, "build");
      return JSON.stringify([c.define, c.env]);
    };
    expect(await defined("vite.electron.config.ts", "production")).toContain("the-secret");
    const preload = await defined("vite.electron.config.ts", "preload");
    expect(preload).toContain('"__GOOGLE_DRIVE_SIGN_IN__":"true"');
    expect(preload).not.toContain("the-secret");
    for (const page of ["vite.config.ts", "vite.lib.config.ts"]) expect(await defined(page, "production"), page).not.toContain("the-secret");
  });
});
