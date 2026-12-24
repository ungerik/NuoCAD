// A list menu a command opens to ask which of several things it means (ui-egui lib.rs open_choice_menu): Edit Sketch
// with no one sketch picked lists the design's sketches by name (upstream ab665ee3b, #9705).
// Upstream read at solidcraft 578451de (ATTRIBUTION.md).

import { create } from "zustand";
import { reloadOnHotUpdate } from "../hot";
import { onDesignLeft } from "../store";
import { Menu, type MenuItem } from "./Menu";

export const useChoiceMenu = create<{ at: { x: number; y: number }; items: readonly MenuItem[] } | null>()(() => null);

onDesignLeft(() => useChoiceMenu.setState(null, true));
// It subscribes at load: a hot update reloads the page rather than subscribing twice (hot.ts).
reloadOnHotUpdate(import.meta.hot);

export function ChoiceMenu() {
  const menu = useChoiceMenu();
  if (!menu) return null;
  return <Menu x={menu.at.x} y={menu.at.y} items={menu.items} onClose={() => useChoiceMenu.setState(null, true)} />;
}
