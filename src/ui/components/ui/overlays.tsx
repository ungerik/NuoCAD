// Base UI Popover, Menu, Select, Tooltip, Tabs, Collapsible, and ScrollArea primitives (T3 Code / coss style).

import { Collapsible as BaseCollapsible } from "@base-ui/react/collapsible";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import { Popover as BasePopover } from "@base-ui/react/popover";
import { ScrollArea as BaseScrollArea } from "@base-ui/react/scroll-area";
import { Select as BaseSelect } from "@base-ui/react/select";
import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import { Check, ChevronDown } from "lucide-react";
import type * as React from "react";
import { cn } from "../../lib/cn.js";
import { usePortalContainer } from "./portal.js";

/* ---- Popover ---- */
export const Popover = BasePopover.Root;
export const PopoverTrigger = BasePopover.Trigger;
export const PopoverClose = BasePopover.Close;

export function PopoverPopup({
  className,
  sideOffset = 6,
  align = "start",
  children,
  ...props
}: React.ComponentProps<typeof BasePopover.Popup> & {
  readonly sideOffset?: number;
  readonly align?: "start" | "center" | "end";
}) {
  const container = usePortalContainer();
  return (
    <BasePopover.Portal {...(container ? { container } : {})}>
      <BasePopover.Positioner sideOffset={sideOffset} align={align} className="z-50">
        <BasePopover.Popup
          data-slot="popover-popup"
          className={cn(
            "nuocad-root min-w-44 rounded-lg border border-border bg-popover p-2 text-popover-foreground shadow-lg outline-none",
            "origin-[var(--transform-origin)] transition-[transform,opacity] duration-100 data-[starting-style]:scale-97 data-[starting-style]:opacity-0 data-[ending-style]:scale-97 data-[ending-style]:opacity-0",
            className,
          )}
          {...props}
        >
          {children}
        </BasePopover.Popup>
      </BasePopover.Positioner>
    </BasePopover.Portal>
  );
}

/* ---- Menu ---- */
export const Menu = BaseMenu.Root;
export const MenuTrigger = BaseMenu.Trigger;
export const MenuGroup = BaseMenu.Group;

export function MenuPopup({
  className,
  sideOffset = 4,
  align = "start",
  children,
  ...props
}: React.ComponentProps<typeof BaseMenu.Popup> & {
  readonly sideOffset?: number;
  readonly align?: "start" | "center" | "end";
}) {
  const container = usePortalContainer();
  return (
    <BaseMenu.Portal {...(container ? { container } : {})}>
      <BaseMenu.Positioner sideOffset={sideOffset} align={align} className="z-50">
        <BaseMenu.Popup
          data-slot="menu-popup"
          className={cn(
            "nuocad-root min-w-48 max-h-[calc(100vh-16px)] overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-xl outline-none",
            "origin-[var(--transform-origin)] transition-[transform,opacity] duration-100 data-[starting-style]:scale-97 data-[starting-style]:opacity-0 data-[ending-style]:scale-97 data-[ending-style]:opacity-0",
            className,
          )}
          {...props}
        >
          {children}
        </BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

export function MenuItem({ className, ...props }: React.ComponentProps<typeof BaseMenu.Item>) {
  return (
    <BaseMenu.Item
      data-slot="menu-item"
      className={cn(
        "flex h-7 cursor-default items-center gap-2 rounded-md px-2 text-xs text-popover-foreground outline-none select-none",
        "data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-45",
        className,
      )}
      {...props}
    />
  );
}

export function MenuSeparator({ className, ...props }: React.ComponentProps<typeof BaseMenu.Separator>) {
  return <BaseMenu.Separator data-slot="menu-separator" className={cn("my-1 h-px bg-border", className)} {...props} />;
}

export function MenuGroupLabel({ className, ...props }: React.ComponentProps<typeof BaseMenu.GroupLabel>) {
  return (
    <BaseMenu.GroupLabel
      data-slot="menu-group-label"
      className={cn("px-2 py-1 text-3xs font-semibold tracking-wide text-muted-foreground uppercase", className)}
      {...props}
    />
  );
}

/* ---- Select ---- */
export const Select = BaseSelect.Root;
export const SelectValue = BaseSelect.Value;

export function SelectTrigger({ className, children, ...props }: React.ComponentProps<typeof BaseSelect.Trigger>) {
  return (
    <BaseSelect.Trigger
      data-slot="select-trigger"
      className={cn(
        "inline-flex h-7 w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-[var(--control-radius)] border border-input bg-card px-2 text-xs text-foreground shadow-xs/5 outline-none transition-colors",
        "hover:bg-accent/50 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-45",
        className,
      )}
      {...props}
    >
      <span className="truncate">{children}</span>
      <BaseSelect.Icon className="shrink-0 text-muted-foreground">
        <ChevronDown className="size-3.5" />
      </BaseSelect.Icon>
    </BaseSelect.Trigger>
  );
}

export function SelectPopup({ className, children, ...props }: React.ComponentProps<typeof BaseSelect.Popup>) {
  const container = usePortalContainer();
  return (
    <BaseSelect.Portal {...(container ? { container } : {})}>
      <BaseSelect.Positioner sideOffset={4} className="z-50">
        <BaseSelect.Popup
          data-slot="select-popup"
          className={cn(
            "nuocad-root min-w-[var(--anchor-width)] max-h-72 overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-xl outline-none",
            className,
          )}
          {...props}
        >
          {children}
        </BaseSelect.Popup>
      </BaseSelect.Positioner>
    </BaseSelect.Portal>
  );
}

export function SelectItem({ className, children, ...props }: React.ComponentProps<typeof BaseSelect.Item>) {
  return (
    <BaseSelect.Item
      data-slot="select-item"
      className={cn(
        "flex h-7 cursor-default items-center gap-2 rounded-md px-2 text-xs text-popover-foreground outline-none select-none",
        "data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-45",
        className,
      )}
      {...props}
    >
      <BaseSelect.ItemIndicator className="flex size-3.5 shrink-0 items-center justify-center text-primary">
        <Check className="size-3" />
      </BaseSelect.ItemIndicator>
      <BaseSelect.ItemText className="truncate">{children}</BaseSelect.ItemText>
    </BaseSelect.Item>
  );
}

/* ---- Tooltip ---- */
export const TooltipProvider = BaseTooltip.Provider;
export const Tooltip = BaseTooltip.Root;
export const TooltipTrigger = BaseTooltip.Trigger;

export function TooltipPopup({
  className,
  sideOffset = 6,
  children,
  ...props
}: React.ComponentProps<typeof BaseTooltip.Popup> & { readonly sideOffset?: number }) {
  const container = usePortalContainer();
  return (
    <BaseTooltip.Portal {...(container ? { container } : {})}>
      <BaseTooltip.Positioner sideOffset={sideOffset} className="z-50">
        <BaseTooltip.Popup
          data-slot="tooltip-popup"
          className={cn(
            "nuocad-root max-w-72 rounded-md border border-border bg-popover px-2.5 py-1.5 text-2xs text-popover-foreground shadow-md",
            "transition-opacity duration-100 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0",
            className,
          )}
          {...props}
        >
          {children}
        </BaseTooltip.Popup>
      </BaseTooltip.Positioner>
    </BaseTooltip.Portal>
  );
}

/* ---- Tabs ---- */
export const Tabs = BaseTabs.Root;
export const TabsPanel = BaseTabs.Panel;

export function TabsList({ className, ...props }: React.ComponentProps<typeof BaseTabs.List>) {
  return (
    <BaseTabs.List
      data-slot="tabs-list"
      className={cn("inline-flex items-center gap-0.5 rounded-lg border border-border bg-muted p-0.5", className)}
      {...props}
    />
  );
}

export function TabsTab({ className, ...props }: React.ComponentProps<typeof BaseTabs.Tab>) {
  return (
    <BaseTabs.Tab
      data-slot="tabs-tab"
      className={cn(
        "inline-flex h-6 cursor-pointer items-center justify-center rounded-md px-2.5 text-xs font-medium text-muted-foreground outline-none transition-colors",
        "hover:text-foreground data-[selected]:bg-card data-[selected]:text-foreground data-[selected]:shadow-xs focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
      {...props}
    />
  );
}

/* ---- Collapsible ---- */
export const Collapsible = BaseCollapsible.Root;

export function CollapsibleTrigger({ ...props }: React.ComponentProps<typeof BaseCollapsible.Trigger>) {
  return <BaseCollapsible.Trigger data-slot="collapsible-trigger" {...props} />;
}

export function CollapsiblePanel({ ...props }: React.ComponentProps<typeof BaseCollapsible.Panel>) {
  return <BaseCollapsible.Panel data-slot="collapsible-panel" {...props} />;
}

/* ---- ScrollArea ---- */
export function ScrollArea({ className, children, ...props }: React.ComponentProps<typeof BaseScrollArea.Root>) {
  return (
    <BaseScrollArea.Root data-slot="scroll-area" className={cn("relative overflow-hidden", className)} {...props}>
      <BaseScrollArea.Viewport className="size-full overflow-auto">{children}</BaseScrollArea.Viewport>
      <BaseScrollArea.Scrollbar
        data-slot="scroll-area-scrollbar"
        orientation="vertical"
        className="flex w-2 touch-none p-0.5 opacity-0 transition-opacity hover:opacity-100 data-[hovering]:opacity-100 data-[scrolling]:opacity-100"
      >
        <BaseScrollArea.Thumb data-slot="scroll-area-thumb" className="w-full rounded-full bg-[var(--app-scrollbar-thumb)]" />
      </BaseScrollArea.Scrollbar>
    </BaseScrollArea.Root>
  );
}
