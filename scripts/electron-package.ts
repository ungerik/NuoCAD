// Packages the desktop edition (docs/plans/2026-12-20-electron-edition.md, step EL4) with electron-builder:
//
//   bun run package:desktop [--mac | --win | --linux] [--dir] [--release]
//   (node --import tsx scripts/electron-package.ts …: under Node, since electron-builder runs its helpers with the
//   runtime it runs in, and its icon tool hangs under bun)
//
//   --mac     NuoCAD-mac-arm64.dmg and .zip (the zip is what updates download), latest-mac.yml
//   --win     NuoCAD-win-x64.exe (an NSIS installer for the user's account) and its .blockmap, latest.yml
//   --linux   NuoCAD-linux-x64.AppImage, latest-linux.yml
//             (without one: the system this runs on)
//   --dir     the unpacked app only, no installer (a quick look, the checks below)
//   --release the build for GitHub Releases (.github/workflows/release.yml): VITE_DESKTOP_RELEASE=github, which words
//             what is not ported yet for the app's users rather than for its developers (decision 7), and updates from
//             GitHub Releases (EL5: installed in place, or on an ad hoc signed macOS build announced with their
//             download); without it a local build keeps the developer wording and never updates itself
//
// into dist/desktop/. The asset names carry no version, so releases/latest/download/<name> is always the newest
// (src/ui/desktop.ts DESKTOP_ASSETS links them); the latest*.yml files tell installed apps about updates (EL5).
//
// The app is staged in dist/desktop-app/ first: the browser app built with the desktop's licences.txt
// (VITE_EDITION=desktop, vite.config.ts) in app/, the main process and the preload in electron/, Chromium's licences
// beside the app's, and a package.json of its own, so the npm package's dependencies stay out (the builds bundle what
// they use). The .wasm files stay unpacked beside app.asar, so a user can swap the LGPL libraries (EL4 in more detail).
//
// macOS signing: with CSC_LINK (the Developer ID certificate, base64 .p12) and CSC_KEY_PASSWORD the app is signed with
// the hardened runtime and notarized, which needs APPLE_API_KEY (the .p8 key file's path), APPLE_API_KEY_ID and
// APPLE_API_ISSUER, or APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD and APPLE_TEAM_ID. Without CSC_LINK it is signed ad hoc
// (decision 2: until the owner's Developer ID is in the repository's secrets): Gatekeeper then asks the user to allow it
// once in System Settings › Privacy & Security. A local build (no --release) without CSC_LINK is signed with "NuoCAD
// Local Signing" where scripts/macos-local-signing.sh made it in the login keychain: one identity for every build, so
// the keychain's "Always Allow" for the app's Safe Storage key lasts (an ad hoc signature is new with each build).
// Windows is not signed (decision 2): SmartScreen warns at its first start.
//
// Needs Node ≥ 22, bun and bash (for the scripts it calls), with node_modules installed; no network but
// electron-builder's own downloads (Electron's zip, the NSIS and AppImage tools; cached). Exit 0 ok · 1 a build or
// check failed · 2 usage.
import { build, Platform, type Configuration } from "electron-builder";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { build as vite } from "vite";
import { DESKTOP_ASSETS } from "../src/ui/desktop.js";
import { KERNEL_ID } from "./lib/viteWasmFiles.js";
import { parseVersion, VERSION_FILE } from "./lib/viteVersion.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const STAGE = path.join(ROOT, "dist/desktop-app");
const OUT = path.join(ROOT, "dist/desktop");
const USAGE = "usage: bun run package:desktop [--mac | --win | --linux] [--dir] [--release]";

const args = process.argv.slice(2);
if (args.includes("-h") || args.includes("--help")) {
  // The comment block at the top, without its first line.
  const head = fs.readFileSync(import.meta.filename, "utf8").split("\n");
  console.log(head.slice(1, head.findIndex((l) => !l.startsWith("//"))).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
  process.exit(0);
}
const known = new Set(["--mac", "--win", "--linux", "--dir", "--release"]);
const systems = args.filter((a) => a !== "--dir" && a !== "--release");
if (args.some((a) => !known.has(a)) || systems.length > 1) {
  console.error(USAGE);
  process.exit(2);
}
const system = systems[0] ?? { darwin: "--mac", win32: "--win" }[process.platform as string] ?? "--linux";
const dirOnly = args.includes("--dir");
const release = args.includes("--release");

function fail(why: string): never {
  console.error(`electron-package: ${why}`);
  process.exit(1);
}

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as { devDependencies: Record<string, string> };
const version = parseVersion(fs.readFileSync(VERSION_FILE, "utf8"));
const electronVersion = pkg.devDependencies["electron"];
if (!electronVersion || !/^\d+\.\d+\.\d+$/.test(electronVersion)) fail(`package.json pins no exact electron version (${electronVersion})`);

// The library versions the source archives are for: the app never ships other builds beside their links.
// bash by name, and the script's path relative: Windows runs no script by its #! line, and the runner's Git Bash reads
// a POSIX path.
execFileSync("bash", ["scripts/lgpl-sources.sh", "installed"], { cwd: ROOT, stdio: "inherit" });

// --- The staged app -------------------------------------------------------------------------------------------------
fs.rmSync(STAGE, { recursive: true, force: true });
process.env["VITE_EDITION"] = "desktop";
if (release) process.env["VITE_DESKTOP_RELEASE"] = "github";
await vite({ configFile: path.join(ROOT, "vite.config.ts"), logLevel: "warn", build: { outDir: path.join(STAGE, "app"), emptyOutDir: true } });
delete process.env["VITE_EDITION"];
delete process.env["VITE_DESKTOP_RELEASE"];
await vite({ configFile: path.join(ROOT, "vite.electron.config.ts"), logLevel: "warn", build: { outDir: path.join(STAGE, "electron") } });
await vite({ configFile: path.join(ROOT, "vite.electron.config.ts"), mode: "preload", logLevel: "warn", build: { outDir: path.join(STAGE, "electron") } });
const chromium = path.join(ROOT, "node_modules/electron/dist/LICENSES.chromium.html");
// A frozen bun install in CI skips Electron's own install script, which downloads it into node_modules/electron/dist.
if (!fs.existsSync(chromium)) execFileSync(process.execPath, ["node_modules/electron/install.js"], { cwd: ROOT, stdio: "inherit" });
if (!fs.existsSync(chromium)) fail("node_modules/electron/dist holds no LICENSES.chromium.html after Electron's download");
fs.copyFileSync(chromium, path.join(STAGE, "app/LICENSES.chromium.html"));
fs.writeFileSync(
  path.join(STAGE, "package.json"),
  JSON.stringify(
    {
      name: "nuocad",
      productName: "NuoCAD",
      version,
      description: "NuoCAD, the CAD app, on the desktop",
      author: { name: "Erik Unger" },
      homepage: "https://nuocad.com",
      license: "BUSL-1.1",
      type: "module",
      main: "electron/main.js",
      // Linux desktops tie the window to its launcher entry by this name (linux.syncDesktopName below).
      desktopName: "nuocad.desktop",
    },
    null,
    2,
  ) + "\n",
);

// An empty signing variable is no secret (the release workflow passes empty ones on a manual run and until the owner
// adds them): electron-builder would take an empty CSC_LINK for a certificate's path.
for (const name of ["CSC_LINK", "CSC_KEY_PASSWORD", "APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER", "APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID"]) {
  if (process.env[name] === "") delete process.env[name];
}

// What the build may do about new versions (src/electron/updates.ts).
const signed = system === "--mac" && !!process.env["CSC_LINK"];
/** The local signing identity (scripts/macos-local-signing.sh), for a local macOS build without the Developer ID. */
const LOCAL_IDENTITY = "NuoCAD Local Signing";
const localSigning = system === "--mac" && !signed && !release && hasCodeSigningIdentity(LOCAL_IDENTITY);
const updates = !release ? "off" : system === "--mac" && !signed ? "notify" : "install";
fs.writeFileSync(path.join(STAGE, "electron/build.json"), JSON.stringify({ updates }) + "\n");

// What a user would otherwise find missing: the page, its notices linking the source archives' release (the one
// deploy.yml publishes for licenses/sources.txt) and the kernel module's, Electron's notice and the written offer for its LGPL libraries, the
// WASM libraries, Chromium's licences, and the wording the build is for.
const tag = execFileSync("bash", ["scripts/lgpl-sources.sh", "tag"], { cwd: ROOT, encoding: "utf8" }).trim();
const licences = fs.readFileSync(path.join(STAGE, "app/licences.txt"), "utf8");
if (!licences.includes(`/releases/tag/${tag}\n`)) fail(`app/licences.txt does not link the source archives' release ${tag}`);
const module = fs.readFileSync(path.join(ROOT, KERNEL_ID), "utf8").trim();
if (!licences.includes(`/releases/tag/kernel-${module}\n`)) fail(`app/licences.txt does not link the kernel module's release kernel-${module}`);
if (!licences.includes("as this app ships them")) fail("app/licences.txt has the web edition's wording, not the desktop's");
if (!licences.includes("Copyright (c) Electron contributors")) fail("app/licences.txt lacks Electron's licence");
if (!licences.replace(/\s+/g, " ").includes(`are in the Electron ${electronVersion} it contains`)) fail(`app/licences.txt lacks the written offer for Electron ${electronVersion}'s LGPL libraries`);
for (const file of ["app/index.html", "app/LICENSES.chromium.html", "electron/main.js", "electron/preload.cjs"]) {
  if (!fs.existsSync(path.join(STAGE, file))) fail(`${file} is missing from the staged app`);
}
const wasm = fs.readdirSync(path.join(STAGE, "app/assets")).filter((f) => f.endsWith(".wasm"));
for (const name of ["nuocad-kernel", "nuocad-sketch"]) if (!wasm.some((f) => f.startsWith(`${name}-`))) fail(`the staged app holds no ${name}-*.wasm`);
// The release words what is not there yet for users (src/ui/unportedVisitor.ts); a local package keeps the developer
// wording, with its ledger states.
const visitor = fs
  .readdirSync(path.join(STAGE, "app/assets"))
  .some((f) => f.endsWith(".js") && fs.readFileSync(path.join(STAGE, "app/assets", f), "utf8").includes("Coming later: rolling back the history"));
if (release && !visitor) fail("the release build does not bundle the visitor wording (src/ui/main.tsx, VITE_DESKTOP_RELEASE)");
if (!release && visitor) fail("a local package bundles the visitor wording, which only the release has");

// --- The packages ---------------------------------------------------------------------------------------------------
const entitlements = path.join(ROOT, "src/electron/resources/entitlements.mac.plist");
if (signed && !(process.env["APPLE_API_KEY"] || process.env["APPLE_ID"])) fail("CSC_LINK is set but no notarization credentials (APPLE_API_KEY… or APPLE_ID…)");
if (signed && !fs.existsSync(entitlements)) fail(`missing entitlements file: ${entitlements}`);
const stem = (file: string) => file.replace(/\.[^.]+$/, "");
const macStem = stem(DESKTOP_ASSETS.mac.file);
const winStem = stem(DESKTOP_ASSETS.windows.file);
const linuxStem = stem(DESKTOP_ASSETS.linux.file);
const config: Configuration = {
  appId: "com.nuocad.app",
  productName: "NuoCAD",
  copyright: "Copyright © 2026 Erik Unger",
  electronVersion,
  forceCodeSigning: signed,
  directories: { app: STAGE, output: OUT, buildResources: path.join(ROOT, "src/electron/resources") },
  files: ["**/*"],
  asar: true,
  asarUnpack: ["app/assets/*.wasm"],
  // Electron's fuses, set in the binary: no program of the user's can start NuoCAD as plain Node
  // (ELECTRON_RUN_AS_NODE), with NODE_OPTIONS or with --inspect, and so run code in the main process, where the HF
  // token is decrypted without a keychain prompt (the keychain trusts the app). The app loads only from its own
  // app.asar, whose hash is checked (macOS and Windows). An ad hoc signature is renewed after the change (macOS).
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    resetAdHocDarwinSignature: !signed && !localSigning,
  },
  npmRebuild: false,
  nodeGypRebuild: false,
  fileAssociations: [{ ext: "nuocad", name: "NuoCAD Design", description: "NuoCAD design", role: "Editor", mimeType: "application/x-nuocad" }],
  // nuocad:// design links (docs/plans/2026-12-27-design-links.md, L5).
  protocols: [{ name: "NuoCAD design link", schemes: ["nuocad"] }],
  // Where installed apps look for updates (EL5); this script never publishes, the release workflow uploads.
  publish: [{ provider: "github", owner: "ungerik", repo: "NuoCAD", releaseType: "release" }],
  mac: {
    target: [
      { target: "dmg", arch: ["arm64"] },
      { target: "zip", arch: ["arm64"] },
    ],
    artifactName: `${macStem}.\${ext}`,
    category: "public.app-category.graphics-design",
    icon: "icon.png",
    darkModeSupport: true,
    extendInfo: { NSMicrophoneUsageDescription: "NuoCAD records the voice notes you start." },
    ...(signed
      ? { hardenedRuntime: true, entitlements, entitlementsInherit: entitlements, notarize: true }
      : localSigning
        ? { identity: LOCAL_IDENTITY, hardenedRuntime: false }
        : { identity: "-", hardenedRuntime: false }),
  },
  dmg: { artifactName: `${macStem}.\${ext}` },
  win: { target: [{ target: "nsis", arch: ["x64"] }], artifactName: `${winStem}.\${ext}`, icon: "icon.png" },
  nsis: { artifactName: `${winStem}.\${ext}`, oneClick: true, perMachine: false, deleteAppDataOnUninstall: false },
  linux: {
    target: [{ target: "AppImage", arch: ["x64"] }],
    artifactName: `${linuxStem}.\${ext}`,
    category: "Graphics",
    syncDesktopName: true,
    icon: "icon.png",
    synopsis: "CAD in a desktop window",
  },
};
const platform = { "--mac": Platform.MAC, "--win": Platform.WINDOWS, "--linux": Platform.LINUX }[system]!;
fs.rmSync(OUT, { recursive: true, force: true });
// The staged folder is the project too: electron-builder would otherwise add the npm package's dependencies.
await build({ targets: platform.createTarget(dirOnly ? "dir" : null), config, publish: "never", projectDir: STAGE });

// The files the release workflow uploads, by the names the web app links (src/ui/desktop.ts).
const expected = dirOnly
  ? []
  : {
      "--mac": [DESKTOP_ASSETS.mac.file, `${macStem}.zip`, "latest-mac.yml"],
      "--win": [DESKTOP_ASSETS.windows.file, `${DESKTOP_ASSETS.windows.file}.blockmap`, "latest.yml"],
      "--linux": [DESKTOP_ASSETS.linux.file, "latest-linux.yml"],
    }[system]!;
for (const f of expected) if (!fs.existsSync(path.join(OUT, f))) fail(`dist/desktop/${f} was not built`);
console.log(`desktop ${version}${release ? " release" : ""}, updates ${updates} (${system.slice(2)}${system === "--mac" ? (signed ? ", signed and notarized" : localSigning ? `, signed as ${LOCAL_IDENTITY}` : ", signed ad hoc") : ""}): ${dirOnly ? "unpacked in dist/desktop" : expected.map((f) => `dist/desktop/${f}`).join(", ")}`);

/** Whether the login keychain holds `name` as an identity trusted for code signing (as electron-builder looks for one). */
function hasCodeSigningIdentity(name: string): boolean {
  try {
    return execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], { encoding: "utf8" }).includes(`"${name}"`);
  } catch {
    return false;
  }
}
