// Preferences › Appearance theme gallery: lists built-in, host-provided, and custom themes with live swatches,
// plus T3 Code v1 JSON and VS Code color-theme JSON import/export (docs/plans/2026-12-21-t3-ui-stack-and-themes.md).

import { Check, Download, Trash2, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Badge, Button } from "../components/ui/index.js";
import { cn } from "../lib/cn.js";
import { setPrefs, usePrefs } from "../prefs.js";
import { useStore } from "../store.js";
import { effectiveThemeId, selectTheme } from "../theme/hooks.js";
import { importThemeJson, serializeThemeFile } from "../theme/importers.js";
import { DEFAULT_THEME_ID, getThemeColorsForMode, getThemeModes } from "../theme/palettes.js";
import {
  getThemeRegistryEpoch,
  installCustomTheme,
  listThemes,
  removeCustomTheme,
  useThemeRegistry,
} from "../theme/registry.js";
import type { ThemeDefinition } from "../theme/types.js";

function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const MAX_THEME_FILE_BYTES = 1024 * 1024;

export function ThemeGallery() {
  // Subscribe to registry changes and active store themeId so imported/removed themes and OS system-slot toggles
  // update active indicators immediately.
  useThemeRegistry();
  // An import, delete or Cancel the registry refused (storage unreadable or full, or the theme changed in another tab)
  // shows where import errors do.
  const storageError = useThemeRegistry((s) => s.storageError);
  const activeAppearance = useStore((s) => s.theme);
  useStore((s) => s.themeId);
  const prefs = usePrefs((s) => s.prefs);
  const activeThemeId = effectiveThemeId(prefs, activeAppearance);
  const [importError, setImportError] = useState<string | null>(null);
  // Set when the last imported file had CSS, which a theme from a file does not keep (only host themes carry CSS).
  const [cssNote, setCssNote] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const importSeqRef = useRef(0);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const themes = listThemes();

  const onSelect = (theme: ThemeDefinition) => {
    setImportError(null);
    setCssNote(false);
    selectTheme(theme);
  };

  const onImportFile = async (file: File | undefined) => {
    if (!file) return;
    setImportError(null);
    setCssNote(false);
    if (file.size > MAX_THEME_FILE_BYTES) {
      setImportError(`Theme file is too large (max ${Math.round(MAX_THEME_FILE_BYTES / 1024)} KB).`);
      return;
    }
    const startEpoch = getThemeRegistryEpoch();
    const seq = ++importSeqRef.current;
    let text: string;
    try {
      text = await file.text();
    } catch {
      if (mountedRef.current && startEpoch === getThemeRegistryEpoch() && seq === importSeqRef.current) {
        setImportError("Could not read theme file.");
      }
      return;
    }
    if (!mountedRef.current || startEpoch !== getThemeRegistryEpoch() || seq !== importSeqRef.current) return;
    const fallbackName = file.name.replace(/\.jsonc?$/i, "");
    const res = importThemeJson(text, fallbackName);
    if (!res.ok) {
      setImportError(res.error);
      return;
    }
    const installed = installCustomTheme(res.theme);
    if (!installed) return;
    setCssNote(res.cssIgnored === true);
    selectTheme(installed);
  };

  const onDelete = (theme: ThemeDefinition) => {
    setImportError(null);
    setCssNote(false);
    if (!removeCustomTheme(theme.id)) return;
    const cur = usePrefs.getState().prefs;
    const patch = {
      ...(cur.theme_id === theme.id ? { theme_id: DEFAULT_THEME_ID } : {}),
      ...(cur.theme_id_light === theme.id ? { theme_id_light: null } : {}),
      ...(cur.theme_id_dark === theme.id ? { theme_id_dark: null } : {}),
    };
    if (Object.keys(patch).length > 0) setPrefs(patch);
  };

  const onExport = (theme: ThemeDefinition) => {
    downloadJson(`${theme.id}.nuocad-theme.json`, serializeThemeFile(theme));
  };

  return (
    <div className="flex w-full flex-col gap-2.5">
      <div role="radiogroup" aria-label="Color palette" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {themes.map((theme) => {
          const previewColors = getThemeColorsForMode(theme, activeAppearance) ?? theme.colors;
          const selected = activeThemeId === theme.id;
          const modes = getThemeModes(theme);
          return (
            <div
              key={theme.id}
              className={cn(
                "group relative rounded-lg border bg-card transition-colors",
                selected ? "border-primary ring-1 ring-primary" : "border-border hover:border-input",
              )}
            >
              <button
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={`Color theme: ${theme.label}`}
                onClick={() => onSelect(theme)}
                className={cn(
                  "flex w-full cursor-pointer flex-col gap-1.5 rounded-lg p-2 text-left outline-none transition-colors",
                  "hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring",
                )}
              >
                {/* Mini chrome preview */}
                <div
                  className="flex h-10 w-full overflow-hidden rounded-md border"
                  style={{
                    backgroundColor: previewColors.canvas,
                    borderColor: previewColors.border,
                  }}
                >
                  <div
                    className="flex h-full w-1/4 flex-col gap-1 border-r p-1"
                    style={{
                      backgroundColor: previewColors.sidebar,
                      borderColor: previewColors.sidebarBorder,
                    }}
                  >
                    <span className="h-1.5 w-full rounded-xs" style={{ backgroundColor: previewColors.sidebarRowSelected }} />
                    <span className="h-1 w-3/4 rounded-xs opacity-60" style={{ backgroundColor: previewColors.sidebarForeground }} />
                  </div>
                  <div className="flex flex-1 flex-col justify-between p-1.5">
                    <div className="flex items-center gap-1">
                      <span className="h-1.5 w-6 rounded-xs" style={{ backgroundColor: previewColors.text }} />
                      <span className="h-1.5 w-4 rounded-xs opacity-50" style={{ backgroundColor: previewColors.textMuted }} />
                    </div>
                    <div className="flex items-center justify-end gap-1">
                      <span className="h-2.5 w-5 rounded-xs" style={{ backgroundColor: previewColors.surfaceRaised }} />
                      <span className="h-2.5 w-5 rounded-xs" style={{ backgroundColor: previewColors.accent }} />
                    </div>
                  </div>
                </div>

                <div className="flex min-w-0 items-center gap-1 pr-10">
                  {selected && <Check className="size-3 shrink-0 text-primary" />}
                  <span className="truncate text-xs font-medium text-foreground">{theme.label}</span>
                </div>

                <div className="flex items-center gap-1 text-3xs text-muted-foreground">
                  <span>{modes.length === 2 ? "Dark & Light" : modes[0] === "light" ? "Light only" : "Dark only"}</span>
                  {theme.source === "custom" && <Badge variant="muted" className="px-1 py-0 text-3xs">Custom</Badge>}
                  {theme.source === "host" && <Badge variant="outline" className="px-1 py-0 text-3xs">Host</Badge>}
                </div>
              </button>

              {/* Sibling card actions (never nested inside role="radio"). Hidden until the card is hovered or focused, and
                  then not clickable either, so a tap on a touch screen can't press an invisible Delete; a screen
                  without hover shows them always. */}
              <div className="pointer-events-none absolute right-1.5 bottom-6 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  title={`Export ${theme.label} theme JSON`}
                  aria-label={`Export ${theme.label} theme`}
                  onClick={() => onExport(theme)}
                  className="size-5"
                >
                  <Download className="size-3" />
                </Button>
                {theme.source === "custom" && (
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    title={`Delete ${theme.label} theme`}
                    aria-label={`Delete ${theme.label} theme`}
                    onClick={() => onDelete(theme)}
                    className="size-5 hover:text-destructive"
                  >
                    <Trash2 className="size-3" />
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex items-center gap-2 pt-0.5">
        <input
          ref={fileRef}
          type="file"
          accept=".json,.jsonc,application/json"
          className="hidden"
          onChange={(e) => {
            void onImportFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()}>
          <Upload className="size-3.5" />
          Import theme JSON…
        </Button>
        <span className="text-2xs text-muted-foreground">Supports T3 Code v1 &amp; VS Code theme JSON</span>
      </div>

      {(importError ?? storageError) && (
        <div role="alert" className="rounded-md border border-error/40 bg-error-surface px-2.5 py-1.5 text-xs text-error-foreground">
          {importError ?? storageError}
        </div>
      )}

      {cssNote && (
        <div role="status" className="text-2xs text-muted-foreground">
          The file's custom CSS was not imported: a theme from a file keeps its colors only.
        </div>
      )}
    </div>
  );
}
