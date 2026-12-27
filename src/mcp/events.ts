// The MCP Events extension (io.modelcontextprotocol/events, https://modelcontextprotocol.io/extensions/events/overview)
// over what the user does in the app (docs/plans/2026-12-18-agent-views.md, step V12): a client that speaks protocol
// revision 2026-07-28 and the extension (Claude Code) subscribes to an event type of user.ts and is woken when the user
// selects, changes or answers something, with no tool call waiting. nuocad-mcp offers it (auto.ts, cli.ts): the extension
// came with SDK v2, so this file and the front of auto.ts use that one, and everything else stays on v1.
//
// The app keeps the feed and answers it as a resource, nuocad://user/events; nothing of it is kept here. The SDK asks each
// subscription's `check` for what came since its cursor, which holds the feed's own, so a subscription resumed later goes
// on where it stopped, and events the feed no longer holds are told as a gap. It asks several times a second; the app is
// read only when it told that there is more, and every few seconds besides (a notice is lost with its connection).
//
// Before the session is in a tab there is no feed: the cursor is then the time alone, and the first feed found is told
// from that time on.

import { fromJsonSchema } from "@modelcontextprotocol/server";
import { EventsError, EventsExtension, type EventResult } from "@modelcontextprotocol/server/ext/events";
import { cursorAfter, eventsSince, USER_EVENT_TYPES, USER_EVENTS_URI, type UserEvent, type UserEventsPage, type UserEventType } from "./user.js";

/** The session will never hear what the user does; the message says why. */
export class NoFeed extends Error {}

export interface FeedSource {
  /** Reads a resource of the app's, as JSON; null while the session is in no tab yet. Throws NoFeed when it never will
   *  have the feed, and any other error when the app can't be read now. */
  read(uri: string): Promise<unknown>;
  /** Hears updates of a resource, or no longer. */
  subscribe(uri: string, on: boolean): Promise<void>;
  /** How often to read without a notice, ms. Default 5000. */
  readonly everyMs?: number;
}

export interface UserEventFeed {
  readonly extension: EventsExtension;
  /** There may be more: the app told so, or another connection took the place of the one read. */
  noticed(): void;
}

/** How often a subscription looks whether there is more, ms: a notice is told within it. */
const LOOK_MS = 250;

/** A subscription's place: the feed's cursor ("" before there was a feed) and when it was read. */
interface Place {
  readonly at: number;
  readonly feed: string;
}
const cursorOf = (p: Place): string => `${p.at}@${p.feed}`;
function placeOf(cursor: string): Place {
  const m = /^(\d{1,15})@((?:[0-9a-f]{8}:\d{1,15})?)$/.exec(cursor);
  if (!m) throw new EventsError("invalidParams", "the cursor is none that this server gave: subscribe without one");
  return { at: Number(m[1]), feed: m[2]! };
}
/** Which feed a cursor of the app's is of (a page load starts another). */
const feedOf = (cursor: string): string => cursor.split(":")[0]!;

const schema = (s: Readonly<Record<string, unknown>>) => fromJsonSchema<Record<string, unknown>>(s as Parameters<typeof fromJsonSchema>[0]);

export function userEventFeed(o: FeedSource): UserEventFeed {
  const everyMs = o.everyMs ?? 5000;
  const extension = new EventsExtension({ defaultNextPollMs: 1000, checkIntervalMs: Math.min(LOOK_MS, everyMs) });
  /** Subscriptions open now, by the id the SDK gives each. */
  const open = new Set<string>();
  /** Streams that were told that the app can't be read, until it can be again; and when it is tried next. */
  const troubled = new Map<string, number>();
  /** Counts the notices, so that one that comes during a read asks for another. */
  let notices = 0;
  /** The feed's end as read last: nothing is past it until a notice, or until it is old. */
  let end: { readonly feed: string; readonly at: number; readonly notices: number } | null = null;

  /** The page after the feed's cursor `at`; null while there is no feed. */
  const page = async (at: string): Promise<UserEventsPage | null> => {
    const seen = notices, p = (await o.read(at === "" ? USER_EVENTS_URI : eventsSince(at))) as UserEventsPage | null;
    if (p && !p.more) end = { feed: p.cursor, at: Date.now(), notices: seen };
    return p;
  };

  /** The end of the feed, from where a new subscription hears. */
  const start = async (): Promise<string> => {
    const at = Date.now();
    let feed = "";
    for (;;) {
      const p = await page(feed);
      if (!p) return cursorOf({ at, feed: "" });
      feed = p.cursor;
      if (!p.more) return cursorOf({ at: Date.now(), feed });
    }
  };

  const since = async (t: UserEventType, args: Readonly<Record<string, unknown>>, cursor: string, most: number): Promise<EventResult> => {
    const from = placeOf(cursor), quiet: EventResult = { events: [], cursor };
    if (end && end.feed === from.feed && end.notices === notices && Date.now() - end.at < everyMs) return quiet;
    let p = await page(from.feed);
    if (!p) return quiet;
    let events = p.events, truncated = p.truncated;
    if (feedOf(p.cursor) !== feedOf(from.feed)) {
      // Another feed than the one read before, told from its start: what is older than the last read is no news.
      const recent = (e: UserEvent) => Date.parse(e.at) >= from.at;
      // Of the first feed found nothing is missing unless it dropped events since; of one reloaded the end is lost.
      truncated = from.feed !== "" || (p.truncated && p.events[0] !== undefined && recent(p.events[0]));
      while (p.more && !p.events.some(recent)) {
        p = (await page(p.cursor)) ?? { ...p, more: false };
        truncated ||= p.truncated;
      }
      events = p.events.filter(recent);
    }
    const wanted = events.flatMap((e) => {
      const data = t.payload(e);
      return data && t.matches(data, args) ? [{ e, data }] : [];
    });
    const shown = wanted.slice(0, most), cut = shown.length < wanted.length;
    const next = cut ? cursorAfter(shown.at(-1)!.e) : p.cursor;
    return {
      events: shown.map(({ e, data }) => ({ eventId: `${e.id}/${t.name}`, timestamp: e.at, data })),
      cursor: next === from.feed ? cursor : cursorOf({ at: Date.now(), feed: next }),
      truncated,
      hasMore: cut || p.more,
    };
  };

  for (const t of USER_EVENT_TYPES) {
    extension.registerEvent(t.name, {
      description: t.description,
      inputSchema: schema(t.inputSchema),
      payloadSchema: schema(t.payloadSchema),
      async check(ctx, args, cursor) {
        if (cursor !== null && Date.now() < (troubled.get(ctx.subscriptionId) ?? 0)) return { events: [], cursor };
        try {
          const r = cursor === null ? { events: [], cursor: await start() } : await since(t, args ?? {}, cursor, ctx.maxEvents ?? Infinity);
          troubled.delete(ctx.subscriptionId);
          return r;
        } catch (e) {
          if (e instanceof NoFeed) throw new EventsError("unsupported", e.message);
          if (e instanceof EventsError || cursor === null || ctx.mode === "poll") throw e;
          // A stream hears once that the app can't be read, not at every look, and goes on by itself when it can be.
          const told = troubled.has(ctx.subscriptionId);
          troubled.set(ctx.subscriptionId, Date.now() + everyMs);
          if (told) return { events: [], cursor };
          throw e;
        }
      },
      async onSubscribe(ctx) {
        open.add(ctx.subscriptionId);
        if (open.size === 1) await o.subscribe(USER_EVENTS_URI, true);
      },
      async onUnsubscribe(ctx) {
        troubled.delete(ctx.subscriptionId);
        if (open.delete(ctx.subscriptionId) && !open.size) await o.subscribe(USER_EVENTS_URI, false);
      },
    });
  }

  return { extension, noticed: () => void notices++ };
}
