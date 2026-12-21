// What the app says about a control whose upstream feature (solidcraft's) NuoCAD has not ported yet, in one table so a
// build can say it in other words. The default below is the developer wording, close to upstream's own disabled
// reasons: it names the command or the ledger state. nuocad.com's release replaces it with the visitor wording of
// unportedVisitor.ts (main.tsx, under VITE_LEGAL_LINKS), which no other build bundles: the dev server,
// `bun run build:distribution` and an embedding app keep this one. Read it through `unported()` when the text is shown,
// never into a module-level constant, which would keep the wording the module loaded with.
//
// Only the app's own UI reads it. The refusals agents get (MCP and command errors in src/ops/) stay precise in every
// build and are not here.

/** Whether unported solidcraft placeholders are shown in the UI: kept in local development (`bun run dev` and tests)
 *  with a visible `.unported` marker, and compiled out of production builds (`vite build`, `build-release.sh`,
 *  `build:distribution`, `build:lib`) because Vite statically folds `import.meta.env.DEV` to `false`. */
export const SHOW_UNPORTED: boolean = import.meta.env.DEV;

export const DEVELOPER_WORDING = {
  /** A command of the registry NuoCAD has not ported (actions.ts disabledReason): tooltips and the status line. */
  command: "not ported to NuoCAD yet (ledger: not_started)",
  /** A control without its upstream feature: a menu row, a viewport button, a line type. */
  control: "not ported to NuoCAD yet",
  /** After the name of a choice a dialog's list shows but does not offer (To Next, To Object). */
  option: "(not ported)",
  startPage: "The start page is not ported to NuoCAD yet",
  closeDesign: "Closing a design is not ported to NuoCAD yet",
  workspaces: "Changing workspace is not ported to NuoCAD yet (only DESIGN is in the port scope)",
  translucent: "Translucent visual style is not ported to NuoCAD yet",
  rollHistory: "rolling the history marker is not ported to NuoCAD yet (timeline.roll_to)",
  renameFeature: "renaming a feature is not ported to NuoCAD yet (timeline.rename)",
  suppressFeatures: "suppressing is not ported to NuoCAD yet (timeline.suppress)",
  selectionFilter: "the selection filter is not ported to NuoCAD yet",
  extrudeFace: "extruding a face is not ported to NuoCAD yet",
  otherUnits: "Units other than mm are not ported to NuoCAD yet",
  startOffsets: "start offsets are not ported to NuoCAD yet",
  combineNewComponent: "Combine New Component is not ported yet (use component.from_bodies)",
  radiusTypes: "Chord Length, Variable, Spline and Curvature are not ported to NuoCAD yet",
  tangentChains: "tangent chains are not ported to NuoCAD yet",
  stackedOffsets: "offsets stacked one behind another are not ported to NuoCAD yet",
  /** The end of the Measure dialog's Items hint. */
  measureDistances: "(distances between items are not ported yet)",
  /** The end of Emboss's ribbon help (commands.ts COMMAND_HELP). */
  embossRoundFaces: "(round faces are not ported to NuoCAD yet)",
  /** The end of a refused value where a typed expression would have been taken: three spellings, as the dialogs had. */
  expressions: "(expressions are not ported yet)",
  expressionsInNuoCAD: "(expressions are not ported to NuoCAD yet)",
  parameterExpressions: "(parameter expressions are not ported yet)",
};

export type UnportedWording = { readonly [K in keyof typeof DEVELOPER_WORDING]: string };

let wording: UnportedWording = DEVELOPER_WORDING;

/** The wording the app shows now. */
export function unported(): UnportedWording {
  return wording;
}

/** Replaces the wording for the whole app; main.tsx calls it before the app mounts. */
export function setUnportedWording(next: UnportedWording): void {
  wording = next;
}
