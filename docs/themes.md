# Themes

NuoCAD's interface colours come from a theme. Six themes are built in, and you can import more: T3 Code theme files
and VS Code colour themes. This page covers picking and importing themes, the theme file format and its `cad` section,
the preferences that hold your choice, and themes in an app that embeds NuoCAD. The design and its decisions are in
[docs/plans/2026-12-21-t3-ui-stack-and-themes.md](plans/2026-12-21-t3-ui-stack-and-themes.md); the code is in
`src/ui/theme/` and `src/ui/theme.ts`.

## Picking a theme

**Preferences › Appearance › Theme** has two separate choices:

- **Theme** (Dark, Light or System): the appearance. System follows the operating system's light or dark setting. The
  same three choices are in the app bar's theme menu.
- **Color palette**: the theme gallery. Each tile shows a theme's colours; click one to use it. The built-in themes
  are NuoCAD (the default), Neutral, Grove, Ocean, Ember and Iris, each with a light and a dark variant.

A theme can have only one variant: an imported VS Code theme usually has just a dark one or just a light one.
Picking such a theme under Dark or Light switches the appearance to the one the theme has. Choosing Dark or Light while
such a theme is in use switches the palette to one that has that appearance.

With Theme set to System, two more rows choose a palette for each appearance:

- **System light palette**: the palette used while the operating system is in light mode.
- **System dark palette**: the palette used while it is in dark mode.

Each defaults to "Follow color palette", which uses the Color palette choice. Each lists only the themes that have
that variant. They also count under Dark or Light: when the Color palette lacks the appearance chosen, the System
palette of that appearance is used if it has one, and the default NuoCAD palette otherwise. Under System, a palette
with only one variant shows that variant whatever the operating system's setting.

## Importing and exporting

**Import theme JSON…** under the gallery reads one file of at most 1 MB (`.json` or `.jsonc`). It accepts two
formats, told apart by their content:

- **T3 Code v1 theme files**: the format below. A file with `"version": 1` is read as this format.
- **VS Code and OpenVSX colour themes** (JSON with comments). A file is read as this format when its `colors` keys are
  VS Code names such as `editor.background`, or it has `type` or `tokenColors`. It needs a background that is at least
  half opaque: `editor.background`, or else `workbench.background` or `sideBar.background`. The editor background becomes the
  canvas, an accent is taken from the button, focus or badge colours, and the rest is derived from those two and
  mapped from the theme's workbench colours. Muted and label text is checked against its background and made
  readable (contrast 4.5:1) when the theme left it too faint, and a selection colour that would hide the accent text on
  it (often the same blue as the buttons) gives way to one derived from the accent. Its `tokenColors` are not read.

The imported theme is added to the gallery and selected. An import never replaces another theme:

- A built-in theme's id is replaced by one made from the theme's name (the file format, below). When that id, or the
  file's own, is a built-in's or the embedding app's theme's, `-custom` is appended.
- An id that a different imported theme has gets `-2`, `-3` and so on.
- Importing a theme identical to one already imported selects that one and adds nothing.

Each imported tile has two buttons:

- **Export** saves the theme as a T3 Code v1 file named `<id>.nuocad-theme.json`. Built-in themes can be exported too,
  as a starting point for your own.
- **Delete** removes an imported theme. If it was in use, the default palette takes its place.

Imported themes are stored with your preferences under the key `nuocad.themes` and are shared by every NuoCAD tab in
the browser. The stored list is read again before every import, delete and Cancel, and the result is written back. If
the storage can't be read or written, the action is refused and the gallery says why. A theme another tab changed in
the meantime is kept, not deleted. When two tabs change the themes at the same moment (within a second), both changes
are kept, unless both added a theme with the same id: then the later write's theme stays. A later change in another
tab, such as deleting the theme this tab just added, stands.

Cancel in Preferences puts the imported themes back as they were when the window opened, or at the last Apply. Only
what this window changed goes back: a theme another tab added, changed or removed meanwhile keeps that tab's version,
and a Cancel with nothing to put back leaves the storage alone. If the storage refuses that,
Cancel is refused too: the window stays open on the Appearance page, the gallery says why, and OK closes it keeping
the changes.

**Theme files keep colours only.** A T3 Code file's `css` field is ignored: it is not stored or applied, and the
gallery says so after the import. CSS from a file could hide or cover parts of the app, such as the indicator that
shows an agent is working. Colours a file gives are used as given: only the colours NuoCAD fills in, and a VS Code
theme's muted text and selection, are checked for contrast, so a file can still make text hard to read. Only an app that embeds NuoCAD can give a theme CSS ([below](#themes-in-an-embedding-app)).

## The theme file format

A theme file is a JSON object in T3 Code's v1 format (`ThemeFile` in `src/ui/theme/types.ts`), with NuoCAD's
optional `cad` section added:

```json
{
  "version": 1,
  "id": "harbour",
  "name": "Harbour",
  "appearance": "dark",
  "colors": { "canvas": "#0f1720", "accent": "#38bdf8" },
  "variants": {
    "light": { "canvas": "#f4f8fb", "accent": "#0369a1" }
  },
  "cad": { "sketch": "#7dd3fc", "grid_major": "#33414f" }
}
```

| Field | Required | What it is |
|---|---|---|
| `version` | yes | Always `1`. |
| `name` | yes | The name in the gallery, 1 to 48 characters. `label` is read when `name` is missing. |
| `id` | no | Letters, digits, `.`, `_` and `-`, at most 64 characters, starting with a letter or digit. A missing or invalid id, or a reserved one (`system`, `light`, `dark` or a built-in theme's id), is replaced by one made from the name. |
| `appearance` | no | `"dark"` (the default) or `"light"`: the variant that `colors` describes. |
| `colors` | yes | The colour roles of that variant (below). Missing roles are filled in. |
| `variants` | no | `{ "light": {…}, "dark": {…} }`: colour roles for the other appearance, filled in the same way. Without one, the theme has a single appearance. |
| `cad` | no | Viewport and geometry colours (below). |
| `syntax` | no | Code highlighting colours per appearance, kept for T3 Code compatibility: `{ "dark": { "<token>": { "color": "#rrggbb", "font_style": "italic", "font_weight": 700 } } }`. NuoCAD stores them but draws nothing with them yet. At most 256 entries per appearance are kept; token names longer than 128 characters, and colours other than `#rrggbb` or `#rrggbbaa`, are dropped. |
| `css` | no | Ignored in a file (above). |

Colours may be written as hex (`#rgb`, `#rrggbb`, `#rrggbbaa`), `rgb()`/`rgba()`, `hsl()`/`hsla()` or `oklch()`. A
colour that can't be read rejects the whole file and names the role.

### Colour roles

`colors` and each variant use T3 Code's 61 roles, so a T3 Code theme works unchanged. The full list is
`THEME_COLOR_ROLES` in `src/ui/theme/types.ts`. Unknown keys are ignored. A file may give any subset:

- When it gives `canvas` or `accent`, the missing roles are derived from those two (`createVividThemeColors`, with
  contrast checks).
- Otherwise the missing roles come from the default NuoCAD palette.

The roles that shape NuoCAD's own interface most:

| Role | Used for |
|---|---|
| `canvas` | The window background; the viewport gradient is tinted towards it. |
| `toolbar`, `toolbarForeground`, `toolbarBorder`, `toolbarControl`, `toolbarControlHover` | The app bar and the toolbar, their text and border, their buttons and the buttons' hover. |
| `sidebar`, `sidebarForeground`, `sidebarRowHover`, `sidebarRowSelected`, `sidebarBorder` | The browser panel and its rows. |
| `surface`, `surfaceRaised`, `surfaceOverlay` | Panels, raised panels, dialogs and menus. |
| `text`, `mutedForeground`, `secondaryLabel` | Body text, dimmed text and dialog field labels. |
| `border`, `input`, `focus` | Borders, field borders and the focus ring. |
| `accent`, `accentForeground`, `accentSurface` | The accent colour, text on it, and the soft accent fill behind selected items. |
| `error`, `errorForeground`, `warning`, `warningForeground` | Errors and warnings. |

The `message*` and `terminal*` roles are for the chat dock, which is not built yet; `chrome` (T3 Code's window frame)
is kept for T3 Code compatibility, and NuoCAD draws nothing with it yet.

### The `cad` section

Without a `cad` section, a theme changes the viewport only a little:

- The viewport's background gradient keeps NuoCAD's own colours, blended 22% towards the theme's `canvas`.
- The viewport's accent highlights take the theme's `accent` and `accentSurface`.
- Selected and hovered sketch dimensions take the theme's `accent` too.
- All other geometry and sketch colours stay NuoCAD's own for the appearance (light and dark have their own set), so a
  model looks the same under every theme of that appearance.

A `cad` section sets these colours directly:

| Key | Colour of |
|---|---|
| `viewport_top`, `viewport_bottom` | The viewport's background gradient (replacing the blend above). |
| `body`, `body_edge` | Solid bodies and their edges. |
| `sketch` | Sketch curves, and sketch points that can still move. |
| `sketch_point` | Sketch points whose position the constraints fully determine. |
| `sketch_point_free` | The points of a 3D sketch: its curves' fit or control points and its 3D points. |
| `sketch_locked` | Locked and fixed points. |
| `sketch_fixed` | Fixed sketch curves. |
| `sketch_projected` | Geometry projected into a sketch. |
| `sketch_accent` | Sketch highlights and sketch regions in a trace preview. |
| `dimension` | Dimensions; also the starting colour of Preferences rows that offer a custom colour. |
| `grid`, `grid_major` | The grid's minor and major lines. |
| `rubber_band` | The rubber band a drawing tool shows while you drag. |
| `manipulator` | Drag handles such as the extrude arrow. |
| `preview_new`, `preview_add`, `preview_cut` | Previews of a new body, of material being added, and of material being cut (upstream's token; nothing draws it yet). |
| `preview_sketch` | Sketch geometry being previewed, such as an SVG being inserted. |
| `accent`, `accent_soft` | The viewport's accent and soft accent fill (replacing the theme's `accent` and `accentSurface` there). |

Unknown keys are ignored, and a colour that can't be read rejects the file. A translucent colour (`#rrggbbaa`) is laid
over the `canvas` of the appearance being shown, so one value suits both variants. The `cad` section applies to both
appearances.

These colours never change with a theme, so selections and orientation stay recognisable: the selection and hover
highlights, the X, Y and Z axes, the origin and construction planes, construction axes and points, the sketch origin and the agent's colour.

## Preferences

The theme choice is kept with the other preferences (`nuocad.prefs`):

| Preference | Values | Default |
|---|---|---|
| `theme` | `"dark"`, `"light"`, `"system"` | `"dark"` |
| `theme_id` | a theme id | `"nuocad"` |
| `theme_id_light` | a theme id, or `null` to follow `theme_id` | `null` |
| `theme_id_dark` | a theme id, or `null` to follow `theme_id` | `null` |

Under `"system"`, `theme_id_light` and `theme_id_dark` pick the palette for each OS appearance; under `"dark"` or
`"light"`, they also act as the fallback palette when `theme_id` lacks that appearance ([above](#picking-a-theme)). An id that names no installed theme
shows the default NuoCAD theme. Imported themes themselves are stored under `nuocad.themes`, as a list of theme files.

Themes are a display preference, like the mouse settings, so agents have no MCP tool for them (decision 6 of the
plan). This will be reconsidered if the embedded chat agent is later asked to make themes.

## Themes in an embedding app

`mountNuoCAD` (from `nuocad/ui`, [docs/library.md](library.md)) takes two theme options:

- **`theme`**: `"dark"` or `"light"` sets the default appearance. Any other value is a theme id that becomes the
  default palette, with that theme's appearance. The user's own choice in Preferences wins over both.
- **`themes`**: `ThemeDefinition[]`, themes the app provides. They appear in the gallery after the built-in ones while
  NuoCAD is mounted and go away on unmount. The user can't delete them, and an imported theme can't take their ids.
  Their ids follow the file format's rule (letters, digits, `.`, `_` and `-`, at most 64 characters, starting with a
  letter or digit): a theme with another id is listed but can't be chosen. An app theme with a built-in theme's id
  takes that theme's place in the gallery.

A `ThemeDefinition` is the in-memory form of a theme: `id`, `label`, `appearance`, a complete `colors` object with all
61 roles, and optionally `variants` (complete too), `syntax`, `cad` and `css`. Unlike a file, an app's theme is not
filled in, so build its colours with one of the helpers below.

**Only an app's themes may carry `css`.** While such a theme is in use, its CSS is applied as an adopted style sheet
with these limits:

- Every rule is scoped to `.nuocad-root`, and `html` and `body` selectors are rewritten to it, so the CSS can't reach
  the rest of the host page.
- `@import`, `url(…)` to anything but `data:` or `#` fragments, `image-set()` and `src()` are removed, so it fetches
  nothing.
- CSS longer than 100,000 characters is dropped.

The theme's colours are written as `--app-theme-*` variables on the page's root element, and `.nuocad-root` maps them
to its own Tailwind tokens. The viewport and geometry colours, whose variable names are generic (`--accent`, `--border`,
`--text`), and NuoCAD's `color-scheme` and `accent-color` go in a style sheet rule for `.nuocad-root` only. So a host's
own `--background`, `--primary`, `--accent` and similar variables are left alone. A browser without adopted style
sheets (constructable `CSSStyleSheet`) gets them on the root element instead, where they can override the host's
variables of those names until unmount. Unmount removes that style sheet and restores everything NuoCAD set on the
root element.

When the app's `theme` names a palette that lacks the appearance the user saved (a dark-only palette for a user who
chose Light), NuoCAD shows the default palette that has it, and goes back to the app's palette once the appearance
fits it again (Restore page defaults, or choosing Dark).

## Helper functions

`nuocad/ui` exports the theme helpers, so an app can build, read and write themes the same way the gallery does:

| Export | What it does |
|---|---|
| `createVividThemeColors(appearance, background, accent)` | A complete 61-role palette from a background and an accent colour, with contrast checks. |
| `parseThemeFile(json)` | Reads a parsed T3 Code v1 file into `{ ok: true, theme }` or `{ ok: false, error }`. Missing roles are filled in and `css` is dropped (`cssIgnored: true` says it had some). |
| `parseVsCodeThemeFile(json, fallbackName?)` | The same for a parsed VS Code colour theme. |
| `importThemeJson(text, fallbackName?)` | Parses text (comments and trailing commas allowed) and picks one of the two parsers above. |
| `serializeThemeFile(theme)` | A `ThemeDefinition` as a T3 Code v1 file, the format Export writes. |
| `BUILT_IN_THEMES` | The six built-in themes as `ThemeDefinition`s. |

It also exports the types `ThemeDefinition`, `ThemeFile`, `ThemeColors`, `ThemeColorRole`, `ThemeAppearance` and
`CadTokenOverrides`.

An app theme built from two colours, and one read from a file the app ships:

```ts
import { createVividThemeColors, importThemeJson, mountNuoCAD, type ThemeDefinition } from "nuocad/ui";

const studio: ThemeDefinition = {
  id: "com.example.studio",
  label: "Studio",
  appearance: "dark",
  colors: createVividThemeColors("dark", "#101418", "#f59e0b"),
  variants: { light: createVividThemeColors("light", "#fafaf9", "#b45309") },
  cad: { grid_major: "#3a3f47" },
};

const parsed = importThemeJson(await (await fetch("/themes/harbour.json")).text());
const themes = parsed.ok ? [studio, parsed.theme] : [studio];

mountNuoCAD(el, { runtime, theme: "com.example.studio", themes });
```

Because `parseThemeFile` and `importThemeJson` drop `css`, an app that wants CSS on a theme read from a file adds it
afterwards, for example `{ ...parsed.theme, css }`.
