// Construction replay without a UI (docs/plans/2026-11-18-construction-replay.md step 2): the design as it stood after
// any prefix of a recorded log, and a fingerprint of it to compare against a golden one. Replay appends the recorded
// entries as they are (decision 2): each keeps what its step decided when it landed, so a replay tests the kernel, the
// solver and the replayer, not snapping or id assignment. One Replayer serves every prefix, so its memo makes a step
// forwards or backwards cost one step's work, not the whole path's (the walk itself is still the prefix's length).

import type { Kernel } from "../kernel/kernel.js";
import { revertedFrom, type Entry, type LogEntry } from "../log/document.js";
import type { SketchSolver } from "../sketch/solver.js";
import type { AssetStore } from "./assets.js";
import { DesignOps } from "./cadops.js";
import { Replayer } from "./replay.js";
import type { SavedSection } from "./section.js";

/** Which entries a replay walks: every entry in the order it was appended (an undo is seen as an undo), or only the
 *  entries the final design is built from, in order. */
export type History = "everything" | "path";

/** Whether a request names a history (and not, say, a key every object has, like "constructor"). */
export function isHistory(h: unknown): h is History {
  return h === "everything" || h === "path";
}

/** The entries a history walks. `path` keeps the final head's ancestors without the head moves (an undone dead end and
 *  the undo that left it are gone). */
export function historyOf(entries: readonly LogEntry[], history: History): Entry[] {
  if (history === "everything") return entries.map((r) => r.entry);
  const onPath = new Set<number>();
  // The head after the last entry, walked back through parents, as DocumentLog.path() does.
  let head = -1;
  for (const r of entries) head = r.entry.kind === "head" && revertedFrom(r.entry) === undefined ? r.entry.to : r.index;
  for (let i = head; i >= 0; i = entries[i]!.parent) if (entries[i]!.entry.kind !== "head") onPath.add(i);
  return entries.filter((r) => onPath.has(r.index)).map((r) => r.entry);
}

/** Replays prefixes of one log on a shared replayer. */
export class LogPlayer {
  private replayer: Replayer;

  /** `assets`: the images the log's canvases name, which every prefix shares (the open document's for its own replay, a
   *  watched file's for that file's); none by default. */
  constructor(
    private readonly kernel: Kernel,
    private readonly solver: SketchSolver,
    private readonly assets?: AssetStore,
  ) {
    this.replayer = new Replayer(kernel, solver);
  }

  /** Starts anew after the kernel started again, which took every body this has built. */
  rebuild(): void {
    this.replayer = this.replayer.afresh();
  }

  /** The design after the first `upTo` entries, as a document of its own (the open document is never touched). */
  at(entries: readonly Entry[], upTo: number): DesignOps {
    return DesignOps.fromEntries(this.kernel, this.solver, entries.slice(0, Math.max(0, Math.min(upTo, entries.length))), { replayer: this.replayer, ...(this.assets ? { assets: this.assets } : {}) });
  }
}

/** The design after the first `upTo` entries, on a replayer of its own. */
export function replayLog(kernel: Kernel, solver: SketchSolver, entries: readonly Entry[], upTo = entries.length): DesignOps {
  return new LogPlayer(kernel, solver).at(entries, upTo);
}

/** What a design builds, as a golden file records it after each entry. */
export interface Fingerprint {
  readonly revision: number;
  readonly head: number;
  readonly steps: readonly { readonly step: string; readonly command: string; readonly status: string; readonly component?: string }[];
  readonly bodies: readonly {
    readonly name: string;
    readonly step: string;
    readonly component?: string;
    /** Null for a surface body, which encloses none. */
    readonly volume: number | null;
    readonly area: number;
    /** min x, y, z, max x, y, z in mm. */
    readonly bbox: readonly number[];
    readonly faces: number;
    readonly edges: number;
  }[];
  /** Each sketch's point and curve ids and its degrees of freedom; with 3D curves, each wire's id and fit points and the
   *  ids of the 3D constraints (absent without them, so a golden file of a design without them reads as before). */
  readonly sketches: readonly { readonly step: string; readonly points: readonly string[]; readonly curves: readonly string[]; readonly dof: number; readonly component?: string; readonly wires?: readonly { readonly id: string; readonly fit: readonly (readonly number[])[] }[]; readonly wire_constraints?: readonly string[] }[];
  readonly conflicts: readonly string[];
  /** Where the components are placed (step A1), when the design has any component: each placement's component, parent,
   *  name, grounding and its row-major 3×4 transform in the parent. */
  readonly occurrences?: readonly { readonly id: string; readonly component: string; readonly parent: string; readonly name: string; readonly grounded: boolean; readonly transform: readonly number[] }[];
  /** The construction planes, axes and points, when the design has any: `at` is a plane's or axis's origin or where the
   *  point is, mm; `dir` a plane's normal and x axis, or the way an axis runs. */
  readonly construction?: readonly { readonly step: string; readonly kind: "plane" | "axis" | "point"; readonly name: string; readonly component?: string; readonly at: readonly number[]; readonly dir?: readonly number[] }[];
  /** How many requirements stand in each status, while the design has any. */
  readonly requirements?: Readonly<Record<string, number>>;
  /** The canvases (reference images), when the design has any: what each shows and where its corners are (bottom-left,
   *  bottom-right, top-right, top-left, x y z each, in mm). Absent without canvases, so a golden file of a design without
   *  them reads as before. They build no geometry, so nothing else in the fingerprint follows from them. */
  readonly canvases?: readonly { readonly id: string; readonly name: string; readonly asset: string; readonly visible: boolean; readonly locked: boolean; readonly anchored: boolean; readonly corners: readonly number[] }[];
  /** The design properties (metadata.ts), when the design has any: the metadata object as saved. Absent without them, so
   *  a golden file of a design without them reads as before. */
  readonly metadata?: Readonly<Record<string, unknown>>;
  /** Threads recorded on live bodies (solid.hole, solid.thread), `starts` and `modeled` where a thread has them. Absent
   *  without threads. */
  readonly threads?: readonly { readonly step: string; readonly body: string; readonly designation: string; readonly drill_diameter: number; readonly start: number; readonly end: number; readonly hand: string; readonly class?: string; readonly starts?: number; readonly modeled?: true }[];
  /** Non-root components (C1), when the design has any. Absent when all-root so pre-C1 golden files read as before. */
  readonly components?: readonly { readonly id: string; readonly name: string; readonly parent: string; readonly metadata?: Readonly<Record<string, unknown>>; readonly properties?: Readonly<Record<string, string>> }[];
  /** The saved Section Analyses (section.ts) in their order, when the design has any: each one's planes as they cut. Absent
   *  without them. They build no geometry, so nothing else in the fingerprint follows from them. */
  readonly sections?: readonly SavedSection[];
  /** Root component name when renamed from "Untitled" (C1). Absent otherwise. */
  readonly rootName?: string;
}

export function fingerprint(ops: DesignOps): Fingerprint {
  const s = ops.getState();
  const of = (x: { readonly component?: string }) => (x.component ? { component: x.component } : {});
  const construction: NonNullable<Fingerprint["construction"]> = [
    ...(s.planes ?? []).map((p) => ({ step: p.id, kind: "plane" as const, name: p.name, ...of(p), at: [...p.frame.origin], dir: [...p.frame.normal, ...p.frame.xDir] })),
    ...(s.axes ?? []).map((a) => ({ step: a.id, kind: "axis" as const, name: a.name, ...of(a), at: [...a.origin], dir: [...a.dir] })),
    ...(s.points ?? []).map((p) => ({ step: p.id, kind: "point" as const, name: p.name, ...of(p), at: [...p.at] })),
  ];
  return {
    revision: s.revision,
    head: s.head,
    steps: s.steps.map((x) => ({ step: x.stepId, command: x.command, status: x.status, ...(x.component ? { component: x.component } : {}) })),
    bodies: s.bodies.map((b) => ({
      name: b.name,
      step: b.step,
      ...(b.component ? { component: b.component } : {}),
      volume: b.measures.volume_mm3,
      area: b.measures.area_mm2,
      bbox: [...b.measures.bbox.min, ...b.measures.bbox.max],
      faces: b.measures.faces,
      edges: b.measures.edges,
    })),
    sketches: ops.sketches().map((k) => ({
      step: k.stepId,
      points: k.points.map((p) => p.id),
      curves: k.curves.map((c) => c.id),
      dof: k.report.dof,
      ...(k.component ? { component: k.component } : {}),
      ...(k.wires?.length ? { wires: k.wires.map((w) => ({ id: w.id, fit: w.fit.map((q) => [...q]), ...(w.link !== undefined ? { link: w.link, ends: [w.pts[0], w.pts.at(-1)] } : {}) })) } : {}),
      ...(k.wireConstraints?.length ? { wire_constraints: k.wireConstraints.map((c) => c.id) } : {}),
    })),
    conflicts: s.conflicts.map((c) => c.conflictKey).sort(),
    ...(s.canvases.length ? { canvases: s.canvases.map((c) => ({ id: c.id, name: c.name, asset: c.asset, visible: c.visible, locked: c.locked, anchored: c.anchored, corners: c.corners.flat() })) } : {}),
    ...(construction.length ? { construction } : {}),
    ...(s.metadata ? { metadata: s.metadata } : {}),
    ...(s.requirements ? { requirements: s.requirements } : {}),
    ...(s.threads?.length ? { threads: s.threads.map((t) => ({ step: t.step, body: t.body, designation: t.designation, drill_diameter: t.drill_diameter, start: t.start, end: t.end, hand: t.hand, ...(t.class ? { class: t.class } : {}), ...(t.starts ? { starts: t.starts } : {}), ...(t.modeled ? { modeled: true as const } : {}) })) } : {}),
    ...(s.components?.length ? { components: s.components.map((c) => ({ id: c.id, name: c.name, parent: c.parent, ...(c.metadata ? { metadata: c.metadata } : {}), ...(c.properties ? { properties: c.properties } : {}) })) } : {}),
    ...(s.occurrences?.length ? { occurrences: s.occurrences.map((o) => ({ id: o.id, component: o.component, parent: o.parent, name: o.name, grounded: o.grounded, transform: [...o.transform] })) } : {}),
    ...(s.savedSections?.length ? { sections: s.savedSections.map((x) => ({ name: x.name, planes: x.planes, hatch: x.hatch })) } : {}),
    ...(s.rootName ? { rootName: s.rootName } : {}),
  };
}

/** How far a measure may move before a replay counts as building something else: volume and area relative to their
 *  size, a bounding box coordinate in mm. Counts, ids and statuses compare exactly. */
export interface Tolerances {
  readonly relative: number;
  readonly mm: number;
}
export const TOLERANCES: Tolerances = { relative: 1e-6, mm: 1e-4 };

/** What differs between a recorded fingerprint and a replayed one, one line each; empty when they agree. */
export function compareFingerprints(want: Fingerprint, got: Fingerprint, tol: Tolerances = TOLERANCES): string[] {
  const out: string[] = [];
  const exact = (what: string, a: unknown, b: unknown) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${what}: recorded ${JSON.stringify(a)}, replayed ${JSON.stringify(b)}`);
  };
  exact("revision", want.revision, got.revision);
  exact("head", want.head, got.head);
  exact("steps", want.steps, got.steps);
  exact("conflicts", want.conflicts, got.conflicts);
  exact("components", want.components ?? [], got.components ?? []);
  const placed = (f: Fingerprint) => (f.occurrences ?? []).map(({ transform: _t, ...rest }) => (void _t, rest));
  exact("occurrences", placed(want), placed(got));
  for (const w of want.occurrences ?? []) {
    const g = got.occurrences?.find((o) => o.id === w.id);
    w.transform.forEach((a, i) => {
      const b = g?.transform[i];
      if (b !== undefined && Math.abs(a - b) > tol.mm) out.push(`occurrence ${w.name} transform [${i}]: recorded ${a}, replayed ${b}`);
    });
  }
  exact("rootName", want.rootName ?? "", got.rootName ?? "");
  exact("bodies", want.bodies.map((b) => [b.name, b.step, b.component ?? ""]), got.bodies.map((b) => [b.name, b.step, b.component ?? ""]));
  for (const w of want.bodies) {
    const g = got.bodies.find((b) => b.name === w.name);
    if (!g) continue;
    const rel = (what: string, a: number, b: number) => {
      if (Math.abs(a - b) > tol.relative * Math.max(1, Math.abs(a))) out.push(`body ${w.name} ${what}: recorded ${a}, replayed ${b}`);
    };
    if (w.volume === null || g.volume === null) exact(`body ${w.name} volume`, w.volume, g.volume);
    else rel("volume", w.volume, g.volume);
    rel("area", w.area, g.area);
    w.bbox.forEach((a, i) => {
      if (Math.abs(a - g.bbox[i]!) > tol.mm) out.push(`body ${w.name} bounding box ${["min x", "min y", "min z", "max x", "max y", "max z"][i]}: recorded ${a}, replayed ${g.bbox[i]}`);
    });
    exact(`body ${w.name} faces`, w.faces, g.faces);
    exact(`body ${w.name} edges`, w.edges, g.edges);
  }
  exact("sketches", want.sketches, got.sketches);
  exact("design properties", want.metadata ?? {}, got.metadata ?? {});
  exact("requirements", want.requirements ?? {}, got.requirements ?? {});
  exact("saved sections", want.sections ?? [], got.sections ?? []);
  exact("threads", want.threads ?? [], got.threads ?? []);
  const built = (f: Fingerprint) => (f.construction ?? []).map(({ at: _a, dir: _d, ...rest }) => (void _a, void _d, rest));
  exact("construction", built(want), built(got));
  if (JSON.stringify(built(want)) === JSON.stringify(built(got))) {
    (want.construction ?? []).forEach((c, i) => {
      const g = got.construction![i]!;
      const far = (a: readonly number[], b: readonly number[], t: number) => a.length !== b.length || a.some((v, k) => Math.abs(v - b[k]!) > t);
      if (far(c.at, g.at, tol.mm) || far(c.dir ?? [], g.dir ?? [], tol.relative)) out.push(`construction ${c.kind} ${c.name}: recorded ${JSON.stringify([c.at, c.dir])}, replayed ${JSON.stringify([g.at, g.dir])}`);
    });
  }
  const shown = (f: Fingerprint) => (f.canvases ?? []).map(({ corners: _c, ...rest }) => (void _c, rest));
  exact("canvases", shown(want), shown(got));
  for (const w of want.canvases ?? []) {
    const g = got.canvases?.find((c) => c.id === w.id);
    w.corners.forEach((a, i) => {
      const b = g?.corners[i];
      if (b !== undefined && Math.abs(a - b) > tol.mm) out.push(`canvas ${w.name} corner ${Math.floor(i / 3)} ${"xyz"[i % 3]}: recorded ${a}, replayed ${b}`);
    });
  }
  return out;
}

/** A recorded session's golden file: the fingerprint after each entry. */
export interface Golden {
  readonly format: "nuocad-golden/1";
  readonly tolerances: Tolerances;
  readonly entries: readonly { readonly index: number; readonly kind: Entry["kind"]; readonly intent: string; readonly fingerprint: Fingerprint }[];
}

/** Replays `entries` entry by entry and records each fingerprint. */
export function goldenOf(player: LogPlayer, entries: readonly Entry[], tolerances: Tolerances = TOLERANCES): Golden {
  return {
    format: "nuocad-golden/1",
    tolerances,
    entries: entries.map((e, i) => ({ index: i, kind: e.kind, intent: e.intent, fingerprint: fingerprint(player.at(entries, i + 1)) })),
  };
}

/** Replays `entries` entry by entry against a golden file: null when every entry builds what it recorded, else the
 *  first entry that does not, with its intent and what moved. */
export function checkGolden(player: LogPlayer, entries: readonly Entry[], golden: Golden): string | null {
  if (golden.entries.length !== entries.length) return `the golden file records ${golden.entries.length} entries, the log has ${entries.length}: write the golden again (scripts/project.ts golden)`;
  for (let i = 0; i < entries.length; i++) {
    const g = golden.entries[i]!;
    const diff = compareFingerprints(g.fingerprint, fingerprint(player.at(entries, i + 1)), golden.tolerances);
    if (diff.length) return `entry ${i} (${entries[i]!.kind}, "${entries[i]!.intent}") builds something else:\n  ${diff.join("\n  ")}`;
  }
  return null;
}

/** A golden file's text: its header, then one entry per line, so a diff shows which entries moved. */
export function goldenText(golden: Golden): string {
  const lines = golden.entries.map((e) => `  ${JSON.stringify(e)}`);
  return `{"format": ${JSON.stringify(golden.format)}, "tolerances": ${JSON.stringify(golden.tolerances)}, "entries": [\n${lines.join(",\n")}\n]}\n`;
}
