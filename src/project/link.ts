// Design links (docs/plans/2026-12-27-design-links.md): what stands after the `#` of NuoCAD's address, as `key=value`
// pairs joined by `&`: one source (a demo, a design file carried in the link itself, the address of one) and options.
// A link is written by strangers and stays valid for good, so this file only reads it as data and changes nothing: no
// interface code, so the page, the desktop app and nuocad-mcp share it. Not URLSearchParams: it turns a `+` into a space.
//
// Refused: a source given twice, two sources, a value past its bound or not percent-encoded right. Left out with a
// notice: an option, or an option's value, this version does not know, so a newer version's link still opens.

import type { State } from "../ops/cadops.js";
import { fromBase64, toBase64 } from "../util/base64.js";
import { crc32 } from "../util/crc32.js";
import type { Project } from "./container.js";

/** The address links are made with, whatever host the app runs on (the desktop app has none of its own). */
export const LINK_HOME = "https://nuocad.com/";

/** The most characters a `file=` value may have: the file itself, a third larger as base64url. */
export const MAX_FILE_TEXT = 2 * 2 ** 20;
/** The most bytes a linked design's parts may expand to: tighter than a file's own bound, as a small zip can expand to
 *  that, and a link is opened with less thought than a file. */
export const LINKED_FILE_EXPANDED = 64 * 2 ** 20;
export const LINKED_URL_BYTES = 64 * 2 ** 20;
export const LINKED_URL_EXPANDED = 256 * 2 ** 20;
const MAX_URL_TEXT = 4096;
/** The longest design name a link gives. */
export const MAX_LINK_NAME = 200;
/** From this length on some chat programs cut a link (Discord takes 2,000 characters). */
export const LONG_LINK = 2000;
/** Longer links are not made: the design goes into a file to host or send instead. */
export const MAX_MADE_LINK = 32_000;

export type LinkSource =
  /** A built-in demo by its file name in demos/ without the extension. */
  | { readonly kind: "demo"; readonly name: string }
  /** A .nuocad file's bytes as base64url. */
  | { readonly kind: "file"; readonly data: string }
  /** The https address of a design file. */
  | { readonly kind: "url"; readonly url: string };

export const LINK_MODES = ["edit", "view", "play"] as const;
export type LinkMode = (typeof LINK_MODES)[number];
export const LINK_PACES = ["even", "recorded", "fast"] as const;
export type LinkPace = (typeof LINK_PACES)[number];
export const LINK_CAMERAS = ["iso", "front", "back", "left", "right", "top", "bottom"] as const;
export type LinkCamera = (typeof LINK_CAMERAS)[number];

/** What a link says besides its source; each absent when the link does not say. */
export interface LinkOptions {
  /** An editable copy, the finished design read-only, or its construction played. */
  readonly mode?: LinkMode;
  readonly pace?: LinkPace;
  /** Seconds between even steps. */
  readonly step?: number;
  /** How many times faster than recorded. */
  readonly speed?: number;
  /** The log entry to start at, or to show the design at. */
  readonly at?: number;
  /** Play again from the start, for good. */
  readonly loop?: true;
  /** Wait for a click before playing. */
  readonly paused?: true;
  /** `none`: only the 3D view and what plays it. */
  readonly ui?: "none";
  readonly cam?: LinkCamera;
  /** The design's name. */
  readonly name?: string;
}

export interface DesignLink {
  readonly source: LinkSource;
  readonly options: LinkOptions;
  /** The pairs left out because this version does not know them, as written (shortened). */
  readonly ignored: readonly string[];
}

/** A link read, null when the text names no design (an anchor of the page), or why it is refused. */
export type LinkRead = { readonly ok: true; readonly link: DesignLink | null } | { readonly ok: false; readonly what: string };

/** Sources of the plan's later steps: a link that names one was made by a newer version, not by mistake. */
const LATER_SOURCES: Readonly<Record<string, string>> = { gh: "a design on GitHub", dropbox: "a design in Dropbox" };
const SOURCES: ReadonlySet<string> = new Set(["demo", "file", "url", ...Object.keys(LATER_SOURCES)]);

/** Reads the part after the `#` (with or without it). */
export function readLinkHash(hash: string): LinkRead {
  const refuse = (what: string): LinkRead => ({ ok: false, what });
  const text = hash.startsWith("#") ? hash.slice(1) : hash;
  if (text === "") return { ok: true, link: null };
  // Bounded before it is split: the file, and room for the rest.
  if (text.length > MAX_FILE_TEXT + 3 * MAX_URL_TEXT) return refuse(`the link is ${text.length} characters long, more than a link may be`);
  const values = new Map<string, string>();
  for (const pair of text.split("&")) {
    if (pair === "") continue;
    const eq = pair.indexOf("=");
    const key = eq < 0 ? pair : pair.slice(0, eq);
    let value: string;
    try {
      value = eq < 0 ? "" : decodeURIComponent(pair.slice(eq + 1));
    } catch {
      return SOURCES.has(key) || values.size > 0 ? refuse(`the link's "${shown(key)}" is damaged (a % that encodes nothing)`) : { ok: true, link: null };
    }
    if (values.has(key)) return refuse(`the link gives "${shown(key)}" twice`);
    values.set(key, value);
  }
  const named = [...values.keys()].filter((k) => SOURCES.has(k));
  if (named.length === 0) return { ok: true, link: null };
  if (named.length > 1) return refuse(`the link names ${named.length} designs (${named.join(", ")}); a link opens one`);
  const key = named[0]!;
  const later = Object.hasOwn(LATER_SOURCES, key) ? LATER_SOURCES[key] : undefined;
  if (later) return refuse(`the link opens ${later}, which this version of NuoCAD cannot do yet`);
  const source = readSource(key as "demo" | "file" | "url", values.get(key)!);
  if (typeof source === "string") return refuse(source);
  values.delete(key);
  const { options, ignored } = readOptions(values);
  return { ok: true, link: { source, options, ignored } };
}

/** Reads a whole link as a person pastes it: an https address with a `#`, a `nuocad://` address, or the part after the
 *  `#` alone. Which site it names does not matter: the part after the `#` says all, and no site is asked. */
export function readLinkText(text: string): LinkRead {
  const t = text.trim();
  const hash = t.indexOf("#");
  if (hash >= 0) {
    if (hash > 0 && !/^(https?|nuocad):\/\/[^\s]*$/i.test(t.slice(0, hash))) return { ok: false, what: "this is not a link to a design" };
    const r = readLinkHash(t.slice(hash));
    return r.ok && r.link === null ? { ok: false, what: "the link names no design" } : r;
  }
  if (/^https:\/\//i.test(t)) {
    // The address of a design file itself.
    const source = readSource("url", t);
    return typeof source === "string" ? { ok: false, what: source } : { ok: true, link: { source, options: {}, ignored: [] } };
  }
  return { ok: false, what: "this is not a link to a design" };
}

function readSource(key: "demo" | "file" | "url", value: string): LinkSource | string {
  if (key === "demo") return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value) && value.length <= 64 ? { kind: "demo", name: value } : `the link names no demo ("${shown(value)}")`;
  if (key === "file") {
    if (value === "") return "the link's design is empty: it was probably cut by the app it was sent with";
    return value.length > MAX_FILE_TEXT ? `the design in the link is ${value.length} characters long, more than the ${MAX_FILE_TEXT} a link may carry` : { kind: "file", data: value };
  }
  const url = checkedDesignUrl(value);
  return typeof url === "string" ? url : { kind: "url", url: url.href };
}

/** The https address a design may be loaded from, or why not: no user name or password in it and no port of its own. A
 *  GitHub page of a file (`/blob/`, `/raw/`), which other sites may not read, becomes its address on GitHub's file
 *  server. The desktop app's and the MCP server's fetchers check where the name leads besides. */
export function checkedDesignUrl(text: string): URL | string {
  if (text.length > MAX_URL_TEXT) return `the design's address is ${text.length} characters long, more than the ${MAX_URL_TEXT} it may have`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return `"${shown(text)}" is no web address`;
  }
  if (url.protocol !== "https:") return `a design is loaded from an https:// address only, not "${shown(text)}"`;
  if (url.username || url.password) return "the design's address holds a user name or password, which a link never carries";
  if (url.port !== "") return `the design's address names port ${url.port}; only the usual https port is used`;
  url.hash = "";
  const github = url.hostname === "github.com" ? /^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/(.+)$/.exec(url.pathname) : null;
  return github ? new URL(`https://${GITHUB_FILES}/${github[1]}/${github[2]}/${github[3]}`) : url;
}

/** The file's name in a design's address as a person reads it, one plain line; "" when the address ends in no name. */
export function fileNameIn(url: URL): string {
  const last = url.pathname.split("/").at(-1) ?? "";
  try {
    return cleanName(decodeURIComponent(last));
  } catch {
    return last;
  }
}

/** GitHub's file server: the one host a design is loaded from without asking (the plan's decision 6). */
export const GITHUB_FILES = "raw.githubusercontent.com";

function readOptions(values: ReadonlyMap<string, string>): { options: LinkOptions; ignored: string[] } {
  const ignored: string[] = [];
  const options: { -readonly [K in keyof LinkOptions]: LinkOptions[K] } = {};
  const oneOf = <T extends string>(list: readonly T[], v: string): T | undefined => list.find((x) => x === v);
  const number = (v: string, min: number, max: number): number | undefined => (/^\d+(\.\d+)?$/.test(v) && Number(v) >= min && Number(v) <= max ? Number(v) : undefined);
  const take = <K extends keyof LinkOptions>(key: K, v: LinkOptions[K] | undefined): boolean => (v === undefined ? false : ((options[key] = v), true));
  const flag = (v: string): true | undefined => (v === "" || v === "1" || v === "true" ? true : undefined);
  for (const [key, v] of values) {
    let known: boolean;
    switch (key) {
      case "mode":
        known = take("mode", oneOf(LINK_MODES, v));
        break;
      case "pace":
        known = take("pace", oneOf(LINK_PACES, v));
        break;
      case "step":
        known = take("step", number(v, 0.1, 60));
        break;
      case "speed":
        known = take("speed", number(v, 0.1, 100));
        break;
      case "at":
        known = take("at", /^\d{1,7}$/.test(v) ? Number(v) : undefined);
        break;
      case "loop":
        known = take("loop", flag(v));
        break;
      case "paused":
        known = take("paused", flag(v));
        break;
      case "ui":
        known = take("ui", oneOf(["none"] as const, v));
        break;
      case "cam":
        known = take("cam", oneOf(LINK_CAMERAS, v));
        break;
      case "name": {
        const name = cleanName(v);
        known = take("name", name === "" ? undefined : name);
        break;
      }
      default:
        known = false;
    }
    if (!known) ignored.push(shown(v === "" ? key : `${key}=${v}`));
  }
  return { options, ignored };
}

/** A name as a link may give it: one line, no control or text-direction characters, at most MAX_LINK_NAME characters. */
function cleanName(name: string): string {
  return [...name.replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029]+/gu, " ").trim()].slice(0, MAX_LINK_NAME).join("");
}

/** A piece of a link in a message: shortened. */
function shown(s: string): string {
  const t = cleanName(s);
  return t.length > 60 ? `${t.slice(0, 57)}…` : t;
}

/** The link's part after the `#`. A `file` stands last, so a link that was cut short lost the end of the file and
 *  nothing else, which the reader notices (a zip's directory stands at its end). */
export function linkHash(source: LinkSource, options: LinkOptions = {}): string {
  const o = (Object.keys(options) as (keyof LinkOptions)[]).flatMap((k) => {
    const v = options[k];
    return v === undefined ? [] : v === true ? [k] : [`${k}=${encoded(String(v))}`];
  });
  if (source.kind === "file") return [...o, `file=${source.data}`].join("&");
  return [source.kind === "demo" ? `demo=${source.name}` : `url=${encoded(source.url)}`, ...o].join("&");
}

/** Percent-encoded as far as a link needs it: `/` and `:` stay readable. */
const encoded = (v: string) => encodeURIComponent(v).replace(/%2F/g, "/").replace(/%3A/g, ":");

export function designLink(source: LinkSource, options: LinkOptions = {}, home: string = LINK_HOME): string {
  return `${home}#${linkHash(source, options)}`;
}

export function toBase64Url(bytes: Uint8Array): string {
  return toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The bytes of a `file=` value, or null when a character in it is none of base64url's (the usual base64 is read too). */
export function fromBase64Url(text: string): Uint8Array | null {
  const t = text.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]*$/.test(t)) return null;
  // One character more than whole bytes: the link was cut within a byte. What is there is read.
  const whole = t.length % 4 === 1 ? t.slice(0, -1) : t;
  return fromBase64(whole.padEnd(Math.ceil(whole.length / 4) * 4, "="));
}

/** What the design built when its link was made, kept in the file's manifest (`link`), so a later version that builds
 *  something else can say so (the plan's decision 3). */
export interface LinkResult {
  readonly version: string;
  readonly bodies: number;
  /** The closed bodies' volume together, mm³. */
  readonly volume: number;
  /** min x, y, z, max x, y, z in mm; null for a design without bodies. */
  readonly bounds: readonly number[] | null;
}

/** What this version (`version`: src/version.ts, which the CAD worker's bundle must not hold) builds of a design, from
 *  its state. */
export function linkResult(state: Pick<State, "bodies">, version: string): LinkResult {
  let volume = 0;
  let bounds: number[] | null = null;
  for (const { measures: m } of state.bodies) {
    if (m.closed) volume += m.volume_mm3 ?? 0;
    const box = [...m.bbox.min, ...m.bbox.max];
    bounds = bounds === null ? box : bounds.map((v, i) => (i < 3 ? Math.min(v, box[i]!) : Math.max(v, box[i]!)));
  }
  const round = (v: number) => Number(v.toFixed(4));
  return { version, bodies: state.bodies.length, volume: round(volume), bounds: bounds?.map(round) ?? null };
}

/** The design as a link carries it, and what was left out: without the author's session tracks, voice notes and export
 *  records unless `sessions`, as a link is passed on further than a file. The log goes along whole. */
export function linkProject(project: Project, result: LinkResult | null, sessions = false): { project: Project; left: readonly string[] } {
  const left = new Set<string>();
  const files = new Map(
    [...project.files].filter(([name]) => {
      // The images and imported files the log names are the design; a voice note's asset is named by its index only.
      if (sessions || (name.startsWith("assets/") && project.log.includes(name.slice(7, 71)))) return true;
      left.add(name.startsWith("sessions/") ? "session tracks" : name.startsWith("assets/") || name === "audio.jsonl" ? "voice notes" : name === "evidence.jsonl" ? "export records" : "other files");
      return false;
    }),
  );
  // A record from the link this design itself came from is not this one's.
  const { link: _before, ...manifest } = project.manifest;
  return { project: { manifest: { ...manifest, ...(result ? { link: { ...result, log: logSum(project.log) } } : {}) }, log: project.log, files }, left: [...left] };
}

/** The checksum tying a recorded result to the log it was built from. */
const logSum = (log: string) => crc32(new TextEncoder().encode(log));

/** The result a linked file's manifest records, or null (a file not made for a link, a damaged record, or one of the
 *  design as it was before it was edited or cut at a step). */
export function linkResultOf(project: Project): LinkResult | null {
  const r = project.manifest["link"];
  if (r === null || typeof r !== "object" || Array.isArray(r)) return null;
  const { version, bodies, volume, bounds, log } = r as Record<string, unknown>;
  if (log !== logSum(project.log)) return null;
  const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
  if (typeof version !== "string" || !finite(bodies) || !finite(volume)) return null;
  if (bounds !== null && !(Array.isArray(bounds) && bounds.length === 6 && bounds.every(finite))) return null;
  return { version: cleanName(version).slice(0, 40), bodies, volume, bounds: bounds as readonly number[] | null };
}

/** Whether two results differ by more than another machine's rounding: a body more or less, the volume by more than a
 *  millionth, or a bound by more than a micrometre and a millionth of the size. */
export function resultsDiffer(a: LinkResult, b: LinkResult): boolean {
  if (a.bodies !== b.bodies || (a.bounds === null) !== (b.bounds === null)) return true;
  if (Math.abs(a.volume - b.volume) > Math.max(1e-3, 1e-6 * Math.abs(a.volume))) return true;
  const size = Math.max(1, ...(a.bounds ?? []).map(Math.abs));
  return (a.bounds ?? []).some((v, i) => Math.abs(v - b.bounds![i]!) > 1e-3 + 1e-6 * size);
}

/** The version a linked design was made with, when this one (`version`) builds something else from the same steps:
 *  `state` is what it built of all of them. */
export function builtOtherwise(project: Project, state: Pick<State, "bodies">, version: string): string | null {
  const made = linkResultOf(project);
  return made && resultsDiffer(made, linkResult(state, version)) ? made.version : null;
}
