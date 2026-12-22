// Portal container context so Base UI portaled overlays (Dialog, AlertDialog, Sheet, Popover, Menu, Select, Combobox,
// Tooltip, Toast) render inside `.nuocad-root` when mounted inside an embedding host, preserving scoped CSS isolation.

import { createContext, useContext } from "react";

const PortalContainerContext = createContext<HTMLElement | null>(null);

export const PortalContainerProvider = PortalContainerContext.Provider;

export function usePortalContainer(): HTMLElement | null {
  return useContext(PortalContainerContext);
}
