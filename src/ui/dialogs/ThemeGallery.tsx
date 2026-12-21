// Preferences › Appearance theme gallery: lists built-in, host-provided, and custom themes with live swatches,
// plus T3 Code v1 JSON and VS Code color-theme JSON import/export (docs/plans/2026-12-21-t3-ui-stack-and-themes.md).

import { Check, Download, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { cn } from "../lib/cn";
import { setPref, usePrefs } from "../prefs";
import { useStore } from "../store";
import { importThemeJson, serializeThemeFile } from "../theme/importers";
import { DEFAULT_THEME_ID, getThemeColorsForMode, getThemeModes } from "../theme/palettes";
import { installCustomTheme, listThemes, removeCustomTheme, useThemeRegistry } from "../theme/registry";
import type { ThemeDefinition } from "../theme/types";

function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function ThemeGallery() {
  // Subscribe to registry changes so imported/removed themes appear immediately.
  useThemeRegistry();
  const activeAppearance = useStore((s) => s.theme);
  const activeThemeId = usePrefs((s) => s.prefs.theme_id);
  const [importError, setImportError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const themes = listThemes();

  const onSelect = (theme: ThemeDefinition) => {
    setImportError(null);
    setPref("theme_id", theme.id);
    // If a custom single-mode theme only supports one appearance, switch appearance mode cleanly to match.
    const modes = getThemeModes(theme);
    if (modes.length === 1 && modes[0] && modes[0] !== activeAppearance) {
      setPref("theme", modes[0]);
    }
  };

  const onImportFile = async (file: File | undefined) => {
    if (!file) return;
    setImportError(null);
    const text = await file.text();
    const fallbackName = file.name.replace(/\.jsonc?$/i, "");
    const res = importThemeJson(text, fallbackName);
    if (!res.ok) {
      setImportError(res.error);
      return;
    }
    const installed = installCustomTheme(res.theme);
    setPref("theme_id", installed.id);
    const modes = getThemeModes(installed);
    if (modes.length === 1 && modes[0] && modes[0] !== activeAppearance) {
      setPref("theme", modes[0]);
    }
  };

  const onDelete = (e: React.MouseEvent, theme: ThemeDefinition) => {
    e.stopPropagation();
    removeCustomTheme(theme.id);
    if (activeThemeId === theme.id) setPref("theme_id", DEFAULT_THEME_ID);
  };

  const onExport = (e: React.MouseEvent, theme: ThemeDefinition) => {
    e.stopPropagation();
    downloadJson(`${theme.id}.nuocad-theme.json`, serializeThemeFile(theme));
  };

  return (
    <div className="flex flex-col gap-2.5 w-full">
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
        {themes.map((theme) => {
          const previewColors = getThemeColorsForMode(theme, activeAppearance) ?? theme.colors;
          const selected = activeThemeId === theme.id;
          const modes = getThemeModes(theme);
          return (
            <div
              key={theme.id}
              role="radio"
              tabIndex={0}
              aria-checked={selected}
              aria-label={`Color theme: ${theme.label}`}
              onClick={() => onSelect(theme)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelect(theme);
                }
              }}
              className={cn(
                "group relative flex flex-col gap-1.5 rounded-lg border p-2 text-left transition-colors cursor-pointer outline-none",
                "bg-card hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring",
                selected ? "border-primary ring-1 ring-primary" : "border-border",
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
                  className="w-1/4 h-full border-r flex flex-col gap-1 p-1"
                  style={{
                    backgroundColor: previewColors.sidebar,
                    borderColor: previewColors.sidebarBorder,
                  }}
                >
                  <span className="h-1.5 w-full rounded-xs" style={{ backgroundColor: previewColors.sidebarRowSelected }} />
                  <span className="h-1 w-3/4 rounded-xs opacity-60" style={{ backgroundColor: previewColors.sidebarForeground }} />
                </div>
                <div className="flex-1 flex flex-col justify-between p-1.5">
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

              <div className="flex items-center justify-between gap-1">
                <div className="min-w-0 flex items-center gap-1">
                  {selected && <Check className="size-3 shrink-0 text-primary" />}
                  <span className="truncate text-xs font-medium text-foreground">{theme.label}</span>
                </div>
                <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                  <button
                    type="button"
                    title={`Export ${theme.label} theme JSON`}
                    aria-label={`Export ${theme.label} theme`}
                    onClick={(e) => onExport(e, theme)}
                    className="rounded p-0.5 text-muted-foreground hover:text-foreground hover:bg-muted"
                  >
                    <Download className="size-3" />
                  </button>
                  {theme.source === "custom" && (
                    <button
                      type="button"
                      title={`Delete ${theme.label} theme`}
                      aria-label={`Delete ${theme.label} theme`}
                      onClick={(e) => onDelete(e, theme)}
                      className="rounded p-0.5 text-muted-foreground hover:text-destructive hover:bg-muted"
                    >
                      <Trash2 className="size-3" />
                    </button>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-1 text-3xs text-muted-foreground">
                <span>{modes.length === 2 ? "Dark & Light" : modes[0] === "light" ? "Light only" : "Dark only"}</span>
                {theme.source === "custom" && <span>· Custom</span>}
                {theme.source === "host" && <span>· Host</span>}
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
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-secondary px-2.5 py-1 text-xs font-medium text-secondary-foreground hover:bg-accent transition-colors"
        >
          <Upload className="size-3.5" />
          Import theme JSON…
        </button>
        <span className="text-2xs text-muted-foreground">Supports T3 Code v1 &amp; VS Code theme JSON</span>
      </div>

      {importError && (
        <div role="alert" className="rounded-md border border-error/40 bg-error-surface px-2.5 py-1.5 text-xs text-error-foreground">
          {importError}
        </div>
      )}
    </div>
  );
}
