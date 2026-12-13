// The theme tokens: scripts/gen-theme-tokens.ts reads upstream's crates/theme/src/palettes.rs (Tokens::light, a struct
// literal, and Tokens::dark, assignments on top of it) into src/ui/generated/theme-tokens.json, which src/ui/theme.ts
// serves to the shell (CSS variables) and the viewport. Oracle values are upstream's at 0d753a90.

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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

  // Value: protects=a token dark() sets to a value the reader cannot evaluate leaves both themes (light keeps no value
  // dark lacks) and is named in notTaken; fails_when=the field stays in light, or dark keeps light's value for it;
  // why_new=gen-theme-tokens.ts is new; seam=none; no_claim=which upstream constants exist.
  it("takes a token out of both themes when dark() gives it a value it cannot evaluate", () => {
    const src = (light: string, dark: string) =>
      `impl Tokens {\n pub const fn light() -> Tokens {\n Tokens {\n ${light}\n }\n }\n pub const fn dark() -> Tokens {\n let mut t = Tokens::light();\n ${dark}\n t\n }\n}`;
    const r = themeTokens(
      src(
        "borders: crate::Borders::LEGACY, analysis: Color32::from_gray(40), wide: Color32::from_rgb(256, 0, 0), glow: Color32::from_white_alpha(51), radius: Some(1.5_f32), keep: Color32::from_gray(0x10),",
        "t.borders = crate::Borders::DARK; t.analysis = crate::Analysis::DARK; t.keep = Color32::from_gray(200);",
      ),
    );
    expect(r.light).toEqual({ glow: "rgba(255,255,255,0.2)", radius: 1.5, keep: "#101010" });
    expect(r.dark).toEqual({ glow: "rgba(255,255,255,0.2)", radius: 1.5, keep: "#c8c8c8" });
    expect(r.notTaken).toEqual({ borders: "crate::Borders::LEGACY", wide: "Color32::from_rgb(256, 0, 0)", analysis: "crate::Analysis::DARK" });
  });

  // Value: protects=a palettes.rs shape the reader does not know stops the generator instead of writing tokens that
  // silently miss dark's values; fails_when=an unknown dark() statement, a dark-only field or a light() field that is not
  // `name: expr` (a `..base` spread) is skipped; why_new=
  // gen-theme-tokens.ts is new; seam=none; no_claim=the CLI's git plumbing (--repo, --rev).
  it("refuses a dark() it cannot follow rather than writing partial tokens", () => {
    const src = (dark: string) => `impl Tokens {\n pub const fn light() -> Tokens {\n Tokens { text: Color32::BLACK, }\n }\n pub const fn dark() -> Tokens {\n let mut t = Tokens::light();\n ${dark}\n t\n }\n}`;
    expect(() => themeTokens(src("t.apply_contrast();"))).toThrow(/dark\(\) statement this reader does not know: t\.apply_contrast\(\)/);
    expect(() => themeTokens(src("t.glow = Color32::WHITE;"))).toThrow(/dark\(\) sets glow, which light\(\) does not have/);
    expect(() => themeTokens("impl Tokens { pub const fn light() -> Tokens { Tokens { } } }")).toThrow(/no Tokens::light\(\) or Tokens::dark\(\)/);
    const light = (body: string) => `impl Tokens {\n pub const fn light() -> Tokens {\n Tokens { ${body} }\n }\n pub const fn dark() -> Tokens {\n Tokens::light()\n }\n}`;
    expect(() => themeTokens(light("text: Color32::BLACK, ..Tokens::BASE,"))).toThrow(/Tokens::light\(\) field is not `name: expr`: \.\.Tokens::BASE/);
  });

  // Value: protects=the generator reads palettes.rs at the given revision with git show and writes the JSON theme.ts
  // imports (sha, source, light, dark, notTaken); fails_when=the CLI reads the work tree or another file, or writes
  // another shape; why_new=gen-theme-tokens.ts is new; seam=none; no_claim=the ledger-pin default (no --rev).
  it("writes theme-tokens.json from palettes.rs at the revision asked for, not the work tree", () => {
    const tmp = mkdtempSync(join(tmpdir(), "gen-theme-tokens-"));
    try {
      const up = join(tmp, "upstream");
      const file = join(up, "crates/theme/src/palettes.rs");
      mkdirSync(dirname(file), { recursive: true });
      const git = (...a: string[]) => execFileSync("git", ["-C", up, ...a], { encoding: "utf8", stdio: "pipe" });
      git("init", "-q");
      writeFileSync(file, PALETTES);
      git("add", ".");
      git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x");
      const sha = git("rev-parse", "HEAD").trim();
      writeFileSync(file, PALETTES.replace("from_rgb(38, 42, 50)", "from_rgb(1, 2, 3)")); // uncommitted: not read
      const root = join(tmp, "root");
      for (const f of ["scripts/gen-theme-tokens.ts", "docs/solidcraft-port-ledger.json"]) {
        mkdirSync(join(root, dirname(f)), { recursive: true });
        copyFileSync(join(import.meta.dirname, "..", f), join(root, f));
      }
      mkdirSync(join(root, "src/ui/generated"), { recursive: true });
      const run = spawnSync("bun", [join(root, "scripts/gen-theme-tokens.ts"), "--repo", up, "--rev", "HEAD"], { encoding: "utf8" });
      expect(run.stderr).toContain("not taken: borders");
      expect(run.status).toBe(0);
      const out = JSON.parse(readFileSync(join(root, "src/ui/generated/theme-tokens.json"), "utf8")) as Record<string, unknown>;
      expect(Object.keys(out)).toEqual(["$comment", "sha", "source", "light", "dark", "notTaken"]);
      expect(out).toMatchObject({ sha, source: "crates/theme/src/palettes.rs", light: t.light, dark: t.dark, notTaken: t.notTaken });
      expect(spawnSync("bun", [join(root, "scripts/gen-theme-tokens.ts")], { encoding: "utf8" }).status).toBe(2);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("writes egui's unmultiplied alpha as CSS rgba", () => {
    expect(cssColour(255, 255, 255, 28)).toBe("rgba(255,255,255,0.11)");
    expect(cssColour(1, 2, 3)).toBe("#010203");
  });
});

describe("the generated tokens", () => {
  it("are upstream's 278 fields at the pin, but five that NuoCAD does not take", () => {
    const ledger = JSON.parse(readFileSync(join(import.meta.dirname, "../docs/solidcraft-port-ledger.json"), "utf8")) as { pin: string };
    expect(generated.sha).toBe(ledger.pin);
    expect(Object.keys(generated.light)).toHaveLength(273);
    expect(Object.keys(generated.dark)).toEqual(Object.keys(generated.light));
    expect(Object.keys(generated.notTaken).sort()).toEqual(["analysis", "borders", "kernel_kinds", "paper_dark_lines", "paper_lines"]);
  });

  it("carry upstream's values (palettes.rs at 0d753a90)", () => {
    // light() :31-346, dark() :347-529.
    expect([THEMES.light.panel, THEMES.dark.panel]).toEqual(["#fafbfc", "#272b34"]);
    expect([THEMES.light.toolbar, THEMES.dark.toolbar]).toEqual(["#f6f7f9", "#272b34"]);
    expect([THEMES.light.dimension, THEMES.dark.dimension]).toEqual(["#5d4d70", "#aea2c7"]);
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
