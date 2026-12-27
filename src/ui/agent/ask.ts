// The request an agent makes of the user (docs/plans/2026-12-18-agent-views.md, step V12; the tool is src/mcp/user.ts):
// what is asked, what the user has picked and set so far, and how it ends. viewport/AgentAsk.tsx draws it as a card over
// the model. One request is open at a time. The user goes on working beside it: a pick is an ordinary selection, a value
// is previewed as a dialog previews one, and nothing changes the design until Done, which lands every value in one step.
//
// The selection mode and the pick filters fit what is asked while it is open, and are put back unless the user chose
// others meanwhile.

import { create } from "zustand";
import { UserRefused, type AnsweredValue, type AskAnswer, type AskKind, type AskPick, type AskRequest, type AskState, type AskValue, type UserEndpoint } from "../../mcp/user.js";
import type { SelectionItem } from "../../mcp/view.js";
import { UNITS } from "../../ops/expr.js";
import type { ParameterRow } from "../../ops/parameters.js";
import type { OpCall } from "../../runtime/protocol.js";
import type { PickMode } from "../../view/selectNames.js";
import { formatBare, parseAngle, parseLength } from "../sketch/snap.js";
import { designNow, onDesignLeft, previewKey, useStore, type AppState } from "../store.js";
import { useSelectMode, type PickFilter } from "../viewport/selectMode.js";
import { landingAsk, tellAnswer, tellSelection, userFeed } from "./events.js";
import { selectionNow } from "./selection.js";
import { amendParams, namedStep, settableValues, type ValueKind } from "./values.js";

/** A value on the card. */
export interface AskField {
  readonly spec: AskValue;
  readonly label: string;
  readonly kind: ValueKind;
  /** The design's value now, mm, degrees or plain; null for an expression that came to nothing. */
  readonly was: number | null;
  /** What the user typed or dragged it to; null while untouched, when it follows the design. */
  readonly text: string | null;
  /** What the slider moves by, and between. */
  readonly by: number;
  readonly from: number;
  readonly to: number;
}

export interface OpenAsk {
  readonly id: string;
  readonly session: string | null;
  readonly prompt: string;
  readonly pick: AskPick | null;
  readonly fields: readonly AskField[];
  readonly note: string;
  /** Why Done was refused, until something changes. */
  readonly error: string | null;
  /** Done is landing the values. */
  readonly sending: boolean;
}

export const useAgentAsk = create<{ readonly open: OpenAsk | null }>(() => ({ open: null }));

const patch = (p: Partial<OpenAsk>): void => useAgentAsk.setState(({ open }) => ({ open: open && { ...open, ...p } }));

// ---- requests settled ------------------------------------------------------------------------------------------------

interface Held {
  readonly session: string | null;
  answer: AskAnswer;
  /** The session has read how it ended. */
  read: boolean;
  readonly waiting: Set<() => void>;
}

/** Requests kept after they are settled. */
const KEPT = 16;
const held = new Map<string, Held>();
const revision = () => useStore.getState().snapshot?.state.revision ?? 0;

function settle(state: Exclude<AskState, "waiting">, more: Partial<AskAnswer> = {}): void {
  const open = useAgentAsk.getState().open;
  if (!open) return;
  useAgentAsk.setState({ open: null });
  restoreMode();
  if (previewed) (previewed = false), useStore.getState().requestPreview(null);
  const h = held.get(open.id);
  if (!h) return;
  h.answer = { ask: open.id, state, prompt: open.prompt, ...more, revision: revision() };
  const { prompt: _, ...told } = h.answer;
  tellAnswer(told);
  for (const w of [...h.waiting]) w();
}

const outcome = ({ note }: OpenAsk) => (note.trim() ? { note: note.trim() } : {});

// ---- what may be picked while it is open -----------------------------------------------------------------------------

const FILTER_OF: Partial<Record<AskKind, PickFilter>> = { face: "faces", edge: "edges", vertex: "vertices", plane: "datums", axis: "datums", point: "datums" };
const MODE_OF: Partial<Record<AskKind, PickMode>> = { body: "bodies", feature: "features", occurrence: "parts", component: "components", sketch_point: "sketch", sketch_curve: "sketch", sketch_midpoint: "sketch", sketch_constraint: "sketch", profile: "sketch", face: "faces", edge: "faces", vertex: "faces" };

type Mode = { readonly mode: PickMode; readonly off: ReadonlySet<PickFilter> };
let modeWas: { readonly before: Mode; readonly set: Mode } | null = null;

/** Lets a click pick what is asked for, and only that where the filters can say so. */
function fitMode(kinds: readonly AskKind[] | null): void {
  if (!kinds) return;
  const { mode, off } = useSelectMode.getState();
  const modes = new Set(kinds.flatMap((k) => MODE_OF[k] ?? []));
  // Two kinds no one mode picks: the user's mode stays, and they switch it.
  const fit = modes.size === 1 ? [...modes][0]! : modes.size ? mode : kinds.some((k) => FILTER_OF[k]) ? "faces" : mode;
  const wanted = new Set(kinds.flatMap((k) => FILTER_OF[k] ?? []));
  const next = new Set(off);
  if (wanted.size) for (const f of ["faces", "edges", "vertices", "datums"] as const) (wanted.has(f) ? next.delete(f) : next.add(f));
  modeWas = { before: { mode, off }, set: { mode: fit, off: next } };
  useSelectMode.setState({ mode: fit, off: next });
}

function restoreMode(): void {
  if (!modeWas) return;
  const { before, set } = modeWas, now = useSelectMode.getState();
  modeWas = null;
  useSelectMode.setState({ ...(now.mode === set.mode ? { mode: before.mode } : {}), ...(now.off === set.off ? { off: before.off } : {}) });
}

// ---- the values ------------------------------------------------------------------------------------------------------

const UNIT = { length: "mm", angle: "deg", number: "", count: "" } as const;
export const unitOf = (f: Pick<AskField, "kind">): "mm" | "deg" | "" => UNIT[f.kind];

/** What the field stands at: the number typed or dragged, the design's while untouched; null for a text that is none. */
export function fieldValue(f: AskField): number | null {
  if (f.text === null) return f.was;
  if (f.kind === "length") return parseLength(f.text);
  if (f.kind === "angle") return parseAngle(f.text);
  const v = /^\s*[-+]?(\d+[.,]?\d*|[.,]\d+)\s*$/.test(f.text) ? Number(f.text.replace(",", ".")) : NaN;
  return Number.isFinite(v) && (f.kind !== "count" || Number.isInteger(v)) ? v : null;
}

/** What is wrong with the field, or null. */
export function fieldProblem(f: AskField): string | null {
  const v = fieldValue(f), unit = unitOf(f), of = (n: number) => `${formatBare(n)}${unit ? ` ${unit}` : ""}`;
  if (v === null) return f.kind === "count" ? "type a whole number" : "type a number";
  if (f.spec.min !== undefined && v < f.spec.min) return `at least ${of(f.spec.min)}`;
  return f.spec.max !== undefined && v > f.spec.max ? `at most ${of(f.spec.max)}` : null;
}

/** The fields the user moved off the design's value. */
const changed = (o: OpenAsk): AskField[] => o.fields.filter((f) => f.text !== null && fieldValue(f) !== f.was);

/** 1, 2 or 5 times a power of ten, at most `v`. */
function niceStep(v: number): number {
  const p = 10 ** Math.floor(Math.log10(v)), m = v / p;
  return Number(((m >= 5 ? 5 : m >= 2 ? 2 : 1) * p).toPrecision(1));
}

/** What the slider goes between and by: the agent's limits, else room around the value. */
function slider(kind: ValueKind, value: number, spec: AskValue): Pick<AskField, "by" | "from" | "to"> {
  const size = Math.max(Math.abs(value) * 2, kind === "count" ? 10 : kind === "angle" ? 90 : 10);
  let from = spec.min ?? (value < 0 ? -size : kind === "count" ? 1 : 0), to = spec.max ?? (kind === "angle" ? Math.max(360, value) : value < 0 ? 0 : size);
  if (from >= to) spec.min === undefined ? (from = to - size) : (to = from + size);
  const by = spec.by ?? (kind === "count" ? 1 : niceStep((to - from) / 100));
  return { by, from, to };
}

/** The value the design holds for `spec`, or why it has none to set. */
async function lookUp(spec: AskValue): Promise<{ readonly label: string; readonly kind: ValueKind; readonly was: number | null } | string> {
  const s = useStore.getState();
  if (spec.parameter !== undefined) {
    const r = await s.read("parameters.list", {});
    if (!r.ok) return r.error.what;
    const p = (r.value as { parameters: ParameterRow[] }).parameters.find((x) => x.name === spec.parameter);
    if (!p) return `the design has no parameter ${JSON.stringify(spec.parameter)}`;
    if (p.source !== "user" || p.read_only) return `${p.name} is read-only: it measures the design`;
    const unit = UNITS.find(([n]) => n === p.unit)?.[1];
    if (p.unit !== "" && unit !== "length" && unit !== "angle") return `${p.name} is no length, angle or plain number`;
    return { label: p.name, kind: unit === "length" || unit === "angle" ? unit : "number", was: p.value };
  }
  const snap = s.snapshot, at = snap && namedStep(spec.step!, snap);
  if (!at) return `the design has no step ${JSON.stringify(spec.step)}`;
  const values = settableValues(at.step, snap), v = values.find((x) => x.param === spec.param);
  if (!v) return `${at.name} (${at.step.command}) has no value ${JSON.stringify(spec.param)} to set${values.length ? `: it has ${values.map((x) => x.param).join(", ")}` : ""}`;
  let was = v.value;
  if (was === null && v.text !== null) {
    const r = await s.read("expr.evaluate", { expression: v.text, kind: v.kind === "length" || v.kind === "angle" ? v.kind : "unitless" });
    const e = r.ok ? (r.value as { ok: boolean; value?: unknown }) : null;
    if (e?.ok && typeof e.value === "number") was = e.value;
  }
  return { label: `${at.name} · ${v.label}`, kind: v.kind, was };
}

/** The change that lands the values set, or null when none differs from the design's. */
export function askCall(o: OpenAsk): OpCall | null {
  const set = changed(o);
  if (!set.length || o.fields.some(fieldProblem)) return null;
  const step = set[0]!.spec.step;
  if (step === undefined) {
    const text = (f: AskField) => `${fieldValue(f)!}${unitOf(f) ? ` ${unitOf(f)}` : ""}`;
    return { op: "execute", id: "parameters.change", params: { changes: Object.fromEntries(set.map((f) => [f.spec.parameter!, text(f)])) } };
  }
  const snap = useStore.getState().snapshot, at = snap && namedStep(step, snap);
  return at ? { op: "amend", stepId: step, params: amendParams(at.step, new Map(set.map((f) => [f.spec.param!, fieldValue(f)!]))) } : null;
}

/** Whether the preview on show is this request's. */
let previewed = false;

/** Shows the design as the values would make it; a dialog's own preview goes first. */
function preview(): void {
  const s = useStore.getState(), open = useAgentAsk.getState().open;
  if (!open || open.sending || s.dialog || s.replay) return;
  const call = askCall(open);
  if (!call && !previewed) return;
  previewed = call !== null;
  s.requestPreview(call);
}

/** The user moved or typed a value. */
export function setAskValue(index: number, text: string): void {
  const open = useAgentAsk.getState().open;
  if (!open || open.sending) return;
  const fields = open.fields.map((f, i) => {
    if (i !== index) return f;
    const next = { ...f, text }, v = fieldValue(next);
    // A value typed past a range the agent did not set widens it.
    return v === null ? next : { ...next, from: f.spec.min ?? Math.min(f.from, v), to: f.spec.max ?? Math.max(f.to, v) };
  });
  patch({ fields, error: null });
  preview();
}

export const setAskNote = (note: string): void => patch({ note: note.slice(0, 1000) });

// ---- the picks -------------------------------------------------------------------------------------------------------

/** What the user has selected of the kinds asked for. */
export function askPicks(pick: AskPick, s: AppState = useStore.getState()): readonly SelectionItem[] {
  return selectionNow(s).items.filter((x) => !pick.kinds || (pick.kinds as readonly string[]).includes(x.kind));
}

/** Why Done can't be pressed yet, or null. */
export function askBlocked(o: OpenAsk, s: AppState = useStore.getState()): string | null {
  if (s.replay) return "end the replay first";
  if (s.dialog) return "finish the open command first";
  if (o.pick) {
    const n = askPicks(o.pick, s).length;
    if (n < o.pick.min) return o.pick.min === 1 ? "select it on the model first" : `select ${o.pick.min - n} more`;
    if (o.pick.max !== null && n > o.pick.max) return `select at most ${o.pick.max}: ${n} are selected`;
  }
  if (o.fields.some(fieldProblem)) return "a value is out of range or no number";
  const call = askCall(o);
  return call && s.previewError !== null && s.previewFor === previewKey(call, designNow(s.snapshot?.state)) ? s.previewError : null;
}

// ---- how it ends -----------------------------------------------------------------------------------------------------

/** Done: the values land as one change, and the agent gets them with the picks. */
export async function answerAsk(): Promise<void> {
  const o = useAgentAsk.getState().open, s = useStore.getState();
  if (!o || o.sending || askBlocked(o)) return;
  tellSelection();
  const call = askCall(o), picked = o.pick && askPicks(o.pick);
  const values = o.fields.map((f): AnsweredValue => ({ ...(f.spec.parameter !== undefined ? { parameter: f.spec.parameter } : { step: f.spec.step!, param: f.spec.param! }), label: f.label, unit: unitOf(f), value: fieldValue(f)!, was: f.was }));
  if (call) {
    patch({ sending: true, error: null });
    // Only what was seen to build lands: a value typed and answered at once has no preview yet.
    const seen = s.previewFor === previewKey(call, designNow(s.snapshot?.state)) ? null : await s.dryRun(call);
    const ev = seen?.kind === "preview" && seen.ok ? seen.preview.result.evaluation : null;
    const why = seen?.kind === "preview" && !seen.ok ? seen.error.what : ev && (ev.status === "failed" || ev.status === "conflict") ? (ev.error?.what ?? ev.conflict?.phrase ?? ev.status) : null;
    if (useAgentAsk.getState().open?.id !== o.id) return;
    if (why !== null) return patch({ sending: false, error: why });
    const r = await landingAsk(call, o.id, () => s.mutate(call, `set ${changed(o).map((f) => `${f.label} to ${formatBare(fieldValue(f)!)}${unitOf(f) ? ` ${unitOf(f)}` : ""}`).join(", ")}, as asked by the agent`));
    if (useAgentAsk.getState().open?.id !== o.id) return;
    if (!r.ok) return patch({ sending: false, error: r.error.what });
  }
  // The change rebuilt what was picked: as it is now, unless some of it is gone.
  const now = o.pick && askPicks(o.pick);
  settle("answered", { ...(picked ? { picked: now!.length === picked.length ? now! : picked } : {}), ...(values.length ? { values } : {}), ...outcome(useAgentAsk.getState().open!) });
}

/** Decline: the agent hears that the user won't, with their note. */
export function declineAsk(): void {
  const o = useAgentAsk.getState().open;
  if (o && !o.sending) settle("declined", outcome(o));
}

const close = (why: string): void => settle("closed", { why });

/** Follows the design while a request is open: a value the user has not touched is the design's, and a step or parameter
 *  that is gone closes the request. */
let following = 0;
async function follow(): Promise<void> {
  const turn = ++following, open = useAgentAsk.getState().open;
  if (!open || open.sending || !open.fields.length) return;
  const now = await Promise.all(open.fields.map((f) => lookUp(f.spec)));
  const still = useAgentAsk.getState().open;
  if (turn !== following || still?.id !== open.id || still.sending) return;
  const gone = now.find((x) => typeof x === "string");
  if (gone !== undefined) return close(gone as string);
  patch({ fields: still.fields.map((f, i) => ({ ...f, was: (now[i] as { was: number | null }).was })) });
  preview();
}

/** Watches the design while Agent access is on; answers the call that stops it and closes an open request. */
export function startAsking(): () => void {
  const offs = [
    useStore.subscribe((s, p) => {
      if (!useAgentAsk.getState().open) return;
      // A replay shows other designs: the request waits for its end.
      if (s.snapshot !== p.snapshot && !s.replay) void follow();
      else if ((p.dialog && !s.dialog) || (p.replay && !s.replay)) preview();
    }),
    onDesignLeft(() => close("the user opened another design")),
  ];
  return () => {
    offs.forEach((off) => off());
    close("the user turned Agent access off");
  };
}

// ---- what the user tool answers through ------------------------------------------------------------------------------

function heldOf(session: string | null, ask: string | null): Held & { readonly id: string } {
  const found = ask === null ? [...held].reverse().find(([, h]) => h.session === session) : ([ask, held.get(ask)] as const);
  if (!found?.[1]) throw new UserRefused("BadParams", ask === null ? "you asked the user nothing yet" : `no request ${JSON.stringify(ask)}: it is not one of the last ${KEPT}, or the page was reloaded since`, "ask with user.ask", "/params/ask");
  return Object.assign(found[1], { id: found[0] });
}

function readBy(session: string | null, h: Held): AskAnswer {
  if (h.answer.state !== "waiting" && h.session === session) h.read = true;
  return h.answer.state === "waiting" ? { ...h.answer, revision: revision() } : h.answer;
}

export function tabUserEndpoint(): UserEndpoint {
  return {
    async ask(session, r: AskRequest) {
      const busy = () => {
        const open = useAgentAsk.getState().open;
        if (open && (open.session !== session || open.sending)) throw new UserRefused("Busy", `the user has another agent's request open ("${open.prompt}")`, `try again once it is answered; if it was yours, from an earlier connection, take it back: user.withdraw {"ask": "${open.id}"}`);
      };
      busy();
      const s = useStore.getState();
      if (s.replay) throw new UserRefused("Busy", "the app plays a replay", "ask again when it has ended");
      if (!s.snapshot) throw new UserRefused("Busy", "the CAD runtime is starting", "ask again in a moment");
      const design = s.designs, found = await Promise.all(r.values.map(lookUp));
      const wrong = found.findIndex((x) => typeof x === "string");
      if (wrong >= 0) throw new UserRefused("BadParams", found[wrong] as string, "read the design (get_state, parameters.list) and name a value it has", `/params/values/${wrong}`);
      busy();
      if (useStore.getState().designs !== design) throw new UserRefused("Busy", "the user opened another design meanwhile", "read the design again, then ask");
      const fields = r.values.map((spec, i): AskField => {
        const { label, kind, was } = found[i] as Exclude<Awaited<ReturnType<typeof lookUp>>, string>;
        return { spec, label: spec.label ?? label, kind, was, text: null, ...slider(kind, was ?? spec.min ?? 0, spec) };
      });
      // The session's own request still open gives way.
      settle("withdrawn", { why: "a newer request of yours took its place" });
      const id = `ask-${crypto.randomUUID().slice(0, 8)}`;
      held.set(id, { session, read: false, waiting: new Set(), answer: { ask: id, state: "waiting", prompt: r.prompt, revision: revision() } });
      while (held.size > KEPT) held.delete(held.keys().next().value!);
      fitMode(r.pick?.kinds ?? null);
      useAgentAsk.setState({ open: { id, session, prompt: r.prompt, pick: r.pick, fields, note: "", error: null, sending: false } });
      return id;
    },

    async answer(session, ask, waitMs) {
      const h = heldOf(session, ask);
      if (h.answer.state === "waiting" && waitMs > 0) {
        await new Promise<void>((done) => {
          const wake = () => (clearTimeout(timer), h.waiting.delete(wake), done());
          const timer = setTimeout(wake, waitMs);
          h.waiting.add(wake);
        });
      }
      return readBy(session, h);
    },

    async withdraw(session, ask) {
      const h = heldOf(session, ask), open = useAgentAsk.getState().open;
      if (open?.id === h.id) {
        if (open.sending) throw new UserRefused("Busy", "the user has just answered it", "call user.answer");
        settle("withdrawn");
      }
      return readBy(session, h);
    },

    async events(session, since, kinds, waitMs) {
      const feed = userFeed();
      if (!feed) throw new UserRefused("Unavailable", "Agent access is off in the app", "ask the user to turn it on");
      return feed.read(session, since, kinds, waitMs);
    },

    unread(session) {
      for (const [id, h] of held) if (h.session === session && !h.read && h.answer.state !== "waiting" && h.answer.state !== "withdrawn") return id;
      return null;
    },
  };
}
