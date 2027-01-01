// The debug window's Export as a calls file (docs/plans/2026-12-18-agent-views.md, V4, "From the debug window to a
// regression test"): the calls an agent made, as tests/sessions/ records them. Its changes become calls, its reads and
// pictures reads with `expect` taken from the replies it got, so what went wrong in the debug window becomes
// `bun scripts/project.ts record tests/sessions/<name>.calls.json` and stays a test.
//
// A step id an agent got in a reply becomes `$<n>` (or `$<n>.<path>`) wherever a later call or expect gives it, since a
// recording names its steps afresh. A picture's reply keeps what the software renderer should draw alike (which
// entities carry which tags, which bodies are not seen), not its pixels; a picture taken from the camera the session
// started with (in the tab, the user's) is given the camera its reply names, so the recording looks from there too.
// Left out: what reads the app rather than the design (get_state, get_history, the command list, the selection, the
// user's view), file and external commands, a batch whose steps name each other ("$0" in a calls file is its own call
// 0), and calls the agent got a JSON-RPC error for; the description lists them.
//
// The `ui` tool's input (V8) becomes input steps, which replay only in the app: a file with them belongs in
// tests/sessions/browser/, and its description says so.

import type { CallsFile, RecordedCall, RecordedInput, RecordedRead } from "../runtime/record.js";
import { isRecord } from "../util/json.js";
import type { TapCall } from "./tap.js";

/** A step id as the runtime makes them: a ULID. */
const STEP_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
/** A read's expect at most this big as JSON; past it only its top-level numbers, strings and booleans. */
const MAX_EXPECT_BYTES = 4096;

const MUTATING_TOOLS = new Set(["execute", "batch", "amend", "retract", "resolve"]);
const VIEW_EXPECTS = new Set(["view.render", "view.pick", "view.apply", "view.fit", "view.home"]);

/** The reply's structured value as the tool gave it (callToolResult wraps a value that is no object as `{value}`). */
function structuredOf(result: unknown): unknown {
  if (!isRecord(result)) return undefined;
  const s = result["structuredContent"];
  if (isRecord(s) && Object.keys(s).length === 1 && "value" in s && !isRecord(s["value"])) return s["value"];
  return s;
}

function refusalOf(result: unknown): string | null {
  if (!isRecord(result) || result["isError"] !== true) return null;
  const s = result["structuredContent"];
  const e = isRecord(s) && isRecord(s["error"]) ? s["error"] : null;
  return e && typeof e["code"] === "string" ? e["code"] : "Internal";
}

/** A step id inside a name (`<step>~3`, `<step>:top`), as `substituteRefs` reads `$<n>` there. */
const ID_WITHIN = /(?<![0-9A-Z])[0-9A-HJKMNP-TV-Z]{26}(?=[~:])/g;

/** `v` with every string a step id the map names replaced by its `$<n>` reference, and so the ids inside a name. */
function named(v: unknown, refs: ReadonlyMap<string, string>): unknown {
  if (typeof v === "string") return refs.get(v) ?? (/\s/.test(v) ? v : v.replace(ID_WITHIN, (id) => (/^\$\d+$/.test(refs.get(id) ?? "") ? refs.get(id)! : id)));
  if (Array.isArray(v)) return v.map((x) => named(x, refs));
  if (isRecord(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, named(x, refs)]));
  return v;
}

/** Every step id in call `n`'s result, each with the reference a calls file gives it: `$n` for the step it made, else
 *  `$n.<path>`. The first place an id appears wins. */
function learn(refs: Map<string, string>, n: number, result: unknown): void {
  if (!isRecord(result)) return;
  if (typeof result["feature"] === "string" && !refs.has(result["feature"])) refs.set(result["feature"], `$${n}`);
  const walk = (v: unknown, path: string[]) => {
    if (typeof v === "string") {
      if (STEP_ID.test(v) && !refs.has(v) && path.length) refs.set(v, `$${n}.${path.join(".")}`);
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...path, String(i)]));
    else if (isRecord(v)) for (const [k, x] of Object.entries(v)) if (k !== "operationId") walk(x, [...path, k]);
  };
  walk(result, []);
}

const pick = (o: Record<string, unknown>, keys: readonly string[]) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

/** What a view reply should hold when the software renderer answers it. */
function viewExpect(id: string, s: unknown): Record<string, unknown> | undefined {
  if (!isRecord(s)) return undefined;
  if (id === "view.render") {
    const labelled = Array.isArray(s["labelled"]) ? s["labelled"].filter(isRecord).map((l) => pick(l, ["label", "kind", "body", "index", "ref"])) : [];
    return { labelled, ...(Array.isArray(s["hidden"]) ? { hidden: s["hidden"] } : {}) };
  }
  if (id === "view.pick") {
    // A pixel's ray comes from the picture's camera, which the file replays rounded (cameras.ts): what a pixel meets
    // is kept, not where along the ray. Rays are given outright, so their points and depths stay.
    if (s["frame"] === "rays" || !Array.isArray(s["hits"])) return pick(s, ["frame", "hits"]);
    const hits = s["hits"].map((h) => (isRecord(h) ? pick(h, ["body", "face", "face_ref", "edge", "edge_ref", "vertex", "vertex_ref"]) : null));
    return { frame: s["frame"], hits };
  }
  return pick(s, ["target", "framed"]);
}

/** A read's expect: the whole value, or past MAX_EXPECT_BYTES its top-level scalars. */
function readExpect(v: unknown): Record<string, unknown> | undefined {
  if (!isRecord(v)) return undefined;
  if (JSON.stringify(v).length <= MAX_EXPECT_BYTES) return v;
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x === null || ["string", "number", "boolean"].includes(typeof x)));
}

/** The calls of `session` (null: every session, in the order the tab took them) as a calls file. */
export function callsFileOf(calls: readonly TapCall[], session: string | null, exportedAt: string): CallsFile {
  const out: (RecordedCall | RecordedRead | RecordedInput)[] = [];
  const refs = new Map<string, string>();
  const left = new Map<string, number>();
  const leave = (what: string) => left.set(what, (left.get(what) ?? 0) + 1);
  for (const c of [...calls].filter((x) => session === null || x.session === session).sort((a, b) => a.seq - b.seq)) {
    if (c.method !== "tools/call") {
      leave(c.target);
      continue;
    }
    if (c.status !== "done" || c.error) {
      leave(`${c.target} (no reply)`);
      continue;
    }
    const args = isRecord(c.params) ? c.params : {};
    const refused = refusalOf(c.result);
    const s = structuredOf(c.result);
    const intent = typeof args["intent"] === "string" ? args["intent"] : null;
    const tool = c.target;
    if (tool === "ui") {
      // A person's input the app took: refused input did nothing, so it is left out.
      if (refused || typeof args["id"] !== "string") {
        leave(`ui ${String(args["id"])}${refused ? ` (refused ${refused})` : ""}`);
        continue;
      }
      out.push({ intent: args["id"], input: args["id"], params: named(isRecord(args["params"]) ? args["params"] : {}, refs) as Record<string, unknown> });
      continue;
    }
    if (MUTATING_TOOLS.has(tool)) {
      // A batch's steps name each other as "$0", which a calls file reads as its own calls: such a batch is left out.
      if (tool === "batch" && JSON.stringify(args["steps"] ?? []).match(/"\$\d+/)) {
        leave("batch naming its own steps");
        continue;
      }
      const call =
        tool === "execute"
          ? { op: "execute", id: args["id"], params: args["params"] ?? {} }
          : tool === "batch"
            ? { op: "batch", steps: (Array.isArray(args["steps"]) ? args["steps"] : []).filter(isRecord).map((st) => ({ command: st["id"], ...pick(st, ["params", "intent"]) })) }
            : tool === "amend"
              ? { op: "amend", stepId: args["step_id"], params: args["params"] ?? {}, ...pick(args, ["current_names"]) }
              : tool === "retract"
                ? { op: "retract", stepId: args["step_id"], ...(args["weaken"] !== undefined ? { weaken: args["weaken"] } : {}) }
                : { op: "resolve", conflictKey: args["conflict_key"], choice: args["choice"] };
      out.push({ intent: intent ?? tool, call: named(call, refs) as RecordedCall["call"], ...(refused ? { refused } : {}) });
      if (!refused) learn(refs, out.length - 1, s);
      continue;
    }
    // A read of the design: the read tool's command, or a view command (screenshot is view.render).
    const id = tool === "read" ? args["id"] : tool === "screenshot" ? "view.render" : tool === "view" ? args["id"] : null;
    if (typeof id !== "string" || (tool === "view" && !VIEW_EXPECTS.has(id) && id !== "view.state")) {
      leave(tool === "view" || tool === "read" ? `${tool} ${String(id)}` : tool);
      continue;
    }
    let params = (tool === "screenshot" ? args : isRecord(args["params"]) ? args["params"] : {}) as Record<string, unknown>;
    // Pictures and moves of the user's view are the app's, not the design's.
    if ((id === "view.render" && params["source"] === "viewport") || params["target"] === "user" || (id === "view.pick" && params["frame"] === "viewport")) {
      leave(`${id} of the user's view`);
      continue;
    }
    // The app's, not the design's: the runtime a recording runs on knows no view.state, and no selection (read answers
    // selection.get from the tab, which a recording has none of).
    if (id === "view.state" || id === "selection.get") {
      leave(id);
      continue;
    }
    // A picture is taken from the camera its reply names: a standard view or a fit started from the session's camera as
    // it stood (the user's, in a tab), and the recording starts at Home, so the file gives the camera itself.
    if (id === "view.render" && !refused && isRecord(s) && isRecord(s["camera"])) {
      const { view: _view, ...rest } = params;
      params = { ...rest, camera: s["camera"] };
    }
    // A saved view is found in the design by the tool, not by the camera: the recording has the camera it gave.
    if (id === "view.apply" && params["saved"] !== undefined && !refused && isRecord(s) && isRecord(s["camera"])) {
      const { saved: _saved, stale: _stale, ...rest } = params;
      params = { ...rest, camera: s["camera"] };
    }
    // The read tool answers {value, revision}: the value is the read's, as a recording's read answers it.
    const expect = refused ? undefined : tool !== "read" && id.startsWith("view.") ? viewExpect(id, s) : readExpect(isRecord(s) ? s["value"] : undefined);
    out.push({ intent: intent ?? `${id}${tool === "screenshot" ? " (screenshot)" : ""}`, read: id, params: named(params, refs) as Record<string, unknown>, ...(refused ? { refused } : expect ? { expect: named(expect, refs) as Record<string, unknown> } : {}) });
  }
  const leftOut = [...left].map(([what, n]) => (n > 1 ? `${what} ×${n}` : what)).join(", ");
  const input = out.some((x) => "input" in x) ? " It has input steps, which replay in the app: save it in tests/sessions/browser/ (tests/browser-input.test.ts)." : "";
  return {
    description: `Exported from the MCP debug window ${exportedAt}${session ? `, session ${session}` : ", every session"}: ${out.length} calls.${leftOut ? ` Left out: ${leftOut}.` : ""}${input} Say here what it builds and which behaviour it covers.`,
    calls: out,
  };
}
