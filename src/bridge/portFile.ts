// The port discovery file (docs/plans/2026-12-18-agent-views.md, step V9), after upstream's `control/current.port`
// (`docs/control-protocol.md` "Finding the port"): without --port, the bridge takes its config's port or the next free
// one of a short range, and writes the port it took to `bridge-current.port` beside its state file (the folder and
// permissions of bridge-tokens.json), never a token. Local programs read it: `nuocad-bridge --mcp-setup`, and
// `nuocad-mcp`'s relay to the bridge (V10). It goes at exit, when it still names this bridge's port. --port N takes
// exactly N, as upstream's --control PORT does. A bridge that crashed leaves its file behind, so a program that sends
// the port anything secret asks who listens there first (portHolder).

import fs from "node:fs";
import path from "node:path";
import { BRIDGE_PORT_RANGE } from "../compute/bridgeProtocol.js";

/** Where the port is written beside the state file, or null when the bridge keeps no state on disk. */
export const portFile = (stateFile: string | null): string | null => (stateFile ? path.join(path.dirname(stateFile), "bridge-current.port") : null);

/** Writes `port` to `file`, the owner's alone, replacing what is there in one step. */
export function writePortFile(file: string, port: number): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${port}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** The port `file` names, or null when there is none (no bridge running, or it kept no state). */
export function readPortFile(file: string | null): number | null {
  if (!file) return null;
  try {
    const v = Number(fs.readFileSync(file, "utf8").trim());
    return Number.isInteger(v) && v > 0 && v <= 65535 ? v : null;
  } catch {
    return null;
  }
}

/** Removes `file` if it still names `port` (another bridge may have written its own since); whether it did. */
export function removePortFile(file: string | null, port: number): boolean {
  if (!file || readPortFile(file) !== port) return false;
  try {
    fs.rmSync(file);
    return true;
  } catch {
    return false;
  }
}

/** Who answers at `url` (http://127.0.0.1:<port>): the name its /v1/health gives (nuocad-bridge, another NuoCAD), or
 *  null (another program, or none), within a second. Whatever holds the port is a stranger: no redirect is followed, at
 *  most 4 KiB is read, and an answer not read to its end is let go. */
export async function portHolder(url: string): Promise<string | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 1000);
  try {
    const res = await fetch(`${url}/v1/health`, { signal: ctl.signal, redirect: "manual" });
    if (!res.ok || !res.body) return null;
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 4096) return null;
      chunks.push(value);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { name?: unknown };
    return typeof body.name === "string" && /^[\w.-]{1,40}$/.test(body.name) ? body.name : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    ctl.abort();
  }
}

/** Listens on `first`, else (unless `exact`) on the next free port of the range: the port taken. Throws the last
 *  error when none is free, with `tried` set to the ports tried. */
export async function listenInRange(listen: (port: number) => Promise<number>, first: number, exact: boolean, range = BRIDGE_PORT_RANGE): Promise<number> {
  // Port 0 asks the system for one: there is no range to walk.
  const last = exact || first === 0 ? first : Math.min(65535, first + range - 1);
  for (let p = first; ; p++) {
    try {
      return await listen(p);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE" || p >= last) throw Object.assign(e as Error, { tried: [first, p] });
    }
  }
}
