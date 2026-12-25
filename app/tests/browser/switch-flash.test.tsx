import { act } from "react";
import { expect, onTestFinished, test } from "vite-plus/test";
import { commands, page as browser, userEvent } from "vite-plus/test/browser/context";

import type { Daemon } from "@/paseo/daemon";

import { genuis } from "./genui/bundles";
import { leg, memoryStore, mission, openMission } from "./mission-screen";

// Switching missions shows no flash (the human, 12-16: "switching between mission might show a flash on item, maybe
// that is due to the late rendering of the genui"). Mission a's lead has a chat with rich words and a ui block the
// Generative UI plugin draws; b's lead has its own. The app's crossfade runs (a view transition, src/style.css), and
// the chat's and the page's reads take as long as over a real link. After a first visit to each, each frame of a
// switch is read once it is painted: a line of the chat, a section of the brief, a row of the menu or a part of the
// panes drawn, then gone, blank, another height or a fallback (the ui block as raw code, the spinner) before the
// screen settles on the other mission is a flash. Each read lands after a frame's paint (a task queued from it), so
// the read itself forces no layout the frame did not do.

const fence = "```";

const daemon: Daemon = {
  // the newest release: what each server comes to run
  catalog: async () => genuis.slice(-1).map((genui) => ({ id: "genui", ...genui })),
  plugins: async () => [
    { id: "genui", name: "Generative UI", path: "/p/genui", enabled: true, status: "running" },
  ],
  invoke: async () => undefined,
  subscribe: () => () => {
    throw new Error("no subscriptions in this test");
  },
  api: () =>
    JSON.parse(JSON.stringify({ workspaces: {}, agents: {}, projects: {}, terminals: {} })),
};

/** A timeline's items, numbered from 1. */
const entries = (items: object[]) =>
  items.map((item, at) => ({ seqStart: at + 1, timestamp: `2026-12-16T10:0${at}:00Z`, item }));

const you = (text: string) => ({ type: "user_message", text, messageId: `u-${text.length}` });
const said = (text: string, id: string) => ({ type: "assistant_message", text, messageId: id });

const call = (id: string) => ({
  type: "tool_call",
  callId: id,
  name: "Bash",
  status: "completed",
  detail: { type: "shell", command: `run ${id}`, output: "" },
  error: null,
});

const ui = (words: string, card: string) => [words, "", `${fence}ui`, card, fence].join("\n");

const timelines = {
  "lead-a": entries([
    you("Show me the pick"),
    said(
      ["## The plan", "", "- one", "- two", "", `${fence}ts`, "const a = 1;", fence].join("\n"),
      "m2",
    ),
    call("c3"),
    said(
      ui(
        "Here is the pick.",
        'Card("Pick one", [Button("Yes", variant: "primary"), Button("No")])',
      ),
      "m4",
    ),
    you("Yes"),
    said("Done, **thanks**.", "m6"),
  ]),
  "lead-b": entries([
    you("And b?"),
    said("## B\n\nb's words, *some* of them.", "m2"),
    said(ui("B's pick.", 'Card("Pick b", [Button("Yes", variant: "primary")])'), "m3"),
  ]),
};

/** Two frames: what a change drew is on the page. */
const frames = () =>
  new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Each node read, by a number of its own: a node taken out and another put in its place reads as a new number. */
const ids = new WeakMap<Element, number>();
const count = { next: 0 };

const idOf = (one: Element) => {
  const known = ids.get(one);
  if (known !== undefined) return known;
  count.next += 1;
  ids.set(one, count.next);
  return count.next;
};

const height = (one: Element) => Math.round(one.getBoundingClientRect().height);

/** A line, a section or a row by its name: its id, its mission, its label. */
const nameOf = (one: Element) =>
  one.getAttribute("data-at") ??
  one.getAttribute("data-mission") ??
  one.getAttribute("aria-label") ??
  (one.hasAttribute("data-steps") ? "steps" : one.tagName.toLowerCase());

/** What a line of the chat is drawn as: by the plugin (ui), as raw code, the plugin off, the spinner, not drawn. */
const drawnAs: [string, (one: Element) => boolean][] = [
  ["ui", (one) => one.querySelector("button")?.textContent?.includes("Yes") === true],
  ["raw", (one) => one.textContent?.includes('Card("Pick') === true],
  ["off", (one) => one.querySelector("[data-genui-off]") !== null],
  ["spin", (one) => one.matches("svg")],
  // skipped by content-visibility: its stand-in height, blank (a menu row's first part is the box of its cells,
  // mission-row.tsx)
  [
    "skip",
    (one) =>
      one.querySelector(":scope > *")?.checkVisibility({ contentVisibilityAuto: true }) === false,
  ],
];

/** A line of the chat: its name, height and place, and what it is drawn as. */
const lineOf = (one: Element) => {
  const marks = drawnAs.filter(([, is]) => is(one)).map(([mark]) => mark);
  const top = Math.round(one.getBoundingClientRect().top);
  return `${nameOf(one)}:${height(one)}@${top}${marks.length ? `[${marks.join(",")}]` : ""}`;
};

/** What the screen shows now, part by part: the chat's lines, the brief's sections, the menu's rows, the panes. */
const look = (element: HTMLElement) => {
  const chat = [...(element.querySelector("[data-chat-column]")?.children ?? [])].map(lineOf);
  const brief = [...element.querySelectorAll("[data-brief] > div > section[aria-label]")].map(
    (one) => `${one.getAttribute("aria-label")}:${height(one)}`,
  );
  const menu = [...element.querySelectorAll("[aria-label='Missions menu'] li[data-mission]")].map(
    (one) =>
      `${one.getAttribute("data-mission")}#${idOf(one)}:${height(one)}${one instanceof HTMLElement && one.style.position ? `(${one.style.position})` : ""}`,
  );
  const panes = [
    ...element.querySelectorAll(
      "[data-panes] header, [data-chat-pane] > *, [data-chat-pane] form, [data-brief-pane] > *, [data-brief-pane] > * > *",
    ),
  ]
    // the panes' own parts (a line's form is the chat's)
    .filter(
      (one) =>
        one instanceof HTMLElement && one.offsetHeight > 0 && !one.closest("[data-scroller]"),
    )
    .map((one) => `${one.tagName.toLowerCase()}#${idOf(one)}:${height(one)}`);
  return {
    chat: chat.join(" "),
    brief: brief.join(" "),
    menu: menu.join(" "),
    panes: panes.join(" "),
  };
};

type Look = ReturnType<typeof look>;

const parts = ["chat", "brief", "menu", "panes"] as const;

/**
 * Each painted frame from now until stopped, as it changed: at how many ms, which part, what it showed, and whether
 * the crossfade ran; and the lines, sections and rows taken out.
 */
const record = (element: HTMLElement) => {
  const start = performance.now();
  const seen: { at: number; part: (typeof parts)[number]; now: string; fading: boolean }[] = [];
  const gone: string[] = [];
  const last: Look = { chat: "", brief: "", menu: "", panes: "" };
  const state = { on: true };
  const at = () => Math.round(performance.now() - start);

  const named = "[data-at], [data-steps], li[data-mission], section[aria-label]";
  const out = (node: Node) =>
    node instanceof Element
      ? [...(node.matches(named) ? [node] : node.querySelectorAll(named))]
      : [];
  const watch = new MutationObserver((changes) =>
    changes
      .flatMap((change) => [...change.removedNodes].flatMap(out))
      .forEach((one) => gone.push(`${at()}ms ${nameOf(one)}`)),
  );
  watch.observe(element, { childList: true, subtree: true });

  const each = () => {
    if (!state.on) return;
    const now = look(element);
    const fading = document.documentElement.matches(":active-view-transition");
    for (const part of parts) {
      if (now[part] !== last[part]) seen.push({ at: at(), part, now: now[part], fading });
      last[part] = now[part];
    }
    requestAnimationFrame(() => setTimeout(each, 0));
  };
  each();
  return {
    stop: () => {
      state.on = false;
      watch.disconnect();
      return { seen, gone };
    },
  };
};

/** What a switch drew on its way, part by part, that is neither where it began nor where it settled. */
const flashes = (trip: ReturnType<ReturnType<typeof record>["stop"]>, settled: Look) =>
  parts.flatMap((part) => {
    const states = trip.seen.filter((one) => one.part === part);
    const before = states[0]?.now;
    return states
      .filter((one) => one.now !== before && one.now !== settled[part])
      .map((one) => `${one.at}ms ${part}${one.fading ? " (fading)" : ""}: ${one.now}`);
  });

test.each([
  ["desktop", 1440, 900],
  ["phone", 390, 844],
])(
  "on a %s, from one mission to another and back, no line of the chat, section of the brief or row of the menu flashes",
  async (view, width, height) => {
    await browser.viewport(width, height);
    // a line's held menu is lazy (row-menu.tsx); its landing redraws each row once (b-row-blink), not a switch's
    await import("@/board/row-menu");
    const { element, router, close } = await openMission("/m/mission/a", {
      missions: [
        mission("a", [leg("build", "now"), leg("ship", "next")]),
        mission("b", [leg("look", "now")]),
      ],
      leads: { a: "idle", b: "idle" },
      // a fresh tab's: the plugin let run, the menu open beside the chat
      store: memoryStore({
        "mission.plugins.approved": JSON.stringify(["genui"]),
        "mission.menu": "open",
      }),
      daemon,
      timelines,
      // each read takes as long as over a real link: what a switch reads again lands after its first frames
      timelineLate: 200,
      pageLate: 200,
      switchFade: true,
      fill: true,
    });
    onTestFinished(close);
    const go = (slug: string) =>
      act(async () =>
        router.navigate({ to: "/m/$project/$slug", params: { project: "mission", slug } }),
      );
    const settle = async () => {
      await expect.poll(() => look(element).chat, { timeout: 15_000 }).toContain("[ui]");
      await expect.poll(() => look(element).brief, { timeout: 15_000 }).toContain("Where it works");
      await wait(500);
      await frames();
      return look(element);
    };

    // a first visit to each: its chat and its page are read
    const a = await settle();
    await go("b");
    const b = await settle();

    // then back and forth, each frame read
    const trips = [];
    for (const [slug, to, shot] of [
      ["a", a, false],
      ["b", b, false],
      ["a", a, true],
    ] as const) {
      const trip = record(element);
      await go(slug);

      // the screen as the crossfade runs: the brief whole, or with its section yet to come
      if (shot) await browser.screenshot({ path: `../../.shots/switch-flash/${view}-fading.png` });

      await wait(800);
      const seen = trip.stop();
      trips.push({ to: slug, flashes: flashes(seen, to), seen, settled: look(element) });
    }

    await commands.writeFile(
      `.shots/switch-flash/frames-${view}.json`,
      JSON.stringify({ a, b, trips }, null, 1),
    );
    expect(
      trips.map((one) => ({ to: one.to, flashes: one.flashes, settled: one.settled })),
    ).toEqual([
      { to: "a", flashes: [], settled: a },
      { to: "b", flashes: [], settled: b },
      { to: "a", flashes: [], settled: a },
    ]);
  },
);

/** Each lead's first words: whose chat a frame shows. */
const firstWords = [
  ["a", "Show me the pick"],
  ["b", "And b?"],
] as const;

/** The chat as one frame shows it: whose lines (a's, b's, both or none), how many, and how many ui blocks the plugin drew. */
const chatNow = (element: HTMLElement) => {
  const column = element.querySelector("[data-chat-column]") ?? document.createElement("div");
  const text = column.textContent ?? "";
  // a frame with both chats' lines in it reads "a+b"
  const whose = firstWords.filter(([, words]) => text.includes(words)).map(([one]) => one);
  return {
    whose: whose.join("+") || "none",
    rows: column.querySelectorAll("[data-at], [data-steps]").length,
    ui: column.querySelectorAll("[data-genui]").length,
  };
};

type ChatFrame = ReturnType<typeof chatNow> & { at: number };

/** Each painted frame's chat until stopped, as it changed (read after the paint, as record does). */
const sample = (element: HTMLElement) => {
  const start = performance.now();
  const seen: ChatFrame[] = [];
  const state = { on: true, last: "" };
  const each = () => {
    if (!state.on) return;

    const now = { ...chatNow(element), at: Math.round(performance.now() - start) };
    const key = `${now.whose} ${now.rows} ${now.ui}`;
    if (key !== state.last) seen.push(now);
    state.last = key;

    requestAnimationFrame(() => setTimeout(each, 0));
  };

  each();
  return {
    stop: () => {
      state.on = false;
      return seen;
    },
  };
};

// The human, 12-21: "On switching mission view, the genui content, or past content might have flash". On a first
// visit to a mission (its chat never read in this tab, or forgotten after its gc time, feed.ts forget), the chat
// showed the old mission's lines, then none (a spinner) while its first page was read, then its lines, the ui blocks
// last. A switch now goes to the new chat once its first page is drawn: no frame with no lines between the two
// chats, no frame with both, no old line once the new ones show, and the ui block with the first lines. The app's
// router preloads a link pointed at: the click after a hover waits for the chat all the same.
test.each([
  ["desktop", 1440, 900, "navigate"],
  ["phone", 390, 844, "navigate"],
  ["desktop", 1440, 900, "hover, then click its row"],
] as const)(
  "on a %s (%i x %i), a first visit to a mission goes from the old chat straight to the new one's lines, its ui block with them (%s)",
  async (_view, width, height, how) => {
    await browser.viewport(width, height);
    const boxes: string[] = [];
    const { element, router, close } = await openMission("/m/mission/a", {
      missions: [
        mission("a", [leg("build", "now"), leg("ship", "next")]),
        mission("b", [leg("look", "now")]),
      ],
      leads: { a: "idle", b: "idle" },
      store: memoryStore({
        "mission.plugins.approved": JSON.stringify(["genui"]),
        "mission.menu": "open",
      }),
      daemon,
      timelines,
      // the first page of a chat takes as long as over a real link
      timelineLate: 200,
      pageLate: 200,
      switchFade: true,
      intent: true,
      fill: true,
      // whose commands the tab reads (a chat's box, read ahead as its route starts to load): a preload's mark
      calls: {
        listCommands: (args) => {
          boxes.push(JSON.stringify(args));
          throw new Error("no commands in this test");
        },
      },
    });
    onTestFinished(close);
    await expect
      .poll(() => chatNow(element), { timeout: 15_000 })
      .toMatchObject({ whose: "a", ui: 1 });
    await wait(300);
    await frames();

    const row = element.querySelector<HTMLElement>(
      "[aria-label='Missions menu'] li[data-mission='mission/b'] a",
    );
    if (how !== "navigate" && row) {
      // pointed at: the route preloads, and reads no chat
      await userEvent.hover(row);
      await wait(400);
      expect({
        preloaded: boxes.some((one) => one.includes("lead-b")),
        whose: chatNow(element).whose,
      }).toEqual({
        preloaded: true,
        whose: "a",
      });
    }

    const trip = sample(element);
    if (how !== "navigate" && row) await userEvent.click(row);
    else {
      await act(async () =>
        router.navigate({ to: "/m/$project/$slug", params: { project: "mission", slug: "b" } }),
      );
    }

    await expect
      .poll(() => chatNow(element), { timeout: 15_000 })
      .toMatchObject({ whose: "b", ui: 1 });
    await wait(500);
    const seen = trip.stop();

    // a's lines until b's show, b's with their ui block from their first frame
    const whose = seen.map((one) => one.whose).filter((one, at, all) => one !== all[at - 1]);
    expect({
      row: how === "navigate" || row !== null,
      whose,
      firstOfB: seen.find((one) => one.whose === "b"),
    }).toEqual({
      row: true,
      whose: ["a", "b"],
      firstOfB: expect.objectContaining({ ui: 1 }),
    });
  },
);

test.each(["chat", "brief", "dock"])(
  "phone menu from the %s keeps the last mission at the edge until the next one commits",
  async (start) => {
    await browser.viewport(390, 844);
    let release = () => {};
    const held = new Promise<void>((done) => {
      release = done;
    });

    const { element, router, close } = await openMission(
      start === "dock" ? "/m/mission/a#missions" : "/m/mission/a",
      {
        missions: [mission("a", [leg("build", "now")]), mission("b", [leg("look", "now")])],
        leads: { a: "idle", b: "idle" },
        timelines,
        store: memoryStore(),
        fill: true,
        switchFade: true,
        hold: { b: held },
      },
    );
    onTestFinished(close);
    onTestFinished(() => release());

    await expect.poll(() => chatNow(element).whose, { timeout: 15_000 }).toBe("a");
    const strip = element.querySelector<HTMLElement>("[data-panes] > [data-swipe]");
    const link = element.querySelector<HTMLElement>("[data-mission='mission/b'] a");
    if (!strip || !link) throw new Error("missing mission menu");

    if (start === "brief") {
      await act(async () =>
        strip.querySelector<HTMLElement>("[aria-label='Open the brief']")?.click(),
      );
      await expect
        .poll(() =>
          Math.round(strip.querySelector("[data-chat-pane]")?.getBoundingClientRect().left ?? 0),
        )
        .toBe(-334);
    }

    const open = () =>
      act(async () =>
        strip.querySelector<HTMLElement>("[aria-label='Open the missions']")?.click(),
      );
    if (start !== "dock") await open();
    const left = () => Math.round(strip.getBoundingClientRect().left);
    await expect.poll(left).toBe(334);

    await act(async () => link.click());
    await expect.poll(() => router.state.location.pathname).toBe("/m/mission/b");
    await frames();
    await Promise.all(strip.getAnimations().map((one) => one.finished));
    expect(router.state.resolvedLocation?.pathname).toBe("/m/mission/a");
    const pending = left();

    await act(async () => release());
    await expect.poll(() => chatNow(element).whose).toBe("b");
    await expect.poll(left).toBe(0);
    expect(pending).toBe(334);
    expect(getComputedStyle(strip).transitionDuration).toBe("0s");
    expect(strip.hasAttribute("data-menu")).toBe(false);
    expect(strip.querySelector("[data-chat-pane]")?.hasAttribute("data-aside")).toBe(false);

    // A second tap on B is an immediate return, with no change of chat identity.
    const column = strip.querySelector("[data-chat-column]");
    await open();
    await expect.poll(left).toBe(334);

    await act(async () =>
      element.querySelector<HTMLElement>("[data-mission='mission/b'] a")?.click(),
    );
    expect(strip.hasAttribute("data-menu")).toBe(false);
    // Reduced motion closes the drawer before the same-row navigation finishes.
    await expect.poll(() => router.state.status).toBe("idle");
    await expect.poll(left).toBe(0);
    expect(strip.querySelector("[data-chat-column]")).toBe(column);
  },
);

test("a long chat commits its newest rows first and keeps them while earlier matches become searchable", async () => {
  await browser.viewport(390, 844);
  const { element, close } = await openMission("/m/mission/a#missions", {
    missions: [mission("a", [leg("build", "now")]), mission("b", [leg("look", "now")])],
    leads: { a: "idle", b: "idle" },
    timelines: {
      "lead-a": entries([you("First mission")]),
      "lead-b": entries(Array.from({ length: 60 }, (_, i) => said("Report number " + i, "m" + i))),
    },
    calls: {
      searchAgentTimeline: () => ({ locations: [{ seq: 4, role: "assistant" }], nextCursor: null }),
    },
    fill: true,
    switchFade: true,
    store: memoryStore(),
  });
  onTestFinished(close);
  await expect.poll(() => element.querySelector("[data-mission='mission/b'] a")).toBeTruthy();
  const link = element.querySelector<HTMLElement>("[data-mission='mission/b'] a");
  if (!link) throw new Error("missing mission row");

  const rows = () => element.querySelectorAll('[data-chat-agent="lead-b"] [data-at]');
  const first: Element[] = [];
  const observer = new MutationObserver(() => {
    if (!first.length) first.push(...rows());
  });
  observer.observe(element, { childList: true, subtree: true });
  onTestFinished(() => observer.disconnect());
  link.click();
  await expect.poll(() => rows().length).toBe(60);
  expect(first.length).toBeLessThan(60);
  expect(first.at(-1)).toBe(rows()[59]);
  expect(first.at(-1)?.textContent).toContain("Report number 59");
  const scroller = first.at(-1)?.closest("[data-scroller]");
  expect(scroller?.scrollTop).toBe(0);

  const key = new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true });
  await act(async () => void window.dispatchEvent(key));
  await expect.poll(() => element.querySelector("[data-find] input")).toBeTruthy();
  const query = element.querySelector<HTMLInputElement>("[data-find] input");
  if (!query) throw new Error("missing search field");
  await userEvent.fill(query, "Report number 3");
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => {
      const range = CSS.highlights.get("find")?.values().next().value;
      return range instanceof Range ? range.toString() : undefined;
    })
    .toBe("Report number 3");
  expect(scroller?.scrollTop).toBeLessThan(0);
  expect(rows()[59]).toBe(first.at(-1));
});
