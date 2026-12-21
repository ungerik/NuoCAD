// Collapsible, resizable right-hand side dock (Stage T5 of docs/plans/2026-12-21-t3-ui-stack-and-themes.md):
// stays unmounted until an embedded chat harness (or host panel) opens it, reserving the clean flex slot beside
// Viewport using T3 Code's sidebar/message/code semantic CSS tokens.
//
// Future T3 Code chat component porting checklist (MIT, pingdotgg/t3code `apps/web/src/components/`):
//   Port into this dock (uses `data-chat-header=""` and `data-workspace-area="conversation"` slots below):
//     - Message timeline: `chat/MessagesTimeline.tsx`, `chat/ExpandedImagePreview.tsx` (virtualized list + image lightbox)
//     - Markdown / code / math: `ChatMarkdown.tsx`, `CodeBlock.tsx` (reads `--code-background`, `--code-foreground`, `--ui-border` / `--color-border`)
//     - Tool-call cards: `chat/ToolCallCard.tsx` (reads `--app-theme-surface-raised`, `--ui-border` / `--color-border`, `--muted-foreground`)
//     - Prompt composer: `chat/PromptInput.tsx` (TipTap + `@` mentions wired to NuoCAD bodies, sketches, parameters, faces)
//     - Message bubbles: user/assistant surfaces read `--message-surface`, `--message-foreground`, `--message-action`, `--message-action-foreground`, `--message-action-hover`
//   Leave out when porting:
//     - Electron desktop bridge, WebSocket/RPC transport, git diff viewer, worktree/branch controls, terminal drawer,
//       and any T3 Code branding/logos/names (see `TRADEMARK.md` / `ATTRIBUTION.md`).

import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { create } from "zustand";
import { Button } from "../components/ui/button.js";

const MIN_WIDTH = 260;
const MAX_WIDTH = 560;
const DEFAULT_WIDTH = 360;

export interface SideDockState {
  readonly open: boolean;
  readonly width: number;
  readonly title: string;
  readonly content: ReactNode | null;
  setOpen(open: boolean): void;
  setWidth(width: number): void;
  setPanel(panel: { readonly title?: string; readonly content: ReactNode | null; readonly open?: boolean }): void;
}

export const useSideDock = create<SideDockState>()((set) => ({
  open: false,
  width: DEFAULT_WIDTH,
  title: "Assistant",
  content: null,
  setOpen: (open) => set({ open }),
  setWidth: (width) => set({ width: Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(width))) }),
  setPanel: ({ title, content, open }) =>
    set((s) => ({
      content,
      title: title ?? s.title,
      open: open ?? content !== null,
    })),
}));

export function SideDock() {
  const { open, width, title, content, setOpen, setWidth } = useSideDock();
  const stopResizeRef = useRef<(() => void) | null>(null);

  useEffect(() => () => stopResizeRef.current?.(), []);

  useEffect(() => {
    if (!open || content === null) stopResizeRef.current?.();
  }, [open, content]);

  if (!open || content === null) return null;

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    stopResizeRef.current?.();
    const startX = e.clientX;
    const startWidth = width;
    const onMove = (ev: PointerEvent) => setWidth(startWidth - (ev.clientX - startX));
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      if (stopResizeRef.current === stop) stopResizeRef.current = null;
    };
    stopResizeRef.current = stop;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };

  return (
    <aside
      data-slot="side-dock"
      aria-label={title}
      style={{ width }}
      className="relative flex h-full shrink-0 flex-col border-l border-sidebar-border bg-sidebar text-sidebar-foreground"
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={`Resize ${title} panel`}
        onPointerDown={startResize}
        className="absolute inset-y-0 left-0 z-10 w-1.5 cursor-ew-resize transition-colors hover:bg-primary/30"
      />
      <div
        data-chat-header=""
        className="flex h-9 shrink-0 items-center justify-between border-b border-sidebar-border px-3"
      >
        <span className="truncate text-xs font-semibold text-foreground">{title}</span>
        <Button
          variant="ghost-muted"
          size="icon-xs"
          aria-label={`Close ${title}`}
          title="Close"
          onClick={() => setOpen(false)}
        >
          <X className="size-3.5" />
        </Button>
      </div>
      <div data-workspace-area="conversation" className="min-h-0 flex-1 overflow-y-auto bg-background">
        {content}
      </div>
    </aside>
  );
}
