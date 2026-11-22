// <Icon id="extrude" size={26} />: a vendored solidcraft icon master (src/ui/assets/icons) in the current theme.
// Ported from crates/ui-egui/src/icons.rs and icon_svg.rs: masters in svg/{model,flat,workspace}, a `small/` variant
// replaces the master at 24 px and below, and the app bar always paints dark icons.

import { memo } from "react";
import aliasesToml from "../assets/icons/aliases.toml?raw";
import paletteToml from "../assets/icons/palette.toml?raw";
import { useStore } from "../store";
import { parseIconTables, renderIcon, resolveIcon, type Accent } from "./render";

const files = import.meta.glob("../assets/icons/svg/*/*.svg", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const masters = new Map<string, string>();
const small = new Map<string, string>();
for (const [path, svg] of Object.entries(files)) {
  const m = /svg\/(model|flat|workspace|small)\/([^/]+)\.svg$/.exec(path);
  if (!m) continue;
  (m[1] === "small" ? small : masters).set(m[2]!, svg);
}
const tables = parseIconTables(aliasesToml, paletteToml);
const cache = new Map<string, string>();
let uid = 0;

function svgFor(id: string, dark: boolean, px: number, accent?: Accent): string {
  const key = `${id}|${dark}|${px <= 24}|${accent ?? ""}`;
  let svg = cache.get(key);
  if (!svg) {
    const r = resolveIcon(id, tables);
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
