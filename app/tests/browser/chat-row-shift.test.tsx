import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { Row, Steps } from "@/paseo/chat-screen";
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

/** An Agent call that launched a sub-agent: it does not fold, and its card shows under it. */
const launch = (at: number) =>
  line(at, {
    type: "tool_call",
    callId: `c${at}`,
    name: "Agent",
    status: "completed",
    detail: {
      type: "sub_agent",
      subAgentType: "Explore",
      description: "Look for the config",
      childSessionId: "s1",
    },
    error: null,
  });

/** Two frames: the browser judges a content-visibility:auto line on screen, then draws it. */
const frames = () =>
  new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

/** The height a line is held at off screen: the length of its contain-intrinsic-size ("auto 20px"). */
const standIn = (one: Element) =>
  Number.parseFloat(getComputedStyle(one).containIntrinsicHeight.replace("auto", ""));

/** A line, drawn for real (not skipped at its stand-in): its drawn height against its stand-in. */
const measure = (one: Element) => ({
  at: one.getAttribute("data-at") ?? "steps",
  drawn: one.checkVisibility({ contentVisibilityAuto: true }),
  height: one.getBoundingClientRect().height,
  held: standIn(one),
});

async function drawn(items: Line[], view: ReactNode) {
  const scope = await createScope({ capsules: [exits({ store: localStorage })] }).ready;
  const write = scope.controller(lines);
  items.forEach((one) => write.set(one));

  const host = document.createElement("div");
  host.style.cssText = "display:flex;flex-direction:column;width:366px";
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<ScopeProvider scope={scope}>{view}</ScopeProvider>));
  await frames();
  return {
    host,
    close: async () => {
      await act(async () => root.unmount());
      host.remove();
      await scope.close();
    },
  };
}

const run = [call(2, "Bash"), line(3, { type: "reasoning", text: "Next" }), call(4, "Read")];

test("a closed run of steps is held off screen at the height it is drawn at", async () => {
  const chat = await drawn(run, <Steps agent="a1" ids="2,3,4" />);
  const fold = chat.host.querySelector("details[data-steps]");
  if (!(fold instanceof HTMLDetailsElement)) throw new Error("no run of steps");

  const closed = measure(fold);
  expect(closed.drawn).toBe(true);
  expect(closed.height).toBeGreaterThan(0);
  expect(closed).toEqual({ ...closed, held: closed.height });
  await chat.close();
});

test("each step's line in an open run is held off screen at the height it is drawn at", async () => {
  const chat = await drawn(run, <Steps agent="a1" ids="2,3,4" />);
  const fold = chat.host.querySelector("details[data-steps]");
  if (!(fold instanceof HTMLDetailsElement)) throw new Error("no run of steps");

  await act(async () => fold.querySelector("summary")?.click());
  await frames();
  expect(fold.open).toBe(true);
  const steps = [...fold.querySelectorAll("[data-at]")].map(measure);
  expect(steps.map((one) => one.at)).toEqual(["2", "3", "4"]);
  steps.forEach((one) => {
    expect(one.drawn).toBe(true);
    expect(one.height).toBeGreaterThan(0);
    expect(one).toEqual({ ...one, held: one.height });
  });
  await chat.close();
});

test("a call that launched a sub-agent, its card shut, is held off screen at the height it is drawn at", async () => {
  const chat = await drawn([launch(5)], <Row agent="a1" id="5" />);
  const row = chat.host.querySelector("[data-at='5']");
  if (!row?.querySelector("details[data-subagent]")) throw new Error("no sub-agent card");

  const shut = measure(row);
  expect(shut.drawn).toBe(true);
  expect(shut.height).toBeGreaterThan(16);
  expect(shut).toEqual({ ...shut, held: shut.height });
  await chat.close();
});
