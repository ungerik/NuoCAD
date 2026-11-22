// The markup an icon master may carry (TODOS "Allowlist the vendored icon markup"). The masters are copied from another
// repository and injected as HTML (Icon.tsx), so only drawing gets through: geometry elements, groups, masks and clip
// paths, with paint, geometry and transform attributes, and `url(#id)` references to the icon's own masks and clips.
// Upstream rasterises them with usvg, which draws nothing else either. scripts/gen-ui-assets.ts refuses a master with
// anything else, and renderIcon draws such a master as nothing, so a pin move cannot bring script into the app's origin.

export const ICON_ELEMENTS: ReadonlySet<string> = new Set(["svg", "title", "g", "defs", "path", "circle", "ellipse", "line", "polyline", "polygon", "rect", "mask", "clipPath"]);

export const ICON_ATTRIBUTES: ReadonlySet<string> = new Set([
  // the root and references
  "xmlns", "viewBox", "id",
  // geometry
  "d", "cx", "cy", "r", "rx", "ry", "x", "y", "x1", "y1", "x2", "y2", "width", "height", "points", "pathLength",
  // paint
  "fill", "fill-rule", "fill-opacity", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-dasharray",
  "stroke-dashoffset", "stroke-miterlimit", "stroke-opacity", "opacity", "clip-rule", "vector-effect",
  // transforms, masks and clips
  "transform", "mask", "clip-path", "maskUnits", "maskContentUnits", "clipPathUnits",
]);

/** A value no attribute may hold: a reference to anything but an id in the same icon, an entity, markup. */
const BAD_VALUE = /url\(\s*(?!#[\w-]+\s*\))|[<>&]|javascript:/i;

/** What in `svg` is not on the allowlist, one line each; empty when the master is only drawing. */
export function iconMarkupProblems(svg: string): string[] {
  const problems: string[] = [];
  if (/<!--|<!\[CDATA\[|<!DOCTYPE|<\?|&/i.test(svg)) problems.push("a comment, CDATA section, doctype, processing instruction or entity");
  const TAG = /<\/?([^\s/>]+)([^>]*)>/g;
  for (const m of svg.matchAll(TAG)) {
    const [, name, attrs] = m as unknown as [string, string, string];
    if (!ICON_ELEMENTS.has(name)) problems.push(`element <${name}>`);
    if (m[0].startsWith("</")) continue;
    let left = attrs.replace(/\/\s*$/, "");
    for (const a of attrs.matchAll(/\s([^\s=]+)\s*=\s*"([^"]*)"/g)) {
      left = left.replace(a[0], "");
      if (!ICON_ATTRIBUTES.has(a[1]!)) problems.push(`attribute ${a[1]} on <${name}>`);
      else if (BAD_VALUE.test(a[2]!)) problems.push(`value ${a[1]}="${a[2]}" on <${name}>`);
    }
    if (left.trim()) problems.push(`unquoted or malformed attributes on <${name}>: ${left.trim()}`);
  }
  // A "<" or ">" left between the tags is markup the tags above did not read.
  if (/[<>]/.test(svg.replace(TAG, ""))) problems.push("a stray < or >");
  return problems;
}
