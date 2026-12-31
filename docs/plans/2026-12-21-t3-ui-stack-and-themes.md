# Plan: T3 Code UI stack, styling overhaul, and theme loader

**Status:** built 2026-12-21 (Stages T0–T5 implemented on branch `feat/t3-ui-stack-and-themes`; decisions 1–6 confirmed 2026-12-21).
Not yet on Base UI: `Menu`, `ChoiceMenu` and `Tooltips` (`src/ui/shell/`) keep their own markup, restyled on the new
tokens, and many dialog controls (`Dialogs.tsx`, `HoleDialog.tsx`, `ComputePage.tsx`, `Preferences.tsx` and others)
are still plain `input`, `select` and `button` elements.

## Summary

- Replace NuoCAD's hand-written stylesheet (`src/ui/styles.css`, 560 lines when planned, 696 at the merge with #92) and raw HTML controls with **T3 Code's
  core React UI stack**: **Tailwind CSS v4** (`@tailwindcss/vite`), **`@base-ui/react`**,
  **`class-variance-authority`**, **`tailwind-merge`**, and **`lucide-react`**, using the shadcn / `coss` copy-paste
  primitive layout (`src/ui/components/ui/`).
- Standardize NuoCAD's CSS custom-property contract and primitive APIs on T3 Code's conventions so future **embedded
  agent chat components** adapted from `pingdotgg/t3code` (message lists, markdown/code/math blocks, tool-call cards,
  composer, diff/plan previews) drop into NuoCAD with zero styling friction.
- Add a **multi-theme loading engine** modeled on T3 Code's MIT theme architecture: built-in themes (re-branded for
  NuoCAD), **T3 Code v1 JSON theme file** import/export, **VS Code / OpenVSX color-theme JSON** import, and
  host-provided themes via `mountNuoCAD` (the only themes that may carry sanitized CSS) (unlocking step E7 of the extensions plan for
  Wingwright Studio).
- Keep a clean **two-tier token bridge** so UI chrome follows the active theme while Three.js, 2D sketch overlays,
  CAD icons (`src/ui/icons/`), and the headless software renderer (`tests/headless-view.test.ts`) stay legible and
  consistent.

## Where this came from

- **T3 Code license & stack audit (2026-12-21, `pingdotgg/t3code` @ `76143fe6955ccdf69291a425d65910d0c06019c3`):**
  - Source code is **MIT License** (`Copyright (c) 2026 T3 Tools Inc.`), one-way compatible with NuoCAD's `BUSL-1.1`,
    its `Apache-2.0` Change License, and commercial licenses.
  - `TRADEMARK.md` strictly excludes T3 names (**T3 Code**, **T3 Connect**, **T3 Tools**), wordmarks (`T3Wordmark`),
    logos, icons (`assets/`), and trade dress. NuoCAD takes code patterns only and strips all T3 branding.
  - Core UI stack (`apps/web/package.json`, `apps/web/components.json`, `apps/web/src/index.css`,
    `apps/web/src/components/ui/*`): Tailwind CSS v4, `@base-ui/react` (`^1.9.0`), `class-variance-authority`,
    `tailwind-merge`, `lucide-react`, shadcn `components.json` (`base-mira` + `@coss` registry). All MIT.
  - Theme engine (`packages/shared/src/themePalettes.ts`, `themeFile.ts`, `themeColors.ts`, `apps/web/src/themeCss.ts`,
    `themePalette.ts`): 61 semantic UI color roles, OKLCH lightness/contrast derivation, paired light/dark variants,
    versioned JSON theme files (`THEME_FILE_VERSION = 1`), OpenVSX/VS Code theme mapping, and fetch-blocking
    `CSSStyleSheet` sanitization. All MIT.
  - Dependencies in `pingdotgg/t3code` **not** taken: `@anthropic-ai/claude-agent-sdk` and `@cursor/sdk` (proprietary
    terms), `heic-to` and `@breezystack/lamejs` (LGPL-3.0), `effect` / `@effect/atom-react`, `@tanstack/react-router`,
    `gt-react`, `@clerk/*`.
- **Existing NuoCAD plans and constraints:**
  - [`2026-12-07-shell-redesign.md`](2026-12-07-shell-redesign.md) *(Decided 2026-12-07)*: adopted SolidCraft's
    redesigned shell, icons, and palette (Stage 1 landed: IBM Plex fonts, 271 tokens in
    `src/ui/generated/theme-tokens.json`, MIT/NuoCAD icons). See Open Decision 1 below for the explicit departure.
  - [`../design.md`](../design.md): forbids AGPL dependencies; notes embedded chat harness later beside the renderer.
  - [`../library.md`](../library.md): `nuocad/ui` and `nuocad/ui/style.css` ship pre-built in a tarball for embedding
    hosts (`Wingwright Studio`) that should not have to run Tailwind; headless entries (`nuocad`, `nuocad/sdk`,
    `nuocad/worker`, `nuocad/mcp`) must never import React or UI dependencies (`tests/library.test.ts`); `mountNuoCAD`
    must restore all root theme properties on `unmount()` (`tests/mount.test.ts`).
  - [`2026-11-18-extensions-mesh-assemblies.md`](2026-11-18-extensions-mesh-assemblies.md): step E7 calls for a theme
    seam so an embedding host (Wingwright Studio) can apply its own theme to NuoCAD's shell.

## Decisions *(Decided 2026-12-21)*

1. **Departure from the 2026-12-07 shell redesign *(supersedes visual/palette parts of 2026-12-07)*:**
   Keep SolidCraft's CAD layout structure (ribbon `SECTIONS`, contextual SKETCH tab, command search, browser tree,
   history bar), CAD command icons (`src/ui/icons/`), and CAD viewport/sketch geometry semantics, while moving visual
   styling, primitive controls, and theming to T3 Code's Tailwind v4 + Base UI + shadcn/`coss` stack and T3-compatible
   theme engine. Stages 2–7 of [`2026-12-07-shell-redesign.md`](2026-12-07-shell-redesign.md) are built directly on the
   new stack.
2. **CAD viewport colors under custom UI themes:**
   Auto-harmonize viewport background and UI accents safely by default while keeping core CAD geometry, sketch
   constraint, selection, and XYZ axis colors invariant and high-contrast, and allow an optional `cad` section in theme
   JSON for explicit overrides.
3. **Default UI typography:**
   Adopt T3 Code's font stack:
   - `--font-sans: -apple-system, BlinkMacSystemFont, "Inter Variable", "Segoe UI", system-ui, sans-serif` (backed by
     `@fontsource-variable/inter` for crisp cross-platform rendering on Linux/Windows)
   - `--font-mono: "SF Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace`
   Enable `font-variant-numeric: tabular-nums` on CAD dimensions, coordinates, timeline/browser counts, and
   `NumberField` inputs so numeric values never jitter while scrubbing. Expose `--font-sans` and `--font-mono` so
   themes or Preferences can override fonts later. Retire the 657 KB vendored IBM Plex `.ttf` files (and their `NOTICE`
   entry) once legacy `src/ui/styles.css` is retired in Stage T4.
4. **VS Code / OpenVSX theme import timing:**
   Ship both **T3 Code v1 JSON** and **VS Code `*-color-theme.json`** import in Stage T1 (mapping standard VS Code
   workbench color keys into the 61 roles with OKLCH fallback derivation).
5. **CSS scoping for `nuocad/ui` library embeds:**
   Use `@layer theme, base, components, utilities;` and scope app-level resets (`box-sizing`, `user-select`,
   scrollbars, height/overflow) under `.nuocad-root` so `nuocad/ui/style.css` does not collide with an embedding host's
   global styles (`src/ui/index.html` still sizes `html, body, #root` for the standalone app).
6. **Agent parity for themes (`AGENTS.md`):**
   UI theme selection is explicitly a **user display preference** (same category as scroll-wheel/orbit settings in
   `Preferences`), not a CAD design or view-inspection operation. **No MCP tool is added.** Revisit only if a future
   embedded chat agent is asked to generate or apply custom themes conversationally.

## Architecture

### 1. Packages & build pipeline

* **New runtime dependencies** (`package.json` `dependencies` — imported strictly under `src/ui/`, never by headless
  library entries):
  * Ranges as shipped (2026-12-21); the plan named older ones.
  * `@base-ui/react` (`^1.10.0`, MIT)
  * `@fontsource-variable/inter` (`^5.3.2`, OFL-1.1) — cross-platform fallback in T3 Code's `--font-sans` stack
  * `class-variance-authority` (`^0.7.1`, Apache-2.0)
  * `tailwind-merge` (`^3.7.3`, MIT)
  * `lucide-react` (`^1.94.0`, ISC) — for generic app chrome icons (close, chevron, search, settings, theme, copy,
    future chat actions). CAD command icons continue to render through `src/ui/icons/Icon.tsx`.
* **New build dependencies** (`devDependencies`):
  * `tailwindcss` (`^4.3.5`, MIT)
  * `@tailwindcss/vite` (`^4.3.5`, MIT)
* **Vite builds:**
  * `vite.config.ts` (app) and `vite.lib.config.ts` (library) both add `tailwindcss()`.
  * `bun run build:lib` compiles all Tailwind utilities used by `src/ui/**` into `dist/lib/style.css`, so embedding
    apps import `nuocad/ui/style.css` with zero Tailwind setup of their own.
  * `vite.lib.config.ts` keeps `dependencies` external as today, so npm resolves `@base-ui/react` etc. once when the
    host installs the tarball. `tests/library.test.ts` continues enforcing that `nuocad`, `nuocad/sdk`, `nuocad/worker`,
    and `nuocad/mcp` load no DOM, React, or UI dependencies.
* **Shadcn / `coss` configuration:**
  * Add `components.json` at the repo root (or `src/ui/components.json`) matching T3 Code's schema (`base-mira`,
    `baseColor: "zinc"`, `cssVariables: true`, `iconLibrary: "lucide"`, `@coss` registry), with `cn()` in
    `src/ui/lib/cn.ts` using `extendTailwindMerge` for dense text sizes (`text-2xs` = 11px, `text-3xs` = 10px).

### 2. Two-tier token system & theme engine (`src/ui/theme/`)

NuoCAD has two distinct visual consumers that must stay in sync:

1. **UI Chrome (Tailwind v4 + Base UI + future T3 chat components):**
   * Uses T3 Code's 61 semantic `THEME_COLOR_ROLES` (`canvas`, `chrome`, `toolbar*`, `surface*`, `text*`, `border`,
     `input`, `focus`, `accent*`, `secondary*`, `muted*`, `error*`, `warning*`, `sidebar*`, `message*`, `code*`,
     `searchMatch*`, `terminal*`), mapped in `src/ui/styles/index.css` via `@theme inline` to standard Tailwind/shadcn
     utilities (`bg-background`, `bg-card`, `bg-popover`, `text-foreground`, `text-muted-foreground`, `border-border`,
     `bg-sidebar`, `bg-message`, `bg-code`, etc.).
   * Uses OKLCH contrast derivation (adapted from `pingdotgg/t3code` `packages/shared/src/themeColors.ts`) so the
     roles a custom or partial theme leaves out get readable foregrounds, borders, hover states, and focus rings. Roles
     a theme gives are used as given (a VS Code import also checks its muted text and selection fill).
   * Sets `data-theme="dark" | "light"` and `data-theme-id="<id>"` on the page's root element; the `.dark` class sits
     on NuoCAD's own `.nuocad-root` (App.tsx), never on the page's `<html>`, so an embedding host's dark mode stays its
     own (review 2026-12-21). `color-scheme`, `accent-color` and the CAD variables, whose names are generic
     (`--accent`, `--border`, `--text`), go in an adopted style sheet rule for `.nuocad-root` (`theme.ts`
     `applyScopedCadVariables`), so a host's own variables of those names are left alone (review 2026-12-21).
2. **CAD Viewport, Sketch Overlays, Icons & Headless Renderer:**
   * Keeps the CAD `Tokens` (`src/ui/theme.ts`, backed by `src/ui/generated/theme-tokens.json` light/dark baselines) for
     Three.js (`scene.tsx`, `CanvasImages.tsx`, `InsertSvgGhost.tsx`), SVG overlays (`SketchOverlay.tsx`,
     `ToolOverlay.tsx`, `EvidenceOverlay.tsx`, `Compass.tsx`), CAD icons (`Icon.tsx`), and `tests/headless-view.test.ts`.
   * `resolveCadTokens(appearance, colors, cad)` starts from the light or dark CAD baseline of `appearance`,
     harmonizes `accent`, `accent_soft`, `overlay`, `text`, `text_dim`, `panel`, `border`, and blends
     `viewport_top` / `viewport_bottom` 22% towards the theme's `canvas`, then merges the theme's `cad` overrides
     (`CadTokenOverrides`, only the keys in `CAD_TOKEN_OVERRIDE_KEYS`). Geometry contrast colors (`FIXED`: selection,
     hover halo, XYZ axes, sketch origin, agent highlight) never change: no `cad` key reaches them.

### 3. Theme loading sources & schema

All themes normalize to one `ThemeDefinition` (compatible with T3 Code's `ThemeFile` v1 schema):

```ts
export interface ThemeDefinition {
  readonly id: string;
  readonly label: string;
  readonly appearance: "light" | "dark";
  readonly colors: ThemeColors; // T3 Code's 61 semantic roles
  readonly variants?: Partial<Record<"light" | "dark", ThemeColors>>;
  readonly syntax?: Partial<Record<"light" | "dark", ThemeSyntax>>;
  readonly css?: string; // host themes only: sanitized before adoption; ignored in imported theme files
  readonly cad?: Partial<CadTokens>; // NuoCAD extension for viewport/sketch overrides
}
```

Four loading paths:
1. **Built-in themes (zero network, no T3 branding):**
   * `nuocad` (default — refined dark & light engineering palette tuned for CAD legibility)
   * `neutral` (clean monochrome zinc dark & light)
   * `grove`, `ocean`, `ember`, `iris` (adapted from T3 Code's MIT palettes under generic names; `t3-chat` / `t3-code`
     names are not used per `TRADEMARK.md`)
2. **T3 Code v1 JSON theme files (`.json`):**
   * Direct import and export of `version: 1` theme JSON files (adapted from `packages/shared/src/themeFile.ts`), so any
     community or personal T3 Code theme file loads straight into NuoCAD.
3. **VS Code / OpenVSX color-theme JSON files (`.json`):**
   * Local file import (supporting JSONC comments/trailing commas) that maps VS Code `colors` tokens
     (`editor.background`, `editor.foreground`, `sideBar.background`, `titleBar.activeBackground`, `button.background`,
     `input.background`, `focusBorder`, `list.hoverBackground`, `errorForeground`, etc.) into the 61 roles, filling
     missing roles via OKLCH derivation.
4. **Programmatic host themes (`mountNuoCAD`, step E7):**
   * Extend `MountOptions` (`src/ui/mount.tsx`) with `themes?: readonly ThemeDefinition[]` and keep `theme?: string`
     (accepting `"dark" | "light"` as before, or any built-in/host theme id).
   * `mountNuoCAD().unmount()` snapshots and restores every root CSS custom property, `data-theme`,
     `data-theme-id`, and adopted `CSSStyleSheet` so embedding hosts stay clean (`tests/mount.test.ts`).

**Security & storage:**
* *(Decided 2026-12-21, owner.)* A theme imported from a file keeps its colours only: its `css` is ignored, not stored
  or applied (also for themes an earlier build stored with CSS), and the gallery notes it. Free-form CSS from a file
  could hide or cover the app and its agent indicator. Only host themes (`mountNuoCAD`'s `themes`) carry CSS.
* *(Decided 2026-12-21, owner.)* Storage is the source of truth for custom themes: every import, delete and Cancel
  re-reads it, computes the new list from that read and writes it back; a failed read or write refuses the action
  (nothing changes) and the gallery shows why. Delete refuses a theme another tab changed meanwhile.
* How that plays out (review 2026-12-21): a Cancel that can't put the themes back is refused as a whole, and the
  window stays open on Appearance, so a theme deleted in the window isn't lost. When another tab writes a list that
  lacks this tab's change of the last second (both wrote at once), the change is applied to that list again and
  written back (`registry.ts` `reconcileOwnChanges`); a later change in the other tab stands.
* A host theme's `css` is applied via a dedicated `CSSStyleSheet` passed through T3 Code's fetch-blocking sanitizer
  (adapted from `apps/web/src/themeCss.ts`: parses through the browser CSSOM, strips `@import` and any `url(...)` /
  network-fetching values, enforces max length).
* **Preferences (`src/ui/prefs.ts`):** Keep `theme: "dark" | "light" | "system"` as the appearance mode (preserving all
  existing `tests/preferences.test.ts` behavior) and add `theme_id: string` (default `"nuocad"`, plus optional
  `theme_id_light` / `theme_id_dark` when following system mode). Custom imported themes persist in `PrefsStorage`
  under `nuocad.themes` (respecting host-supplied storage and `storage: null`). Unknown theme IDs fall back to
  `"nuocad"` without erasing the stored preference.

### 4. Future T3 Code chat component readiness

By sharing T3 Code's exact primitive layer (`@base-ui/react`), styling layer (Tailwind v4 + `cva` + `tailwind-merge`),
and semantic token names (`--background`, `--card`, `--popover`, `--message-surface`, `--code-background`,
`--sidebar*`, `--text-2xs`), future chat integration only needs to adapt the React view components from
`pingdotgg/t3code/apps/web/src/components/` onto NuoCAD's Zustand store and agent runtime (no CSS rewrite, no second
component library, automatic theme parity across CAD chrome and chat).

**Porting boundary when embedded chat lands into `src/ui/shell/SideDock.tsx`:**
- **Take (MIT, drop-in compatible):** message timeline & rows (`data-workspace-area="conversation"`,
  `data-chat-header`), markdown/code/math blocks (`--code-background`, `--message-surface`), collapsible tool-call
  cards, TipTap prompt composer (adding `@tiptap/*` when chat lands), and `@pierre/diffs` (Apache-2.0) if diff/plan
  review cards are wanted.
- **Leave out:** `effect` / `@effect/atom-react`, `@tanstack/react-router`, `gt-react`, `@clerk/*`, proprietary
  provider SDKs (`@anthropic-ai/claude-agent-sdk`, `@cursor/sdk`), LGPL-3.0 media packages (`heic-to`,
  `@breezystack/lamejs`), and all T3 branding (`TRADEMARK.md`).

## Stages

| Stage | What | Size | Waits for |
|---|---|---|---|
| **T0** | **Build pipeline & UI stack foundation.** Add `tailwindcss`, `@tailwindcss/vite`, `@base-ui/react`, `@fontsource-variable/inter`, `class-variance-authority`, `tailwind-merge`, `lucide-react`; configure `vite.config.ts`, `vite.lib.config.ts`, `components.json`, `src/ui/lib/cn.ts`, `src/ui/styles/index.css` (T3 font stack, `.nuocad-root` scoping, coexisting cleanly with legacy `styles.css`); add T3 Code MIT notice (and Inter OFL-1.1 notice) to `NOTICE` and row structure to `ATTRIBUTION.md`. Verify `scripts/test.sh --all` and `bun run build:lib`. | S | nothing |
| **T1** | **Unified multi-theme engine & loader.** Adapt T3 Code's MIT theme utilities (`themeColors`, `themeFile`, `themeCss` sanitizer) into `src/ui/theme/`; ship built-in palettes (`nuocad`, `neutral`, `grove`, `ocean`, `ember`, `iris`); build the UI↔CAD two-tier token bridge; add T3 v1 JSON + VS Code JSON theme import and T3 v1 export; extend `prefs.ts` and `mountNuoCAD` (E7 host themes + clean unmount); add Preferences › Appearance theme gallery UI + unit tests. | M | T0 |
| **T2** | **Core Base UI primitives (`src/ui/components/ui/`).** Add/adapt T3 & `coss`-aligned Base UI primitives (`Button`, `Dialog`, `AlertDialog`, `Popover`, `Menu`, `Select`, `Combobox`, `Input`, `InputGroup`, `Textarea`, `NumberField`, `Checkbox`, `Switch`, `RadioGroup`, `Tabs`, `Tooltip`, `ScrollArea`, `Collapsible`, `Badge`, `Kbd`, `Separator`, `Toast`, `Sheet`, `Skeleton`, `Spinner`) with a dense CAD control scale and tabular numerals. **2026-12-31, on the owner's yes:** those no window ever used are deleted; `Button`, `Input`, `InputGroup`, `Textarea`, `Badge`, `Kbd` and `Separator` stay. The chat adds the ones it needs again, on `@base-ui/react`, with a portal into `.nuocad-root` for those that open over the page. | M | T0, T1 |
| **T3** | **Shell & chrome overhaul.** Migrate `AppBar`, `Toolbar`, `Menu`, `ChoiceMenu`, `Browser`, `Timeline`, `Tooltips`, `CommandLine`/`SBox`, `NavBar`, `ReplayBar`, `VoicePanel`, and viewport HUD overlays onto Base UI + Tailwind v4. Replaces brittle absolute positioning, upgrades menus/tooltips/focus/elevation, and sets up floating/compact panel styling. | L | T2 |
| **T4** | **Dialogs & windows migration.** Migrate `Preferences`, `Dialogs.tsx`, and all specialized feature/property/export/import/demo windows onto Base UI `Dialog`, `NumberField` (with `tabular-nums`), `Select`, `Switch`, `Tabs`, and Tailwind layout; retire legacy `src/ui/styles.css` rules and the 657 KB vendored IBM Plex `.ttf` files (updating `NOTICE`). | L | T2 |
| **T5** | **Chat dock seam.** Add a collapsible, resizable right-side dock slot in `App.tsx` (off until chat lands) with viewport resize handling and documented porting checklist for T3 Code chat components (markdown/code/math, tool cards, TipTap composer). | S | T3 |

Each stage lands with `scripts/test.sh --all` green, updated `ATTRIBUTION.md` rows for any file adapted from
`pingdotgg/t3code`, and `tests/mount.test.ts` / `tests/library.test.ts` / `tests/preferences.test.ts` /
`tests/headless-view.test.ts` / `tests/ui-*.test.ts` passing.

## Risks & mitigations

* **CSS collision in embedded hosts (`nuocad/ui/style.css`):** Tailwind v4 Preflight resets bare elements globally by
  default. Mitigate in T0 by verifying `@layer` ordering and scoping app resets under `.nuocad-root`, tested against a
  host fixture page with competing styles.
* **UI test selector churn:** Existing `tests/ui-*.test.ts` tests query specific roles, labels, or classes. Mitigate by
  keeping accessible roles/labels (`role="dialog"`, `role="menu"`, `aria-label`, etc.) and migrating shell/dialogs
  component-by-component with tests running per slice.
* **CAD legibility under arbitrary user themes:** Extreme low-contrast or neon VS Code themes can make 3D edges or
  sketch constraints unreadable. Mitigate by deriving UI contrast with OKLCH guarantees and keeping core CAD geometry
  contrast colors invariant unless a theme explicitly provides `cad` overrides.
* **Bundle size & headless isolation:** Ensure `@base-ui/react` and `lucide-react` stay tree-shaken (per-component
  imports) and never leak into headless `nuocad` / `nuocad/mcp` entries (`tests/library.test.ts`).
* **License & trademark hygiene:** Never copy T3 logos/wordmarks/icons (`TRADEMARK.md`), never copy non-MIT
  dependencies from `pingdotgg/t3code` (proprietary SDKs, LGPL-3.0 media packages), and check T3's
  `third-party-licenses.config.json` before adapting any file so transitive notices are preserved in `NOTICE` and
  `ATTRIBUTION.md`.
