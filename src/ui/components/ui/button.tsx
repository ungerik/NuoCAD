// Adapted from pingdotgg/t3code apps/web/src/components/ui/button.tsx at 76143fe6955ccdf69291a425d65910d0c06019c3
// (MIT License; see NOTICE and ATTRIBUTION.md).

import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "../../lib/cn.js";

export const buttonVariants = cva(
  "relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--control-radius)] border text-xs font-medium outline-none transition-colors select-none disabled:pointer-events-none disabled:opacity-45 focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-offset-1 focus-visible:ring-offset-background [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "border-primary bg-primary text-primary-foreground shadow-xs hover:bg-primary/90 active:bg-primary/85",
        outline:
          "border-border bg-card text-foreground shadow-xs/5 hover:bg-accent hover:text-accent-foreground",
        secondary:
          "border-border/70 bg-secondary text-secondary-foreground hover:bg-accent hover:text-accent-foreground",
        ghost:
          "border-transparent bg-transparent text-foreground hover:bg-accent hover:text-accent-foreground data-[pressed]:bg-accent",
        "ghost-muted":
          "border-transparent bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
        destructive:
          "border-destructive bg-destructive text-destructive-foreground shadow-xs hover:bg-destructive/90",
        "destructive-outline":
          "border-border bg-card text-destructive hover:border-destructive/40 hover:bg-error-surface",
        link: "border-transparent text-primary underline-offset-4 hover:underline",
        unstyled: "",
      },
      size: {
        xs: "h-6 px-2 text-2xs",
        sm: "h-7 px-2.5 text-xs",
        default: "h-8 px-3 text-xs",
        "icon-xs": "size-6 p-0",
        "icon-sm": "size-7 p-0",
        icon: "size-8 p-0",
        unstyled: "",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "sm",
    },
  },
);

export interface ButtonProps extends useRender.ComponentProps<"button">, VariantProps<typeof buttonVariants> {}

export function Button({ className, variant, size, render, ...props }: ButtonProps): React.ReactElement {
  const defaultProps = {
    "data-slot": "button",
    type: render ? undefined : ("button" as const),
    className: variant === "unstyled" ? className : cn(buttonVariants({ variant, size }), className),
  };
  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(defaultProps, props),
    ...(render ? { render } : {}),
  });
}
