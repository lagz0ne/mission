import { expect, test, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";
import type {} from "vite-plus/test/browser-playwright";

import { lines } from "@/paseo/feed";
import { toggleFind } from "@/paseo/find";

import { leg, mission, openMission } from "./mission-screen";

const peer = (text = "Checked the preview.") => ({
  type: "user_message",
  text: "(from the lead of design) " + text,
});

const human = (text: string) => ({
  type: "user_message",
  text,
  messageId: "mission-human-" + text,
});

const reply = (text: string, messageId = "answer") => ({
  type: "assistant_message",
  text,
  messageId,
});

const tool = (name: string, status = "completed") => ({
  type: "tool_call",
  name,
  status,
  callId: name,
  error: null,
  detail: { type: "plain_text", text: "Done." },
});

const row = (item: object, at: number, turnId: string) => ({
  seqStart: at,
  timestamp: new Date(2026, 11, 23, 7, 18 + at * 2).toISOString(),
  item,
  turnId,
});

const entries = (turns: object[][]) => {
  let at = 0;
  return turns.flatMap((turn, n) => turn.map((item) => row(item, ++at, "turn-" + n)));
};

const open = (turns: object[][]) =>
  openMission("/m/mission/design", {
    missions: [mission("design", [leg("preview", "now")])],
    leads: { design: "idle" },
    fill: true,
    timelines: { "lead-design": entries(turns) },
    calls: {
      searchAgentTimeline: () => ({ locations: [{ seq: 2, role: "assistant" }], nextCursor: null }),
    },
  });

test("a question, card, failure, permission or human words keep the entire turn visible even with a mark", async ({
  signal,
}) => {
  const mark = "<!-- quiet -->\n";
  const unsafe = [
    [reply(mark + "Can you approve this?")],
    [reply(mark + "**Approve the deployment.**")],
    [reply("Grant access to the repository so I can continue.")],
    [reply("Permission denied. Deployment stopped.")],
    [reply(mark + "Nothing new.\n**WAITING: human**")],
    [reply(mark + "\x60\x60\x60ui\nCard(1)\n\x60\x60\x60")],
    [tool("Read", "failed")],
    [tool("agent_needs_permission"), reply("Noted.")],
    [human("Keep my words."), reply(mark + "Understood.")],
    [{ type: "error", message: "build failed" }, reply("Noted.")],
    [tool("AskUserQuestion"), reply("Noted.")],
    [reply("One."), tool("Check"), reply("What now?")],
    [peer("<!-- quiet -->\nAgent note."), reply("Please confirm.")],
  ];
  const { element, close } = await open([
    ...unsafe.map((items, n) => [
      peer(),
      ...items.map((item, i) =>
        "messageId" in item && item.type === "assistant_message"
          ? { ...item, messageId: "a" + n + "-" + i }
          : item,
      ),
    ]),
    [human("Next")],
  ]);
  try {
    // Long chats paint the newest rows first. Wait for the first turn, including a mistaken fold.
    while (!signal.aborted && !element.querySelector("[data-at='1'], [data-quiet]")) await frame();

    expect(element.textContent).toContain("Can you approve this?");
    expect(element.querySelector("[data-quiet]")).toBeNull();
    expect(element.textContent).toContain("Keep my words.");

    expect(element.textContent).toContain("Approve the deployment.");
    expect(element.textContent).toContain("Permission denied.");
    expect(element.textContent).toContain("Grant access");
    expect(element.textContent).not.toContain("<!-- quiet -->");
  } finally {
    await close();
  }
});

test("scheduled checks and completed jobs fold but a new request stays visible", async () => {
  await page.viewport(390, 844);
  const { element, close } = await open([
    [human("Keep an eye on the preview."), reply("I’ll check it every hour.", "watch")],
    [
      tool("heartbeat"),
      { ...tool("Bash"), detail: { type: "shell", command: "grep missing notes", exitCode: 1 } },
      tool("Read", "failed"),
      reply("Nothing new for you.", "tick"),
    ],
    [tool("task_notification"), reply("Noted.", "job")],
    [{ ...tool("heartbeat"), callId: "later" }, reply("Can you approve the new preview?", "ask")],
    [human("I’ll review it now.")],
  ]);
  try {
    const summary = () => element.querySelector<HTMLElement>("[data-quiet] summary");
    await expect.poll(() => summary()?.textContent).toContain("2 quiet updates");
    expect(element.textContent).toContain("Can you approve the new preview?");
    expect(element.textContent).not.toContain("Nothing new for you.");
    if (import.meta.env.VITE_SHOT) {
      await document.fonts.ready;
      await page.screenshot({ path: "../../.shots/automatic-390.png" });
    }

    summary()?.click();
    await expect.poll(() => element.textContent).toContain("3 steps · heartbeat, Bash, Read");
    expect(element.textContent).toContain("a job finished");
  } finally {
    await close();
  }
});

const sample = [
  [human("Check the preview on both screens."), reply("I’ll check the phone and desktop layouts.")],
  ...Array.from({ length: 6 }, (_, i) => [
    peer(
      [
        "Phone ready.",
        "Desktop ready.",
        "Verified the header.",
        "No more changes.",
        "Checked the footer.",
        "Review complete.",
      ][i],
    ),
    { type: "reasoning", text: "Reviewing the layout." },
    reply(i === 0 ? "Nothing new for you." : "No changes needed.", "r" + i),
  ]),
  [human("How does it look?"), reply("Both layouts fit. The preview is ready for your review.")],
];

for (const width of [390, 1280]) {
  test("one quiet run replaces six complete turns at " + width, async () => {
    await page.viewport(width, 844);
    const { element, close } = await open(sample);
    const shot = async (label: string) => {
      if (import.meta.env.VITE_SHOT) {
        await document.fonts.ready;
        await page.screenshot({ path: "../../.shots/quiet-turns/" + width + "-" + label + ".png" });
      }
    };
    try {
      await expect.poll(() => element.textContent).toContain("Both layouts fit.");
      const rows = () => element.querySelectorAll("[data-at]").length;
      const group = () => element.querySelector<HTMLDetailsElement>("[data-quiet]");
      await expect.poll(() => group()?.textContent).toContain("6 quiet updates");
      expect(rows()).toBe(4);
      await shot("after");

      const summary = group()?.querySelector("summary");
      if (!summary) throw Error("Missing quiet run");
      expect(summary.scrollWidth).toBeLessThanOrEqual(summary.clientWidth);
      await userEvent.click(summary);
      await expect.poll(rows).toBe(22);
      expect(element.textContent).toContain("Nothing new for you.");
      expect(element.querySelectorAll("[data-quiet] [data-steps]")).toHaveLength(6);
      await userEvent.click(summary);
      await expect.poll(rows).toBe(4);
    } finally {
      await close();
    }
  });
}

test("Find opens a single quiet turn and copy and fork use the reply without its mark", async () => {
  const { element, close, tab } = await open([
    [peer(), reply("<!-- quiet -->\nStill quiet.")],
    [human("Next")],
  ]);
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  try {
    await expect.poll(() => element.textContent).toContain("1 quiet update");
    expect(tab.run(toggleFind, { input: { agent: "lead-design" } })).toMatchObject({
      kind: "opened",
    });
    await expect.poll(() => element.querySelector('[name="query"]')).not.toBeNull();
    const input = element.querySelector<HTMLInputElement>('[name="query"]');
    if (!input) throw Error("Missing find");

    await userEvent.fill(input, "Still quiet");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => element.querySelector("[data-quiet][open] [data-at='2']"))
      .not.toBeNull();
    await expect.poll(() => CSS.highlights.get("find")?.size).toBe(1);

    await userEvent.keyboard("{Escape}");
    expect(element.querySelector("[data-quiet] [aria-label='Fork from here']")).toBeTruthy();
    const copy = element.querySelector<HTMLButtonElement>("[data-quiet] [aria-label='Copy reply']");
    if (!copy) throw Error("Missing copy");
    await userEvent.click(copy);
    expect(write).toHaveBeenCalledWith("Still quiet.");
  } finally {
    write.mockRestore();
    await close();
  }
});

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

async function streaming(turns: object[][]) {
  const chat = await open(turns);
  chat.leadsNow({ design: "running" });
  const listener = () => chat.stream.get("lead-design");
  await expect.poll(listener).toBeTruthy();
  let seq = entries(turns).length;

  const send = (type: string, item?: object, turnId = "turn-0") => {
    const event = { type, provider: "claude", turnId, item };
    const entry = row(item ?? {}, ++seq, turnId);
    listener()?.(
      JSON.parse(
        JSON.stringify({
          type: "agent_stream",
          payload: { agentId: "lead-design", event, seq, epoch: "e1", timestamp: entry.timestamp },
        }),
      ),
    );
  };
  const done = async () => {
    await frame();
    await frame();
    await frame();
  };
  return { ...chat, send, done };
}

test("a live answer stays visible until completion, joins an open fold and never folds a permission or failed turn", async () => {
  const { element, send, done, close } = await streaming([[peer()]]);
  const fold = () => element.querySelector<HTMLDetailsElement>("[data-quiet]");
  try {
    await expect.poll(() => element.textContent).toContain("Checked the preview");
    send("timeline", reply("<!-- qui"));
    await done();
    expect(element.textContent).not.toContain("<!-- qui");
    send("timeline", reply("et -->\nWorking."));
    await expect.poll(() => element.textContent).toContain("Working.");
    expect(fold()).toBeNull();
    send("turn_completed");
    await expect.poll(() => fold()?.textContent).toContain("1 quiet update");

    const first = fold();
    first?.querySelector("summary")?.click();
    await expect.poll(() => element.textContent).toContain("Working.");
    send("timeline", peer(), "next");
    send("timeline", reply("Noted.", "another"), "next");
    send("turn_completed", undefined, "next");
    await expect.poll(() => fold()?.textContent).toContain("2 quiet updates");
    expect(fold()).toBe(first);
    expect(fold()?.open).toBe(true);

    for (const reason of ["permission_requested", "turn_failed", "turn_canceled"]) {
      send("timeline", peer(), reason);
      send("timeline", reply("Noted. Visible " + reason, reason), reason);
      send(reason, undefined, reason);
      if (reason === "permission_requested") send("turn_completed", undefined, reason);

      await done();
      expect(fold()?.textContent).not.toContain(reason);
      expect(element.textContent).toContain("Visible " + reason);
    }
  } finally {
    await close();
  }
});

test("closed history mounts only the human rows and the two runs on different days", async () => {
  const turns = Array.from({ length: 80 }, (_, at) => [peer(), reply("No changes.", "r" + at)]);
  const items = entries([...turns, [human("Current")]]);
  for (const entry of items.slice(0, 80)) entry.timestamp = "2026-12-21T07:45:00Z";
  const { element, close } = await openMission("/m/mission/design", {
    missions: [mission("design", [])],
    leads: { design: "idle" },
    fill: true,
    timelines: { "lead-design": items },
  });
  try {
    await expect.poll(() => element.querySelectorAll("[data-quiet]").length).toBe(2);
    expect(element.querySelectorAll("[data-at]")).toHaveLength(1);
    expect(element.querySelectorAll("[data-chat-day]").length).toBe(2);
    expect(element.querySelector("[data-quiet]")?.textContent).toContain("40 quiet updates");
  } finally {
    await close();
  }
});

test("finishing while reading inside leaves the turn open and the same words in place", async () => {
  await page.viewport(390, 844);
  const messages = Array.from({ length: 22 }, (_, n) =>
    reply("Noted. Update " + n + " is ready for review on the phone and the desktop.", "r" + n),
  );
  const { element, close, send, done } = await streaming([[peer(), ...messages]]);
  const anchor = () => element.querySelector<HTMLElement>("[data-at='11']");
  try {
    await expect.poll(anchor).not.toBeNull();
    anchor()?.scrollIntoView({ block: "center" });
    await done();
    const top = anchor()?.getBoundingClientRect().top ?? 0;
    send("turn_completed");
    await done();

    expect(element.querySelector("[data-quiet][open]")).toBeTruthy();
    expect(Math.abs((anchor()?.getBoundingClientRect().top ?? 0) - top)).toBeLessThan(2);

    element.querySelector<HTMLElement>("[data-quiet] summary")?.click();
    await expect.poll(() => element.querySelector("[data-quiet] [data-at]")).toBeNull();
  } finally {
    await close();
  }
});

test("a linked lead, a doer and a project chat fold the same coordination turn", async () => {
  const items = entries([
    [
      {
        type: "user_message",
        text: "Coordination from the lead of design/web for design/test (plain, no human mandate).\nReady.",
      },
      reply("Nothing new."),
    ],
    [human("Next")],
  ]);
  const base = {
    missions: [mission("design", [])],
    fill: true,
    timelines: { "doer-design": items, "project-chat": items },
  };
  const project = {
    agent: {
      id: "project-chat",
      title: "Project",
      status: "idle",
      provider: "claude",
      workspaceId: "w1",
      cwd: "/repo",
      createdAt: "2026-12-11T10:00:00Z",
      updatedAt: "2026-12-11T12:00:00Z",
      labels: { role: "lead", project: "mission", mission: "reporter" },
      metadata: { mission: { key: "mission/reporter" } },
      pendingPermissions: [],
    },
    project: { projectName: "mission" },
  };

  const reporters = [project];
  for (const [path, options] of [
    ["/m/mission/design", { farLeads: { design: "idle" }, farTimelines: { "far-design": items } }],
    ["/agents/doer-design", { doers: { design: "idle" }, leads: { design: "idle" } }],
    ["/m/mission/reporter", { reporters }],
  ] as const) {
    const { element, close } = await openMission(path, { ...base, ...options });
    try {
      await expect
        .poll(() => element.querySelector("[data-quiet]")?.textContent)
        .toContain("1 quiet update");
      expect(element.querySelector("[aria-label='Rewind to before this message']")).toBeTruthy();
    } finally {
      await close();
    }
  }
});

test("an open run keeps the same line when earlier history joins it", async () => {
  const { element, close, tab } = await open([[peer(), reply("Noted. Later.")], [human("Next")]]);
  const group = () => element.querySelector<HTMLDetailsElement>("[data-quiet]");
  try {
    await expect.poll(group).not.toBeNull();
    const first = group();
    first?.querySelector("summary")?.click();
    await expect.poll(() => element.textContent).toContain("Later.");

    tab.controller(lines).setMany(
      [peer(), reply("Noted. Earlier.")].map((item, i) =>
        JSON.parse(
          JSON.stringify({
            agent: "lead-design",
            id: String(i - 1),
            at: i - 1,
            time: row(item, i, "prior").timestamp,
            item,
            phase: "complete",
            turn: "prior",
          }),
        ),
      ),
    );

    await expect.poll(() => group()?.textContent).toContain("2 quiet updates");
    expect(group()).toBe(first);
    expect(group()?.textContent).toContain("Earlier.");
  } finally {
    await close();
  }
});

test("a quiet turn within one displayed minute gives the time once", async () => {
  const items = entries([[peer(), reply("Noted.")], [human("Next")]]);
  const start = new Date(2026, 11, 22, 17, 5, 2);
  for (const entry of items) {
    entry.timestamp = new Date(start.getTime() + entry.seqStart * 1000).toISOString();
  }

  const { element, close } = await openMission("/m/mission/design", {
    missions: [mission("design", [])],
    leads: { design: "idle" },
    fill: true,
    timelines: { "lead-design": items },
  });
  try {
    await expect.poll(() => element.textContent).toContain("1 quiet update");
    expect(element.querySelector("[data-quiet] summary")?.textContent).toBe(
      "1 quiet update · " + start.toLocaleTimeString([], { timeStyle: "short" }),
    );
  } finally {
    await close();
  }
});

test("a quiet turn that crosses local midnight names both days even with a trailing step", async () => {
  const items = entries([[peer(), reply("Noted."), tool("Read")], [human("Next")]]);
  const start = new Date(2026, 11, 22, 23, 58);
  const end = new Date(2026, 11, 23, 0, 2);
  for (const entry of items) entry.timestamp = (entry.seqStart === 1 ? start : end).toISOString();

  const { element, close } = await openMission("/m/mission/design", {
    missions: [mission("design", [])],
    leads: { design: "idle" },
    fill: true,
    timelines: { "lead-design": items },
  });
  try {
    await expect.poll(() => element.textContent).toContain("1 quiet update");
    const label = element.querySelector("[data-quiet] summary")?.textContent;
    for (const date of [start, end]) {
      expect(label).toContain(date.toLocaleDateString([], { month: "short", day: "numeric" }));
      expect(label).toContain(date.toLocaleTimeString([], { timeStyle: "short" }));
    }
  } finally {
    await close();
  }
});

test("quiet summaries follow the shared clock when a zone change joins two days and midnight passes", async () => {
  const device = cdp();
  await device.send("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-03-02T12:00:00Z"));

  const first = "2026-03-01T23:56:00Z";
  const last = "2026-03-02T00:03:00Z";
  const items = entries([
    [peer(), reply("Noted.", "first")],
    [peer(), reply("Noted.", "second")],
    [human("Next")],
  ]);
  for (const entry of items) entry.timestamp = entry.seqStart < 3 ? first : last;
  try {
    const { element, close } = await openMission("/m/mission/design", {
      missions: [mission("design", [])],
      leads: { design: "idle" },
      fill: true,
      timelines: { "lead-design": items },
    });
    try {
      const summaries = () =>
        [...element.querySelectorAll("[data-quiet] summary")].map((one) => one.textContent);
      const days = () =>
        [...element.querySelectorAll("[data-chat-day]")].map((one) => one.textContent);
      await expect.poll(summaries).toHaveLength(2);
      expect(days()).toEqual(["Yesterday", "Today"]);

      await device.send("Emulation.setTimezoneOverride", { timezoneId: "Europe/Paris" });
      document.dispatchEvent(new Event("visibilitychange"));
      const time = (at: string) => new Date(at).toLocaleTimeString([], { timeStyle: "short" });
      await expect
        .poll(summaries)
        .toEqual(["2 quiet updates · " + time(first) + " to " + time(last)]);
      expect(days()).toEqual([]);

      vi.setSystemTime(new Date("2026-03-03T00:01:00Z"));
      document.dispatchEvent(new Event("visibilitychange"));
      await expect.poll(days).toEqual(["Yesterday"]);
      expect(summaries()).toHaveLength(1);
    } finally {
      await close();
    }
  } finally {
    vi.useRealTimers();
    await device.send("Emulation.setTimezoneOverride", { timezoneId: "" });
  }
});

test.each(["heartbeat", "task_notification"])(
  "%s starts a new fold at the first timed row",
  async (name) => {
    const today = new Date();
    today.setHours(0, 3, 0, 0);
    const earlier = new Date(today);
    earlier.setMinutes(-2);
    const later = new Date(today);
    later.setMinutes(12);
    const items = entries([
      [peer(), reply("Noted.", "before")],
      [tool(name), tool("Read"), reply("Nothing new.", "first")],
      [peer(), reply("Noted.", "last")],
      [human("Next")],
    ]);
    for (const item of items) {
      item.timestamp = (
        item.seqStart < 3 ? earlier : item.seqStart < 6 ? today : later
      ).toISOString();
    }

    const { element, close } = await openMission("/m/mission/design", {
      missions: [mission("design", [])],
      leads: { design: "idle" },
      fill: true,
      timelines: { "lead-design": items },
    });
    try {
      const days = () =>
        [...element.querySelectorAll("[data-chat-day]")].map((day) => day.textContent);
      await expect.poll(() => element.querySelector("[data-quiet]")).toBeTruthy();
      expect(days()).toEqual(["Yesterday", "Today"]);
      const summaries = element.querySelectorAll<HTMLElement>("[data-quiet] summary");
      expect(summaries).toHaveLength(2);
      const time = (date: Date) => date.toLocaleTimeString([], { timeStyle: "short" });
      expect(summaries.item(1).textContent).toBe(
        "2 quiet updates · " + time(today) + " to " + time(later),
      );

      summaries.item(1).click();
      await expect.poll(() => element.textContent).toContain("Nothing new.");
      expect(days()).toEqual(["Yesterday", "Today"]);
    } finally {
      await close();
    }
  },
);

test("a lead chat folds a marked reply after a permission prompt", async () => {
  const { element, close } = await open([
    [tool("agent_needs_permission"), reply("<!-- quiet -->\nNothing new for you.")],
    [peer(), tool("mcp__paseo__list_pending_permissions"), reply("<!-- quiet -->\nStill nothing new.")],
    [human("Next")],
  ]);
  try {
    await expect
      .poll(() => element.querySelector("[data-quiet]")?.textContent)
      .toContain("2 quiet updates");
    expect(element.textContent).not.toContain("Nothing new for you.");
    expect(element.textContent).not.toContain("Still nothing new.");
  } finally {
    await close();
  }
});

test("a last-line quiet mark never shows while it streams and after", async () => {
  const { element, send, done, close } = await streaming([[peer()]]);
  const fold = () => element.querySelector<HTMLDetailsElement>("[data-quiet]");
  try {
    await expect.poll(() => element.textContent).toContain("Checked the preview");
    send("timeline", reply("Working on it.\n<!-- qui"));
    await done();
    expect(element.textContent).not.toContain("<!--");
    expect(element.textContent).toContain("Working on it.");

    send("timeline", reply("et -->"));
    await done();
    expect(element.textContent).not.toContain("<!--");
    expect(element.textContent).toContain("Working on it.");

    send("turn_completed");
    await expect.poll(() => fold()?.textContent).toContain("1 quiet update");
    expect(element.textContent).not.toContain("<!--");
    fold()?.querySelector("summary")?.click();
    await expect.poll(() => element.textContent).toContain("Working on it.");
    expect(element.textContent).not.toContain("<!--");
  } finally {
    await close();
  }
});
