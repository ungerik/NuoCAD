// What runs a bridge job (docs/compute-bridge.md): `openai-chat` forwards `svg.vectorize` to an OpenAI-compatible server
// (a local `vllm serve baidu/Unlimited-SVG`) through the app's own client (compute/openaiChat.ts); `subprocess` runs a
// configured program, the task as JSON on its stdin and JSON lines on its stdout:
//
//   stdin:  {"kind": "aero.polar", "input": {...}}\n            (then closed)
//   stdout: {"type": "progress", "message": "...", "fraction": 0.4}\n   any number
//           {"type": "result", "output": {...}}\n                 once; the program then exits 0
//           {"type": "error", "message": "...", "code"?: "..."}\n  instead of a result
//
// Anything else on stdout is ignored; stderr is kept (its last lines) for the error a failed run reports. A program
// runs in its own process group, killed on cancel, at its timeout, past its output cap, and when the bridge stops; the
// bridge kills only the programs it started.

import { spawn, type ChildProcess } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { checkOpenAiChat, vectorizeOpenAiChat } from "../compute/openaiChat.js";
import { ComputeError } from "../compute/errors.js";
import { fromBase64 } from "../compute/net.js";
import type { AdapterHealth } from "../compute/bridgeProtocol.js";
import { ERROR_CODES } from "../compute/bridgeProtocol.js";
import { UNLIMITED_SVG_MAX_TOKENS, type ComputeEnv, type Progress } from "../compute/types.js";
import type { OpenAiChatAdapterConfig, SubprocessAdapterConfig } from "./config.js";
import { errorText } from "../util/error.js";

export interface RunContext {
  readonly signal: AbortSignal;
  readonly progress: (p: Progress) => void;
}

export interface Adapter {
  readonly name: string;
  readonly type: AdapterHealth["type"];
  readonly kinds: readonly string[];
  readonly concurrency: number;
  run(kind: string, input: unknown, ctx: RunContext): Promise<unknown>;
  health(): Promise<Pick<AdapterHealth, "status" | "detail">>;
}

/** `svg.vectorize`'s wire input checked: the PNG, temperature and token cap. */
export function vectorizeInput(input: unknown): { image: Uint8Array; temperature?: number; maxTokens?: number } {
  const o = (input ?? {}) as Record<string, unknown>;
  const image = typeof o["image_base64"] === "string" ? fromBase64(o["image_base64"]) : null;
  if (!image || image.length < 8) throw new ComputeError("malformed", "svg.vectorize takes `image_base64`, the picture as base64 PNG");
  const t = o["temperature"], m = o["max_tokens"];
  if (t !== undefined && !(typeof t === "number" && t >= 0 && t <= 2)) throw new ComputeError("malformed", "`temperature` is from 0 to 2");
  if (m !== undefined && !(typeof m === "number" && Number.isInteger(m) && m >= 1 && m <= UNLIMITED_SVG_MAX_TOKENS)) throw new ComputeError("malformed", `\`max_tokens\` is 1 to ${UNLIMITED_SVG_MAX_TOKENS}`);
  return { image, ...(t !== undefined ? { temperature: t } : {}), ...(m !== undefined ? { maxTokens: m } : {}) };
}

export function openAiChatAdapter(name: string, c: OpenAiChatAdapterConfig, env: ComputeEnv): Adapter {
  const target = { baseUrl: c.baseUrl, model: c.model, token: c.apiKey, who: `the server of adapter ${name} (${c.baseUrl})`, provider: "bridge" as const };
  return {
    name,
    type: "openai-chat",
    kinds: c.kinds,
    concurrency: c.concurrency,
    async run(kind, input, ctx) {
      if (kind !== "svg.vectorize") throw new ComputeError("unsupported", `adapter ${name} (openai-chat) runs svg.vectorize, not ${kind}`);
      const out = await vectorizeOpenAiChat(env, target, vectorizeInput(input), { signal: ctx.signal, onProgress: ctx.progress, timeoutMs: c.timeoutSeconds * 1000 });
      return { svg: out.svg, meta: { model: out.meta.model, tokens: out.meta.tokens, takes: out.meta.takes } };
    },
    async health() {
      try {
        return { status: "ready", detail: await checkOpenAiChat(env, target, AbortSignal.timeout(5000)) };
      } catch (e) {
        return { status: "unreachable", detail: errorText(e) };
      }
    },
  };
}


const group = process.platform !== "win32";

/** Sends `signal` to the program and everything it started: its process group, or on Windows (no groups, no signals)
 *  its process tree, ended by taskkill. */
export function killTree(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  try {
    if (group) process.kill(-child.pid, signal);
    else spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).once("error", () => child.kill(signal));
  } catch {
    child.kill(signal);
  }
}

/** Whether anything of the process group `pid` is left (a program it started may outlive it). */
function groupLeft(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Programs whose process group was empty when they exited: the group's id may be another program's by now (process
 *  ids are reused), so nothing is sent to it again. */
const emptied = new WeakSet<ChildProcess>();
const watched = new WeakSet<ChildProcess>();
/** Notes, when `child` exits, whether its group went with it. Called at its start, so it is known however much later a
 *  stop comes. */
export function watchGroup(child: ChildProcess): void {
  if (!group || watched.has(child) || child.pid === undefined) return;
  watched.add(child);
  const pid = child.pid;
  child.once("exit", () => !groupLeft(pid) && emptied.add(child));
}

/** SIGTERM to the program and what it started, then SIGKILL after `graceMs` to whatever of them is still there; the
 *  program leaving first does not spare the rest of its group. Settles once all of it is gone, or a second after the
 *  SIGKILL at the latest, and never signals a group that was empty when its program exited. */
export function stopTree(child: ChildProcess, graceMs = 3000): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) return Promise.resolve();
  watchGroup(child);
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  const left = () => (group ? !emptied.has(child) && groupLeft(pid) : !exited());
  const send = (signal: NodeJS.Signals) => {
    if (!group) return killTree(child, signal);
    if (emptied.has(child)) return;
    try {
      process.kill(-pid, signal);
    } catch {
      if (!exited()) child.kill(signal);
    }
  };
  if (!left()) return Promise.resolve();
  send("SIGTERM");
  const started = Date.now();
  let killed = false;
  return new Promise((resolve) => {
    const look = () => {
      if (!left()) return resolve();
      const ms = Date.now() - started;
      if (!killed && ms >= graceMs) (killed = true), send("SIGKILL");
      if (killed && ms >= graceMs + 1000) return resolve();
      setTimeout(look, 50);
    };
    look();
  });
}

/** The last `n` characters of a growing text. */
const tail = (s: string, n = 4000) => (s.length > n ? s.slice(-n) : s);

/** `owned`: the set the bridge keeps of the programs it started, so it stops them (and only them) when it exits. */
export function subprocessAdapter(name: string, c: SubprocessAdapterConfig, owned: Set<ChildProcess>): Adapter {
  return {
    name,
    type: "subprocess",
    kinds: c.kinds,
    concurrency: c.concurrency,
    run(kind, input, ctx) {
      return new Promise((resolve, reject) => {
        if (ctx.signal.aborted) return reject(new ComputeError("cancelled", "Cancelled."));
        const [program, ...args] = c.command;
        let child: ChildProcess;
        try {
          child = spawn(program!, args, { cwd: c.cwd ?? undefined, env: { ...process.env, ...c.env }, stdio: ["pipe", "pipe", "pipe"], detached: group, windowsHide: true });
        } catch (e) {
          return reject(new ComputeError("server", `adapter ${name} could not start ${program}: ${errorText(e)}`));
        }
        owned.add(child);
        watchGroup(child);
        let settled = false, out = 0, buf = "", stderr = "", result: { ok: unknown } | { err: ComputeError } | null = null;
        const finish = (r: { ok: unknown } | { err: ComputeError }) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          ctx.signal.removeEventListener("abort", onAbort);
          if ("ok" in r) resolve(r.ok);
          else reject(r.err);
        };
        // A job ends once its program has: a slot (an adapter's concurrency) it frees is free, not still held by a
        // program that is still stopping.
        let stopping = false;
        const fail = (err: ComputeError) => {
          if (settled || stopping) return;
          stopping = true;
          // Stays among the owned programs until all of it is gone, so a quit meanwhile waits for it too.
          void stopTree(child).then(() => (owned.delete(child), finish({ err })));
        };
        const onAbort = () => fail(new ComputeError("cancelled", "Cancelled."));
        ctx.signal.addEventListener("abort", onAbort);
        const timer = setTimeout(() => fail(new ComputeError("timeout", `adapter ${name} ran longer than its ${c.timeoutSeconds} s limit and was stopped`)), c.timeoutSeconds * 1000);
        const line = (text: string) => {
          let m: unknown;
          try {
            m = JSON.parse(text);
          } catch {
            return; // a line that is not the protocol's (a library printing to stdout)
          }
          const o = (m ?? {}) as Record<string, unknown>;
          if (o["type"] === "progress") {
            const fraction = typeof o["fraction"] === "number" && o["fraction"] >= 0 && o["fraction"] <= 1 ? o["fraction"] : undefined;
            ctx.progress({ phase: "running", message: typeof o["message"] === "string" ? o["message"].slice(0, 500) : "Running…", ...(fraction !== undefined ? { fraction } : {}) });
          } else if (o["type"] === "result" && result === null) result = { ok: o["output"] ?? null };
          else if (o["type"] === "error" && result === null) {
            const code = ERROR_CODES.includes(o["code"] as never) ? (o["code"] as ComputeError["code"]) : "server";
            result = { err: new ComputeError(code, `adapter ${name}: ${typeof o["message"] === "string" ? o["message"].slice(0, 2000) : "the program reported an error"}`) };
          }
        };
        // Decoders keep a character split across two chunks whole (a chunk decoded alone turns it into U+FFFD).
        const outText = new StringDecoder("utf8"), errText = new StringDecoder("utf8");
        child.stdout!.on("data", (chunk: Buffer) => {
          out += chunk.length;
          if (out > c.maxOutputBytes) return fail(new ComputeError("too_large", `adapter ${name} wrote more than ${c.maxOutputBytes} bytes and was stopped`));
          buf += outText.write(chunk);
          let nl: number;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const l = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (l) line(l);
          }
        });
        child.stderr!.on("data", (chunk: Buffer) => {
          stderr = tail(stderr + errText.write(chunk));
        });
        child.stdin!.on("error", () => undefined); // a program that never reads its input
        child.stdin!.end(`${JSON.stringify({ kind, input })}\n`);
        child.on("error", (e) => fail(new ComputeError("server", `adapter ${name} could not run ${program}: ${e.message}`)));
        // Settle on "close", after the program's output is read to its end: "exit" can come while the last of it (the
        // result line, often) is still in the pipe.
        child.on("close", (code, signal) => {
          if (!stopping) owned.delete(child);
          buf += outText.end();
          stderr = tail(stderr + errText.end());
          if (buf.trim()) line(buf.trim());
          // Being stopped: the job ends with why it was (cancelled, a timeout), once all of the program has gone.
          if (settled || stopping) return;
          if (result && "err" in result) return finish(result);
          if (result && code === 0) return finish(result);
          const why = signal ? `was killed (${signal})` : `exited with ${code}`;
          const said = stderr.trim() ? `: ${tail(stderr.trim(), 600)}` : "";
          finish({ err: new ComputeError("server", result ? `adapter ${name}'s program ${why} after its result${said}` : `adapter ${name}'s program ${why} without a result${said}`) });
        });
      });
    },
    async health() {
      return { status: "configured", detail: c.command.join(" ") };
    },
  };
}
