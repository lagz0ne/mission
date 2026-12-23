import { expect, onTestFinished, test } from "vite-plus/test";
import { page as browser, userEvent } from "vite-plus/test/browser";

import { click, leg, memoryStore, mission, openMission, type DoerGiven } from "./mission-screen";

// doer-controls B (the lead, 12-22, as the human approved the mockup): a Doer block in the brief, under the blockers,
// with the doer's state, now leg, newest line and time, and the switch Lead | Doer (wide). Lead, the default: as
// before, the doer's row docks its chat under the block. Doer: its chat in the main place, over the lead's (covered,
// inert), with its own box ("Message the doer, ...") and "‹ Lead" back; the dock is not drawn, so the doer's chat shows
// once; the lead's asks stay in sight, with the working line's room under them. Each chat keeps its draft over a switch,
// and the lead's chat its scroll (it stays drawn under the doer's); the doer's scroll starts at its newest again, as
// between dock and full screen (a known limit). A doer that ends there goes back to Lead. A phone: full screen with
// "‹ Lead", no switch.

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

const side = (element: HTMLElement, name: string) =>
  [...(block(element)?.querySelectorAll<HTMLElement>("[data-doer-switch] button") ?? [])].find(
    (one) => one.textContent?.trim() === name,
  );

const main = (element: HTMLElement) => element.querySelector<HTMLElement>("[data-doer-main]");

const leadBox = (element: HTMLElement) =>
  element.querySelector<HTMLTextAreaElement>("[data-lead-chat] [data-composer] textarea");

const mainBox = (element: HTMLElement) =>
  main(element)?.querySelector<HTMLTextAreaElement>("[data-composer] textarea") ?? null;

test("the brief has a Doer block under the blockers: state, now leg, newest line, time, and the switch on Lead", async () => {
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
  expect(side(element, "Lead")?.getAttribute("aria-pressed")).toBe("true");
  expect(side(element, "Doer")?.getAttribute("aria-pressed")).toBe("false");
});

test("Doer puts the doer's chat in the main place: the lead's is covered and inert, the asks stay, ‹ Lead goes back", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open({ status: "running" });
  onTestFinished(close);

  await expect.poll(() => side(element, "Doer"), { timeout: 10_000 }).toBeDefined();
  await click(side(element, "Doer"));
  await expect
    .poll(() => main(element)?.textContent ?? "", { timeout: 10_000 })
    .toContain("Doer line 12.");
  expect(side(element, "Doer")?.getAttribute("aria-pressed")).toBe("true");
  // drawn once: no dock while it is in the main place
  expect(element.querySelector("[data-doer-dock]")).toBeNull();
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

  await expect.poll(() => side(element, "Doer"), { timeout: 10_000 }).toBeDefined();
  await click(side(element, "Doer"));
  const over = () => main(element)?.querySelector<HTMLElement>("[data-over-box]") ?? null;
  await expect.poll(over, { timeout: 10_000 }).not.toBeNull();
  expect(over()?.querySelector("[data-ask-bar]")?.textContent).toContain("logo");
  expect(getComputedStyle(over() ?? document.body).paddingBottom).toBe("24px");
});

test("‹ Lead at the head of the doer's chat goes back without the brief; the keys go back to the lead's box", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open({ status: "running" });
  onTestFinished(close);

  await expect.poll(() => side(element, "Doer"), { timeout: 10_000 }).toBeDefined();
  await click(side(element, "Doer"));
  await expect.poll(() => main(element), { timeout: 10_000 }).not.toBeNull();
  // back without the brief: ‹ Lead at the head of the doer's chat; the keys go back to the lead's box
  const back = main(element)?.querySelector<HTMLElement>("[data-back-lead]");
  expect(back?.textContent).toContain("Lead");
  await click(back);
  await expect.poll(() => main(element)).toBeNull();
  expect(element.querySelector("[data-lead-chat]")?.hasAttribute("inert")).toBe(false);
  await expect.poll(() => document.activeElement).toBe(leadBox(element));
  expect(side(element, "Lead")?.getAttribute("aria-pressed")).toBe("true");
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
  await click(side(element, "Doer"));
  await expect.poll(() => main(element), { timeout: 10_000 }).not.toBeNull();
  await click(side(element, "Lead"));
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
  await click(side(element, "Doer"));
  await expect.poll(() => mainBox(element), { timeout: 10_000 }).not.toBeNull();
  await expect.poll(() => document.activeElement).toBe(mainBox(element));
  await userEvent.keyboard("to the doer");

  await click(side(element, "Lead"));
  await expect.poll(() => main(element)).toBeNull();
  expect(leadBox(element)?.value).toBe("to the lead");
  await click(side(element, "Doer"));
  await expect.poll(() => mainBox(element)?.value).toBe("to the doer");
});

test("on Lead, the doer's row docks its chat under the block, its box says the doer; Doer folds the dock", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open({ status: "running" });
  onTestFinished(close);

  const row = () => element.querySelector<HTMLElement>('[data-work-row="doer"]');
  await expect.poll(row, { timeout: 10_000 }).not.toBeNull();
  await click(row());
  const dock = () => element.querySelector<HTMLElement>("[data-brief-pane] [data-doer-dock]");
  await expect
    .poll(() => dock()?.textContent ?? "", { timeout: 10_000 })
    .toContain("Doer line 12.");
  expect(dock()?.querySelector("textarea")?.placeholder).toBe(
    "Message the doer, @files, /commands",
  );
  expect(block(element)).not.toBeNull();

  await click(side(element, "Doer"));
  await expect.poll(dock).toBeNull();
  await expect.poll(() => main(element)).not.toBeNull();
});

test("a doer gone from the list (archived) while its chat is in the main place goes back to Lead", async () => {
  await browser.viewport(1440, 900);
  const { element, pairNow, close } = await open({ status: "running" });
  onTestFinished(close);

  await expect.poll(() => side(element, "Doer"), { timeout: 10_000 }).toBeDefined();
  await click(side(element, "Doer"));
  await expect.poll(() => main(element), { timeout: 10_000 }).not.toBeNull();
  pairNow({ pair: "idle" }, {});
  await expect.poll(() => main(element), { timeout: 10_000 }).toBeNull();
  expect(element.querySelector("[data-lead-chat]")?.hasAttribute("inert")).toBe(false);
  expect(block(element)).toBeNull();
  // the choice went back to Lead: a new doer starts there, its chat not put in the main place by itself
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
  await expect
    .poll(() => side(element, "Lead")?.getAttribute("aria-pressed"), { timeout: 10_000 })
    .toBe("true");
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
  await router.navigate({ to: "/asks" });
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
  await router.navigate({ to: "/asks" });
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

  await expect.poll(() => side(element, "Doer"), { timeout: 10_000 }).toBeDefined();
  await click(side(element, "Doer"));
  await expect.poll(() => main(element), { timeout: 10_000 }).not.toBeNull();
  pairNow({ pair: "idle" }, { pair: { status: "closed", at: "2026-12-22T13:00:00Z" } });
  await expect
    .poll(() => main(element)?.querySelector("header")?.textContent ?? "", { timeout: 10_000 })
    .toContain("Doer · at rest");
  expect(main(element)?.textContent).toContain("Doer line 12.");
  expect(side(element, "Doer")?.getAttribute("aria-pressed")).toBe("true");
  expect(element.querySelector("[data-lead-chat]")?.hasAttribute("inert")).toBe(true);
});

test("Doer opens a closed doer's chat in the main place: its timeline is read, and a message in its box goes to it", async () => {
  await browser.viewport(1440, 900);
  const { element, sends, close } = await open({ status: "closed" });
  onTestFinished(close);

  await expect
    .poll(() => block(element)?.textContent ?? "", { timeout: 10_000 })
    .toContain("at rest");
  expect(block(element)?.textContent).not.toContain("closed");
  expect(side(element, "Doer")?.hasAttribute("disabled")).toBe(false);
  await click(side(element, "Doer"));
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
    timelines: { "lead-pair": chatOf("Lead"), "doer-pair": chatOf("Doer") },
    store: memoryStore(),
    fill: true,
  });
  onTestFinished(close);

  await expect.poll(() => side(element, "Doer"), { timeout: 10_000 }).toBeDefined();
  expect(block(element)?.textContent).toContain("at rest");
  await click(side(element, "Doer"));
  await expect
    .poll(() => main(element)?.textContent ?? "", { timeout: 10_000 })
    .toContain("Doer line 12.");
  expect(follows).toContain("doer-pair srv-far");
});

test("a phone: no switch; the doer full screen says who gets the words", async () => {
  await browser.viewport(393, 852);
  const { element, close } = await open({ status: "running" });
  onTestFinished(close);

  const row = () => element.querySelector<HTMLElement>('[data-work-row="doer"]');
  await expect.poll(row, { timeout: 10_000 }).not.toBeNull();
  const toggle = block(element)?.querySelector<HTMLElement>("[data-doer-switch]");
  expect(toggle ? getComputedStyle(toggle).display : "none").toBe("none");
  const box = leadBox(element);
  const scroller = element.querySelector<HTMLElement>("[data-lead-chat] [data-scroller]");
  if (!box || !scroller) throw new Error("missing lead chat");
  box.focus();
  await userEvent.keyboard("lead draft");
  scroller.scrollTop = -120;
  await expect.poll(() => Math.round(scroller.scrollTop)).toBe(-120);
  await click(row());
  const full = () => element.querySelector<HTMLElement>("[data-doer-full]");
  await expect
    .poll(() => full()?.textContent ?? "", { timeout: 10_000 })
    .toContain("Doer line 12.");
  expect(full()?.querySelector("textarea")?.placeholder).toBe(
    "Message the doer, @files, /commands",
  );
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

  await expect.poll(() => side(element, "Doer"), { timeout: 10_000 }).toBeDefined();
  await click(side(element, "Doer"));
  await expect.poll(() => main(element), { timeout: 10_000 }).not.toBeNull();
  // the chat's own agent: its link panel and file panel open from the doer (LinkFrom, FilesBeside), not the lead
  expect(main(element)?.querySelector("[data-chat-agent]")?.getAttribute("data-chat-agent")).toBe(
    "doer-pair",
  );
});

test("a doer with no lead's chat drawn: the block shows, with no switch", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await openMission("/m/mission/pair", {
    missions: [mission("pair", legs)],
    doers: { pair: { status: "running" } },
    timelines: { "doer-pair": chatOf("Doer") },
    store: memoryStore(),
  });
  onTestFinished(close);

  await expect.poll(() => block(element), { timeout: 10_000 }).not.toBeNull();
  expect(block(element)?.querySelector("[data-doer-switch]")).toBeNull();
});

/** The answer boxes of the ask logo, in each place: over the box (the main place's or the lead's) and Blockers. */
const answerBox = (within: ParentNode | null | undefined) =>
  within?.querySelector<HTMLTextAreaElement>("textarea[aria-label='Answer logo']") ?? null;

/** Opens the ask line over a chat's box (a details), so its answer box shows. */
const openAsk = async (within: ParentNode | null | undefined) => {
  await click(within?.querySelector<HTMLElement>("[data-ask-bar] summary"));
};

test("an answer typed over the doer's box is kept by its ask: the lead's box and Blockers show it after a switch", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open({ status: "running" });
  onTestFinished(close);

  await expect.poll(() => side(element, "Doer"), { timeout: 10_000 }).toBeDefined();
  await click(side(element, "Doer"));
  await expect
    .poll(() => main(element)?.querySelector("[data-ask-bar]"), { timeout: 10_000 })
    .not.toBeNull();
  await openAsk(main(element));
  answerBox(main(element))?.focus();
  await userEvent.keyboard("the round one");

  await click(side(element, "Lead"));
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
