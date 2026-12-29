import { topOf } from "@repo/shared/answers.ts";
import { batch, data, operation, resource, tag, type Data } from "@tinkered/core";
import { z } from "zod/mini";

import { linkRounds } from "@/shell/connection";
import { pongRounds } from "@/shell/wake";

import { bridge } from "./bridge";
import { agents } from "./chat";
import { chatPlace } from "./chat-place";
import { type Agent, firstItems, humanMessageId, openItems } from "./contract";
import type { TimelineCursor, TimelineItem, TimelineMessage, TimelinePage } from "./daemon";
import { picture, sentFile } from "./file-contract";
import { finds } from "./find";
import { agentCall, chatHost, homes, turnOf } from "./homes";
import { hostViews } from "./hosts";
import { leadOf as leadPick } from "./lead-of";
import { outbox } from "./outbox";
import { peerCalls } from "./peer";
import { openedQuiet } from "./quiet";
import { screen } from "./screen";
import { slashes, unslashed } from "./slash";
import { running, seed, type Running } from "./state";
import { subagents, subagentViews, watchSubagents } from "./subagents";
import { listedNow, nextProfiles, picks, pickView, pickWaits, selection } from "./tune";

// A chat's feed and its sending: they load with the chat screen, not at start.

/** An item streams until the next item comes or the turn ends; a plugin's transformer is told which. */
export type Phase = "streaming" | "complete";

/** One line of a chat: a timeline item, keyed by the sequence number it started at. */
export type Line = {
  agent: string;
  id: string;
  at: number;
  item: TimelineItem;
  phase: Phase;
  time: string;
  turn?: string;
  ended?: boolean;
  unsafe?: boolean;
};

export const lines = data({
  label: "paseo.chat.lines",
  mode: "keyed",
  key: (line: Line) => ({ agent: line.agent, id: line.id }),
});

/**
 * Whether a chat's feed reached the daemon, and whether the daemon has items older than its first line (`more`), or
 * reads them now. No member yet: it is loading.
 */
export type Feed = {
  agent: string;
  state: "live" | "out";
  error: string;
  older: "none" | "more" | "reading";
  /** The chat shows the items at a find's match, not the newest: new items wait until it goes back to them. */
  away: boolean;
};

export const feeds = data({
  label: "paseo.chat.feeds",
  mode: "keyed",
  key: (feed: Feed) => ({ agent: feed.agent }),
});

const agentId = tag<string>({ label: "paseo.chat.agent" });

const lineId = tag<string>({ label: "paseo.chat.line" });

/** The chat keeps at most this many items. */
const keep = 400;

/** Items that grow chunk by chunk while they stream. */
const grows = new Set<TimelineItem["type"]>(["assistant_message", "reasoning"]);

/** Stream events that end a turn: what streamed is complete. */
const ends = new Set(["turn_completed", "turn_failed", "turn_canceled"]);

/** A picture in the composer and outbox. Its name stays in the tab. */
export type Picture = z.infer<typeof picture>;

/** The images each chat's next message carries, by agent: the composer shows them until the message goes. */
export const pictures = data<Readonly<Record<string, readonly Picture[]>>>({
  label: "paseo.chat.pictures",
  initial: {},
});

/** How long a chat no view reads keeps its members, as TanStack Query's gcTime: back sooner, it draws at once. */
const gcTime = 5 * 60_000;

/**
 * Forgets a chat no view reads once its gc time passes, on the scope's clock: its lines, feed, find, commands and
 * sub-agents go through their cells' delete, so their readers see it. A follow of the chat that starts first keeps
 * them; one that starts after loads as a first visit does. A chat only warmed (a link pointed at) is forgotten the same
 * way, from the warm. The images the human put on the next message are a draft: they stay; an empty list goes.
 * Without it, each chat visited stays for the tab's life. A chat whose id goes to another server now (`homes`) is
 * forgotten at once: what it kept is of the agent there before.
 */
export const forget = resource({
  label: "paseo.chat.forget",
  depends: {
    lines: lines.controller,
    openedQuiet: openedQuiet.controller,
    feeds: feeds.controller,
    finds: finds.controller,
    slashes: slashes.controller,
    unslashed: unslashed.controller,
    subagents: subagents.controller,
    views: subagentViews.controller,
    pictures: pictures.controller,
    homes: homes.controller,
  },
  factory: ({ homes, ...cells }, { clock, closing, log, defer }) => {
    const waits = new Map<string, AbortController>();
    const followed = new Set<string>();

    const self = {
      // Whether a chat follows the agent now: its lines are the chat's own, not left from a follow that ended.
      follows: (agent: string) => followed.has(agent),

      // A follow of the chat started: it keeps its members.
      keep: (agent: string) => {
        followed.add(agent);
        self.cancel(agent);
      },

      // The chat's follow ended: its members go after the gc time, unless a follow starts first.
      leave: (agent: string) => {
        followed.delete(agent);
        self.wait(agent);
      },

      // The chat was read ahead, not opened: what the warm read goes after the gc time too.
      warmed: (agent: string) => {
        if (!followed.has(agent)) self.wait(agent);
      },

      cancel: (agent: string) => {
        waits.get(agent)?.abort();
        waits.delete(agent);
      },

      // A wait that a follow took over, even in the same tick it ended, drops nothing.
      wait: (agent: string) => {
        self.cancel(agent);
        const wait = new AbortController();
        waits.set(agent, wait);
        void clock
          .sleep(gcTime, AbortSignal.any([wait.signal, closing]))
          .then(
            () => {
              if (waits.get(agent) === wait) self.drop(agent);
            },
            () => undefined,
          )
          .catch((error: unknown) =>
            log.error("paseo.chat.forget failed", { agent, error: String(error) }),
          );
      },

      drop: (agent: string) => {
        self.cancel(agent);
        batch(() => {
          self.keyed(agent);
          self.records(agent);
        });
      },

      // The chat's entries in the cells kept by agent; a draft of images stays.
      records: (agent: string) => {
        const without = <T>(all: Readonly<Record<string, T>>) =>
          Object.fromEntries(Object.entries(all).filter(([key]) => key !== agent));

        if (agent in cells.slashes.get()) cells.slashes.set(without(cells.slashes.get()));
        if (agent in cells.unslashed.get()) {
          cells.unslashed.set(without(cells.unslashed.get()));
        }
        if (cells.pictures.get()[agent]?.length === 0) {
          cells.pictures.set(without(cells.pictures.get()));
        }
      },

      // The chat's members in the keyed cells.
      keyed: (agent: string) => {
        const mine = <T extends { agent: string }>(all: Iterable<T>) =>
          Array.from(all).filter((one) => one.agent === agent);

        for (const key of mine(cells.openedQuiet.get())) cells.openedQuiet.delete(key);
        for (const line of mine(cells.lines.get())) cells.lines.delete({ agent, id: line.id });
        for (const one of mine(cells.subagents.get())) {
          cells.subagents.delete({ agent, id: one.id });
        }
        for (const view of mine(cells.views.get())) cells.views.delete({ agent, id: view.id });

        cells.feeds.delete({ agent });
        cells.finds.delete({ agent });
      },
    };

    let before = homes.get();
    defer(
      homes.watch(() => {
        const [was, now] = [new Map(Object.entries(before)), new Map(Object.entries(homes.get()))];
        before = homes.get();
        for (const agent of new Set([...was.keys(), ...now.keys()])) {
          if (was.get(agent) !== now.get(agent)) self.drop(agent);
        }
      }),
    );
    return self;
  },
});

/** Only messages have a sent time. Some of Paseo's tool calls carry a peer's message. */
const isMessage = resource({
  label: "paseo.chat.isMessage",
  factory: () => (item: TimelineItem) =>
    item.type === "user_message" ||
    item.type === "assistant_message" ||
    (item.type === "tool_call" && peerCalls.has(item.name)),
});

/** Far rows read at the moment a feed asks; its value is the reader, so row changes do not rebuild following. */
const farRows = resource({
  label: "paseo.chat.farRows",
  depends: {
    leads: bridge.live.farLeads.where({}),
    doers: bridge.live.farDoers.where({}),
  },
  factory: ({ leads, doers }) => ({
    get: () => [...leads.get(), ...doers.get()],
    watch: (listener: () => void) => {
      const a = leads.watch(listener);
      const b = doers.watch(listener);
      return () => {
        a();
        b();
      };
    },
  }),
});

/** What the daemon lists for an agent, read at the moment a feed asks: its own row, or its host's. */
const listedOf = operation({
  label: "paseo.chat.listed",
  input: z.object({ agent: z.string(), server: z.string() }),
  depends: {
    agents: agents.controller,
    rows: farRows,
    views: hostViews.controller,
  },
  run: ({ agents, rows, views }, { input }): Agent | undefined => {
    const mine = (rows: readonly Agent[]) => rows.find((one) => one.id === input.agent);
    if (!input.server) return mine(agents.get());

    const far = rows
      .get()
      .find((one) => one.server === input.server && one.agent.id === input.agent);
    if (far) return far.stale ? undefined : far.agent;
    const view = views.get()[input.server];
    return view && !view.out ? mine(view.agents) : undefined;
  },
});

/** Stands whose matching feed line takes the outbox row away at once (a held retry waits as waiting). */
const doneStands = new Set(["sent", "queued", "unclear", "waiting"]);

/**
 * Follows one agent while a chat on screen reads it: the newest items first, then each stream event, drawn once a
 * frame. Paseo's own reducer joins chunks the same way (APP/types/stream.ts, appendAssistantMessage). Built at once,
 * so a resource can hold it (firstPage); a view reads it as `follow`.
 */
const following = resource({
  label: "paseo.chat.following",
  config: { agent: agentId.required },
  depends: (c) => ({
    isMessage,
    local: agents.controller,
    listed: listedOf,
    far: farRows,
    views: hostViews.controller,
    timeline: bridge.api["agent.timeline"],
    stream: bridge.api["agent.follow"],
    rounds: linkRounds.controller,
    pongs: pongRounds.controller,
    screen,
    seed,
    lines: lines.controller,
    feeds: feeds.controller,
    // its server: another one is another agent, which this follows anew
    home: chatHost({ agent: c.agent }),
    forget,
    outbox: outbox.controller,
  }),
  factory: (
    {
      isMessage,
      local,
      listed,
      far,
      views,
      timeline,
      stream,
      rounds,
      pongs,
      screen,
      seed,
      lines,
      feeds,
      home,
      forget,
      outbox,
    },
    { config, defer },
  ) => {
    const agent = config.agent;
    // read again before its gc time: the chat's members stay; let go, they go after it
    forget.keep(agent);
    defer(() => forget.leave(agent));
    // an agent on another host: each read and the stream go to it, routed through the daemon
    const server = home.get();
    const where = server === "" ? {} : { server };
    // what the chat kept from its last follow, if its gc time has not passed: the first read replaces it
    const shown: Line[] = [...lines.get()]
      .filter((line) => line.agent === agent)
      .sort((a, b) => a.at - b.at);
    let pending: TimelineMessage[] = [];
    let last = 0;
    let epoch = "";
    let opened = 0;
    let loaded = false;
    let stop: (() => void) | undefined;
    let cancel: (() => void) | undefined;
    // the most the chat keeps: more once the human reads older items; whether the daemon has older ones, and the read
    let cap = keep;
    let older = false;
    let reading: Promise<boolean> | undefined;
    let told: Pick<Feed, "state" | "error"> = { state: "live", error: "" };
    let away = false;
    // a link that dropped: how many tries since a message or a page last came, and the next try
    let tries = 0;
    let stable: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    // The list and timeline arrive independently. The row already on hand when a turn
    // starts cannot end it. A read only starts that rule anew if it confirms a running turn.
    let atStart: Agent | undefined;
    let atRead: Agent | undefined;

    const lineOf = (entry: TimelinePage["entries"][number]): Line => ({
      agent,
      id: String(entry.seqStart),
      at: entry.seqStart,
      item: entry.item,
      phase: "complete",
      time: entry.timestamp,
      turn: entry.turnId,
    });

    // The feed's steps, as members: each runs on its own, and the factory hands some of them on.
    const feed = {
      // Writes that go together: a page of older items, the stream events of one frame. In one Core batch (ADR 0207)
      // the lines' readers hear of them once, when the work ends: what reads the chat's lines builds once for all of
      // them, not once a line. A feed that ended makes none, and says so. A write that throws keeps the writes before
      // it, and its error goes to the writer.
      together: (work: () => void, full = false) => {
        if (closed) return false;

        batch(() => {
          work();
          feed.stopped();
          feed.land(full);
        });
        return true;
      },

      // A message the human sent whose line came (outbox.ts): in the same batch, so the line takes its place in one
      // draw, with no double and no gap. One the daemon took, or that may have gone, is done; one still on its way, or
      // not sent, keeps its mark on the line. A full page without a message the daemon took 10 s ago lets it go: its
      // line is older than the page.
      land: (full: boolean) => {
        const mine = [...outbox.get()].filter((one) => one.agent === agent && !one.landed);
        if (!mine.length) return;

        const ids = new Set(
          shown.flatMap((line) =>
            line.item.type === "user_message"
              ? [line.item.messageId, line.item.clientMessageId]
              : [],
          ),
        );
        const now = Date.now();
        for (const one of mine) {
          const done = doneStands.has(one.stand);
          const old = full && one.stand === "sent" && now - one.took > 10_000;
          if (!ids.has(one.id) && !old) continue;

          if (done) outbox.delete({ agent, id: one.id });
          else outbox.set({ ...one, landed: true });
        }
      },

      // The follow ended: it writes no more.
      close: () => {
        closed = true;
      },

      // Whether two values of the daemon's JSON say the same: a line read again that says the same need not be written.
      same: (a: unknown, b: unknown): boolean => {
        if (Object.is(a, b)) return true;
        if (typeof a !== "object" || a === null) return false;
        if (typeof b !== "object" || b === null) return false;
        if (Array.isArray(a) !== Array.isArray(b)) return false;

        const keys = Object.keys(a);
        return (
          keys.length === Object.keys(b).length &&
          keys.every(
            (key) => Object.hasOwn(b, key) && feed.same(Reflect.get(a, key), Reflect.get(b, key)),
          )
        );
      },

      put: (line: Line) => {
        const at = shown.findLastIndex((kept) => kept.id === line.id);
        if (at < 0) shown.push(line);
        else shown[at] = line;
        lines.set(line);
      },

      // What the chat says of its feed; a change of reach or error, else the same with the older items' state.
      tell: (change: Partial<Pick<Feed, "state" | "error">> = {}) => {
        told = { ...told, ...change };
        feeds.set({ agent, ...told, older: reading ? "reading" : older ? "more" : "none", away });
      },

      trim: () => {
        const gone = shown.splice(0, Math.max(0, shown.length - cap));
        for (const one of gone) lines.delete({ agent, id: one.id });
        if (gone.length && !older) {
          older = true;
          feed.tell();
        }
      },

      // A stop or a lost connection can cost us the last turn event. The list can speak before
      // the last chunk draws or after it. Only a fresh answer from this agent's own server counts.
      listed: () => listed.run({ input: { agent, server } }),
      stopped: () => {
        const tail = shown.at(-1);
        if (tail?.phase !== "streaming" || !grows.has(tail.item.type)) return;

        const now = feed.listed();
        if (now && now !== atStart && now.status !== "running") feed.settle();
      },

      settle: () => {
        for (const line of shown) {
          if (line.phase === "streaming" && grows.has(line.item.type)) {
            feed.put({ ...line, phase: "complete" });
          }
        }
      },

      // A chunk of thinking at the end joins that line.
      think: (item: TimelineItem, time: string) => {
        const tail = shown.at(-1);
        if (tail?.item.type !== "reasoning" || item.type !== "reasoning") return false;

        const text = tail.item.text + item.text;
        feed.put({ ...tail, item: { ...tail.item, text }, phase: "streaming", time });
        return true;
      },

      // A chunk of the reply at the end joins that line, unless it names another message.
      reply: (item: TimelineItem) => {
        const tail = shown.at(-1);
        if (tail?.item.type !== "assistant_message" || item.type !== "assistant_message") {
          return false;
        }
        if (item.messageId !== undefined && item.messageId !== tail.item.messageId) return false;

        const text = tail.item.text + item.text;
        feed.put({ ...tail, item: { ...tail.item, text }, phase: "streaming" });
        return true;
      },

      // Acknowledgements and later chunks change the content, never when the message was sent.
      repeated: (kept: Line, item: TimelineItem, time: string): Line => {
        const busy = item.type === "tool_call" && item.status === "running";
        return {
          ...kept,
          item,
          phase: busy ? "streaming" : "complete",
          time: isMessage(item) ? kept.time : time,
        };
      },

      // A tool call comes again as it runs and ends; a sent message comes back with its id; a compaction that ends
      // takes the place of its "Compacting…" line (Paseo keeps both).
      again: (item: TimelineItem, time: string) => {
        const twin = shown.findLast((kept) =>
          kept.item.type === "tool_call" && item.type === "tool_call"
            ? kept.item.callId === item.callId
            : kept.item.type === "compaction"
              ? item.type === "compaction" && kept.item.status === "loading"
              : kept.item.type === "user_message" &&
                item.type === "user_message" &&
                item.messageId !== undefined &&
                kept.item.messageId === item.messageId,
        );
        if (!twin) return false;

        feed.put(feed.repeated(twin, item, time));
        return true;
      },

      // The shown lines by id, and by what names an item that comes again (its call, its message, a compaction), each
      // name's places in order: a page of n items finds each twin and place at once, not in a scan of the lines before
      // it (n * n reads). A place whose line no longer matches goes when it is met; each write notes its place again.
      index: () => {
        const places = new Map<string, number>();
        const named = new Map<string, number[]>();
        // the places of the lines an item can come again as; none for an item that cannot
        const placesOf = (item: TimelineItem) => {
          const key =
            item.type === "tool_call"
              ? `call ${item.callId}`
              : item.type === "compaction"
                ? "compaction"
                : item.type === "user_message" && item.messageId !== undefined
                  ? `message ${item.messageId}`
                  : undefined;
          if (key === undefined) return undefined;

          const list = named.get(key) ?? [];
          named.set(key, list);
          return list;
        };
        const note = (at: number, line: Line) => {
          places.set(line.id, at);
          const list = placesOf(line.item);
          if (!list) return;

          const below = list.findLastIndex((one) => one <= at);
          if (list[below] !== at) list.splice(below + 1, 0, at);
        };
        shown.forEach((line, at) => note(at, line));

        // the line at a place, if the list still names it: a compaction only while it loads
        const still = (at: number, list: number[]) => {
          const kept = shown[at];
          if (!kept || placesOf(kept.item) !== list) return undefined;
          return kept.item.type !== "compaction" || kept.item.status === "loading"
            ? kept
            : undefined;
        };
        // the last line the item comes again as, as `again` finds it
        const twin = (item: TimelineItem) => {
          const list = placesOf(item) ?? [];
          for (let at = list.at(-1); at !== undefined; at = list.at(-1)) {
            const kept = still(at, list);
            if (kept) return kept;
            list.pop();
          }
          return undefined;
        };

        return {
          // as `again`: the line the item comes again as, with the item, if the chat shows one
          again: (item: TimelineItem, time: string): Line | undefined => {
            const kept = twin(item);
            if (!kept) return undefined;

            return feed.repeated(kept, item, time);
          },

          // places the line in the shown lines; the caller writes them
          put: (line: Line) => {
            const at = places.get(line.id) ?? shown.length;
            shown[at] = line;
            note(at, line);
          },
        };
      },

      // Paseo answers some commands itself. Outside a turn the answer stands alone and
      // is already complete: there will be no turn end.
      chunk: (item: TimelineItem, time: string, turn?: string) => {
        if (!turn || shown.at(-1)?.turn !== turn) return false;
        return feed.think(item, time) || feed.reply(item);
      },

      place: (item: TimelineItem, seq: number, time: string, turn?: string) => {
        if (feed.chunk(item, time, turn) || feed.again(item, time)) return;

        feed.settle();
        const busy =
          (turn && grows.has(item.type)) ||
          (item.type === "tool_call" && item.status === "running");
        feed.put({
          agent,
          id: String(seq),
          at: seq,
          turn,
          item,
          phase: busy ? "streaming" : "complete",
          time,
        });
        feed.trim();
      },

      // Only the last line of the current turn can still grow. A page may omit the
      // agent on a catch-up, in which case keep writing until we hear otherwise.
      pagePhase: (tail: Line, a: TimelinePage["agent"]): Phase => {
        if (!tail.turn || tail.ended || !grows.has(tail.item.type)) return tail.phase;
        if (!a) return feed.listed()?.status === "running" ? "streaming" : tail.phase;

        const current = () =>
          a.status === "running" && (!a.activeTurn || a.activeTurn.turnId === tail.turn);
        return current() ? "streaming" : "complete";
      },

      // A page ends the tail only when it reaches an idle agent. A partial Find window proves no ending.
      endOf: (page: TimelinePage) => {
        if (page.hasNewer) return;
        const a = page.agent;
        if (a?.status === "running") atStart = atRead;
        const tail = shown.at(-1);
        if (!tail) return;

        const phase = feed.pagePhase(tail, a);
        if (!a) return { ...tail, phase };

        const unsafe = [
          tail.unsafe,
          a.pendingPermissions?.length,
          a.status === "error",
          a.attentionReason === "permission",
          a.attentionReason === "error",
        ].some(Boolean);
        return { ...tail, phase, ended: a.status === "idle", unsafe };
      },
      mark: (change: Pick<Line, "ended" | "unsafe">, turn?: string) => {
        const line = shown.at(-1);
        if (!line || (turn && line.turn && line.turn !== turn)) return;
        feed.put({ ...line, ...change, unsafe: line.unsafe || change.unsafe });
      },
      replace: (page: TimelinePage) => {
        const wrote = feed.together(() => {
          const was = new Map(shown.splice(0).map((line) => [line.id, line]));
          const index = feed.index();
          for (const entry of page.entries) {
            index.put(index.again(entry.item, entry.timestamp) ?? lineOf(entry));
          }

          const tail = feed.endOf(page);
          if (tail) shown[shown.length - 1] = tail;

          // a line that comes back the same keeps its row: no write, so its readers and React keep it; only the lines
          // the page lost go. The rest land in one write with one copy of the cell (setMany, Core ADR 0211): a first
          // page is up to 400 lines.
          const changed: Line[] = [];
          shown.forEach((line, at) => {
            const old = was.get(line.id);
            if (old && feed.same(old, line)) shown[at] = old;
            else changed.push(line);
          });
          if (changed.length) lines.setMany(changed);

          const now = new Set(shown.map((line) => line.id));
          for (const id of was.keys()) if (!now.has(id)) lines.delete({ agent, id });
        }, true);
        if (!wrote) return false;

        last = page.endCursor?.seq ?? last;
        epoch = page.endCursor?.epoch ?? epoch;
        cap = keep;
        older = page.hasOlder;
        feed.tell({ state: "live", error: "" });
        return true;
      },

      // Shown again: what came while the tab hid joins the lines it kept, and those draw nothing again.
      catchUp: (page: TimelinePage) => {
        feed.together(() => {
          for (const entry of page.entries) {
            const twin = shown.find((kept) => kept.id === String(entry.seqStart));
            if (twin) {
              const phase = grows.has(entry.item.type) ? twin.phase : "complete";
              feed.put({ ...feed.repeated(twin, entry.item, entry.timestamp), phase });
            } else {
              feed.place(entry.item, entry.seqStart, entry.timestamp, entry.turnId);
            }
          }
          const tail = feed.endOf(page);
          if (tail && !feed.same(tail, shown.at(-1))) feed.put(tail);
        });

        last = page.endCursor?.seq ?? last;
        feed.tell({ state: "live", error: "" });
      },

      ask: (after?: TimelineCursor) =>
        timeline
          .run({ input: { agent, ...where, limit: after ? keep : openItems, after } })
          .catch((error: unknown) => String(error)),

      // The page's items first, if it brought this chat's: they draw before any read.
      seeded: () => {
        if (!epoch && server === "" && seed?.agent === agent) feed.replace(seed.page);
      },

      // What came after the chat's cursor, if it has one and the daemon gives all of it: no more than the chat keeps,
      // and a cursor the daemon still knows.
      caught: async () => {
        const after = epoch && shown.length && !away ? { epoch, seq: last } : undefined;
        const page = after ? await feed.ask(after) : undefined;
        return typeof page === "object" && !page.reset && !page.hasNewer ? page : undefined;
      },

      // What came after the cursor, else the newest items.
      read: async (mine: number) => {
        feed.seeded();
        const caught = await feed.caught();
        if (mine !== opened) return false;
        const page = caught ?? (await feed.ask());
        if (mine !== opened) return false;
        if (typeof page === "string") {
          feed.lost(mine);
          return feed.tell({ state: "out", error: page });
        }

        if (caught) feed.catchUp(page);
        else feed.replace(page);
        return true;
      },

      event: (event: Extract<TimelineMessage, { type: "agent_stream" }>["payload"]["event"]) => {
        if (away) return;
        if (event.type === "permission_requested") return feed.mark({ unsafe: true });
        if (!ends.has(event.type)) return;
        feed.settle();
        feed.mark(
          { ended: true, unsafe: event.type !== "turn_completed" },
          "turnId" in event ? event.turnId : undefined,
        );
      },
      streamed: (payload: Extract<TimelineMessage, { type: "agent_stream" }>["payload"]) => {
        const { event, seq, timestamp } = payload;
        if (event.type !== "timeline") return feed.event(event);
        if (away || (seq !== undefined && seq <= last)) return undefined;

        last = seq ?? last + 1;
        return feed.place(event.item, last, timestamp, event.turnId);
      },

      take: (message: TimelineMessage) => {
        switch (message.type) {
          case "agent_stream":
            return feed.streamed(message.payload);
          case "agent.timeline.error":
            return feed.tell({ state: "out", error: message.payload.error });
          // A rewind, a new epoch or a gap: read the newest items again.
          case "agent.timeline.replacement":
          case "agent.timeline.rewind":
          case "agent.timeline.subscription_restored":
            return void feed.open();
        }
      },

      flush: () => {
        cancel = undefined;

        const batch = pending;
        pending = [];
        feed.together(() => batch.forEach(feed.take));
      },

      receive: (message: TimelineMessage) => {
        // only a good answer ends the count: the page read, and the stream brings the agent's own events
        if (message.type === "agent_stream") {
          if (loaded) tries = 0;
          if (message.payload.event.type === "turn_started") {
            atStart = feed.listed();
            atRead = atStart;
          }
        }
        pending.push(message);
        if (loaded && !cancel) cancel = screen.frame(feed.flush);
      },

      pause: () => {
        opened += 1;
        loaded = false;
        pending = [];

        stop?.();
        stop = undefined;

        cancel?.();
        cancel = undefined;

        clearTimeout(stable);
        clearTimeout(retry);
        retry = undefined;
      },

      // The link to Mission's server dropped (a phone asleep, a new network): open again while the chat shows, after
      // 250 ms and then slower, at most every 30 s. The read after the chat's cursor brings what came meanwhile. A
      // linked server that is back wakes nothing here, so its chat tries every 5 s at most. While home lists that
      // server as offline, off or unknown, home refuses a try itself. After any other error each try goes to the server:
      // one subscribe, and up to two reads.
      lost: (mine: number) => {
        // The read and stream can fail together. Count that as one failed attempt.
        if (mine !== opened || retry) return;

        const most = server === "" ? 30_000 : 5_000;
        const wait = Math.min(most, 250 * 2 ** Math.min(tries, 7));
        tries += 1;
        retry = setTimeout(() => {
          if (mine === opened) feed.resume();
        }, wait);
      },

      // A link that came back wakes a waiting chat ahead of its timer. A healthy stream stays open.
      resume: () => {
        if (retry && !closed && screen.visible()) void feed.open();
      },

      // The agent's stream through Mission's server, until the feed pauses or opens again.
      listen: async (mine: number) => {
        const left = new AbortController();
        const sources = server ? [far, views] : [local];
        const leave = sources.map((source) => source.watch(feed.stopped));
        stop = () => {
          leave.forEach((off) => off());
          left.abort();
        };
        feed.stopped();
        atRead = feed.listed();

        const events = await stream.run({ input: { agent, ...where }, signal: left.signal });
        for await (const message of events) {
          if (mine !== opened) break;
          feed.receive(message);
        }
      },

      // Follow first, then read: what streams while the page loads waits in `pending`, and the page's end drops repeats.
      open: async () => {
        feed.pause();
        const mine = opened;
        // a stream that fails says so as the page does: the chat is out of reach; one that ends or fails opens again
        void feed.listen(mine).then(
          () => feed.lost(mine),
          (error: unknown) => {
            if (mine === opened) feed.tell({ state: "out", error: String(error) });
            feed.lost(mine);
          },
        );

        if (!(await feed.read(mine))) return;
        // A quiet stream can prove stable too. The page alone can succeed while every follow fails.
        if (tries && !retry) {
          stable = setTimeout(() => {
            if (mine === opened && !retry) tries = 0;
          }, 10_000);
        }

        away = false;
        feed.tell();
        loaded = true;
        if (pending.length) cancel = screen.frame(feed.flush);
        await feed.reach();
      },

      // Show older: the page before the chat's first line goes above it; one read at a time.
      back: (limit = firstItems, grow = true) => {
        const first = shown[0];
        if (closed || !older || !first || !epoch) return Promise.resolve(false);

        reading ??= feed.before(first, opened, limit, grow).finally(() => {
          reading = undefined;
          if (!closed) feed.tell();
        });
        feed.tell();
        return reading;
      },

      before: async (first: Line, mine: number, limit: number, grow: boolean) => {
        const page = await timeline
          .run({ input: { agent, ...where, limit, before: { epoch, seq: first.at } } })
          .catch((error: unknown) => String(error));
        const usable = () =>
          !closed &&
          mine === opened &&
          typeof page !== "string" &&
          !page.reset &&
          shown[0]?.id === first.id;
        if (!usable()) return false;
        if (typeof page === "string") return false;

        // a "Compacting…" whose end the chat already shows, or that this page ends below it, is that end: Paseo keeps both
        const later = [
          ...page.entries.map((entry) => entry.item),
          ...shown.map((kept) => kept.item),
        ];
        const made = page.entries
          .filter(
            (entry, at) =>
              !shown.some((kept) => kept.id === String(entry.seqStart)) &&
              !(
                entry.item.type === "compaction" &&
                entry.item.status === "loading" &&
                later.slice(at + 1).some((item) => item.type === "compaction")
              ),
          )
          .map(lineOf);
        const keepOnly = () =>
          grow ? made : made.slice(Math.max(0, made.length - Math.max(0, cap - shown.length)));
        const kept = keepOnly();
        shown.unshift(...kept);
        // one write with one copy of the cell for the whole page (setMany, Core ADR 0211)
        const wrote = feed.together(() => {
          if (kept.length) lines.setMany(kept);
        });
        const nextOlder = () => (page.hasOlder || kept.length < made.length) && made.length > 0;
        if (grow) cap += kept.length;
        older = nextOlder();
        return wrote && kept.length > 0;
      },

      // A first look with none of the agent's words reads back until it has some, as far as the chat keeps.
      reach: async (): Promise<void> => {
        const said = shown.some((line) => line.item.type === "assistant_message");
        if (said || shown.length >= keep) return;
        const room = Math.min(firstItems, keep - shown.length);
        if (!(await feed.back(room, false))) return;
        return feed.reach();
      },

      // A find's match: a line the chat has shows; else the chat reads the items from the match on, as Paseo's find does,
      // and is away from the newest until it opens again. Reading back to an old match could be thousands of items.
      jump: async (seq: number, its = epoch) => {
        // a number of another epoch is another message here
        if (closed || its !== epoch) return false;
        if (feed.has(seq)) return true;
        return epoch ? feed.window(seq, opened) : false;
      },

      has: (seq: number) => {
        const first = shown[0];
        return first !== undefined && first.at <= seq && seq <= (shown.at(-1)?.at ?? 0);
      },

      window: async (seq: number, mine: number) => {
        const page = await timeline
          .run({ input: { agent, ...where, limit: firstItems, after: { epoch, seq: seq - 1 } } })
          .catch((error: unknown) => String(error));
        if (closed || mine !== opened || typeof page === "string" || page.reset) return false;

        away = true;
        return feed.replace(page);
      },

      show: () => (screen.visible() ? void feed.open() : feed.pause()),
    };

    defer(feed.close);
    defer(screen.watch(feed.show));
    defer(rounds.watch(feed.resume));
    defer(pongs.watch(feed.resume));
    defer(feed.pause);
    // The first read waits for a frame: the build that a reader starts writes no cell.
    if (screen.visible()) cancel = screen.frame(feed.show);
    return feed;
  },
});

/** A chat's follow, as a view reads it: reading it holds the follow; its steps once it is built. */
export const follow = resource({
  label: "paseo.chat.follow",
  config: { agent: agentId.required },
  depends: (c) => ({ feed: following({ agent: c.agent }) }),
  factory: ({ feed }) => Promise.resolve(feed.get()),
});

/** How long a switch to another mission waits for its chat's first page at most: a slow read never holds the screen. */
const firstWait = 600;

/** How long a switch holds the chat's follow for the screen it goes to: that screen's chat takes it over. */
const handOver = 5_000;

/**
 * A mission's lead, as its screen shows it (src/chats/mission-chat.tsx): its one lead (lead-of.ts), here, or on a linked
 * host once `homes` routes it there; none or many: "".
 */
export const leadOf = operation({
  label: "paseo.chat.leadOf",
  input: z.object({ project: z.string(), slug: z.string() }),
  depends: { agents, far: bridge.live.farLeads.where({}), homes, pick: leadPick, place: chatPlace },
  run: ({ agents, far, homes, pick, place }, { input: { project, slug } }) => {
    const found = pick.of({ project, slug, agents, far: far.get(), reach: "on" });
    const one = found.kind === "one" ? found.lead : undefined;
    if (!one) return "";
    const { id } = one.agent;
    return (homes[id] ?? "") === place({ agent: id, server: one.server }) ? id : "";
  },
});

/**
 * A chat's first page, for a switch to its mission (src/routes.tsx; the human, 12-21: "On switching mission view, the
 * genui content, or past content might have flash"): the route waits on it, so the switch's crossfade goes from the
 * old chat to this one's lines, never to an empty chat. True at once when the chat has its feed (read before, inside
 * its gc time); else a promise: true when its first read lands, false after 600 ms. Its watch on the feed and its
 * timer end once it settles. A reader of it holds the chat's follow (`following` is its source); `switchChat` holds it.
 */
export const firstPage = resource({
  label: "paseo.chat.firstPage",
  config: { agent: agentId.required },
  depends: (c) => ({ chat: following({ agent: c.agent }), feed: feeds.of({ agent: c.agent }) }),
  factory: ({ feed }, { defer }) => {
    if (feed.get()) return true;

    return new Promise<boolean>((done) => {
      const ends: (() => void)[] = [];
      const settle = (landed: boolean) => {
        for (const end of ends.splice(0)) end();
        done(landed);
      };
      const capped = setTimeout(() => settle(false), firstWait);
      ends.push(
        () => clearTimeout(capped),
        feed.watch((now) => {
          if (now) settle(true);
        }),
      );
      defer(() => settle(false));
    });
  },
});

/**
 * A switch to a mission's chat: the route's wait on its first page, as `scope.resolve(firstPage({ agent }))` reads it.
 * It holds that page, and so the chat's follow, for 5 s, so the chat that then shows takes the same follow; then it
 * lets go, and the page goes with its last reader (it keeps no history once the chat is forgotten). A switch that went
 * elsewhere lets the follow go; the scope's close ends the hold.
 */
export const switchChat = operation({
  label: "paseo.chat.switch",
  input: z.object({ page: z.custom<Data.Reader<true | Promise<boolean>>>() }),
  run: (_, { input: { page }, signal }) => {
    const leave = page.watch(() => undefined);

    // one end for both ways out: the hold's 5 s and the scope's close; each takes the other away
    const stop = () => {
      clearTimeout(handed);
      signal.removeEventListener("abort", stop);
      leave();
    };

    const handed = setTimeout(stop, handOver);
    signal.addEventListener("abort", stop, { once: true });
    return page.get();
  },
});

/** The agent's steps between its words: a run of them is one line of the chat, from its first step on. */
const steps = new Set<string>(["tool_call", "reasoning"]);

/**
 * A chat's lines as their order, the steps' runs and the sub-agents need them, one line each: its id, sequence number,
 * type, sent time for messages, and for a tool call its name, state, sub-agent flag and call id. A chunk of a reply or a
 * call's output leaves this text the same, so what reads it does not run again (Tinker stops at an equal value).
 */
export const outline = resource({
  label: "paseo.chat.outline",
  config: { agent: agentId.required },
  depends: (c) => ({ part: lines.where({ agent: c.agent }), isMessage }),
  factory: ({ part, isMessage }) =>
    [...part.get()]
      .sort((a, b) => a.at - b.at)
      .map((line) => {
        const item = line.item;
        const call =
          item.type === "tool_call"
            ? [item.name, item.status, item.detail.type === "sub_agent" ? "1" : "", item.callId]
            : [];
        return [
          line.id,
          String(line.at),
          item.type,
          isMessage(item) ? line.time : "",
          ...call,
        ].join("\x1f");
      })
      .join("\x1e"),
});

/** One line of the outline. */
export type Mark = {
  id: string;
  at: number;
  type: string;
  time?: string;
  name: string;
  status: string;
  sub: boolean;
  call: string;
};

/** The outline read back into its lines; it builds again only when the outline changes. */
export const marksOf = resource({
  label: "paseo.chat.marks",
  config: { agent: agentId.required },
  depends: (c) => ({ text: outline({ agent: c.agent }) }),
  factory: ({ text }): readonly Mark[] =>
    text
      .get()
      .split("\x1e")
      .filter(Boolean)
      .map((row) => {
        const [id = "", at = "", type = "", time, name = "", status = "", sub = "", call = ""] =
          row.split("\x1f");
        return { id, at: Number(at), type, time, name, status, sub: sub === "1", call };
      }),
});

/**
 * A chat's runs in order, as one text: spaces part them; a run of steps starts with "~" and its ids are joined by
 * commas. The chat draws a run of steps as one line from its first step on, keyed by that step: a second step joins the
 * same line, which stays where it is, open or shut.
 */
export const runs = resource({
  label: "paseo.chat.runs",
  config: { agent: agentId.required },
  depends: (c) => ({
    marks: marksOf({ agent: c.agent }),
    helpers: subagents.where({ agent: c.agent }),
  }),
  factory: ({ marks, helpers }) => {
    // A call that launched a sub-agent does not fold: its card shows under it (the human, 12-14: "Subagents dont seem
    // to show up on chat view"). Paseo marks it a sub_agent call, or the daemon names it in the lead's sub-agents.
    const launched = new Set([...helpers.get()].map((one) => one.callId).filter(Boolean));
    return marks
      .get()
      .reduce<{ step: boolean; ids: string[] }[]>((all, mark) => {
        // another agent's words (peer.ts) are a line of their own, as a message is
        const step =
          steps.has(mark.type) &&
          !mark.sub &&
          !launched.has(mark.call) &&
          !peerCalls.has(mark.name);
        const last = all.at(-1);
        if (step && last?.step) {
          last.ids.push(mark.id);
        } else {
          all.push({ step, ids: [mark.id] });
        }

        return all;
      }, [])
      .map((run) => (run.step ? "~" : "") + run.ids.join(","))
      .join(" ");
  },
});

/** Each shown step's id, with the key its run's line was drawn under last (keyedRuns). */
const runHomes = resource({
  label: "paseo.chat.run.homes",
  config: { agent: agentId.required },
  factory: () => new Map<string, string>(),
});

/**
 * The chat's runs as `runs` gives them, each run of steps with the key its line is drawn under: "~key:ids". A run keeps
 * its key when older steps join it at its front (a page read back as the top comes in sight that ends in steps; the
 * live sweep, b-agents-move): keyed by its first step alone, it was drawn as a new line, shut, under a reader who had
 * opened it, and all below it moved by its height. A new run takes its first step's id; no two runs share a key.
 */
export const keyedRuns = resource({
  label: "paseo.chat.runs.keyed",
  config: { agent: agentId.required },
  depends: (c) => ({ all: runs({ agent: c.agent }), homes: runHomes({ agent: c.agent }) }),
  factory: ({ all, homes }) => {
    const was = homes.get();
    const parts = all.get().split(" ").filter(Boolean);
    const groups = parts.map((run) => (run.startsWith("~") ? run.slice(1).split(",") : []));

    // first, a run that holds the step its key was taken from keeps that key: a split leaves it on that part
    const keys = groups.map((ids) => ids.find((id) => was.get(id) === id));
    const used = new Set(keys.filter((key) => key !== undefined));

    // then each other run takes a key it had, else its first step's id, never one a run took already
    const now = new Map<string, string>();
    const text = parts
      .map((run, at) => {
        const ids = groups[at] ?? [];
        if (!ids.length) return run;

        const had = ids.map((id) => was.get(id)).find((key) => key !== undefined && !used.has(key));
        const key = keys[at] ?? had ?? ids.find((id) => !used.has(id)) ?? run;
        used.add(key);
        for (const id of ids) now.set(id, key);
        return `~${key}:${ids.join(",")}`;
      })
      .join(" ");

    // only the shown steps: a step that went takes its key with it
    was.clear();
    for (const [id, key] of now) was.set(id, key);
    return text;
  },
});

const runIds = tag<string>({ label: "paseo.chat.run" });

/** The sequence number of a chat's newest line; none: -Infinity. A page of older items leaves it the same. */
const lastAt = resource({
  label: "paseo.chat.last",
  config: { agent: agentId.required },
  depends: (c) => ({ marks: marksOf({ agent: c.agent }) }),
  factory: ({ marks }) => Math.max(-Infinity, ...marks.get().map((mark) => mark.at)),
});

/**
 * A run's own lines, as its few words need them, in order: one line each, its sequence number, type, and for a tool
 * call its name and state. It reads only the run's lines, so a line of another run leaves it be, and a chunk leaves
 * its text the same.
 */
const runOf = resource({
  label: "paseo.chat.run.lines",
  config: { agent: agentId.required, ids: runIds.required },
  depends: (c) =>
    Object.fromEntries(c.ids.split(",").map((id) => [id, lines.of({ agent: c.agent, id })])),
  factory: (mine) =>
    Object.values(mine)
      .flatMap((one) => {
        const line = one.get();
        return line ? [line] : [];
      })
      .sort((a, b) => a.at - b.at)
      .map(({ at, item }) =>
        [
          String(at),
          item.type,
          ...(item.type === "tool_call" ? [item.name, item.status] : []),
        ].join("\x1f"),
      )
      .join("\x1e"),
});

/**
 * A run of steps in a few words: how many, its tools in the order they first came (a new step never reorders them),
 * and whether one still runs. A run of thinking alone says so. It reads the run's own lines and the newest line's
 * number: a new line at the end builds it again (the run may have ended), but a page of older items, another run's
 * step, or a chunk of a line does not.
 */
export const stepsOf = resource({
  label: "paseo.chat.steps",
  config: { agent: agentId.required, ids: runIds.required },
  depends: (c) => ({
    run: runOf({ agent: c.agent, ids: c.ids }),
    last: lastAt({ agent: c.agent }),
  }),
  factory: ({ run, last }, { config }) => {
    const ids = new Set(config.ids.split(","));
    const mine = run
      .get()
      .split("\x1e")
      .filter(Boolean)
      .map((row) => {
        const [at = "", type = "", name = "", status = ""] = row.split("\x1f");
        return { at: Number(at), type, name, status };
      });
    const calls = mine.filter((mark) => mark.type === "tool_call");

    // Something came after the run: it has ended, though Paseo may still mark a call running (one sent to the
    // background, one cut by a compaction), so it says "running" no more.
    const end = Math.max(...mine.map((mark) => mark.at));
    const ended = last.get() > end;

    const names = [
      ...new Set(
        calls.map((call) => (call.name === "task_notification" ? "a job finished" : call.name)),
      ),
    ];
    const more = names.length > 3 ? ` +${names.length - 3}` : "";
    const busy = !ended && calls.some((call) => call.status === "running") ? "running" : "";
    const tools = names.length ? names.slice(0, 3).join(", ") + more : "Thinking";

    const count = `${ids.size} step${ids.size === 1 ? "" : "s"}`;
    return [count, tools, busy].filter(Boolean).join(" · ");
  },
});

/** What a plugin's transformer gives back: plugin items, each drawn by a renderer. */
const projection = z.object({
  items: z.array(
    z.object({
      type: z.literal("plugin"),
      id: z.optional(z.string()),
      kind: z.string(),
      version: z.number(),
      data: z.unknown(),
    }),
  ),
});

export type Block = { key: string; kind: string; version: number; data: unknown };

/** A line as the chat draws it: Mission's own look, or the plugin items a transformer made of it. */
export type Shown =
  | { kind: "gone" }
  | { kind: "plain"; line: Line }
  | { kind: "plugin"; line: Line; blocks: readonly Block[] };

// A history page can start inside a mission road. Match its legend, optional list of unassigned
// streams and closing fence only if no earlier fence was seen. Keep fenced examples intact.
const clippedRoad =
  /^(?:(?! {0,3}(?:`{3}|~{3}))[^\n]*\n)*  ✔ = a run passed · ✔\? = done, no run proves it[^\n]*\n(?:\r?\nopen, on no leg: [^\n]+\n)?```[ \t]*\r?\n/;

/**
 * One line through the plugins' transformers, as Paseo projects it (APP/plugins/timeline/projection.ts): the first
 * transformer for the item's type wins, and a throw or a wrong shape leaves the line as it was. Who reads it gives the
 * plugins that run now: this resource is built once, so it would keep the ones of that moment.
 */
const drawn = resource({
  label: "paseo.chat.drawn",
  factory: () => ({
    of: (one: Line, running: Readonly<Record<string, Running>>): Shown => {
      if (one.item.type === "plugin") {
        const { kind, version, data } = one.item;
        return { kind: "plugin", line: one, blocks: [{ key: one.id, kind, version, data }] };
      }

      const transformer = Object.values(running)
        .flatMap((plugin) => plugin.items)
        .find((item) => item.slot === "transformer" && item.itemType === one.item.type);
      if (transformer?.slot !== "transformer") return { kind: "plain", line: one };

      let output: unknown;
      try {
        // Restore the opening fence for display only, so the closing one cannot swallow the next ui block.
        const item =
          one.item.type === "assistant_message"
            ? { ...one.item, text: one.item.text.replace(clippedRoad, "```\n$&") }
            : one.item;
        output = transformer.transform({ item, phase: one.phase });
      } catch {
        output = undefined;
      }

      const made = projection.safeParse(output);
      if (!made.success) return { kind: "plain", line: one };

      const blocks = made.data.items.map((item, index) => ({
        key: item.id ?? `${one.id}/${index}`,
        kind: item.kind,
        version: item.version,
        data: item.data,
      }));
      return { kind: "plugin", line: one, blocks };
    },
  }),
});

/** One line of a chat as it draws (drawn): made again only when the line or the running plugins change. */
export const shown = resource({
  label: "paseo.chat.shown",
  config: { agent: agentId.required, id: lineId.required },
  depends: (c) => ({ line: lines.of({ agent: c.agent, id: c.id }), drawn, running }),
  factory: ({ line, drawn, running }): Shown => {
    const one = line.get();
    if (!one) return { kind: "gone" };
    const item = one.item;
    if (item.type !== "assistant_message") return drawn.of(one, running);

    // the marks at its top (quiet, answers) are for the app: no line, and no half of one while it is written
    const { text } = topOf(item.text, one.phase === "streaming");
    return drawn.of(text === item.text ? one : { ...one, item: { ...item, text } }, running);
  },
});

const cardTime = tag<string>({ label: "paseo.card.time" });
const cardText = tag<string>({ label: "paseo.card.text" });

/** Text an agent wrote outside its chat (a pin's card), as a reply of its own would draw. No line of a chat is made. */
export const cardShown = resource({
  label: "paseo.chat.card",
  config: {
    agent: agentId.required,
    id: lineId.required,
    time: cardTime.required,
    text: cardText.required,
  },
  depends: { drawn, running },
  factory: ({ drawn, running }, { config: { agent, id, time, text } }): Shown => {
    const item = { type: "assistant_message" as const, text, messageId: id };
    return drawn.of({ agent, id, at: 0, time, phase: "complete", item }, running);
  },
});

// a photo's longest edge and largest file kept as they are, as Paseo's picker keeps them (picked-image-normalizer.ts):
// a size goal for the model and the link, not a limit; the socket takes 100 MiB (cmds/server.ts) and base64 adds a third
const pictureEdge = 2000;
const pictureBytes = 1024 * 1024;

/**
 * A picture drawn at this size as this type (a JPEG on white, as it has no see-through), on an OffscreenCanvas or a page
 * canvas where there is none (iOS Safari before 16.4); none if it cannot be.
 */
const encodePicture = operation({
  label: "paseo.chat.encodePicture",
  input: z.object({
    bitmap: z.custom<ImageBitmap>(),
    width: z.number(),
    height: z.number(),
    type: z.string(),
  }),
  run: async (_, { input: { bitmap, width, height, type } }): Promise<Blob | null> => {
    const draw = (pen: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null) => {
      if (!pen) return false;

      pen.fillStyle = "#fff";
      if (type === "image/jpeg") pen.fillRect(0, 0, width, height);
      pen.drawImage(bitmap, 0, 0, width, height);
      return true;
    };
    if (typeof OffscreenCanvas === "function") {
      const board = new OffscreenCanvas(width, height);
      return draw(board.getContext("2d")) ? board.convertToBlob({ type, quality: 0.85 }) : null;
    }

    const board = Object.assign(document.createElement("canvas"), { width, height });
    return draw(board.getContext("2d"))
      ? new Promise<Blob | null>((done) => board.toBlob(done, type, 0.85))
      : null;
  },
});

/** The first of `types` that comes out at most 1 MB, or the last one however big; none if none can be drawn. */
const encodeFirst = operation({
  label: "paseo.chat.encodeFirst",
  input: z.object({
    bitmap: z.custom<ImageBitmap>(),
    width: z.number(),
    height: z.number(),
    types: z.array(z.string()),
  }),
  depends: { encodePicture },
  run: async ({ encodePicture }, { input: { types, ...drawn } }): Promise<Blob | null> => {
    for (const [at, type] of types.entries()) {
      const blob = await encodePicture.run({ input: { ...drawn, type } });
      if (blob && (blob.size <= pictureBytes || at === types.length - 1)) return blob;
    }

    return null;
  },
});

/** A picture's size at most 2000 px on its longest edge (at least 1 px each way), and whether it stays as it is. */
const fitPicture = operation({
  label: "paseo.chat.fitPicture",
  input: z.object({ width: z.number(), height: z.number(), bytes: z.number() }),
  run: (_, { input: { width, height, bytes } }) => {
    const scale = Math.min(1, pictureEdge / Math.max(width, height));
    const size = {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
    };
    return { ...size, keep: scale === 1 && bytes <= pictureBytes };
  },
});

/**
 * A picture as it goes on a message: one at most 2000 px and 1 MB, a GIF, or one the browser cannot read or draw,
 * as it is; a bigger one drawn at most 2000 px on its longest edge, a PNG (a screenshot) as a PNG if that is 1 MB at
 * most, else a JPEG at 0.85 (the human, 12-20: "Can we resize on web?"). A phone photo is several MB.
 */
export const shrinkPicture = operation({
  label: "paseo.chat.shrink",
  input: z.custom<File>((one) => one instanceof File),
  depends: { fitPicture, encodeFirst },
  run: async ({ fitPicture, encodeFirst }, { input: file }): Promise<Blob> => {
    // a GIF moves; a browser with no createImageBitmap cannot draw it smaller: both go as they are
    const drawable = file.type !== "image/gif" && typeof createImageBitmap === "function";
    const bitmap = drawable ? await createImageBitmap(file).catch(() => null) : null;
    if (!bitmap) return file;

    try {
      const size = fitPicture.run({
        input: { width: bitmap.width, height: bitmap.height, bytes: file.size },
      });
      if (size.keep) return file;

      const types = file.type === "image/png" ? ["image/png", "image/jpeg"] : ["image/jpeg"];
      return (await encodeFirst.run({ input: { bitmap, ...size, types } })) ?? file;
    } catch {
      return file;
    } finally {
      bitmap.close();
    }
  },
});

/** A file's bytes as base64. */
const readBase64 = operation({
  label: "paseo.chat.readBase64",
  input: z.custom<Blob>((one) => one instanceof Blob),
  run: async (_, { input: file }) => {
    const url = await new Promise<string>((done, fail) => {
      const reader = new FileReader();
      reader.addEventListener("load", () =>
        typeof reader.result === "string" ? done(reader.result) : fail(new Error("No image data")),
      );
      reader.addEventListener("error", () => fail(reader.error ?? new Error("Image read failed")));
      reader.addEventListener("abort", () => fail(new Error("Image read aborted")));
      reader.readAsDataURL(file);
    });
    return url.slice(url.indexOf(",") + 1);
  },
});

/** The pictures an agent sees as pictures: what Claude takes. Any other file, SVG and HEIC too, goes as a file. */
export const pictureTypes = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/**
 * Puts the pictures among `files` on the agent's next message, a big photo made smaller, one at a time (a 48 MP photo
 * drawn is about 190 MB). Gives back the ones it could not read; other files go another way (send-files.ts).
 */
export const attach = operation({
  label: "paseo.chat.attach",
  input: z.object({
    agent: z.string(),
    files: z.array(z.custom<File>((one) => one instanceof File)),
  }),
  depends: { pictures: pictures.controller, shrinkPicture, readBase64 },
  run: async ({ pictures, shrinkPicture, readBase64 }, { input: { agent, files } }) => {
    const read: Picture[] = [];
    const failed: File[] = [];
    for (const given of files.filter((file) => pictureTypes.has(file.type))) {
      const file = await shrinkPicture.run({ input: given });
      const data = await readBase64.run({ input: file }).catch(() => undefined);
      if (data === undefined) failed.push(given);
      else read.push({ mimeType: file.type || given.type, data, fileName: given.name });
    }

    const all = pictures.get();
    pictures.set({ ...all, [agent]: [...(all[agent] ?? []), ...read] });
    return { read: read.length, failed };
  },
});

/** Takes the image at `at` off the agent's next message. */
export const unattach = operation({
  label: "paseo.chat.unattach",
  input: z.object({ agent: z.string(), at: z.number() }),
  depends: { pictures: pictures.controller },
  run: ({ pictures }, { input: { agent, at } }) => {
    const all = pictures.get();
    pictures.set({ ...all, [agent]: (all[agent] ?? []).filter((_, other) => other !== at) });
  },
});

// A submitted composer owns its snapshot. A road answer explicitly opts out of the chat's attachments. The composer
// gives the message its id (humanMessageId, outbox.ts): its line comes back with it.
const attachmentFields = {
  images: z.optional(z.array(picture)),
  /** files its agent's Paseo has already (send-files.ts); none: left out */
  attachments: z.optional(z.array(sentFile)),
  messageId: z.optional(humanMessageId),
  /** steer a running turn, as fixed at the message's first try (sending.ts); none: as turnOf says now */
  steer: z.optional(z.boolean()),
  profile: z.optional(selection),
};

/** The composer already set its images aside. A direct send can still take the attached images, as before. */
const outgoing = resource({
  label: "paseo.chat.outgoing",
  depends: { pictures: pictures.controller },
  factory: ({ pictures }) => ({
    take: (agent: string, given?: readonly Picture[]) => {
      const images = given ?? pictures.get()[agent] ?? [];
      const accepted = () => {
        if (given || !images.length) return;
        pictures.update((all) => ({
          ...all,
          [agent]: (all[agent] ?? []).filter((one) => !images.includes(one)),
        }));
      };
      // Both send paths use the same inline bytes on every try. Paseo takes no name here.
      return { images: images.map(({ mimeType, data }) => ({ mimeType, data })), accepted };
    },
  }),
});

/** Switching provider is also the send. On failure keep the choice and the attached pictures. */
const switchAndSend = operation({
  label: "paseo.chat.switchAndSend",
  input: z.object({ agent: z.string(), text: z.string(), ...attachmentFields }),
  depends: {
    next: nextProfiles.controller,
    outgoing,
    call: agentCall,
    listedNow,
    pickView,
    picks: picks.controller,
  },
  run: async ({ next, outgoing, call, listedNow, pickView, picks }, { input }) => {
    const { agent, text } = input;
    const choice = input.profile ?? next.get()[agent];
    const live = listedNow.run({ input: agent });
    if (!choice || pickView.blocked(choice, live, picks.get()[agent])) {
      const plain = "Edit the message and choose the profile again to check permissions.";
      return { kind: "failed", error: plain, plain, unsent: true } as const;
    }

    const { images, accepted } = outgoing.take(agent, input.images);

    const options = {
      provider: choice.provider,
      model: choice.model,
      thinkingOptionId: choice.thinking,
      modeId: choice.mode ?? undefined,
      text,
      images,
      attachments: input.attachments,
      activeTurnBehavior: "queue",
      ...(input.messageId ? { messageId: input.messageId } : {}),
    };

    const answer = await call.run({
      input: { agent, method: "switchAgentProvider", args: [agent, options] },
    });
    if (answer.kind === "failed") return answer;
    if (next.get()[agent] === choice) {
      const { [agent]: _sent, ...rest } = next.get();
      next.set(rest);
    }
    accepted();
    return { kind: "sent" } as const;
  },
});

/**
 * A message as it goes: to an idle agent, plain text through Mission's server, as `mission send` sends it. With images or files,
 * to wait for the agent's turn to end, or to steer (`turnOf`: a running agent here, any agent on another host), through
 * Paseo's own call. A plain send to a working agent would interrupt its turn (Paseo's default for a sender that is no
 * agent; mission/bugee S1).
 */
export const deliver = operation({
  label: "paseo.chat.deliver",
  input: z.object({
    agent: z.string(),
    text: z.string(),
    queue: z.optional(z.boolean()),
    ...attachmentFields,
  }),
  depends: {
    send: bridge.api["agent.send"],
    call: bridge.api["daemon.call"],
    outgoing,
    turnOf,
  },
  run: async ({ send, call, outgoing, turnOf }, { input }) => {
    const { agent, text, queue, messageId, attachments } = input;
    // an agent on another host (`homes`): each way goes to it, routed
    const turn = turnOf.run({ input: { agent } });
    const server = turn.server;
    const steer = input.steer ?? turn.steer;
    const { images, accepted } = outgoing.take(agent, input.images);
    const behavior = queue ? "queue" : steer ? "steer" : undefined;
    if (![images.length, attachments, behavior].some(Boolean)) {
      return send.run({ input: { agent, text, server, id: messageId } });
    }

    // the tab's id only when it has one: Mission's server marks a peer-looking text itself (humanSend)
    const options = () => ({
      images,
      attachments,
      activeTurnBehavior: behavior,
      ...(messageId ? { messageId } : {}),
    });
    const answer = await call.run({
      input: { method: "sendAgentMessage", args: [agent, text, options()], server },
    });
    switch (answer.kind) {
      case "failed":
        return answer;
      case "done":
        accepted();
        return { kind: "sent" } as const;
    }
  },
});

/** How far before the send the daemon's clock may put the message it took (two machines' clocks, 12-22 04:33). */
const SKEW_MS = 120_000;

/** How long one read of the chat may take before it counts as not seen (a linked host's route that does not answer). */
const READ_MS = 5_000;

/**
 * Whether the agent took a message whose answer did not come: a user message of its timeline with this text, after the
 * newest item the chat showed before the send (`mark`), and not older than the send. Read at once; an answer `lost` on the
 * link is read twice more while the message is not there yet or the link opens again (Tinker: 50 ms doubling to 5 s). A
 * server that answered "failed" had its daemon's last word: one read. A read that fails otherwise, or takes longer than
 * READ_MS, counts as not seen.
 */
export const landed = operation({
  label: "paseo.chat.landed",
  input: z.object({
    agent: z.string(),
    text: z.string(),
    since: z.number(),
    mark: z.number(),
    lost: z.boolean(),
    /** the message's own id: its line has it, so no other message, same words or not, counts */
    id: z.optional(z.string()),
  }),
  depends: { timeline: bridge.api["agent.timeline"], turnOf },
  run: async ({ timeline, turnOf }, { input }) => {
    const { server } = turnOf.run({ input: { agent: input.agent } });
    for (const wait of input.lost ? [0, 1000, 2500] : [0]) {
      await new Promise((done) => setTimeout(done, wait));
      let late: ReturnType<typeof setTimeout> | undefined;
      const read = await Promise.race([
        timeline.run({ input: { agent: input.agent, limit: 50, server } }).then(
          (page) => ({ page, again: true }),
          (error: unknown) => ({
            page: undefined,
            again: bridge.api.fault.is(error) && error.fault === "link",
          }),
        ),
        new Promise<{ page: undefined; again: boolean }>((done) => {
          late = setTimeout(() => done({ page: undefined, again: false }), READ_MS);
        }),
      ]).finally(() => clearTimeout(late));

      const seen = read.page?.entries.some((entry) =>
        entry.item.type !== "user_message"
          ? false
          : input.id
            ? entry.item.messageId === input.id || entry.item.clientMessageId === input.id
            : entry.seqStart > input.mark &&
              entry.item.text.trim() === input.text.trim() &&
              Date.parse(entry.timestamp) >= input.since - SKEW_MS,
      );
      if (seen) return true;
      if (!read.again) return false;
    }
    return false;
  },
});

/**
 * The newest item a chat shows before a send, when that chat is followed now, live and showing the newest (not a find's
 * place): its lines are then the agent's timeline up to there. None (-1): lines left from a follow that ended, or none.
 */
const markOf = operation({
  label: "paseo.chat.mark",
  input: z.object({ agent: z.string() }),
  depends: { lines: lines.controller, feeds: feeds.controller, forget },
  run: ({ lines, feeds, forget }, { input }) => {
    const feed = [...feeds.get()].find((one) => one.agent === input.agent);
    if (!forget.follows(input.agent) || feed?.state !== "live" || feed.away) return -1;

    const shown = [...lines.get()].filter((line) => line.agent === input.agent);
    return Math.max(-1, ...shown.map((line) => line.at));
  },
});

/**
 * A delivery that says what the agent got: the answer, or when the answer was lost (the link dropped while the send was
 * on its way: "agent.send: link", 12-22 04:33) or the send failed, the agent's chat read for the message before the
 * human is told it is unconfirmed. The mark is the newest item of a chat followed now, live and showing the newest (not
 * a find's place), so the same text sent before is never taken for this one; with no such chat, the warning stays. Only
 * a link fault that may have sent the message reads three times; one that sent nothing warns at once. A message with
 * images keeps its answer: they go once, on an answer only. A queued message is not in the chat until its turn.
 */
export const delivered = operation({
  label: "paseo.chat.delivered",
  input: z.object({
    agent: z.string(),
    text: z.string(),
    queue: z.optional(z.boolean()),
    ...attachmentFields,
  }),
  depends: { deliver, landed, markOf },
  run: async ({ deliver, landed, markOf }, { input }) => {
    const since = Date.now();
    const mark = markOf.run({ input: { agent: input.agent } });

    let lost = false;
    let unsent = "";
    const answer = await deliver.run({ input }).catch((failed: unknown) => {
      if (!bridge.api.fault.is(failed) || failed.fault !== "link") throw failed;
      // a fault of this side that sent nothing: the server ran nothing, so the message surely did not go
      unsent = failed.sent === false ? failed.message || "Not sent" : "";
      lost = !unsent;
      return { kind: "failed", error: failed.message } as const;
    });
    if (unsent) {
      return {
        kind: "failed",
        error: unsent,
        unsent: true,
        plain: "No connection.",
        link: true,
      } as const;
    }

    // with its own id, any message but a queued one can be found in the chat; else a plain one in a chat followed now
    const id = input.messageId;
    const findable = () =>
      id ? !input.queue : input.images?.length === 0 && !input.queue && mark >= 0;
    if (answer.kind === "sent" || !findable()) return answer;

    const seen = await landed.run({
      input: { agent: input.agent, text: input.text, since, mark, lost, id },
    });
    return seen ? ({ kind: "sent" } as const) : answer;
  },
});

const parseSlash = operation({
  label: "paseo.chat.parseSlash",
  input: z.string(),
  run: (_, { input }) => {
    const [, name, args = ""] = /^\/([a-z][a-z0-9-]*)(?:\s+([\s\S]*))?$/.exec(input) ?? [];
    return { name, args };
  },
});

/** Whether a message starts with a running plugin's slash command: `say` gives it to that plugin, not the agent. */
export const isCommand = operation({
  label: "paseo.chat.isCommand",
  input: z.string(),
  depends: { running, parseSlash },
  run: ({ running, parseSlash }, { input }) => {
    const { name } = parseSlash.run({ input });
    return Object.values(running).some((one) =>
      one.items.some((item) => item.slot === "slash" && item.name === name),
    );
  },
});

/**
 * Sends the human's message to an agent; its line comes back through the feed. A message that starts with a running
 * plugin's slash command goes to that plugin instead, told of the agent and its workspace in Paseo's shapes.
 */
export const say = operation({
  label: "paseo.chat.say",
  input: z.object({
    agent: z.string().check(z.minLength(1)),
    text: z.string().check(z.minLength(1)),
    queue: z.optional(z.boolean()),
    composer: z.optional(z.boolean()),
    expectedServer: z.optional(z.string()),
    ...attachmentFields,
  }),
  depends: {
    delivered,
    running,
    agents,
    switchAndSend,
    parseSlash,
    next: nextProfiles.controller,
    waits: pickWaits,
    turnOf,
  },
  run: async (
    { delivered, running, agents, switchAndSend, parseSlash, next, waits, turnOf },
    { input },
  ) => {
    // a model or a mode picked a moment ago: the message goes once the daemon has it (b-model-touch)
    await waits.wait(input.agent);

    // A route can change during the wait. An empty server means home, an omitted one is a direct call.
    const moved = () =>
      input.expectedServer !== undefined &&
      (turnOf.run({ input: { agent: input.agent } }).server ?? "") !== input.expectedServer;
    if (moved()) {
      const plain = "Its server is not the one it was written for.";
      return { kind: "failed", unsent: true, error: plain, plain } as const;
    }

    const { name, args } = parseSlash.run({ input: input.text });
    const command = Object.values(running)
      .flatMap((one) =>
        one.items.flatMap((item) =>
          item.slot === "slash" && item.name === name ? [{ one, item }] : [],
        ),
      )
      .at(0);
    // an agent here: a linked host's agent of the same id is another one, which no plugin of this tab knows
    const { server } = turnOf.run({ input: { agent: input.agent } });
    const agent = server ? undefined : agents.find((one) => one.id === input.agent);

    if (command && agent) {
      const workspace = {
        ref: {
          kind: "workspace",
          key: JSON.stringify(["local", agent.workspaceId]),
          hostId: "local",
          id: agent.workspaceId,
        },
        hostId: "local",
        id: agent.workspaceId,
        project: {
          kind: "project",
          key: JSON.stringify(["local", agent.project]),
          hostId: "local",
          id: agent.project,
        },
        name: agent.project,
        cwd: agent.cwd,
        pinnedAt: null,
        labels: [],
        background: false,
        branch: null,
        createdAt: null,
        lastPromptAt: null,
        parentAgent: null,
        parentWorkspace: null,
      };
      // A workspace command gets the agent's workspace and no agent, as in Paseo's composer.
      const told = { ...command.one.capabilities, workspace, args };
      const contexts = {
        workspace: { ...told, context: "workspace" },
        agent: {
          ...told,
          context: "agent",
          agent: {
            ref: {
              kind: "agent",
              key: JSON.stringify(["local", agent.id]),
              hostId: "local",
              id: agent.id,
            },
            hostId: "local",
            workspace: workspace.ref,
            parentAgent: null,
            id: agent.id,
            workspaceId: agent.workspaceId,
            provider: agent.provider,
            status: agent.status,
            backgroundWork: { count: 0 },
            background: false,
            createdAt: agent.createdAt,
            updatedAt: agent.updatedAt,
            lastActivityAt: agent.updatedAt,
            title: agent.title || null,
            cwd: agent.cwd,
            model: agent.model,
            currentModeId: agent.mode,
            thinkingOptionId: agent.thinking,
            requiresAttention: agent.attention,
            attentionReason: null,
          },
        },
      };
      const failed = await Promise.resolve()
        .then(() => command.item.onSubmit(contexts[command.item.context]))
        .then(
          () => undefined,
          (error: unknown) => String(error),
        );
      return failed === undefined
        ? ({ kind: "command", plugin: command.one.plugin, name: command.item.name } as const)
        : ({ kind: "failed", error: failed } as const);
    }

    // a profile picked for this message (sending.ts keeps it on the message), or one picked now for a message that has
    // no id of the tab's
    const switched = () =>
      !!input.profile ||
      (!!input.composer && !input.messageId && Object.hasOwn(next.get(), input.agent));
    if (switched()) return switchAndSend.run({ input });
    return delivered.run({ input });
  },
});

/** Stops the agent's turn, as Paseo's stop button does. */
export const stop = operation({
  label: "paseo.chat.stop",
  input: z.object({
    agent: z.string().check(z.minLength(1)),
    /** its server, "" for this daemon, when it is asked from outside its chat (agentCall) */
    server: z.optional(z.string()),
  }),
  depends: { call: agentCall },
  run: ({ call }, { input: { agent, server } }) =>
    call.run({ input: { agent, server, method: "cancelAgent", args: [agent] } }),
});
