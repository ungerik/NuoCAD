// Editor shortcuts and voice bindings run during capture, before a viewer can stop the event.
export function inViewer(e: Event): boolean {
  return Boolean((e.target as Element | null)?.closest?.("[data-nuocad-viewer]"));
}
