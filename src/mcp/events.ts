// The MCP Events extension (io.modelcontextprotocol/events, https://modelcontextprotocol.io/extensions/events/overview)
// over what the user does in the app (docs/plans/2026-12-18-agent-views.md, step V12): a client that speaks protocol
// revision 2026-07-28 and the extension (Claude Code) subscribes to an event type of user.ts and is woken when the user
// selects, changes or answers something, with no tool call waiting. nuocad-mcp offers it (auto.ts): the extension came
// with SDK v2, so this file and the front of auto.ts use that one, and everything else stays on v1.
//
// The app keeps the feed and answers it as a resource, nuocad://user/events. While anything is subscribed this follows
// it: what the app tells is read from the last cursor on, at each notice and every few seconds besides (a notice is lost
// with the connection it was on), and each event goes out as the types that carry it.

import { fromJsonSchema } from "@modelcontextprotocol/server";
import { EventsError, EventsExtension } from "@modelcontextprotocol/server/ext/events";
import { errorText } from "../util/error.js";
import { eventsSince, USER_EVENT_TYPES, USER_EVENTS_URI, type UserEvent, type UserEventsPage } from "./user.js";

export interface FeedSource {
  /** Reads a resource of the app's, as JSON; null while no app is there to have one. Throws when the app has none such. */
  read(uri: string): Promise<unknown>;
  /** Hears updates of a resource, or no longer. */
  subscribe(uri: string, on: boolean): Promise<void>;
  /** Looks for the app when it is not there yet. */
  look(): Promise<void>;
  readonly log: (line: string) => void;
  /** How often to read without a notice, ms. Default 5000. */
  readonly everyMs?: number;
}

export interface UserEventFeed {
  readonly extension: EventsExtension;
  /** The app told that there is more. */
  pull(): Promise<void>;
  /** Another app took the place of the one followed: what it held before is no news. */
  restart(): void;
  close(): void;
}

const schema = (s: Readonly<Record<string, unknown>>) => fromJsonSchema<Record<string, unknown>>(s as Parameters<typeof fromJsonSchema>[0]);

export function userEventFeed(o: FeedSource): UserEventFeed {
  const extension = new EventsExtension({ defaultNextPollMs: 1000 });
  /** Subscriptions open now, by the id the SDK gives each. */
  const open = new Set<string>();
  /** Where the next read goes on; null: from what the app holds by then. */
  let cursor: string | null = null;
  /** When the feed was read last: of a feed that starts anew, what is older was told or came before the subscription. */
  let since = 0;
  let timer: ReturnType<typeof setInterval> | null = null;

  const page = async (at: string): Promise<UserEventsPage | null> => (await o.read(at === "" ? USER_EVENTS_URI : eventsSince(at))) as UserEventsPage | null;

  /** Moves to the end of what the app holds, telling none of it. */
  const start = async (): Promise<void> => {
    let at = "";
    for (;;) {
      const p = await page(at);
      if (!p) return;
      at = p.cursor;
      if (!p.more) break;
    }
    cursor = at;
    since = Date.now();
  };

  const tell = async (e: UserEvent): Promise<void> => {
    for (const [i, t] of USER_EVENT_TYPES.entries()) {
      const data = t.payload(e);
      if (data) await handles[i]!.emit({ eventId: `${e.id}/${t.name}`, timestamp: e.at, data });
    }
  };

  const drain = async (): Promise<void> => {
    if (cursor === null) return start();
    for (;;) {
      const p = await page(cursor);
      if (!p || !open.size) return;
      const events = p.truncated ? p.events.filter((e) => Date.parse(e.at) >= since) : p.events;
      cursor = p.cursor;
      since = Date.now();
      for (const e of events) await tell(e);
      if (!p.more) return;
    }
  };

  // One read at a time, so no event goes out twice; a notice during one asks for another after it.
  let chain: Promise<void> = Promise.resolve();
  let queued = false;
  const pull = (): Promise<void> => {
    if (queued || !open.size) return chain;
    queued = true;
    return (chain = chain.then(async () => {
      queued = false;
      if (open.size) await drain();
    }).catch((e: unknown) => o.log(`nuocad-mcp: the user's events were not read: ${errorText(e)}`)));
  };

  const handles = USER_EVENT_TYPES.map((t) =>
    extension.registerEvent(t.name, {
      emitOnly: true,
      description: t.description,
      inputSchema: schema(t.inputSchema),
      payloadSchema: schema(t.payloadSchema),
      match: (_ctx, event, args) => t.matches(event.data, args ?? {}),
      async onSubscribe(ctx) {
        const first = open.size === 0;
        open.add(ctx.subscriptionId);
        if (!first) return void (await chain);
        // No event is missed between the first subscription's answer and the first read: the place is noted before it.
        const begin = (chain = chain.then(async () => {
          cursor = null;
          await start();
          await o.subscribe(USER_EVENTS_URI, true);
        }));
        chain = begin.catch(() => undefined);
        try {
          await begin;
        } catch (e) {
          open.delete(ctx.subscriptionId);
          throw new EventsError("unsupported", `the open NuoCAD does not tell what the user does: ${errorText(e)}. Update it, or ask the user in the chat.`);
        }
        timer ??= setInterval(() => void o.look().then(pull).catch(() => undefined), o.everyMs ?? 5000);
        timer.unref?.();
      },
      async onUnsubscribe(ctx) {
        if (!open.delete(ctx.subscriptionId) || open.size) return;
        if (timer) clearInterval(timer);
        timer = null;
        await o.subscribe(USER_EVENTS_URI, false).catch(() => undefined);
      },
    }),
  );

  return {
    extension,
    pull,
    restart: () => void (cursor = null),
    close: () => {
      open.clear();
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
