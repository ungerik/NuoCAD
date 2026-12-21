// The client credential of nuocad-bridge's MCP endpoint (docs/design.md "Bridge security and browser gate": both
// editions require a client credential for HTTP MCP): one random token, made on the first start and kept in the
// bridge's state directory with the owner's permissions only, so an agent's MCP configuration keeps working across
// restarts. `nuocad-bridge --mcp-setup` prints the commands that give it to Claude Code and Codex. Without a state
// directory (a config with stateFile null) the token lives as long as the bridge.

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** Where the token is kept beside the pairing state file, or null when the bridge keeps no state on disk. */
export const mcpTokenFile = (stateFile: string | null): string | null => (stateFile ? path.join(path.dirname(stateFile), "bridge-mcp-token") : null);
/** Where the tool list the last tab sent is kept (relay.ts). */
export const toolsFile = (stateFile: string | null): string | null => (stateFile ? path.join(path.dirname(stateFile), "bridge-mcp-tools.json") : null);

const MCP_TOKEN_RE = /^[A-Za-z0-9_-]{32,}$/;

/** Reads a kept client token from `file`, or null when the file is missing or not a valid token. */
export function readMcpTokenFile(file: string | null): string | null {
  if (!file) return null;
  try {
    const kept = fs.readFileSync(file, "utf8").trim();
    return MCP_TOKEN_RE.test(kept) ? kept : null;
  } catch {
    return null;
  }
}

/** The token in `file`, made and written there when there is none yet; a fresh one each time without a file. */
export function mcpClientToken(file: string | null): string {
  const fresh = () => randomBytes(32).toString("base64url");
  if (!file) return fresh();
  try {
    const kept = fs.readFileSync(file, "utf8").trim();
    if (MCP_TOKEN_RE.test(kept)) return kept;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const token = fresh();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  // The mode applies only to a file the write creates: a kept file that is replaced goes first, so the token is never
  // written under that file's own mode.
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, `${token}\n`, { mode: 0o600 });
  return token;
}

/** The commands that add the bridge's MCP endpoint to Claude Code and to Codex; `where` says what the agent works in
 *  (the desktop app's window, for its own listener). */
export function mcpSetupText(port: number, token: string, where = "the NuoCAD tab that turned on Agent access"): string {
  const url = `http://127.0.0.1:${port}/mcp`;
  return [
    `NuoCAD's MCP endpoint: ${url} (the agent works in ${where})`,
    "",
    "Claude Code:",
    `  claude mcp add --transport http nuocad ${url} --header "Authorization: Bearer ${token}"`,
    "",
    "Codex (the token from an environment variable, set where Codex runs):",
    `  export NUOCAD_MCP_TOKEN=${token}`,
    `  codex mcp add nuocad --url ${url} --bearer-token-env-var NUOCAD_MCP_TOKEN`,
    "",
  ].join("\n");
}
