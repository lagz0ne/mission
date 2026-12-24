import { expect, onTestFinished, test } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser";

import { terminalList } from "@/paseo/terminals";

import { click, leg, memoryStore, mission, openMission, type DoerGiven } from "./mission-screen";

// pair-phone (the human, 12-22 04:3x and 05:5x, via mediator-2): one mission screen for every mission. Over the lead's
// box, the agents at work, one row each: the lead when it is not at rest, then the doer, "Doer · leg · state · its leg's
// last word · age ›"; a solo mission at rest shows none. A doer row opens the doer in the lead's chat place: wide,
// beside the brief (doer-place.test.tsx); on a phone, full screen with "‹ Lead" back. A warning icon when the doer waits on the human. No Lead | Doer
// toggle and no side-by-side chats are left.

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
  leg("fence", "next", "The fence."),
];

/** An open stream on a leg, as the board lists it: opened by the doer (doer-pair: `paseo-` and its first 7). */
const held = (leg: string, by = "paseo-doer-pa") => ({
  stream: `${leg}.1`,
  leg,
  by,
  at: "2026-12-22T10:00:00Z",
});

/** The pair's doer holds the build leg: its stream there is open. */
const holding = [held("build")];

const open = (lead: string, doer?: string | DoerGiven, streams = holding) =>
  openMission("/m/mission/pair", {
    missions: [{ ...mission("pair", legs), ...(streams.length ? { open: streams } : {}) }],
    leads: { pair: lead },
    ...(doer ? { doers: { pair: doer } } : {}),
    timelines: { "lead-pair": chatOf("Lead"), ...(doer ? { "doer-pair": chatOf("Doer") } : {}) },
    store: memoryStore(),
    fill: true,
  });

const text = (element: HTMLElement, selector: string) =>
  element.querySelector(selector)?.textContent ?? "";

const count = (element: HTMLElement, selector: string) => element.querySelectorAll(selector).length;

const row = (element: HTMLElement, who: string) =>
  element.querySelector<HTMLElement>(`[data-work-row="${who}"]`);

const seen = (node: Element | null) =>
  node instanceof HTMLElement &&
  getComputedStyle(node).visibility === "visible" &&
  node.getBoundingClientRect().width > 0;

test("a solo mission shows no agents rows, at rest or at work: its working line says the lead's turn", async () => {
  await browser.viewport(1440, 900);
  const rest = await open("idle");
  onTestFinished(rest.close);
  await expect
    .poll(() => text(rest.element, "[data-chat-pane]"), { timeout: 10_000 })
    .toContain("Lead line 12.");
  expect(count(rest.element, "[data-work-row]")).toBe(0);
  await rest.close();

  const busy = await open("running");
  onTestFinished(busy.close);
  await expect.poll(() => count(busy.element, "[data-working]"), { timeout: 10_000 }).toBe(1);
  expect(count(busy.element, "[data-work-row]")).toBe(0);
});

test("a pair shows one doer row over the lead's box, with its leg, state, last word and age; no toggle, no second chat", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open("idle", { status: "running", leg: "build" });
  onTestFinished(close);

  await expect.poll(() => row(element, "doer"), { timeout: 10_000 }).not.toBeNull();
  // the lead at rest: no Lead row
  expect(count(element, '[data-work-row="lead"]')).toBe(0);
  // its leg: the now leg its open stream is on; its line: the newest line of its chat (read once the row shows)
  await expect
    .poll(() => row(element, "doer")?.textContent ?? "")
    .toMatch(/^Doer 1 · build · at work · Doer line 12\. .* · \d+[smhd]/);
  // over the lead's box, in its chat
  expect(count(element, "[data-chat-pane] [data-at-work] [data-work-row='doer']")).toBe(1);
  // one layout: no toggle, no side-by-side, the doer's chat not drawn until asked for
  expect(count(element, "[data-pair-tabs]")).toBe(0);
  expect(count(element, "[data-pair-side]")).toBe(0);
  // (the row says the doer's newest line; its chat is not drawn: the lead's is the one chat)
  expect(count(element, "[data-chat-pane] [data-scroller]")).toBe(1);
});

test("wide, the doer row shows the doer in the lead's chat place, beside the brief: its chat and its own box", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open("running", { status: "running", leg: "build" });
  onTestFinished(close);

  await expect.poll(() => row(element, "doer"), { timeout: 10_000 }).not.toBeNull();
  // the lead at work: still no Lead row (the top bar says its word, the working line its turn)
  expect(count(element, '[data-work-row="lead"]')).toBe(0);
  expect(count(element, "[data-at-work] [data-work-row]")).toBe(1);
  await click(row(element, "doer"));
  await expect
    .poll(() => text(element, "[data-chat-pane] [data-doer-main]"), { timeout: 10_000 })
    .toContain("Doer line 12.");
  expect(count(element, "[data-chat-pane] [data-doer-main] [data-composer] textarea")).toBe(1);
  // nothing opens in the brief, which stays beside it as it was
  expect(count(element, "[data-brief-pane] [data-chat-agent]")).toBe(0);
  expect(element.querySelector("[data-brief-pane]")?.hasAttribute("data-folded")).toBe(false);
});

test("on a phone, the doer row shows the doer full screen; ‹ Lead goes back to the lead's chat", async () => {
  await browser.viewport(393, 852);
  const { element, close } = await open("idle", { status: "running", leg: "build" });
  onTestFinished(close);

  await expect.poll(() => row(element, "doer"), { timeout: 10_000 }).not.toBeNull();
  await click(row(element, "doer"));
  await expect
    .poll(() => text(element, "[data-doer-full]"), { timeout: 10_000 })
    .toContain("Doer line 12.");
  expect(seen(element.querySelector("[data-doer-full]"))).toBe(true);
  const back = element.querySelector<HTMLElement>("[data-doer-full] [data-back-lead]");
  expect(back?.textContent).toContain("Lead");
  await click(back);
  await expect.poll(() => seen(element.querySelector("[data-doer-full]"))).toBe(false);
  expect(text(element, "[data-chat-pane]")).toContain("Lead line 12.");
});

test("a doer that waits on the human has a warning icon instead of the usual user icon", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open("idle", { status: "running", leg: "build", waits: true });
  onTestFinished(close);

  await expect.poll(() => row(element, "doer"), { timeout: 10_000 }).not.toBeNull();
  const button = row(element, "doer");
  expect(button?.querySelector("[data-waits]")?.matches("svg.lucide-message-square-warning")).toBe(
    true,
  );
  expect(button?.querySelector("[data-waits]")?.getAttribute("aria-label")).toBe("Waits on you");
  expect(button?.querySelector(".lucide-user-round")).toBeNull();
});

test("a terminal wait replaces the user icon only until the terminal is gone", async () => {
  const { element, tab, close } = await open("idle", { status: "idle", terminal: "t3" });
  onTestFinished(close);
  const icon = () => row(element, "doer")?.querySelector("svg");
  await expect.poll(() => icon()?.getAttribute("aria-label")).toBe("Waits on you");

  const list = tab.controller(terminalList);
  list.set({ ...list.get(), heard: { "w1 t3": "gone" } });
  await expect.poll(() => icon()?.matches(".lucide-user-round")).toBe(true);
  expect(count(element, "[data-work-row=doer] [data-waits]")).toBe(0);
});

test("the status signals an error and retains its user icon", async () => {
  const { element, close } = await open("idle", { status: "error" });
  onTestFinished(close);
  await expect.poll(() => count(element, "[data-work-row=doer] .lucide-user-round")).toBe(1);
  expect(text(element, "[data-work-row=doer] .text-signal-text")).toBe("error");
});

test("the doer open as the mission narrows goes full screen, the lead's chat under it out of reach; widened, in the main place again", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open("idle", { status: "running", leg: "build" });
  onTestFinished(close);

  await expect.poll(() => row(element, "doer"), { timeout: 10_000 }).not.toBeNull();
  await click(row(element, "doer"));
  await expect.poll(() => count(element, "[data-doer-main]"), { timeout: 10_000 }).toBe(1);

  await browser.viewport(393, 852);
  await expect
    .poll(() => seen(element.querySelector("[data-doer-full]:not([data-doer-main])")), {
      timeout: 10_000,
    })
    .toBe(true);
  // full screen as on a phone: ‹ Lead, no lead on the strip
  expect(count(element, "[data-doer-full] [data-back-lead]")).toBe(1);
  expect(count(element, '[data-work-row="lead"]')).toBe(0);
  // the lead's chat under it: drawn, but out of reach of the keys
  expect(element.querySelector("[data-chat-pane] [inert] [data-composer] textarea")).not.toBeNull();

  await browser.viewport(1440, 900);
  await expect.poll(() => count(element, "[data-doer-main]"), { timeout: 10_000 }).toBe(1);
  expect(count(element, "[data-doer-full] [data-back-lead]")).toBe(0);
  expect(count(element, '[data-doer-main] [data-work-row="lead"]')).toBe(1);
});

test("with no ask, the doer shares the lead's working line", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await openMission("/m/mission/pair", {
    missions: [mission("pair", [leg("plan", "done"), leg("build", "now", "Build the text.")])],
    leads: { pair: "running" },
    doers: { pair: { status: "running", leg: "build" } },
    timelines: { "lead-pair": chatOf("Lead"), "doer-pair": chatOf("Doer") },
    store: memoryStore(),
    fill: true,
  });
  onTestFinished(close);

  await expect.poll(() => count(element, "[data-working]"), { timeout: 10_000 }).toBe(1);
  await expect.poll(() => row(element, "doer")).not.toBeNull();
  expect(count(element, "[data-ask-bar]")).toBe(0);
  const doer = row(element, "doer")?.getBoundingClientRect();
  const band = element.querySelector("[data-work-line]")?.getBoundingClientRect();
  expect(doer && band ? doer.top >= band.top && doer.bottom <= band.bottom : false).toBe(true);
});

for (const [leg, start] of [
  ["build", "build · at work"],
  ["fence", "at work"],
] as const) {
  test(`Doer stays in the accessible name while the card starts with ${start}`, async () => {
    await browser.viewport(390, 844);
    const { element, close } = await open("idle", "running", [held(leg)]);
    onTestFinished(close);
    await expect.poll(() => row(element, "doer")?.textContent).toContain("Doer line 12.");
    const button = row(element, "doer");
    const label = button?.querySelector(".sr-only");
    if (!button || !label) throw new Error("missing screen reader label");

    expect(label.getBoundingClientRect().width).toBeLessThanOrEqual(1);
    expect(getComputedStyle(label).position).toBe("absolute");
    expect(button).toHaveAccessibleName(new RegExp(`^Doer 1 · ${start} · Doer line 12`));
    const visible = [...button.children]
      .filter((child) => !child.matches(".sr-only") && !child.querySelector("[data-doer-slot]"))
      .map((child) => child.textContent)
      .join("");
    expect(visible.startsWith(start + " · Doer line 12.")).toBe(true);
  });
}

test("the doer's leg is the now leg its open stream is on: an old label, a stream on a next leg, or none show no leg", async () => {
  await browser.viewport(1440, 900);
  // an old label (the agent was made for another leg) is no word on what it holds now
  const labelled = await open("idle", { status: "running", leg: "pair" });
  onTestFinished(labelled.close);
  await expect
    .poll(() => row(labelled.element, "doer")?.textContent, { timeout: 10_000 })
    .toMatch(/^Doer 1 · build · at work · Doer line 12\./);
  await labelled.close();

  // its one open stream is on a next leg (it opened it before, and works on another): no leg
  const next = await open("idle", { status: "running" }, [held("fence")]);
  onTestFinished(next.close);
  await expect
    .poll(() => row(next.element, "doer")?.textContent, { timeout: 10_000 })
    .toMatch(/^Doer 1 · at work · Doer line 12\./);
  await next.close();

  // a doer on a linked host signs its streams with its host: still its own
  const far = await open("idle", { status: "running" }, [held("build", "paseo-doer-pa@far")]);
  onTestFinished(far.close);
  await expect
    .poll(() => row(far.element, "doer")?.textContent, { timeout: 10_000 })
    .toMatch(/^Doer 1 · build · at work/);
  await far.close();

  // another agent's stream on the now leg, none of its own: no leg
  const others = await open("idle", { status: "running" }, [held("build", "paseo-1234567")]);
  onTestFinished(others.close);
  await expect
    .poll(() => row(others.element, "doer")?.textContent, { timeout: 10_000 })
    .toMatch(/^Doer 1 · at work · Doer line 12\./);
});

const rect = (node: Element | null | undefined) => node?.getBoundingClientRect() ?? new DOMRect();

const dataName = (node: Element) =>
  node.getAttributeNames().find((name) => name.startsWith("data-"));

test("asks first, then the doer row, in the chat's column, with a user icon on the doer", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await openMission("/m/mission/pair", {
    missions: [
      mission("pair", [leg("logo", "ask", "Which logo?"), leg("build", "now", "Build the text.")]),
    ],
    leads: { pair: "running" },
    doers: { pair: { status: "running", leg: "build" } },
    timelines: { "lead-pair": chatOf("Lead"), "doer-pair": chatOf("Doer") },
    store: memoryStore(),
    fill: true,
  });
  onTestFinished(close);

  await expect.poll(() => row(element, "doer"), { timeout: 10_000 }).not.toBeNull();
  await expect.poll(() => count(element, "[data-ask-bar]")).toBe(1);
  const rail = element.querySelector("[data-chat-pane] [data-chat-items]");
  expect([...(rail?.children ?? [])].map(dataName)).toEqual([
    "data-working",
    "data-ask-bar",
    "data-at-work",
    "data-owned-terms",
  ]);
  expect(count(element, "[data-work-row=doer] svg.lucide-user-round")).toBe(1);
  expect(count(element, "[data-work-row=doer] [data-state-dot]")).toBe(0);
  const ask = rect(rail?.querySelector("[data-ask='logo'] button"));
  const doer = rect(row(element, "doer"));
  expect(doer.top).toBe(ask.top);
  expect(doer.left).toBeGreaterThan(ask.right);
  expect(ask.left).toBeGreaterThan(rect(element.querySelector("[data-chat-pane]")).left);
  expect(doer.bottom).toBeLessThanOrEqual(rect(element.querySelector("[data-work-line]")).bottom);
});

test("on a phone, Actions has room in its 40 px row, and still a 40 px tap area", async () => {
  await browser.viewport(393, 852);
  const { element, close } = await open("idle", { status: "running", leg: "build" });
  onTestFinished(close);

  const button = () =>
    [...element.querySelectorAll<HTMLElement>("[data-admin-spot] button")].find((one) =>
      one.textContent?.includes("Actions"),
    );
  await expect.poll(() => button(), { timeout: 10_000 }).toBeDefined();
  const spot = rect(element.querySelector("[data-admin-spot]"));
  const drawn = rect(button());
  expect(spot.height).toBe(40);
  // its border does not touch the top edge
  expect(drawn.top - spot.top).toBeGreaterThanOrEqual(3);
  // a tap at the row's top or bottom edge still hits it
  const x = drawn.left + drawn.width / 2;
  expect(document.elementFromPoint(x, spot.top + 1)?.closest("button")).toBe(button());
  expect(document.elementFromPoint(x, spot.bottom - 1)?.closest("button")).toBe(button());
});

/** The doer's chat: its plain lines, then the items given after them, newest last. */
const doerChat = (after: object[]) =>
  [...chatOf("Doer"), ...after.map((item) => ({ item }))].map((one, at) => ({
    seqStart: at + 1,
    timestamp: `2026-12-21T11:${String(at).padStart(2, "0")}:00Z`,
    item: one.item,
  }));

const withDoerChat = (after: object[], status = "running") =>
  openMission("/m/mission/pair", {
    missions: [{ ...mission("pair", legs), open: holding }],
    leads: { pair: "idle" },
    doers: { pair: { status } },
    timelines: { "lead-pair": chatOf("Lead"), "doer-pair": doerChat(after) },
    store: memoryStore(),
    fill: true,
  });

const job = {
  type: "tool_call",
  callId: "task_notification_1",
  name: "task_notification",
  status: "completed",
  error: null,
  detail: { type: "plain_text", label: "Background task completed", icon: "wrench" },
};

test("the doer's line is words a person reads: a finished job, a tool as the chat draws it; never a raw event name", async () => {
  await browser.viewport(1440, 900);
  // a background job's end last: "a job finished", not task_notification
  const ended = await withDoerChat([job]);
  onTestFinished(ended.close);
  await expect
    .poll(() => row(ended.element, "doer")?.textContent, { timeout: 10_000 })
    .toMatch(/^Doer 1 · build · at work · a job finished · \d+[smhd]/);
  await ended.close();

  // a file step last: what it does and the file's name only (the human, 12-24: quiet, "reading parity.ts")
  const read = {
    type: "tool_call",
    callId: "call-1",
    name: "Read",
    status: "completed",
    error: null,
    detail: { type: "read", filePath: "src/text.ts" },
  };
  const tool = await withDoerChat([read]);
  onTestFinished(tool.close);
  await expect
    .poll(() => row(tool.element, "doer")?.textContent, { timeout: 10_000 })
    .toMatch(/^Doer 1 · build · at work · reading text\.ts · /);
});

// the human (12-24): the card shows "Edit /home/.../parity.ts" for a file step; it wants it quiet: "editing parity.ts",
// the file's name only, cut with an ellipsis when it does not fit
for (const width of [390, 1400]) {
  test(
    width + ": a file step says what it does and the file's name only, at work and at rest",
    async () => {
      await browser.viewport(width, width === 390 ? 844 : 900);
      const edit = {
        type: "tool_call",
        callId: "edit-1",
        name: "Edit",
        status: "completed",
        error: null,
        detail: {
          type: "edit",
          filePath: "/home/someone/secret-repo/tla/a-rather-long-name-for-parity.ts",
        },
      };
      const working = await withDoerChat([edit]);
      onTestFinished(working.close);
      await expect
        .poll(() => row(working.element, "doer")?.textContent, { timeout: 10_000 })
        .toMatch(/^Doer 1 · build · at work · editing a-rather-long-name-for-parity\.ts · /);
      expect(cardWords(working.element)).not.toMatch(/secret-repo|\/home|Edit /);
      // cut with an ellipsis, never wider than its card
      const line = row(working.element, "doer")?.querySelector<HTMLElement>("[data-doer-line]");
      expect(line && getComputedStyle(line).textOverflow).toBe("ellipsis");
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
      await working.close();

      const resting = await withDoerChat(
        [{ ...edit, name: "Write", detail: { type: "write", filePath: "C:\\repo\\notes.md" } }],
        "idle",
      );
      onTestFinished(resting.close);
      await expect
        .poll(() => row(resting.element, "doer")?.textContent, { timeout: 10_000 })
        .toMatch(/^Doer 1 · build · at rest · wrote notes\.md · /);
    },
  );
}

// the human (12-24): "Thẻ doer: ẩn lệnh, chỉ ghi là đang chạy lệnh" (the doer's card hides the command and says only
// that it runs one). A shell command, by its detail and whatever the tool's name: no command, no tool name
const command = "cd '/home/someone/secret-repo' && bun test";

const shellCalls = [
  {
    type: "tool_call",
    callId: "c1",
    name: "Bash",
    status: "running",
    error: null,
    detail: { type: "shell", command },
  },
  {
    type: "tool_call",
    callId: "c2",
    name: "shell",
    status: "completed",
    error: null,
    detail: { type: "shell", command },
  },
];

/** Every word and label on the card and the brief's Doer block: its text, its titles, its aria labels. */
const cardWords = (element: HTMLElement) =>
  [...element.querySelectorAll("[data-work-row=doer], [data-doer-block]")]
    .flatMap((one) => [one, ...one.querySelectorAll("*")])
    .flatMap((one) => [one.textContent, one.getAttribute("title"), one.getAttribute("aria-label")])
    .join(" ");

for (const [call, name] of shellCalls.map((one) => [one, one.name] as const)) {
  test(`a ${name} command shows as "running a command" at work and "ran a command" at rest, never its text`, async () => {
    await browser.viewport(1440, 900);
    const working = await withDoerChat([call]);
    onTestFinished(working.close);
    await expect
      .poll(() => row(working.element, "doer")?.textContent, { timeout: 10_000 })
      .toMatch(/^Doer 1 · build · at work · running a command · /);
    expect(text(working.element, "[data-doer-block]")).toContain("· running a command");
    expect(cardWords(working.element)).not.toMatch(/secret-repo|bun test|Bash|shell/);
    await working.close();

    const resting = await withDoerChat([call], "idle");
    onTestFinished(resting.close);
    await expect
      .poll(() => row(resting.element, "doer")?.textContent, { timeout: 10_000 })
      .toMatch(/^Doer 1 · build · at rest · ran a command · /);
    expect(cardWords(resting.element)).not.toMatch(/secret-repo|bun test|Bash|shell|running/);
  });
}

test("after the doer's plain line, an item with no words, or a message to it, is skipped: the plain line stays", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await withDoerChat([
    { type: "reasoning", text: "" },
    { type: "todo", items: [] },
    // the lead's brief or mail to the doer: not the doer's own line
    { type: "user_message", text: "From the lead: the next leg." },
    // a peer's message, as Paseo's call carries it
    {
      type: "tool_call",
      callId: "peer-1",
      name: "agent_message",
      status: "completed",
      error: null,
      detail: { type: "plain_text", label: "From the lead" },
    },
  ]);
  onTestFinished(close);
  await expect
    .poll(() => row(element, "doer")?.textContent, { timeout: 10_000 })
    .toMatch(/^Doer 1 · build · at work · Doer line 12\. /);
  expect(row(element, "doer")?.textContent).not.toMatch(
    /task_notification|agent_message|reasoning|todo|From the lead/,
  );
});

// the live app (the human, 12-24: "bug, trên app render không đúng này"): a Codex reply starts with "---", and the row
// showed "---" as the doer's line. The line is the first block with words a person reads; a reply with none says nothing
test("a reply that starts with a rule shows its first words, not the rule", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await withDoerChat([
    {
      type: "assistant_message",
      text: "---\n\n**Checked** the build: `bun test` is green.\n\nMore after.",
    },
  ]);
  onTestFinished(close);
  await expect
    .poll(() => row(element, "doer")?.textContent, { timeout: 10_000 })
    .toMatch(/^Doer 1 · build · at work · Checked the build: bun test is green\. · /);
});

test("a reply that is only a ui block, or one still open, says nothing: the line before it stays", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await withDoerChat([
    { type: "assistant_message", text: '```ui\n{"type":"card","title":"Road"}\n```' },
    { type: "assistant_message", text: "<!-- note -->\n\n[road]: https://example.com\n\n* * *" },
    { type: "assistant_message", text: '```app\n{"open": "still' },
  ]);
  onTestFinished(close);
  await expect
    .poll(() => row(element, "doer")?.textContent, { timeout: 10_000 })
    .toMatch(/^Doer 1 · build · at work · Doer line 12\. /);
});

test("a reply that starts with a table shows its head's words, not its rule", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await withDoerChat([
    { type: "assistant_message", text: "| Path | Result |\n| --- | --- |\n| a.ts | OK |" },
  ]);
  onTestFinished(close);
  await expect
    .poll(() => row(element, "doer")?.textContent, { timeout: 10_000 })
    .toMatch(/^Doer 1 · build · at work · Path Result · /);
});

test("wide, on a first visit the brief is folded (slice 3): the doer row shows the doer and leaves the brief folded", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await openMission("/m/mission/pair", {
    missions: [{ ...mission("pair", legs), open: holding }],
    leads: { pair: "idle" },
    doers: { pair: { status: "running" } },
    timelines: { "lead-pair": chatOf("Lead"), "doer-pair": chatOf("Doer") },
    store: memoryStore(),
    brief: "first",
    fill: true,
  });
  onTestFinished(close);

  await expect.poll(() => row(element, "doer"), { timeout: 10_000 }).not.toBeNull();
  expect(element.querySelector("[data-brief-pane]")?.hasAttribute("data-folded")).toBe(true);
  await click(row(element, "doer"));
  await expect
    .poll(() => text(element, "[data-doer-main]"), { timeout: 10_000 })
    .toContain("Doer line 12.");
  expect(element.querySelector("[data-brief-pane]")?.hasAttribute("data-folded")).toBe(true);
});
