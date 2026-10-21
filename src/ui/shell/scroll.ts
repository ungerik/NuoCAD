// A strip wider than its place (the toolbar's panels, the timeline) scrolls sideways with a plain vertical mouse wheel
// too, not only Shift + wheel (egui always_scroll_the_only_direction; upstream timeline #3356).

export function scrollSideways(e: { readonly deltaX: number; readonly deltaY: number; readonly currentTarget: { scrollLeft: number } }): void {
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
}
