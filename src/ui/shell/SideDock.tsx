// Collapsible, resizable right-hand side dock (Stage T5 of docs/plans/2026-12-21-t3-ui-stack-and-themes.md):
// stays unmounted until an embedded chat harness (or host panel) opens it, reserving the clean flex slot beside
// Viewport using T3 Code's sidebar/message/code semantic CSS tokens.

import { X } from "lucide-react";
import type { ReactNode } from "react";
import { create } from "zustand";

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
  if (!open || content === null) return null;

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = width;
    const onMove = (ev: PointerEvent) => setWidth(startWidth - (ev.clientX - startX));
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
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
        <button
          type="button"
          aria-label={`Close ${title}`}
          title="Close"
          onClick={() => setOpen(false)}
          className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-row-hover hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <div data-workspace-area="conversation" className="min-h-0 flex-1 overflow-y-auto bg-background">
        {content}
      </div>
    </aside>
  );
}
