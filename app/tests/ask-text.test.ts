import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { askText } from "@/board/ask-text";

// An ask as the human skims it: the question apart from its context, each labelled part a row, the pick marked.

const parts = async (text: string) => {
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  return live.resolve(askText).parts(text);
};

test("the question stands out, the context steps back, and each labelled part is a row", async () => {
  const read = await parts(
    "Bench done (median of 10). Road only 1.1x faster. Which one? A (my pick): accept road as it is; costs nothing. B: a lean client, 2 h. C: a native binary. Reason: 33 ms is no wait.",
  );
  expect(read.said).toEqual([
    { text: "Bench done (median of 10).", asked: false },
    { text: "Road only 1.1x faster.", asked: false },
    { text: "Which one?", asked: true },
  ]);
  expect(read.parts).toEqual([
    { label: "A", text: "accept road as it is; costs nothing.", pick: true },
    { label: "B", text: "a lean client, 2 h.", pick: false },
    { label: "C", text: "a native binary.", pick: false },
    { label: "Reason", text: "33 ms is no wait.", pick: false },
  ]);
});

test("Pick names its option; ASK parts the context from the question; no label, one paragraph", async () => {
  const picked = await parts(
    "Codex is not logged in. A: you run codex login. B: a Claude agent reviews. Pick: A, a second model family. Until then: B",
  );
  expect(picked.parts.filter((one) => one.pick).map((one) => one.label)).toEqual(["A", "Pick"]);
  expect(picked.parts.at(-1)).toEqual({ label: "Until then", text: "B", pick: false });
  // no question mark: all of it is the question
  expect(picked.said).toEqual([{ text: "Codex is not logged in.", asked: true }]);

  const asked = await parts(
    "draft #3 (Mini) made. ASK: the next ad prompt now, or after it ships? Pick: after it ships",
  );
  expect(asked.said).toEqual([
    { text: "draft #3 (Mini) made.", asked: false },
    { text: "the next ad prompt now, or after it ships?", asked: true },
  ]);
  expect(asked.parts).toEqual([{ label: "Pick", text: "after it ships", pick: true }]);

  // a word with a colon inside a sentence is no label
  const plain = await parts("T644: the fix e4-live-1740: is live, plan A: done");
  expect(plain.parts).toEqual([]);
  expect(plain.said).toEqual([
    { text: "T644: the fix e4-live-1740: is live, plan A: done", asked: true },
  ]);
});

test("a pick after the question, in small letters or on a line of its own, is a part of its own", async () => {
  // the human, 12-16: "The current one doesn't have line break between question and pick"
  const small = await parts("rails or an indented tree? pick: rails");
  expect(small.said).toEqual([{ text: "rails or an indented tree?", asked: true }]);
  expect(small.parts).toEqual([{ label: "pick", text: "rails", pick: true }]);

  const lines = await parts(
    "Which logo should the app use\nPick: the round one\nReason: it reads at 16 px",
  );
  expect(lines.said).toEqual([{ text: "Which logo should the app use", asked: true }]);
  expect(lines.parts).toEqual([
    { label: "Pick", text: "the round one", pick: true },
    { label: "Reason", text: "it reads at 16 px", pick: false },
  ]);
});

test("a question wrapped over lines stays one question, in full weight", async () => {
  const read = await parts(
    "Should we keep the old broker for hosts that\ncannot reach home, or cut it now?\nPick: cut it",
  );
  expect(read.said).toEqual([
    {
      text: "Should we keep the old broker for hosts that cannot reach home, or cut it now?",
      asked: true,
    },
  ]);
  expect(read.parts).toEqual([{ label: "Pick", text: "cut it", pick: true }]);
});

test("a single letter at a line's start is an option only beside other options", async () => {
  const log = await parts(
    "Error log says\nE: Unable to locate package foo\nShould I retry? pick: yes",
  );
  expect(log.parts).toEqual([{ label: "pick", text: "yes", pick: true }]);
  expect(log.said.map((one) => one.text).join(" ")).toContain("E: Unable to locate package foo");

  const wrapped = await parts("Rename it to A or B or\nC: both work.\nPick: rename");
  expect(wrapped.parts).toEqual([{ label: "Pick", text: "rename", pick: true }]);

  const options = await parts("Which one?\nA: keep it\nB: cut it\nPick: B");
  expect(options.parts).toEqual([
    { label: "A", text: "keep it", pick: false },
    { label: "B", text: "cut it", pick: true },
    { label: "Pick", text: "B", pick: true },
  ]);
});

test("a pick names its option only by the letter alone; PICK in capitals is a label too", async () => {
  const words = await parts(
    "Which table? A: reuse the old one. B: make one. pick: A new table is cleaner",
  );
  expect(words.parts.map((one) => [one.label, one.pick])).toEqual([
    ["A", false],
    ["B", false],
    ["pick", true],
  ]);

  const letter = await parts(
    "Which table? A: reuse the old one. B: make one. Pick: A, it is there",
  );
  expect(letter.parts.filter((one) => one.pick).map((one) => one.label)).toEqual(["A", "Pick"]);

  const loud = await parts("Keep it? PICK: yes");
  expect(loud.parts).toEqual([{ label: "PICK", text: "yes", pick: true }]);
});

test("a part's end is trimmed in linear time", async () => {
  // resolved before the clock starts: the read alone is timed, not the scope
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  const read80k = live.resolve(askText).parts;
  const start = performance.now();
  const read = read80k(`Pick: ${",".repeat(80_000)}x`);
  expect(performance.now() - start).toBeLessThan(200);
  expect(read.parts[0]?.text.endsWith("x")).toBe(true);

  const trailing = await parts(`Keep it? Pick: yes${", ;".repeat(30_000)}`);
  expect(trailing.parts).toEqual([{ label: "Pick", text: "yes", pick: true }]);
});

test("one option letter alone is an option only when the pick names it, wherever it stands", async () => {
  const log = await parts("Log says. E: Unable to locate package foo. Retry? pick: yes");
  expect(log.parts).toEqual([{ label: "pick", text: "yes", pick: true }]);

  const apt = await parts("apt said\nA: something odd\nRetry?");
  expect(apt.parts).toEqual([]);

  const named = await parts("Which?\nB: cut\nPick: B");
  expect(named.parts).toEqual([
    { label: "B", text: "cut", pick: true },
    { label: "Pick", text: "B", pick: true },
  ]);
});

test("the pick's letter reads before a dash or a bracket too", async () => {
  for (const after of [" - it is cheaper", " — it is cheaper", " (it is cheaper)"]) {
    const read = await parts(`Which? A: keep. B: cut. Pick: B${after}`);
    expect(read.parts.filter((one) => one.pick).map((one) => one.label)).toEqual(["B", "Pick"]);
  }
});

test("the pick's letter reads before an en dash too", async () => {
  const read = await parts("Which? A: keep. B: cut. Pick: B – it is cheaper");
  expect(read.parts.filter((one) => one.pick).map((one) => one.label)).toEqual(["B", "Pick"]);
});

test("a pick inside a word names no option: Nitpick, cherry-pick", async () => {
  // "pick:" counts only at a word's start: the end of "Nitpick:" or "cherry-pick:" is no pick
  const nit = await parts("Which? A: keep. B: cut. Nitpick: B. the rest is fine");
  expect(nit.parts.map((one) => [one.label, one.pick])).toEqual([
    ["A", false],
    ["B", false],
  ]);

  const cherry = await parts("Which? A: revert. B: keep. We could cherry-pick: A) the fix");
  expect(cherry.parts.map((one) => [one.label, one.pick])).toEqual([
    ["A", false],
    ["B", false],
  ]);
});
