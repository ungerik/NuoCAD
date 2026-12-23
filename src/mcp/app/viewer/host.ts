// The live 3D view's side of MCP Apps (docs/plans/2026-12-18-agent-views.md, step V11; the extension's specification
// 2026-01-26): JSON-RPC 2.0 over postMessage with the host that frames the view. Written here rather than taken from
// `@modelcontextprotocol/ext-apps`, whose App class needs the SDK and zod in the page: the view uses six messages.
//
//   view → host  ui/initialize (then ui/notifications/initialized), tools/call, ui/update-model-context,
//                ui/request-display-mode, ui/notifications/size-changed
//   host → view  ui/notifications/tool-input, ui/notifications/tool-result, ui/notifications/host-context-changed,
//                ui/resource-teardown, ping

export type DisplayMode = "inline" | "fullscreen" | "pip";

/** What the host tells the view of itself (McpUiHostContext), the parts the view reads. */
export interface HostContext {
  theme?: "light" | "dark";
  styles?: { variables?: Record<string, string | undefined>; css?: { fonts?: string } };
  displayMode?: DisplayMode;
  availableDisplayModes?: DisplayMode[];
  containerDimensions?: { height?: number; maxHeight?: number; width?: number; maxWidth?: number };
  platform?: "web" | "desktop" | "mobile";
  [k: string]: unknown;
}

/** What the host can do for the view (McpUiHostCapabilities), the parts the view reads. */
export interface HostCapabilities {
  serverTools?: object;
  updateModelContext?: { text?: object; structuredContent?: object };
  [k: string]: unknown;
}

export interface CallToolResult {
  content?: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export const PROTOCOL_VERSION = "2026-01-26";

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };

/** The host answered a request with an error, so it did not do it; after no answer at all it may have. */
export class HostRefused extends Error {}

export interface HostHandlers {
  onToolInput?(args: Record<string, unknown>): void;
  onToolResult?(r: CallToolResult): void;
  onContext?(ctx: HostContext): void;
  onTeardown?(): void;
}

/** The host link: requests with replies, notifications both ways. Only messages from the parent window count. */
export class Host {
  private next = 1;
  private readonly pending = new Map<number, Pending>();
  context: HostContext = {};
  capabilities: HostCapabilities = {};
  connected = false;

  constructor(
    private readonly handlers: HostHandlers,
    private readonly target: Window = window.parent,
  ) {
    window.addEventListener("message", (e) => {
      if (e.source !== this.target) return;
      this.receive(e.data);
    });
  }

  private post(msg: Record<string, unknown>): void {
    this.target.postMessage({ jsonrpc: "2.0", ...msg }, "*");
  }

  request<T = unknown>(method: string, params: unknown, timeoutMs = 30_000): Promise<T> {
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method}: no answer from the host in ${timeoutMs / 1000} s`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.post({ id, method, params });
    });
  }

  notify(method: string, params: unknown = {}): void {
    this.post({ method, params });
  }

  private receive(data: unknown): void {
    if (typeof data !== "object" || data === null) return;
    const m = data as { jsonrpc?: string; id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { message?: string } };
    if (m.jsonrpc !== "2.0") return;
    if (m.method === undefined && m.id !== undefined) {
      const p = this.pending.get(m.id as number);
      if (!p) return;
      this.pending.delete(m.id as number);
      clearTimeout(p.timer);
      if (m.error) p.reject(new HostRefused(m.error.message ?? "the host refused"));
      else p.resolve(m.result);
      return;
    }
    const params = (m.params ?? {}) as Record<string, unknown>;
    switch (m.method) {
      case "ui/notifications/tool-input":
        this.handlers.onToolInput?.((params["arguments"] as Record<string, unknown> | undefined) ?? {});
        break;
      case "ui/notifications/tool-result":
        this.handlers.onToolResult?.(params as CallToolResult);
        break;
      case "ui/notifications/host-context-changed":
        this.context = { ...this.context, ...(params as HostContext) };
        this.handlers.onContext?.(this.context);
        break;
      case "ui/resource-teardown":
        this.handlers.onTeardown?.();
        if (m.id !== undefined) this.post({ id: m.id, result: {} });
        break;
      case "ping":
        if (m.id !== undefined) this.post({ id: m.id, result: {} });
        break;
      default:
        // A request the view does not answer: say so, so the host does not wait for it.
        if (m.id !== undefined && m.method !== undefined) this.post({ id: m.id, error: { code: -32601, message: `no method ${m.method}` } });
    }
  }

  /** ui/initialize, then ui/notifications/initialized: the host's context and capabilities. */
  async connect(appInfo: { name: string; version: string }, displayModes: DisplayMode[]): Promise<void> {
    const r = await this.request<{ hostContext?: HostContext; hostCapabilities?: HostCapabilities }>(
      "ui/initialize",
      { appInfo, appCapabilities: { availableDisplayModes: displayModes }, protocolVersion: PROTOCOL_VERSION },
      10_000,
    );
    this.context = r?.hostContext ?? {};
    this.capabilities = r?.hostCapabilities ?? {};
    this.connected = true;
    this.notify("ui/notifications/initialized");
    this.handlers.onContext?.(this.context);
  }

  callTool(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    return this.request<CallToolResult>("tools/call", { name, arguments: args }, 60_000);
  }

  /** Replaces what the view told the model before (null: tells it nothing any more); the host sends it with the user's
   *  next message. */
  updateModelContext(text: string | null, structuredContent?: Record<string, unknown>): Promise<unknown> {
    return this.request("ui/update-model-context", { ...(text === null ? {} : { content: [{ type: "text", text }] }), ...(structuredContent ? { structuredContent } : {}) });
  }

  /** Asks for a display mode. The host answers the one it set, which a host need not tell by a context change too. */
  async requestDisplayMode(mode: DisplayMode): Promise<void> {
    const r = await this.request<{ mode?: DisplayMode } | undefined>("ui/request-display-mode", { mode });
    if (!r?.mode || r.mode === this.context.displayMode) return;
    this.context = { ...this.context, displayMode: r.mode };
    this.handlers.onContext?.(this.context);
  }

  sizeChanged(height: number): void {
    this.notify("ui/notifications/size-changed", { height: Math.round(height) });
  }
}
