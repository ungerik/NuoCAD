// nuocad.com's wording for what the app does not have yet (unported.ts): plain and short for a visitor, with no
// internal names, ledger states or command ids, and the meaning of each developer message kept. Only nuocad.com's
// release imports it (main.tsx, under VITE_LEGAL_LINKS); every other build tree-shakes it out.

import type { UnportedWording } from "./unported";

export const VISITOR_WORDING: UnportedWording = {
  command: "not available yet",
  control: "not available yet",
  option: "(coming later)",
  startPage: "Coming later: a start page",
  closeDesign: "Coming later: closing a design",
  workspaces: "Coming later: other workspaces",
  translucent: "Coming later: translucent view",
  rollHistory: "Coming later: rolling back the history",
  renameFeature: "Coming later: renaming a feature",
  suppressFeatures: "Coming later: suppressing features",
  selectionFilter: "Coming later: choosing what a click selects",
  extrudeFace: "Coming later: extruding a face",
  otherUnits: "Coming later: units other than mm",
  startOffsets: "Coming later: starting at an offset",
  combineNewComponent: "Coming later: putting the result in a new component",
  radiusTypes: "Coming later: Chord Length, Variable, Spline and Curvature",
  tangentChains: "Coming later: tangent chains",
  stackedOffsets: "Coming later: several offsets one behind another",
  measureDistances: "(distances between items are coming later)",
  embossRoundFaces: "(round faces are not supported yet)",
  expressions: "(formulas are not supported yet)",
  expressionsInNuoCAD: "(formulas are not supported yet)",
  parameterExpressions: "(formulas are not supported yet)",
};
