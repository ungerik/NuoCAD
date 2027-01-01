// A calls file with input steps, replayed in the app (docs/plans/2026-12-18-agent-views.md, step V8): its calls go
// through the store as the UI sends them, its reads through the store's read, its input steps through the `ui` tool's
// endpoint (input.ts) as a person's clicks and keys, so an interaction bug (a click that picks the wrong face, a typed
// value lost) replays as a test. The browser lane runs it (tests/browser-input.test.ts) on tests/sessions/browser/;
// the headless recorder (runtime/record.ts) refuses a file with input steps.

import { substituteRefs } from "../../ops/refs.js";
import { departure, type CallsFile } from "../../runtime/record.js";
import type { OpCall } from "../../runtime/protocol.js";
import type { ToolResult } from "../../mcp/tool.js";
import { uiInput, type UiEndpoint } from "../../mcp/ui.js";
import { moveRequest, pickRequest, renderRequest, renderResult, ViewRefused, type ViewEndpoint } from "../../mcp/view.js";
import { readByView, VIEW_READS } from "../../view/headless.js";
import { useStore } from "../store.js";
import { camera } from "../viewport/camera.js";
import { errorText } from "../../util/error.js";
import { tabViewEndpoint } from "./view.js";

export type Replayed = { readonly ok: true; readonly steps: number } | { readonly ok: false; readonly what: string };

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

/** Until the user's camera stops moving (a sketch opened turns it to the sketch, animated), at most 3 s: an input at
 *  a world or sketch point is placed through it. */
async function cameraAtRest(): Promise<void> {
  let last = "";
  for (let i = 0; i < 180; i++) {
    const now = JSON.stringify(camera.get());
    if (now === JSON.stringify(camera.goal()) && now === last) return;
    last = now;
    await frame();
  }
}

/** A `view.*` read of a calls file, answered through the tab's view endpoint (mirroring `viewRead` in src/view/headless.ts). */
async function tabViewRead(
  view: ViewEndpoint,
  id: string,
  params: Record<string, unknown>,
): Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: { readonly code: string; readonly what: string } }> {
  const refused = (r: ToolResult) => {
    const e = (r.structured as { error: { code: string; what: string } }).error;
    return { ok: false as const, error: { code: e.code, what: e.what } };
  };
  try {
    switch (id) {
      case "view.render": {
        const r = renderRequest(params, null);
        return "structured" in r ? refused(r) : { ok: true, value: renderResult(await view.render(r)).structured };
      }
      case "view.state":
        return { ok: true, value: await view.state(null) };
      case "view.apply":
      case "view.fit":
      case "view.home": {
        const r = moveRequest(id, params, null);
        return "structured" in r ? refused(r) : { ok: true, value: await view.move(r) };
      }
      case "view.pick": {
        const r = pickRequest(params, null);
        return "structured" in r ? refused(r) : { ok: true, value: await view.pick(r) };
      }
      default:
        return { ok: false, error: { code: "UnknownCommand", what: `${id} is no view read; a calls file reads ${VIEW_READS.join(", ")}` } };
    }
  } catch (e) {
    if (e instanceof ViewRefused) return { ok: false, error: { code: e.code, what: e.message } };
    throw e;
  }
}

/** Replays `file` in this tab. */
export async function replayInApp(file: CallsFile, ui: UiEndpoint, viewEndpoint?: ViewEndpoint): Promise<Replayed> {
  if (file.assets?.length) return { ok: false, what: "a calls file replayed in the app takes no assets yet" };
  const results: (Record<string, unknown> | null)[] = [];
  const store = () => useStore.getState();
  let views: ViewEndpoint | null = viewEndpoint ?? null;
  for (const [i, c] of file.calls.entries()) {
    const at = `step ${i} ("${c.intent}")`;
    try {
      if ("input" in c) {
        const input = uiInput(c.input, substituteRefs(c.params ?? {}, results));
        if ("structured" in input) return { ok: false, what: `${at}: ${input.text}` };
        await store().settled();
        await cameraAtRest();
        await ui.input(input);
        await store().settled();
        results.push(null);
        continue;
      }
      if ("read" in c) {
        const params = substituteRefs(c.params ?? {}, results) as Record<string, unknown>;
        await store().settled();
        const r = readByView(c.read)
          ? await tabViewRead((views ??= tabViewEndpoint()), c.read, params)
          : await store().read(c.read, params);
        results.push(null);
        if (c.refused) {
          if (r.ok) return { ok: false, what: `${at} answered; the file says it is refused with ${c.refused}` };
          if (r.error.code !== c.refused) return { ok: false, what: `${at} was refused with ${r.error.code}, not ${c.refused}: ${r.error.what}` };
          continue;
        }
        if (!r.ok) return { ok: false, what: `${at} was refused: ${r.error.code}: ${r.error.what}` };
        const want = c.expect === undefined ? undefined : substituteRefs(c.expect, results);
        const off = want === undefined ? null : departure(want, r.value, "", c.tolerance ?? 0);
        if (off) return { ok: false, what: `${at} answered otherwise than the file expects at ${off}: ${JSON.stringify(r.value).slice(0, 400)}` };
        continue;
      }
      const recorded = substituteRefs(c.call, results) as OpCall;
      // An amend without the flag reads its names as the step recorded them, as in the headless recorder; a dialog's edit,
      // which the store takes one without it for, means the bodies called that now.
      const call: OpCall = recorded.op === "amend" ? { ...recorded, current_names: recorded.current_names === true } : recorded;
      const r = await store().mutate(call, c.intent);
      await store().settled();
      if (c.refused) {
        if (r.ok) return { ok: false, what: `${at} landed; the file says it is refused with ${c.refused}` };
        if (r.error.code !== c.refused) return { ok: false, what: `${at} was refused with ${r.error.code}, not ${c.refused}: ${r.error.what}` };
        results.push(null);
        continue;
      }
      if (!r.ok) return { ok: false, what: `${at} was refused: ${r.error.code}: ${r.error.what}` };
      results.push(r.result as unknown as Record<string, unknown>);
    } catch (e) {
      return { ok: false, what: `${at} failed: ${errorText(e)}` };
    }
  }
  return { ok: true, steps: file.calls.length };
}
