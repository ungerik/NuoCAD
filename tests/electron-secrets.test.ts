// The desktop edition's storage credentials in the main process (src/electron/secrets.ts): the GitHub, Dropbox, Google
// Drive, OneDrive and S3 credentials the page remembers are kept by the operating system's keychain, never as plain
// text on disk where there is one, and in a file only this account reads where there is none.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SecretBox } from "../src/electron/compute.js";
import { createStorageSecrets, MAX_SECRETS_BYTES } from "../src/electron/secrets.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-desktop-secrets-"));
  dirs.push(d);
  return d;
}

/** A stand-in for safeStorage: reversible, and never the plain text. */
const keychain: SecretBox = {
  available: async () => true,
  encrypt: async (t) => Buffer.from(`enc:${[...t].reverse().join("")}`),
  decrypt: async (b) => [...b.toString().slice(4)].reverse().join(""),
};
const noKeychain: SecretBox = { available: async () => false, encrypt: async () => Buffer.alloc(0), decrypt: async () => "" };

const CREDENTIALS = JSON.stringify({ githubToken: "github_pat_example", s3SecretAccessKey: "s3-secret-example" });
const file = (dir: string) => path.join(dir, "storage-secrets.json");

describe("the desktop edition's storage credentials", () => {
  it("keeps them encrypted by the keychain, reads them back, and forgets them", async () => {
    const dir = tmp();
    const secrets = createStorageSecrets({ userData: dir, box: keychain });
    expect(await secrets.load()).toBeNull();
    expect(await secrets.save(CREDENTIALS)).toEqual({ kept: true, encrypted: true });
    const onDisk = fs.readFileSync(file(dir), "utf8");
    expect(onDisk).not.toContain("github_pat_example");
    expect(onDisk).not.toContain("s3-secret-example");
    // A new start (a new store over the same folder) reads them back.
    expect(await createStorageSecrets({ userData: dir, box: keychain }).load()).toBe(CREDENTIALS);
    expect(await secrets.save(null)).toEqual({ kept: false, encrypted: false });
    expect(fs.existsSync(file(dir))).toBe(false);
    expect(await secrets.load()).toBeNull();
  });

  // Linux without a secret service: a file only this account reads, said so; once the keychain works, they move there.
  it("falls back to a file only this account reads, and moves into the keychain once it can", async () => {
    const dir = tmp();
    expect(await createStorageSecrets({ userData: dir, box: noKeychain }).save(CREDENTIALS)).toEqual({ kept: true, encrypted: false });
    expect(fs.statSync(file(dir)).mode & 0o777).toBe(0o600);
    expect(await createStorageSecrets({ userData: dir, box: keychain }).load()).toBe(CREDENTIALS);
    expect(JSON.parse(fs.readFileSync(file(dir), "utf8"))).toMatchObject({ encrypted: true });
    expect(fs.readFileSync(file(dir), "utf8")).not.toContain("github_pat_example");
  });

  it("refuses credentials past the size limit and keeps the ones kept before", async () => {
    const dir = tmp();
    const secrets = createStorageSecrets({ userData: dir, box: keychain });
    await secrets.save(CREDENTIALS);
    const state = await secrets.save("x".repeat(MAX_SECRETS_BYTES + 1));
    expect(state).toMatchObject({ kept: true, encrypted: false, problem: expect.stringContaining("too long") });
    expect(await secrets.load()).toBe(CREDENTIALS);
  });

  // Keeps and forgets run in the order asked: a slow encrypt never lands after the Forget that followed it.
  it("never writes a keep after the forget that followed it", async () => {
    const dir = tmp();
    let release!: () => void;
    const slow: SecretBox = { ...keychain, encrypt: async (t) => (await new Promise<void>((r) => (release = r)), keychain.encrypt(t)) };
    const secrets = createStorageSecrets({ userData: dir, box: slow });
    const kept = secrets.save(CREDENTIALS);
    const forgotten = secrets.save(null);
    await new Promise((r) => setTimeout(r, 5));
    release();
    expect(await kept).toEqual({ kept: true, encrypted: true });
    expect(await forgotten).toEqual({ kept: false, encrypted: false });
    expect(fs.existsSync(file(dir))).toBe(false);
  });

  it("reads nothing from a damaged file", async () => {
    const dir = tmp();
    fs.writeFileSync(file(dir), "{not json");
    expect(await createStorageSecrets({ userData: dir, box: keychain }).load()).toBeNull();
    fs.writeFileSync(file(dir), JSON.stringify({ encrypted: true, data: 5 }));
    expect(await createStorageSecrets({ userData: dir, box: keychain }).load()).toBeNull();
  });
});
