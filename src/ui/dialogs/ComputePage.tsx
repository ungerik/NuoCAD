// Preferences › Compute (src/ui/compute.ts): the provider Unlimited-SVG runs on and its fields, pairing with the local
// bridge, Test connection, and Agent access (src/ui/agent/agent.ts: a local agent working in this tab through the
// bridge, or in the desktop app's window through the app's own listener, EL6). Tokens are typed into password fields
// and kept in this browser's storage only; the desktop app keeps its own outside the page.

import { useEffect, useState } from "react";
import { DEFAULT_BRIDGE_URL } from "../../compute/bridgeProtocol";
import { DEFAULT_SPACE } from "../../compute/hfSpace";
import { agentLinkText, openDebugWindow, takeOverAgentLink, useAgent } from "../agent/agent";
import { desktopProviders, forgetToken, pairWithBridge, setComputeSettings, setDesktopToken, testConnection, useCompute, type Check, type ProviderChoice } from "../compute";
import { desktop } from "../desktop";
import type { AgentServerState } from "../../electron/api";

const CHOICES: readonly { value: ProviderChoice; label: string; sub?: string }[] = [
  { value: "none", label: "None" },
  { value: "hfEndpoint", label: "HF Endpoint", sub: "your own GPU endpoint" },
  { value: "hfSpace", label: "HF Space", sub: "free, queued" },
  { value: "bridge", label: "Local bridge", sub: "nuocad-bridge" },
  // The desktop edition's own (src/electron/compute.ts): the bridge config's programs, run by the app.
  { value: "local", label: "This computer", sub: "bridge.json's programs" },
];

/** The providers this edition offers: the browser reaches local programs through nuocad-bridge, the desktop app runs
 *  them itself. */
const choices = () => (desktop() ? CHOICES.filter((c) => desktopProviders.includes(c.value)) : CHOICES.filter((c) => c.value !== "local"));

/** The HF token in the desktop app: typed once and handed to its main process, which keeps it (the system's keychain
 *  encrypts it where there is one); the page never reads it back. */
function DesktopToken(props: { help: string }) {
  const kept = useCompute((c) => c.desktopToken);
  const [typed, setTyped] = useState("");
  if (kept?.hasToken) {
    return (
      <div className="prow" title={props.help}>
        <span className="plabel">Hugging Face token</span>
        <span className="psample">{kept.encrypted ? "Kept in the system keychain" : "Kept in a file only your account can read"}</span>
        <button className="btn" title="Remove the Hugging Face token from this computer" onClick={() => void setDesktopToken("")}>
          Forget Token
        </button>
      </div>
    );
  }
  return (
    <div className="prow" title={props.help}>
      <span className="plabel">Hugging Face token</span>
      <input className="pwide" type="password" autoComplete="off" spellCheck={false} aria-label="Hugging Face token" placeholder="hf_…" value={typed} onChange={(e) => setTyped(e.target.value)} />
      <button className="btn" disabled={!typed.trim()} onClick={() => void setDesktopToken(typed).then(() => setTyped(""))}>
        Keep
      </button>
    </div>
  );
}

function Field(props: { label: string; value: string; placeholder?: string; secret?: boolean; help?: string; set: (v: string) => void }) {
  return (
    <div className="prow" title={props.help}>
      <span className="plabel">{props.label}</span>
      <input
        className="pwide"
        type={props.secret ? "password" : "text"}
        autoComplete={props.secret ? "off" : undefined}
        spellCheck={false}
        aria-label={props.label}
        value={props.value}
        placeholder={props.placeholder}
        onChange={(e) => props.set(e.target.value)}
      />
    </div>
  );
}

function Answer({ c }: { c: Check }) {
  if (c.state === "idle") return null;
  if (c.state === "busy") return <div className="prow pnote">Asking…</div>;
  return (
    <div className={`prow pnote ${c.state === "ok" ? "good" : "bad"}`} role={c.state === "error" ? "alert" : "status"}>
      {c.text}
    </div>
  );
}

export function ComputePage() {
  const { settings: s, check } = useCompute();
  const set = setComputeSettings;
  return (
    <div className="compute-page">
      <div className="prow">
        <span className="plabel">Run Unlimited-SVG on</span>
        <div className="pseg" role="radiogroup" aria-label="Compute provider">
          {choices().map((o) => (
            <button key={o.value} role="radio" aria-checked={s.provider === o.value} className={s.provider === o.value ? "on" : ""} onClick={() => set({ provider: o.value })}>
              {o.label}
              {o.sub && <small>{o.sub}</small>}
            </button>
          ))}
        </div>
      </div>
      {s.provider === "hfEndpoint" && (
        <>
          <Field label="Endpoint URL" value={s.endpointUrl} placeholder="https://….endpoints.huggingface.cloud" help="A dedicated Inference Endpoint running vLLM with baidu/Unlimited-SVG (docs/compute-bridge.md says how to deploy one)." set={(v) => set({ endpointUrl: v })} />
          <Field label="Model name" value={s.endpointModel} placeholder="baidu/Unlimited-SVG" help="The name the server serves the model under (vLLM's --served-model-name)." set={(v) => set({ endpointModel: v })} />
          {desktop() ? <DesktopToken help="Sent as the bearer token. Kept by this app, never in the page." /> : <Field label="Hugging Face token" value={s.hfToken} secret placeholder="hf_…" help="Sent as the bearer token. Kept in this browser only." set={(v) => set({ hfToken: v.trim() })} />}
        </>
      )}
      {s.provider === "hfSpace" && (
        <>
          <Field label="Space" value={s.space} placeholder={DEFAULT_SPACE} help="The Space's id (owner/name) or its URL. The default is the demo Space the model's README links." set={(v) => set({ space: v })} />
          {desktop() ? (
            <DesktopToken help="Bills the Space's GPU time to your account's ZeroGPU quota instead of the small anonymous one. Kept by this app, never in the page." />
          ) : (
            <Field label="Hugging Face token" value={s.hfToken} secret placeholder="hf_… (optional)" help="Bills the Space's GPU time to your account's ZeroGPU quota instead of the small anonymous one. Kept in this browser only." set={(v) => set({ hfToken: v.trim() })} />
          )}
          <div className="prow pnote">The Space is a free public demo: calls queue, a long drawing takes several GPU windows, and its API may change.</div>
        </>
      )}
      {s.provider === "bridge" && !desktop() && <BridgeRows />}
      {s.provider === "local" && desktop() && (
        <div className="prow pnote">
          <span>
            NuoCAD runs the programs of nuocad-bridge's config file itself (<code>~/.config/nuocad/bridge.json</code>; without one, a local <code>vllm serve</code> on port 10000). No bridge
            needs to run. docs/compute-bridge.md says how to write the file.
          </span>
        </div>
      )}
      {s.provider !== "none" && (
        <>
          <div className="prow" title="0 follows the drawing most exactly (the model card: 0 to 0.3 for CAD and diagrams).">
            <span className="plabel">Temperature</span>
            <input type="number" aria-label="Temperature" min={0} max={1} step={0.1} value={s.temperature} onChange={(e) => Number.isFinite(Number(e.target.value)) && e.target.value !== "" && set({ temperature: Math.min(1, Math.max(0, Number(e.target.value))) })} />
          </div>
          <div className="prow">
            <span className="plabel">Connection</span>
            <button className="btn" disabled={check.state === "busy"} onClick={() => void testConnection()}>
              Test Connection
            </button>
            {s.hfToken && s.provider !== "bridge" && !desktop() && (
              <button className="btn" title="Remove the Hugging Face token from this browser" onClick={() => forgetToken("hfToken")}>
                Forget Token
              </button>
            )}
          </div>
          <Answer c={check} />
        </>
      )}
      <AgentAccess />
      <div className="prow pnote">
        {desktop()
          ? "The Hugging Face token stays with this app, outside the page: never in a design file, the log, a recorded session or a session track."
          : "Tokens stay in this browser's storage: never in a design file, the log, a recorded session or a session track."}
      </div>
    </div>
  );
}

/** The bridge's address and the pairing with it: under the bridge provider, or under Agent access when another provider
 *  (or none) is chosen. */
function BridgeRows() {
  const { settings: s, pairing } = useCompute();
  const [code, setCode] = useState("");
  return (
    <>
      <Field label="Bridge address" value={s.bridgeUrl} placeholder={DEFAULT_BRIDGE_URL} help="Where nuocad-bridge listens (127.0.0.1 only)." set={(v) => setComputeSettings({ bridgeUrl: v })} />
      <div className="prow">
        <span className="plabel">Pairing</span>
        {s.bridgeToken ? (
          <>
            <span className="psample">Paired</span>
            <button className="btn" title="Forget the bridge's token: pair again to use it" onClick={() => forgetToken("bridgeToken")}>
              Forget
            </button>
          </>
        ) : (
          <>
            <input className="pcode" type="text" aria-label="Pairing code" placeholder="ABCD-EFGH" spellCheck={false} autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
            <button className="btn" disabled={pairing.state === "busy"} onClick={() => void pairWithBridge(code).then((ok) => ok && setCode(""))}>
              Pair
            </button>
          </>
        )}
      </div>
      <Answer c={pairing} />
      {/* One span: the row is a flex box, which would set each <code> apart as a column of its own. */}
      <div className="prow pnote">
        <span>
          Install the packed NuoCAD tarball, then start the bridge with <code>npx --no-install nuocad-bridge</code>; it prints a pairing code valid for a few minutes. Its config file says what it runs (docs/compute-bridge.md).
        </span>
      </div>
    </>
  );
}

/** What the desktop's MCP listener says to the user. */
function serverText(v: AgentServerState): { readonly text: string; readonly good: boolean } {
  switch (v.state) {
    case "off":
      return { text: "Not listening.", good: false };
    case "starting":
      return { text: `Starting on port ${v.port}…`, good: false };
    case "listening":
      return { text: `Listening at http://127.0.0.1:${v.port}/mcp · ${v.sessions} agent session${v.sessions === 1 ? "" : "s"}.`, good: true };
    case "taken":
      return {
        text: `Port ${v.port} is in use by ${v.holder === "nuocad-bridge" ? "nuocad-bridge (agents set up for it reach the bridge, not this window): stop it, or" : v.holder ? `${v.holder}: stop it, or` : "another program:"} use another port.`,
        good: false,
      };
    case "failed":
      return { text: `NuoCAD could not listen on port ${v.port}: ${v.message}`, good: false };
  }
}

/** Agent access in the desktop app (EL6): the app listens for agents itself, no bridge, no pairing. */
function DesktopAgentAccess() {
  const { settings: s } = useCompute();
  const link = useAgent((a) => a.link);
  const server = useAgent((a) => a.server);
  const debugProblem = useAgent((a) => a.debugProblem);
  const [port, setPort] = useState(String(s.agentPort));
  // The setting changed from elsewhere (Cancel, Restore page defaults, another window): the field shows it, so a later
  // blur does not put the old port back.
  useEffect(() => setPort(String(s.agentPort)), [s.agentPort]);
  const [setup, setSetup] = useState<{ text: string; copied: boolean } | null>(null);
  const said = agentLinkText(link);
  const heard = server ? serverText(server) : null;
  const usePort = (p: number) => (setPort(String(p)), setComputeSettings({ agentPort: p }));
  const copy = async () => {
    const text = await window.nuocadDesktop?.agent.setup(true);
    setSetup(text ? { text, copied: true } : null);
  };
  return (
    <section className="prefs-section">
      <h3>Agent access</h3>
      <div className="prow" title="An agent on this computer (Claude Code, Codex) reads and changes the design open in this window. Its changes land in the history like yours, and Undo undoes them.">
        <label className="pcheck">
          <input type="checkbox" checked={s.agentAccess} onChange={(e) => setComputeSettings({ agentAccess: e.target.checked })} />
          <span>Let a local agent work in this window</span>
        </label>
      </div>
      <div className="prow pnote">
        <span>
          An agent on this computer (Claude Code, Codex) connects to NuoCAD itself, on this computer only: no bridge to install. Copy Setup Commands gives the commands that add NuoCAD to Claude Code
          and Codex, with the credential they need; <code>nuocad-bridge</code>, if you use it too, takes the same ones.
        </span>
      </div>
      {s.agentAccess && (
        <div className="prow" title="An agent looks through a camera of its own and never moves your view to look. To show you its work (a new body outside your view, a feature on the back) it may move your view, animated, and the Agent chip says why; never while you are moving it.">
          <label className="pcheck">
            <input type="checkbox" checked={s.agentMovesView} onChange={(e) => setComputeSettings({ agentMovesView: e.target.checked })} />
            <span>Let the agent move my view to show its work</span>
          </label>
        </div>
      )}
      {s.agentAccess && (
        <div className="prow" title="For tests and debugging: the agent clicks, drags, presses keys and types in this window as you would, to check what a person's input does. It moves your pointer focus and types into whatever has focus. Development builds allow it regardless.">
          <label className="pcheck">
            <input type="checkbox" checked={s.agentInput} onChange={(e) => setComputeSettings({ agentInput: e.target.checked })} />
            <span>Let the agent use the mouse and keyboard</span>
          </label>
        </div>
      )}
      {s.agentAccess && (
        <div className="prow" title="The port NuoCAD listens on, at 127.0.0.1 only. nuocad-bridge's by default, so an agent set up for one reaches the other; only one of them can listen on a port.">
          <span className="plabel">Port</span>
          <input
            className="pcode"
            type="text"
            inputMode="numeric"
            aria-label="Port"
            spellCheck={false}
            value={port}
            onChange={(e) => setPort(e.target.value)}
            onBlur={() => {
              const p = Number(port);
              if (Number.isInteger(p) && p >= 1024 && p <= 65535) setComputeSettings({ agentPort: p });
              else setPort(String(s.agentPort));
            }}
          />
        </div>
      )}
      {s.agentAccess && heard && (
        <div className={`prow pnote ${heard.good ? "good" : server?.state === "starting" ? "" : "bad"}`} role="status">
          {heard.text}
          {server?.state === "taken" && server.free !== null && (
            <button className="btn" onClick={() => usePort(server.free!)}>
              Use Port {server.free}
            </button>
          )}
        </div>
      )}
      {s.agentAccess && server?.state === "listening" && (
        <div className={`prow pnote ${said.good ? "good" : link.state === "connecting" ? "" : "bad"}`} role="status">
          {said.text}
        </div>
      )}
      {s.agentAccess && server?.state === "listening" && (
        <div className="prow" title="Copies the commands that add NuoCAD to Claude Code and Codex, with the client credential, to the clipboard. The credential never shows here.">
          <span className="plabel">Setup</span>
          <button className="btn" onClick={() => void copy()}>
            Copy Setup Commands
          </button>
          <button className="btn" title="Every call agents made, with its arguments and reply, and what an agent sees now, in a window of its own." onClick={() => void openDebugWindow()}>
            Open MCP Debug Window
          </button>
        </div>
      )}
      {s.agentAccess && setup && (
        <div className="prow pnote" role="status">
          <span>
            Copied, with the credential where <code>&lt;credential&gt;</code> stands:
            <pre className="psetup">{setup.text}</pre>
          </span>
        </div>
      )}
      {debugProblem && (
        <div className="prow pnote bad" role="alert">
          {debugProblem}
        </div>
      )}
    </section>
  );
}

function AgentAccess() {
  if (desktop()) return <DesktopAgentAccess />;
  return <BrowserAgentAccess />;
}

function BrowserAgentAccess() {
  const { settings: s } = useCompute();
  const link = useAgent((a) => a.link);
  const debugProblem = useAgent((a) => a.debugProblem);
  const found = useAgent((a) => a.found);
  const said = agentLinkText(link);
  return (
    <section className="prefs-section">
      <h3>Agent access</h3>
      <div className="prow" title="An agent on this computer (Claude Code, Codex) reads and changes the design open in this tab, through nuocad-bridge. Its changes land in the history like yours, and Undo undoes them.">
        <label className="pcheck">
          <input type="checkbox" checked={s.agentAccess} onChange={(e) => setComputeSettings({ agentAccess: e.target.checked })} />
          <span>Let a local agent work in this tab</span>
        </label>
      </div>
      <div className="prow pnote">
        <span>
          An agent on this computer (Claude Code, Codex) works in this tab through <code>nuocad-bridge</code>, which must be running. Chrome asks once whether this
          site may reach devices on your local network: allow it, since the bridge listens on this computer only. <code>nuocad-bridge --mcp-setup</code> prints the
          commands that add the bridge to Claude Code and Codex.
        </span>
      </div>
      {s.agentAccess && (
        <div className="prow" title="An agent looks through a camera of its own and never moves your view to look. To show you its work (a new body outside your view, a feature on the back) it may move your view, animated, and the Agent chip says why; never while you are moving it.">
          <label className="pcheck">
            <input type="checkbox" checked={s.agentMovesView} onChange={(e) => setComputeSettings({ agentMovesView: e.target.checked })} />
            <span>Let the agent move my view to show its work</span>
          </label>
        </div>
      )}
      {s.agentAccess && (
        <div className="prow" title="For tests and debugging: the agent clicks, drags, presses keys and types in this tab as you would, to check what a person's input does. It moves your pointer focus and types into whatever has focus. Development builds allow it regardless.">
          <label className="pcheck">
            <input type="checkbox" checked={s.agentInput} onChange={(e) => setComputeSettings({ agentInput: e.target.checked })} />
            <span>Let the agent use the mouse and keyboard</span>
          </label>
        </div>
      )}
      {s.agentAccess && s.provider !== "bridge" && <BridgeRows />}
      {s.agentAccess && (
        <div className={`prow pnote ${said.good ? "good" : link.state === "connecting" ? "" : "bad"}`} role="status">
          {said.text}
          {link.state === "taken" && (
            <button className="btn" onClick={() => takeOverAgentLink()}>
              Take Over
            </button>
          )}
        </div>
      )}
      {s.agentAccess && found && link.state !== "linked" && (
        <div className="prow pnote" role="status">
          <span>
            <code>nuocad-bridge</code> answers at {found}: it took another port because {s.bridgeUrl}'s was taken.
          </span>
          <button className="btn" onClick={() => (useAgent.setState({ found: null }), setComputeSettings({ bridgeUrl: found }))}>
            Use It
          </button>
        </div>
      )}
      {s.agentAccess && s.bridgeToken && (
        <div className="prow" title="A page of the bridge's own, in a new tab: every call agents made through the bridge, with its arguments and reply, and what an agent sees now. It keeps working while this tab reloads.">
          <span className="plabel">Debugging</span>
          <button className="btn" onClick={() => void openDebugWindow()}>
            Open MCP Debug Window
          </button>
        </div>
      )}
      {debugProblem && (
        <div className="prow pnote bad" role="alert">
          {debugProblem}
        </div>
      )}
    </section>
  );
}
