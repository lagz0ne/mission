import { topOf } from "@repo/shared/answers.ts";
import { lazyRouteComponent, Link } from "@tanstack/react-router";
import { resource, tag } from "@tinkered/core";
import { useController, useData, useResource, useRun } from "@tinkered/react";
import {
  Archive,
  ArrowDown,
  Bot,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  Mail,
  Network,
  Search,
  X,
} from "lucide-react";
import { memo, Suspense, useCallback, type ComponentType, type ReactNode } from "react";

import { AgentName } from "@/components/agent-name";
import { CopyButton } from "@/components/copy";
import { Markdown } from "@/components/markdown";
import { Tip } from "@/components/tip";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { usePainted } from "@/components/use-painted";
import { Loading } from "@/shell/loading";
import { PlaceTitle, TopBar } from "@/shell/top-bar";

import { AgentMenu, Fork } from "./agent-menu";
import { agentsGlide, agentsHeld } from "./agents-order";
import { bridge } from "./bridge";
import { agents } from "./chat";
import { chatPlace } from "./chat-place";
import { ChatTime } from "./chat-time";
import { Composer } from "./composer";
import { offDay } from "./far";
import { chatPlaces } from "./far-homes";
import { FarOut, farServer, FarWaiting } from "./far-wait";
import {
  cardShown,
  feeds,
  follow,
  keyedRuns,
  shown,
  stepsOf,
  type Block,
  type Feed,
  type Line,
} from "./feed";
import { filePanel, fileHold } from "./files";
import { find, finds, landing, marks, step, toggleFind } from "./find";
import { homes } from "./homes";
import { hostViews } from "./hosts";
import { FilePanelHere, LinkFrom, ReportTime } from "./links";
import { NewAgent } from "./new-agent";
import { outbox } from "./outbox";
import { Mine, OutgoingRows } from "./outgoing";
import { peerCalls, peerNames, peerOf } from "./peer";
import { Permits } from "./permits";
import { approve, startingPlugins } from "./plugins";
import { foldQuiet, openedQuiet } from "./quiet";
import { chatRuns, type ChatRun, type QuietRun } from "./quiet-rows";
import { ImportSession } from "./resume-screen";
import { Heading } from "./screens";
import { ShowDialog } from "./show-lead";
import { ChatPanels, failures, installed, running, type Of, type Running } from "./state";
import { subagentPanel } from "./subagents";
import { SwitchedOff } from "./switched-off";
import { Compaction, Notice, Switch, Todo, Tool } from "./timeline";
import type { Work } from "./working";

// The chat loads with its route. A plugin's blocks load the plugin runtime, and only then. A sub-agent's side panel
// loads when one first opens.

/** One sub-agent's timeline beside the chat; TanStack's lazy draws at once once loaded (React.lazy waits 300 ms). */
const SubagentPanel = lazyRouteComponent(() => import("./subagent-panel"), "SubagentPanel");

/** The sub-agent panel of this chat, once one opened here: it stays, so it can close in its own motion. */
function SubagentSheet({ agent }: { agent: string }) {
  const here = useData(subagentPanel, (shown) => shown?.agent === agent);
  return here ? (
    <Suspense fallback={null}>
      <SubagentPanel agent={agent} />
    </Suspense>
  ) : null;
}

/** A file a link in a chat names, beside the chat; it loads when a file first opens (file-panel.tsx). */
const FilePanel = lazyRouteComponent(() => import("./file-panel"), "FilePanel");

/**
 * A chat's lines with a file panel beside them: a file link in them opens there, as Paseo's app does. The panel stays
 * once a file opened here, so it can close in its own motion; leaving the chat shuts it.
 */
export function FilesBeside({ agent, children }: { agent: string; children: ReactNode }) {
  void useData(fileHold({ agent }));
  const here = useData(filePanel, (shown) => shown?.agent === agent);
  return (
    <FilePanelHere value>
      {children}
      {here ? (
        <Suspense fallback={null}>
          <FilePanel agent={agent} />
        </Suspense>
      ) : null}
    </FilePanelHere>
  );
}

/** The daemon's agents, newest first as the screen opened (agents-order.ts): new ones on top; a row opens its chat. */
export function AgentsScreen() {
  const live = useData(agents);
  const held = useData(agentsHeld);
  const glide = useResource(agentsGlide);
  const out = useData(bridge.live.reach, (state) => state === "out");

  // the agents not held yet (new since the screen opened) on top, then the held ones in their places
  const rank = new Map(held.map((id, at) => [id, at]));
  const list = [
    ...live.filter((one) => !rank.has(one.id)),
    ...live
      .filter((one) => rank.has(one.id))
      .toSorted((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0)),
  ];

  return (
    <>
      <TopBar
        actions={
          <>
            <Link
              to="/agents/archived"
              aria-label="Archived agents"
              className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <Archive className="size-4" />
            </Link>
            <ImportSession />
            <NewAgent />
          </>
        }
      >
        <Heading>Agents</Heading>
      </TopBar>
      <div className="min-h-0 flex-1 overflow-auto">
        {out ? (
          <Alert className="mx-6 mt-4 w-auto max-sm:mx-4">
            <AlertDescription>Paseo is out of reach.</AlertDescription>
          </Alert>
        ) : null}
        <ul ref={glide} className="divide-y">
          {list.map((agent) => (
            <li
              key={agent.id}
              data-new={held.length > 0 && !rank.has(agent.id) ? "" : undefined}
              className="[contain-intrinsic-size:auto_2.75rem] [content-visibility:auto] data-[new]:animate-[agent-new_2s_ease-out]"
            >
              <Link
                to="/agents/$agent"
                params={{ agent: agent.id }}
                className="flex h-11 items-center gap-3 px-6 hover:bg-muted max-sm:px-4"
              >
                {/* its state in its name's tone, no dot (AgentName) */}
                <AgentName agent={agent} className="text-sm" />
                <span className="shrink-0 text-xs text-muted-foreground">{agent.project}</span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}

/** One agent's chat: its name over its lines and the composer. In the chats on no mission, its ways back go there. */
export function ChatScreen({
  agent,
  home = "missions",
}: {
  agent: string;
  home?: "missions" | "chats";
}) {
  const title = useData(agents, (list) => list.find((one) => one.id === agent)?.title ?? "");
  // listed here, it is this daemon's agent; an old link to one on a host still finds it there
  const here = useData(agents, (list) => list.some((one) => one.id === agent));
  const Bar = home === "chats" ? PlaceTitle : TopBar;
  return (
    <>
      <Bar actions={<ChatActions agent={agent} />}>
        <Heading>
          <Link
            to={home === "chats" ? "/chats" : "/"}
            className="font-normal text-muted-foreground hover:text-foreground max-sm:hidden"
          >
            {home === "chats" ? "Chats" : "Missions"}
          </Link>
          <ChevronRight className="size-3.5 text-muted-foreground max-sm:hidden" />
          <span className="truncate">{title || "Agent"}</span>
        </Heading>
      </Bar>
      <ChatBody agent={agent} server={here ? "" : undefined} byId={home === "missions"} />
    </>
  );
}

/** A chat's actions in its bar: the plugins' panels, when one has any, and the agent's menu, with what it shows. */
export function ChatActions({ agent }: { agent: string }) {
  const workspace = useData(
    agents,
    (list) => list.find((one) => one.id === agent)?.workspaceId ?? "",
  );
  const panels = useData(running, (all) =>
    Object.values(all).some((one) => one.items.some((item) => item.slot === "panel")),
  );
  return (
    <>
      {/* loaded with the first plugin (host.ts), so it draws at once; the Suspense only guards a slow load */}
      {panels ? (
        <Suspense fallback={null}>
          <ChatPanels agent={agent} workspace={workspace} />
        </Suspense>
      ) : null}
      <FindButton agent={agent} />
      <AgentMenu agent={agent} />
      <ShowDialog agent={agent} />
    </>
  );
}

const readingOf = tag<string>({ label: "paseo.chat.reading.agent" });

/**
 * Scrolled up at all, what the human reads stays where it is while lines grow or come: CSS scroll anchoring, by hand, in
 * every browser. The browser's own is turned off where it has one (Chrome): both at once moved the view when an older
 * page came in (a layout shift of 1.3 to 3.5 on a scroll up, the sweep of 12-14). The chat's line in the middle of the
 * view is held, and the lines on either side of it in case it goes, each with its place from the scroller's top; when
 * the list grows, a change of that place is scrolled back, and the places stay as the human left them, so a part of a
 * pixel a correction leaves never adds up; when the scroller itself resizes (the box, the keyboard, the window), the
 * places are taken again. A scroll of the human's marks them once a frame. One callback for the page's life, so a draw
 * of the chat never lets go of the line.
 */
/** A line the hold keeps: its place from the scroller's top, and its height to see it grow. */
type Held = { line: Element; top: number; height: number };

const reading = resource({
  label: "paseo.chat.reading",
  config: { agent: readingOf.required },
  factory: () => {
    const held: {
      scroller: HTMLElement | null;
      lines: Held[];
      own: number;
      at: number;
      frame: number;
      /** where the button's run to the newest left the view last; null with no run */
      down: number | null;
    } = { scroller: null, lines: [], own: Number.NaN, at: Number.NaN, frame: 0, down: null };
    const self = {
      // a line's place from the top of the held scroller
      place: (line: Element) =>
        line.getBoundingClientRect().top - (held.scroller?.getBoundingClientRect().top ?? 0),

      // a line held: its place, and its height to see it grow
      take: (line: Element) => ({
        line,
        top: self.place(line),
        height: line.getBoundingClientRect().height,
      }),

      // the held line to keep in its place: the middle one by its top, while it keeps its height (a part of a pixel apart is
      // the same), so a jump lands where it was sent (b-jump-shift). Once it grows (the browser draws it at last,
      // content-visibility, at its real size; after a jump, the lines on each side too, in one frame), the lowest held line
      // by its foot: they grow up, and the lines under them do not move (b-find-hold-52; live, keep held the top of a line
      // that grew and pushed the lines under it 2.7k-3.2k px down). The newest line has none under it: it grows at its
      // foot as its reply streams, so the top of a line that kept its height holds. A line that grew is taken again where
      // the hold leaves it, so the next look does not scroll its growth back.
      anchor: () => {
        // A just-finished turn moves its rows under the new summary. Keep the same logical line.
        for (const one of held.lines) {
          if (!one.line.isConnected) self.rebind(one);
        }

        const live = held.lines.filter((one) => one.line.isConnected);
        // a part of a pixel apart is the same height
        const grown = live.filter(
          (one) => Math.abs(one.line.getBoundingClientRect().height - one.height) >= 0.5,
        );
        const same = live.find((one) => !grown.includes(one));
        const kept = (same === live[0] ? undefined : self.foot()) ?? same ?? live[0];
        const moved = kept ? self.place(kept.line) - kept.top : 0;

        for (const one of grown) {
          one.height = one.line.getBoundingClientRect().height;
          one.top = self.place(one.line) - moved;
        }
        return kept;
      },

      // the lowest held line, with its place moved to where its foot holds; none when no chat row is under it (the
      // newest line)
      foot: () => {
        const low = held.lines.reduce<Held | undefined>(
          (best, each) =>
            each.line.isConnected && !(best && self.place(best.line) > self.place(each.line))
              ? each
              : best,
          undefined,
        );
        if (!low?.line.nextElementSibling?.matches("[data-at], [data-steps], [data-quiet]")) {
          return undefined;
        }

        const now = low.line.getBoundingClientRect().height;
        if (Math.abs(now - low.height) >= 0.5) low.top += low.height - now;
        return low;
      },

      // the chat's line in the middle of the held scroller, when it is scrolled up at all; a middle that falls in a gap
      // between lines, or in the padding, holds the line nearest to it
      pick: () => {
        const scroller = held.scroller;
        if (!scroller || scroller.scrollTop >= -1) return null;

        const box = scroller.getBoundingClientRect();
        const middle = box.top + box.height / 2;
        const hit = document.elementFromPoint(box.left + box.width / 2, middle);
        const line = hit?.closest("[data-at], [data-steps], [data-quiet]");
        return line && scroller.contains(line) ? line : self.nearest(middle);
      },

      // the column's line nearest to a height in the view
      nearest: (middle: number) => {
        const lines = held.scroller?.firstElementChild?.children ?? [];
        return [...lines]
          .filter((one) => one.matches("[data-at], [data-steps], [data-quiet]"))
          .reduce<{ line: Element | null; far: number }>(
            (best, line) => {
              const box = line.getBoundingClientRect();
              const far = Math.max(box.top - middle, middle - box.bottom, 0);
              return far < best.far ? { line, far } : best;
            },
            { line: null, far: Number.POSITIVE_INFINITY },
          ).line;
      },

      mark: () => {
        const scroller = held.scroller;
        held.frame = 0;
        if (!scroller) return;

        scroller.parentElement?.toggleAttribute(
          "data-away",
          scroller.scrollTop < -scroller.clientHeight / 2,
        );
        // the hold's own scroll since the last mark: the places stay as the human left them
        const kept = held.lines.some((one) => one.line.isConnected);
        if (kept && scroller.scrollTop === held.own) return;

        const line = self.pick();
        // the line under it before the one over it: the list grows up from its foot, so a line that grows moves the ones
        // over it, never the ones under it
        const near = line ? [line, line.nextElementSibling, line.previousElementSibling] : [];
        held.lines = near.flatMap((one) => (one ? [self.take(one)] : []));
        held.at = scroller.scrollTop;
      },

      soon: () => {
        held.frame ||= requestAnimationFrame(self.mark);
      },

      // a tap on a fold (a sub-agent's card, a run of steps), scrolled up: the reversed list would grow it upward, under
      // the finger (b-card-shift); its line is held instead, so it opens downward and only what is newer moves
      tap: (event: Event) => {
        const scroller = held.scroller;
        const line = event.target instanceof Element ? event.target.closest("summary") : null;
        if (!scroller || !line || !scroller.contains(line) || scroller.scrollTop >= -1) return;

        cancelAnimationFrame(held.frame);
        held.frame = 0;
        held.lines = [self.take(line)];
        held.at = scroller.scrollTop;
      },

      // the list grew: the first held line still in the page goes back to its place. The view moved since the places
      // were taken: that part of the move is the reader's own and stays; only the rest, the growth, is scrolled back
      // (b-blank-rows: under load a frame is late, and a scroll and a row that grew in the view came in one; the hold
      // took it all for a jump, and the rows the reader saw went out of the view). Then the places are taken again. The
      // scroller resized, no held line is left, the view is at the newest line, or it moved more than two screens (a jump:
      // Find, a link to a line; b-jump-shift): the places are taken again, so a jump is never scrolled back
      keep: (changed: ResizeObserverEntry[]) => {
        const scroller = held.scroller;
        const grew = changed.some((one) => one.target !== scroller);
        const kept = self.anchor();
        const scrolled = self.since();
        if (!scroller || !grew || !kept || scrolled === null) {
          self.again();
          return;
        }

        const moved = self.place(kept.line) - kept.top + scrolled;
        if (Math.abs(moved) < 1 && scrolled === 0) return;

        scroller.scrollTop += moved;
        held.own = scroller.scrollTop;
        held.at = scroller.scrollTop;
        if (scrolled !== 0) self.again();
      },

      // the reader's own scroll since the places were taken; none with no places, at the newest line (it stays there),
      // on the button's run down to it, or past two screens (a jump)
      since: () => {
        const scroller = held.scroller;
        if (!scroller || held.down !== null || scroller.scrollTop >= -1) return null;

        const scrolled = scroller.scrollTop - held.at;
        const far = Math.abs(scrolled) > 2 * scroller.clientHeight;
        return Number.isNaN(scrolled) || far ? null : scrolled;
      },

      // the button's run to the newest, a part of the way each frame, and the hold rests till it is there. Not the
      // browser's smooth scroll: it aims at one place, and a reply that streams moves the newest on, so it ended short
      goDown: () => {
        const scroller = held.scroller;
        if (!scroller) return;

        held.down = scroller.scrollTop;
        const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
        self.step(still ? Number.POSITIVE_INFINITY : 16);
      },

      // one step of the run, `ms` after the last; it ends at the newest, or where someone else took the view up
      step: (ms: number) => {
        const scroller = held.scroller;
        if (!scroller || held.down === null || scroller.scrollTop < held.down - 2) {
          self.stop();
          return;
        }

        // a whole pixel nearer at least: the browser rounds the place, and a smaller step would stay where it is
        scroller.scrollTop = Math.ceil(scroller.scrollTop * 0.8 ** (ms / 16));
        held.down = scroller.scrollTop;
        if (held.down > -1) {
          self.stop();
          return;
        }

        const from = performance.now();
        requestAnimationFrame(() => self.step(performance.now() - from));
      },

      // the run is over, or the reader took the scroll: the hold keeps their place again
      stop: () => {
        held.down = null;
      },

      // the places taken again, now
      again: () => {
        cancelAnimationFrame(held.frame);
        held.own = Number.NaN;
        self.mark();
      },

      rebind: (one: Held) => {
        const id =
          one.line.getAttribute("data-at") ??
          one.line.querySelector("[data-at]")?.getAttribute("data-at");
        if (!id) return;

        const next = held.scroller?.querySelector(
          `[data-quiet][open] [data-at="${CSS.escape(id)}"]`,
        );
        if (!next || !held.scroller) return;
        one.line = next.closest("[data-steps]") ?? next;
        // Reparenting can clamp the reversed scroller before layout settles. That move was not a gesture.
        held.at = held.scroller.scrollTop;
      },

      // If a turn completes under the reader, keep its contents mounted in the new fold.
      reading: (first: number, last: number) => {
        const node = held.lines[0]?.line.closest("[data-at], [data-steps]");
        const row = node?.matches("[data-steps]") ? node.querySelector("[data-at]") : node;
        const at = Number(row?.getAttribute("data-at"));
        return first <= at && at <= last;
      },
      hold: (scroller: HTMLDivElement | null) => {
        if (!scroller) return;

        held.scroller = scroller;
        scroller.style.overflowAnchor = "none";
        const watch = new ResizeObserver(self.keep);
        watch.observe(scroller);
        if (scroller.firstElementChild) watch.observe(scroller.firstElementChild);

        scroller.addEventListener("scroll", self.soon, { passive: true });
        scroller.addEventListener("wheel", self.stop, { passive: true });
        scroller.addEventListener("pointerdown", self.stop, { passive: true });
        // before the fold toggles: its place is taken as the tap finds it
        scroller.addEventListener("click", self.tap, { capture: true });
        return () => {
          scroller.removeEventListener("scroll", self.soon);
          scroller.removeEventListener("wheel", self.stop);
          scroller.removeEventListener("pointerdown", self.stop);
          scroller.removeEventListener("click", self.tap, { capture: true });
          cancelAnimationFrame(held.frame);
          held.frame = 0;

          watch.disconnect();
          self.stop();
          held.scroller = null;
          held.lines = [];
        };
      },
    };
    return self;
  },
});

/** A failed timeline can also be a server error while the connection is healthy. */
function ChatFailure({ feed }: { feed: Feed }) {
  const here = useData(bridge.live.reach);
  const linkDown = useData(bridge.live.faults, (faults) => faults.reach?.fault === "link");
  const far = useData(farServer({ agent: feed.agent }));
  const down = linkDown || here === "out";

  if (down || far.out) {
    return (
      <Alert>
        <AlertDescription>
          {down ? null : `${far.name} does not answer. `}This chat can’t load right now. It will
          load when the connection is back.
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <Alert>
      <AlertTitle>This chat can't load.</AlertTitle>
      <AlertDescription>{feed.error}</AlertDescription>
    </Alert>
  );
}

/** Over the lines a chat keeps: why its last read failed. A linked server that is away has its own words (FarOut). */
function FeedError({ feed }: { feed: Feed }) {
  const far = useData(farServer({ agent: feed.agent }));
  return feed.state === "out" && !far.out ? (
    <Alert>
      <AlertDescription>{feed.error}</AlertDescription>
    </Alert>
  ) : null;
}

/** A chat without rows is only known to be empty after a successful read; a first message on its way fills it. */
function ChatStart({ agent, feed }: { agent: string; feed: Feed | undefined }) {
  if (!feed) {
    return (
      <>
        <Loading kind="chat" label="Loading messages…" />
        <FarWaiting agent={agent} />
      </>
    );
  }
  if (feed.state === "out") return <ChatFailure feed={feed} />;

  return <ChatEmpty agent={feed.agent} />;
}

/** No messages yet: the first one is written below. */
function ChatEmpty({ agent }: { agent: string }) {
  const sending = useData(outbox.where({ agent })).length > 0;
  return (
    <>
      <Older agent={agent} />
      {sending ? null : (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>No messages yet</EmptyTitle>
            <EmptyDescription>Write the first one below.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </>
  );
}

type Body = {
  agent: string;
  /** An /agents link names no server. Its first listing tells the box where it belongs. */
  byId?: boolean;
  dock?: (work: Work) => ReactNode;
  phoneAction?: ReactNode;
  /** who gets the words, in the box's hint ("the doer": "Message the doer, @files, /commands"); none: "Message, ..." */
  to?: string;
  /** the box takes the keys as it shows (a chat put in the main place) */
  focus?: boolean;
};

/**
 * A chat's lines, newest at the bottom, and the composer; `dock` lies over the composer (a mission's asks). `server`:
 * whose agent it is, "" for this daemon, as two servers can have an agent of one id; none: where the id goes now. On a
 * server that was switched off for good, only that: no line is read and nothing can be sent.
 */
export function ChatBody({ server, ...body }: Body & { server?: string }) {
  const { agent } = body;
  const places = useResource(chatPlaces);
  const place = useResource(chatPlace);
  const now = useData(homes, (all) => (Object.hasOwn(all, agent) ? all[agent] : ""));
  const day = useResource(offDay);
  const at = server ?? now ?? "";
  const off = useData(bridge.live.farReach, (hosts) => day(hosts, at));
  if (off) {
    return (
      <div className="min-h-0 flex-1">
        <SwitchedOff host={at} className="px-6 pt-5 max-sm:px-4" />
      </div>
    );
  }

  const lines =
    server === undefined || now === place({ agent, server }) ? <ChatLines {...body} /> : null;
  // one shape for both: an old link's chat stays as its agent is found to be here
  const held = server === undefined ? [] : [{ agent, server }];
  return (
    <>
      <span hidden ref={places.of(held)} />
      {body.dock ? (
        <div data-chat-body className="relative flex min-h-0 flex-1 flex-col">
          {lines}
        </div>
      ) : (
        lines
      )}
    </>
  );
}

/** A link to a place in this chat brought the human here: its first lines are in, so it goes there, once. */
function Landing({ agent }: { agent: string }) {
  const chat = useData(follow({ agent }));
  const mark = useResource(marks);
  const place = useController(landing);
  const to = useData(landing, (one) => (one?.agent === agent ? one : undefined));
  if (!to) return null;

  return (
    <span
      hidden
      ref={(node) => {
        if (!node) return;
        mark.go(chat, { kind: "found", seq: to.seq, epoch: to.epoch }, "", agent);
        place.set(null);
      }}
    />
  );
}

/** A chat, on the server its id goes to (ChatBody). */
function ChatLines({ agent, byId, dock, phoneAction, to, focus }: Body) {
  // Reading the feed holds it: it follows the agent while this chat shows, and stops when it goes.
  void useData(follow({ agent }));
  const ids = useData(keyedRuns({ agent }));
  const reader = useData(reading({ agent }));
  const feed = useData(feeds.of({ agent }));
  const away = feed?.away ?? false;

  // a file link in a line opens beside the chat (FilesBeside)
  return (
    <FilesBeside agent={agent}>
      <FindBar agent={agent} />
      {/* Reversed: the view keeps to the bottom as lines come, with no script. Scrolled up a screen, a button goes back
          down to the newest (the human, 12-13: "scroll to bottom"); a scroll marks it, with no render. Scrolled up at
          all, what the human reads stays where it is (reading.hold). */}
      <div
        data-chat-scroll
        data-chat-agent={agent}
        className="group/scroll relative flex min-h-0 flex-1 flex-col"
      >
        <div
          data-scroller
          className="flex min-h-0 flex-1 flex-col-reverse overflow-auto"
          ref={reader.hold}
        >
          {/* The list fills the view from the first frame, its lines at the bottom: nothing moves when they come. */}
          {/* The single working line uses the foot of this column (working.tsx), with a small gap above it. */}
          {/* 30rem on a phone, about 10 words a line; wide, 48rem (the human, 12-14: "squeezed a little bit too much to the middle") */}
          <div
            data-chat-column
            className="mx-auto flex w-full max-w-[30rem] shrink-0 grow flex-col justify-end gap-3 px-6 pt-4 pb-11 sm:pb-9 sm:pointer-coarse:pb-11 max-sm:gap-2.5 max-sm:px-3 max-sm:pt-3 md:max-w-3xl"
          >
            {ids ? (
              <>
                {feed ? <FeedError feed={feed} /> : null}
                <ChatRows key={agent} agent={agent} away={away} />
                <Landing agent={agent} />
              </>
            ) : (
              <ChatStart agent={agent} feed={feed} />
            )}
            {/* what the human sent and its line has not brought yet, in its place at the newest end */}
            <OutgoingRows agent={agent} />
            {ids && feed ? <FarOut feed={feed} /> : null}
            <Permits agent={agent} />
            <Newest agent={agent} away={away} />
          </div>
        </div>
        <div
          data-full-time
          popover="auto"
          role="status"
          className="m-auto max-w-[90vw] rounded-lg border bg-popover px-4 py-3 text-center text-sm text-popover-foreground shadow-overlay"
        />
        <Tip label="Go to the newest" side="top">
          <button
            type="button"
            aria-label="Go to the newest"
            className="absolute bottom-12 left-1/2 hidden size-9 -translate-x-1/2 cursor-pointer place-items-center rounded-full border bg-card text-muted-foreground shadow-sm hover:text-foreground group-data-away/scroll:grid"
            onClick={reader.goDown}
          >
            <ArrowDown className="size-4" />
          </button>
        </Tip>
      </div>
      <Composer
        byId={byId}
        dock={dock}
        agent={agent}
        phoneAction={phoneAction}
        to={to}
        focus={focus}
      />
      <SubagentSheet agent={agent} />
    </FilesBeside>
  );
}

/**
 * At the top while the daemon has items older than the chat's first line: it reads the page before as it comes near
 * on a scroll up (a screen ahead), as chat apps do; a tap does too. Each draw looks again, so a short page goes on.
 */
export function Older({ agent }: { agent: string }) {
  const chat = useData(follow({ agent }));
  const older = useData(feeds.of({ agent }))?.older ?? "none";
  return older === "none" ? null : (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      data-older
      ref={(button) => {
        if (!button || older !== "more") return;

        const near = new IntersectionObserver(
          (seen) => {
            if (seen.some((one) => one.isIntersecting)) void chat.then((feed) => feed.back());
          },
          { rootMargin: "100% 0px 0px 0px" },
        );
        near.observe(button);
        return () => near.disconnect();
      }}
      disabled={older === "reading"}
      className="mx-auto font-mono text-xs text-muted-foreground"
      onClick={() => void chat.then((feed) => feed.back())}
    >
      {older === "reading" ? "Reading…" : "Show older"}
    </Button>
  );
}

/** Find in the chat: opens its bar, or closes it. */
function FindButton({ agent }: { agent: string }) {
  const mark = useResource(marks);
  const toggle = useRun(toggleFind);
  return (
    <Tip label="Find in chat" keys="find">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="Find in chat"
        onClick={() => {
          mark.clear(agent);
          toggle.run({ input: { agent } });
        }}
      >
        <Search className="size-4" />
      </Button>
    </Tip>
  );
}

/** The chat's find bar while open: what to look for, which match of how many, the one before or after, close. */
export function FindBar({ agent }: { agent: string }) {
  const found = useData(finds.of({ agent }));
  const chat = useData(follow({ agent }));
  const mark = useResource(marks);
  const toggle = useRun(toggleFind);
  const search = useRun(find);
  const move = useRun(step);
  if (!found) return null;

  const count =
    found.state === "searching"
      ? "…"
      : found.state === "failed"
        ? found.error
        : found.hits.length
          ? `${found.at + 1}/${found.hits.length}`
          : found.state === "done"
            ? "No match"
            : "";
  return (
    <form
      data-find
      className="mx-auto flex w-full max-w-[30rem] items-center gap-1 border-b px-6 py-1.5 max-sm:px-4 md:max-w-3xl"
      onSubmit={(event) => {
        event.preventDefault();
        const value = new FormData(event.currentTarget).get("query");
        const query = typeof value === "string" ? value.trim() : "";
        if (!query) return;
        void search
          .runAsync({ input: { agent, query } })
          .then((answer) => mark.go(chat, answer, query, agent));
      }}
    >
      <input
        name="query"
        aria-label="Find"
        placeholder="Find in chat"
        defaultValue={found.query}
        autoFocus
        className="min-w-0 flex-1 bg-transparent py-1 text-sm outline-none"
      />
      <span data-count className="font-mono text-xs text-muted-foreground">
        {count}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Older match"
        disabled={found.hits.length < 2}
        onClick={() =>
          void move
            .runAsync({ input: { agent, by: -1 } })
            .then((answer) => mark.go(chat, answer, found.query, agent))
        }
      >
        <ChevronUp className="size-4" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Newer match"
        disabled={found.hits.length < 2}
        onClick={() =>
          void move
            .runAsync({ input: { agent, by: 1 } })
            .then((answer) => mark.go(chat, answer, found.query, agent))
        }
      >
        <ChevronDown className="size-4" />
      </Button>
      <Tip label="Close find" keys="close">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Close find"
          onClick={() => {
            mark.clear(agent);
            toggle.run({ input: { agent } });
          }}
        >
          <X className="size-4" />
        </Button>
      </Tip>
    </form>
  );
}

/** Away at a find's match: back to the newest items, and what came meanwhile. */
export function Newest({ agent, away }: { agent: string; away: boolean }) {
  const chat = useData(follow({ agent }));
  const mark = useResource(marks);
  return away ? (
    <Button
      type="button"
      variant="plain"
      size="sm"
      data-newest
      className="mx-auto text-xs"
      onClick={() => {
        mark.clear(agent);
        void chat.then((feed) => feed.open());
      }}
    >
      Back to newest
    </Button>
  ) : null;
}

/** The items that are one line of type: a step. */
const steps = new Set<Line["item"]["type"]>(["tool_call", "reasoning"]);

/**
 * Give the newest messages the first paint. The reversed scroller grows upward, so prepending
 * history leaves those keyed rows in place. Defer only the initial mount, never a change of ids.
 * Find and jumps need all the rows immediately, as does the observer that requests an older page.
 */
function ChatRows({ agent, away }: { agent: string; away: boolean }) {
  const finding = Boolean(useData(finds.of({ agent })));
  const ready = usePainted();
  const runs = useData(chatRuns({ agent }));
  const all = ready || finding || away || runs.length <= 24;

  // Each row waits in its own Suspense: a wait in one never hides another (Preact has no deferred render that keeps
  // them). All rows are one list, so a row keeps its line, and an open run stays open, as new lines come under it.
  return (
    <>
      {all ? (
        <Suspense fallback={null}>
          <Older agent={agent} />
        </Suspense>
      ) : null}
      {(all ? runs : runs.slice(-16)).map((run) => (
        <Suspense key={run.key} fallback={null}>
          <Day label={run.day} />
          {"rows" in run ? <Quiet agent={agent} run={run} /> : <Run agent={agent} run={run} />}
        </Suspense>
      ))}
    </>
  );
}

function Day({ label }: { label?: string }) {
  return label ? (
    <div data-chat-day className="text-center text-xs text-muted-foreground">
      {label}
    </div>
  ) : null;
}

function Run({ agent, run }: { agent: string; run: ChatRun }) {
  return run.key.startsWith("~") ? (
    <Steps agent={agent} ids={run.ids} />
  ) : (
    <Row agent={agent} id={run.ids} />
  );
}

function Quiet({ agent, run }: { agent: string; run: QuietRun }) {
  const reader = useData(reading({ agent }));
  const inside = reader.reading(run.first, run.last);
  const id = run.key;
  const open = !!useData(openedQuiet.of({ agent, id }));
  const fold = useRun(foldQuiet);

  return (
    <details
      data-quiet={run.first}
      open={open || inside}
      className="group/quiet"
      onToggle={(event) => {
        const expanded = event.currentTarget.open;
        if (expanded !== open) fold.run({ input: { agent, id, open: expanded } });
      }}
    >
      <summary className="work-row flex cursor-pointer list-none items-center gap-2 text-xs text-muted-foreground tabular-nums focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3.5 shrink-0 transition-transform group-open/quiet:rotate-90" />
        <span className="min-w-0 truncate">{run.label}</span>
      </summary>
      {open || inside ? (
        <div className="mt-2 flex flex-col gap-3 max-sm:gap-2.5">
          {run.rows.map((row, index) => (
            <Suspense key={row.key} fallback={null}>
              {index ? <Day label={row.day} /> : null}
              <Run agent={agent} run={row} />
            </Suspense>
          ))}
        </div>
      ) : null}
    </details>
  );
}

/**
 * The skip clips a line at its box, and a list's dot or number hangs left of its text: a reply's box takes the column's
 * empty gutter too, so the mark shows whole and the text stays where it was.
 */
const gutter =
  "data-[item^=assistant]:-ml-3 data-[item^=assistant]:pl-3 sm:data-[item^=assistant]:-ml-6 sm:data-[item^=assistant]:pl-6";

/**
 * One line; it draws again only when its own item changes. Off screen, the browser skips it; a line with a menu open
 * (rewind, fork) is drawn whole, since the skip's containment would paint the next line over the menu.
 */
export const Row = memo(function Row({ agent, id }: { agent: string; id: string }) {
  const view = useData(shown({ agent, id }));
  switch (view.kind) {
    case "gone":
      return null;
    case "plain":
      // off screen, a step's line is held at its one line of type (1rem), a call that launched a sub-agent at that line
      // and its shut card (3.5rem), a message at about three lines
      return (
        <div
          data-at={id}
          data-item={view.line.item.type}
          className={`${gutter} ${steps.has(view.line.item.type) && !(view.line.item.type === "tool_call" && peerCalls.has(view.line.item.name)) ? "[contain-intrinsic-size:auto_1rem] has-[[data-subagent]]:[contain-intrinsic-size:auto_3.5rem]" : "[contain-intrinsic-size:auto_3rem]"} [content-visibility:auto] has-[details[open]]:[content-visibility:visible] has-[[data-you]]:[content-visibility:visible]`}
        >
          {/* a link in it opens in this agent's workspace, a sub-agent's over this chat (links.tsx) */}
          <LinkFrom value={agent}>
            <ReportTime value={view.line.time}>
              <Plain line={view.line} />
            </ReportTime>
          </LinkFrom>
        </div>
      );
    case "plugin":
      return (
        <div
          data-at={id}
          data-item={view.line.item.type}
          className={`${gutter} group flex flex-col gap-2 [contain-intrinsic-size:auto_6rem] [content-visibility:auto] has-[details[open]]:[content-visibility:visible]`}
        >
          <LinkFrom value={agent}>
            <ReportTime value={view.line.time}>
              {view.blocks.map((block) => (
                <PluginBlock key={block.key} agent={agent} line={view.line} block={block} />
              ))}
            </ReportTime>
          </LinkFrom>
          <ReplyActions line={view.line} />
        </div>
      );
  }
});

/**
 * A run of the agent's steps as one line, from its first step on: how many, which tools; a tap opens each. A step that
 * joins it changes only its words, on one line that never wraps, so nothing moves and an open run stays open. Closed,
 * the browser lays out none.
 */
export const Steps = memo(function Steps({ agent, ids }: { agent: string; ids: string }) {
  const said = useData(stepsOf({ agent, ids }));
  return (
    <details
      data-steps
      className="group [contain-intrinsic-size:auto_1rem] [content-visibility:auto]"
    >
      <summary className="work-row focus-visible:outline-2 focus-visible:outline-ring flex cursor-pointer list-none items-center gap-2 font-mono text-xs text-muted-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3.5 shrink-0 transition-transform group-open:rotate-90" />
        <span className="min-w-0 truncate">{said}</span>
      </summary>
      <div className="mt-2 flex flex-col gap-3 border-l pl-3">
        {ids.split(",").map((id) => (
          <Row key={id} agent={agent} id={id} />
        ))}
      </div>
    </details>
  );
});

/** A message from the human (outgoing.tsx): the same look as one still on its way, which it takes the place of. */
function You({ line }: { line: Line }) {
  const item = line.item;
  return item.type === "user_message" ? (
    <Mine agent={line.agent} item={item} time={line.time} />
  ) : null;
}

/** A sender by its name; one Paseo named only by its id, by what the tab knows of it, here or on a linked server. */
function From({ name }: { name: string }) {
  const { idOf, of } = useResource(peerNames);
  const id = idOf(name);

  const here = useData(agents, (list) => (id ? list.find((one) => one.id === id) : undefined));
  const leads = useData(bridge.live.farLeads.where({}));
  const doers = useData(bridge.live.farDoers.where({}));
  const known = here ?? [...leads, ...doers].find((one) => one.agent.id === id)?.agent;
  return <>{id ? of(id, known) : name}</>;
}

/**
 * A line another agent or the mediator sent (peer.ts), not the human: its sender and kind with its first line, shut; a
 * tap opens each note under its sender, as markdown (the human, 12-22: "keep me as 'me' only ... expand and collapse to
 * see what's actually got sent over"). On the chat's left, apart from the human's own.
 */
function Peer({ line }: { line: Line }) {
  const peer = useResource(peerOf).of(line.item);
  if (!peer) return null;

  // the kind is in words beside it; the icon only helps the eye
  const Icon = peer.from === "Mailbox" ? Mail : peer.kind === "coordination" ? Network : Bot;
  const first = peer.notes.find((note) => note.text.trim() !== "");
  return (
    <details
      data-peer={peer.kind}
      className="group/peer mr-auto w-full max-w-[85%] rounded-lg border bg-muted/40 text-sm"
    >
      <summary className="flex min-h-9 min-w-0 cursor-pointer items-center gap-2 px-3 select-none focus-visible:outline-2 focus-visible:outline-ring">
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        {/* a long name is cut at the box; open, it shows whole */}
        <span
          data-peer-from
          className="min-w-0 truncate font-medium group-open/peer:wrap-anywhere group-open/peer:whitespace-normal"
        >
          <From name={peer.from} />
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">{peer.kind}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground group-open/peer:hidden">
          {first ? topOf(first.text).text.trim().split("\n")[0] : ""}
        </span>
        <ChatTime time={line.time} />
      </summary>
      <div className="flex flex-col gap-3 border-t px-3 py-2 wrap-anywhere [&_table]:block [&_table]:overflow-x-auto [&_table]:wrap-normal">
        {peer.notes.map((note, at) => (
          <section key={at} className="flex flex-col gap-1">
            {peer.notes.length > 1 || note.meta ? (
              <p className="text-xs text-muted-foreground">
                <span data-note-from className="font-medium text-foreground">
                  <From name={note.from} />
                </span>
                {note.meta ? " · " + note.meta : ""}
              </p>
            ) : null}
            <Markdown>{topOf(note.text).text}</Markdown>
          </section>
        ))}
      </div>
    </details>
  );
}

/** The feed settles a reply at the next item or the end of the turn. A fork id is optional. */
function ReplyActions({ line }: { line: Line }) {
  /** Keep the controls laid out but out of sight and out of the tab order while the reply grows. */
  const writing = useCallback((box: HTMLDivElement | null) => {
    if (box) box.style.visibility = "hidden";
  }, []);

  /** Only a mounted row that was hidden can fade in. History and a return by scroll show it at once. */
  const finished = useCallback((box: HTMLDivElement | null) => {
    if (!box?.style.visibility) return;
    box.style.removeProperty("visibility");
    if (document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const scroller = box.closest("[data-scroller]");
    if (!scroller) return;
    const view = scroller.getBoundingClientRect();
    const row = box.getBoundingClientRect();
    if (row.bottom > view.top && row.top < view.bottom) {
      box.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: "ease-out" });
    }
  }, []);

  const item = line.item;
  return item.type === "assistant_message" ? (
    <div
      ref={line.phase === "streaming" ? writing : finished}
      className="flex min-h-6 items-center max-sm:min-h-9 pointer-coarse:min-h-9 [&>[data-chat-time]]:-ml-1"
    >
      <ChatTime time={line.time} />
      {item.text ? (
        <CopyButton
          label="Copy reply"
          text={() => item.text}
          className="min-w-6 cursor-pointer justify-center px-1 focus-visible:-outline-offset-2 max-sm:h-9 max-sm:min-w-9 pointer-coarse:h-9 pointer-coarse:min-w-9"
        />
      ) : null}
      {item.messageId ? <Fork agent={line.agent} message={item.messageId} /> : null}
    </div>
  ) : null;
}

/** A `ui` or `app` block: the Generative UI plugin draws it, when it runs in this tab. */
const generative = /^```(?:ui|app)[ \t]*$/m;

/**
 * A `ui` block with no plugin to draw it. When the daemon has the plugin, one tap lets it run in this browser (each
 * browser says yes once, as in Settings); else Settings says why.
 */
function GenuiOff() {
  const starting = useData(startingPlugins);
  const active = useData(running, (all) => Boolean(all.genui));
  const offered = useData(installed, (all) => all.some((one) => one.id === "genui" && one.client));
  const failed = useData(failures, (all) => all.genui);
  const allow = useRun(approve);

  // A literal example or an unsupported fence can still be plain Markdown with the plugin running.
  if (active || (starting && !failed)) return null;

  return offered ? (
    <div
      data-genui-off
      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"
    >
      <span>
        The Generative UI plugin draws the <code>ui</code> blocks here, once this browser lets it
        run.
      </span>
      <Button
        size="sm"
        className="max-sm:h-9"
        disabled={allow.isPending}
        onClick={() => allow.run({ input: "genui" })}
      >
        Turn on
      </Button>
      {failed ? (
        <span role="alert" className="text-destructive">
          {failed}
        </span>
      ) : null}
    </div>
  ) : (
    <p data-genui-off className="text-xs text-muted-foreground">
      The Generative UI plugin draws the <code>ui</code> blocks here.{" "}
      <Link to="/settings" className="underline underline-offset-2 hover:text-foreground">
        Turn it on in Settings
      </Link>
    </p>
  );
}

/** The agent's reply; under it, fork the chat from here. A Generative UI block with no plugin to draw it says why. */
function Reply({ line }: { line: Line }) {
  const item = line.item;
  return item.type === "assistant_message" ? (
    <div className="group flex flex-col gap-1 wrap-anywhere [&_table]:block [&_table]:overflow-x-auto [&_table]:wrap-normal">
      <Markdown>{item.text}</Markdown>
      {generative.test(item.text) ? <GenuiOff /> : null}
      <ReplyActions line={line} />
    </div>
  ) : null;
}

/**
 * Text an agent wrote outside its chat (a pin's card), drawn as its reply is: the same markdown, the same plugin blocks,
 * the same links; with nothing to do under it, as no line of the chat has it. `id` names it, so a block keeps its own
 * answer; a new text takes a new id.
 */
export const CardText = memo(function CardText(props: {
  agent: string;
  id: string;
  time: string;
  text: string;
}) {
  const { agent, id, time, text } = props;
  const view = useData(cardShown({ agent, id, time, text }));

  const plain = (
    <div className="flex flex-col gap-1 wrap-anywhere [&_table]:block [&_table]:overflow-x-auto [&_table]:wrap-normal">
      <Markdown>{text}</Markdown>
      {generative.test(text) ? <GenuiOff /> : null}
    </div>
  );
  return (
    <LinkFrom value={agent}>
      {view.kind === "plugin"
        ? view.blocks.map((block) => (
            <PluginBlock
              key={block.key}
              agent={agent}
              line={view.line}
              block={block}
              plain={plain}
            />
          ))
        : plain}
    </LinkFrom>
  );
});

/** The agent's thinking, folded. */
function Thinking({ line }: { line: Line }) {
  const item = line.item;
  return item.type === "reasoning" ? (
    <details className="text-xs text-muted-foreground">
      <summary className="work-row focus-visible:outline-2 focus-visible:outline-ring cursor-pointer select-none">
        Thinking
      </summary>
      <p className="mt-1 whitespace-pre-wrap">{item.text}</p>
    </details>
  ) : null;
}

/** An error the agent hit. */
function Failure({ line }: { line: Line }) {
  const item = line.item;
  return item.type === "error" ? (
    <p className="flex items-center gap-2 text-sm text-destructive">
      <CircleAlert className="size-4 shrink-0" />
      {item.message}
    </p>
  ) : null;
}

/** A plugin item no plugin draws here: its kind, in small type. */
function Note({ line }: { line: Line }) {
  return <p className="text-xs text-muted-foreground">{line.item.type}</p>;
}

/** Mission's own look for each item type; the type checker asks for one for each type Paseo has. */
const looks: Record<Line["item"]["type"], ComponentType<{ line: Line }>> = {
  user_message: You,
  assistant_message: Reply,
  reasoning: Thinking,
  tool_call: Tool,
  todo: Todo,
  error: Failure,
  notification: Notice,
  compaction: Compaction,
  plugin: Note,
  provider_switch: Switch,
};

/** A line in Mission's own look. */
function Plain({ line }: { line: Line }) {
  const peers = useResource(peerOf);
  // another agent's words, or the mediator's, look as their sender's, not the human's or a tool's
  const Look = peers.of(line.item) ? Peer : looks[line.item.type];
  return <Look line={line} />;
}

/** A plugin item, drawn by the renderer that names its kind and version and takes its data; else the line itself. */
function PluginBlock({
  agent,
  line,
  block,
  plain,
}: {
  agent: string;
  line: Line;
  block: Block;
  /** what shows when no renderer takes it; none: the line in Mission's own look */
  plain?: ReactNode;
}) {
  const all = useData(running);
  const found = Object.values(all)
    .flatMap((one) => one.items.map((item) => ({ one, item })))
    .find(
      (each): each is { one: Running; item: Of<"renderer"> } =>
        each.item.slot === "renderer" &&
        each.item.kind === block.kind &&
        each.item.version === block.version &&
        each.item.schema.safeParse(block.data).success,
    );
  if (!found) return plain ?? <Plain line={line} />;
  const { one, item } = found;
  // the plugin's own Frame, loaded with it: the block draws at once, never blank behind a Suspense
  const rendered = (
    <one.Frame installation={one.installation}>
      {(host) => (
        <item.Component
          {...host}
          agentId={agent}
          item={{ type: "plugin", kind: block.kind, version: block.version, data: block.data }}
          timestamp={new Date(line.time)}
        />
      )}
    </one.Frame>
  );

  return block.kind === "genui-block" ? <div data-genui>{rendered}</div> : rendered;
}
