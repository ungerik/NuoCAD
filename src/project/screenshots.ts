// Screenshots and the representative preview image (`preview.png`) stored in a NuoCAD project
// (docs/plans/2026-12-21-file-storage.md, Decisions D1 and D5).
//
//   preview.png             representative preview PNG stored uncompressed in ZIPs for fast Open-dialog thumbnails and
//                           OS file/folder icons
//   screenshots.jsonl       line 1: {"kind":"screenshots","schema":1,"preview":{"mode":"auto"}|{"mode":"pinned","screenshotId":"..."}}
//                           then one screenshot per line: {"id","rev","at","asset","mime","width","height","title"?,"caption"?,"camera"?,"source"}
//   assets/<sha256>.<ext>   each screenshot's full-resolution image bytes (content-addressed, deduplicated, stored level 0)
//
// Like audio.jsonl and evidence.jsonl, screenshots are sidecar data outside log.jsonl so adding, removing, or pinning a
// screenshot never advances the construction log revision.

import { assetName, MAX_ENTRIES, MAX_PART_BYTES, PREVIEW_FILE, PROJECT_FORMAT, type Project } from "./container.js";
import { ASSET_PATTERN } from "./tree.js";
import { recompressPngMax } from "./png.js";
import { isRecord } from "../util/json.js";

export { PREVIEW_FILE };
export const PREVIEW_WIDTH = 640;
export const PREVIEW_HEIGHT = 400;
export const SCREENSHOTS_INDEX = "screenshots.jsonl";
export const SCREENSHOTS_SCHEMA = 1;
export const MAX_SCREENSHOTS = 1_000;
export const MAX_SCREENSHOT_BYTES = 16 * 2 ** 20;

export type ScreenshotSource = "viewport" | "headless" | "agent" | "imported";

export interface ScreenshotCamera {
  readonly target: readonly [number, number, number];
  readonly yaw: number;
  readonly pitch: number;
  readonly roll?: number | undefined;
  readonly distance: number;
  readonly perspective?: boolean | undefined;
  readonly fov?: number | undefined;
}

export interface ProjectScreenshot {
  readonly id: string;
  /** The log revision at which this screenshot was captured. */
  readonly rev: number;
  /** ISO timestamp when captured. */
  readonly at: string;
  /** Content-addressed asset path (`assets/<sha256>.<ext>`). */
  readonly asset: string;
  /** MIME type (`image/png`, `image/jpeg`, `image/webp`). */
  readonly mime: string;
  readonly width: number;
  readonly height: number;
  readonly title?: string;
  readonly caption?: string;
  readonly camera?: ScreenshotCamera;
  readonly source: ScreenshotSource;
}

export type PreviewMode =
  | { readonly mode: "auto" }
  | { readonly mode: "pinned"; readonly screenshotId: string };

const SCREENSHOT_TYPES: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

/** Extension for a screenshot MIME type, or null if unsupported. */
export function screenshotExt(mime: string): string | null {
  return SCREENSHOT_TYPES[mime.split(";")[0]!.trim().toLowerCase()] ?? null;
}

/** The representative preview PNG bytes carried by `project`, or null when none is stored. */
export function previewOf(project: Project): Uint8Array | null {
  return project.files.get(PREVIEW_FILE) ?? null;
}

export interface ScreenshotsRead {
  readonly screenshots: readonly ProjectScreenshot[];
  readonly preview: PreviewMode;
  readonly warnings: readonly string[];
}

interface IndexState {
  readonly state: "none" | "ok" | "unreadable";
  readonly screenshots: readonly ProjectScreenshot[];
  readonly preview: PreviewMode;
  readonly keptLines: readonly string[];
  readonly warnings: readonly string[];
}

function readIndex(project: Project): IndexState {
  const bytes = project.files.get(SCREENSHOTS_INDEX);
  if (!bytes) return { state: "none", screenshots: [], preview: { mode: "auto" }, keptLines: [], warnings: [] };
  const lines = new TextDecoder().decode(bytes).split("\n").filter((l) => l.trim() !== "");
  let header: unknown = null;
  try {
    header = JSON.parse(lines[0] ?? "");
  } catch {
    header = null;
  }
  if (!isRecord(header) || header["kind"] !== "screenshots" || !Number.isInteger(header["schema"])) {
    return { state: "unreadable", screenshots: [], preview: { mode: "auto" }, keptLines: [], warnings: [`${SCREENSHOTS_INDEX}: line 1 is not its header`] };
  }
  if ((header["schema"] as number) > SCREENSHOTS_SCHEMA) {
    return {
      state: "unreadable",
      screenshots: [],
      preview: { mode: "auto" },
      keptLines: [],
      warnings: [`${SCREENSHOTS_INDEX} is schema ${String(header["schema"])}, newer than this app's ${SCREENSHOTS_SCHEMA}: open it with a newer NuoCAD`],
    };
  }
  const preview = parsePreviewMode(header["preview"]);
  const screenshots: ProjectScreenshot[] = [];
  const keptLines: string[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!;
    let rec: unknown;
    try {
      rec = JSON.parse(line);
    } catch {
      warnings.push(`${SCREENSHOTS_INDEX}:${i + 1}: not JSON; skipped`);
      keptLines.push(line);
      continue;
    }
    const parsed = parseScreenshot(rec);
    if (!parsed) {
      warnings.push(`${SCREENSHOTS_INDEX}:${i + 1}: invalid screenshot entry; skipped`);
      keptLines.push(line);
      continue;
    }
    if (seen.has(parsed.id)) {
      warnings.push(`${SCREENSHOTS_INDEX}:${i + 1}: duplicate screenshot id ${JSON.stringify(parsed.id)}; skipped`);
      continue;
    }
    if (!project.files.has(parsed.asset)) {
      warnings.push(`${SCREENSHOTS_INDEX}:${i + 1}: missing asset ${parsed.asset}; skipped`);
      continue;
    }
    seen.add(parsed.id);
    screenshots.push(parsed);
    keptLines.push(line);
  }
  const validPreview: PreviewMode =
    preview.mode === "pinned" && screenshots.some((s) => s.id === preview.screenshotId)
      ? preview
      : { mode: "auto" };
  return { state: "ok", screenshots, preview: validPreview, keptLines, warnings };
}

function parsePreviewMode(v: unknown): PreviewMode {
  if (isRecord(v) && v["mode"] === "pinned" && typeof v["screenshotId"] === "string" && v["screenshotId"].length > 0) {
    return { mode: "pinned", screenshotId: v["screenshotId"] };
  }
  return { mode: "auto" };
}

function parseScreenshot(v: unknown): ProjectScreenshot | null {
  if (!isRecord(v)) return null;
  if (typeof v["id"] !== "string" || !v["id"]) return null;
  if (!Number.isInteger(v["rev"]) || (v["rev"] as number) < 0) return null;
  if (typeof v["at"] !== "string" || typeof v["asset"] !== "string" || !ASSET_PATTERN.test(v["asset"]) || typeof v["mime"] !== "string") return null;
  if (!Number.isInteger(v["width"]) || (v["width"] as number) <= 0 || !Number.isInteger(v["height"]) || (v["height"] as number) <= 0) return null;
  const source = v["source"];
  if (source !== "viewport" && source !== "headless" && source !== "agent" && source !== "imported") return null;
  return {
    id: v["id"],
    rev: v["rev"] as number,
    at: v["at"],
    asset: v["asset"],
    mime: v["mime"],
    width: v["width"] as number,
    height: v["height"] as number,
    ...(typeof v["title"] === "string" ? { title: v["title"] } : {}),
    ...(typeof v["caption"] === "string" ? { caption: v["caption"] } : {}),
    ...(parseCamera(v["camera"]) ? { camera: parseCamera(v["camera"])! } : {}),
    source,
  };
}

function parseCamera(v: unknown): ScreenshotCamera | null {
  if (!isRecord(v)) return null;
  const t = v["target"];
  if (!Array.isArray(t) || t.length !== 3 || !t.every((x) => typeof x === "number" && Number.isFinite(x))) return null;
  if (typeof v["yaw"] !== "number" || typeof v["pitch"] !== "number" || typeof v["distance"] !== "number") return null;
  return {
    target: [t[0] as number, t[1] as number, t[2] as number],
    yaw: v["yaw"],
    pitch: v["pitch"],
    ...(typeof v["roll"] === "number" ? { roll: v["roll"] } : {}),
    distance: v["distance"],
    ...(typeof v["perspective"] === "boolean" ? { perspective: v["perspective"] } : {}),
    ...(typeof v["fov"] === "number" ? { fov: v["fov"] } : {}),
  };
}

/** Reads every valid screenshot and the preview mode (`auto` or `pinned`) from `project`. */
export function screenshotsOf(project: Project): ScreenshotsRead {
  const r = readIndex(project);
  return { screenshots: r.screenshots, preview: r.preview, warnings: r.warnings };
}

function serializeIndex(preview: PreviewMode, lines: readonly string[]): Uint8Array {
  const header = JSON.stringify({ kind: "screenshots", schema: SCREENSHOTS_SCHEMA, preview });
  return new TextEncoder().encode([header, ...lines].join("\n") + "\n");
}

function mintId(): string {
  return `shot_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export interface AddScreenshotInput {
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly width: number;
  readonly height: number;
  readonly rev: number;
  readonly at?: string;
  readonly id?: string;
  readonly title?: string;
  readonly caption?: string;
  readonly camera?: ScreenshotCamera;
  readonly source: ScreenshotSource;
  /** When true, pin this screenshot as the project's representative preview (`preview.png`). */
  readonly setAsPreview?: boolean;
  /** Optional PNG bytes to write to `preview.png` when `setAsPreview` is true (required if `mime !== "image/png"`). */
  readonly previewPng?: Uint8Array;
}

export type AddScreenshotResult =
  | { readonly ok: true; readonly project: Project; readonly screenshot: ProjectScreenshot }
  | { readonly ok: false; readonly what: string };

/** Adds a screenshot to `project` (returning a new `Project`), optionally pinning it as `preview.png`. */
export function addScreenshot(project: Project, input: AddScreenshotInput): AddScreenshotResult {
  const ext = screenshotExt(input.mime);
  if (!ext) return { ok: false, what: `unsupported screenshot type ${JSON.stringify(input.mime)} (use image/png, image/jpeg or image/webp)` };
  if (input.bytes.length === 0) return { ok: false, what: "screenshot is empty" };
  if (input.bytes.length > MAX_SCREENSHOT_BYTES) return { ok: false, what: `screenshot is ${input.bytes.length} bytes, more than ${MAX_SCREENSHOT_BYTES}` };
  if (!Number.isInteger(input.width) || input.width <= 0 || !Number.isInteger(input.height) || input.height <= 0) {
    return { ok: false, what: "screenshot width and height must be positive integers" };
  }
  const idx = readIndex(project);
  if (idx.state === "unreadable") return { ok: false, what: idx.warnings[0] ?? `${SCREENSHOTS_INDEX} cannot be read` };
  if (idx.screenshots.length >= MAX_SCREENSHOTS) return { ok: false, what: `the project already has ${MAX_SCREENSHOTS} screenshots` };
  if (project.files.size + 4 > MAX_ENTRIES) return { ok: false, what: `the project is near the ${MAX_ENTRIES}-part limit` };

  const id = input.id ?? mintId();
  if (idx.screenshots.some((s) => s.id === id)) return { ok: false, what: `screenshot id ${JSON.stringify(id)} already exists` };

  // Max-compress PNG screenshots before content-address hashing so saved PNGs outside a zip stay compact with valid SHA-256 names.
  const storedBytes = ext === "png" ? recompressPngMax(input.bytes) : input.bytes;
  const asset = assetName(storedBytes, ext);
  const shot: ProjectScreenshot = {
    id,
    rev: input.rev,
    at: input.at ?? new Date().toISOString(),
    asset,
    mime: input.mime,
    width: input.width,
    height: input.height,
    ...(input.title ? { title: input.title } : {}),
    ...(input.caption ? { caption: input.caption } : {}),
    ...(input.camera ? { camera: input.camera } : {}),
    source: input.source,
  };

  let previewBytes: Uint8Array | null = null;
  if (input.setAsPreview) {
    if (input.previewPng) previewBytes = recompressPngMax(input.previewPng);
    else if (ext === "png") previewBytes = storedBytes;
    else return { ok: false, what: "setting a non-PNG screenshot as preview requires PNG preview bytes (previewPng)" };
    if (previewBytes.length > MAX_PART_BYTES) return { ok: false, what: `preview.png is larger than ${MAX_PART_BYTES}` };
  }

  const nextPreview: PreviewMode = input.setAsPreview ? { mode: "pinned", screenshotId: id } : idx.preview;
  const files = new Map(project.files);
  files.set(asset, storedBytes);
  files.set(SCREENSHOTS_INDEX, serializeIndex(nextPreview, [...idx.keptLines, JSON.stringify(shot)]));
  if (previewBytes) files.set(PREVIEW_FILE, previewBytes);
  return { ok: true, project: { manifest: { ...project.manifest, format: PROJECT_FORMAT }, log: project.log, files }, screenshot: shot };
}

/** Removes a screenshot by id. Unreferenced asset bytes are dropped; if it was pinned as the preview, preview mode
 *  reverts to `"auto"` (keeping any existing `preview.png` until the next save updates it). */
export function removeScreenshot(project: Project, id: string): { readonly ok: true; readonly project: Project } | { readonly ok: false; readonly what: string } {
  const idx = readIndex(project);
  if (idx.state === "unreadable") return { ok: false, what: idx.warnings[0] ?? `${SCREENSHOTS_INDEX} cannot be read` };
  const target = idx.screenshots.find((s) => s.id === id);
  if (!target) return { ok: false, what: `no screenshot with id ${JSON.stringify(id)}` };
  const remaining = idx.keptLines.filter((line) => {
    try {
      const parsed = JSON.parse(line) as { id?: unknown };
      return parsed.id !== id;
    } catch {
      return true;
    }
  });
  const nextPreview: PreviewMode = idx.preview.mode === "pinned" && idx.preview.screenshotId === id ? { mode: "auto" } : idx.preview;
  const files = new Map(project.files);
  if (remaining.length === 0) files.delete(SCREENSHOTS_INDEX);
  else files.set(SCREENSHOTS_INDEX, serializeIndex(nextPreview, remaining));
  // Drop the asset only if no other screenshot or log/audio references it (safe check: scan remaining screenshots + log + audio).
  const stillUsed =
    idx.screenshots.some((s) => s.id !== id && s.asset === target.asset) ||
    project.log.includes(target.asset) ||
    (files.has("audio.jsonl") && new TextDecoder().decode(files.get("audio.jsonl")!).includes(target.asset));
  if (!stillUsed) files.delete(target.asset);
  return { ok: true, project: { ...project, files } };
}

/** Pins an existing saved screenshot as the project's representative preview (`preview.png`). */
export function setPreviewScreenshot(
  project: Project,
  id: string,
  previewPng?: Uint8Array,
): { readonly ok: true; readonly project: Project } | { readonly ok: false; readonly what: string } {
  const idx = readIndex(project);
  if (idx.state === "unreadable") return { ok: false, what: idx.warnings[0] ?? `${SCREENSHOTS_INDEX} cannot be read` };
  const target = idx.screenshots.find((s) => s.id === id);
  if (!target) return { ok: false, what: `no screenshot with id ${JSON.stringify(id)}` };
  const assetBytes = project.files.get(target.asset);
  if (!assetBytes) return { ok: false, what: `screenshot asset ${target.asset} is missing` };
  const png = previewPng ? recompressPngMax(previewPng) : screenshotExt(target.mime) === "png" ? recompressPngMax(assetBytes) : null;
  if (!png) return { ok: false, what: `screenshot ${id} is ${target.mime}; pass PNG bytes for preview.png` };
  const files = new Map(project.files);
  files.set(PREVIEW_FILE, png);
  files.set(SCREENSHOTS_INDEX, serializeIndex({ mode: "pinned", screenshotId: id }, idx.keptLines));
  return { ok: true, project: { ...project, files } };
}

/** Switches preview mode back to `"auto"` (auto-generated from the live viewport on Save), optionally replacing
 *  `preview.png` immediately. */
export function setAutoPreview(project: Project, pngBytes?: Uint8Array | null): Project {
  const idx = readIndex(project);
  const files = new Map(project.files);
  if (idx.state === "ok" && idx.keptLines.length > 0) {
    files.set(SCREENSHOTS_INDEX, serializeIndex({ mode: "auto" }, idx.keptLines));
  }
  if (pngBytes !== undefined) {
    if (pngBytes === null) files.delete(PREVIEW_FILE);
    else files.set(PREVIEW_FILE, recompressPngMax(pngBytes));
  }
  return { ...project, files };
}

/** Applies an auto-generated preview image during Save: updates `preview.png` when preview mode is `"auto"`, and leaves
 *  the user's pinned `preview.png` untouched when mode is `"pinned"`. */
export function applyAutoPreview(project: Project, pngBytes: Uint8Array | null): Project {
  const idx = readIndex(project);
  if (idx.preview.mode === "pinned" && project.files.has(PREVIEW_FILE)) return project;
  const files = new Map(project.files);
  if (pngBytes && pngBytes.length > 0) files.set(PREVIEW_FILE, recompressPngMax(pngBytes));
  else files.delete(PREVIEW_FILE);
  return { ...project, files };
}
