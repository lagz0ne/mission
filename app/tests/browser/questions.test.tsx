import { createScope } from "@tinkered/core";
import { memory } from "@tinkered/core/testing";
import { act } from "react";
import { expect, onTestFinished, test } from "vite-plus/test";

import { board } from "@/board";

import { click } from "./mission-screen";
import { cache, chat, kept, openChat, release, shot, wait } from "./question-side";

// The human's own questions over a chat's message box (the human, 12-28: "make sure those questions and answered are
// pinned", then "answered question should be moved to unpinned"). The server here keeps them as the app's does: it reads
// the chat as its agent moves. A second screen on the same files is the page after a restart of the server.

/** Two questions, the second steered into the turn of the first. */
const two = () => {
  const log = chat();
  log.ask("a", cache);
  log.call("Read");
  log.ask("b", release);
  return log;
};

const answer = "The keys and their times.\n\n- **Keys**: all\n- Times: all";
const marked = "<!-- answers: what does the cache keep after a restart -->\n" + answer;

test("two questions, one gets its answer: that pair leaves the pins by itself, the other stands; the same after a reopen", async () => {
  const log = two();
  const questions = kept();
  const screen = await openChat(log, { questions, leads: { app: "running" } });
  const { says, chip, rows, row, panel, element } = screen;
  await expect.poll(says, wait).toEqual(["pinned", "Your questions2"]);
  await click(chip());
  expect(rows("Your questions")).toEqual([release, cache]);
  expect(rows("Unpinned")).toEqual([]);
  // the newest is open
  expect(row(release)?.textContent).toContain("No answer yet");
  await shot("b-before-390");

  // while the reply is written nothing moves, and its mark does not show
  log.say("<!-- answers: what does");
  screen.tell();
  log.grow(marked);
  await act(async () => screen.tell());
  await expect
    .poll(() => element.querySelector("[data-chat-scroll]")?.textContent, wait)
    .toContain("The keys and their times.");
  expect(element.textContent).not.toContain("answers:");
  expect(rows("Your questions")).toEqual([release, cache]);

  log.ends();
  await act(async () => {
    screen.tell("lead-app", "turn_completed");
    screen.leadsNow({ app: "idle" });
  });
  await expect.poll(() => rows("Unpinned"), wait).toEqual([cache]);
  expect(rows("Your questions")).toEqual([release]);
  expect(says()).toEqual(["pinned", "Your questions1New answer"]);
  // that reply names the other question, so this one has none yet
  expect(row(release)?.textContent).toContain("No answer yet");
  await shot("b-after-390");

  // the server has it: a page on the same files, later
  await screen.close();
  const again = await openChat(log, { questions });
  await expect.poll(again.says, wait).toEqual(["pinned", "Your questions1New answer"]);
  await click(again.chip());
  expect(again.rows("Your questions")).toEqual([release]);
  expect(again.rows("Unpinned")).toEqual([cache]);
  await click(again.row(cache)?.querySelector("button"));
  // the whole answer, drawn as the chat draws it, with no mark
  await expect
    .poll(
      () => again.row(cache)?.querySelector("[data-question-answer] li strong")?.textContent,
      wait,
    )
    .toBe("Keys");
  expect(again.row(cache)?.textContent).not.toContain("answers:");
  // read: its mark goes, at the server too
  await expect.poll(() => again.row(cache)?.querySelector("[data-fresh]"), wait).toBeNull();
  expect(questions.files.get("mission%2Fapp")).toContain('"seen":"lead-app');

  // one tap to its place in the chat
  await click(again.button("Answer in chat"));
  expect(again.panel()).toBeUndefined();
  const seq = log.entries.at(-1)?.seqStart;
  await expect
    .poll(() => again.element.querySelector(`[data-at="${seq}"]`)?.checkVisibility(), wait)
    .toBe(true);
  expect(panel()).toBeUndefined();
});

test("a plain question and its answer add nothing; a message after it shows the pair, in Unpinned, which is no pin", async () => {
  const log = chat();
  log.ask("a", cache);
  log.say(answer);
  log.ends();
  const questions = kept();
  const screen = await openChat(log, { questions });
  await expect
    .poll(() => questions.files.get("mission%2Fapp"), wait)
    .toContain('"id":"mission-human-a"');
  expect(screen.chip()).toBeUndefined();

  log.peer({ turn: "t2" });
  log.say("Noted.", { turn: "t2" });
  log.ends("t2");
  await act(async () => screen.leadsNow({ app: "running" }));
  await expect.poll(screen.says, wait).toEqual(["unpinned", "Unpinned1New answer"]);
  const look = getComputedStyle(screen.chip() ?? screen.element);
  expect([look.borderTopColor, look.backgroundColor]).toEqual([
    "rgba(0, 0, 0, 0)",
    "rgba(0, 0, 0, 0)",
  ]);
  expect(screen.chip()?.querySelector("svg")).toBeNull();
  await shot("only-unpinned-390");

  // alone, it is open at once: question and answer
  await click(screen.chip());
  await expect
    .poll(
      () => screen.row(cache)?.querySelector("[data-question-answer] li strong")?.textContent,
      wait,
    )
    .toBe("Keys");
  await expect.poll(screen.says, wait).toEqual(["unpinned", "Unpinned1"]);
  await shot("answer-390");
});

test("a reply to another message clears nothing: the question stands and opens the chat at the reply", async () => {
  const log = chat();
  log.ask("a", cache);
  log.peer();
  log.say("Ready is good.");
  log.ends();

  const screen = await openChat(log);
  await expect.poll(screen.says, wait).toEqual(["pinned", "Your questions1"]);
  await click(screen.chip());
  expect(screen.row(cache)?.textContent).toContain("No matched answer");
  expect(screen.panel()?.querySelector("[data-question-answer]")).toBeNull();
  await click(screen.button("See the reply after it"));
  expect(screen.panel()).toBeUndefined();
  expect(screen.last("[data-found], [data-at]")?.textContent).toContain("Ready is good.");
});

test("by hand: Unpin and Unpin all with one Undo, seen on a second device; a server that can not write says so", async () => {
  const log = two();
  const questions = kept();
  const screen = await openChat(log, { questions, leads: { app: "running" } });
  await expect.poll(screen.says, wait).toEqual(["pinned", "Your questions2"]);

  // another tab of this server
  const other = await createScope({
    capsules: [memory.client({ peer: screen.server }), board.live({ read: memory.client })],
  }).ready;
  onTestFinished(async () => void (await other.close()));
  const there = other.resolve(board.live.questions.of({ chat: "mission/app" }));
  onTestFinished(there.watch(() => undefined));
  const pinned = () =>
    there
      .get()
      ?.questions.filter((one) => one.pinned)
      .map((one) => one.text);
  await expect.poll(pinned).toEqual([release, cache]);

  await click(screen.chip());
  await click(screen.button("Unpin", screen.row(release)));
  await expect.poll(() => screen.rows("Unpinned"), wait).toEqual([release]);
  await expect.poll(pinned).toEqual([cache]);
  await click(screen.button("Undo", screen.element));
  await expect.poll(() => screen.rows("Your questions"), wait).toEqual([release, cache]);

  await click(screen.button("Unpin all"));
  await expect.poll(screen.says, wait).toEqual(["unpinned", "Unpinned2"]);
  await expect.poll(pinned).toEqual([]);
  expect(screen.last("[data-question-undo]")?.textContent).toBe("2 unpinnedUndo");
  await click(screen.button("Undo", screen.element));
  await expect.poll(screen.says, wait).toEqual(["pinned", "Your questions2"]);

  questions.down = true;
  await click(screen.button("Unpin all"));
  await expect
    .poll(() => screen.last("[data-question-undo]")?.textContent, wait)
    .toBe("Not moved: No space left on the disk");
  expect(screen.says()).toEqual(["pinned", "Your questions2"]);
});

for (const [width, dark] of [
  [390, true],
  [1280, false],
  [1280, true],
] as const) {
  test(`pictures at ${width}, ${dark ? "dark" : "light"}: an open one and an answered one`, async () => {
    const log = two();
    log.say(marked);
    log.ends();

    const screen = await openChat(log, {}, [width, 844]);
    document.documentElement.classList.toggle("dark", dark);
    onTestFinished(() => document.documentElement.classList.remove("dark"));
    await expect.poll(screen.says, wait).toEqual(["pinned", "Your questions1New answer"]);
    await shot(`strip-${width}-${dark ? "dark" : "light"}`);
    await click(screen.chip());
    await click(screen.row(cache)?.querySelector("button"));
    await expect
      .poll(() => screen.row(cache)?.querySelector("li strong")?.textContent, wait)
      .toBe("Keys");
    await shot(`panel-${width}-${dark ? "dark" : "light"}`);
    // no wider than the screen
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
  });
}
