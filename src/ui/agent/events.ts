// What the user does in this tab, for the agent (docs/plans/2026-12-18-agent-views.md, step V12): a feed of the latest
// events (a selection made, a change of the design, another design opened, a request answered), read by cursor through
// user.events and nuocad://user/events (src/mcp/user.ts). It runs while Agent access is on and holds only what the user
// did: what an agent does comes over a session of its own (a pushed revision), and what it does through this tab (the
// view tool's select.*, the ui tool's clicks) is bracketed by `agentActs`, which marks what the store hears meanwhile as
// the agent's (StoreAct.agent).
//
// A selection is told once the user pauses, and only when it differs from the one told last; the design rebuilt under it
// moves nothing. A change carries the values it set, found by comparing the design before and after, so an undo tells the
// values it took back like any other change.

import { EVENTS_PAGE, UserRefused, type UserEvent, type UserEventKind, type UserEventsPage } from "../../mcp/user.js";
import { MAX_SELECTION_ITEMS } from "../../mcp/view.js";
import type { ParameterRow } from "../../ops/parameters.js";
import type { OpCall, Snapshot } from "../../runtime/protocol.js";
import { selKey } from "../../view/selectRules.js";
import { agentIsActing, asAgent, onDesignLeft, onStoreAct, useStore, type StoreAct } from "../store.js";
import { dialogPicks } from "../viewport/dialogPicks.js";
import { forCommands, selected, selectionItem } from "./selection.js";
import { rawValues } from "./values.js";

/** Events held at most. */
const HELD = 200;
/** The pause after which a selection is told, ms. */
export const SETTLE_MS = 250;
/** Sessions whose place in the feed is kept. */
const SESSIONS = 32;
/** Values one change tells at most; an import of a parameter table can set more, which `values_left_out` names. A page of
 *  events must stay far below what the bridge takes as one answer (48 MiB), or no reader gets past it. */
const MAX_VALUES = 32;
/** A text among them (an expression, a text parameter's words) is cut at this many characters. */
const MAX_TEXT = 200;
const clip = <T,>(v: T): T | string => (typeof v === "string" && v.length > MAX_TEXT ? `${v.slice(0, MAX_TEXT)}…` : v);

export class UserFeed {
  /** A page reload starts another feed, whose numbers mean other events. */
  readonly id = crypto.randomUUID().slice(0, 8);
  private events: { readonly seq: number; readonly event: UserEvent }[] = [];
  private seq = 0;
  private places = new Map<string | null, number>();
  private waiting = new Set<() => void>();
  private ended = false;

  constructor(private readonly told: () => void = () => undefined) {}

  push(kind: UserEventKind, data: Record<string, unknown>, at: Date = new Date()): void {
    if (this.ended) return;
    const seq = ++this.seq;
    this.events = [...this.events.slice(1 - HELD), { seq, event: { id: `${this.id}-${seq}`, at: at.toISOString(), kind, data } }];
    this.told();
    this.wake();
  }

  private wake(): void {
    for (const w of [...this.waiting]) w();
  }

  end(): void {
    this.ended = true;
    this.wake();
  }

  private page(from: number, elsewhere: boolean, kinds: readonly UserEventKind[] | null): UserEventsPage & { readonly to: number } {
    const oldest = this.events[0]?.seq ?? this.seq + 1;
    const after = this.events.filter((e) => e.seq > from);
    const wanted = after.filter((e) => !kinds || kinds.includes(e.event.kind)), shown = wanted.slice(0, EVENTS_PAGE), more = wanted.length > shown.length;
    // What the filter left out is read past, unless this page ends before it.
    const to = more ? shown.at(-1)!.seq : Math.max(from, this.seq);
    return { events: shown.map((e) => e.event), cursor: `${this.id}:${to}`, truncated: elsewhere || from < oldest - 1, more, to };
  }

  /** The events after `since` ("" from the start of the feed; null: after what `session` read last). */
  async read(session: string | null, since: string | null, kinds: readonly UserEventKind[] | null, waitMs: number): Promise<UserEventsPage> {
    let from = 0, elsewhere = false;
    if (since === null) from = this.places.get(session) ?? 0;
    else if (since !== "") {
      const m = /^([0-9a-f]{8}):(\d{1,15})$/.exec(since);
      if (!m) throw new UserRefused("BadParams", "since is no cursor of this feed", "give the cursor an earlier answer gave, or leave it out", "/params/since");
      elsewhere = m[1] !== this.id;
      from = elsewhere ? 0 : Math.min(Number(m[2]), this.seq);
    }
    let page = this.page(from, elsewhere, kinds);
    const until = Date.now() + waitMs;
    while (!page.events.length && !this.ended && Date.now() < until) {
      await new Promise<void>((done) => {
        const wake = () => (clearTimeout(timer), this.waiting.delete(wake), done());
        const timer = setTimeout(wake, until - Date.now());
        this.waiting.add(wake);
      });
      page = this.page(from, elsewhere, kinds);
    }
    if (since === null || session !== null) {
      this.places.delete(session);
      this.places.set(session, page.to);
      if (this.places.size > SESSIONS) this.places.delete(this.places.keys().next().value!);
    }
    const { to: _, ...answer } = page;
    return answer;
  }
}

let watching: Watch | null = null;

/** The user's own next pointer or key press: what an agent's ui tool sends is not trusted. */
const userPresses = (signal: AbortSignal): Promise<void> =>
  new Promise((done) => {
    for (const type of ["pointerdown", "keydown"]) globalThis.addEventListener?.(type, (e) => void (e.isTrusted && done()), { capture: true, signal });
  });

/** Runs `act`, something an agent does through this tab: what it selects and changes is not told as the user's. */
export async function agentActs<T>(act: () => Promise<T>): Promise<T> {
  watching?.flushSelection();
  const over = asAgent();
  try {
    return await act();
  } finally {
    // A click's change is queued, and lands, after the click. What the user does while a slow one computes is theirs; a
    // dialog of the agent's that closes after that press is then told as the user's selection, of nothing.
    const waiting = new AbortController();
    await Promise.race([useStore.getState().settled(), userPresses(waiting.signal)]);
    waiting.abort();
    over();
    if (!agentIsActing()) watching?.baseline();
  }
}

/** The change that lands a request's values, and the request, while it runs (ask.ts). */
let landing: { readonly call: OpCall; readonly ask: string } | null = null;
export async function landingAsk<T>(call: OpCall, ask: string, run: () => Promise<T>): Promise<T> {
  const mine = (landing = { call, ask });
  try {
    return await run();
  } finally {
    if (landing === mine) landing = null;
  }
}

const round = (v: number) => Number(v.toFixed(6));
/** The parameter steps of a design: its table can differ only where these do. */
const parameterSteps = (snap: Snapshot | null): string => JSON.stringify((snap?.steps ?? []).flatMap((s) => (!s.retracted && s.command.startsWith("parameters.") ? [s.stepId, s.params] : [])));

type Table = ReadonlyMap<string, Pick<ParameterRow, "expression" | "value" | "text">>;

/** The design's own parameters by name (not the named driven dimensions, which only measure). */
async function parameterTable(): Promise<Table> {
  const r = await useStore.getState().read("parameters.list", {});
  const rows = r.ok ? (r.value as { parameters: ParameterRow[] }).parameters : [];
  return new Map(rows.filter((p) => p.source === "user").map((p) => [p.name, p]));
}

interface SetValue {
  readonly parameter?: string;
  readonly step?: string;
  readonly param?: string;
  readonly value: number | string | null;
  readonly was: number | string | null;
}

/** The values of features and dimensions `after` holds otherwise than `before`. */
function changedValues(before: Snapshot | null, after: Snapshot): SetValue[] {
  const had = new Map((before?.steps ?? []).map((s) => [s.stepId, s]));
  return after.steps.flatMap((s) => {
    const was = had.get(s.stepId);
    if (!was || s.retracted || was.retracted) return [];
    const old = new Map(rawValues(was));
    return rawValues(s).flatMap(([param, value]) => (old.has(param) && old.get(param) !== value ? [{ step: s.stepId, param, value, was: old.get(param)! }] : []));
  });
}

/** The parameters whose expression differs from one table to the other. */
function changedParameters(old: Table, now: Table): SetValue[] {
  const tell = (p: Table extends ReadonlyMap<string, infer P> ? P : never) => p.text ?? (p.value === null ? p.expression : round(p.value));
  return [...now].flatMap(([name, p]) => {
    const was = old.get(name);
    return was?.expression === p.expression ? [] : [{ parameter: name, value: tell(p), was: was ? tell(was) : null }];
  });
}

/** Watches the store and feeds `feed`. */
class Watch {
  private reported: string;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The design shown (AppState.designs). */
  private design = useStore.getState().designs;
  /** What is told waits its turn, so events keep the order they happened in. */
  private chain: Promise<void> = Promise.resolve();
  /** The parameters of the designs shown last, by parameterSteps. */
  private readonly tables = new Map<string, Promise<Table>>();
  private readonly offs: (() => void)[];

  constructor(private readonly feed: UserFeed) {
    this.reported = this.key();
    void this.table(useStore.getState().snapshot);
    this.offs = [
      useStore.subscribe((s, p) => {
        // Read as the design is shown: once it changes again, what it held can't be asked any more.
        if (s.snapshot !== p.snapshot) void this.table(s.snapshot);
        const rebuilt = s.snapshot !== p.snapshot, another = s.designs !== this.design;
        // Another design is there once its snapshot is, whether or not anything was selected as it came.
        if (rebuilt) this.design = s.designs;
        if (s.selection === p.selection && s.dialog === p.dialog) return;
        // The design was rebuilt, or another opened, under the selection: not a pick of the user's.
        if (rebuilt || another) return void ((this.timer === null || another) && this.baseline());
        if (agentIsActing()) return;
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => this.flushSelection(), SETTLE_MS);
      }),
      onDesignLeft(() => this.baseline()),
      // What lands a request is the user's Done, whatever an agent does while it lands.
      onStoreAct((act) => void ((!act.agent || (act.kind === "changed" && act.call === landing?.call)) && this.act(act))),
    ];
  }

  private table(snap: Snapshot | null): Promise<Table> {
    const of = parameterSteps(snap), held = this.tables.get(of) ?? parameterTable().catch((): Table => new Map());
    this.tables.delete(of);
    this.tables.set(of, held);
    if (this.tables.size > 8) this.tables.delete(this.tables.keys().next().value!);
    return held;
  }

  private key(): string {
    return [...new Set([...useStore.getState().selection, ...dialogPicks()].map(selKey))].sort().join("|");
  }

  /** What is selected now counts as told. */
  baseline(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.reported = this.key();
  }

  /** Tells the selection now, when the user changed it. */
  flushSelection(): void {
    if (this.timer === null) return;
    const was = this.reported;
    this.baseline();
    if (this.reported === was) return;
    const s = useStore.getState(), all = selected(s);
    // The kinds are of all that is selected, the items the first of a long selection.
    const kinds = [...new Set(all.map((x) => selectionItem(x, s).kind))];
    this.tell("selection", { count: all.length, kinds, items: forCommands(all.slice(0, MAX_SELECTION_ITEMS), s), dialog: s.dialog?.kind ?? null, revision: s.snapshot?.state.revision ?? 0 });
  }

  tell(kind: UserEventKind, data: Record<string, unknown> | Promise<Record<string, unknown>>): void {
    const at = new Date();
    this.chain = this.chain.then(async () => this.feed.push(kind, await data, at)).catch(() => undefined);
  }

  private act(act: StoreAct): void {
    const revision = act.after.state.revision;
    if (act.kind === "opened") return this.tell("design", { revision });
    // Picked before the change: told before it.
    this.flushSelection();
    const { command, intent, before, after, result } = act, status = result.evaluation.status;
    const ask = landing?.call === act.call ? landing.ask : null;
    const values = changedValues(before, after);
    const parameters = parameterSteps(before) === parameterSteps(after) ? [] : Promise.all([this.table(before), this.table(after)]).then(([old, now]) => changedParameters(old, now));
    const data = async () => {
      const all = [...(await parameters), ...values];
      return { command, does: clip(intent), ...(command.startsWith("edit.") ? {} : { step: result.feature }), ...(all.length ? { values: all.slice(0, MAX_VALUES).map((v) => ({ ...v, value: clip(v.value), was: clip(v.was) })) } : {}), ...(all.length > MAX_VALUES ? { values_left_out: all.slice(MAX_VALUES).map(({ value: _, was: __, ...what }) => what) } : {}), ...(status === "ok" ? {} : { status }), ...(ask ? { ask } : {}), revision };
    };
    this.tell("change", data());
  }

  stop(): void {
    this.offs.forEach((off) => off());
    if (this.timer) clearTimeout(this.timer);
  }
}

let feed: UserFeed | null = null;

/** Starts the feed (Agent access is on); `told` hears that there is more. Answers the call that ends it. */
export function startUserFeed(told: () => void): () => void {
  watching?.stop();
  feed?.end();
  const mine = (feed = new UserFeed(told)), watch = (watching = new Watch(mine));
  return () => {
    watch.stop();
    mine.end();
    if (feed === mine) (feed = null), (watching = null);
  };
}

/** The feed running, or null while Agent access is off. */
export const userFeed = (): UserFeed | null => feed;

/** Tells that a request was settled (ask.ts). */
export const tellAnswer = (data: Record<string, unknown>): void => watching?.tell("answer", data);
/** What the user has just picked is told at once, before what comes of it. */
export const tellSelection = (): void => watching?.flushSelection();
