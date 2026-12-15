import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { Steps } from "@/paseo/chat-screen";
import { lines, type Line } from "@/paseo/feed";

import "@/style.css";

// b-chat-row-shift (sweep run 31, phone: CLS 0.23 scrolling up a long chat). Off screen, a line is held at its stand-in
// size (contain-intrinsic-size); as it comes into the view it is drawn. In the reversed chat, a line drawn at another
// height than its stand-in moves the line above it and itself: a closed run of steps held at 1.25rem (20 px) but drawn
// at 16 moved 4 px on screen. Each stand-in of a step's line is the height it is drawn at.

const line = (at: number, item: object): Line =>
  JSON.parse(
    JSON.stringify({ agent: "a1", id: String(at), at, item, phase: "complete", time: `t${at}` }),
  );

const call = (at: number, name: string) =>
  line(at, {
    type: "tool_call",
    callId: `c${at}`,
    name,
    status: "completed",
    detail: { type: "shell", command: `step ${at}`, output: "" },
    error: null,
  });

/** The height a line is held at off screen: the length of its contain-intrinsic-size ("auto 20px"). */
const standIn = (one: Element) =>
  Number.parseFloat(getComputedStyle(one).containIntrinsicHeight.replace("auto", ""));

test("a closed run of steps, and each step's line in it, is held off screen at the height it is drawn at", async () => {
  const scope = await createScope({ capsules: [exits({ store: localStorage })] }).ready;
  const write = scope.controller(lines);
  [call(2, "Bash"), line(3, { type: "reasoning", text: "Next" }), call(4, "Read")].forEach((one) =>
    write.set(one),
  );

  const host = document.createElement("div");
  host.style.cssText = "display:flex;flex-direction:column;width:366px";
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={scope}>
        <Steps agent="a1" ids="2,3,4" />
      </ScopeProvider>,
    ),
  );

  const fold = host.querySelector("details[data-steps]");
  if (!(fold instanceof HTMLDetailsElement)) throw new Error("no run of steps");

  // closed, on screen: drawn whole
  const closed = { drawn: fold.getBoundingClientRect().height, held: standIn(fold) };
  expect(closed.drawn).toBeGreaterThan(0);
  expect(closed.held).toBe(closed.drawn);

  // open: each step's line, drawn, against its stand-in
  await act(async () => fold.querySelector("summary")?.click());
  expect(fold.open).toBe(true);
  const steps = [...fold.querySelectorAll("[data-at]")].map((one) => ({
    at: one.getAttribute("data-at"),
    drawn: one.getBoundingClientRect().height,
    held: standIn(one),
  }));
  expect(steps.map((one) => one.at)).toEqual(["2", "3", "4"]);
  steps.forEach((one) => {
    expect(one.drawn).toBeGreaterThan(0);
    expect(one).toEqual({ ...one, held: one.drawn });
  });

  await act(async () => root.unmount());
  host.remove();
  await scope.close();
});
