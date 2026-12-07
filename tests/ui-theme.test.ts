// The theme tokens: scripts/gen-theme-tokens.ts reads upstream's crates/theme/src/palettes.rs (Tokens::light, a struct
// literal, and Tokens::dark, assignments on top of it) into src/ui/generated/theme-tokens.json, which src/ui/theme.ts
// serves to the shell (CSS variables) and the viewport. Oracle values are upstream's at 54dafd85.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cssColour, themeTokens } from "../scripts/gen-theme-tokens";
import generated from "../src/ui/generated/theme-tokens.json";
import { cssVariables, FIXED, THEMES } from "../src/ui/theme";

/** A palettes.rs in miniature, with every form of value the reader takes and one it does not. */
const PALETTES = `
pub mod icon_strokes {
    pub const SKETCH_PRIMARY: [[u8; 3]; 2] = [[5, 127, 69], [18, 141, 69]];
}
use icon_strokes as strokes;
impl Tokens {
    pub const fn light() -> Tokens {
        Tokens {
            highlights: [
                Color32::from_rgb(190, 45, 45),
                Color32::from_rgb(0x1F, 0x4E, 0x8F),
            ],
            borders: crate::Borders::LEGACY,
            space_2: 2.0,
            radius_sm: 4,
            text: Color32::from_rgb(38, 42, 50), // a comment, with a comma
            hover: Color32::from_rgba_unmultiplied_const(75, 129, 253, 48),
            sketch_accent: icon_primary(strokes::SKETCH_PRIMARY[0]),
            middle: None,
            icons: IconColors { highlight: Color32::WHITE, halo: Color32::from_black_alpha(150) },
            label: Color32::BLACK,
        }
    }
    pub const fn dark() -> Tokens {
        let mut t = Tokens::light();
        t.text = Color32::from_rgb(222, 226, 232);
        t.label = t.text;
        t.sketch_accent = icon_primary(strokes::SKETCH_PRIMARY[1]);
        t
    }
}`;

describe("the token reader (scripts/gen-theme-tokens.ts)", () => {
  const t = themeTokens(PALETTES);

  it("reads light's struct literal: colours, numbers, lists, structs and None", () => {
    expect(t.light).toEqual({
      highlights: ["#be2d2d", "#1f4e8f"],
      space_2: 2,
      radius_sm: 4,
      text: "#262a32",
      hover: "rgba(75,129,253,0.188)",
      sketch_accent: "#057f45",
      middle: null,
      icons: { highlight: "#ffffff", halo: "rgba(0,0,0,0.588)" },
      label: "#000000",
    });
  });

  it("applies dark's assignments in order, a token read after it is set", () => {
    expect(t.dark).toEqual({ ...t.light, text: "#dee2e8", label: "#dee2e8", sketch_accent: "#128d45" });
  });

  it("names what it cannot evaluate instead of guessing", () => {
    expect(t.notTaken).toEqual({ borders: "crate::Borders::LEGACY" });
  });

  it("writes egui's unmultiplied alpha as CSS rgba", () => {
    expect(cssColour(255, 255, 255, 28)).toBe("rgba(255,255,255,0.11)");
    expect(cssColour(1, 2, 3)).toBe("#010203");
  });
});

describe("the generated tokens", () => {
  it("are upstream's 271 fields at the pin, but two constants defined outside palettes.rs", () => {
    const ledger = JSON.parse(readFileSync(join(import.meta.dirname, "../docs/solidcraft-port-ledger.json"), "utf8")) as { pin: string };
    expect(generated.sha).toBe(ledger.pin);
    expect(Object.keys(generated.light)).toHaveLength(269);
    expect(Object.keys(generated.dark)).toEqual(Object.keys(generated.light));
    expect(Object.keys(generated.notTaken).sort()).toEqual(["analysis", "borders"]);
  });

  it("carry upstream's values (palettes.rs at 54dafd85)", () => {
    // light() :24-342, dark() :343-519.
    expect([THEMES.light.panel, THEMES.dark.panel]).toEqual(["#fafbfc", "#272b34"]);
    expect([THEMES.light.toolbar, THEMES.dark.toolbar]).toEqual(["#f6f7f9", "#272b34"]);
    expect([THEMES.light.dimension, THEMES.dark.dimension]).toEqual(["#822a6e", "#e0b0e0"]);
    expect(THEMES.light.app_bar_hover).toBe("rgba(255,255,255,0.11)");
    expect(THEMES.dark.dialog_label).toBe(THEMES.dark.text);
    expect(THEMES.dark.form_primary_fill).toBe(THEMES.dark.accent);
    expect([THEMES.light.font_body, THEMES.light.radius_lg, THEMES.light.control_height]).toEqual([12, 8, 28]);
    // The one set of axis colours (#976), the same in both themes.
    expect([FIXED.axis_x, FIXED.axis_y, FIXED.axis_z]).toEqual(["#dc3c3c", "#3caa3c", "#3c64e6"]);
  });

  it("share the sketch, constraint and construction strokes with the icon palette (look icons.rs:149-183)", () => {
    const palette = JSON.parse(readFileSync(join(import.meta.dirname, "../src/ui/generated/icon-palette.json"), "utf8")) as { accents: Record<string, Record<string, string[]>> };
    for (const [i, theme] of [THEMES.light, THEMES.dark].entries()) {
      expect(theme.sketch_accent).toBe(palette.accents["sketch"]!["active-3"]![i]);
      expect(theme.glyph_text).toBe(palette.accents["constraint"]!["active-3"]![i]);
      expect(theme.construction_geom).toBe(palette.accents["construction"]!["active-3"]![i]);
    }
  });

  it("become CSS variables for every colour and number, the same names in both themes", () => {
    const light = cssVariables(THEMES.light);
    expect(light).toContainEqual(["--panel", "#fafbfc"]);
    expect(light).toContainEqual(["--font_body", "12"]);
    expect(light).toContainEqual(["--heading_bg", "#dadfe7"]);
    expect(light.some(([k]) => k === "--library_highlights" || k === "--icons" || k === "--viewport_middle")).toBe(false);
    expect(cssVariables(THEMES.dark).map(([k]) => k)).toEqual(light.map(([k]) => k));
  });
});
