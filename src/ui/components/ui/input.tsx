// Base UI styled text inputs and textarea (T3 Code / coss style).

import type * as React from "react";
import { cn } from "../../lib/cn.js";

export interface InputProps extends React.ComponentProps<"input"> {
  readonly numeric?: boolean | undefined;
  readonly unstyled?: boolean | undefined;
}

export function Input({ className, numeric, unstyled, type = "text", ...props }: InputProps) {
  return (
    <input
      data-slot="input"
      type={type}
      className={
        unstyled
          ? cn(numeric && "cad-num tabular-nums", className)
          : cn(
              "flex h-7 w-full min-w-0 rounded-[var(--control-radius)] border border-input bg-card px-2 text-xs text-foreground shadow-xs/5 outline-none transition-colors",
              "placeholder:text-placeholder hover:border-border focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30",
              "disabled:cursor-not-allowed disabled:opacity-50",
              numeric && "cad-num tabular-nums",
              className,
            )
      }
      {...props}
    />
  );
}

export function Textarea({
  className,
  unstyled,
  ...props
}: React.ComponentProps<"textarea"> & { readonly unstyled?: boolean | undefined }) {
  return (
    <textarea
      data-slot="textarea"
      className={
        unstyled
          ? className
          : cn(
              "flex min-h-16 w-full rounded-[var(--control-radius)] border border-input bg-card px-2.5 py-1.5 text-xs text-foreground shadow-xs/5 outline-none transition-colors",
              "placeholder:text-placeholder hover:border-border focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30",
              "disabled:cursor-not-allowed disabled:opacity-50",
              className,
            )
      }
      {...props}
    />
  );
}

export function InputGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="input-group"
      className={cn(
        "flex h-7 items-center overflow-hidden rounded-[var(--control-radius)] border border-input bg-card text-xs text-foreground shadow-xs/5 transition-colors",
        "focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30",
        className,
      )}
      {...props}
    />
  );
}

export function InputGroupInput({ className, numeric, type = "text", ...props }: InputProps) {
  return (
    <input
      data-slot="input-group-input"
      type={type}
      className={cn(
        "h-full w-full min-w-0 flex-1 bg-transparent px-2 text-xs text-foreground outline-none placeholder:text-placeholder disabled:cursor-not-allowed disabled:opacity-50",
        numeric && "cad-num tabular-nums",
        className,
      )}
      {...props}
    />
  );
}

export function InputGroupAddon({
  className,
  align = "inline-end",
  ...props
}: React.ComponentProps<"span"> & { readonly align?: "inline-start" | "inline-end" }) {
  return (
    <span
      data-slot="input-group-addon"
      data-align={align}
      className={cn(
        "inline-flex h-full shrink-0 items-center px-2 text-2xs text-muted-foreground select-none",
        align === "inline-start" ? "border-r border-border" : "border-l border-border",
        className,
      )}
      {...props}
    />
  );
}
