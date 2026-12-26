import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import type { Line } from "@/paseo/feed";
import { foldQuiet, quietRules } from "@/paseo/quiet";

const peer = { type: "user_message", text: "(from the lead of design) Preview ready." };
const answer = (text: string) => ({ type: "assistant_message", text });

const tool = (name: string, status = "completed") => ({
  type: "tool_call",
  name,
  status,
  error: null,
  callId: name,
  detail: { type: "plain_text", text: "Preview ready." },
});

const line = (item: object, at: number, turn = "one"): Line =>
  JSON.parse(
    JSON.stringify({ agent: "a", id: String(at), at, item, phase: "complete", turn, time: "" }),
  );

const setup = async () => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  const rules = scope.resolve(quietRules);
  const first = (items: object[]) => items.map((item, index) => line(item, index + 1));
  return {
    scope,
    rules,
    first,
    folds: (...items: object[]) =>
      rules.turns([
        ...first(items),
        line({ type: "user_message", text: "Next" }, items.length + 1, "two"),
      ]).length > 0,
  };
};

test("questions, attachments, human messages and failed or interactive work always remain visible", async () => {
  const { scope, folds } = await setup();
  try {
    for (const item of [
      answer("Please confirm."),
      answer("Approval needed."),
      answer("Approve."),
      answer("Reply YES to continue."),
      answer("Waiting for your input."),
      { ...peer, text: "(from the lead of design) WAITING: human" },
      answer("Please select a release."),
      answer("WAITING: human"),
      answer("Which option should I use"),
      answer("Please choose one."),
      answer("<!-- quiet -->\nI need your approval."),
      answer("See this?"),
      answer("<!-- quiet -->\nReally？"),
      { type: "user_message", text: "Go ahead." },
      { ...peer, clientMessageId: "mission-human-note" },
      { ...peer, images: [{}] },
      { type: "error", message: "failure" },
      { type: "plugin", kind: "card" },
      tool("agent_errored"),
      tool("agent_needs_permission"),
      tool("ask_user"),
      tool("Shell", "failed"),
      tool("Shell", "canceled"),
      tool("Shell", "running"),
      { ...tool("Shell"), detail: { type: "shell", exitCode: 1 } },
      { type: "user_message", text: "From the reporter of case (the human's word): Go ahead" },
      { type: "user_message", text: "Mailbox: 1 note (1 human)\nlead, 4 min ago, human: Stop." },
    ]) {
      expect(folds(peer, item, answer("Done.")), JSON.stringify(item)).toBe(false);
    }
    expect(folds({ type: "user_message", text: "Hi" }, peer, answer("Done."))).toBe(false);
  } finally {
    await scope.close();
  }
});

test("only plain short answers or explicit quiet prose, and every answer must qualify", async () => {
  const { scope, rules, first, folds } = await setup();
  try {
    for (const text of [
      "A".repeat(121),
      "First.\n\nSecond.",
      "- list",
      "1. list",
      "\x60code\x60",
      "    code",
      "\x60\x60\x60ui\nCard()\n\x60\x60\x60",
      "a|b\n-|--",
      "![image](x)",
      "[a](x)",
      "https://example.test",
      "<!-- quiet -->\n[link](x)",
    ]) {
      expect(folds(peer, answer(text), tool("Read"), answer("Done.")), text).toBe(false);
    }

    expect(folds(peer, answer("A".repeat(120)))).toBe(true);
    expect(folds(peer, answer("<!-- quiet -->\r\n" + "A".repeat(140)))).toBe(true);
    expect(folds(peer, answer("Done.\nWAITING: doer"))).toBe(true);

    expect(
      rules.turns(
        [...first([peer, tool("Run"), answer("Done.")]), line(peer, 4, "next")],
        new Set(["Run"]),
      ),
    ).toEqual([]);
    expect(folds(tool("agent_finished"), tool("Read"), answer("Done."))).toBe(true);
    expect(folds(tool("agent_message"), answer("Done."))).toBe(true);
    expect(
      folds(
        { type: "user_message", text: "Mailbox: 1 note (1 fold)\nlead, 4 min ago: Done." },
        answer("Done."),
      ),
    ).toBe(true);
  } finally {
    await scope.close();
  }
});

test("WAITING for the human must repeat the immediately preceding turn, and a live tail cannot fold", async () => {
  const { scope, rules, first } = await setup();
  try {
    const wait = answer("Done.\nWAITING: human");
    const two = [line(peer, 3, "two"), line(wait, 4, "two"), line(peer, 5, "three")];
    expect(rules.turns(first([peer, answer("Done.")]))).toEqual([]);

    expect(rules.turns([...first([peer, wait]), ...two])).toEqual([[3, 4]]);
    expect(rules.turns([...first([peer, answer("WAITING: human tomorrow")]), ...two])).toEqual([]);
    expect(rules.turns([...first([peer, answer("Done.")]), ...two])).toEqual([[1, 2]]);
  } finally {
    await scope.close();
  }
});

test("open state belongs to this run and can be cleared", async () => {
  const { scope } = await setup();
  try {
    for (const open of [true, false]) {
      expect(scope.run(foldQuiet, { input: { agent: "a", id: "q1", open } })).toBe(open);
    }
  } finally {
    await scope.close();
  }
});
