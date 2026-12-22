// `nuocad-bridge`: the local helper of docs/compute-bridge.md, on 127.0.0.1: compute jobs, and the MCP relay through
// which a local agent works in the NuoCAD tab that turned on Agent access (relay.ts).
//
//   nuocad-bridge [--config <file>] [--port <n>] [--unpair] [--example-config] [--mcp-setup] [--version]
//
//   --config <file>     the config (default ~/.config/nuocad/bridge.json; none: one openai-chat adapter to
//                       http://127.0.0.1:10000/v1, the README's `vllm serve`)
//   --port <n>          exactly this port (default the config's, else 8765, or the next free one of the 10 from
//                       there; the port taken is written to bridge-current.port beside the state file)
//   --unpair            forgets every paired app (a running bridge too, at its next request), then exits
//   --example-config    prints an example config, then exits
//   --mcp-setup         prints the commands that add the bridge's MCP endpoint to Claude Code and Codex (with its
//                       client credential, kept in the state directory), then exits; the port is --port's, else
//                       the running bridge's (bridge-current.port), else the config's
//   --version           prints the version, then exits (--help prints it too)
//
// It prints a pairing code; NuoCAD's Preferences › Compute takes it once and keeps the token it gets. Ctrl+C stops the
// bridge: running jobs are cancelled and the programs it started are killed.
// Exit 0 stopped · 1 the config is refused, the port (or every port of the range) is taken or --unpair cannot write
// the state file · 2 usage.

import fs from "node:fs";
import { defaultConfigPath, defaultSettings, EXAMPLE_CONFIG, parseSettings, type BridgeSettings } from "./config.js";
import { mcpClientToken, mcpSetupText, mcpTokenFile } from "./mcpToken.js";
import { listenInRange, portFile, readPortFile, removePortFile, writePortFile } from "./portFile.js";
import { createBridge } from "./server.js";
import { Pairing } from "./pairing.js";
import { errorText } from "../util/error.js";
import { version } from "../version.js";

export const USAGE = "usage: nuocad-bridge [--config <file>] [--port <n>] [--unpair] [--example-config] [--mcp-setup] [--version]";

export interface CliArgs {
  readonly config: string | null;
  readonly port: number | null;
  readonly unpair: boolean;
  readonly example: boolean;
  readonly mcpSetup: boolean;
}

export function parseArgs(argv: readonly string[]): { ok: true; args: CliArgs } | { ok: false; error: string; help?: true; version?: true } {
  let config: string | null = null, port: number | null = null, unpair = false, example = false, mcpSetup = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--help" || a === "-h") return { ok: false, error: USAGE, help: true };
    if (a === "--version") return { ok: false, error: version, version: true };
    if (a === "--config") {
      const v = argv[++i];
      if (!v) return { ok: false, error: "--config needs a file" };
      config = v;
    } else if (a === "--port") {
      const v = Number(argv[++i]);
      if (!(Number.isInteger(v) && v >= 0 && v <= 65535)) return { ok: false, error: "--port needs a port number (0 to 65535)" };
      port = v;
    } else if (a === "--unpair") unpair = true;
    else if (a === "--example-config") example = true;
    else if (a === "--mcp-setup") mcpSetup = true;
    else return { ok: false, error: `unknown argument ${a}` };
  }
  return { ok: true, args: { config, port, unpair, example, mcpSetup } };
}

/** The settings from the file named (which must exist) or the default file (which may not). */
export function loadSettings(file: string | null): { ok: true; settings: BridgeSettings; from: string | null } | { ok: false; errors: string[] } {
  const where = file ?? defaultConfigPath();
  let text: string;
  try {
    text = fs.readFileSync(where, "utf8");
  } catch (e) {
    if (file === null && (e as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, settings: defaultSettings(), from: null };
    return { ok: false, errors: [`cannot read ${where}: ${errorText(e)}`] };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    return { ok: false, errors: [`${where} is not JSON: ${errorText(e)}`] };
  }
  const parsed = parseSettings(value, where);
  return parsed.ok ? { ok: true, settings: parsed.settings, from: where } : parsed;
}

/** Runs the bridge until a signal stops it; answers the exit code of a start that failed (null: running). */
export async function main(argv: readonly string[]): Promise<number | null> {
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    if (parsed.version) {
      process.stdout.write(`nuocad-bridge ${version}\n`);
      return 0;
    }
    process.stderr.write(`${parsed.help ? `nuocad-bridge ${version}` : parsed.error}\n${USAGE}\n`);
    return parsed.help ? 0 : 2;
  }
  const { config, port, unpair, example, mcpSetup } = parsed.args;
  if (example) {
    process.stdout.write(`${JSON.stringify(EXAMPLE_CONFIG, null, 2)}\n`);
    return 0;
  }
  const loaded = loadSettings(config);
  if (!loaded.ok) {
    for (const e of loaded.errors) process.stderr.write(`${e}\n`);
    return 1;
  }
  const settings = loaded.settings;
  if (mcpSetup) {
    let token: string;
    try {
      token = mcpClientToken(mcpTokenFile(settings.stateFile));
    } catch (e) {
      process.stderr.write(`nuocad-bridge: cannot keep the MCP client credential in ${mcpTokenFile(settings.stateFile)}: ${errorText(e)}\n`);
      return 1;
    }
    if (settings.stateFile === null) process.stderr.write("nuocad-bridge: the config has no stateFile, so this credential is new each start: give the config a stateFile to keep it\n");
    // The running bridge's port, when one wrote it: it may have taken one past the config's.
    const running = port === null ? readPortFile(portFile(settings.stateFile)) : null;
    if (running !== null && running !== settings.port) process.stderr.write(`nuocad-bridge: the running bridge listens on ${running} (its config's ${settings.port} was taken); it may take another when it starts again\n`);
    process.stdout.write(mcpSetupText(port ?? running ?? settings.port, token));
    return 0;
  }
  if (unpair) {
    if (settings.stateFile === null) {
      process.stderr.write("nuocad-bridge: the config has no stateFile, so pairings live only in a running bridge: stop it to forget them\n");
      return 0;
    }
    try {
      new Pairing({ ttlMs: 60_000, stateFile: settings.stateFile, print: () => undefined }).unpairAll();
    } catch (e) {
      process.stderr.write(`nuocad-bridge: the paired apps are NOT forgotten: cannot write ${settings.stateFile}: ${errorText(e)}\n`);
      return 1;
    }
    process.stderr.write("nuocad-bridge: every paired app is forgotten; pair again from Preferences › Compute\n");
    return 0;
  }
  const bridge = createBridge(settings, { version });
  let bound: number;
  try {
    bound = await listenInRange((p) => bridge.listen(p), port ?? settings.port, port !== null);
  } catch (e) {
    const busy = (e as NodeJS.ErrnoException).code === "EADDRINUSE";
    const tried = (e as { tried?: [number, number] }).tried;
    const which = tried && tried[1] !== tried[0] ? `ports ${tried[0]} to ${tried[1]} are all taken` : `port ${port ?? settings.port} is taken`;
    process.stderr.write(busy ? `${which} (another bridge, or the Electron edition?): choose another with --port\n` : `cannot listen: ${errorText(e)}\n`);
    return 1;
  }
  if (port === null && bound !== settings.port) process.stderr.write(`nuocad-bridge: port ${settings.port} is taken, so this bridge took ${bound}\n`);
  // A signal stops the bridge and its programs, and removes the port file. Handled from before the file is written: a
  // SIGTERM that came between the write and the handlers would end the process with the file left naming its port.
  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    process.stderr.write(`nuocad-bridge: ${signal}, stopping (cancelling jobs, stopping the programs it started)\n`);
    void bridge.close().then(() => process.exit(0));
  };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGHUP", () => stop("SIGHUP"));
  // The port taken, for local programs (--mcp-setup, nuocad-mcp); never a token. Removed at exit if still ours.
  const current = portFile(settings.stateFile);
  if (current) {
    try {
      writePortFile(current, bound);
    } catch (e) {
      process.stderr.write(`nuocad-bridge: cannot write the port to ${current} (--mcp-setup and nuocad-mcp will not find this bridge): ${errorText(e)}\n`);
    }
    process.on("exit", () => removePortFile(current, bound));
  }
  process.stderr.write(`nuocad-bridge ${version} on http://127.0.0.1:${bound} (config: ${loaded.from ?? "built-in defaults"})\n`);
  for (const [name, a] of Object.entries(settings.adapters)) process.stderr.write(`  adapter ${name}: ${a.type} for ${a.kinds.join(", ")}${a.type === "openai-chat" ? ` → ${a.baseUrl}` : ` → ${a.command.join(" ")}`}\n`);
  process.stderr.write(`  web origins allowed: ${settings.allowedOrigins.join(", ")}\n`);
  process.stderr.write(
    bridge.relayProblem
      ? `  MCP for local agents: off (${bridge.relayProblem})\n`
      : `  MCP for local agents: http://127.0.0.1:${bound}/mcp, into the NuoCAD tab that turns on Agent access, else a design of the bridge's own (nuocad-bridge --mcp-setup${port !== null ? ` --port ${port}` : ""} prints the client commands)\n`,
  );
  process.stderr.write(`  MCP debug window (opens once; NuoCAD's Preferences › Compute opens it too): ${bridge.debugLink()}\n`);
  bridge.pairing.code();
  return null;
}
