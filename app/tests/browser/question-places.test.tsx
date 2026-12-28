import { act } from "react";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { messages, readMessage, undoQuestions } from "@/board/questions";
import { marks } from "@/paseo/find";

import { chatLog } from "./chat-log";
import { answeredAt, click, leg, mission } from "./mission-screen";
import { cache, chat, kept, openChat, release, shot, wait } from "./question-side";

// The human's questions in each kind of chat: a doer's, Project chat, a lead on a linked host, a mission whose lead is
// new; and what shows when a send fails, or a message can not be read.

/** A question, a message of another sender, and a reply that says it answers the question. */
const paired = (text = "It keeps the keys.") => {
  const log = chat();
  log.ask("a", cache);
  log.peer();
  log.say("<!-- answers: what does the cache keep after a restart -->\n" + text);
  log.ends();

  return log;
};

/** A question that stands. */
const stands = () => {
  const log = chat();
  log.ask("a", cache);
  log.peer();
  return log;
};

const doer = (screen: Awaited<ReturnType<typeof openChat>>) =>
  screen.last('[data-lead-chat] [data-work-row="doer"]');

test("390: a doer's chat has its own questions, not the lead's, full screen over it", async () => {
  const screen = await openChat(stands(), {
    doers: { app: "idle" },
    logs: { " lead-app": chat(), " doer-app": stands() },
  });

  await expect.poll(() => doer(screen), wait).toBeTruthy();
  expect(screen.chip()).toBeUndefined();
  await click(doer(screen));
  await expect.poll(screen.says, wait).toEqual(["pinned", "Your questions1"]);
  expect(screen.chip()?.closest("[data-doer-full]")).toBeTruthy();
  await click(screen.chip());
  expect(screen.rows("Your questions")).toEqual([cache]);
  await shot("doer-390");
  await click(screen.button("Unpin"));
  await expect.poll(screen.says, wait).toEqual(["unpinned", "Unpinned1"]);
});

test("1280: a doer in the main place: its questions with the asks; Esc shuts the panel, then goes to the lead", async () => {
  const screen = await openChat(
    paired(),
    { doers: { app: "idle" }, logs: { " lead-app": paired(), " doer-app": stands() } },
    [1400, 900],
  );

  await expect.poll(screen.says, wait).toEqual(["unpinned", "Unpinned1New answer"]);
  await click(doer(screen));
  await expect
    .poll(() => screen.last("[data-doer-main] [data-question-chip]")?.textContent, wait)
    .toBe("Your questions1");
  await click(screen.last("[data-doer-main] [data-question-chip]"));
  expect(screen.last("[data-doer-main] [data-question-row]")?.textContent).toContain(
    "No answer yet",
  );
  await userEvent.keyboard("{Escape}");
  expect(screen.panel()).toBeUndefined();
  expect(screen.element.querySelector("[data-doer-main]")).toBeTruthy();
});

test("Project chat keeps the questions typed there", async () => {
  const log = paired();
  const reporter = {
    agent: {
      id: "full-id",
      title: "Project chat",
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

  const screen = await openChat(
    log,
    { reporters: [reporter], logs: { " full-id": log } },
    [390, 844],
    "/m/mission/reporter",
  );
  await expect.poll(screen.says, wait).toEqual(["unpinned", "Unpinned1New answer"]);
  await click(screen.chip());
  await expect.poll(() => screen.row(cache)?.textContent, wait).toContain("It keeps the keys.");
});

test("a lead on a linked host: its chat is read there, and so is the answer", async () => {
  const screen = await openChat(chat(), {
    leads: {},
    farLeads: { app: "idle" },
    logs: { "srv-far far-app": paired() },
  });
  await expect.poll(screen.says, wait).toEqual(["unpinned", "Unpinned1New answer"]);
  await click(screen.chip());
  await expect.poll(() => screen.row(cache)?.textContent, wait).toContain("It keeps the keys.");
});

test("a new lead on the mission: the old lead's question is there, and its place opens in the old chat", async () => {
  const questions = kept();
  const old = paired();
  const first = await openChat(old, { questions });
  await expect.poll(first.says, wait).toEqual(["unpinned", "Unpinned1New answer"]);
  await first.close();

  // the same mission, now with a lead on the linked host
  const now = chat();
  now.ask("b", release);
  now.peer();
  const screen = await openChat(old, {
    questions,
    leads: {},
    farLeads: { app: "idle" },
    logs: { " lead-app": old, "srv-far far-app": now },
  });
  await expect.poll(screen.says, wait).toEqual(["pinned", "Your questions1New answer"]);
  const reads = old.state.reads;
  await click(screen.chip());
  const row = screen.panel()?.querySelector<HTMLElement>('ol[aria-label="Unpinned"] button');
  await click(row);
  // the old lead is gone: a read could start it, so its words are read only when the human goes there
  await expect
    .poll(() => screen.row(cache)?.textContent, wait)
    .toContain("It has an answer. That agent is closed.");
  expect(screen.row(cache)?.querySelectorAll("[data-question-open] button")).toHaveLength(1);
  expect(old.state.reads).toBe(reads);
  await click(screen.button("Read it in the chat"));
  await expect.poll(() => screen.router.state.location.pathname, wait).toBe("/agents/lead-app");
  const seq = old.entries.at(-1)?.seqStart;
  await expect
    .poll(() => screen.element.querySelector(`[data-at="${seq}"]`)?.checkVisibility(), wait)
    .toBe(true);
});

test("a send that fails, and an answer to the lead that fails or is not confirmed, clear nothing", async () => {
  const screen = await openChat(stands(), {
    missions: [mission("app", [leg("logo", "ask", "Which logo?")])],
  });
  await expect.poll(screen.says, wait).toEqual(["pinned", "Your questions1"]);
  const send = async (selector: string, words: string) => {
    const box = [...screen.element.querySelectorAll<HTMLTextAreaElement>(selector)].at(-1);
    if (!box) throw new Error("no box");
    box.value = words;
    await act(async () => box.form?.requestSubmit());
  };
  const ask = () => screen.last("[data-ask-bar] [data-ask='logo'] button");

  // the answer is on the leg and did not reach the lead (a text that ends "unsent" fails)
  await click(ask());
  await send("[data-ask-panel='logo'] textarea", "The round one, unsent");
  const panel = () => screen.element.querySelector("[data-ask-panel='logo']")?.textContent;
  await expect.poll(panel, wait).toContain("not sent");
  expect(ask()?.textContent).toBe("logo waits on you · Answer");
  expect(screen.says()).toEqual(["pinned", "Your questions1"]);

  // confirmed: it does not wait on the human; the human's own question still has no answer
  await send("[data-ask-panel='logo'] textarea", "The round one");
  await expect.poll(() => ask()?.textContent, wait).toBe("logo waits on the leadAnswered");
  expect(screen.says()).toEqual(["pinned", "Your questions1"]);
});

test("an answer the server does not take leaves the lead's question standing", async () => {
  const screen = await openChat(stands(), {
    missions: [
      mission("app", [
        leg("logo", "ask", "Which logo?"),
        leg("name", "ask", "Which name?", { answered: answeredAt }),
      ]),
    ],
    answerRefuses: "The ledger is locked",
  });
  const ask = (name: string) =>
    screen.last(`[data-ask-bar] [data-ask='${name}'] button`)?.textContent;

  await expect.poll(() => ask("logo"), wait).toBe("logo waits on you · Answer");
  await click(screen.last("[data-ask-bar] [data-ask='logo'] button"));
  const box = [
    ...screen.element.querySelectorAll<HTMLTextAreaElement>("[data-ask-panel='logo'] textarea"),
  ].at(-1);
  if (!box) throw new Error("no box");
  box.value = "The round one";
  await act(async () => box.form?.requestSubmit());
  await expect
    .poll(() => screen.element.querySelector("[data-ask-panel='logo']")?.textContent, wait)
    .toContain("The ledger is locked");
  expect([ask("logo"), ask("name")]).toEqual([
    "logo waits on you · Answer",
    "name waits on the leadAnswered",
  ]);
  expect(screen.says()).toEqual(["pinned", "Your questions1"]);
});

test("the mark never shows: not in the chat, a copy, a doer's line or a message between agents; in the middle or in code it is text", async () => {
  const log = chatLog(Date.now() - 3_600_000);
  log.ask("a", cache);
  log.say("<!-- answers: what does the cache keep after a restart -->\nIt keeps the keys.");
  log.ends();
  log.peer({ turn: "t2" });
  const peer = log.entries.at(-1);
  if (peer) {
    peer.item = {
      type: "user_message",
      text: "(from the lead of x/y) <!-- answers: what does the cache -->\nReady.",
    };
  }
  log.say("Write it so:\n\n`<!-- answers: what does the cache keep -->`", { turn: "t2" });
  log.ends("t2");
  const other = chat();
  other.say("<!-- quiet -->\n<!-- answers: what does the cache keep -->\nDoer is done.");
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  onTestFinished(() => write.mockRestore());
  const screen = await openChat(log, {
    doers: { app: "idle" },
    logs: { " lead-app": log, " doer-app": other },
  });
  await expect
    .poll(() => screen.last("[data-doer-line]")?.textContent ?? screen.element.textContent, wait)
    .toContain("Doer is done.");
  const said = screen.element.querySelector("[data-chat-scroll]")?.textContent ?? "";
  expect(said).toContain("It keeps the keys.");
  // the one in code is what the lead wrote about; no other one shows
  expect(said.match(/answers:/g)).toHaveLength(1);
  expect(said).toContain("Write it so:");

  await click(screen.element.querySelector<HTMLElement>('[aria-label="Copy reply"]'));
  await expect.poll(() => write.mock.calls[0]?.[0]).toBe("It keeps the keys.");
  // two replies, one mark that counts: one answer
  await expect.poll(screen.says, wait).toEqual(["unpinned", "Unpinned1New answer"]);
});

test("a long question is read whole from the chat; one the chat can not give says so, and can be tried again", async () => {
  const long =
    "What does the cache keep? " +
    "It is about the keys and their times. ".repeat(12) +
    "Say it in one line.";
  const log = chat();
  log.ask("a", long);
  log.peer();
  const screen = await openChat(log);
  await expect.poll(screen.says, wait).toEqual(["pinned", "Your questions1"]);
  const text = () => screen.panel()?.querySelector("[data-question-text]")?.textContent;
  screen.timelineFails.add("lead-app");
  await click(screen.chip());
  await expect.poll(text, wait).toBe("The chat could not be read. Try again");
  screen.timelineFails.clear();
  await click(screen.button("Try again"));
  await expect.poll(text, wait).toBe(long);

  // the human went back to before it, and the server did not look yet
  await click(screen.chip());
  expect(screen.panel()).toBeUndefined();
  expect(await screen.tab.run(undoQuestions, { input: { chat: "mission/app" } })).toBe("none");
});

test("a message that is not in the chat any more says so", async () => {
  const log = paired();
  const screen = await openChat(log);

  await expect.poll(screen.says, wait).toEqual(["unpinned", "Unpinned1New answer"]);
  log.rewind(log.entries.at(-1)?.seqStart ?? 0);
  await click(screen.chip());
  await expect
    .poll(() => screen.row(cache)?.textContent, wait)
    .toContain("This message is not in the chat any more.");
});

test("a later reply changes no pair; a tab keeps the 50 messages it read last, each by its place and its epoch", async () => {
  const log = paired("It keeps the keys.");
  log.ask("b", release, { turn: "t2" });
  log.say("<!-- answers: what does the cache keep after a restart -->\nIt keeps the times too.", {
    turn: "t2",
  });
  log.ends("t2");

  const screen = await openChat(log);
  await expect.poll(screen.says, wait).toEqual(["unpinned", "Unpinned1New answer"]);
  await click(screen.chip());
  const answer = () => screen.row(cache)?.querySelector("[data-question-answer]")?.textContent;
  await expect.poll(answer, wait).toContain("It keeps the keys.");
  expect(answer()).not.toContain("times too");

  const keys = () =>
    screen.tab
      .controller(messages)
      .get()
      .map((one) => one.key);
  // a number means another line once Paseo numbers the chat anew
  expect(keys()).toContain(" lead-app e1 15");
  const read = (at: number) => {
    const place = { agent: "lead-app", server: "", epoch: "e1", seq: 15 };
    return screen.tab.run(readMessage, { input: { ...place, key: `${at}` } });
  };
  for (let at = 1; at <= 60; at++) expect(await read(at)).toBe("read");
  expect(keys()).toEqual(Array.from({ length: 50 }, (_, at) => `${at + 11}`));
  // also when many are read at once, and come back late
  await Promise.all(Array.from({ length: 70 }, (_, at) => read(100 + at)));
  expect(keys()).toHaveLength(50);
});

test("a lead that is closed: opening its question reads nothing of its chat, here and on a linked host", async () => {
  for (const [agent, given] of [
    ["lead-app", (status: string) => ({ leads: { app: status } })],
    ["far-app", (status: string) => ({ leads: {}, farLeads: { app: status } })],
  ] as const) {
    const log = paired();
    const questions = kept();
    const logs = { " lead-app": log, "srv-far far-app": log };
    const first = await openChat(log, { ...given("idle"), questions, logs });
    await expect.poll(first.says, wait).toEqual(["unpinned", "Unpinned1New answer"]);
    await first.close();

    const screen = await openChat(log, { ...given("closed"), questions, logs });
    await expect.poll(screen.says, wait).toEqual(["unpinned", "Unpinned1New answer"]);
    const read = vi.fn();
    const { page } = log;
    log.page = (limit, after, before) => {
      if (limit === 1) read(agent);
      return page(limit, after, before);
    };
    await click(screen.chip());
    await expect.poll(() => screen.row(cache)?.textContent, wait).toContain("Read it in the chat");
    expect(read).not.toHaveBeenCalled();
    await screen.close();
  }
});

test("a jump to a place of another epoch goes nowhere; find, which has none, still goes to the nearest line", async () => {
  const screen = await openChat(paired());
  await expect.poll(screen.says, wait).toEqual(["unpinned", "Unpinned1New answer"]);
  const moved = vi.spyOn(Element.prototype, "scrollIntoView");
  onTestFinished(() => moved.mockRestore());
  const mark = await screen.tab.resolve(marks);
  const nowhere = Promise.resolve({ jump: async () => false });
  const frames = () => new Promise((done) => setTimeout(done, 100));

  mark.go(nowhere, { kind: "found", seq: 3, epoch: "e9" }, "", "lead-app");
  await frames();
  expect(moved).not.toHaveBeenCalled();
  mark.go(nowhere, { kind: "found", seq: 3 }, "", "lead-app");
  await frames();
  expect(moved).toHaveBeenCalled();
});
