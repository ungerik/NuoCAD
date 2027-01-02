// What the history marker (marker.ts) leaves out, as a state, an answer and a warning tell it. It imports nothing, so that
// the command files can use it.

/** What is rolled back, as a state and an answer tell it. */
export interface RolledBack {
  /** How many features are in front of the marker, which is the place a new one gets. */
  readonly position: number;
  /** How many features the timeline has. */
  readonly feature_count: number;
  /** The feature in front of the marker, null at the start, and the one behind it. */
  readonly after: { readonly feature: string; readonly name: string } | null;
  readonly before: { readonly feature: string; readonly name: string };
}

/** What an export says of a design that is not all there. */
export const leavesOut = (r: RolledBack): string => `the history is rolled back: ${r.feature_count - r.position} of ${r.feature_count} features are left out (timeline.roll_to_end brings them back)`;
