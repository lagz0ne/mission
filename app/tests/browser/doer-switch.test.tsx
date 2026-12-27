import { expect, onTestFinished, test } from "vite-plus/test";
import { cdp, page as browser, userEvent } from "vite-plus/test/browser";
import type {} from "vite-plus/test/browser-playwright";

import { click, leg, memoryStore, mission, openMission, type DoerGiven } from "./mission-screen";

// doer-controls B (the lead, 12-22, as the human approved the mockup): a Doer block in the brief, under the blockers,
// with the doer's state, now leg, newest line and time. doer-in-place (the human, 12-24: "It'll replace the current
// chat, and have a way to go back"): wide, the doer's row opens its chat in the main place, over the lead's (covered,
// inert), beside the brief, with its own box ("Message the doer, ..."); the lead's asks stay in sight, with the working
// line's room under them, and the agents at work stay over its box with the lead first, the way back. Each chat keeps
// its draft there and back, and the lead's chat its scroll (it stays drawn under the doer's); the doer's scroll starts
// at its newest again (a known limit). A doer that ends there goes back to Lead. A phone: full screen with "‹ Lead".

const said = "Said at some length to fill the chat, and then some more of it. ";

const chatOf = (who: string) =>
  Array.from({ length: 12 }, (_, at) => ({
    seqStart: at + 1,
    timestamp: `2026-12-21T10:${String(at).padStart(2, "0")}:00Z`,
    item: { type: "assistant_message", text: `${who} line ${at + 1}. ${said}` },
  }));

const legs = [
  leg("plan", "done"),
  leg("build", "now", "Build the text. Check: bun test."),
  leg("logo", "ask", "Which logo?"),
];

const open = (
  doer?: DoerGiven,
  answerRefuses?: string,
  timelineFails?: string[],
  doerChat: readonly object[] = chatOf("Doer"),
) =>
  openMission("/m/mission/pair", {
    missions: [
      {
        ...mission("pair", legs),
        open: [
          { stream: "build.1", leg: "build", by: "paseo-doer-pa", at: "2026-12-22T10:00:00Z" },
        ],
      },
    ],
    leads: { pair: "idle" },
    ...(doer ? { doers: { pair: doer } } : {}),
    timelines: { "lead-pair": chatOf("Lead"), ...(doer ? { "doer-pair": doerChat } : {}) },
    store: memoryStore(),
    fill: true,
    ...(answerRefuses ? { answerRefuses } : {}),
    ...(timelineFails ? { timelineFails } : {}),
  });

const sleepFor = (ms: number) => new Promise((done) => setTimeout(done, ms));

const block = (element: HTMLElement) => element.querySelector<HTMLElement>("[data-doer-block]");

const main = (element: HTMLElement) => element.querySelector<HTMLElement>("[data-doer-main]");

/** The doer's row over the lead's box, which opens its chat. */
const row = (element: HTMLElement) =>
  element.querySelector<HTMLElement>('[data-lead-chat] [data-work-row="doer"]');

/** The lead first on the strip over the doer's box: the way back. */
const toLead = (element: HTMLElement) =>
  main(element)?.querySelector<HTMLElement>('[data-work-row="lead"]') ?? null;

const leadBox = (element: HTMLElement) =>
  element.querySelector<HTMLTextAreaElement>("[data-lead-chat] [data-composer] textarea");

const mainBox = (element: HTMLElement) =>
  main(element)?.querySelector<HTMLTextAreaElement>("[data-composer] textarea") ?? null;

test("the brief has a Doer block under the blockers: state, now leg, newest line, time, and no switch", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open({ status: "running" });
  onTestFinished(close);

  await expect
    .poll(() => block(element)?.textContent ?? "", { timeout: 10_000 })
    .toContain("Doer line 12.");
  const words = block(element)?.textContent ?? "";
  expect(words).toContain("build");
  expect(words).toContain("at work");
  // under the blockers, over the road
  const sections = [...element.querySelectorAll("[data-brief] section[aria-label]")].map((one) =>
    one.getAttribute("aria-label"),
  );
  expect(sections.indexOf("Doer")).toBe(sections.indexOf("Blockers") + 1);
  expect(element.querySelector("[data-doer-switch]")).toBeNull();
});

test("the doer's row puts its chat in the main place: the lead's is covered and inert, its box has the keys", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open({ status: "running" });
  onTestFinished(close);

  await expect.poll(() => row(element), { timeout: 10_000 }).not.toBeNull();
  await click(row(element));
  await expect
    .poll(() => main(element)?.textContent ?? "", { timeout: 10_000 })
    .toContain("Doer line 12.");
  // drawn once, in the lead's place: nothing opens in the brief, which stays beside it
  expect(element.querySelector("[data-brief-pane] [data-chat-agent]")).toBeNull();
  expect(element.querySelector("[data-brief-pane]")?.checkVisibility()).toBe(true);
  // the lead's chat under it takes no keys and is not read
  expect(element.querySelector("[data-lead-chat]")?.hasAttribute("inert")).toBe(true);
  leadBox(element)?.focus();
  expect(document.activeElement).not.toBe(leadBox(element));
  // the box says who gets the words, and has the keys
  expect(mainBox(element)?.placeholder).toBe("Message the doer, @files, /commands");
  await expect.poll(() => document.activeElement).toBe(mainBox(element));
});

test("in the main place the lead's asks stay in sight, with the working line's room under them", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open({ status: "running" });
  onTestFinished(close);

  await expect.poll(() => row(element), { timeout: 10_000 }).not.toBeNull();
  await click(row(element));
  const over = () => main(element)?.querySelector<HTMLElement>("[data-over-box]") ?? null;
  await expect.poll(over, { timeout: 10_000 }).not.toBeNull();
  expect(over()?.querySelector("[data-ask-bar]")?.textContent).toContain("logo");
  expect(getComputedStyle(over() ?? document.body).paddingBottom).toBe("0px");
});

test("the lead on the strip over the doer's box goes back; the head has no back button; the keys go to the lead's box", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open({ status: "running" });
  onTestFinished(close);

  await expect.poll(() => row(element), { timeout: 10_000 }).not.toBeNull();
  await click(row(element));
  await expect.poll(() => main(element), { timeout: 10_000 }).not.toBeNull();
  // the head says who and how, with no back button: the strip is the way back (the human, 12-24)
  expect(main(element)?.querySelector("[data-back-lead]")).toBeNull();
  expect(main(element)?.querySelector("header")?.textContent).toBe("Doer · at work");
  expect(toLead(element)?.textContent).toBe("Lead");
  await click(toLead(element));
  await expect.poll(() => main(element)).toBeNull();
  expect(element.querySelector("[data-lead-chat]")?.hasAttribute("inert")).toBe(false);
  await expect.poll(() => document.activeElement).toBe(leadBox(element));
  // over the lead's own box the strip has no lead
  expect(element.querySelector('[data-work-row="lead"]')).toBeNull();
});

test("the lead's chat keeps its scroll under the doer's, there and back", async () => {
  // short: the lead's lines overflow its view
  await browser.viewport(1440, 420);
  const { element, close } = await open({ status: "idle" });
  onTestFinished(close);

  const scroller = () => element.querySelector<HTMLElement>("[data-lead-chat] [data-scroller]");
  await expect
    .poll(() => (scroller()?.scrollHeight ?? 0) > (scroller()?.clientHeight ?? 0), {
      timeout: 10_000,
    })
    .toBe(true);
  // reversed: up is negative
  scroller()?.scrollTo({ top: -200 });
  await expect.poll(() => Math.round(scroller()?.scrollTop ?? 0)).toBe(-200);
  await click(row(element));
  await expect.poll(() => main(element), { timeout: 10_000 }).not.toBeNull();
  await click(toLead(element));
  await expect.poll(() => main(element)).toBeNull();
  expect(Math.round(scroller()?.scrollTop ?? 0)).toBe(-200);
});

test("each chat keeps its draft over a switch, there and back", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open({ status: "idle" });
  onTestFinished(close);

  await expect.poll(() => leadBox(element), { timeout: 10_000 }).not.toBeNull();
  leadBox(element)?.focus();
  await userEvent.keyboard("to the lead");
  await click(row(element));
  await expect.poll(() => mainBox(element), { timeout: 10_000 }).not.toBeNull();
  await expect.poll(() => document.activeElement).toBe(mainBox(element));
  await userEvent.keyboard("to the doer");

  await click(toLead(element));
  await expect.poll(() => main(element)).toBeNull();
  expect(leadBox(element)?.value).toBe("to the lead");
  await click(row(element));
  await expect.poll(() => mainBox(element)?.value).toBe("to the doer");
});

test("a doer gone from the list (archived) while its chat is in the main place goes back to Lead", async () => {
  await browser.viewport(1440, 900);
  const { element, pairNow, close } = await open({ status: "running" });
  onTestFinished(close);

  await expect.poll(() => row(element), { timeout: 10_000 }).not.toBeNull();
  await click(row(element));
  await expect.poll(() => main(element), { timeout: 10_000 }).not.toBeNull();
  pairNow({ pair: "idle" }, {});
  await expect.poll(() => main(element), { timeout: 10_000 }).toBeNull();
  expect(element.querySelector("[data-lead-chat]")?.hasAttribute("inert")).toBe(false);
  expect(block(element)).toBeNull();
  // back to Lead: a new doer starts with the lead's chat shown, its chat not put in the main place by itself
  pairNow(
    { pair: "idle" },
    {
      pair: {
        status: "running",
        at: "2026-12-22T14:00:00Z",
        id: "doer-new",
        since: "2026-12-22T14:00:00Z",
      },
    },
  );
  await expect.poll(() => block(element), { timeout: 10_000 }).not.toBeNull();
  expect(main(element)).toBeNull();
});

// P2 #2 (the lead, 12-22): the brief's Doer block and the Doer row show the same line from one read a move; none shows,
// none is read
test("the Doer block and the Doer row share one read of the doer's line for each move", async () => {
  await browser.viewport(1440, 900);
  const { element, router, timelineReads, pairNow, close } = await open({ status: "running" });
  onTestFinished(close);

  const lines = () =>
    [...element.querySelectorAll("[data-doer-line]")].map((one) => one.textContent ?? "");
  await expect
    .poll(lines, { timeout: 10_000 })
    .toEqual([" · Doer line 12. " + said.trim(), " · Doer line 12. " + said.trim()]);
  const doerReads = () => timelineReads.filter((one) => one === "doer-pair 20");
  expect(doerReads()).toHaveLength(1);

  // the doer moves: one read more, for both
  pairNow({ pair: "idle" }, { pair: { status: "idle", at: "2026-12-22T13:00:00Z" } });
  await expect.poll(() => doerReads().length).toBe(2);
  await sleepFor(300);
  expect(doerReads()).toHaveLength(2);

  // neither shows (another page): the doer moves, and nothing reads its line
  await router.navigate({ to: "/" });
  await expect
    .poll(() => element.querySelector("[data-doer-line]"), { timeout: 10_000 })
    .toBeNull();
  pairNow({ pair: "idle" }, { pair: { status: "running", at: "2026-12-22T14:00:00Z" } });
  await sleepFor(500);
  expect(doerReads()).toHaveLength(2);
});

test("the doer's line is plain words: its markdown marks do not show, in the block and the row", async () => {
  await browser.viewport(1440, 900);
  const chat = [
    ...chatOf("Doer"),
    {
      seqStart: 13,
      timestamp: "2026-12-21T10:12:00Z",
      item: {
        type: "assistant_message",
        text: "\r\n## **Done:** fixed `x` in [the file](a.ts), ~~old~~ *new* _way_\nThe second line.",
      },
    },
  ];
  const { element, close } = await open({ status: "running" }, undefined, undefined, chat);
  onTestFinished(close);

  const plain = " · Done: fixed x in the file, old new way";
  await expect
    .poll(
      () => [...element.querySelectorAll("[data-doer-line]")].map((one) => one.textContent ?? ""),
      {
        timeout: 10_000,
      },
    )
    .toEqual([plain, plain]);
});

test("the doer's error line is shown as written: it is no markdown", async () => {
  await browser.viewport(1440, 900);
  const chat = [
    ...chatOf("Doer"),
    {
      seqStart: 13,
      timestamp: "2026-12-21T10:12:00Z",
      item: { type: "error", message: "[ERROR]: **timeout**" },
    },
  ];
  const { element, close } = await open({ status: "running" }, undefined, undefined, chat);
  onTestFinished(close);

  await expect
    .poll(() => element.querySelector("[data-doer-line]")?.textContent ?? "", { timeout: 10_000 })
    .toBe(" · [ERROR]: **timeout**");
});

test("a doer line whose read failed is read again when it shows again", async () => {
  await browser.viewport(1440, 900);
  // its first read fails: the daemon is down for it as the page opens
  const { element, router, timelineReads, timelineFails, close } = await open(
    { status: "running" },
    undefined,
    ["doer-pair"],
  );
  onTestFinished(close);

  const doerReads = () => timelineReads.filter((one) => one === "doer-pair 20");
  await expect.poll(() => doerReads().length, { timeout: 10_000 }).toBeGreaterThan(0);
  await sleepFor(300);
  const failed = doerReads().length;

  timelineFails.delete("doer-pair");
  await router.navigate({ to: "/" });
  await expect
    .poll(() => element.querySelector("[data-doer-line]"), { timeout: 10_000 })
    .toBeNull();
  router.history.push("/m/mission/pair");
  await expect
    .poll(() => element.querySelector("[data-doer-line]")?.textContent ?? "", { timeout: 10_000 })
    .toContain("Doer line 12.");
  expect(doerReads().length).toBeGreaterThan(failed);
});

// B2 (the lead, 12-22): closed is at rest, not ended. Paseo lets an idle session go; a message wakes it (proved on a
// scratch agent on the real daemon); only an archived doer leaves the list
test("a doer that closes while its chat is in the main place stays there, at rest", async () => {
  await browser.viewport(1440, 900);
  const { element, pairNow, close } = await open({ status: "running" });
  onTestFinished(close);

  await expect.poll(() => row(element), { timeout: 10_000 }).not.toBeNull();
  await click(row(element));
  await expect.poll(() => main(element), { timeout: 10_000 }).not.toBeNull();
  pairNow({ pair: "idle" }, { pair: { status: "closed", at: "2026-12-22T13:00:00Z" } });
  await expect
    .poll(() => main(element)?.querySelector("header")?.textContent ?? "", { timeout: 10_000 })
    .toContain("Doer · at rest");
  expect(main(element)?.textContent).toContain("Doer line 12.");
  expect(main(element)?.querySelector('[data-work-row="doer"]')?.getAttribute("aria-current")).toBe(
    "true",
  );
  expect(toLead(element)).not.toBeNull();
  expect(element.querySelector("[data-lead-chat]")?.hasAttribute("inert")).toBe(true);
});

test("the row opens a closed doer's chat in the main place: its timeline is read, and a message in its box goes to it", async () => {
  await browser.viewport(1440, 900);
  const { element, sends, close } = await open({ status: "closed" });
  onTestFinished(close);

  await expect
    .poll(() => block(element)?.textContent ?? "", { timeout: 10_000 })
    .toContain("at rest");
  expect(block(element)?.textContent).not.toContain("closed");
  await click(row(element));
  await expect
    .poll(() => main(element)?.textContent ?? "", { timeout: 10_000 })
    .toContain("Doer line 12.");
  const box = mainBox(element);
  if (!box) throw new Error("no box in the main place");
  box.focus();
  await userEvent.type(box, "wake up{Enter}");
  await expect.poll(() => sends).toContain("doer-pair home: wake up");
});

test("a closed doer on a linked host opens in the main place too, its timeline read from its host", async () => {
  await browser.viewport(1440, 900);
  const { element, follows, close } = await openMission("/m/mission/pair", {
    missions: [mission("pair", legs)],
    leads: { pair: "idle" },
    farDoers: { pair: "closed" },
    timelines: { "lead-pair": chatOf("Lead") },
    farTimelines: { "doer-pair": chatOf("Doer") },
    store: memoryStore(),
    fill: true,
  });
  onTestFinished(close);

  await expect.poll(() => row(element), { timeout: 10_000 }).not.toBeNull();
  expect(block(element)?.textContent).toContain("at rest");
  await click(row(element));
  // The strip can already show the newest line while the chat and its stream are opening.
  const chat = () => main(element)?.querySelectorAll("[data-at]") ?? [];
  await expect
    .poll(() => ({ lines: Array.from(chat(), (line) => line.textContent), follows }), {
      timeout: 10_000,
    })
    .toEqual({
      lines: expect.arrayContaining([expect.stringContaining("Doer line 12.")]),
      follows: expect.arrayContaining(["doer-pair srv-far"]),
    });
});

test("a phone: the doer full screen says who gets the words, ‹ Lead goes back, no lead on the strip", async () => {
  await browser.viewport(393, 852);
  const { element, close } = await open({ status: "running" });
  onTestFinished(close);

  await expect.poll(() => row(element), { timeout: 10_000 }).not.toBeNull();
  const box = leadBox(element);
  const scroller = element.querySelector<HTMLElement>("[data-lead-chat] [data-scroller]");
  if (!box || !scroller) throw new Error("missing lead chat");
  box.focus();
  await userEvent.keyboard("lead draft");
  scroller.scrollTop = -120;
  await expect.poll(() => Math.round(scroller.scrollTop)).toBe(-120);
  await click(row(element));
  const full = () => element.querySelector<HTMLElement>("[data-doer-full]");
  await expect
    .poll(() => full()?.textContent ?? "", { timeout: 10_000 })
    .toContain("Doer line 12.");
  expect(full()?.querySelector("textarea")?.placeholder).toBe(
    "Message the doer, @files, /commands",
  );
  expect(full()?.hasAttribute("data-doer-main")).toBe(false);
  // the keys left the covered row for ‹ Lead, not for the box: no keyboard pops up
  await expect
    .poll(() => document.activeElement === full()?.querySelector("[data-back-lead]"))
    .toBe(true);
  expect(element.querySelector('[data-work-row="lead"]')).toBeNull();
  await click(full()?.querySelector<HTMLElement>("[data-back-lead]"));
  await expect.poll(full).toBeNull();
  expect(leadBox(element)).toBe(box);
  expect(box.value).toBe("lead draft");
  expect(scroller.isConnected).toBe(true);
  expect(Math.round(scroller.scrollTop)).toBe(-120);
});

test("a mission with no doer: no block, and the lead's box keeps its own hint", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open();
  onTestFinished(close);

  await expect.poll(() => leadBox(element), { timeout: 10_000 }).not.toBeNull();
  expect(block(element)).toBeNull();
  expect(leadBox(element)?.placeholder).toBe("Message, @files, /commands");
});

test("the doer's chat in the main place is its own: its lines, links and files are the doer's", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open({ status: "running" });
  onTestFinished(close);

  await expect.poll(() => row(element), { timeout: 10_000 }).not.toBeNull();
  await click(row(element));
  await expect.poll(() => main(element), { timeout: 10_000 }).not.toBeNull();
  // the chat's own agent: its link panel and file panel open from the doer (LinkFrom, FilesBeside), not the lead
  expect(main(element)?.querySelector("[data-chat-agent]")?.getAttribute("data-chat-agent")).toBe(
    "doer-pair",
  );
});

test("a doer with no lead's chat drawn: the block shows, with no row to open it", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await openMission("/m/mission/pair", {
    missions: [mission("pair", legs)],
    doers: { pair: { status: "running" } },
    timelines: { "doer-pair": chatOf("Doer") },
    store: memoryStore(),
  });
  onTestFinished(close);

  await expect.poll(() => block(element), { timeout: 10_000 }).not.toBeNull();
  expect(element.querySelector('[data-work-row="doer"]')).toBeNull();
});

/** The answer boxes of the ask logo, in each place: over the box (the main place's or the lead's) and Blockers. */
const answerBox = (within: ParentNode | null | undefined) =>
  within?.querySelector<HTMLTextAreaElement>("textarea[aria-label='Answer logo']") ?? null;

/** Opens the ask chip over a chat box, so its answer box shows. */
const openAsk = async (within: ParentNode | null | undefined) => {
  await click(within?.querySelector<HTMLElement>("[data-ask-bar] button"));
};

test("an answer typed over the doer's box is kept by its ask: the lead's box and Blockers show it after a switch", async () => {
  const device = cdp();
  await device.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  onTestFinished(async () => {
    await device.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  });
  await browser.viewport(1440, 900);
  const { element, close } = await open({ status: "running" });
  onTestFinished(close);

  await expect.poll(() => row(element), { timeout: 10_000 }).not.toBeNull();
  // Open the ask on the first visible frame, before the message box gets its visibility callback.
  let focused = false;
  const first = new MutationObserver(() => {
    const ask = main(element)?.querySelector<HTMLButtonElement>("[data-ask-bar] button");
    if (!ask?.checkVisibility()) return;
    if (ask.getAttribute("aria-expanded") === "false") ask.click();

    const answer = answerBox(main(element));
    if (!answer?.checkVisibility()) return;
    first.disconnect();
    answer.focus();
    focused = document.activeElement === answer;
  });
  first.observe(element, { attributes: true, subtree: true, childList: true });
  onTestFinished(() => first.disconnect());
  await click(row(element));
  await expect.poll(() => focused, { timeout: 10_000 }).toBe(true);
  await new Promise<void>((done) =>
    requestAnimationFrame(() => requestAnimationFrame(() => done())),
  );
  await userEvent.keyboard("the round one");
  expect(mainBox(element)?.value).toBe("");

  await click(toLead(element));
  await expect.poll(() => main(element)).toBeNull();
  expect(answerBox(element.querySelector("[aria-label='Blockers']"))?.value).toBe("the round one");
  const lead = element.querySelector("[data-lead-chat]");
  await openAsk(lead);
  expect(answerBox(lead)?.value).toBe("the round one");
});

test("an answer's draft stays when the answer is refused, and goes once it is taken", async () => {
  await browser.viewport(1440, 900);
  const refused = await open(undefined, "the leg moved on");
  onTestFinished(refused.close);

  const blockers = () => refused.element.querySelector("[aria-label='Blockers']");
  await expect.poll(() => answerBox(blockers()), { timeout: 10_000 }).not.toBeNull();
  answerBox(blockers())?.focus();
  await userEvent.keyboard("the round one{Enter}");
  await expect.poll(() => refused.answers).toEqual(["logo: the round one"]);
  await expect.poll(() => blockers()?.textContent ?? "").toContain("the leg moved on");
  expect(answerBox(blockers())?.value).toBe("the round one");
  await refused.close();

  const taken = await open();
  onTestFinished(taken.close);
  const box = () => answerBox(taken.element.querySelector("[aria-label='Blockers']"));
  await expect.poll(box, { timeout: 10_000 }).not.toBeNull();
  box()?.focus();
  await userEvent.keyboard("the round one{Enter}");
  await expect.poll(() => taken.answers).toEqual(["logo: the round one"]);
  await expect.poll(() => box()?.value ?? "").toBe("");
});

test("a send that runs on while the answer is typed on: the newer text stays once the send is taken", async () => {
  await browser.viewport(1440, 900);
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  const { element, answers, close } = await openMission("/m/mission/pair", {
    missions: [mission("pair", legs)],
    leads: { pair: "idle" },
    timelines: { "lead-pair": chatOf("Lead") },
    store: memoryStore(),
    answerHold: { held },
  });
  onTestFinished(close);

  const box = () => answerBox(element.querySelector("[aria-label='Blockers']"));
  await expect.poll(box, { timeout: 10_000 }).not.toBeNull();
  box()?.focus();
  await userEvent.keyboard("the round one{Enter}");
  await expect.poll(() => answers).toEqual(["logo: the round one"]);
  // typed on while the send runs; Enter again sends nothing twice
  await userEvent.keyboard(", or square{Enter}");
  release();
  // the send done: the leg's kept answer shows, and the box may send again
  const blockers = () => element.querySelector("[aria-label='Blockers']");
  await expect
    .poll(() => blockers()?.querySelector("[data-answer-said]")?.textContent ?? "")
    .toContain("the round one");
  await expect
    .poll(() => blockers()?.querySelector<HTMLButtonElement>("button[aria-label='Send']")?.disabled)
    .toBe(false);
  expect(box()?.value).toBe("the round one, or square");
  expect(answers).toEqual(["logo: the round one"]);
});
