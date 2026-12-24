import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { cdp, commands, page, userEvent } from "vite-plus/test/browser/context";

import { paseo } from "@/paseo";
import { ChatBody } from "@/paseo/chat-screen";
import type { Daemon, TimelineMessage } from "@/paseo/daemon";

import { fakeLink, joined } from "./paseo-side";

import "@/style.css";

// The send bench (scripts/bench-send.ts runs it; a plain test run skips it). A chat of 400 lines on a FAKE daemon that
// answers a send after a fixed delay and streams the message's line back first, as Paseo does. On a phone-sized page
// (390 x 844), CPU slowed 4x. Per run: each key typed to its paint; the tap on Send to the message painted in the chat,
// and to the box ready for the next message; the layout shift from the first paint of the message to settled.

const on = Boolean(import.meta.env.VITE_SEND_BENCH);
const runs = Number(import.meta.env.VITE_SEND_BENCH_RUNS ?? 7);
// the browser writes inside the project only (from its root): the runner copies it to its --out
const out = ".bench/send-bench.json";
const label = String(import.meta.env.VITE_SEND_BENCH_LABEL ?? "");
// a CPU profile of each counted tap, to find where the time goes (not for the numbers: the profiler slows the page)
const profile = Boolean(import.meta.env.VITE_SEND_BENCH_PROFILE);

const daemon: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async () => undefined,
  subscribe: () => () => {
    throw new Error("no subscriptions in the bench");
  },
  api: () =>
    JSON.parse(JSON.stringify({ workspaces: {}, agents: {}, projects: {}, terminals: {} })),
};

const entry = JSON.parse(
  JSON.stringify({
    agent: {
      id: "a1",
      title: "m: mission/app",
      status: "idle",
      provider: "claude",
      workspaceId: "w1",
      cwd: "/repo",
      createdAt: "2026-12-11T10:00:00Z",
      updatedAt: "2026-12-11T12:00:00Z",
      requiresAttention: false,
      labels: {},
      pendingPermissions: [],
    },
    project: { projectName: "mission" },
  }),
);

/** A long chat: 400 items, the human's words, the agent's replies in markdown, runs of tool calls. */
const item = (at: number) => {
  switch (at % 5) {
    case 0:
      return {
        type: "user_message",
        text: `Question ${at}: can you look at the send path?`,
        messageId: `u${at}`,
      };
    case 1:
    case 2:
      return {
        type: "tool_call",
        callId: `c${at}`,
        name: "Bash",
        status: "completed",
        detail: { type: "shell", command: `rg send ${at}`, output: "src/paseo/feed.ts" },
        error: null,
      };
    default:
      return {
        type: "assistant_message",
        text: `Reply ${at}. The **send** path goes through the feed.\n\n- one step\n- two steps\n\n\`code ${at}\``,
      };
  }
};

const page400 = JSON.parse(
  JSON.stringify({
    entries: Array.from({ length: 400 }, (_, at) => ({
      seqStart: at + 1,
      timestamp: "2026-12-11T12:00:00Z",
      item: item(at + 1),
    })),
    endCursor: { epoch: "e1", seq: 400 },
    reset: false,
    hasOlder: false,
  }),
);

/** The time just after the next paint. */
const painted = () =>
  new Promise<number>((done) =>
    requestAnimationFrame(() => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => done(performance.now());
      channel.port2.postMessage(0);
    }),
  );

/** The time just after the first paint in which `ready` holds, looked at once a frame; NaN after `limit` ms. */
const when = (ready: () => boolean, limit = 8000) =>
  new Promise<number>((done) => {
    const start = performance.now();
    const look = () => {
      if (ready()) {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => done(performance.now());
        channel.port2.postMessage(0);
        return;
      }
      if (performance.now() - start > limit) return done(Number.NaN);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });

const median = (values: number[]) => {
  const sorted = values.filter((one) => !Number.isNaN(one)).sort((a, b) => a - b);
  if (!sorted.length) return Number.NaN;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
};

/** A fake daemon with the long chat: a send waits `delay`, then streams the message's line, then answers. */
function fakeDaemon(delay: number) {
  const listeners = new Set<(message: TimelineMessage) => void>();
  const state = { seq: 400, done: 0 };
  const line = (agent: string, text: string, id?: string): TimelineMessage =>
    JSON.parse(
      JSON.stringify({
        type: "agent_stream",
        payload: {
          agentId: agent,
          event: {
            type: "timeline",
            provider: "claude",
            item: { type: "user_message", text, messageId: id ?? `daemon-${state.seq}` },
          },
          timestamp: "2026-12-11T12:30:00Z",
          seq: state.seq,
          epoch: "e1",
        },
      }),
    );
  const fake = fakeLink([entry], false, {
    timeline: async () => page400,
    follow: (_agent, listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    send: async (agent: string, text: string, _server?: string, id?: string) => {
      await new Promise((done) => setTimeout(done, delay));

      state.seq += 1;
      const message = line(agent, text, id);
      listeners.forEach((listener) => listener(message));
      state.done += 1;
    },
  });
  return { fake, state };
}

/** The chat on a phone-sized host, its 400 lines drawn. */
async function mount(delay: number) {
  const { fake, state } = fakeDaemon(delay);
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });
  const host = document.createElement("div");
  host.style.cssText = "display:flex;flex-direction:column;height:844px;width:390px";
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <ChatBody agent="a1" />
      </ScopeProvider>,
    ),
  );

  const drawn = (id: string) => () => host.querySelector(`[data-at="${id}"]`);
  await expect.poll(drawn("400"), { timeout: 20_000 }).not.toBeNull();
  await expect.poll(drawn("1"), { timeout: 20_000 }).not.toBeNull();
  await new Promise((done) => setTimeout(done, 500));

  const field = host.querySelector("textarea");
  const send = host.querySelector<HTMLButtonElement>('[data-composer] button[aria-label="Send"]');
  if (!field || !send) throw new Error("no composer");
  const close = async () => {
    await act(async () => root.unmount());
    host.remove();
    await live.close();
  };
  return { host, field, send, state, close };
}

type Session = ReturnType<typeof cdp>;

/** The browser's own counters (ms of layout, style, script): what a step spent, by kind. */
async function metrics(session: Session) {
  const read: { metrics: { name: string; value: number }[] } =
    await session.send("Performance.getMetrics");
  const of = (name: string) => read.metrics.find((one) => one.name === name)?.value ?? 0;
  return {
    layout: of("LayoutDuration") * 1000,
    style: of("RecalcStyleDuration") * 1000,
    script: of("ScriptDuration") * 1000,
    task: of("TaskDuration") * 1000,
    layouts: of("LayoutCount"),
  };
}

type Metrics = Awaited<ReturnType<typeof metrics>>;

const spent = (a: Metrics, b: Metrics) => ({
  layoutMs: b.layout - a.layout,
  styleMs: b.style - a.style,
  scriptMs: b.script - a.script,
  taskMs: b.task - a.task,
  layouts: b.layouts - a.layouts,
});

/** c) Each key typed, one at a time as a quick typist (about 150 words a minute), to its paint. */
async function typeKeys(session: Session, field: HTMLTextAreaElement, text: string) {
  await userEvent.click(field);
  const keys: number[] = [];
  const start = await metrics(session);
  const key = (event: KeyboardEvent) => {
    const at = event.timeStamp;
    void painted().then((now) => keys.push(now - at));
  };

  document.addEventListener("keydown", key, { capture: true });
  for (const one of text) {
    await userEvent.keyboard(one === " " ? "{Space}" : one);
    await new Promise((done) => setTimeout(done, 80));
  }
  await new Promise((done) => setTimeout(done, 300));
  document.removeEventListener("keydown", key, { capture: true });

  const typing = spent(start, await metrics(session));
  return {
    keyMedianMs: median(keys),
    keyWorstMs: Math.max(...keys),
    keys: keys.length,
    typingLayoutMs: typing.layoutMs / keys.length,
    typingStyleMs: typing.styleMs / keys.length,
    typingScriptMs: typing.scriptMs / keys.length,
  };
}

/** The layout shifts the browser sees from now on: their sum since a time. */
function shiftsFrom() {
  const shifts: { at: number; value: number }[] = [];
  const watch = new PerformanceObserver((list) => {
    for (const one of list.getEntries()) {
      shifts.push({ at: one.startTime, value: Reflect.get(one, "value") });
    }
  });
  watch.observe({ type: "layout-shift" });
  return {
    since: (from: number) =>
      shifts.filter((one) => one.at >= from).reduce((sum, one) => sum + one.value, 0),
    stop: () => watch.disconnect(),
  };
}

/** A CPU profile of the tap, when asked for: where the time goes (the profiler slows the page). */
async function profiled(session: Session, name: string, work: () => Promise<void>) {
  if (!profile) return work();

  await session.send("Profiler.enable");
  await session.send("Profiler.setSamplingInterval", { interval: 200 });
  await session.send("Profiler.start");
  await work();
  const taken = await session.send("Profiler.stop");
  await commands.writeFile(`.bench/send-profile-${name}.cpuprofile`, JSON.stringify(taken.profile));
}

/** a, b, d) The tap on Send: to the message in the chat, to the box ready, the shift after the message shows. */
async function tapSend(
  session: Session,
  chat: Awaited<ReturnType<typeof mount>>,
  text: string,
  name: string,
) {
  const { host, field, send, state } = chat;
  const shifts = shiftsFrom();
  const tap = { at: 0 };
  document.addEventListener(
    "pointerdown",
    (event) => {
      tap.at = event.timeStamp;
    },
    { capture: true, once: true },
  );
  const mine = () =>
    [...host.querySelectorAll<HTMLElement>("[data-chat-column] [data-said]")].filter(
      (one) => one.textContent === text && one.checkVisibility(),
    );
  const top = () => mine()[0]?.getBoundingClientRect().top ?? Number.NaN;
  const seen = { shown: 0, ready: 0, focus: false, first: 0, last: 0, copies: 0 };
  const start = await metrics(session);

  await profiled(session, name, async () => {
    const shown = when(() => mine().length > 0);
    const ready = when(() => field.value === "" && !send.disabled && tap.at > 0);
    await userEvent.click(send);
    [seen.shown, seen.ready] = await Promise.all([shown, ready]);
    seen.focus = document.activeElement === field;
    seen.first = top();

    await expect.poll(() => state.done, { timeout: 10_000 }).toBe(1);
    await new Promise((done) => setTimeout(done, 600));
    await painted();
    seen.last = top();
    seen.copies = mine().length;
  });

  const sending = spent(start, await metrics(session));
  shifts.stop();
  return {
    tapToChatMs: seen.shown - tap.at,
    tapToReadyMs: seen.ready - tap.at,
    shiftAfterShown: shifts.since(seen.shown),
    shiftAfterTap: shifts.since(tap.at),
    movedPx: Math.abs(seen.last - seen.first),
    focusKept: seen.focus ? 1 : 0,
    copies: seen.copies,
    sendLayoutMs: sending.layoutMs,
    sendStyleMs: sending.styleMs,
    sendScriptMs: sending.scriptMs,
    sendTaskMs: sending.taskMs,
    sendLayouts: sending.layouts,
  };
}

async function once(delay: number, run: number) {
  const chat = await mount(delay);
  const session = cdp();
  await session.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await session.send("Performance.enable");
  try {
    const text = `bench ${delay} ${run} quick brown fox`;
    const typed = await typeKeys(session, chat.field, text);
    const sent = await tapSend(session, chat, text, `${delay}-${run}`);
    return { ...sent, ...typed };
  } finally {
    await session.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await chat.close();
  }
}

test.runIf(on)(
  "send bench: tap to the message in the chat, to the box ready, keys, layout shift",
  async () => {
    await page.viewport(390, 844);

    const all: Record<string, Awaited<ReturnType<typeof once>>[]> = {};
    for (const delay of [50, 800]) {
      // one run first, not counted: the lazy modules load
      await once(delay, 0);
      const list = [];
      for (let run = 1; run <= runs; run++) list.push(await once(delay, run));
      all[delay] = list;
    }

    const medians = Object.fromEntries(
      Object.entries(all).map(([delay, list]) => [
        delay,
        Object.fromEntries(
          Object.keys(list[0] ?? {}).map((name) => [
            name,
            median(list.map((one) => Number(Reflect.get(one, name)))),
          ]),
        ),
      ]),
    );
    const report = {
      label,
      at: new Date().toISOString(),
      runs,
      cpu: 4,
      viewport: [390, 844],
      medians,
      all,
    };
    await commands.writeFile(out, JSON.stringify(report, null, 2));
  },
  900_000,
);
