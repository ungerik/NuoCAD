// nuocad-bridge's config file (docs/compute-bridge.md): JSON, from `--config <path>` or `~/.config/nuocad/bridge.json`
// (`$XDG_CONFIG_HOME/nuocad/bridge.json` when that is set). Every field has a default; with no file the bridge offers one
// adapter, `unlimited-svg`, forwarding to the README's local `vllm serve` on port 10000. Keys for the far side live here
// (or in the environment, `apiKeyEnv`), never in the app.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_BRIDGE_PORT } from "../compute/bridgeProtocol.js";
import { isRecord } from "../util/json.js";

/** The app's origins a browser may call the bridge from by default: nuocad.com (docs/deploy.md), Vite's dev server and
 *  its preview. Another host of the app is added in the config file, whose list replaces this one. An allowed origin
 *  only lets that site's pages ask: the Host check, the pairing code and the bearer token still hold for every request
 *  (server.ts). www.nuocad.com is left out: it redirects to nuocad.com. */
export const DEFAULT_ORIGINS: readonly string[] = ["https://nuocad.com", "http://localhost:5173", "http://127.0.0.1:5173", "http://localhost:4173", "http://127.0.0.1:4173"];

export interface OpenAiChatAdapterConfig {
  readonly type: "openai-chat";
  /** The task kinds it takes; default ["svg.vectorize"]. */
  readonly kinds: readonly string[];
  /** The OpenAI-compatible server (`http://127.0.0.1:10000/v1`). */
  readonly baseUrl: string;
  /** The served model name (`--served-model-name`); default "Unlimited-SVG". */
  readonly model: string;
  /** A key sent as a bearer token: given here, or read from the environment variable `apiKeyEnv`. */
  readonly apiKey: string;
  readonly timeoutSeconds: number;
  readonly concurrency: number;
}

export interface SubprocessAdapterConfig {
  readonly type: "subprocess";
  readonly kinds: readonly string[];
  /** The program and its arguments, run without a shell. */
  readonly command: readonly string[];
  readonly cwd: string | null;
  /** Variables added to the bridge's environment for the program. */
  readonly env: Readonly<Record<string, string>>;
  readonly timeoutSeconds: number;
  /** The most bytes the program may write to stdout before it is killed. */
  readonly maxOutputBytes: number;
  readonly concurrency: number;
}

export type AdapterConfig = OpenAiChatAdapterConfig | SubprocessAdapterConfig;

export interface BridgeSettings {
  readonly port: number;
  readonly allowedOrigins: readonly string[];
  /** How long a finished job's result stays fetchable (after a page reload, say). */
  readonly resultTtlMinutes: number;
  /** The largest request body /v1/jobs takes. */
  readonly maxRequestBytes: number;
  /** How long a pairing code lasts. */
  readonly pairingCodeMinutes: number;
  /** Where paired tokens are kept (their SHA-256 only), so a restart keeps the pairing; null keeps them in memory. */
  readonly stateFile: string | null;
  readonly adapters: Readonly<Record<string, AdapterConfig>>;
}

export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env["XDG_CONFIG_HOME"] || path.join(os.homedir(), ".config"), "nuocad");
}

export const defaultConfigPath = (env: NodeJS.ProcessEnv = process.env): string => path.join(configDir(env), "bridge.json");

export const DEFAULT_ADAPTER: OpenAiChatAdapterConfig = { type: "openai-chat", kinds: ["svg.vectorize"], baseUrl: "http://127.0.0.1:10000/v1", model: "Unlimited-SVG", apiKey: "", timeoutSeconds: 1800, concurrency: 1 };

export function defaultSettings(env: NodeJS.ProcessEnv = process.env): BridgeSettings {
  return {
    port: DEFAULT_BRIDGE_PORT,
    allowedOrigins: DEFAULT_ORIGINS,
    resultTtlMinutes: 15,
    maxRequestBytes: 48 * 2 ** 20,
    pairingCodeMinutes: 5,
    stateFile: path.join(configDir(env), "bridge-tokens.json"),
    adapters: { "unlimited-svg": DEFAULT_ADAPTER },
  };
}

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string" && s.length > 0);
const positive = (v: unknown, max: number): v is number => typeof v === "number" && Number.isFinite(v) && v > 0 && v <= max;

/** The settings a config file's JSON gives over the defaults, or every problem it has (`where` names the file). */
export function parseSettings(json: unknown, where: string, env: NodeJS.ProcessEnv = process.env): { ok: true; settings: BridgeSettings } | { ok: false; errors: string[] } {
  const d = defaultSettings(env);
  const errors: string[] = [];
  if (!isRecord(json)) return { ok: false, errors: [`${where}: the config is a JSON object`] };
  const known = new Set(["port", "allowedOrigins", "resultTtlMinutes", "maxRequestBytes", "pairingCodeMinutes", "stateFile", "adapters", "$schema", "comment"]);
  for (const k of Object.keys(json)) if (!known.has(k)) errors.push(`${where}: unknown key "${k}"`);
  const port = json["port"] ?? d.port;
  if (!(typeof port === "number" && Number.isInteger(port) && port >= 0 && port <= 65535)) errors.push(`${where}: port is a whole number from 0 to 65535`);
  const origins = json["allowedOrigins"] ?? d.allowedOrigins;
  if (!strings(origins) || origins.some((o) => !/^https?:\/\/[^/\s]+$/.test(o))) errors.push(`${where}: allowedOrigins lists origins like "https://nuocad.example" (scheme, host, port; no path)`);
  const ttl = json["resultTtlMinutes"] ?? d.resultTtlMinutes;
  if (!positive(ttl, 24 * 60)) errors.push(`${where}: resultTtlMinutes is above 0 and at most 1440`);
  const maxBytes = json["maxRequestBytes"] ?? d.maxRequestBytes;
  if (!positive(maxBytes, 1024 * 2 ** 20)) errors.push(`${where}: maxRequestBytes is above 0 and at most 1 GiB`);
  const codeMinutes = json["pairingCodeMinutes"] ?? d.pairingCodeMinutes;
  if (!positive(codeMinutes, 60)) errors.push(`${where}: pairingCodeMinutes is above 0 and at most 60`);
  const state = json["stateFile"] === undefined ? d.stateFile : json["stateFile"];
  if (!(state === null || (typeof state === "string" && state.length > 0))) errors.push(`${where}: stateFile is a path, or null to keep pairings in memory only`);
  const adapters: Record<string, AdapterConfig> = {};
  const given = json["adapters"] === undefined ? null : json["adapters"];
  if (given !== null && !isRecord(given)) errors.push(`${where}: adapters maps names to adapters`);
  for (const [name, a] of Object.entries(isRecord(given) ? given : {})) {
    const at = `${where}: adapters.${name}`;
    if (!/^[A-Za-z0-9][\w.-]{0,63}$/.test(name)) errors.push(`${at}: a name is letters, digits, '.', '_' and '-'`);
    if (!isRecord(a)) {
      errors.push(`${at}: an adapter is an object with a "type"`);
      continue;
    }
    const kinds = a["kinds"] ?? (a["type"] === "openai-chat" ? ["svg.vectorize"] : undefined);
    if (!strings(kinds) || kinds.some((k) => !/^[a-z][\w.]*(\.\*)?$|^\*$/.test(k))) errors.push(`${at}: kinds lists task kinds ("svg.vectorize", "aero.*")`);
    const timeout = a["timeoutSeconds"] ?? (a["type"] === "openai-chat" ? 1800 : 600);
    if (!positive(timeout, 24 * 3600)) errors.push(`${at}: timeoutSeconds is above 0 and at most a day`);
    const concurrency = a["concurrency"] ?? 1;
    if (!(typeof concurrency === "number" && Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= 16)) errors.push(`${at}: concurrency is 1 to 16 (1: one GPU job at a time)`);
    if (a["type"] === "openai-chat") {
      const base = a["baseUrl"];
      if (!(typeof base === "string" && /^https?:\/\/\S+$/.test(base))) errors.push(`${at}: baseUrl is the server's http(s) URL`);
      const keyEnv = a["apiKeyEnv"];
      if (keyEnv !== undefined && typeof keyEnv !== "string") errors.push(`${at}: apiKeyEnv names an environment variable`);
      const key = typeof a["apiKey"] === "string" ? a["apiKey"] : typeof keyEnv === "string" ? (env[keyEnv] ?? "") : "";
      if (typeof keyEnv === "string" && !env[keyEnv]) errors.push(`${at}: the environment variable ${keyEnv} (apiKeyEnv) is not set`);
      adapters[name] = { type: "openai-chat", kinds: (kinds as string[]) ?? [], baseUrl: String(base ?? ""), model: typeof a["model"] === "string" ? a["model"] : DEFAULT_ADAPTER.model, apiKey: key, timeoutSeconds: timeout as number, concurrency: concurrency as number };
    } else if (a["type"] === "subprocess") {
      const command = a["command"];
      if (!strings(command) || command.length === 0) errors.push(`${at}: command is the program and its arguments, as a list ("python3", "runner.py")`);
      const cwd = a["cwd"] ?? null;
      if (!(cwd === null || typeof cwd === "string")) errors.push(`${at}: cwd is a directory`);
      const envAdd = a["env"] ?? {};
      if (!isRecord(envAdd) || !Object.values(envAdd).every((v) => typeof v === "string")) errors.push(`${at}: env maps names to strings`);
      const maxOut = a["maxOutputBytes"] ?? 64 * 2 ** 20;
      if (!positive(maxOut, 1024 * 2 ** 20)) errors.push(`${at}: maxOutputBytes is above 0 and at most 1 GiB`);
      adapters[name] = {
        type: "subprocess",
        kinds: (kinds as string[]) ?? [],
        command: (command as string[]) ?? [],
        cwd: typeof cwd === "string" ? path.resolve(path.dirname(where), cwd) : null,
        env: isRecord(envAdd) ? (envAdd as Record<string, string>) : {},
        timeoutSeconds: timeout as number,
        maxOutputBytes: maxOut as number,
        concurrency: concurrency as number,
      };
    } else errors.push(`${at}: type is "openai-chat" or "subprocess"`);
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    settings: {
      port: port as number,
      allowedOrigins: origins as string[],
      resultTtlMinutes: ttl as number,
      maxRequestBytes: maxBytes as number,
      pairingCodeMinutes: codeMinutes as number,
      stateFile: state as string | null,
      adapters: given === null ? d.adapters : adapters,
    },
  };
}

/** Whether an adapter's kinds take `kind`: the kind itself, a prefix ending `.*`, or `*`. */
export function takesKind(kinds: readonly string[], kind: string): boolean {
  return kinds.some((k) => k === "*" || k === kind || (k.endsWith(".*") && kind.startsWith(k.slice(0, -1))));
}

/** An example config, printed by `nuocad-bridge --example-config`: the default origins and another host of the app. */
export const EXAMPLE_CONFIG = {
  port: DEFAULT_BRIDGE_PORT,
  allowedOrigins: [...DEFAULT_ORIGINS, "https://nuocad.example"],
  resultTtlMinutes: 15,
  adapters: {
    "unlimited-svg": { type: "openai-chat", kinds: ["svg.vectorize"], baseUrl: "http://127.0.0.1:10000/v1", model: "Unlimited-SVG", timeoutSeconds: 1800 },
    aero: { type: "subprocess", kinds: ["aero.*"], command: ["python3", "aero_runner.py"], cwd: ".", timeoutSeconds: 600, maxOutputBytes: 67108864 },
  },
};

/** The bridge's state file, where it writes its port and keeps the client credential: its config's stateFile (the
 *  default config file), else the default. nuocad-mcp's auto mode and the desktop app's listener read it, so all three
 *  share one credential and one port file. */
export function bridgeStateFile(env: NodeJS.ProcessEnv = process.env): string | null {
  const file = defaultConfigPath(env);
  try {
    const parsed = parseSettings(JSON.parse(fs.readFileSync(file, "utf8")), file, env);
    if (parsed.ok) return parsed.settings.stateFile;
  } catch {
    // no config, or one the bridge itself would refuse: the default
  }
  return defaultSettings(env).stateFile;
}
