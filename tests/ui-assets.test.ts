// The UI's assets and CSS isolation: T3 Code's Inter Variable font stack, tabular numerals, scoped .nuocad-root CSS
// isolation (Decision 5), icon masters' markup allowlist (src/ui/icons/allowlist.ts), the licence gate of the vendoring
// script (scripts/gen-ui-assets.ts), and the icon palette generated from upstream's TOML.

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { iconMarkupProblems } from "../src/ui/icons/allowlist";
import { ICON_TABLES, renderIcon, resolveIcon, type Accent } from "../src/ui/icons/render";
import { scopeCssToRoot } from "../src/ui/theme/cssScope";

const ROOT = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

describe("the UI font stack", () => {
  const css = read("src/ui/styles/index.css");

  it("uses T3 Code's sans and monospace stacks backed by Inter Variable and tabular numerals", () => {
    expect(css).toContain('@import "@fontsource-variable/inter";');
    expect(css).toContain('-apple-system, BlinkMacSystemFont, "Inter Variable", "Segoe UI", system-ui, sans-serif;');
    expect(css).toContain('"SF Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace;');
    expect(css).toContain("font-variant-numeric: tabular-nums;");
  });

  it("carries the Inter Variable OFL-1.1 notice and T3 Code MIT notice in NOTICE", () => {
    const notice = read("NOTICE");
    expect(notice).toContain("Copyright 2016 The Inter Project Authors");
    expect(notice).toContain("SIL OPEN FONT LICENSE Version 1.1");
    expect(notice).toContain("Copyright (c) 2026 T3 Tools Inc.");
    expect(read("ATTRIBUTION.md")).toContain("Code and styles adapted from T3 Code");
  });

  it("isolates library CSS under .nuocad-root without global Preflight, html/body sizing, or bare :root tokens (Decision 5)", () => {
    expect(css).not.toContain('@import "tailwindcss";');
    expect(css).toContain('@import "tailwindcss/theme.css" layer(theme);');
    expect(css).toContain('@import "tailwindcss/utilities.css" layer(utilities);');
    expect(css).not.toMatch(/^\s*html\s*,\s*body/m);
    expect(css).not.toMatch(/^\s*:root\s*\{/m);
    expect(css).not.toMatch(/@theme\s*\{[^}]*--font-sans/s);
    expect(css).toContain("--color-border: var(--contrast-border, var(--ui-border, var(--border)));");
    expect(css).toContain("--color-input: var(--contrast-input, var(--ui-input, var(--input)));");
    expect(css).toContain("--color-accent: var(--contrast-accent, var(--ui-accent, var(--accent)));");
    expect(css).toContain(".nuocad-root {");
    // Semantic `--color-*` aliases must be declared inside `.nuocad-root` itself (same element as `--background`/
    // `--popover`) so custom-property substitution never evaluates IACVT on `:root` and leaves popups transparent.
    const rootBlock = css.slice(css.indexOf(".nuocad-root {"));
    expect(rootBlock).toContain("--color-background: var(--background);");
    expect(rootBlock).toContain("--color-popover: var(--popover);");
    expect(read("src/ui/index.html")).toContain("html,");
    const cfg = JSON.parse(read("src/ui/components.json")) as { style: string; iconLibrary: string; registries: Record<string, string> };
    expect(cfg.style).toBe("base-mira");
    expect(cfg.iconLibrary).toBe("lucide");
    expect(cfg.registries["@coss"]).toContain("coss.com");
  });

  it("scopes compiled Tailwind utilities, component rules, and :root tokens strictly to .nuocad-root", () => {
    const sample = `
@layer theme, base, components, utilities;
@layer theme {
  :root, :host { --spacing: .25rem; --color-popover: var(--popover); }
}
@layer components {
  .app { display: grid; }
  .menu { background: var(--color-popover); }
}
@layer utilities {
  .hidden { display: none; }
  @media (min-width: 40rem) { .container { max-width: 40rem; } }
}
@keyframes spin { to { transform: rotate(360deg); } }
`;
    const scoped = scopeCssToRoot(sample, ".nuocad-root", { trustedRootSelectors: true });
    expect(scoped).not.toMatch(/:root\b|:host\b/);
    expect(scoped).toContain(".nuocad-root { --spacing: .25rem; --color-popover: var(--popover); }");
    expect(scoped).toContain(".hidden:where(.nuocad-root), :where(.nuocad-root) .hidden");
    expect(scoped).toContain(".container:where(.nuocad-root), :where(.nuocad-root) .container");
    expect(scoped).toContain(".app:where(.nuocad-root), :where(.nuocad-root) .app");
    expect(scoped).toContain("@keyframes spin { to { transform: rotate(360deg); } }");

    // Untrusted theme CSS: blocks host selector escape via body/html, sibling combinators, :not()/:has(),
    // CSS Nesting blocks, @scope/@layer, and document-global at-rules (@property, @font-face, @keyframes, @page).
    const untrusted = scopeCssToRoot(
      `
@layer reset, host;
@property --background { syntax: "<color>"; inherits: false; initial-value: #000; }
@font-face { font-family: "Inter"; src: local("Arial"); }
@keyframes spin { to { opacity: 0; } }
@page { margin: 0; }
@scope (.host) { ~ .host-escape-scope { display: none; } .in-scope { color: green; } }
@layer custom { .in-layer { color: teal; } }
~ .leading-sibling { display: none; }
+ .leading-adj { display: none; }
body { background: red; }
:root + .host-next { opacity: 0; }
.host-banner { display: none; }
.x + .host-sibling { opacity: 0; }
:not(.nuocad-root) { color: pink; }
.nuocad-root { color: blue; & ~ .host-escape { display: none; } body:has(&) { display: none; } + .host-adj { opacity: 0; } }
`,
      ".nuocad-root",
      { trustedRootSelectors: false, mapDocumentElements: true },
    );
    expect(untrusted).not.toContain("@layer");
    expect(untrusted).not.toContain("@property");
    expect(untrusted).not.toContain("@font-face");
    expect(untrusted).not.toContain("@keyframes");
    expect(untrusted).not.toContain("@page");
    expect(untrusted).not.toContain("@scope");
    expect(untrusted).not.toContain(".host-escape-scope");
    expect(untrusted).not.toContain(".in-scope");
    expect(untrusted).not.toContain(".leading-sibling");
    expect(untrusted).not.toContain(".leading-adj");
    expect(untrusted).toContain(".in-layer:where(.nuocad-root), :where(.nuocad-root) .in-layer");
    expect(untrusted).toContain(".nuocad-root { background: red; }");
    expect(untrusted).toContain(":where(.nuocad-root) .nuocad-root + .host-next");
    expect(untrusted).toContain(".host-banner:where(.nuocad-root), :where(.nuocad-root) .host-banner");
    expect(untrusted).toContain(":where(.nuocad-root) .x + .host-sibling");
    expect(untrusted).not.toContain(".x:where(.nuocad-root) + .host-sibling");

    // Regression: unquoted <url-token> containing '/*', '*/', '[', '{', or '}' must not desync comment/brace/bracket
    // tracking and let top-level selectors, forbidden at-rules, or CSS Nesting blocks escape .nuocad-root.
    const urlCommentEscape = scopeCssToRoot(
      `.a { --x: url(data:x/*); } body { background: red !important; } .host-banner { display: none !important; } @property --leak { syntax: "*"; inherits: false; } .b { --y: url(data:x*/); }`,
      ".nuocad-root",
      { trustedRootSelectors: false, mapDocumentElements: true },
    );
    expect(urlCommentEscape).not.toMatch(/(?:^|\})\s*body\s*\{/);
    expect(urlCommentEscape).not.toMatch(/(?:^|\})\s*\.host-banner\s*\{/);
    expect(urlCommentEscape).not.toContain("@property");
    expect(urlCommentEscape).toContain(".nuocad-root { background: red !important; }");
    expect(urlCommentEscape).toContain(".host-banner:where(.nuocad-root), :where(.nuocad-root) .host-banner");

    const urlNestingEscape = scopeCssToRoot(
      `.nuocad-root { --x: url(data:x[); --y: url(data:x{); body:has(&) { background: red !important; } & ~ .host-banner { display: none !important; } }`,
      ".nuocad-root",
      { trustedRootSelectors: false, mapDocumentElements: true },
    );
    expect(urlNestingEscape).not.toContain("body:has");
    expect(urlNestingEscape).not.toContain(".host-banner");
    expect(urlNestingEscape).toContain("--x: url(data:x[);");
    expect(untrusted).toContain(":where(.nuocad-root) :not(.nuocad-root)");
    expect(untrusted).toContain("color: blue;");
    expect(untrusted).not.toContain(".host-escape");
    expect(untrusted).not.toContain("body:has(");
    expect(untrusted).not.toContain(".host-adj");
  });
});

describe("the icon markup allowlist", () => {
  const ICONS = join(ROOT, "src/ui/assets/icons");
  const masters = readdirSync(join(ICONS, "svg"), { recursive: true }).map(String).filter((f) => f.endsWith(".svg"));

  it("passes every vendored master", () => {
    expect(masters.length).toBeGreaterThan(200);
    for (const f of masters) expect(iconMarkupProblems(readFileSync(join(ICONS, "svg", f), "utf8")), f).toEqual([]);
  });

  // What a master copied from another repository could bring into the app's origin.
  const hostile: Record<string, string> = {
    script: '<svg viewBox="0 0 64 64"><script>alert(1)</script></svg>',
    handler: '<svg viewBox="0 0 64 64"><path d="M0 0" onload="alert(1)"/></svg>',
    link: '<svg viewBox="0 0 64 64"><a href="https://x"><path d="M0 0"/></a></svg>',
    image: '<svg viewBox="0 0 64 64"><image width="1" height="1"/></svg>',
    use: '<svg viewBox="0 0 64 64"><use x="0"/></svg>',
    foreign: '<svg viewBox="0 0 64 64"><foreignObject><div/></foreignObject></svg>',
    remote: '<svg viewBox="0 0 64 64"><path d="M0 0" fill="url(https://x/p.svg#a)"/></svg>',
    style: '<svg viewBox="0 0 64 64"><path d="M0 0" style="fill:red"/></svg>',
    unquoted: '<svg viewBox="0 0 64 64"><path d=M0 onclick=alert(1)/></svg>',
    entity: '<!DOCTYPE svg [<!ENTITY x "y">]><svg viewBox="0 0 64 64"><path d="&x;"/></svg>',
    comment: '<svg viewBox="0 0 64 64"><!-- <script> --><path d="M0 0"/></svg>',
    "quoted >": '<svg viewBox="0 0 64 64"><path d="M0 0" fill="#000000" data-x=">"/></svg>',
  };

  it("names what a master must not carry, and the renderer draws such a master as nothing", () => {
    for (const [what, svg] of Object.entries(hostile)) {
      expect(iconMarkupProblems(svg), what).not.toEqual([]);
      expect(renderIcon(svg, { dark: false, uid: "h" }), what).toBe('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"></svg>');
    }
    // A mask or clip referenced by id in the same icon is drawing.
    expect(iconMarkupProblems('<svg viewBox="0 0 64 64"><defs><mask id="m"><rect width="64" height="64" fill="#ffffff"/></mask></defs><g mask="url(#m)"><path d="M0 0"/></g></svg>')).toEqual([]);
  });

  /** Runs a copy of the vendoring script, its root a scratch directory, against a stand-in upstream of two commits: the
   *  last one before the brand licence, holding `pre` under assets/icons/ui/design (every row MIT OR Apache-2.0), and
   *  the pin, holding `files` where upstream keeps them since (palette.toml in crates/color/inputs, the rest in
   *  crates/look/icons/design), each master's ATTRIBUTION.md row naming MIT OR Apache-2.0 unless `brand` lists it.
   *  `check` sees the run and the scratch root. */
  function vendor(
    files: Record<string, string>,
    check: (run: ReturnType<typeof spawnSync>, root: string) => void,
    opts: { pre?: Record<string, string>; brand?: string[] } = {},
  ): void {
    const tmp = mkdtempSync(join(tmpdir(), "gen-ui-assets-"));
    try {
      const up = join(tmp, "upstream");
      const git = (...a: string[]) => execFileSync("git", ["-C", up, ...a], { stdio: "pipe" });
      mkdirSync(up, { recursive: true });
      git("init", "-q");
      const commit = (tree: Record<string, string>, rows: string[]) => {
        git("rm", "-rq", "--ignore-unmatch", ".");
        for (const [f, text] of Object.entries({ ...tree, "ATTRIBUTION.md": `| File | Author | Source | Licence |\n|---|---|---|---|\n${rows.join("\n")}\n` })) {
          mkdirSync(join(up, dirname(f)), { recursive: true });
          writeFileSync(join(up, f), text);
        }
        git("add", "-A", ".");
        git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x");
      };
      const row = (f: string, licence: string) => `| ${f} | t | t | ${licence} |`;
      const pre = Object.fromEntries(Object.entries(opts.pre ?? {}).map(([f, t]) => [`assets/icons/ui/design/${f}`, t]));
      commit(pre, Object.keys(pre).map((f) => row(f, "MIT OR Apache-2.0")));
      const pin = Object.fromEntries(Object.entries(files).map(([f, t]) => [f === "palette.toml" ? "crates/color/inputs/palette.toml" : `crates/look/icons/design/${f}`, t]));
      commit(pin, Object.keys(files).filter((f) => f.endsWith(".svg")).map((f) => row(`crates/look/icons/design/${f}`, opts.brand?.includes(f) ? "SolidCraft Brand Licence (LICENSE-BRAND)" : "MIT OR Apache-2.0")));
      const root = join(tmp, "root");
      for (const f of ["scripts/gen-ui-assets.ts", "src/ui/icons/allowlist.ts", "docs/solidcraft-port-ledger.json", "docs/generated/solidcraft-commands.json", "docs/cad-catalogue.overlay.json"]) {
        mkdirSync(join(root, dirname(f)), { recursive: true });
        copyFileSync(join(ROOT, f), join(root, f));
      }
      check(spawnSync("bun", [join(root, "scripts/gen-ui-assets.ts"), "--repo", up, "--rev", "HEAD", "--pre-brand", "HEAD~1"], { encoding: "utf8" }), root);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  it("vendors only masters published under MIT OR Apache-2.0: the pin's, else the copy before the brand licence", () => {
    const svg = (d: string) => `<svg viewBox="0 0 64 64"><path d="${d}" fill="#34465b"/></svg>`;
    const files = {
      "svg/model/open.svg": svg("M1 1"),
      "svg/model/redrawn.svg": svg("M2 2"),
      "svg/flat/new.svg": svg("M3 3"),
      "palette.toml": read("src/ui/assets/icons/palette.toml"),
      "aliases.toml": read("src/ui/assets/icons/aliases.toml"),
    };
    vendor(
      files,
      (run, root) => {
        expect(run.stderr).toContain("2 icon masters");
        expect(run.status).toBe(0);
        const icons = join(root, "src/ui/assets/icons");
        expect(readFileSync(join(icons, "svg/model/open.svg"), "utf8")).toBe(svg("M1 1"));
        expect(readFileSync(join(icons, "svg/model/redrawn.svg"), "utf8")).toBe(svg("M0 0"));
        expect(existsSync(join(icons, "svg/flat/new.svg"))).toBe(false);
        expect(readFileSync(join(icons, "palette.toml"), "utf8")).toBe(files["palette.toml"]);
        const source = readFileSync(join(icons, "SOURCE.md"), "utf8");
        expect(source).toMatch(/1 as they were at `[0-9a-f]{40}` \(`assets\/icons\/ui\/design\/svg`\)[^:]*: `model\/redrawn`;/);
        expect(source).toMatch(/not vendored, 1 masters[^:]*: `flat\/new`\./);
      },
      { pre: { "svg/model/redrawn.svg": svg("M0 0") }, brand: ["svg/model/redrawn.svg", "svg/flat/new.svg"] },
    );
  });

  it("stops the vendoring script before it writes anything", () => {
    vendor({ "svg/model/bad.svg": hostile.handler!, "palette.toml": "" }, (run, root) => {
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("svg/model/bad.svg: attribute onload on <path>");
      expect(existsSync(join(root, "src/ui/assets"))).toBe(false);
      expect(existsSync(join(root, "src/ui/generated"))).toBe(false);
    });
  });

  it("stops the vendoring script before it writes anything when upstream's palette has another shape", () => {
    const palette = read("src/ui/assets/icons/palette.toml");
    const aliases = read("src/ui/assets/icons/aliases.toml");
    const good = '<svg viewBox="0 0 64 64"><path d="M0 0" fill="#000000"/></svg>';
    const cases: Record<string, [files: Record<string, string>, says: string]> = {
      "a renamed table": [{ "palette.toml": palette.replace("[icon-accents]", "[icon-accent]"), "aliases.toml": aliases }, "no [icon-accents] table"],
      "a dropped file": [{ "palette.toml": palette }, "no [alias] table"],
      // The renderer looks every accent's role up in [roles].
      "an accent for an unknown role": [{ "palette.toml": `${palette}\n[accents.sketch.active-9]\nlight = "#000000"\ndark = "#ffffff"\n`, "aliases.toml": aliases }, "accent sketch colours role active-9"],
    };
    for (const [what, [files, says]] of Object.entries(cases)) {
      vendor({ "svg/model/good.svg": good, ...files }, (run, root) => {
        expect(run.status, what).toBe(1);
        expect(run.stderr, what).toContain(says);
        expect(existsSync(join(root, "src/ui/assets")), what).toBe(false);
        expect(existsSync(join(root, "src/ui/generated")), what).toBe(false);
      });
    }
  });
});

describe("the icon palette", () => {
  it("is generated from the vendored palette.toml and aliases.toml, and is current", () => {
    const run = spawnSync("bun", [join(ROOT, "scripts/gen-ui-assets.ts"), "--palette", "--check"], { encoding: "utf8" });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });

  it("carries the roles and accents the renderer reads, and resolves aliases and default accents", () => {
    const p = JSON.parse(read("src/ui/generated/icon-palette.json")) as { roles: Record<string, { source: string }>; accents: Record<string, unknown> };
    expect(Object.keys(p.roles).sort()).toEqual([
      "active-1", "active-2", "active-3",
      "component-orange-1", "component-orange-2", "component-orange-3", "component-yellow-1", "component-yellow-2", "component-yellow-3",
      "gap", "guide", "ink", "line", "passive-1", "passive-2", "passive-3",
    ]);
    const accents: Accent[] = ["sketch", "constraint", "construction", "surface", "form", "mesh"];
    expect(Object.keys(p.accents).sort()).toEqual([...accents].sort());
    expect(resolveIcon("surface_extrude", ICON_TABLES)).toEqual({ master: "extrude", accent: "surface" });
    expect(resolveIcon("c_fix", ICON_TABLES)).toEqual({ master: "c_fix", accent: "constraint" });
    // palette.toml's dark ink (outlines over a face, dark on dark since 54dafd85) and line (currentColor, line art on
    // the background), and the construction accent's dark active-3, as drawn.
    const raw = '<svg viewBox="0 0 64 64"><path d="M0 0" fill="#34465b"/><path d="M2 2" stroke="currentColor"/><path d="M1 1" stroke="#236ead"/></svg>';
    const drawn = renderIcon(raw, { dark: true, accent: "construction", uid: "p" });
    expect(drawn).toContain('fill="#1f2021"');
    expect(drawn).toContain('stroke="#dbe4ee"');
    expect(drawn).toContain('stroke="#a75d00"');
  });

  it("draws a dashed visible stroke as a guide, but keeps an active role's and a knockout's (icon-svg lib.rs:157-169)", () => {
    const guide = (JSON.parse(read("src/ui/generated/icon-palette.json")) as { roles: Record<string, { light: string }> }).roles;
    const raw = (stroke: string) => `<svg viewBox="0 0 64 64"><path d="M0 0" fill="#e2e8ef"/><path d="M1 1" stroke="${stroke}" stroke-dasharray="3 4"/></svg>`;
    expect(renderIcon(raw("currentColor"), { dark: false, uid: "g" })).toContain(`stroke="${guide["guide"]!.light}"`);
    expect(renderIcon(raw("#b8c3cf"), { dark: false, uid: "g" })).toContain(`stroke="${guide["guide"]!.light}"`);
    expect(renderIcon(raw("#236ead"), { dark: false, uid: "g" })).toContain(`stroke="${guide["active-3"]!.light}"`);
    // The knockout still masks out what was drawn before it.
    expect(renderIcon(raw("#ffffff"), { dark: false, uid: "g" })).toMatch(/<mask id="g-gap1"[^]*stroke="#000000" stroke-dasharray="3 4"/);
  });
});
