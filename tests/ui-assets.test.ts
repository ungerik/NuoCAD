// The UI's vendored assets: the Ubuntu Light font upstream renders with (src/ui/assets/fonts/SOURCE.md) and its licence
// records.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

describe("the Ubuntu font", () => {
  const css = read("src/ui/styles.css");

  it("is the body's face, loaded from the vendored file", () => {
    const face = /@font-face\s*{([^}]*)}/.exec(css)?.[1] ?? "";
    expect(face).toContain('font-family: "Ubuntu Light"');
    expect(face).toContain("font-weight: 300");
    const url = /url\("([^"]+)"\)/.exec(face)?.[1];
    expect(url).toBe("./assets/fonts/Ubuntu-Light.ttf");
    expect(existsSync(join(ROOT, dirname("src/ui/styles.css"), url!))).toBe(true);
    const body = /\nbody\s*{([^}]*)}/.exec(css)?.[1] ?? "";
    expect(body).toMatch(/font-family: "Ubuntu Light",/);
    expect(body).toContain("font-weight: 300");
  });

  it("is egui's file, unmodified, with its licence beside it and in NOTICE", () => {
    const ttf = readFileSync(join(ROOT, "src/ui/assets/fonts/Ubuntu-Light.ttf"));
    const sha = createHash("sha256").update(ttf).digest("hex");
    expect(sha).toBe("80307b8da7649aa4ee4d484b232140e3ce1ec0ca093073d3c53c8f5a5ced7a70");
    expect(read("src/ui/assets/fonts/SOURCE.md")).toContain(sha);
    const ufl = read("src/ui/assets/fonts/UFL.txt");
    expect(ufl).toContain("UBUNTU FONT LICENCE Version 1.0");
    // NOTICE carries the licence's text (indented), and ATTRIBUTION.md the file's row.
    const notice = read("NOTICE").replace(/^ {2}/gm, "");
    expect(notice).toContain("Copyright 2011 Canonical Ltd.");
    expect(notice).toContain(ufl.trim().split("\n").slice(0, 40).join("\n"));
    expect(read("ATTRIBUTION.md")).toContain("`src/ui/assets/fonts/Ubuntu-Light.ttf`");
  });
});
