// doc.link and doc.open_link (docs/plans/2026-12-27-design-links.md, "Agents"): what File › Copy Link… and Open Link… do,
// for an agent. NuoCAD's own, no port. The host runs them, as it does file.save and doc.open: nuocad-mcp in
// src/mcp/files.ts, the app's tab in src/ui/agent/designLinks.ts.

import { LINK_CAMERAS, LINK_MODES, LINK_PACES, MAX_FILE_TEXT, MAX_LINK_NAME } from "../../project/link.js";
import { defineCommand } from "../registry.js";
import { array, count, flag, integer, number, object, oneOf, optional, string, text } from "../schema.js";

export const docLink = defineCommand({
  id: "doc.link",
  own: true,
  effects: "file-io",
  summary: "Make a NuoCAD link that holds the design as it is now, for the user to open or pass on: anyone with it can open the design in a browser.",
  params: object({
    demo: optional(text(64, "link to this built-in demo by its name instead (sketch-basics), not to the open design")),
    mode: optional(oneOf(LINK_MODES, "what opening it does: edit (an editable copy; the default), view (the finished design, read-only) or play (how it was built, step by step; a demo's default)")),
    pace: optional(oneOf(LINK_PACES, "how playback is timed: even steps (default), recorded (as it was made) or fast (without pauses)")),
    step: optional(number("seconds between even steps, 0.1 to 60; default 1.5")),
    speed: optional(number("how many times faster than recorded, 0.1 to 100; default 1")),
    at: optional(count(0, 9_999_999, "start at this step, or show the design as it was there; 0 is the empty design")),
    loop: optional(flag("play again from the start, for good; default false")),
    paused: optional(flag("wait for a click before playing; default false")),
    ui: optional(oneOf(["none"] as const, "none: only the 3D view, for presenting; needs mode view or play. Default the whole app")),
    cam: optional(oneOf(LINK_CAMERAS, "the view it starts from; default the recorded one, else isometric")),
    name: optional(text(MAX_LINK_NAME, "the design's name; default the open design's")),
    path: optional(text(1000, "where to write the page with a long link, an .html file; default beside the design. The host decides which paths it writes")),
  }),
  result: object({
    link: optional(string("the link, when it is short enough to pass on as text")),
    characters: integer("the link's length"),
    page: optional(text(1000, "the .html file holding a link too long to repeat: the user opens it and clicks the link. Never type such a link out")),
    shown: optional(flag("the app shows the user its Copy Link window with this link")),
    left_out: array(string(), {}, "what the link does not hold of the design's file"),
    advice: optional(string("what to tell the user about the link's length")),
    revision: optional(integer("the revision the link holds")),
  }),
  supported: ["the design in the link itself", "a built-in demo by name", "every playback option of a link"],
  rejected: ["a design too large for a link (save it as a file)", "sessions: the record of the user's view, clicks and voice notes (only the user includes it, in File › Copy Link…)"],
});

export const docOpenLink = defineCommand({
  id: "doc.open_link",
  own: true,
  effects: "file-io",
  summary: "Open the design of a NuoCAD link, or of the https address of a .nuocad file, replacing the one open. It opens as a copy without a file.",
  params: object({ link: text(MAX_FILE_TEXT, "the link, or the https:// address of a design file") }),
  result: object({
    name: string("the design's name"),
    opened: optional(oneOf(["edit", "view", "play"] as const, "what the app did with it, as the link's mode says")),
    revision: integer("the revision of the design opened"),
    left_out: optional(array(string(), {}, "the link's options that were not followed: this version does not know them, or no app is there to follow them (playback, the view)")),
    differs: optional(string("the design builds differently in this version than when the link was made: tell the user")),
    warnings: array(text(1000)),
  }),
  supported: ["a link that holds its design", "the https address of a design file", "in the app: a built-in demo's link, and modes view and play"],
  rejected: ["an address that is not https, or (outside a browser tab, which fetches it itself) one inside the user's network", "a design on GitHub by its short form"],
});
