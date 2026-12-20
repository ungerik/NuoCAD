// Labels on a picture drawn without a browser (docs/plans/2026-12-18-agent-views.md, V4): a 5 × 7 pixel font of
// printable ASCII, drawn twice its size, on the dark pill the tab's labels have (ui/viewport/agentCanvas.ts writeLabel).
// A character outside ASCII draws as "?". Generated from pixel art; each glyph is 7 rows, base-32 digits, bit 4 the
// left column.

const GLYPHS = "00000004444404aaa0000aavavaa4fke5u4op248j3cik8lid44400002488842842224804lel40044v4400000c48000v00000000cc01248g0ehjlphe4c4444eeh1248vv2421he26aiv22vgu11he68guhhev124888ehhehheehhf12c0cc0cc00cc0c48248g84200v0v008421248eh12404eh1dlleehhvhhhuhhuhhuehggghesihhhisvgguggvvggugggehgnhhfhhhvhhhe44444e72222ichikokihggggggvhrllhhhhhpljhhehhhhheuhhugggehhhliduhhukihfgge11uv444444hhhhhhehhhhha4hhhlllahha4ahhhha4444v1248gve88888e0g84210e22222e4ah0000000000v842000000e1fhfggmphhu00egghe11djhhf00ehvge698s8880fhhf1eggmphhh40c444e20622icggikokio88888600qllhh00mphhh00ehhhe00uhugg00djf1100mpggg00ege1u88s889600hhhjd00hhha400hhlla00ha4ah00hhf1e00v248v244844244444448442448008l200";
const DIGITS = "0123456789abcdefghijklmnopqrstuv";
/** Each font pixel as SCALE × SCALE picture pixels; a glyph's advance is 6 font pixels. */
const SCALE = 2;
const ADVANCE = 6 * SCALE;

/** RGBA pixels of a picture, top row first. */
export interface Rgba {
  readonly data: Uint8Array;
  readonly width: number;
  readonly height: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Whether font pixel (col, row) of `ch` is set. */
function lit(ch: string, col: number, row: number): boolean {
  const c = ch.charCodeAt(0);
  const i = c >= 32 && c < 127 ? c - 32 : "?".charCodeAt(0) - 32;
  return ((DIGITS.indexOf(GLYPHS[i * 7 + row]!) >> (4 - col)) & 1) === 1;
}

/** `rgb` over the pixel at (x, y) with opacity `a` (0 to 1). */
export function blend(img: Rgba, x: number, y: number, rgb: readonly [number, number, number], a: number): void {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const o = 4 * (y * img.width + x);
  for (let k = 0; k < 3; k++) img.data[o + k] = Math.round(img.data[o + k]! * (1 - a) + rgb[k]! * a);
  img.data[o + 3] = Math.max(img.data[o + 3]!, Math.round(255 * a));
}

/** The width in pixels `text` takes. */
export function textWidth(text: string): number {
  return [...text].length * ADVANCE - SCALE;
}

/** Writes `text` at `at` (its middle) on a dark pill, and adds the pill to `taken`; false, writing nothing, when the
 *  pill would overlap one already written. */
export function writeLabel(img: Rgba, text: string, at: readonly [number, number], taken: Box[]): boolean {
  const tw = textWidth(text);
  const box: Box = { x: Math.round(at[0] - tw / 2 - 5), y: Math.round(at[1] - 9), w: tw + 10, h: 18 };
  box.x = Math.max(0, Math.min(img.width - box.w, box.x));
  box.y = Math.max(0, Math.min(img.height - box.h, box.y));
  if (taken.some((t) => box.x < t.x + t.w && t.x < box.x + box.w && box.y < t.y + t.h && t.y < box.y + box.h)) return false;
  taken.push(box);
  const r = 4;
  for (let y = 0; y < box.h; y++)
    for (let x = 0; x < box.w; x++) {
      // Rounded corners: outside a corner's quarter circle stays as it is.
      const cx = x < r ? r - x - 0.5 : x >= box.w - r ? x - (box.w - r) + 0.5 : 0, cy = y < r ? r - y - 0.5 : y >= box.h - r ? y - (box.h - r) + 0.5 : 0;
      if (cx > 0 && cy > 0 && Math.hypot(cx, cy) > r) continue;
      blend(img, box.x + x, box.y + y, [20, 22, 26], 0.82);
    }
  const x0 = box.x + 5, y0 = box.y + 2;
  [...text].forEach((ch, i) => {
    for (let row = 0; row < 7; row++)
      for (let col = 0; col < 5; col++) {
        if (!lit(ch, col, row)) continue;
        for (let dy = 0; dy < SCALE; dy++) for (let dx = 0; dx < SCALE; dx++) blend(img, x0 + i * ADVANCE + col * SCALE + dx, y0 + row * SCALE + dy, [255, 255, 255], 1);
      }
  });
  return true;
}
