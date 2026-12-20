// The bridge's own headless runtime (docs/plans/2026-12-18-agent-views.md, step V10, the owner's decision 7;
// src/bridge/headless.ts and the relay's sessions): an agent's call while no tab is linked works on that runtime's
// design instead of answering Unavailable; when a tab links, a session that changed nothing there moves to the tab, and
// one that did stays headless and its reply says so. End to end as bridge-mcp.test.ts.

import { afterEach, describe, expect, it } from "vitest";
import { toolContext } from "../src/mcp/context.js";
import { agent, bridge, cad, cleanUp, structured, tab, text } from "./bridge-support.js";

afterEach(cleanUp);

const sketch = (intent: string, expected_revision = 0) => ({ name: "execute", arguments: { id: "sketch.create", params: { plane: "XY" }, intent, expected_revision } });

describe("a session before any tab links", () => {
  it("works headless, and moves to the tab when one links while it changed nothing", async () => {
    const { url, token } = await bridge();
    const c = await agent(url);
    const first = await c.callTool({ name: "get_state", arguments: {} });
    expect(first.isError).toBeFalsy();
    expect(structured(first)["revision"]).toBe(0);
    expect((first.content as { text?: string }[]).map((x) => x.text).join("\n")).toContain("No NuoCAD tab is linked: this session works on the bridge's own design");
    // A picture, drawn in software.
    const shot = await c.callTool({ name: "screenshot", arguments: { width: 64, height: 40 } });
    expect(shot.isError).toBeFalsy();

    const t = tab(url, token, toolContext(await cad()));
    await t.reach("linked");
    const moved = await c.callTool(sketch("in the tab"));
    expect(moved.isError).toBeFalsy();
    expect(t.calls).toContainEqual({ tool: "execute", intent: "in the tab" });
    expect(t.ctx.revision).toBe(1);
  });

  it("stays headless once it changed the design there, and says so when a tab links", async () => {
    const { url, token } = await bridge();
    const c = await agent(url);
    expect((await c.callTool(sketch("headless work"))).isError).toBeFalsy();
    const t = tab(url, token, toolContext(await cad()));
    await t.reach("linked");
    const after = await c.callTool({ name: "get_state", arguments: {} });
    expect(structured(after)["revision"]).toBe(1); // the headless design's
    expect((after.content as { text?: string }[]).map((x) => x.text).join("\n")).toContain("this session stays on the bridge's own design");
    expect(t.ctx.revision).toBe(0);
    expect(t.calls).toEqual([]);
    // Said once.
    expect(text(await c.callTool({ name: "get_state", arguments: {} }))).not.toContain("stays on");
    // A new session goes to the tab.
    const fresh = await agent(url);
    expect((await fresh.callTool(sketch("a new session"))).isError).toBeFalsy();
    expect(t.ctx.revision).toBe(1);
  });

  it("answers whether a tab is linked at /mcp/status, behind the client credential", async () => {
    const { url, token } = await bridge();
    const { CREDENTIAL } = await import("./bridge-support.js");
    const status = async (auth: string) => fetch(`${url}/mcp/status`, { headers: { Authorization: `Bearer ${auth}` } });
    expect((await status("wrong")).status).toBe(401);
    expect(await (await status(CREDENTIAL)).json()).toMatchObject({ name: "nuocad-bridge", linked: false });
    await tab(url, token, toolContext(await cad())).reach("linked");
    expect(await (await status(CREDENTIAL)).json()).toMatchObject({ linked: true });
  });
});
