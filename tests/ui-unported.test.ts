// @vitest-environment happy-dom
// What the app says about features not ported yet (src/ui/unported.ts): the developer wording by default (the dev
// server, `bun run build:distribution`, an embedding app), nuocad.com's visitor wording (src/ui/unportedVisitor.ts)
// once its entry sets it (main.tsx under VITE_LEGAL_LINKS). That only nuocad.com's build bundles the visitor wording is
// checked on the builds themselves: scripts/test.sh (a plain build has none) and scripts/tests/run.sh (the release).

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { disabledReason } from "../src/ui/actions.js";
import { COMMAND_HELP, COMMANDS, IMPLEMENTED } from "../src/ui/commands.js";
import { offsetCall } from "../src/ui/dialogs/calls.js";
import { patternCall } from "../src/ui/dialogs/pattern.js";
import { AppBar } from "../src/ui/shell/AppBar.js";
import { Timeline } from "../src/ui/shell/Timeline.js";
import { DEVELOPER_WORDING, setUnportedWording, unported } from "../src/ui/unported.js";
import { VISITOR_WORDING } from "../src/ui/unportedVisitor.js";
import { displayMenuItems } from "../src/ui/viewport/navMenus.js";
import { DEFAULT_VIEW_SETTINGS } from "../src/ui/viewport/viewSettings.js";
import { connected } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** What a visitor must not read: porting words, the ledger and its states, the project's internal names, command ids. */
const INTERNAL = /\bport|ledger|not_started|solidcraft|upstream|NuoCAD|\b[a-z]+\.[a-z_]+(\.[a-z_]+)*\b/;

const UNPORTED_COMMAND = COMMANDS.find((c) => !IMPLEMENTED.has(c.id))!.id;

/** Every tooltip of the app bar and the timeline, rendered as the app renders them. */
function titles(): string[] {
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  act(() => root.render(createElement("div", null, createElement(AppBar), createElement(Timeline))));
  const found = [...el.querySelectorAll("[title]")].map((e) => e.getAttribute("title") ?? "");
  act(() => root.unmount());
  el.remove();
  return found;
}

describe("the wording for features not ported yet", () => {
  afterEach(() => setUnportedWording(DEVELOPER_WORDING));

  // Value: protects=the visitor wording says every message the developer wording says, with no internal name, ledger
  // state or command id, and briefly; fails_when=a key is added to one table only, or a visitor text names an
  // internal; why_new=the visitor wording is new (Erik, 2026-12-20); seam=none; no_claim=that the words read well.
  it("has a plain visitor text for every developer message, naming nothing internal", () => {
    expect(Object.keys(VISITOR_WORDING).sort()).toEqual(Object.keys(DEVELOPER_WORDING).sort());
    for (const [key, text] of Object.entries(VISITOR_WORDING)) {
      expect(text, key).not.toMatch(INTERNAL);
      expect(text.length, key).toBeGreaterThan(0);
      expect(text.length, key).toBeLessThanOrEqual(60);
    }
    // The pattern does catch what the developer wording says.
    expect(DEVELOPER_WORDING.rollHistory).toMatch(INTERNAL);
    expect(DEVELOPER_WORDING.command).toMatch(INTERNAL);
  });

  // Value: protects=the dev server, build:distribution and an embedding app keep today's wording, word for word;
  // fails_when=the default changes or a site reads the visitor table; why_new=the wording moved into one table;
  // seam=none; no_claim=none.
  it("keeps the developer wording by default", async () => {
    expect(unported()).toBe(DEVELOPER_WORDING);
    expect(disabledReason(UNPORTED_COMMAND)).toBe("not ported to NuoCAD yet (ledger: not_started)");
    expect(COMMAND_HELP["solid.emboss"]).toMatch(/on flat faces \(round faces are not ported to NuoCAD yet\)\.$/);
    await connected();
    const tips = titles();
    expect(tips).toContain("The start page is not ported to NuoCAD yet");
    expect(tips).toContain("Closing a design is not ported to NuoCAD yet");
    expect(tips.some((t) => t.endsWith("\nrolling the history marker is not ported to NuoCAD yet (timeline.roll_to)"))).toBe(true);
  });

  // Value: protects=nuocad.com's visitors read the visitor wording on the app bar, the timeline, the ribbon's disabled
  // commands and help, the View menu and refused dialog values, and no tooltip there names an internal;
  // fails_when=a site captures its text at module load (so main.tsx's setting comes too late) or keeps a literal;
  // why_new=the visitor wording is new (Erik, 2026-12-20); seam=setUnportedWording, as main.tsx calls it;
  // no_claim=every control of the app (the tables test covers each message once).
  it("shows the visitor wording everywhere once the entry sets it", async () => {
    setUnportedWording(VISITOR_WORDING);
    expect(disabledReason(UNPORTED_COMMAND)).toBe("not available yet");
    expect(COMMAND_HELP["solid.emboss"]).toMatch(/on flat faces \(round faces are not supported yet\)\.$/);
    const view = displayMenuItems(DEFAULT_VIEW_SETTINGS, false).flatMap((r) => (typeof r === "object" && "label" in r && r.disabled ? [r.disabled] : []));
    expect(view).toContain("not available yet");
    expect(view.join("\n")).not.toMatch(INTERNAL);
    const offset = { kind: "offset", curves: ["l1"], mode: "one", distance: "d1", distance2: "-3", flip: true, chain: false } as const;
    expect(offsetCall(offset)).toBe("Distance must be a length such as 2 or 2 mm (formulas are not supported yet)");
    const pattern = { command: "sketch.pattern.circular", entities: ["c1"], center: [0, 0], count: "n" } as unknown as Parameters<typeof patternCall>[0];
    expect(patternCall(pattern)).toBe("Quantity must be a whole number (formulas are not supported yet)");

    await connected();
    const tips = titles();
    expect(tips).toContain("Coming later: a start page");
    expect(tips).toContain("Coming later: closing a design");
    expect(tips).toContain("History marker\nComing later: rolling back the history");
    for (const tip of tips) expect(tip.split("\n").at(-1), tip).not.toMatch(/\bport|ledger|not_started|timeline\./);
  });
});
