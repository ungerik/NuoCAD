// The UI's vendored assets: the Ubuntu Light font upstream renders with (src/ui/assets/fonts/SOURCE.md) and its licence
// records; the icon masters' markup allowlist (src/ui/icons/allowlist.ts) and the icon palette generated from upstream's
// TOML (scripts/gen-ui-assets.ts --palette).

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { iconMarkupProblems } from "../src/ui/icons/allowlist";
import { ICON_TABLES, renderIcon, resolveIcon, type Accent } from "../src/ui/icons/render";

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

  /** Runs a copy of the vendoring script, its root a scratch directory, against a stand-in upstream holding `files`
   *  under assets/icons/ui/design; `check` sees the run and the scratch root. */
  function vendor(files: Record<string, string>, check: (run: ReturnType<typeof spawnSync>, root: string) => void): void {
    const tmp = mkdtempSync(join(tmpdir(), "gen-ui-assets-"));
    try {
      const up = join(tmp, "upstream");
      const design = join(up, "assets/icons/ui/design");
      for (const [f, text] of Object.entries(files)) {
        mkdirSync(join(design, dirname(f)), { recursive: true });
        writeFileSync(join(design, f), text);
      }
      const git = (...a: string[]) => execFileSync("git", ["-C", up, ...a], { stdio: "pipe" });
      git("init", "-q");
      git("add", ".");
      git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x");
      const root = join(tmp, "root");
      for (const f of ["scripts/gen-ui-assets.ts", "src/ui/icons/allowlist.ts", "docs/solidcraft-port-ledger.json"]) {
        mkdirSync(join(root, dirname(f)), { recursive: true });
        copyFileSync(join(ROOT, f), join(root, f));
      }
      check(spawnSync("bun", [join(root, "scripts/gen-ui-assets.ts"), "--repo", up, "--rev", "HEAD"], { encoding: "utf8" }), root);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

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
    expect(Object.keys(p.roles).sort()).toEqual(["active-1", "active-2", "active-3", "gap", "guide", "ink", "line", "passive-1", "passive-2", "passive-3"]);
    const accents: Accent[] = ["sketch", "constraint", "construction", "surface", "form", "mesh"];
    expect(Object.keys(p.accents).sort()).toEqual([...accents].sort());
    expect(resolveIcon("surface_extrude", ICON_TABLES)).toEqual({ master: "extrude", accent: "surface" });
    expect(resolveIcon("c_fix", ICON_TABLES)).toEqual({ master: "c_fix", accent: "constraint" });
    // palette.toml's dark ink and the construction accent's dark active-3, as drawn.
    const raw = '<svg viewBox="0 0 64 64"><path d="M0 0" fill="#34465b"/><path d="M1 1" stroke="#236ead"/></svg>';
    const drawn = renderIcon(raw, { dark: true, accent: "construction", uid: "p" });
    expect(drawn).toContain('fill="#d8dfeb"');
    expect(drawn).toContain('stroke="#a75d00"');
  });
});
