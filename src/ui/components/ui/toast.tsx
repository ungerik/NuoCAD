// Base UI Toast primitive (coss / T3 Code styling).

import { Toast as BaseToast } from "@base-ui/react/toast";
import { X } from "lucide-react";
import type * as React from "react";
import { cn } from "../../lib/cn.js";
import { usePortalContainer } from "./portal.js";

export const ToastProvider = BaseToast.Provider;
export const useToastManager = BaseToast.useToastManager;
export const createToastManager = BaseToast.createToastManager;

export function ToastViewport({ className, ...props }: React.ComponentProps<typeof BaseToast.Viewport>) {
  const container = usePortalContainer();
  return (
    <BaseToast.Portal {...(container ? { container } : {})}>
      <BaseToast.Viewport
        data-slot="toast-viewport"
        className={cn(
          "nuocad-root fixed right-3 bottom-3 z-60 flex w-[min(92vw,22rem)] flex-col gap-2 outline-none",
          className,
        )}
        {...props}
      />
    </BaseToast.Portal>
  );
}

export function ToastRoot({ className, ...props }: React.ComponentProps<typeof BaseToast.Root>) {
  return (
    <BaseToast.Root
      data-slot="toast-root"
      className={cn(
        "relative flex items-start gap-2.5 rounded-lg border border-border bg-popover p-3 text-xs text-popover-foreground shadow-xl outline-none",
        "transition-[transform,opacity] duration-150 data-[starting-style]:translate-y-2 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0",
        className,
      )}
      {...props}
    />
  );
}

export function ToastContent({ className, ...props }: React.ComponentProps<typeof BaseToast.Content>) {
  return <BaseToast.Content data-slot="toast-content" className={cn("flex min-w-0 flex-1 flex-col gap-0.5", className)} {...props} />;
}

export function ToastTitle({ className, ...props }: React.ComponentProps<typeof BaseToast.Title>) {
  return <BaseToast.Title data-slot="toast-title" className={cn("text-xs font-semibold text-foreground", className)} {...props} />;
}

export function ToastDescription({ className, ...props }: React.ComponentProps<typeof BaseToast.Description>) {
  return (
    <BaseToast.Description
      data-slot="toast-description"
      className={cn("text-2xs text-muted-foreground", className)}
      {...props}
    />
  );
}

export function ToastAction({ className, ...props }: React.ComponentProps<typeof BaseToast.Action>) {
  return (
    <BaseToast.Action
      data-slot="toast-action"
      className={cn(
        "inline-flex h-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--control-radius)] border border-border bg-card px-2 text-2xs font-medium text-foreground hover:bg-accent",
        className,
      )}
      {...props}
    />
  );
}

export function ToastClose({ className, children, ...props }: React.ComponentProps<typeof BaseToast.Close>) {
  return (
    <BaseToast.Close
      data-slot="toast-close"
      aria-label="Dismiss"
      className={cn(
        "inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
      {...props}
    >
      {children ?? <X className="size-3" />}
    </BaseToast.Close>
  );
}
