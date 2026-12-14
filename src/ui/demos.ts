// The demo gallery (docs/plans/2026-11-18-construction-replay.md, "Feature demos", D3): Help › Demos… lists the demos
// of demos/ by feature group, and picking one plays it as Watch Recording plays a file, at the demo pace. The catalog
// is the app's: src/ui/demoCatalog.ts bundles demos/ and hands it over from main.tsx, so the library build (an
// embedding app) has no gallery unless it sets one (the plan's open point: app only for now).

import type { CallsFile } from "../runtime/record";
import type { DesignRead } from "../project/container";
import { readDesignFile, sessionsOf } from "../project/container";
import { label } from "./commands";
import { play, startReplay, usePace } from "./replay";
import type { Pace } from "./pacing";
import { useStore } from "./store";
import { closeDemos, useDemos } from "./dialogs/demosState";

export { closeDemos, openDemos, useDemos } from "./dialogs/demosState";

/** A demo as the gallery lists it. */
export interface Demo {
  /** Its file name without the extension (`sketch-basics`). */
  readonly name: string;
  readonly title: string;
  readonly group: string;
  readonly order: number;
  readonly description: string;
  /** How many steps it plays. */
  readonly steps: number;
  /** The commands it shows, by their labels, in the order it first uses them. */
  readonly commands: readonly string[];
  /** The URL of its picture of the finished part (`demos/<name>.png`, src/runtime/thumbnail.ts), when it has one. */
  readonly image?: string;
  /** Its project file's bytes (fetched when picked). */
  load(): Promise<Uint8Array>;
}

/** The pace a demo plays at: a step every 1.5 s, growing extrudes and fillets, voice notes heard (the plan's "the demo
 *  pace"). The person's own pace comes back when the demo ends. */
export const DEMO_PACE: Partial<Pace> = { mode: "even", intervalMs: 1500, grow: true, audio: true };


/** The demos the gallery offers, sorted by group (the group of the lowest order first) and by order within it. */
export function setDemoCatalog(list: readonly Demo[]): void {
  const first = new Map<string, number>();
  for (const d of list) first.set(d.group, Math.min(first.get(d.group) ?? Infinity, d.order));
  const sorted = [...list].sort((a, b) => first.get(a.group)! - first.get(b.group)! || a.group.localeCompare(b.group) || a.order - b.order);
  useDemos.setState({ list: sorted });
}

/** A demo from its calls file and a loader for its project. */
export function demoOf(name: string, calls: CallsFile, load: () => Promise<Uint8Array>, image?: string): Demo {
  const commands = [...new Set(calls.calls.map((c) => label(c.call.op === "sketch.edit" ? c.call.command : c.call.op)))];
  return { name, title: calls.title ?? name, group: calls.group ?? "", order: calls.order ?? 0, description: calls.description, steps: calls.calls.length, commands, load, ...(image ? { image } : {}) };
}

/** The gallery's demos from the bundler's view of demos/: the calls files by path, a loader per project file and the
 *  pictures' URLs. A calls file without its project, or one that is no demo, is left out. */
export function catalogOf(calls: Readonly<Record<string, CallsFile>>, projects: Readonly<Record<string, () => Promise<Uint8Array>>>, images: Readonly<Record<string, string>> = {}): Demo[] {
  const byName = new Map(Object.entries(projects).map(([p, load]) => [baseName(p, ".nuocad"), load] as const));
  const imageOf = new Map(Object.entries(images).map(([p, url]) => [baseName(p, ".png"), url] as const));
  return Object.entries(calls).flatMap(([p, file]) => {
    const name = baseName(p, ".calls.json");
    const load = byName.get(name);
    return load && file.title !== undefined ? [demoOf(name, file, load, imageOf.get(name))] : [];
  });
}

const baseName = (p: string, ext: string) => p.slice(p.lastIndexOf("/") + 1).replace(ext, "");

/** The pace the person had before a demo set its own; put back when the demo's replay ends. */
let ownPace: Pace | null = null;

/** Plays a demo: its project read as Watch Recording reads a file, replayed at the demo pace from the start. False (the
 *  status line says why) when it could not be read or did not begin. */
export async function playDemo(demo: Demo, read: (bytes: Uint8Array) => Promise<DesignRead> = async (b) => readDesignFile(b)): Promise<boolean> {
  closeDemos();
  const s = useStore.getState();
  let bytes: Uint8Array;
  try {
    bytes = await demo.load();
  } catch (e) {
    return s.say(`Demo ${demo.title}: ${e instanceof Error ? e.message : String(e)}`, true), false;
  }
  const r = await read(bytes);
  if (!r.ok) return s.say(`Demo ${demo.title}: ${r.code}: ${r.what}`, true), false;
  const own = ownPace ?? usePace.getState();
  usePace.setState(DEMO_PACE);
  // Set once the replay began: startReplay ends a replay already running, whose end must not put this pace back.
  ownPace = null;
  const began = await startReplay({ text: r.project.log, source: `the demo "${demo.title}"`, tracks: [...sessionsOf(r.project).values()], project: r.project });
  if (!began) {
    usePace.setState(own);
    return false;
  }
  ownPace = own;
  void play();
  return true;
}

// The demo's replay ended (End Replay, Esc, Watch Recording, another demo): the person's pace comes back.
useStore.subscribe((n, p) => {
  if (p.replay && !n.replay && ownPace) {
    usePace.setState(ownPace);
    ownPace = null;
  }
});
