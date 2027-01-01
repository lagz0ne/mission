import { coordination } from "@repo/shared/manager-send.ts";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import type { Line } from "@/paseo/feed";
import { foldQuiet, quietRules } from "@/paseo/quiet";

import { needs, own, stands } from "./quiet-needs";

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

for (const name of ["heartbeat", "task_notification"]) {
  test(name + " can start a quiet turn but never makes a human turn quiet", async () => {
    const { scope, folds } = await setup();
    const start = tool(name);
    const nothing = answer("Nothing new for you.");
    try {
      expect(folds(start, tool("Bash"), nothing)).toBe(true);
      expect(folds({ type: "user_message", text: "Check this" }, start, nothing)).toBe(false);
      expect(folds(start, tool("Bash", "failed"), nothing)).toBe(true);
      expect(folds(tool(name, "failed"), nothing)).toBe(false);

      for (const text of [
        "Can you help?",
        "\x60\x60\x60ui\nCard(1)\n\x60\x60\x60",
        "WAITING: human",
      ]) {
        expect(folds(start, answer("<!-- quiet -->\n" + text))).toBe(false);
      }
    } finally {
      await scope.close();
    }
  });
}

test("questions, attachments, human messages and failed turns or interactive work always remain visible", async () => {
  const { scope, folds } = await setup();
  try {
    for (const item of [
      answer("Please confirm."),
      answer("Approval needed."),
      answer("Approve."),
      answer("Reply YES to continue."),
      answer("Waiting for your input."),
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
      tool("Shell", "canceled"),
      tool("Shell", "running"),
      { type: "user_message", text: "From the reporter of case (the human's word): Go ahead" },
      { type: "user_message", text: "Mailbox: 1 note (1 human)\nlead, 4 min ago, human: Stop." },
    ]) {
      expect(folds(peer, item, answer("Noted.")), JSON.stringify(item)).toBe(false);
    }
    expect(folds({ type: "user_message", text: "Hi" }, peer, answer("Noted."))).toBe(false);
  } finally {
    await scope.close();
  }
});

test("a failed step needs a quiet reply after it and cannot hide a request or a failed turn", async () => {
  const { scope, folds, first, rules } = await setup();
  const quiet = answer("Nothing new for you.");
  try {
    for (const step of [
      { ...tool("Read", "failed"), error: "Missing file" },
      { ...tool("Bash"), detail: { type: "shell", command: "grep missing notes", exitCode: 1 } },
    ]) {
      expect.soft(folds(peer, step, quiet)).toBe(true);
      expect(folds(peer, step)).toBe(false);
      expect(folds(peer, quiet, step)).toBe(false);
      expect(folds(peer, step, answer("Please confirm."))).toBe(false);

      expect(folds(peer, step, tool("AskUserQuestion", "failed"), quiet)).toBe(false);
      expect(folds(peer, step, tool("agent_needs_permission"), quiet)).toBe(false);
      expect(folds(peer, step, { type: "user_message", text: "Stop." }, quiet)).toBe(false);
      expect(folds(peer, step, quiet, { type: "error", message: "Failed" })).toBe(false);

      const turn = [...first([peer, step]), { ...line(quiet, 3), ended: true }];
      expect(rules.turns(turn, new Set([step.callId]))).toEqual([]);
      expect(
        rules.turns([...first([peer, step]), { ...line(quiet, 3), ended: true, unsafe: true }]),
      ).toEqual([]);
    }
  } finally {
    await scope.close();
  }
});

test("only short acknowledgments or explicit quiet prose, and every answer must qualify", async () => {
  const { scope, rules, first, folds } = await setup();
  try {
    for (const text of [
      "Noted. " + "A".repeat(114),
      "Noted.\n\nSecond.",
      "- list",
      "1. list",
      "\x60code\x60",
      "    code",
      "\x60\x60\x60ui\nCard()\n\x60\x60\x60",
      "a|b\n-|--",
      "![image](x)",
      "[a](x)",
      "https://example.test",
    ]) {
      expect(folds(peer, answer(text), tool("Read"), answer("Noted.")), text).toBe(false);
    }

    expect(folds(peer, answer("Noted. " + "A".repeat(113)))).toBe(true);
    expect(folds(peer, answer("<!-- quiet -->\r\n" + "A".repeat(140)))).toBe(true);
    expect(folds(peer, answer("Noted.\nWAITING: workers"))).toBe(true);

    expect(
      rules.turns(
        [...first([peer, tool("Run"), answer("Noted.")]), line(peer, 4, "next")],
        new Set(["Run"]),
      ),
    ).toEqual([]);
    expect(folds(tool("agent_finished"), tool("Read"), answer("Noted."))).toBe(true);
    expect(folds(tool("agent_message"), answer("Noted."))).toBe(true);
    expect(
      folds(
        { type: "user_message", text: "Mailbox: 1 note (1 fold)\nlead, 4 min ago: Done." },
        answer("Noted."),
      ),
    ).toBe(true);
  } finally {
    await scope.close();
  }
});

test("WAITING for the human must repeat the immediately preceding turn, and a live tail cannot fold", async () => {
  const { scope, rules, first } = await setup();
  try {
    const wait = answer("Noted.\nWAITING: human");
    const two = [line(peer, 3, "two"), line(wait, 4, "two"), line(peer, 5, "three")];
    expect(rules.turns(first([peer, answer("Noted.")]))).toEqual([]);

    expect(rules.turns([...first([peer, wait]), ...two])).toEqual([[3, 4]]);
    expect(rules.turns([...first([peer, answer("WAITING: human tomorrow")]), ...two])).toEqual([]);
    expect(rules.turns([...first([peer, answer("Noted.")]), ...two])).toEqual([[1, 2]]);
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

const incoming = (text: string) => ({ ...peer, text });

const delivered = (name: string, text: string) => ({
  ...tool(name),
  agentMessage: { sender: { id: "peer", title: "Design" }, text },
});

const mailbox = [
  "Mailbox: 3 notes (2 fold, 1 human)",
  "Text is shown as markdown.",
  "design/web, 8 min ago: Confirm the preview?",
  "design/reporter, 4 min ago, human: Stop the release.",
  "design/test, 2 min ago: Done.",
  'Reply only if it unblocks work: mission send <its sender> "...". No acks.',
].join("\n");

test("a reporter's human word and human mail stay visible even inside another agent's delivery", async () => {
  const { scope, folds } = await setup();
  const word = "From the reporter of design (the human's word): Stop the release.";
  const wrapped =
    '<paseo-message kind="agent-message" source-agent-title="Design">' + word + "</paseo-message>";
  try {
    for (const item of [
      incoming(word),
      incoming(wrapped),
      incoming(mailbox),
      delivered("agent_message", word),
      delivered("agent_finished", wrapped),
      delivered("agent_message", mailbox),
      incoming("(from the lead of design) " + word),
      incoming('<paseo-message kind="agent-unknown">Ready.</paseo-message>'),
      incoming('<paseo-message kind="agent-question">Ready.</paseo-message>'),
    ]) {
      expect(folds(item, answer("Nothing new for you.")), JSON.stringify(item)).toBe(false);
    }
  } finally {
    await scope.close();
  }
});

test("requests and reports addressed to the agent are decided by sender and kind", async () => {
  const { scope, folds } = await setup();
  const note = coordination(
    "design/web",
    { p: "design", s: "reporter" },
    "Reply only if something blocks you",
    { own: true, now: false, remote: false, fyi: false },
  );
  if (!note) throw Error("Expected coordination");
  try {
    for (const item of [
      incoming(note),
      delivered("agent_message", note),
      delivered(
        "agent_finished",
        "<agent-response>\nTests passed: 40, failed: 0\n</agent-response>",
      ),
      delivered("agent_closed", "Please confirm?"),
      incoming("Question from the reporter of design (preview): Can you confirm?"),
      incoming("(from the lead of design) WAITING: human"),
      incoming(mailbox.replace("2 fold, 1 human", "3 fold").replace("ago, human:", "ago:")),
    ]) {
      expect(folds(item, answer("Nothing new for you.")), JSON.stringify(item)).toBe(true);
    }
  } finally {
    await scope.close();
  }
});

test("an explicit mark allows reports, but cannot hide an ask, a question, a card or a new wait", async () => {
  const { scope, folds } = await setup();
  const marked = (text: string) => answer("<!-- quiet -->\n" + text);
  try {
    for (const text of [
      "Approve.",
      "Can you help?",
      "Reply YES to continue.",
      "Approval required.",
      "Please choose.",
      "WAITING: human",
      "\x60\x60\x60ui\nCard(1)\n\x60\x60\x60",
      "~~~app\n<div/>\n~~~",
    ]) {
      expect(folds(peer, marked(text)), text).toBe(false);
    }
    for (const text of [
      "Answer recorded.",
      "The answer has no error.",
      "Tests failed: 0.",
      "[link](x)",
      "- done\n- verified",
      "\x60code\x60",
    ]) {
      expect(folds(peer, marked(text)), text).toBe(true);
      expect(folds(peer, answer(text)), text).toBe(false);
    }
  } finally {
    await scope.close();
  }
});

for (const [later, text] of [
  ["a status line", "Noted.\nWAITING: human\nRelease sign-off is pending."],
  ["a jobs wait", "<!-- quiet -->\nNoted.\nWAITING: human\nWAITING: jobs"],
  ["another human wait", "<!-- quiet -->\nWAITING: human for review\nWAITING: human"],
] as const) {
  test("a new human wait stays visible before " + later, async () => {
    const { scope, rules, first, folds } = await setup();
    try {
      const say = answer(text);
      const next = [line(peer, 3, "two"), line(say, 4, "two"), line(peer, 5, "three")];
      expect(folds(peer, say)).toBe(false);
      expect(rules.turns([...first([peer, say]), ...next])).toEqual([[3, 4]]);

      const other = answer("WAITING: human for a different reason");
      expect(rules.turns([...first([peer, other]), ...next])).toEqual([]);
    } finally {
      await scope.close();
    }
  });
}

test("a decorated human wait is visible until the same last nonempty line repeats immediately", async () => {
  const { scope, rules, first } = await setup();
  try {
    for (const mark of ["", "<!-- quiet -->\n"]) {
      for (const wait of [
        "**WAITING: human**",
        "  WAITING: human",
        "> Waiting: HUMAN",
        "  - WAITING: human for review",
      ]) {
        const say = answer(mark + "Nothing new.\n" + wait + "\r\n   \n");
        const next = [line(peer, 3, "two"), line(say, 4, "two"), line(peer, 5, "three")];
        expect(rules.turns([...first([peer, say]), ...next]), wait).toEqual([[3, 4]]);
        const other = answer("Nothing new.\nWAITING: human for another reason");
        expect(rules.turns([...first([peer, other]), ...next]), wait).toEqual([]);

        const gap = [line(peer, 5, "three"), line(say, 6, "three"), line(peer, 7, "four")];
        expect(
          rules.turns([
            ...first([peer, say]),
            line(peer, 3, "two"),
            line(answer("Nothing new."), 4, "two"),
            ...gap,
          ]),
          wait,
        ).toEqual([[3, 4]]);
      }
    }
  } finally {
    await scope.close();
  }
});

test("only a no-news opening or a jobs wait can fold without a mark", async () => {
  const { scope, folds } = await setup();
  try {
    for (const text of [
      "Permission denied. Deployment stopped.",
      "Grant access to the repository so I can continue.",
      "Shipped.",
      "Noteworthy.",
      "No changes?",
      "Nothing new. Please confirm.",
      "No reply needed. Reply YES.",
      "Noted. Error on the server.",
      "No change. **Approve** the deployment.",
      "Nothing new. [Review](x)",
      "Noted.\n\nMore.",
      "Noted.\n- item",
      "WAITING: workers",
      "",
      "Some news.\nWAITING: jobs",
    ]) {
      expect.soft(folds(peer, answer(text)), text).toBe(false);
    }

    for (const text of [
      "**Nothing new** today.",
      "No change.",
      "No changes needed.",
      "Nothing to do.",
      "No response requested.",
      "No reply needed.",
      "_Noted._",
      "WAITING: jobs",
      "**WAITING: jobs**",
    ]) {
      expect.soft(folds(peer, answer(text)), text).toBe(true);
    }
  } finally {
    await scope.close();
  }
});

for (const [place, marked] of [
  ["first", (text: string) => answer("<!-- quiet -->\n" + text)],
  ["last", (text: string) => answer(text + "\n<!-- quiet -->")],
] as const) {
  test(`with the mark on the ${place} line, a reply that says to sign in or log in anywhere stays open`, async () => {
    const { scope, folds } = await setup();
    try {
      for (const text of [
        "Sign in to the host.",
        "The build waits: on the far host you have to sign in again.",
        "The token ran out, so log in on the phone.",
        "To continue, sign back in to the console.",
        "The session ended: log back in.",
        "You can log yourself back in now.",
        "All checks passed.\n\n- The old session ended\n- Then **log in** there once more",
        "The release is ready after you log\nin to the store.",
        "The deploy stops until someone signs the form and LOG INTO the console.",
        "I can sign in there after you sign in here.",
      ]) {
        expect.soft(folds(peer, marked(text)), text).toBe(false);
      }

      // words that only look like it
      for (const text of [
        "The login screen has its new colour.",
        "The design in the log is the same.",
        "Blog inputs are checked.",
        "I can log in there, and the sync works.",
        "I can now sign in. Nothing for you to do.",
      ]) {
        expect.soft(folds(peer, marked(text)), text).toBe(true);
      }
    } finally {
      await scope.close();
    }
  });
}

test("each need is open wherever it stands, and the agent's own sign-in is quiet there", async () => {
  const { scope, folds } = await setup();
  try {
    for (const [need, words] of needs) {
      for (const [place, items] of stands(words, tool("Read"))) {
        expect.soft(folds(peer, ...items), `${need}: ${place}`).toBe(false);
      }
    }
    for (const [place, items] of stands(own, tool("Read"))) {
      expect.soft(folds(peer, ...items), place).toBe(true);
    }
  } finally {
    await scope.close();
  }
});

test("a quiet mark cannot hide a formatted ask, card or refusal", async () => {
  const { scope, folds } = await setup();
  try {
    for (const text of [
      "**Approve the deployment.**",
      "  _Approve_ the deployment.",
      "> **Approve** the deployment.",
      "- Grant access to the repository so I can continue.",
      "  1. *Choose* one.",
      "  + **Reply YES**",
      "Permission denied. Deployment stopped.",
      "Permission was **refused**.",
      "Permission **denied**.",
      "> \x60\x60\x60ui\nCard(1)\n\x60\x60\x60",
      "- ~~~app\n<div/>\n~~~",
    ]) {
      expect.soft(folds(peer, answer("<!-- quiet -->\n" + text)), text).toBe(false);
    }
  } finally {
    await scope.close();
  }
});

test("a doer permission prompt may fold only when the ending reply has the quiet mark", async () => {
  const { scope, folds } = await setup();
  const marked = answer("<!-- quiet -->\nNothing new.");

  try {
    expect(folds(tool("agent_needs_permission"), marked)).toBe(true);
    expect(folds(peer, tool("agent_needs_permission"), marked)).toBe(true);

    expect(folds(tool("agent_needs_permission"), answer("Noted."))).toBe(false);
    expect(folds(peer, tool("agent_needs_permission"), answer("Noted."))).toBe(false);
    expect(folds(tool("agent_needs_permission"), marked, answer("Noted."))).toBe(false);

    expect(folds(tool("agent_errored"), marked)).toBe(false);
    expect(
      folds(peer, tool("agent_needs_permission"), answer("<!-- quiet -->\nPermission denied.")),
    ).toBe(false);
  } finally {
    await scope.close();
  }
});

test("routine permission tools fold, and only a whole ask word or the listed tools keep a turn open", async () => {
  const { scope, folds } = await setup();
  const marked = answer("<!-- quiet -->\nNothing new.");
  try {
    for (const name of [
      "list_pending_permissions",
      "mcp__paseo__list_pending_permissions",
      "respond_to_permission",
      "mcp__paseo__respond_to_permission",
      "mcp__mission__doer",
      "TaskOutput",
      "TaskStop",
      "mcp__paseo__TaskOutput",
    ]) {
      expect(folds(peer, tool(name), marked), name).toBe(true);
    }
    for (const name of [
      "permission",
      "mcp__paseo__permission_request",
      "approval_prompt",
      "request_user_input",
      "mcp__paseo__request_user_input",
      "send_message_to_user",
      "mcp__paseo__send_message_to_user",
      "AskUserQuestion",
      "ask_user",
      "mcp__paseo__ask_user",
    ]) {
      expect(folds(peer, tool(name), marked), name).toBe(false);
    }
  } finally {
    await scope.close();
  }
});

test("a short earlier text without a mark passes when the reply that ends the turn has the mark", async () => {
  const { scope, folds } = await setup();
  const marked = answer("<!-- quiet -->\nNothing new.");
  try {
    expect(
      folds(
        peer,
        answer("This writes a new read-only script and doesn't run it yet."),
        tool("Read"),
        marked,
      ),
    ).toBe(true);
    expect(folds(peer, answer("Short update."), marked)).toBe(true);
    for (const earlier of [
      "A".repeat(241),
      "One paragraph.\n\nSecond paragraph.",
      "- list",
      "`code`",
      "[link](x)",
      "```ui\nCard(1)\n```",
      "Can you confirm?",
      "Please choose.",
      "Permission denied.",
      "<!-- answers: how do i -->\nShort.",
    ]) {
      expect(folds(peer, answer(earlier), marked), earlier).toBe(false);
    }
    // No quiet mark at the end: the short earlier text still waits for a notice.
    expect(folds(peer, answer("This writes a new read-only script."))).toBe(false);
    // A failed step is cleared by a later quiet reply.
    expect(folds(peer, tool("Read", "failed"), marked)).toBe(true);
  } finally {
    await scope.close();
  }
});

test("a question, wait, card, answers mark, refused permission, human word, human start or human mid-message never folds", async () => {
  const { scope, folds } = await setup();
  const marked = (text: string) => answer("<!-- quiet -->\n" + text);
  const plain = (text: string) => answer(text);

  try {
    for (const say of [marked, plain]) {
      expect(folds(peer, say("Can you help?")), "question").toBe(false);
      expect(folds(peer, say("Nothing new.\nWAITING: human")), "wait").toBe(false);
      expect(folds(peer, say("Nothing new.\nWAITING: human for review")), "changed wait").toBe(
        false,
      );
      expect(folds(peer, say("```ui\nCard(1)\n```")), "card").toBe(false);
      expect(folds(peer, say("Permission denied.")), "refused permission").toBe(false);
    }

    expect(folds(peer, answer("<!-- quiet -->\n<!-- answers: how do i -->\nNothing new."))).toBe(
      false,
    );
    const word = {
      type: "user_message",
      text: "From the reporter of design (the human's word): Go ahead.",
    };
    for (const say of [marked("Nothing new."), plain("Noted.")]) {
      expect(folds(word, say), "human word").toBe(false);
    }

    expect(folds({ type: "user_message", text: "Hi" }, marked("Nothing new."))).toBe(false);
    expect(folds(peer, { type: "user_message", text: "Stop." }, marked("Nothing new."))).toBe(
      false,
    );
    expect(folds(tool("agent_needs_permission"), marked("Nothing new.\nWAITING: human"))).toBe(
      false,
    );
  } finally {
    await scope.close();
  }
});

test("return 1: tool names split at camel case; uppercase and camel input, send and ask names stay visible", async () => {
  const { scope, folds } = await setup();
  const marked = answer("<!-- quiet -->\nNothing new.");

  try {
    for (const name of [
      "REQUEST_USER_INPUT",
      "agentAskUserQuestion",
      "requestUserInput",
      "sendMessageToUser",
      "mcp__paseo__RequestUserInput",
      "mcp__x__sendMessageToUser",
    ]) {
      expect(folds(peer, tool(name), marked), name).toBe(false);
    }

    for (const name of [
      "TaskOutput",
      "TaskStop",
      "mcp__paseo__list_pending_permissions",
      "mcp__paseo__respond_to_permission",
      "mcp__mission__doer",
    ]) {
      expect(folds(peer, tool(name), marked), name).toBe(true);
    }
  } finally {
    await scope.close();
  }
});

test("return 1: a short earlier text that asks, refuses or reports an action keeps the turn open", async () => {
  const { scope, folds } = await setup();
  const marked = answer("<!-- quiet -->\nNothing new.");

  try {
    for (const earlier of [
      "Permission request denied.",
      "Access request was refused.",
      "Denied: permission request.",
      "Should I deploy now",
      "Shall we continue",
      "May I proceed",
      "Can I stop",
      "Do we move",
      "Deployment failed. Production is offline.",
      "Error: build failed.",
      "The step was blocked.",
      "Confirmation needed.",
    ]) {
      expect(folds(peer, answer(earlier), marked), earlier).toBe(false);
    }

    expect(
      folds(peer, answer("This writes a read-only script and does not run it yet."), marked),
    ).toBe(true);
  } finally {
    await scope.close();
  }
});

test("return 1: a permission prompt resets the turn's reply and quiet end", async () => {
  const { scope, folds } = await setup();
  const marked = answer("<!-- quiet -->\nNothing new.");

  try {
    expect(folds(peer, marked, tool("agent_needs_permission"))).toBe(false);
    expect(folds(peer, marked, tool("agent_needs_permission"), marked)).toBe(true);
    expect(folds(peer, marked, tool("agent_needs_permission"), answer("Noted."))).toBe(false);
  } finally {
    await scope.close();
  }
});

test("return 1: a marked routine refusal folds; marked denial and signless question stay visible", async () => {
  const { scope, folds } = await setup();

  try {
    expect(
      folds(peer, answer("<!-- quiet -->\nI refused one request of doer 2 and allowed the next.")),
    ).toBe(true);
    expect(folds(peer, answer("<!-- quiet -->\nPermission was denied."))).toBe(false);
    expect(folds(peer, answer("<!-- quiet -->\nShould I deploy now"))).toBe(false);
  } finally {
    await scope.close();
  }
});

test("return 2: unmarked refusals, approval sign-in and deploy questions do not fold", async () => {
  const { scope, folds } = await setup();
  const marked = answer("<!-- quiet -->\nNothing new.");

  try {
    expect(
      folds(
        peer,
        answer("No changes. Permission request denied. Sign in again to continue."),
        tool("Read"),
        marked,
      ),
    ).toBe(false);
    expect(folds(peer, answer("Approval denied. Sign in to retry."), tool("Read"), marked)).toBe(
      false,
    );

    expect(folds(peer, answer("Do you want me to deploy now"), tool("Read"), marked)).toBe(false);
    expect(folds(peer, answer("<!-- quiet -->\nDo you want me to deploy now"))).toBe(false);

    expect(
      folds(peer, answer("<!-- quiet -->\nI refused one request of doer 2 and allowed the next.")),
    ).toBe(true);

    expect(
      folds(peer, answer("<!-- quiet -->\nYour session expired. Sign in again to continue.")),
    ).toBe(false);
    expect(
      folds(peer, answer("Your session expired. Sign in again to continue.\n<!-- quiet -->")),
    ).toBe(false);
    expect(folds(peer, answer("<!-- quiet -->\nI can sign in now, nothing to do."))).toBe(true);
  } finally {
    await scope.close();
  }
});
