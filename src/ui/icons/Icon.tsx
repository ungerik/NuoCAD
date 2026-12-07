// <Icon id="extrude" size={26} />: a vendored solidcraft icon master (src/ui/assets/icons) in the current theme.
// Ported from crates/ui-egui/src/icons.rs and icon_svg.rs: masters in svg/{model,flat,workspace}, a `small/` variant
// replaces the master at 24 px and below, and the app bar always paints dark icons. A master upstream's brand licence
// keeps out (src/ui/assets/icons/SOURCE.md) is drawn from NuoCAD's own (src/ui/assets/icons-nuocad) when it has one;
// a vendored master always wins, so vendoring one later replaces NuoCAD's drawing.

import { memo } from "react";
import { useStore } from "../store";
import { ICON_TABLES, renderIcon, resolveIcon, type Accent } from "./render";

// Vite needs each glob's options as a literal.
const vendored = import.meta.glob("../assets/icons/svg/*/*.svg", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const own = import.meta.glob("../assets/icons-nuocad/svg/*/*.svg", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const masters = new Map<string, string>();
const small = new Map<string, string>();
for (const [path, svg] of [...Object.entries(own), ...Object.entries(vendored)]) {
  const m = /svg\/(model|flat|workspace|small)\/([^/]+)\.svg$/.exec(path);
  if (!m) continue;
  (m[1] === "small" ? small : masters).set(m[2]!, svg);
}
const cache = new Map<string, string>();
let uid = 0;

function svgFor(id: string, dark: boolean, px: number, accent?: Accent): string {
  const key = `${id}|${dark}|${px <= 24}|${accent ?? ""}`;
  let svg = cache.get(key);
  if (!svg) {
    const r = resolveIcon(id, ICON_TABLES);
    const raw = (px <= 24 ? small.get(r.master) : undefined) ?? masters.get(r.master) ?? masters.get("placeholder") ?? "";
    const acc = accent ?? r.accent;
    svg = renderIcon(raw, { dark, uid: `i${++uid}`, ...(acc ? { accent: acc } : {}) });
    cache.set(key, svg);
  }
  return svg;
}

export interface IconProps {
  readonly id: string;
  readonly size: number;
  /** Force a theme (the app bar always paints dark: icons.rs:39-47). */
  readonly dark?: boolean;
  readonly accent?: Accent;
  readonly opacity?: number;
  readonly title?: string;
}

export const Icon = memo(function Icon({ id, size, dark, accent, opacity, title }: IconProps) {
  const theme = useStore((s) => s.theme);
  const html = svgFor(id, dark ?? theme === "dark", size, accent);
  return (
    <span
      className="icon"
      title={title}
      // A picture beside its label: assistive technology reads the label (or the button's name), not the drawing.
      aria-hidden={title ? undefined : true}
      role={title ? "img" : undefined}
      aria-label={title}
      style={{ width: size, height: size, opacity: opacity ?? 1 }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});
