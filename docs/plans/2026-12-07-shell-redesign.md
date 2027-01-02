# Following upstream's shell redesign

**Status:** draft, 2026-12-07. The owner decided on 2026-12-07 that NuoCAD's UI follows upstream's redesigned shell
(#2016 and what followed), now, at the ledger pin `54dafd85`. *(Amended 2026-12-21: per
[`2026-12-21-t3-ui-stack-and-themes.md`](2026-12-21-t3-ui-stack-and-themes.md), NuoCAD keeps upstream's CAD layout
structure and CAD icons, while visual styling, UI primitives, typography, and theming move to T3 Code's Tailwind v4 +
`@base-ui/react` + multi-theme stack; Stages 2–7 below will be built on that stack.)* Until now the UI kept the shell,
icons, palette and command list of `e9b1a077` (`TODOS.md`, "Upstream's shell redesign"). File and line references below
are at `54dafd85` upstream and at the working tree for NuoCAD; they come from a read-only inventory of 2026-12-07.

## What moved upstream

- **The shell left `crates/ui-egui`.** Since NuoCAD's UI baseline (`2741cd9a`) upstream split it into
  `crates/ui-kit` (159 files: ribbon, cards, toast, compass, history bar, browser tree, command search, start page;
  b34a0ad7), `crates/theme` (the token contract; 419bbcda), `crates/look` (icons, IBM Plex fonts, 25 theme files;
  312454f8), `crates/color/inputs/palette.toml` (the icon palette; 7f07094f) and `crates/panel-layout` (docking).
  `assets/styles/ui` is gone; `assets/icons/ui/design` keeps six help icons. The ledger's `ui` block watches the new
  crates since 2026-12-07 (porting guide §13.3 step 8); 671 commits touched them since `2741cd9a`.
- **Ribbon.** Design tabs `TABS` (`workspace.rs:33`): MODEL, SURFACE, ASSEMBLE, INSERT, INSPECT, MANAGE, VIEW, with
  SHEET METAL and WELDMENTS as specialty tabs (`:1303`) and SKETCH contextual (`:1344`, `:1388`; finishing a sketch
  returns to the tab it came from). A command's place: primary overrides, then `SECTIONS` (`:585`), then
  `PLACEMENTS` (`:1126`), which maps the registry's old tab and panel to a section (`:1160-1190`); `AGENT_ONLY`
  (`:583`) gets none. SKETCH panels (`:856-917`): CREATE, MODIFY, PATTERN, CONSTRAIN (`sketch.dimension` and the
  three-column `CONSTRAINT_GALLERY`, `:451`), REFERENCE, INSPECT, CONFIGURE, FINISH SKETCH (`sketch.finish`,
  `sketch.cancel`). Drop-down headings `groups` (`:473`), short names `RIBBON_LABELS` (`:1008`), split buttons
  `sketch_families.rs`. Tab row 30 px (`ui-kit/ribbon.rs:977`), group 86 px, 62 without labels (`:79-82`).
- **Cards and layout.** Gap 7 (`ui-kit/container.rs:557`), radius 8 with a shadow for panels and chrome, 10 for
  feature and window cards (`:767-769`), blurred backdrops when floating (`:746`). A compact mode with gap 0 and a
  flat ribbon (`:539`, `:813`, `toolbar.rs:1513`), chosen by `view.layout floating|compact`; `view.history_layout`
  docks the history bottom, left, under the browser or in it (`engine/cmd/view_navigation.rs:590-625`).
- **Browser and history.** 26 px rows (`ui-kit/history.rs:8`), indent 14 (`ui-kit/tree.rs:8`), a component tree;
  a vertical history sidebar (`timeline_left.rs`) beside the bottom strip (`ui-kit/history_bar.rs`).
- **Command search** (`shortcut_box.rs`) replaces the command line and the S box: a slot on the ribbon that widens to
  520 px when opened (`:503-535`), recent commands, `TAB › PANEL` on each row, the ribbon place pulsing on hover,
  `id {json}` to run a command with its params (what the command line did), the design's features and parameters
  as results (`:364`).
- **Overlays.** A toast (`ui-kit/toast.rs`) and status pills (`ui-kit/viewport_status.rs`) instead of the status
  chip; a smaller compass you drag to orbit, with Home and Turn Around chips (`ui-kit/view_compass.rs`); box and
  lasso selection drawn in `sketch_accent` while sketching (`viewport.rs:10870`); tooltips after 0.3 s
  (`theme/lib.rs:1919`).
- **Theme.** 271 tokens (`theme/src/lib.rs:1041`, values in `theme/src/palettes.rs:24` and `:343`), 25 themes in
  `crates/look/themes/`, IBM Plex Sans (400 to 700) and Plex Mono under the SIL Open Font Licence 1.1
  (`look/src/fonts.rs`).
- **File view** (`home.rs`, `ui-kit/start_page.rs`, `file_view.rs`): a start page with new, open, recover, recent
  designs and samples.

## What NuoCAD has

Two tabs, SOLID and SKETCH, panels hard-coded (`src/ui/commands.ts:108-109`) and filled from the registry's tab and
panel at `e9b1a077` (`:132`, patched by `NEWER_PLACES`, `:18`); a 92 px toolbar with a 98 px DESIGN card
(`styles.css:57-58`); 22 px browser rows, flat folders (`Browser.tsx`); a 40 px history strip (`Timeline.tsx`); the
S box at the pointer (`SBox.tsx`) and a command line (`CommandLine.tsx`); a 6 s status chip (`Viewport.tsx`); a
116 px compass you click (`Compass.tsx`); 50 tokens (`theme.ts`, citing the deleted `assets/styles/ui/palettes.rs`);
Ubuntu Light; a disabled Home tab (`AppBar.tsx:82`). `scripts/gen-ui-assets.ts` reads `assets/icons/ui/design`,
which now holds no masters: run as it is, it stops with "no [roles] table" and writes nothing. The masters
themselves (560) and `palette.toml` still pass its checks from their new places.

## Decisions, with a recommendation each

1. **Tabs that hold few in-scope commands** (ASSEMBLE 7, INSERT 8, MANAGE 11 of the 493 in scope). Recommended: show
   every tab that has an in-scope command, with only its in-scope commands (disabled until ported, as now), and hide
   a panel with none (JOINTS, MOTION, CONTACT, IMAGES, LIBRARY, CONFIGURATIONS, RULES, FORMS). 264 in-scope ids have
   a ribbon place; the other 229 (browser, timeline and agent commands) are reached through menus, keys and search,
   as upstream.
2. **Docking.** `panel.*` and `layout.*` are out of scope. Recommended: the fixed places `view.layout` and
   `view.history_layout` name, no floating or saved panel layouts.
3. **Themes.** Recommended: light and dark in stage 1; the other 23 themes later, as data, if wanted.
4. **Where the layout tables come from.** Recommended: generated, like the catalogue: a script reads `TABS`,
   `SECTIONS`, `PLACEMENTS`, `groups`, `CONSTRAINT_GALLERY`, `RIBBON_LABELS` and the sketch families at the pin
   into `src/ui/generated/`, so a pin move updates them and a test fails when an in-scope id loses its place.

## Stages

| Stage | What | Size | Waits for |
|---|---|---|---|
| 1 | **Assets and tokens.** `gen-ui-assets.ts` reads `crates/look/icons/design` and `crates/color/inputs/palette.toml`; re-vendor at the pin (289 new icon names); the shell's tokens, light and dark, from `theme/src/palettes.rs`; IBM Plex instead of Ubuntu (with its licence in `ATTRIBUTION.md`) | M | nothing |
| 2 | **Ribbon from `SECTIONS`.** The layout extractor (decision 4); the new tabs, contextual SKETCH with the return to the tab it came from, empty panels hidden, the CONSTRAIN gallery, split buttons, short labels, Cancel Sketch beside Finish Sketch | L | 1 |
| 3 | **Command search** in the ribbon slot, replacing the S box and the command line: recent commands, places, reveal on hover, `id {json}` | M | 2 |
| 4 | **Cards and layout.** Floating (gap 7, radius 8, shadow, CSS `backdrop-filter`) and compact; `view.layout` in the core; 26 px browser rows and the component tree's shape | M | 1 |
| 5 | **History.** The vertical sidebar and `view.history_layout` (bottom, left, under the browser, in it), folders, the rollback row (the marker itself works in the timeline since 2027-01-02) | L | 4 |
| 6 | **Overlays.** Toast and status pills, the new compass, box and lasso selection, tooltip timing | M | 1 |
| 7 | **File view.** Start page, recent designs, recovery (`doc.recover`), samples | M | 4 |

**Stage 1 status (2026-12-07):** landed, but not with all of the pin's icons. Since 2026-11-10 most masters are under
upstream's `LICENSE-BRAND` (§3a: their use in another program needs the maintainers' written permission), so
`gen-ui-assets.ts` takes only masters published under MIT OR Apache-2.0: the pin's where their row says so, else the
copy from before the licence. 125 masters (13 in-scope commands) are not taken; `src/ui/assets/icons/SOURCE.md` lists
them. The owner chose to draw NuoCAD's own for those 13 (2026-12-07): `src/ui/assets/icons-nuocad`, to be reviewed
visually later (TODOS.md). The pre-landing review (2026-12-08 and 2026-12-09) also made the old panels promote the
buttons upstream's `SECTIONS` names, so Cancel Sketch already sits beside Finish Sketch, and lets a drop-down taller
than the window scroll (SKETCH › CREATE holds 52 commands until stage 2).

Each stage reads upstream at the pin with `path:line` receipts (porting guide §11), keeps the recorded sessions
passing or re-records them with the reason in the commit, and lands with the UI triage of the commits it covers, so
`ui.baseline` moves when the last stage is in.

## Risks

- **Upstream moves fast here** (359 commits to `toolbar.rs` since `2741cd9a`). Receipts stay at `54dafd85`; a pin
  move during the work is triaged after stage 7, not in the middle.
- **Upstream shell features that need what NuoCAD lacks:** the docking runtime, egui's GPU blur, plugin workspaces,
  the sheet metal and weldment contexts, the active-component panels (they come with components, step C1 of the
  extensions plan) and tabs of several designs (`document.list`, `document.activate`: an open question).
- **Not yet read:** the defaults of `ribbon_labels` (117 or 93 px of ribbon) and `sketch_tab_always`; stage 2 reads
  them first.
