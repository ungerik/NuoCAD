// The desktop edition's storage credentials in the main process (src/electron/secrets.ts): the GitHub, Dropbox, Google
// Drive, OneDrive and S3 credentials the page remembers are kept by the operating system's keychain, never as plain
// text on disk where there is one, and in a file only this account reads where there is none.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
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
    expect(await secrets.load()).toEqual({ text: null });
    expect(await secrets.save(CREDENTIALS)).toEqual({ kept: true, encrypted: true });
    const onDisk = fs.readFileSync(file(dir), "utf8");
    expect(onDisk).not.toContain("github_pat_example");
    expect(onDisk).not.toContain("s3-secret-example");
    // A new start (a new store over the same folder) reads them back.
    expect(await createStorageSecrets({ userData: dir, box: keychain }).load()).toEqual({ text: CREDENTIALS });
    expect(await secrets.save(null)).toEqual({ kept: false, encrypted: false });
    expect(fs.existsSync(file(dir))).toBe(false);
    expect(await secrets.load()).toEqual({ text: null });
  });

  // Linux without a secret service: a file only this account reads, said so; once the keychain works, they move there.
  it("falls back to a file only this account reads, and moves into the keychain once it can", async () => {
    const dir = tmp();
    expect(await createStorageSecrets({ userData: dir, box: noKeychain }).save(CREDENTIALS)).toEqual({ kept: true, encrypted: false });
    expect(fs.statSync(file(dir)).mode & 0o777).toBe(0o600);
    expect(await createStorageSecrets({ userData: dir, box: keychain }).load()).toEqual({ text: CREDENTIALS });
    expect(JSON.parse(fs.readFileSync(file(dir), "utf8"))).toMatchObject({ encrypted: true });
    expect(fs.readFileSync(file(dir), "utf8")).not.toContain("github_pat_example");
  });

  it("refuses credentials past the size limit and keeps the ones kept before", async () => {
    const dir = tmp();
    const secrets = createStorageSecrets({ userData: dir, box: keychain });
    await secrets.save(CREDENTIALS);
    const state = await secrets.save("x".repeat(MAX_SECRETS_BYTES + 1));
    expect(state).toMatchObject({ kept: true, encrypted: false, problem: expect.stringContaining("too long") });
    expect(await secrets.load()).toEqual({ text: CREDENTIALS });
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

  // macOS asks again after a new build, and a person may say no: the sign-ins come back once the keychain answers.
  it("keeps what the keychain refused to read, also when it then refuses to keep anything", async () => {
    const dir = tmp();
    await createStorageSecrets({ userData: dir, box: keychain }).save(CREDENTIALS);
    const no = async () => { throw new Error("User denied access"); };
    const refusing = createStorageSecrets({ userData: dir, box: { ...keychain, encrypt: no, decrypt: no } });
    expect(await refusing.load()).toEqual({ text: null, problem: "The remembered sign-ins could not be read from this computer (User denied access). They are still kept: restart NuoCAD to try again." });
    expect(await refusing.save(JSON.stringify({ dropboxToken: "new" }))).toMatchObject({ kept: false, problem: expect.stringContaining("could not be kept") });
    expect(await createStorageSecrets({ userData: dir, box: keychain }).load()).toEqual({ text: CREDENTIALS });
    // Forgetting them is still possible.
    expect(await refusing.save(null)).toEqual({ kept: false, encrypted: false });
    expect(fs.existsSync(file(dir))).toBe(false);
  });

  it("keeps new credentials beside those it could not read, and has both once it can", async () => {
    const dir = tmp();
    await createStorageSecrets({ userData: dir, box: keychain }).save(CREDENTIALS);
    const locked = createStorageSecrets({ userData: dir, box: { ...keychain, decrypt: async () => { throw new Error("locked"); } } });
    expect(await locked.load()).toMatchObject({ text: null, problem: expect.any(String) });
    expect(await locked.save(JSON.stringify({ dropboxToken: "new", githubToken: "newer" }))).toMatchObject({ kept: true });
    expect(await locked.save(JSON.stringify({ dropboxToken: "newest", githubToken: "newer" }))).toMatchObject({ kept: true }); // sets nothing aside again
    const later = createStorageSecrets({ userData: dir, box: keychain });
    expect(JSON.parse((await later.load()).text!)).toEqual({ dropboxToken: "newest", githubToken: "newer", s3SecretAccessKey: "s3-secret-example" });
    expect(fs.readdirSync(dir)).toEqual(["storage-secrets.json"]);
    // A Forget takes those set aside too.
    await locked.load();
    await locked.save(JSON.stringify({ onedriveToken: "x" }));
    expect(fs.readdirSync(dir)).toHaveLength(2);
    await locked.save(null);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("brings back, after several starts that could not read, all but the services disconnected since", async () => {
    const dir = tmp();
    const locked = () => createStorageSecrets({ userData: dir, box: { ...keychain, decrypt: async () => { throw new Error("locked"); } } });
    await createStorageSecrets({ userData: dir, box: keychain }).save(JSON.stringify({ gdriveSignIn: { accessToken: "g" }, githubToken: "old", s3AccessKeyId: "id", s3SecretAccessKey: "key" }));
    const first = locked();
    await first.load();
    await first.save(JSON.stringify({ dropboxToken: "d", githubSignIn: { accessToken: "new" } }));
    const second = locked();
    await second.load();
    await second.save(JSON.stringify({ onedriveToken: "o", githubSignIn: { accessToken: "newer" } }));
    await second.save(JSON.stringify({ onedriveToken: "o", githubToken: "" })); // disconnected from GitHub
    await second.save("{}"); // and from OneDrive: none left
    const { text } = await createStorageSecrets({ userData: dir, box: keychain }).load();
    expect(JSON.parse(text!)).toEqual({ gdriveSignIn: { accessToken: "g" }, dropboxToken: "d", s3AccessKeyId: "id", s3SecretAccessKey: "key" });
  });

  it("brings back a service connected again, but not what it had before it was disconnected", async () => {
    const dir = tmp();
    let [locked, refuses] = [true, false];
    const box: SecretBox = {
      available: async () => true,
      encrypt: async (t) => { if (refuses) throw new Error("no"); return keychain.encrypt(t); },
      decrypt: async (b) => { if (locked) throw new Error("locked"); return keychain.decrypt(b); },
    };
    const start = async () => { const s = createStorageSecrets({ userData: dir, box }); await s.load(); return s; };
    await createStorageSecrets({ userData: dir, box: keychain }).save(JSON.stringify({ githubToken: "old", gdriveToken: "g" }));
    const first = await start();
    await first.save(JSON.stringify({ githubToken: "second", dropboxToken: "d" }));
    // Disconnected while the keychain takes nothing: neither the old account nor a loss of the others.
    refuses = true;
    await first.save(JSON.stringify({ dropboxToken: "d" }));
    refuses = false;
    locked = false;
    expect(JSON.parse((await (await start()).load()).text!)).toEqual({ dropboxToken: "d", gdriveToken: "g" });
    // Connected again, and that file can't be read at a later start either.
    locked = true;
    const second = await start();
    await second.save(JSON.stringify({ githubToken: "x" }));
    await second.save(JSON.stringify({ dropboxToken: "e" }));
    await second.save(JSON.stringify({ dropboxToken: "e", githubToken: "again" }));
    await (await start()).save(JSON.stringify({ onedriveToken: "o" }));
    locked = false;
    expect(JSON.parse((await (await start()).load()).text!)).toEqual({ onedriveToken: "o", dropboxToken: "e", githubToken: "again", gdriveToken: "g" });
  });

  it("does not bring back a service disconnected while nothing could be read or written", async () => {
    const dir = tmp();
    await createStorageSecrets({ userData: dir, box: keychain }).save(JSON.stringify({ dropboxToken: "old", githubToken: "g" }));
    const no = async () => { throw new Error("no"); };
    const refusing = createStorageSecrets({ userData: dir, box: { ...keychain, encrypt: no, decrypt: no } });
    await refusing.load();
    await refusing.save(JSON.stringify({ dropboxToken: "new" }));
    await refusing.save("{}");
    expect(JSON.parse((await createStorageSecrets({ userData: dir, box: keychain }).load()).text!)).toEqual({ githubToken: "g" });
  });

  // The page reads at the start, and a service connected and disconnected after that must not end the other sign-ins.
  // Root opens every file, so there is nothing to test for it.
  it.skipIf(process.getuid?.() === 0 || process.platform === "win32")("keeps a file it can't even open, and has its sign-ins back once it can", async () => {
    const dir = tmp();
    const start = async () => { const s = createStorageSecrets({ userData: dir, box: keychain }); return { s, read: await s.load() }; };
    const setMode = (mode: number, which: RegExp) => { for (const f of fs.readdirSync(dir)) if (which.test(f)) fs.chmodSync(path.join(dir, f), mode); };
    await createStorageSecrets({ userData: dir, box: keychain }).save(JSON.stringify({ githubToken: "g", dropboxToken: "old", gdriveToken: "d" }));
    setMode(0, /./);
    const first = await start();
    expect(first.read).toMatchObject({ text: null, problem: expect.stringContaining("could not be read") });
    expect(await first.s.save(JSON.stringify({ dropboxToken: "new" }))).toEqual({ kept: true, encrypted: true });
    await first.s.save("{}"); // disconnected from Dropbox: its old sign-in must not come back
    // Still closed at the next start: what is connected there works, and joins the others later.
    const second = await start();
    expect(second.read).toEqual({ text: null });
    await second.s.save(JSON.stringify({ onedriveToken: "o" }));
    // The list of what was set aside can't be opened either, nor the new file.
    setMode(0, /./);
    const third = await start();
    await third.s.save(JSON.stringify({ s3AccessKeyId: "id" }));
    await third.s.save("{}");
    setMode(0o600, /./);
    expect(JSON.parse((await start()).read.text!)).toEqual({ githubToken: "g", gdriveToken: "d", onedriveToken: "o" });
    expect(fs.readdirSync(dir)).toEqual(["storage-secrets.json"]);
  });

  it.skipIf(process.getuid?.() === 0 || process.platform === "win32")("forgets the files it could not open too", async () => {
    const dir = tmp();
    await createStorageSecrets({ userData: dir, box: keychain }).save(CREDENTIALS);
    fs.chmodSync(file(dir), 0);
    const secrets = createStorageSecrets({ userData: dir, box: keychain });
    await secrets.load();
    await secrets.save(JSON.stringify({ dropboxToken: "new" }));
    expect(fs.readdirSync(dir)).toHaveLength(3);
    expect(await secrets.save(null)).toEqual({ kept: false, encrypted: false });
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("never asks the keychain for having nothing to keep", async () => {
    const dir = tmp();
    let asked = 0;
    const secrets = createStorageSecrets({ userData: dir, box: { ...keychain, available: async () => (asked++, true) } });
    expect([await secrets.load(), await secrets.save("{}"), asked]).toEqual([{ text: null }, { kept: false, encrypted: false }, 0]);
  });

  // A full disk, or a keychain that refuses, while one sign-in is renewed. But a service the user disconnected must not
  // come back at the next start.
  it("keeps the old credentials when new ones can't be written, unless one was removed", async () => {
    const dir = tmp();
    let full = false;
    const secrets = createStorageSecrets({ userData: dir, box: { ...keychain, encrypt: async (t) => { if (full) throw new Error("ENOSPC"); return keychain.encrypt(t); } } });
    await secrets.save(CREDENTIALS);
    full = true;
    expect(await secrets.save(JSON.stringify({ ...JSON.parse(CREDENTIALS), githubToken: "renewed" }))).toMatchObject({ problem: expect.stringContaining("ENOSPC") });
    expect((await secrets.load()).text).toBe(CREDENTIALS);
    await secrets.save(JSON.stringify({ githubToken: "github_pat_example" }));
    expect(fs.existsSync(file(dir))).toBe(false);
  });

  // The list names the file that was renamed: without it nothing would look for its sign-ins again.
  it.skipIf(process.getuid?.() === 0 || process.platform === "win32")("still finds a file it could not open after a service was disconnected on a full disk", async () => {
    const dir = tmp();
    await createStorageSecrets({ userData: dir, box: keychain }).save(JSON.stringify({ githubToken: "g", dropboxToken: "old" }));
    fs.chmodSync(file(dir), 0);
    const secrets = createStorageSecrets({ userData: dir, box: keychain });
    await secrets.load();
    await secrets.save(JSON.stringify({ dropboxToken: "new", onedriveToken: "o" }));
    // Full until the file of the sign-ins, which goes anyway, makes room.
    const write = fs.writeFileSync;
    const full = vi.spyOn(fs, "writeFileSync").mockImplementation((...args) => {
      if (fs.existsSync(file(dir))) throw new Error("ENOSPC");
      write(...args);
    });
    try {
      expect(await secrets.save(JSON.stringify({ onedriveToken: "o" }))).toMatchObject({ kept: false, problem: expect.stringContaining("ENOSPC") });
    } finally {
      full.mockRestore();
    }
    for (const f of fs.readdirSync(dir)) fs.chmodSync(path.join(dir, f), 0o600);
    expect(JSON.parse((await createStorageSecrets({ userData: dir, box: keychain }).load()).text!)).toEqual({ onedriveToken: "o", githubToken: "g" });
  });

  it.skipIf(process.getuid?.() === 0 || process.platform === "win32")("brings back no older account when the disk has room only for the list there", async () => {
    const dir = tmp();
    await createStorageSecrets({ userData: dir, box: keychain }).save(JSON.stringify({ githubToken: "old", gdriveToken: "g" }));
    fs.chmodSync(file(dir), 0);
    const secrets = createStorageSecrets({ userData: dir, box: keychain });
    await secrets.load();
    await secrets.save(JSON.stringify({ githubToken: "new", onedriveToken: "o" }));
    const write = fs.writeFileSync;
    const full = vi.spyOn(fs, "writeFileSync").mockImplementation((...args) => {
      if (fs.existsSync(file(dir)) || String(args[1]).includes('"data"')) throw new Error("ENOSPC");
      write(...args);
    });
    try {
      await secrets.save(JSON.stringify({ githubToken: "new" }));
    } finally {
      full.mockRestore();
    }
    for (const f of fs.readdirSync(dir)) fs.chmodSync(path.join(dir, f), 0o600);
    expect(JSON.parse((await createStorageSecrets({ userData: dir, box: keychain }).load()).text!)).toEqual({ gdriveToken: "g" });
  });

  it("reads nothing from a damaged file", async () => {
    const dir = tmp();
    fs.writeFileSync(file(dir), "{not json");
    expect(await createStorageSecrets({ userData: dir, box: keychain }).load()).toEqual({ text: null });
    fs.writeFileSync(file(dir), JSON.stringify({ encrypted: true, data: 5 }));
    expect(await createStorageSecrets({ userData: dir, box: keychain }).load()).toEqual({ text: null });
  });
});
