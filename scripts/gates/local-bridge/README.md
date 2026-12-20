# GATE-LOCAL-BRIDGE

The gate `docs/design.md` ("Next Steps") puts before the MCP relay is built: prove that a hosted HTTPS page can hold
the link to a bridge on loopback in current Chrome, while Claude Code and Codex each initialize and call a stub tool
through it. Check the local-network permission, mixed content, origin refusal, disconnects, timeouts and two clients
at once. `docs/plans/2026-12-18-agent-views.md` (step V0, open decision 2) runs it with both transports it weighs:
a fetch stream down plus POST up, and a WebSocket.

| File | What it is |
|---|---|
| `gate-bridge.ts` | a stand-in for the bridge's MCP relay: Streamable HTTP for the agent, both tab transports, pairing, Host and Origin checks, one-tab lease, timeouts. It knows no tools: the tab lists and answers them |
| `websocket.ts` | the server side of a WebSocket on Node's own modules (about 140 lines): what keeping the WebSocket would cost the bridge |
| `page/index.html` | the stand-in for the NuoCAD tab: one file, no build, three stub tools (`gate_echo`, `gate_picture`, `gate_wait`) |
| `tests/gate-local-bridge.test.ts` | the plumbing in vitest, with a Node tab over each transport and the SDK's MCP client |

## Running it

```sh
node_modules/.bin/tsx scripts/gates/local-bridge/gate-bridge.ts --port 8799 --page-port 5199 [--origin https://<hosted page origin>]
```

It prints the tab's pairing code, the MCP endpoint and its client credential, and (with `--page-port`) the page's
local URL. Open the page, enter the code, choose a transport, press Probe, Pair, Link; or load it with
`?bridge=http://127.0.0.1:8799&code=<code>&transport=stream|ws&auto=1` to do all three in one load. Then:

```sh
# Claude Code: an http server with the credential in a header
echo '{"mcpServers":{"gate":{"type":"http","url":"http://127.0.0.1:8799/mcp","headers":{"Authorization":"Bearer <credential>"}}}}' > gate-mcp.json
claude -p 'Call gate_echo with text "hi"' --mcp-config gate-mcp.json --strict-mcp-config --allowedTools 'mcp__gate__*'

# Codex: the credential from an environment variable
GATE_TOKEN=<credential> codex exec -c 'mcp_servers.gate.url="http://127.0.0.1:8799/mcp"' \
  -c 'mcp_servers.gate.bearer_token_env_var="GATE_TOKEN"' 'Call gate_echo (server "gate") with text "hi"'
```

For the hosted run, put `page/index.html` on an HTTPS origin, start the bridge with `--origin <that origin>`, and open
`https://<origin>/?bridge=http://127.0.0.1:8799` in an ordinary Chrome profile. Chrome should ask for local-network
access when the page first reaches the bridge.

## Results

### Local run, 2026-12-19

Chrome 159.0.8154.112 headless (its own profile), the page on `http://localhost:5199`, the bridge on
`127.0.0.1:8799`; Claude Code 2.1.352, Codex 0.177.4; vitest 16 of 16.

| Check | Stream + POST | WebSocket |
|---|---|---|
| Chrome reaches loopback from another local origin | pass | pass |
| Pair, link, hold the link | pass | pass |
| Claude Code: initialize, list, call `gate_echo` and `gate_picture` | pass | pass |
| Codex: initialize, list, call `gate_echo` and `gate_picture` | pass | pass |
| The picture drawn in the tab reaches the model (both read "NuoCAD tab", blue and orange) | pass | pass |
| A reload or closed tab unlinks at once (the stream closes; WebSocket 1001) | pass | pass |
| A refused origin (`http://127.0.0.1:5199`): refused by the bridge, named in its terminal; the page sees only `TypeError: Failed to fetch` or close 1006 | pass | pass |
| A second tab refused, a take-over drops the first (vitest) | pass | pass |
| A call the tab does not answer: Unavailable after the timeout; a tab gone mid-call: Unavailable, not resent (vitest) | pass | pass |
| Two MCP clients through one tab at once (vitest; Claude Code and Codex sessions side by side) | pass | pass |
| A 2 MB answer (vitest) | pass | pass |

What the clients taught:

- **An error from `tools/list` loses the server for the session.** With no tab and tools/list answering an error,
  Claude Code marks the server's tools unavailable and hides the message; Codex fails the server's startup with it.
  So the bridge answers tools/list without a tab (`--no-tab placeholder`, the default now).
- **Codex does not follow `tools/list_changed`.** Claude Code listed the real tools as soon as a tab linked mid-session;
  Codex 0.177.4 kept the list it got at startup. So the bridge lists NuoCAD's real tools even without a tab (the list
  the last tab sent, kept on disk, or the package's own), and a call answers Unavailable until a tab links.
- **Claude Code hands the model `structuredContent`, not the text block,** when a result has both (it showed the JSON
  of `gate_echo` where Codex showed its text). `nuocad/mcp/server` always sends both, so the text renderings stage 4
  wrote for the model may not reach Claude Code's model. To check against `nuocad-mcp` itself.
- **Claude Code never ends its session** (no `DELETE /mcp`), so the relay caps its sessions and drops idle ones, as
  `streamableHttpHandler`'s `maxSessions` does.

### Hosted run, 2026-12-19: passed with both transports

The page on a public HTTPS origin (a Cloudflare quick tunnel, `https://…trycloudflare.com`, stopped afterwards), opened
in the owner's ordinary Chrome 159 profile; the bridge on `127.0.0.1:8799` allowing that origin; Claude Code 2.1.352,
Codex 0.177.4.

| Check | Stream + POST | WebSocket |
|---|---|---|
| Chrome's Local Network Access prompt: shown on the first request, which waited for Allow (6.2 s) and then passed | pass | covered by the same Allow: opened in 15 ms, no second prompt |
| Mixed content: an `https://` page reaching `http://127.0.0.1` and `ws://127.0.0.1` | not blocked | not blocked |
| Pair and link from the hosted page | pass | pass |
| Claude Code: list, call `gate_echo` and `gate_picture`, read the picture | pass | pass |
| Codex: list, call `gate_echo` and `gate_picture`, read the picture | pass | pass, also a 3.6 MB incompressible PNG |
| Switching transport in the tab unlinks the old link at once | pass | pass |

Before the owner's click, a headless Chrome on the same page showed what a page gets without the permission: fetch
fails with `LocalNetworkAccessPermissionDenied` (a CORS error to the page: `TypeError: Failed to fetch`), the
WebSocket with `net::ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS` (close 1006 to the page). Headless Chrome kept that
block even after `Browser.setPermission` granted `local-network-access`, `loopback-network` and `local-network`, so an
automated browser test of the hosted path needs a headed Chrome with a person, or a test-only flag yet to find.

What the run settles for the plan:

- **Both transports pass the gate**, so by the plan's rule (open decision 2) the relay takes the stream down and POST
  up: no new dependency, and the token in `Authorization`. The WebSocket stays the fallback.
- **Local Network Access is the only browser gate, and it treats fetch and WebSocket alike**: one Allow per origin
  covers both. The app has to explain the prompt before it triggers it (Agent access switch), and to tell a denied
  permission from a bridge that is not running, which the page cannot see apart (both are a bare `TypeError`).
- **The prompt holds the first request**, so the app's first call to the bridge needs a timeout longer than a person
  takes to read the prompt, or none.
