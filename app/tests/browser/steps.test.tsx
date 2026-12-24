import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { Steps } from "@/paseo/chat-screen";
import { lines, order, runs, stepsOf, type Line } from "@/paseo/feed";

// The agent's steps between its words fold into one line from the first step on: how many, which tools in the order
// they came, and a tap opens each.

const line = (at: number, item: object): Line =>
  JSON.parse(
    JSON.stringify({ agent: "a1", id: String(at), at, item, phase: "complete", time: `t${at}` }),
  );

const call = (at: number, name: string, status = "completed") =>
  line(at, {
    type: "tool_call",
    callId: `c${at}`,
    name,
    status,
    detail: { type: "shell", command: `step ${at}`, output: "" },
    error: null,
  });

const chat = [
  line(1, { type: "user_message", text: "Go", messageId: "u1" }),
  call(2, "Bash"),
  line(3, { type: "reasoning", text: "Next" }),
  call(4, "Read"),
  call(5, "Bash"),
  line(6, { type: "assistant_message", text: "Done." }),
  call(7, "Grep"),
  line(8, { type: "assistant_message", text: "And one more." }),
  call(9, "Bash"),
  call(10, "Read"),
  call(11, "Edit"),
  call(12, "Write"),
  call(13, "Bash", "running"),
];

test("steps in a row fold into one line; one step alone is a run of one", async () => {
  const scope = await createScope({ capsules: [exits({ store: localStorage })] }).ready;
  const write = scope.controller(lines);
  chat.forEach((one) => write.set(one));

  expect(scope.resolve(order({ agent: "a1" })).get()).toBe("1 2,3,4,5 6 7 8 9,10,11,12,13");
  expect(scope.resolve(runs({ agent: "a1" })).get()).toBe("1 ~2,3,4,5 6 ~7 8 ~9,10,11,12,13");
  expect(scope.resolve(stepsOf({ agent: "a1", ids: "7" })).get()).toBe("1 step · Grep");
  expect(scope.resolve(stepsOf({ agent: "a1", ids: "2,3,4,5" })).get()).toBe(
    "4 steps · Bash, Read",
  );

  expect(scope.resolve(stepsOf({ agent: "a1", ids: "9,10,11,12,13" })).get()).toBe(
    "5 steps · Bash, Read, Edit +1 · running",
  );

  // the tools keep the order they came in: a new step that uses one more often moves none
  write.set(call(14, "Read"));
  write.set(call(15, "Bash"));
  write.set(call(16, "Bash"));
  write.set(line(17, { type: "reasoning", text: "Hm" }));

  expect(scope.resolve(stepsOf({ agent: "a1", ids: "14,15,16" })).get()).toBe(
    "3 steps · Read, Bash",
  );
  expect(scope.resolve(stepsOf({ agent: "a1", ids: "17" })).get()).toBe("1 step · Thinking");
  write.set(call(18, "task_notification"));
  expect(scope.resolve(stepsOf({ agent: "a1", ids: "18" })).get()).toBe("1 step · a job finished");

  await scope.close();
});

test("the folded line opens to each step", async () => {
  const scope = await createScope({ capsules: [exits({ store: localStorage })] }).ready;
  const write = scope.controller(lines);
  chat.forEach((one) => write.set(one));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);

  await act(async () =>
    root.render(
      <ScopeProvider scope={scope}>
        <Steps agent="a1" ids="2,3,4,5" />
      </ScopeProvider>,
    ),
  );
  const fold = host.querySelector("details[data-steps]");
  expect(fold?.querySelector("summary")?.textContent).toBe("4 steps · Bash, Read");
  expect(fold?.hasAttribute("open")).toBe(false);

  await act(async () => host.querySelector("summary")?.click());
  expect(fold?.hasAttribute("open")).toBe(true);
  expect(fold?.textContent).toContain("step 4");
  expect(fold?.textContent).toContain("Thinking");

  await act(async () => root.unmount());
  host.remove();
  await scope.close();
});
