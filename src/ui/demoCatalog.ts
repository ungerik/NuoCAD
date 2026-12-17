// The app's demos (docs/plans/2026-11-18-construction-replay.md, "Feature demos", D3): demos/ bundled with the browser
// app, the calls files for the gallery's list, each project file as an asset fetched when picked, and each picture of
// the finished part. Imported only by
// main.tsx, so the library build (src/lib) carries no demos.

import type { CallsFile } from "../runtime/record";
import { catalogOf, type Demo } from "./demos";

const calls = import.meta.glob<CallsFile>("../../demos/*.calls.json", { eager: true, import: "default" });
const urls = import.meta.glob<string>("../../demos/*.nuocad", { eager: true, query: "?url", import: "default" });
const images = import.meta.glob<string>("../../demos/*.png", { eager: true, query: "?url", import: "default" });

/** The demos of demos/, each loading its project file from the URL the bundler gave it. */
export function appDemos(fetchBytes: (url: string) => Promise<Uint8Array> = fetchUrl): Demo[] {
  return catalogOf(calls, Object.fromEntries(Object.entries(urls).map(([p, url]) => [p, () => fetchBytes(url)])), images);
}

async function fetchUrl(url: string): Promise<Uint8Array> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}
