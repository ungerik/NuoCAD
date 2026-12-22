// Base UI NumberField primitive with tabular numerals and optional scrub area for CAD dimensions/angles/counts.

import { NumberField as BaseNumberField } from "@base-ui/react/number-field";
import { Minus, Plus } from "lucide-react";
import type * as React from "react";
import { cn } from "../../lib/cn.js";

export function NumberField({ className, ...props }: React.ComponentProps<typeof BaseNumberField.Root>) {
  return <BaseNumberField.Root data-slot="number-field" className={cn("flex flex-col gap-1", className)} {...props} />;
}

export function NumberFieldScrubArea({ className, ...props }: React.ComponentProps<typeof BaseNumberField.ScrubArea>) {
  return (
    <BaseNumberField.ScrubArea
      data-slot="number-field-scrub-area"
      className={cn("inline-flex cursor-ew-resize items-center gap-1 select-none", className)}
      {...props}
    />
  );
}

export function NumberFieldGroup({ className, ...props }: React.ComponentProps<typeof BaseNumberField.Group>) {
  return (
    <BaseNumberField.Group
      data-slot="number-field-group"
      className={cn(
        "flex h-7 items-center overflow-hidden rounded-[var(--control-radius)] border border-input bg-card text-xs text-foreground shadow-xs/5 transition-colors",
        "focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30",
        className,
      )}
      {...props}
    />
  );
}

export function NumberFieldInput({ className, ...props }: React.ComponentProps<typeof BaseNumberField.Input>) {
  return (
    <BaseNumberField.Input
      data-slot="number-field-input"
      className={cn(
        "cad-num tabular-nums h-full w-full min-w-0 bg-transparent px-2 text-right text-xs text-foreground outline-none",
        "disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export function NumberFieldDecrement({ className, children, ...props }: React.ComponentProps<typeof BaseNumberField.Decrement>) {
  return (
    <BaseNumberField.Decrement
      data-slot="number-field-decrement"
      className={cn(
        "flex h-full w-6 shrink-0 cursor-pointer items-center justify-center border-r border-border text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40",
        className,
      )}
      {...props}
    >
      {children ?? <Minus className="size-3" />}
    </BaseNumberField.Decrement>
  );
}

export function NumberFieldIncrement({ className, children, ...props }: React.ComponentProps<typeof BaseNumberField.Increment>) {
  return (
    <BaseNumberField.Increment
      data-slot="number-field-increment"
      className={cn(
        "flex h-full w-6 shrink-0 cursor-pointer items-center justify-center border-l border-border text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40",
        className,
      )}
      {...props}
    >
      {children ?? <Plus className="size-3" />}
    </BaseNumberField.Increment>
  );
}
