// A design linked into another (step A3b1, "Linked designs (A3b)" of docs/plans/2026-11-18-extensions-mesh-assemblies.md;
// upstream solidcraft crates/engine/src/cmd/component_link.rs and crates/engine/src/cmd/link_parameters.rs at
// ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): what the
// design that holds the link reads of the other one. The other design is a file, kept as an asset (assets/<sha256>.nuocad)
// as a STEP import's is; it is built from its own history with the link's parameter values, on its own, and only its
// finished bodies, their looks and its component tree are taken (DesignOps.readLinked, src/ops/cadops.ts). Its history
// stays in its file until component.break_link copies it in.
//
// A body is known by the step that made it in its own design and, in a component placed several times there, by the path
// of placements it stands at; its faces by the names they have there, each with the step that made it before it. Both stay
// while that design keeps the step, so an update of the link keeps what was built on the body.

import type { Body, Topology } from "../kernel/types.js";
import { IDENTITY_MAT, isIdentityMat, type Mat34 } from "../geom/placement.js";
import { ROOT_COMPONENT, type Folded } from "../log/document.js";
import type { ImportedPaint } from "./appearance.js";
import type { ComponentState } from "./components.js";
import type { ErrorBase } from "./errors.js";
import type { ThreadInfo } from "./hole.js";
import type { MaterialCard } from "./materialCard.js";
import type { Material } from "./materials.js";
import type { SourceLookup } from "./sources.js";
import type { Instance, OccurrenceState } from "./occurrences.js";

/** How many levels of designs linked in designs are built (decision 65; upstream's OPENING_DEPTH). */
export const MAX_LINK_DEPTH = 32;
export const TOO_DEEP = `designs are linked in one another more than ${MAX_LINK_DEPTH} levels deep`;

/** The values a link builds the other design with, by parameter name, as numbers: mm, degrees, or without a unit. */
export type LinkValues = Readonly<Record<string, number>>;

/** A finished body of the linked design, in the frame of its component there. */
export interface LinkedBody {
  /** The step that made it in its design (a pattern's copy: `<step>~<place>`). */
  readonly maker: string;
  readonly name: string;
  readonly component: string;
  readonly body: Body;
  /** Its faces, edges and corners by their names there, each qualified by the step that made the body. */
  readonly topology: Topology;
  readonly paint: ImportedPaint | null;
  readonly threads: readonly ThreadInfo[];
  /** Its material, as far as it was given one; `own`: defined by that design, not a built-in one. */
  readonly material: (Material & { readonly own: string | null; readonly card: MaterialCard | null }) | null;
  readonly leftOut: boolean;
  /** The mass it was given (kg), in place of its material's. */
  readonly mass: number | null;
}

export interface LinkedDesign {
  /** The design's name there. */
  readonly name: string;
  readonly bodies: readonly LinkedBody[];
  /** Its components apart from the design itself, a parent before its children, and their placements, in the order made. */
  readonly components: readonly Readonly<ComponentState>[];
  readonly occurrences: readonly Readonly<OccurrenceState>[];
  /** Where each component stands in that design. */
  readonly instances: ReadonlyMap<string, readonly Instance[]>;
  /** Its own part properties and free properties. */
  readonly metadata: Readonly<Record<string, unknown>>;
  /** Its parameters that hold numbers, by name, each with its kind. */
  readonly parameters: readonly { readonly name: string; readonly kind: string | null }[];
  /** What failed there, and what is left out. */
  readonly warnings: readonly string[];
  /** Whether designs are linked in it deeper than MAX_LINK_DEPTH. */
  readonly tooDeep: boolean;
  /** Its steps, for the files the faces of its bodies are numbered by (sources.ts). */
  readonly sources: SourceLookup;
  /** The fingerprint of its history (exportStamp.ts designFingerprint). */
  readonly hash: string;
}

/** What the builder of a link reads of the design (BuildContext.designFile): the design, and the body names in use
 *  outside the link's own steps. */
export interface LinkedDesignInfo {
  readonly design: LinkedDesign;
  readonly taken: ReadonlySet<string>;
}

export type DesignFileRead = LinkedDesign | { readonly error: string; readonly refusal?: ErrorBase };

/** One body as a link that keeps one component shows it: the body, and the placements of its component it stands at, null
 *  for a body of the design itself. */
export interface PlacedBody {
  readonly body: LinkedBody;
  readonly at: readonly string[] | null;
  readonly world: Mat34;
}

/** Every body of the design at every place it stands there. */
export function placedBodies(d: LinkedDesign): PlacedBody[] {
  return d.bodies.flatMap((body): PlacedBody[] =>
    body.component === ROOT_COMPONENT ? [{ body, at: null, world: IDENTITY_MAT }] : (d.instances.get(body.component) ?? []).map((i) => ({ body, at: i.path, world: i.world })),
  );
}

/** The place `at` of component `component`, or undefined when it does not stand there any more. */
export function placeInDesign(d: LinkedDesign, component: string, at: readonly string[]): Mat34 | undefined {
  return d.instances.get(component)?.find((i) => i.path.length === at.length && i.path.every((o, k) => o === at[k]))?.world;
}

/** The step that links another design, and the one that holds one of its bodies. */
export const INSERT_DESIGN = "component.insert_design";
export const DESIGN_BODY = "file.import_design_body";

/** What a linked design's bodies, components and placements are called among the steps a link makes: by the step that
 *  made each in its design, so each keeps its step here while that design keeps its own. */
export const localOfBody = (maker: string, at: readonly string[] | null): string => `body:${maker}${at ? `@${at.join("/")}` : ""}`;
export const localOfComponent = (id: string): string => `part:${id}`;
export const localOfPlacement = (id: string): string => `use:${id}`;
export const componentOfLocal = (local: string): string | null => (local.startsWith("part:") ? local.slice(5) : null);

/** What a linked design gives the components made of it: its own properties, and each component's by its id there. */
export interface DesignProperties {
  readonly root: Readonly<Record<string, unknown>>;
  readonly parts: ReadonlyMap<string, Pick<ComponentState, "metadata" | "properties">>;
}

/** The values a link's design is built with, as numbers: what the steps it made of it hold (`owner`: the link's step). */
export function linkValuesOf(folded: Folded, owner: string): LinkValues {
  const body = folded.steps.find((s) => s.owner === owner && s.command === DESIGN_BODY && !folded.retracted.has(s.stepId));
  return (body?.params["parameters"] as LinkValues | undefined) ?? {};
}

/** `m` unless it leaves everything where it is. */
export const moving = (m: Mat34): Mat34 | null => (isIdentityMat(m, 1e-12) ? null : m);
