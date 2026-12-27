// The select commands by name, and their refusal, apart from what they do (selectRules.ts): the agent's tools list them
// (src/mcp/view.ts) in a process that may load neither the sketch nor the op layer (tests/library.test.ts). No imports.

/** The commands runSelect answers. */
export const SELECT_RULES = ["select.set", "select.clear", "select.all", "select.invert", "select.boundary", "select.edge_loop", "select.parallel_edges", "select.sharp_edges", "select.same_look"] as const;
export type SelectRule = (typeof SELECT_RULES)[number];

/** What a click on the model picks, one at a time (select.mode). */
export const PICK_MODES = ["faces", "bodies", "features", "parts", "components", "sketch"] as const;
export type PickMode = (typeof PICK_MODES)[number];

/** The select commands that set what a click takes in the window, which need the app (src/ui/viewport/selectMode.ts). */
export const SELECT_SETTINGS = ["select.mode", "select.filter", "select.dimensions_on_click"] as const;
export type SelectSetting = (typeof SELECT_SETTINGS)[number];

/** A select command refused: `what` in upstream's words, `pointer` the parameter at fault. */
export class SelectRefused extends Error {
  constructor(
    what: string,
    readonly pointer: string = "/params",
  ) {
    super(what);
  }
}
